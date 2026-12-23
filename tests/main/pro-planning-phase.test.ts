import { describe, it, expect, vi, beforeEach } from 'vitest'

const mockCallDeepSeekStream = vi.hoisted(() => vi.fn())

vi.mock('../../src/main/deepseek/api', () => ({
  callDeepSeekStream: mockCallDeepSeekStream,
  toApiEffort: (e: string) => (e === 'ultra' ? 'max' : e),
}))

import { runPlanningPhase } from '../../src/main/deepseek/planning-phase'
import type { ChatRequest, ToolDefinition } from '../../src/shared/types'
import type { MutableMessage } from '../../src/shared/cache'

const TOOLS: ToolDefinition[] = [
  { name: 'file_read', description: 'read file', parameters: { type: 'object', properties: {} } },
  { name: 'file_write', description: 'write file', parameters: { type: 'object', properties: {} } },
]

function makeRequest(model: string): ChatRequest {
  return {
    mode: 'coding',
    messages: [],
    model,
    thinkingMode: true,
    reasoningEffort: 'high',
    temperature: 0.7,
    maxTokens: 8192,
  } as ChatRequest
}

describe('planning-phase — Pro leading-only 兼容', () => {
  beforeEach(() => {
    mockCallDeepSeekStream.mockReset()
    mockCallDeepSeekStream.mockResolvedValue({
      finishReason: 'stop',
      content: '任务理解：读取文件\n[TOOLS] file_read [/TOOLS]',
      reasoningContent: '内部思考',
      toolCalls: [],
      emitted: true,
    })
  })

  it('Pro：规划阶段中段指令使用结构化 user 消息，绝不插入中途 system', async () => {
    const messages: MutableMessage[] = [
      { role: 'system', content: 'sys stable' },
      { role: 'user', content: 'help me' },
    ]
    const filtered = await runPlanningPhase(
      'sk-test',
      'https://api.deepseek.com/v1',
      makeRequest('deepseek-v4-pro'),
      messages,
      TOOLS,
      { onChunk: vi.fn() }
    )
    expect(filtered?.map((t) => t.name)).toEqual(['file_read'])

    // 规划请求的末尾指令：Pro → user，不能是中段 system
    const planMessages = mockCallDeepSeekStream.mock.calls[0][3] as MutableMessage[]
    expect(planMessages[planMessages.length - 1].role).toBe('user')
    expect(planMessages[planMessages.length - 1].content).toContain('任务规划')

    // 写回主历史的规划结果 + 执行指令
    const assistantMsg = messages.find((m) => m.role === 'assistant')
    expect(assistantMsg?.reasoning_content).toBe('内部思考')
    const tail = messages[messages.length - 1]
    expect(tail.role).toBe('user')
    expect(tail.content).toContain('[系统指令')
    expect(messages.filter((m) => m.role === 'system').length).toBe(1)
  })

  it('Flash：保持 in-history system 指令语义', async () => {
    const messages: MutableMessage[] = [
      { role: 'system', content: 'sys stable' },
      { role: 'user', content: 'help me' },
    ]
    await runPlanningPhase(
      'sk-test',
      'https://api.deepseek.com/v1',
      makeRequest('deepseek-flash'),
      messages,
      TOOLS,
      { onChunk: vi.fn() }
    )
    const planMessages = mockCallDeepSeekStream.mock.calls[0][3] as MutableMessage[]
    expect(planMessages[planMessages.length - 1].role).toBe('system')
    const tail = messages[messages.length - 1]
    expect(tail.role).toBe('system')
  })
})
