import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  DS_MODEL_FLASH,
  DS_MODEL_PRO,
  DS_FLASH_BUILD,
  normalizeModelId,
  isNativeMultimodalModel,
  supportsParallelToolCalls
} from '../../src/shared/models'
import {
  resolveConflictLane,
  runParallelToolBatch
} from '../../src/main/deepseek/parallel-scheduler'
import { ComputerUseGuard } from '../../src/main/deepseek/computer-use-guard'
import { buildRequestBody } from '../../src/main/deepseek/api-request-builder'
import { callDeepSeekStream } from '../../src/main/deepseek/api'
import { doBatchActions, MAX_BATCH_STEPS } from '../../src/main/tools/ComputerUse/cu-batch-action'
import type { ToolCall, ToolResult } from '../../src/shared/types'

function makeCall(id: string, name: string, args: Record<string, unknown> = {}): ToolCall {
  return { id, name, arguments: args }
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

describe('DeepSeek-V4.1-Flash-1214 模型能力与别名归一化', () => {
  it('将历史与 1214 版本别名归一化到 deepseek-flash', () => {
    expect(DS_FLASH_BUILD).toBe('V4.1-Flash-1214')
    expect(normalizeModelId('deepseek-v4-flash')).toBe(DS_MODEL_FLASH)
    expect(normalizeModelId('deepseek-v4.1-flash')).toBe(DS_MODEL_FLASH)
    expect(normalizeModelId('deepseek-v4.1-flash-1214')).toBe(DS_MODEL_FLASH)
  })

  it('精确识别原生多模态与原生并行工具能力', () => {
    expect(isNativeMultimodalModel(DS_MODEL_FLASH)).toBe(true)
    expect(isNativeMultimodalModel('deepseek-v4.1-flash-1214')).toBe(true)
    expect(isNativeMultimodalModel(DS_MODEL_PRO)).toBe(false)
    expect(isNativeMultimodalModel('custom-text-model')).toBe(false)

    expect(supportsParallelToolCalls(DS_MODEL_FLASH)).toBe(true)
    expect(supportsParallelToolCalls(DS_MODEL_PRO)).toBe(true)
    expect(supportsParallelToolCalls('custom-model')).toBe(false)
  })
})

describe('parallel-scheduler — 冲突安全并行工具调度', () => {
  it('正确划分只读/GUI/同文件写/Git/终端泳道', () => {
    expect(resolveConflictLane(makeCall('1', 'file_read', { filePath: 'a.ts' }))).toBeNull()
    expect(resolveConflictLane(makeCall('2', 'web_search', { query: 'ds' }))).toBeNull()
    expect(resolveConflictLane(makeCall('3', 'computer_use', { action: 'mouse_click' }))).toBe('gui')
    expect(resolveConflictLane(makeCall('4', 'browser_click', { selector: '#ok' }))).toBe('gui')
    expect(resolveConflictLane(makeCall('5', 'git_operations', { action: 'status' }))).toBe('git')
    expect(resolveConflictLane(makeCall('6', 'file_edit', { filePath: './a.ts' })))
      .toBe(resolveConflictLane(makeCall('7', 'file_write', { filePath: 'a.ts' })))
    expect(resolveConflictLane(makeCall('8', 'file_edit', { filePath: 'a.ts' })))
      .not.toBe(resolveConflictLane(makeCall('9', 'file_edit', { filePath: 'b.ts' })))
  })

  it('只读工具并发执行且严格保持原始下标顺序', async () => {
    let active = 0
    let maxActive = 0
    const calls = [
      makeCall('1', 'file_read', { filePath: 'a.ts' }),
      makeCall('2', 'file_read', { filePath: 'b.ts' }),
      makeCall('3', 'web_search', { query: 'q' })
    ]

    const res = await runParallelToolBatch(calls, async (tc, i) => {
      active++
      maxActive = Math.max(maxActive, active)
      await delay((3 - i) * 15)
      active--
      return tc.id
    })

    expect(maxActive).toBeGreaterThan(1)
    expect(res.map((r) => (r.status === 'fulfilled' ? r.value : 'err'))).toEqual(['1', '2', '3'])
  })

  it('GUI 泳道严格按因果序串行，同时与只读工具并发', async () => {
    const order: string[] = []
    let guiInFlight = 0
    let guiOverlap = false
    let readRanDuringGui = false

    const calls = [
      makeCall('g1', 'computer_use', { action: 'mouse_click', x: 10, y: 10 }),
      makeCall('r1', 'file_read', { filePath: 'notes.md' }),
      makeCall('g2', 'computer_use', { action: 'key_type', text: 'hi' }),
      makeCall('g3', 'computer_use', { action: 'screenshot' })
    ]

    const res = await runParallelToolBatch(calls, async (tc) => {
      if (tc.name === 'computer_use') {
        guiInFlight++
        if (guiInFlight > 1) guiOverlap = true
        order.push(`start:${tc.id}`)
        await delay(20)
        order.push(`end:${tc.id}`)
        guiInFlight--
      } else {
        await delay(5)
        if (guiInFlight > 0) readRanDuringGui = true
        order.push(`read:${tc.id}`)
      }
      return tc.id
    })

    expect(guiOverlap).toBe(false)
    expect(readRanDuringGui).toBe(true)
    // g1 必须早于 g2 结束，g2 必须早于 g3 开始
    expect(order.indexOf('end:g1')).toBeLessThan(order.indexOf('start:g2'))
    expect(order.indexOf('end:g2')).toBeLessThan(order.indexOf('start:g3'))
    expect(res.map((r) => (r.status === 'fulfilled' ? r.value : ''))).toEqual(['g1', 'r1', 'g2', 'g3'])
  })

  it('同文件写操作串行防竞态，不同文件写操作可并发', async () => {
    let sameFileActive = 0
    let sameFileOverlap = false
    let diffFileMaxActive = 0
    let totalActive = 0

    const calls = [
      makeCall('w1', 'file_edit', { filePath: 'same.ts' }),
      makeCall('w2', 'file_edit', { filePath: 'same.ts' }),
      makeCall('w3', 'file_edit', { filePath: 'other.ts' })
    ]

    await runParallelToolBatch(calls, async (tc) => {
      totalActive++
      diffFileMaxActive = Math.max(diffFileMaxActive, totalActive)
      if (tc.arguments.filePath === 'same.ts') {
        sameFileActive++
        if (sameFileActive > 1) sameFileOverlap = true
      }
      await delay(20)
      if (tc.arguments.filePath === 'same.ts') sameFileActive--
      totalActive--
      return tc.id
    })

    expect(sameFileOverlap).toBe(false)
    expect(diffFileMaxActive).toBe(2)
  })

  it('单工具抛错隔离，不中断同批其余工具', async () => {
    const calls = [makeCall('1', 'file_read'), makeCall('2', 'file_read')]
    const res = await runParallelToolBatch(calls, async (tc) => {
      if (tc.id === '1') throw new Error('boom')
      return 'ok'
    })
    expect(res[0].status).toBe('rejected')
    expect(res[1]).toEqual({ status: 'fulfilled', value: 'ok' })
  })
})

describe('ComputerUseGuard — 长程桌面操控防卡死保护', () => {
  let guard: ComputerUseGuard
  beforeEach(() => { guard = new ComputerUseGuard() })

  it('连续 3 轮重复相同交互动作触发纠偏并自动重置', () => {
    const call = [makeCall('1', 'computer_use', { action: 'mouse_click', x: 100, y: 200, stateId: 's1' })]
    const ok: ToolResult[] = [{ toolCallId: '1', toolName: 'computer_use', content: 'ok', success: true }]

    expect(guard.recordRound(call, ok)).toBeNull()
    // 即使 stateId 变化也应识别为同一重复动作
    const call2 = [makeCall('2', 'computer_use', { action: 'mouse_click', x: 100, y: 200, stateId: 's2' })]
    expect(guard.recordRound(call2, ok)).toBeNull()
    const hint = guard.recordRound(call2, ok)
    expect(hint).toContain('连续 3 轮重复')
    // 触发后计数归零，不会立即刷屏
    expect(guard.recordRound(call2, ok)).toBeNull()
  })

  it('纯观测动作（screenshot / observe）不误报为卡死', () => {
    const shot = [makeCall('1', 'computer_use', { action: 'screenshot' })]
    const ok: ToolResult[] = [{ toolCallId: '1', toolName: 'computer_use', content: 'ok', success: true }]
    expect(guard.recordRound(shot, ok)).toBeNull()
    expect(guard.recordRound(shot, ok)).toBeNull()
    expect(guard.recordRound(shot, ok)).toBeNull()
    expect(guard.recordRound(shot, ok)).toBeNull()
  })

  it('连续 3 轮 GUI 失败触发恢复提示', () => {
    const failRes: ToolResult[] = [{ toolCallId: '1', toolName: 'computer_use', content: '', success: false, error: 'not found' }]
    expect(guard.recordRound([makeCall('1', 'computer_use', { action: 'click_element', ref: '@e1' })], failRes)).toBeNull()
    expect(guard.recordRound([makeCall('2', 'computer_use', { action: 'click_element', ref: '@e2' })], failRes)).toBeNull()
    const hint = guard.recordRound([makeCall('3', 'computer_use', { action: 'click_element', ref: '@e3' })], failRes)
    expect(hint).toContain('连续 3 轮桌面/界面操作均失败')
  })
})

describe('buildRequestBody — V4.1-Flash-1214 瞬态原生多模态画面帧', () => {
  const baseMsgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'open app' }
  ]

  it('deepseek-flash 附带瞬态 image_url user 消息且不修改原 messages 数组', () => {
    const body = buildRequestBody(
      DS_MODEL_FLASH, baseMsgs, undefined, false, 'off', 0.7, 4096, undefined,
      { dataUrl: 'data:image/png;base64,AAAA', source: 'computer_use(screenshot)' }
    )
    expect(baseMsgs).toHaveLength(2)
    const sent = body.messages as Array<{ role: string; content: unknown }>
    expect(sent).toHaveLength(3)
    expect(sent[2].role).toBe('user')
    expect(Array.isArray(sent[2].content)).toBe(true)
    const parts = sent[2].content as Array<Record<string, unknown>>
    expect(parts[1]).toEqual({ type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } })
  })

  it('非多模态模型（deepseek-v4-pro）自动忽略瞬态画面帧，保持纯文本请求', () => {
    const body = buildRequestBody(
      DS_MODEL_PRO, baseMsgs, undefined, false, 'off', 0.7, 4096, undefined,
      { dataUrl: 'data:image/png;base64,AAAA', source: 'computer_use(screenshot)' }
    )
    const sent = body.messages as Array<{ role: string; content: unknown }>
    expect(sent).toHaveLength(2)
  })

  it('callDeepSeekStream 在中转端点因瞬态画面帧返回 400 时自动降级纯文本重试一次', async () => {
    const seenBodies: Array<Record<string, unknown>> = []
    const ssePayload = 'data: {"choices":[{"delta":{"content":"fallback ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n'
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const parsed = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>
      seenBodies.push(parsed)
      if (seenBodies.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'image_url unsupported on relay' } }), { status: 400 })
      }
      return new Response(ssePayload, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
    })

    try {
      const res = await callDeepSeekStream(
        'sk-test', 'https://api.deepseek.com/v1', DS_MODEL_FLASH, baseMsgs, undefined,
        false, 'off', 0.7, 1024, { onChunk: vi.fn() }, undefined,
        { dataUrl: 'data:image/png;base64,AAAA', source: 'computer_use(screenshot)' }
      )
      expect(res.finishReason).toBe('stop')
      expect(res.content).toBe('fallback ok')
      expect(seenBodies).toHaveLength(2)
      expect((seenBodies[0].messages as unknown[]).length).toBe(3)
      expect((seenBodies[1].messages as unknown[]).length).toBe(2)
    } finally {
      fetchSpy.mockRestore()
    }
  })
})

describe('ComputerUseTool batch — 长程批量微动作', () => {
  it('按序执行多步微动作、自动传递 stateId 并返回最后一帧截图', async () => {
    const seenStateIds: string[] = []
    const runner = vi.fn(async (stepCall: ToolCall): Promise<ToolResult> => {
      seenStateIds.push(String(stepCall.arguments.stateId || ''))
      if (stepCall.arguments.action === 'observe') {
        return { toolCallId: stepCall.id, toolName: 'computer_use', content: 'observed', success: true, metadata: { stateId: 'st_42' } }
      }
      if (stepCall.arguments.action === 'screenshot') {
        return { toolCallId: stepCall.id, toolName: 'computer_use', content: 'shot ok', success: true, screenshot: 'data:image/png;base64,FINAL' }
      }
      return { toolCallId: stepCall.id, toolName: 'computer_use', content: 'clicked', success: true }
    })

    const res = await doBatchActions(
      makeCall('b1', 'computer_use', {
        action: 'batch',
        steps: [
          { action: 'observe' },
          { action: 'click_element', ref: '@e2' },
          { action: 'screenshot' }
        ]
      }),
      runner
    )

    expect(res.success).toBe(true)
    expect(runner).toHaveBeenCalledTimes(3)
    expect(seenStateIds).toEqual(['', 'st_42', 'st_42'])
    expect(res.screenshot).toBe('data:image/png;base64,FINAL')
    expect(res.metadata?.completed).toBe(3)
  })

  it('遇错立即中止并报告已执行步数', async () => {
    const runner = vi.fn(async (stepCall: ToolCall): Promise<ToolResult> => {
      if (stepCall.arguments.action === 'click_element') {
        return { toolCallId: stepCall.id, toolName: 'computer_use', content: '', success: false, error: '元素未找到' }
      }
      return { toolCallId: stepCall.id, toolName: 'computer_use', content: 'ok', success: true }
    })

    const res = await doBatchActions(
      makeCall('b2', 'computer_use', {
        action: 'batch',
        steps: [
          { action: 'observe' },
          { action: 'click_element', ref: '@e99' },
          { action: 'key_press', keys: ['Enter'] }
        ]
      }),
      runner
    )

    expect(res.success).toBe(false)
    expect(runner).toHaveBeenCalledTimes(2)
    expect(res.metadata?.completed).toBe(1)
    expect(res.metadata?.failedStep).toBe(2)
  })

  it('拦截空步骤、嵌套 batch 和超限步骤', async () => {
    const noop = vi.fn()
    const empty = await doBatchActions(makeCall('b3', 'computer_use', { action: 'batch', steps: [] }), noop)
    expect(empty.success).toBe(false)

    const nested = await doBatchActions(makeCall('b4', 'computer_use', { action: 'batch', steps: [{ action: 'batch' }] }), noop)
    expect(nested.success).toBe(false)

    const tooMany = await doBatchActions(
      makeCall('b5', 'computer_use', {
        action: 'batch',
        steps: Array.from({ length: MAX_BATCH_STEPS + 1 }, () => ({ action: 'wait' }))
      }),
      noop
    )
    expect(tooMany.success).toBe(false)
    expect(noop).not.toHaveBeenCalled()
  })
})
