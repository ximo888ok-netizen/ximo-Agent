/**
 * ComputerUse 批量微序列动作（batch）
 *
 * 面向 DeepSeek-V4.1-Flash-1214 长程 Computer Use：
 * 允许模型在单次工具调用内原子串行执行最多 10 个确定性微步骤
 * （例如 click_element → set_text → key_press → wait → screenshot），
 * 遇错立即中止并返回进度摘要与最后一帧截图，大幅减少长程 GUI 操控的模型往返次数。
 */

import type { ToolCall, ToolResult } from '@shared/types'
import { desktopEngineBridge } from './DesktopEngineBridge'
import { computerOverlay } from '@main/ComputerOverlay/overlay-manager'
import { mapCapturePointToScreen, recordFullScreenCapture } from './cu-coord-mapper'
import { isSafetyInterruptError } from './cu-helpers'

/** 单次 batch 允许的最大步骤数，防止模型一次塞入过长盲操序列 */
export const MAX_BATCH_STEPS = 10

const NATIVE_BATCH_CMD_MAP: Record<string, string> = {
  mouse_click: 'mouse_click',
  mouse_move: 'mouse_move',
  mouse_drag: 'mouse_drag',
  mouse_scroll: 'mouse_scroll',
  key_press: 'key_press',
  key_type: 'key_type',
  screenshot: 'capture',
}

function toNativeBatchStep(step: BatchStepSpec): Record<string, unknown> | null {
  const cmd = NATIVE_BATCH_CMD_MAP[step.action]
  if (!cmd) return null
  if (cmd === 'capture') {
    return { cmd: 'capture', maxDim: 1440, quality: 0.88 }
  }
  const mapped: Record<string, unknown> = { ...step, cmd }
  if (typeof step.x === 'number' && typeof step.y === 'number' && (step.x > 0 || step.y > 0)) {
    const pt = mapCapturePointToScreen(step.x, step.y)
    mapped.x = pt.x
    mapped.y = pt.y
  }
  if (cmd === 'mouse_drag' && Array.isArray(step.path)) {
    mapped.path = (step.path as Array<{ x: number; y: number }>).map((p) => {
      const pt = mapCapturePointToScreen(p.x, p.y)
      return { x: pt.x, y: pt.y }
    })
  }
  return mapped
}

export interface BatchStepSpec {
  action: string
  [key: string]: unknown
}

export type SingleActionRunner = (stepCall: ToolCall) => Promise<ToolResult>

export async function doBatchActions(
  toolCall: ToolCall,
  runSingleAction: SingleActionRunner
): Promise<ToolResult> {
  const rawSteps = toolCall.arguments.steps
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return {
      toolCallId: toolCall.id,
      toolName: 'computer_use',
      content: '',
      success: false,
      error: 'batch 操作需要非空的 steps 数组'
    }
  }

  if (rawSteps.length > MAX_BATCH_STEPS) {
    return {
      toolCallId: toolCall.id,
      toolName: 'computer_use',
      content: '',
      success: false,
      error: `batch 最多支持 ${MAX_BATCH_STEPS} 步，当前收到 ${rawSteps.length} 步，请拆分为更小的验证段`
    }
  }

  // 原生侧原子连招快路径：当常驻 Rust 引擎就绪且所有子步骤均为原生键鼠/截屏命令时，
  // 一次性整包下发，消除 N 次 Node↔Native IPC 往返，并由硬件级钩子实时监控用户接管/双 Esc 急停
  const nativeSteps = rawSteps.map((s) => (s && typeof s === 'object' ? toNativeBatchStep(s as BatchStepSpec) : null))
  if (desktopEngineBridge.ready && nativeSteps.every((s): s is Record<string, unknown> => s !== null)) {
    try {
      // 同步全屏四边泛光 + 独立虚拟光标到原生连招的目标坐标（此前快路径漏了 Overlay 视觉反馈）
      const lastPointStep = [...nativeSteps].reverse().find((s) => typeof s.x === 'number' && typeof s.y === 'number')
      void computerOverlay.emitAction({
        actionLabel: `极速连招 (${nativeSteps.length} 步)`,
        cursorTag: '连招执行',
        mode: 'turbo',
        x: typeof lastPointStep?.x === 'number' ? lastPointStep.x : undefined,
        y: typeof lastPointStep?.y === 'number' ? lastPointStep.y : undefined,
        coordSpace: 'physical',
        click: nativeSteps.some((s) => s.cmd === 'mouse_click'),
      })

      const res = await desktopEngineBridge.command<{
        ok: boolean
        completed: number
        elapsedMs?: number
        results?: Array<Record<string, unknown>>
      }>('input_batch', { steps: nativeSteps }, 20_000)

      const results = res.results ?? []
      let shot: string | undefined
      for (const r of results) {
        if (typeof r.screenshot === 'string' && r.screenshot) {
          shot = r.screenshot
          if (typeof r.width === 'number' && typeof r.height === 'number') {
            await recordFullScreenCapture(r.width, r.height)
          }
        }
      }
      // 若连招最后一步不含截屏，顺手拉取一帧变化稳定画面供模型验收
      if (!shot) {
        const cap = await desktopEngineBridge
          .command<{ width?: number; height?: number; screenshot?: string }>('wait_change', { timeoutMs: 500, maxDim: 1440, quality: 0.88 }, 2_500)
          .catch(() => null)
        if (cap?.screenshot) {
          shot = cap.screenshot
          if (cap.width && cap.height) await recordFullScreenCapture(cap.width, cap.height)
        }
      }
      const summaryLines = [
        `## ⚡ 原生极速连招完成 (${res.completed}/${rawSteps.length} 步 · ${res.elapsedMs ?? 0}ms)`,
        ...rawSteps.map((s, idx) => `- ✅ 步骤 ${idx + 1} [${String((s as BatchStepSpec)?.action)}]`),
      ]
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: summaryLines.join('\n'),
        success: true,
        displayType: 'text',
        ...(shot ? { screenshot: shot } : {}),
        metadata: {
          action: 'batch',
          engine: 'ximo-desktop-engine',
          completed: res.completed,
          total: rawSteps.length,
          elapsedMs: res.elapsedMs,
        },
      }
    } catch (e) {
      const errMsg = (e as Error).message || ''
      // 用户物理接管或双 Esc 硬急停：立即尊重中止，严禁降级续跑
      if (isSafetyInterruptError(e)) {
        return {
          toolCallId: toolCall.id,
          toolName: 'computer_use',
          content: `## ⚡ 原生连招已中止\n\n- 🛑 ${errMsg}`,
          success: false,
          error: errMsg,
          metadata: { action: 'batch', engine: 'ximo-desktop-engine', total: rawSteps.length, interrupted: true },
        }
      }
      // 非中断类引擎报错 → 平滑降级到逐步执行链路（PiBridge / Electron 兜底）
      console.warn('[ComputerUse] 原生 input_batch 失败，降级逐步执行:', errMsg)
    }
  }

  const lines: string[] = [`## ⚡ 批量桌面操作 (${rawSteps.length} 步)`]
  let lastScreenshot: string | undefined
  let lastStateId = (toolCall.arguments.stateId as string) || ''
  let completed = 0

  for (let i = 0; i < rawSteps.length; i++) {
    if (desktopEngineBridge.wasRecentlyInterrupted()) {
      lines.push(`- 🛑 第 ${i + 1} 步前检测到用户接管或双 Esc 急停，已中止后续连招`)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: false,
        error: '检测到用户接管或紧急停止，批量连招已中止',
        ...(lastScreenshot ? { screenshot: lastScreenshot } : {}),
        metadata: { action: 'batch', completed, total: rawSteps.length, interrupted: true },
      }
    }
    const step = rawSteps[i] as BatchStepSpec | null | undefined
    const stepAction = step && typeof step.action === 'string' ? step.action : ''
    if (!stepAction || stepAction === 'batch') {
      lines.push(`- ❌ 步骤 ${i + 1}: 无效的 action（${stepAction || '空'}，禁止嵌套 batch）`)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: false,
        error: `步骤 ${i + 1} 的 action 无效`,
        ...(lastScreenshot ? { screenshot: lastScreenshot } : {}),
        metadata: { action: 'batch', completed, total: rawSteps.length, stateId: lastStateId }
      }
    }

    // 若上一步产生新的 stateId 且当前步未显式指定，则自动向后传递
    const stepArgs: Record<string, unknown> = { ...step }
    if (!stepArgs.stateId && lastStateId) {
      stepArgs.stateId = lastStateId
    }

    const stepCall: ToolCall = {
      id: `${toolCall.id}_step_${i + 1}`,
      name: 'computer_use',
      arguments: stepArgs
    }

    const res = await runSingleAction(stepCall)
    if (res.screenshot) lastScreenshot = res.screenshot
    if (typeof res.metadata?.stateId === 'string' && res.metadata.stateId) {
      lastStateId = res.metadata.stateId
    }

    if (!res.success) {
      lines.push(`- ❌ 步骤 ${i + 1} [${stepAction}]: 失败 — ${res.error || res.content || '未知错误'}`)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: false,
        error: `批量操作在第 ${i + 1}/${rawSteps.length} 步 (${stepAction}) 中止：${res.error || '执行失败'}`,
        ...(lastScreenshot ? { screenshot: lastScreenshot } : {}),
        metadata: { action: 'batch', completed, failedStep: i + 1, total: rawSteps.length, stateId: lastStateId }
      }
    }

    completed++
    const summary = (res.content || '完成').split('\n')[0].slice(0, 120)
    lines.push(`- ✅ 步骤 ${i + 1} [${stepAction}]: ${summary}`)
  }

  return {
    toolCallId: toolCall.id,
    toolName: 'computer_use',
    content: lines.join('\n'),
    success: true,
    displayType: 'text',
    ...(lastScreenshot ? { screenshot: lastScreenshot } : {}),
    metadata: { action: 'batch', completed, total: rawSteps.length, stateId: lastStateId }
  }
}
