/**
 * 长程 Computer Use 循环保护器（ComputerUseGuard）
 *
 * 针对 DeepSeek-V4.1-Flash-1214 长程桌面操控（30~500 轮）设计：
 * - 追踪连续 GUI 操控轮次的动作签名与成败状态
 * - 当模型连续 3 轮重复同一非观测 GUI 动作（如反复点同一个无响应坐标/元素）
 *   或连续 3 轮全部 GUI 调用失败时，返回简明纠偏提示，促使模型重新观测画面或切换策略
 * - 一旦出现新动作或非 GUI 进展立即重置，避免误报与刷屏
 */

import type { ToolCall, ToolResult } from '@shared/types'

const GUI_TOOLS = new Set([
  'computer_use',
  'wsl_desktop',
  'desktop',
  'act_ui',
  'observe_ui',
  'browser_click',
  'browser_type',
])

/** 纯观测动作（不视为“无效重复操作”卡死） */
const PURE_OBSERVE_ACTIONS = new Set([
  'screenshot',
  'observe',
  'find_window',
  'window_list',
  'window.list',
  'app.list',
  'app.available',
  'active',
  'screen.size',
  'screen.snapshot',
  'clipboard_read',
  'clipboard.read',
  'wait',
])

/** 触发防卡死纠偏的连续阈值 */
const REPEAT_THRESHOLD = 3
const CONSECUTIVE_FAILURE_THRESHOLD = 3

/** 归一化单次 GUI 动作签名（忽略易变的 stateId / timeoutMs） */
function buildGuiActionSignature(calls: ToolCall[]): { signature: string; hasInteractive: boolean } | null {
  const guiCalls = calls.filter((tc) => GUI_TOOLS.has(tc.name))
  if (guiCalls.length === 0) return null

  let hasInteractive = false
  const parts = guiCalls.map((tc) => {
    const action = typeof tc.arguments.action === 'string' ? tc.arguments.action : ''
    if (!PURE_OBSERVE_ACTIONS.has(action)) hasInteractive = true

    // 提取核心定位参数，过滤 stateId 等每次变化的值
    const stableArgs: Record<string, unknown> = {}
    for (const key of Object.keys(tc.arguments).sort()) {
      if (key === 'stateId' || key === 'timeoutMs') continue
      stableArgs[key] = tc.arguments[key]
    }
    return `${tc.name}:${JSON.stringify(stableArgs)}`
  })

  return { signature: parts.join('|'), hasInteractive }
}

export class ComputerUseGuard {
  private lastSignature = ''
  private repeatCount = 0
  private consecutiveFailures = 0

  /**
   * 记录本轮工具调用与执行结果。
   * 如命中长程 Computer Use 卡死条件，返回可追加到 messages 的纠偏提示，否则返回 null。
   */
  recordRound(calls: ToolCall[], results: ToolResult[]): string | null {
    const info = buildGuiActionSignature(calls)
    if (!info) {
      // 非 GUI 轮次 — 清零连续计数
      this.reset()
      return null
    }

    const guiResults = results.filter((r) => GUI_TOOLS.has(r.toolName))
    const allFailed = guiResults.length > 0 && guiResults.every((r) => !r.success)

    if (allFailed) {
      this.consecutiveFailures++
    } else {
      this.consecutiveFailures = 0
    }

    if (info.hasInteractive) {
      if (info.signature === this.lastSignature) {
        this.repeatCount++
      } else {
        this.lastSignature = info.signature
        this.repeatCount = 1
      }
    } else {
      this.lastSignature = ''
      this.repeatCount = 0
    }

    if (this.consecutiveFailures >= CONSECUTIVE_FAILURE_THRESHOLD) {
      this.consecutiveFailures = 0
      return '[长程桌面操控提示] 连续 3 轮桌面/界面操作均失败。请先重新执行 screenshot / observe / window.list 确认当前焦点窗口与控件状态，再改用备用方式（如坐标点击、快捷键或剪贴板粘贴），避免继续重复失败操作。'
    }

    if (this.repeatCount >= REPEAT_THRESHOLD) {
      this.repeatCount = 0
      return '[长程桌面操控提示] 检测到你已连续 3 轮重复执行完全相同的桌面交互动作。若界面未按预期变化，请先重新截屏/观测确认当前状态，改用坐标兜底、键盘快捷键或切换实现路径，不要原地重试。'
    }

    return null
  }

  reset(): void {
    this.lastSignature = ''
    this.repeatCount = 0
    this.consecutiveFailures = 0
  }
}
