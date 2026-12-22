import { describe, it, expect } from 'vitest'
import type { StreamingSegment } from '@shared/types'
import {
  extractFinalAnswer,
  extractLiveAnswer,
  computePersistSegments,
} from '@renderer/store/streaming-helpers'
import { processItemsFromSegments } from '@renderer/lib/transcriptAdapter/orderedProcess'
import { partitionTurnItems } from '@renderer/lib/transcriptGrouping'
import { cleanShellSummary } from '@renderer/lib/transcriptAdapter/toolMeta'
import { summarizeReasoningTitle } from '@renderer/components/transcript/ReasoningText'

describe('对话事件流清晰度与图 1 交错顺序一致性', () => {
  const multiRoundSegments: StreamingSegment[] = [
    {
      reasoning: '先检查磁盘空间和目录现状。',
      content: '我先了解磁盘和环境现状，再编写扫描脚本。',
      toolCalls: [
        {
          name: 'terminal_exec',
          status: 'done',
          args: JSON.stringify({ command: 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-PSDrive"' }),
          result: 'C: 164GB',
          toolCallId: 'tc-1',
          startedAt: 1000,
          durationMs: 320,
        },
      ],
      events: [
        { type: 'reasoning', text: '先检查磁盘空间和目录现状。' },
        { type: 'content', text: '我先了解磁盘和环境现状，再编写扫描脚本。' },
        {
          type: 'tool',
          toolName: 'terminal_exec',
          toolCallId: 'tc-1',
          args: JSON.stringify({ command: 'powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-PSDrive"' }),
          result: 'C: 164GB',
          status: 'done',
          durationMs: 320,
        },
      ],
    },
    {
      reasoning: '第一条命令成功，第二条报错，需要处理错误并给出最终扫描总结。',
      content: '扫描完成：C 盘剩余 16.4GB，建议清理临时目录。',
      toolCalls: [
        {
          name: 'terminal_exec',
          status: 'error',
          args: JSON.stringify({ command: 'dir X:\\missing' }),
          result: 'Path not found',
          toolCallId: 'tc-2',
          startedAt: 2000,
          durationMs: 145,
        },
      ],
      events: [
        { type: 'reasoning', text: '第一条命令成功，第二条报错，需要处理错误并给出最终扫描总结。' },
        {
          type: 'tool',
          toolName: 'terminal_exec',
          toolCallId: 'tc-2',
          args: JSON.stringify({ command: 'dir X:\\missing' }),
          result: 'Path not found',
          status: 'error',
          durationMs: 145,
        },
        { type: 'content', text: '扫描完成：C 盘剩余 16.4GB，建议清理临时目录。' },
      ],
    },
  ]

  it('extractFinalAnswer 只保留最终结论，剥离前置过程旁白', () => {
    expect(extractFinalAnswer(multiRoundSegments)).toBe('扫描完成：C 盘剩余 16.4GB，建议清理临时目录。')
  })

  it('extractLiveAnswer 在工具仍处于尾部时不泄露过时旁白到正文区', () => {
    const midStream: StreamingSegment[] = [multiRoundSegments[0]]
    expect(extractLiveAnswer(midStream)).toBe('')
    expect(extractLiveAnswer(multiRoundSegments)).toBe('扫描完成：C 盘剩余 16.4GB，建议清理临时目录。')
  })

  it('processItemsFromSegments 按真实发生顺序交错输出思考、正文段落与带耗时/错误态工具项', () => {
    const items = processItemsFromSegments(
      multiRoundSegments,
      'msg-1',
      undefined,
      { isStreaming: false, model: 'deepseek-v4.1-flash' },
    )
    expect(items.map((i) => i.kind)).toEqual(['assistant', 'assistant', 'tool', 'assistant', 'tool', 'assistant'])
    const firstProse = items[1]
    const lastProse = items[5]
    expect(firstProse.kind === 'assistant' && firstProse.text).toBe('我先了解磁盘和环境现状，再编写扫描脚本。')
    expect(firstProse.kind === 'assistant' && firstProse.model).toBe('deepseek-v4.1-flash')
    expect(lastProse.kind === 'assistant' && lastProse.text).toBe('扫描完成：C 盘剩余 16.4GB，建议清理临时目录。')
    expect(lastProse.kind === 'assistant' && lastProse.model).toBeUndefined()

    const tool1 = items[2]
    const tool2 = items[4]
    expect(tool1.kind === 'tool' && tool1.durationMs).toBe(320)
    expect(tool1.kind === 'tool' && tool1.summary).toBe('Get-PSDrive')
    expect(tool2.kind === 'tool' && tool2.status).toBe('error')
    expect(tool2.kind === 'tool' && tool2.durationMs).toBe(145)

    // 验证 partitionTurnItems 真正拆成「过程 ↔ 正文 ↔ 过程 ↔ 正文」的交错多段，而不是把过程全堆顶部
    const segments = partitionTurnItems(items)
    expect(segments.length).toBe(2)
    expect(segments[0].processItems.length).toBe(1)
    expect(segments[0].outsideItems.length).toBe(1)
    expect(segments[1].processItems.length).toBe(3)
    expect(segments[1].outsideItems.length).toBe(1)
  })

  it('历史/已取消会话末尾停在 reasoning 或 calling 工具时，绝不残留假“正在思考/执行中”', () => {
    const cancelledSegments: StreamingSegment[] = [
      {
        reasoning: '正准备检查目录...',
        content: '先看下目录。',
        toolCalls: [
          { name: 'file_list', status: 'calling', args: '{"path":"."}', toolCallId: 'tc-cancel' },
        ],
        events: [
          { type: 'content', text: '先看下目录。' },
          { type: 'tool', toolName: 'file_list', toolCallId: 'tc-cancel', args: '{"path":"."}', status: 'calling' },
          { type: 'reasoning', text: '正准备检查目录...' },
        ],
      },
    ]

    const historical = processItemsFromSegments(cancelledSegments, 'msg-hist', undefined, { isStreaming: false })
    for (const item of historical) {
      if (item.kind === 'assistant') {
        expect(item.streaming).toBe(false)
        expect(item.reasoningComplete).toBe(true)
      }
      if (item.kind === 'tool') {
        expect(item.status).not.toBe('running')
      }
    }

    const active = processItemsFromSegments(cancelledSegments, 'msg-live', undefined, { isStreaming: true })
    const tailReasoning = active[active.length - 1]
    expect(tailReasoning.kind === 'assistant' && tailReasoning.streaming).toBe(true)
    expect(tailReasoning.kind === 'assistant' && tailReasoning.reasoningComplete).toBe(false)
  })

  it('单段带工具任务也保留 segments 持久化，消除结束瞬间布局跳变', () => {
    const singleSeg = [multiRoundSegments[0]]
    const persisted = computePersistSegments(singleSeg)
    expect(persisted).toBeDefined()
    expect(persisted?.length).toBe(1)
    expect(persisted?.[0].toolCalls[0].durationMs).toBe(320)
  })

  it('cleanShellSummary 剥离 PowerShell/cmd 样板参数壳', () => {
    expect(
      cleanShellSummary('powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-PSDrive -PSProvider FileSystem"'),
    ).toBe('Get-PSDrive -PSProvider FileSystem')
    expect(cleanShellSummary('cmd /c "dir D:\\ximo"')).toBe('dir D:\\ximo')
  })

  it('summarizeReasoningTitle 提炼简洁单行思考摘要', () => {
    expect(summarizeReasoningTitle('先检查目录结构。\n然后再决定要不要写脚本。')).toBe('先检查目录结构')
  })
})
