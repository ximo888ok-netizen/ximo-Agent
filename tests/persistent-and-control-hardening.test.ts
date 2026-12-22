import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  PersistentSessionTracker,
  PERSISTENT_VERIFIED_TOKEN,
} from '@main/deepseek/persistent-loop'
import { doBatchActions } from '@main/tools/ComputerUse/cu-batch-action'
import { desktopEngineBridge } from '@main/tools/ComputerUse/DesktopEngineBridge'
import type { ToolCall, ToolResult } from '@shared/types'

describe('持续模式与电脑操控深度硬化回归测试', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('PersistentSessionTracker 识别 .bat/.py/.cmd 封装校验命令、bg_start 与 browser_screenshot，避免误拦真校验', () => {
    const tracker = new PersistentSessionTracker()

    // 先写入代码 → 标记为脏改动
    tracker.recordToolRound(
      [{ id: 't1', name: 'file_write', arguments: { filePath: 'rust/src/main.rs' } }],
      [{ toolCallId: 't1', toolName: 'file_write', content: 'ok', success: true }],
    )
    expect(tracker.dirtySinceLastVerify).toBe(true)

    // 运行 Windows 封装脚本 `cargo.bat test` → 应被识别为真实校验并洗白脏标记
    tracker.recordToolRound(
      [{ id: 't2', name: 'terminal_exec', arguments: { command: 'cargo.bat test --workspace' } }],
      [{ toolCallId: 't2', toolName: 'terminal_exec', content: 'test result: ok', success: true }],
    )
    expect(tracker.dirtySinceLastVerify).toBe(false)
    expect(tracker.verificationsPassed.length).toBe(1)

    // 再改动文件，然后通过 browser_screenshot 验证 → 也应洗白脏标记
    tracker.recordToolRound(
      [{ id: 't3', name: 'file_edit', arguments: { filePath: 'src/App.tsx' } }],
      [{ toolCallId: 't3', toolName: 'file_edit', content: 'ok', success: true }],
    )
    expect(tracker.dirtySinceLastVerify).toBe(true)
    tracker.recordToolRound(
      [{ id: 't4', name: 'browser_screenshot', arguments: {} }],
      [{ toolCallId: 't4', toolName: 'browser_screenshot', content: 'captured', success: true }],
    )
    expect(tracker.dirtySinceLastVerify).toBe(false)

    // 带验证标记时门控应放行
    const decision = tracker.evaluateStopGate(`已完成全部改动与实测。\n${PERSISTENT_VERIFIED_TOKEN}`, '重构项目', 5)
    expect(decision.allowStop).toBe(true)
    expect(decision.reason).toBe('verified_clean')
  })

  it('PersistentSessionTracker 发现未完成 TODO 或改后未测时，即便模型输出了 PERSISTENT_VERIFIED 也强制拦截', () => {
    const tracker = new PersistentSessionTracker()
    tracker.recordToolRound(
      [
        { id: 't1', name: 'file_write', arguments: { filePath: 'src/core.ts' } },
        { id: 't2', name: 'todo_write', arguments: {} },
      ],
      [
        { toolCallId: 't1', toolName: 'file_write', content: 'ok', success: true },
        { toolCallId: 't2', toolName: 'todo_write', content: 'ok', success: true, metadata: { total: 5, done: 3, active: 1, pending: 1 } },
      ],
    )

    const d1 = tracker.evaluateStopGate(`全部搞定！${PERSISTENT_VERIFIED_TOKEN}`, '完成全部 5 项', 3)
    expect(d1.allowStop).toBe(false)
    expect(d1.reason).toBe('incomplete_todos')
  })

  it('doBatchActions 在原生 input_batch 遇到非急停异常时自动降级逐步执行，遇到 user_takeover/emergency_stop 立即硬停', async () => {
    vi.spyOn(desktopEngineBridge, 'ready', 'get').mockReturnValue(true)

    // 场景 1：原生引擎临时出错 → 平滑降级单步执行器
    vi.spyOn(desktopEngineBridge, 'command').mockRejectedValueOnce(new Error('pipe closed'))
    const runner = vi.fn(async (tc: ToolCall): Promise<ToolResult> => ({
      toolCallId: tc.id,
      toolName: 'computer_use',
      content: `step ${tc.arguments.action} ok`,
      success: true,
    }))

    const fallbackRes = await doBatchActions(
      {
        id: 'b1',
        name: 'computer_use',
        arguments: {
          action: 'batch',
          steps: [
            { action: 'mouse_click', x: 100, y: 100 },
            { action: 'key_press', keys: ['Enter'] },
          ],
        },
      },
      runner,
    )
    expect(fallbackRes.success).toBe(true)
    expect(runner).toHaveBeenCalledTimes(2)

    // 场景 2：检测到双 Esc 急停 → 绝不降级继续点，立刻硬中止
    vi.spyOn(desktopEngineBridge, 'command').mockRejectedValueOnce(new Error('已被中断 (emergency_stop)'))
    const runner2 = vi.fn()
    const stopRes = await doBatchActions(
      {
        id: 'b2',
        name: 'computer_use',
        arguments: {
          action: 'batch',
          steps: [{ action: 'mouse_click', x: 200, y: 200 }],
        },
      },
      runner2,
    )
    expect(stopRes.success).toBe(false)
    expect(stopRes.metadata?.interrupted).toBe(true)
    expect(runner2).not.toHaveBeenCalled()
  })
})
