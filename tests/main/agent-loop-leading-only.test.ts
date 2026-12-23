import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { ToolCall, ToolResult } from '../../src/shared/types'
import type { Tool } from '../../src/main/tools/Tool'

const { mockCall } = vi.hoisted(() => ({ mockCall: vi.fn() }))

vi.mock('../../src/main/deepseek/api', () => ({
  callDeepSeekStream: mockCall,
  toApiEffort: (e: string) => (e === 'ultra' ? 'max' : e),
}))

vi.mock('../../src/main/SkillStore', () => ({
  isRecording: vi.fn(() => false),
  appendStep: vi.fn(),
  getRecordingSession: vi.fn(() => null),
  getRrwebEventCount: vi.fn(() => 0),
}))

vi.mock('../../src/main/deepseek/supervisor', () => ({
  runSupervisionCheck: vi.fn(() => Promise.resolve(null)),
  needsCorrection: vi.fn(() => false),
  buildCorrectionMessage: vi.fn(() => ''),
  runRedTeamStopAudit: vi.fn(() => Promise.resolve(null)),
  buildRedTeamCorrectionMessage: vi.fn(() => ''),
}))

vi.mock('../../src/main/deepseek/knowledge-extract', () => ({
  extractKnowledgeFromConversation: vi.fn(() => Promise.resolve()),
}))

import { agentLoop } from '../../src/main/deepseek/agent-loop'
import { toolRegistry } from '../../src/main/tools'
import { configureAgentLoop } from '../../src/main/deepseek/context'

const todoTool: Tool = {
  definition: {
    name: 'todo_write',
    description: 'mock todo',
    parameters: { type: 'object', properties: {} },
  },
  async execute(tc: ToolCall): Promise<ToolResult> {
    return {
      toolCallId: tc.id,
      toolName: 'todo_write',
      content: 'ok',
      success: true,
      metadata: { done: 1, total: 1, active: 0, pending: 0 },
    }
  },
}

function makeRequest(model: string) {
  return {
    mode: 'coding' as const,
    messages: [
      { role: 'system' as const, content: 'sys' },
      { role: 'user' as const, content: '完成任务' },
    ],
    model,
    thinkingMode: false,
    reasoningEffort: 'off' as const,
    temperature: 0.7,
    maxTokens: 4096,
    tools: [],
  }
}

function makeHandlers() {
  return { onChunk: vi.fn(), signal: undefined, yoloMode: false, autoModeLevel: 'off' as const }
}

async function runWithModel(model: string) {
  mockCall.mockReset()
  mockCall
    .mockResolvedValueOnce({
      finishReason: 'tool_calls',
      content: '',
      reasoningContent: '',
      toolCalls: [{ id: 'tc1', name: 'todo_write', arguments: {} }],
      emitted: true,
    })
    .mockResolvedValueOnce({
      finishReason: 'stop',
      content: 'Done!',
      reasoningContent: '',
      toolCalls: [],
      emitted: true,
    })
  const handlers = makeHandlers()
  await agentLoop('sk-test', 'https://api.deepseek.com/v1', makeRequest(model) as never, handlers as never)
  const secondMessages = mockCall.mock.calls[1]?.[3] as Array<{ role: string; content: string }>
  return secondMessages
}

describe('agentLoop — Pro leading-only 中段指令兼容', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    configureAgentLoop({ maxToolRounds: 30, planningEnabled: false })
    toolRegistry.register(todoTool)
  })

  it('Pro 会话中段完成指令使用 role=user，不插入中途 system', async () => {
    const msgs = await runWithModel('deepseek-v4-pro')
    const instruction = msgs.find((m) => m.role !== 'system' && m.content.includes('所有任务已标记为完成'))
    expect(instruction?.role).toBe('user')
    expect(instruction?.content).toContain('[系统指令')
  })

  it('Flash 会话仍使用 in-history system 指令', async () => {
    const msgs = await runWithModel('deepseek-flash')
    const instruction = msgs.find((m) => m.content.includes('所有任务已标记为完成'))
    expect(instruction?.role).toBe('system')
  })
})
