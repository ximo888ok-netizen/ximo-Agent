import { describe, it, expect, vi } from 'vitest'

// 隔离主进程 Electron 路径（SkillStore → paths → electron.app.getPath）
vi.mock('../src/main/SkillStore', () => ({
  isRecording: vi.fn(() => false),
  appendStep: vi.fn(),
  getRecordingSession: vi.fn(() => null),
  getRrwebEventCount: vi.fn(() => 0),
}))
vi.mock('../src/main/deepseek/knowledge-extract', () => ({
  extractKnowledgeFromConversation: vi.fn(async () => {}),
}))
vi.mock('../src/main/deepseek/supervisor', () => ({
  runSupervisionCheck: vi.fn(async () => null),
  needsCorrection: vi.fn(() => false),
  buildCorrectionMessage: vi.fn(() => ''),
}))
vi.mock('../src/main/deepseek/api', () => ({
  callDeepSeekStream: vi.fn(),
  toApiEffort: (effort: string) => (effort === 'ultra' ? 'max' : effort),
  isTransientRetryableError: vi.fn(() => false),
  sleepWithAbort: vi.fn(async () => true),
}))

import {
  pinnedPrefixLen,
  emergencyCompactMessages,
  estimateMessagesTokens,
  estimateMessageTokens,
  type MutableMessage,
} from '@shared/cache'
import { parsePromptTooLongError } from '@main/deepseek/agent-loop'
import { appendHistoryMessages } from '@renderer/store/buildApiMessages/history'
import type { ApiMessage, Conversation } from '@shared/types'
import type { AgentConfig } from '@shared/context-compress'

const TEST_AGENT_CONFIG: AgentConfig = {
  maxToolResultChars: 8000,
  maxContextChars: 300000,
  recentKeep: 5,
  snippedKeep: 200,
  prunedKeep: 80,
}

describe('长程多轮上下文超限防护与 400 自动压缩恢复', () => {
  it('pinnedPrefixLen 完整跳过多个连续前置 system 消息，不误删 envBlocks / 持续模式协议', () => {
    const msgs: MutableMessage[] = [
      { role: 'system', content: 'sys-1 base prompt' },
      { role: 'system', content: 'sys-2 env blocks' },
      { role: 'system', content: 'sys-3 persistent protocol' },
      { role: 'user', content: '请重构整个项目' },
      { role: 'assistant', content: '好的，开始执行' },
    ]
    expect(pinnedPrefixLen(msgs, 1_048_576)).toBe(4)
  })

  it('estimateMessageTokens 完整计入中文字符、reasoning_content 与 tool_calls', () => {
    const msg: MutableMessage = {
      role: 'assistant',
      content: '重构已完成',
      reasoning_content: '深度分析架构与测试边界条件'.repeat(500),
      tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'file_write', arguments: '{"filePath":"src/main.rs"}' } }],
    }
    expect(estimateMessageTokens(msg)).toBeGreaterThan(4_000)
  })

  it('appendHistoryMessages 自动折叠 4 小时超长历史轮次（200+ 工具调用与巨型思维链），保留 A2 键且无孤儿 tool', () => {
    const toolCalls = Array.from({ length: 120 }, (_, i) => ({
      id: `tc_${i}`,
      name: i % 2 === 0 ? 'file_write' : 'terminal_exec',
      arguments: { filePath: `rust/src/mod_${i}.rs`, content: 'x'.repeat(2_000) },
    }))
    const toolResults = toolCalls.map((tc) => ({
      toolCallId: tc.id,
      toolName: tc.name,
      content: '编译通过输出日志 '.repeat(400),
      success: true,
    }))

    const conv: Conversation = {
      id: 'conv_long',
      title: 'Rust 重构',
      mode: 'coding',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      messages: [
        { id: 'm1', role: 'user', content: '帮我用 Rust 重构整个项目', timestamp: 1 },
        {
          id: 'm2',
          role: 'assistant',
          content: '第一轮已完成 11/11 个模块迁移，详见 rust/README.md。',
          reasoningContent: '深度推理分析过程 '.repeat(50_000),
          toolCalls,
          toolResults,
          timestamp: 2,
        },
        { id: 'm3', role: 'user', content: '继续下一轮，直到完成度100%为止', timestamp: 3 },
      ],
    }

    const out: ApiMessage[] = []
    appendHistoryMessages(out, conv, TEST_AGENT_CONFIG, true, 'high')

    // 应为：user(m1) + 折叠后的 assistant(m2) + user(m3)，没有任何未折叠的 role='tool' 消息
    expect(out.length).toBe(3)
    expect(out[1].role).toBe('assistant')
    expect(out[1].tool_calls).toBeUndefined()
    expect(out[1].content).toContain('历史长程执行已折叠')
    expect(out[1].content).toContain('第一轮已完成 11/11 个模块迁移')
    // DeepSeek A2' 约束：reasoning_content 键必须保留且已截断在安全范围内
    expect(typeof out[1].reasoning_content).toBe('string')
    expect((out[1].reasoning_content ?? '').length).toBeLessThan(5_000)
    expect(out[2].content).toBe('继续下一轮，直到完成度100%为止')
  })

  it('emergencyCompactMessages 可将 200+ 工具的巨型单轮对话压缩至 targetTokens 内并保留前置 system 与末条 user', () => {
    const toolCalls = Array.from({ length: 100 }, (_, i) => ({
      id: `call_${i}`,
      type: 'function',
      function: { name: 'file_edit', arguments: JSON.stringify({ filePath: `src/f_${i}.rs`, patch: 'a'.repeat(3_000) }) },
    }))
    const msgs: MutableMessage[] = [
      { role: 'system', content: 'System Prompt Main' },
      { role: 'system', content: 'Env Info & Persistent Protocol' },
      { role: 'user', content: '第一轮总任务：完整移植项目' },
      {
        role: 'assistant',
        content: '已完成阶段一全部模块',
        reasoning_content: '非常长的思维链内容 '.repeat(20_000),
        tool_calls: toolCalls,
      },
      ...toolCalls.map((tc) => ({
        role: 'tool',
        tool_call_id: tc.id,
        content: '详细工具输出内容 '.repeat(600),
      })),
      { role: 'user', content: '继续下一轮，直到完成度100%为止' },
    ]

    const before = estimateMessagesTokens(msgs)
    expect(before).toBeGreaterThan(200_000)

    const stats = emergencyCompactMessages(msgs, 20_000, 4)
    const after = estimateMessagesTokens(msgs)

    expect(stats.tier).toBe('force')
    expect(after).toBeLessThanOrEqual(20_000)
    // 前置两条 system 完整保留
    expect(msgs[0].role).toBe('system')
    expect(msgs[1].role).toBe('system')
    // 末条 user 完整保留
    expect(msgs[msgs.length - 1].role).toBe('user')
    expect(msgs[msgs.length - 1].content).toBe('继续下一轮，直到完成度100%为止')
    // 不允许出现孤儿 role='tool' 消息
    const hasOrphanTool = msgs.some((m, i) => {
      if (m.role !== 'tool') return false
      for (let j = i - 1; j >= 0; j--) {
        if (msgs[j].role === 'tool') continue
        return !(msgs[j].role === 'assistant' && Array.isArray(msgs[j].tool_calls))
      }
      return true
    })
    expect(hasOrphanTool).toBe(false)
  })

  it('parsePromptTooLongError 精准识别 400 prompt is too long 并提取服务端真实上限', () => {
    const err = 'API 请求失败 (400): 上游返回 400: 上游返回 400: prompt is too long: 2927563 tokens > 1048576 maximum'
    const parsed = parsePromptTooLongError(err)
    expect(parsed.isOverflow).toBe(true)
    expect(parsed.maxTokens).toBe(1_048_576)

    expect(parsePromptTooLongError('API 请求失败 (400): invalid_api_key').isOverflow).toBe(false)
    expect(parsePromptTooLongError('网络超时 (504)').isOverflow).toBe(false)
  })
})
