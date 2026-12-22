/**
 * wsl-batch-action — WSL 隔离桌面批量原子动作（适配 DeepSeek-V4.1-Flash-1214）
 *
 * 将「窗口聚焦 → 点击输入框 → 粘贴文本 → 回车」等多步 GUI 动作合并为单次工具调用：
 * - 最多 10 步顺序执行，遇错即停，避免盲点扩散
 * - 全部步骤完成后仅截一次终态画面，大幅降低长程桌面任务的往返延迟与 Token 消耗
 */

import type { ToolCall, ToolResult } from '@shared/types'
import { agentWorkspaceManager } from './AgentWorkspaceManager'

export interface WslBatchStep {
  action: string
  x?: number
  y?: number
  x2?: number
  y2?: number
  w?: number
  h?: number
  button?: 'left' | 'right' | 'middle'
  direction?: 'up' | 'down' | 'left' | 'right'
  amount?: number
  keys?: string
  text?: string
  op?: 'activate' | 'close' | 'move' | 'resize' | 'minimize' | 'maximize' | 'restore'
  window_id?: string
  title?: string
  ms?: number
}

const MAX_BATCH_STEPS = 10
const ALLOWED_BATCH_ACTIONS = new Set([
  'click', 'double_click', 'mouse_move', 'drag', 'scroll',
  'key_press', 'key_down', 'key_up', 'type', 'paste', 'window_op', 'wait',
])

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function runSingleWslStep(step: WslBatchStep): Promise<{ ok: boolean; label: string; error?: string }> {
  const x = Number(step.x) || 0
  const y = Number(step.y) || 0
  switch (step.action) {
    case 'wait': {
      const ms = Math.max(50, Math.min(Number(step.ms) || 400, 5000))
      await sleep(ms)
      return { ok: true, label: `wait(${ms}ms)` }
    }
    case 'click': {
      const btn = step.button || 'left'
      const ok = await agentWorkspaceManager.click(x, y, btn)
      return { ok, label: `click(${x},${y})`, error: ok ? undefined : '点击失败' }
    }
    case 'double_click': {
      const ok = await agentWorkspaceManager.doubleClick(x, y)
      return { ok, label: `double_click(${x},${y})`, error: ok ? undefined : '双击失败' }
    }
    case 'mouse_move': {
      const ok = await agentWorkspaceManager.mouseMove(x, y)
      return { ok, label: `mouse_move(${x},${y})`, error: ok ? undefined : '移动失败' }
    }
    case 'drag': {
      const x2 = Number(step.x2) || 0
      const y2 = Number(step.y2) || 0
      const ok = await agentWorkspaceManager.drag(x, y, x2, y2)
      return { ok, label: `drag(${x},${y}->${x2},${y2})`, error: ok ? undefined : '拖拽失败' }
    }
    case 'scroll': {
      const dir = step.direction || 'down'
      const amt = Number(step.amount) || 3
      const ok = await agentWorkspaceManager.scroll(dir, amt)
      return { ok, label: `scroll(${dir},${amt})`, error: ok ? undefined : '滚动失败' }
    }
    case 'key_press': {
      if (!step.keys) return { ok: false, label: 'key_press', error: '缺少 keys 参数' }
      const ok = await agentWorkspaceManager.keyPress(step.keys)
      return { ok, label: `key_press(${step.keys})`, error: ok ? undefined : '按键失败' }
    }
    case 'key_down': {
      if (!step.keys) return { ok: false, label: 'key_down', error: '缺少 keys 参数' }
      const ok = await agentWorkspaceManager.keyDown(step.keys)
      return { ok, label: `key_down(${step.keys})`, error: ok ? undefined : '按下失败' }
    }
    case 'key_up': {
      if (!step.keys) return { ok: false, label: 'key_up', error: '缺少 keys 参数' }
      const ok = await agentWorkspaceManager.keyUp(step.keys)
      return { ok, label: `key_up(${step.keys})`, error: ok ? undefined : '松开失败' }
    }
    case 'type': {
      if (!step.text) return { ok: false, label: 'type', error: '缺少 text 参数' }
      const ok = await agentWorkspaceManager.typeText(step.text)
      return { ok, label: `type(${step.text.slice(0, 20)})`, error: ok ? undefined : '输入失败' }
    }
    case 'paste': {
      if (!step.text) return { ok: false, label: 'paste', error: '缺少 text 参数' }
      const ok = await agentWorkspaceManager.pasteText(step.text)
      return { ok, label: `paste(${step.text.slice(0, 20)})`, error: ok ? undefined : '粘贴失败' }
    }
    case 'window_op': {
      if (!step.op) return { ok: false, label: 'window_op', error: '缺少 op 参数' }
      const r = await agentWorkspaceManager.windowOp(
        step.op,
        { windowId: step.window_id, title: step.title },
        { x: step.x, y: step.y, w: step.w, h: step.h },
      )
      return { ok: r.success, label: `window_op(${step.op})`, error: r.error }
    }
    default:
      return { ok: false, label: step.action, error: `batch 不支持的动作: ${step.action}` }
  }
}

export async function handleWslBatchAction(
  toolCall: ToolCall,
  nativeMultimodal: boolean,
): Promise<ToolResult> {
  const rawSteps = toolCall.arguments.steps
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return { toolCallId: toolCall.id, toolName: 'wsl_desktop', content: '', success: false, error: 'batch 需要非空 steps 数组' }
  }
  if (rawSteps.length > MAX_BATCH_STEPS) {
    return { toolCallId: toolCall.id, toolName: 'wsl_desktop', content: '', success: false, error: `batch 单次最多 ${MAX_BATCH_STEPS} 步（当前 ${rawSteps.length} 步）` }
  }

  const steps = rawSteps as WslBatchStep[]
  for (let i = 0; i < steps.length; i++) {
    const act = steps[i]?.action
    if (!act || !ALLOWED_BATCH_ACTIONS.has(act)) {
      return { toolCallId: toolCall.id, toolName: 'wsl_desktop', content: '', success: false, error: `第 ${i + 1} 步动作 "${String(act)}" 不允许在 batch 中执行` }
    }
  }

  const logs: string[] = []
  let failedError: string | undefined
  for (let i = 0; i < steps.length; i++) {
    const res = await runSingleWslStep(steps[i])
    if (res.ok) {
      logs.push(`${i + 1}. ✅ ${res.label}`)
      if (i < steps.length - 1 && steps[i].action !== 'wait') await sleep(120)
    } else {
      failedError = `第 ${i + 1} 步 ${res.label} 失败：${res.error || '未知错误'}`
      logs.push(`${i + 1}. ❌ ${failedError}`)
      break
    }
  }

  const autoShot = await agentWorkspaceManager.screenshotWithMeta().catch(() => null)
  const visionTip = nativeMultimodal && autoShot?.dataUrl
    ? '\n📸 终态画面已随原生多模态直传给你，可直接基于当前画面继续规划。'
    : autoShot?.savedPath
      ? `\n📸 终态截图已留存：${autoShot.savedPath}`
      : ''

  return {
    toolCallId: toolCall.id,
    toolName: 'wsl_desktop',
    content: `批量执行（${logs.length}/${steps.length}）：\n${logs.join('\n')}${visionTip}`,
    success: !failedError,
    ...(failedError ? { error: failedError } : {}),
    ...(autoShot?.dataUrl ? { screenshot: autoShot.dataUrl } : {}),
    metadata: {
      action: 'batch',
      stepsTotal: steps.length,
      stepsExecuted: logs.length,
      ...(autoShot?.savedPath ? { screenshotPath: autoShot.savedPath } : {}),
    },
  }
}
