/**
 * adaptive-effort — 按任务难度与当前阶段自适应调节思考强度与光标控制速度
 *
 * 设计目标：
 * - 简单直觉操作与连续成功的电脑操控轮次：自动降档至 `low`（极速档，光标 95ms 丝滑疾行），
 *   消除 DeepSeek 思维链在简单点击/输入/滚动上的冗余等待，显著提升桌面操作响应速度。
 * - 遇到操作失败、卡滞或复杂架构/排查任务：自动升档至 `high` / `max`（深度档，光标 240ms 精准定位），
 *   确保复杂场景的准确率与自愈成功率，成功后自动回落极速档。
 * - 仅调整当轮请求体的 `reasoning_effort`，不改写历史消息前缀，100% 兼容 A1 前缀缓存。
 */

import type { ReasoningEffort } from '@shared/types'
import type { OverlayVisualMode } from '@main/ComputerOverlay/overlay-manager'

export interface AdaptiveEffortInput {
  baseEffort: ReasoningEffort
  thinkingMode: boolean
  adaptiveEnabled: boolean
  taskText: string
  round: number
  hasVisualFrame: boolean
  lastRoundHadComputerUse: boolean
  recentFailures: number
  stagnationDetected?: boolean
}

export interface AdaptiveEffortDecision {
  effort: ReasoningEffort
  cursorMs: number
  overlayMode: OverlayVisualMode
  reason: string
}

const COMPLEX_TASK_RE = /(^\/(plan|spec)\b|架构|重构|根因|安全审计|漏洞|死锁|并发|算法|证明|对比分析|完整方案|全面排查)/i
const SIMPLE_GUI_RE = /(打开|点击|按下|输入|滚动|切到|关闭|最小化|最大化|截屏|截图|复制|粘贴|搜索一下|帮我点|桌面)/i

/** 根据思考强度映射独立虚拟光标移动耗时（毫秒） */
export function getCursorSpeedForEffort(effort: ReasoningEffort): number {
  switch (effort) {
    case 'off':
    case 'low':
      return 95
    case 'high':
      return 175
    case 'max':
      return 235
    case 'ultra':
      return 280
    default:
      return 165
  }
}

/** 计算当前轮次最合适的思考强度与虚拟光标速度 */
export function decideRoundReasoningEffort(input: AdaptiveEffortInput): AdaptiveEffortDecision {
  const {
    baseEffort,
    thinkingMode,
    adaptiveEnabled,
    taskText,
    round,
    hasVisualFrame,
    lastRoundHadComputerUse,
    recentFailures,
    stagnationDetected,
  } = input

  if (!thinkingMode || baseEffort === 'off' || !adaptiveEnabled) {
    return {
      effort: baseEffort,
      cursorMs: getCursorSpeedForEffort(baseEffort),
      overlayMode: baseEffort === 'low' || baseEffort === 'off' ? 'turbo' : 'acting',
      reason: '使用固定思考强度',
    }
  }

  const isHighTier = baseEffort === 'high' || baseEffort === 'max' || baseEffort === 'ultra'

  // 1. 失败恢复 / 卡滞纠偏 → 自动升档至 max 深度思考（零成本顾虑，绝不降智）
  if (recentFailures > 0 || stagnationDetected) {
    const recoveryEffort: ReasoningEffort = baseEffort === 'ultra' ? 'ultra' : 'max'
    return {
      effort: recoveryEffort,
      cursorMs: getCursorSpeedForEffort(recoveryEffort),
      overlayMode: 'observing',
      reason: recoveryEffort === 'ultra'
        ? '操作失败/卡滞，保持 ultra 终极自愈'
        : '失败/卡滞，自动升档 max 深度自愈',
    }
  }

  // 2. 电脑操控高频续跑轮次（已拿到画面帧且无失败）→
  //    **光标速度与思考深度彻底解耦**：
  //    - baseEffort 为 high/max/ultra：思考强度严格保持原高阶（禁止降档 low），仅光标提速 80~95ms
  //    - baseEffort 为 low/off：保持 low 极速档
  if ((hasVisualFrame || lastRoundHadComputerUse) && round >= 2) {
    const fastCursor = round >= 3 ? 80 : 95
    if (isHighTier) {
      return {
        effort: baseEffort,
        cursorMs: fastCursor,
        overlayMode: 'turbo',
        reason: `连续桌面操作稳定，保持 ${baseEffort} 满血思考 + ${fastCursor}ms 疾速光标（解耦）`,
      }
    }
    return {
      effort: 'low',
      cursorMs: fastCursor,
      overlayMode: 'turbo',
      reason: round >= 3
        ? '连续桌面操作稳定，保持 low 极速档 + 80ms 疾速光标'
        : '电脑连续操控顺利，自动降档 low 极速提效',
    }
  }

  const trimmed = taskText.trim()

  // 3. 复杂规划 / 深度工程分析 → 保留高阶思考强度
  if (COMPLEX_TASK_RE.test(trimmed) || trimmed.length > 260) {
    return {
      effort: baseEffort,
      cursorMs: getCursorSpeedForEffort(baseEffort),
      overlayMode: 'observing',
      reason: '复杂任务，保持高阶思考强度',
    }
  }

  // 4. 简短直觉式桌面操作（首轮即快跑）→
  //    高阶思考强度不降智（仅光标提速）；低档才切 low
  if (trimmed.length > 0 && trimmed.length <= 72 && SIMPLE_GUI_RE.test(trimmed)) {
    if (isHighTier) {
      return {
        effort: baseEffort,
        cursorMs: 105,
        overlayMode: 'turbo',
        reason: `简单直觉桌面指令：保持 ${baseEffort} 满血思考，仅光标提速至 105ms`,
      }
    }
    return {
      effort: 'low',
      cursorMs: 105,
      overlayMode: 'turbo',
      reason: '简单直觉桌面指令，低档启用 low 极速档',
    }
  }

  return {
    effort: baseEffort,
    cursorMs: getCursorSpeedForEffort(baseEffort),
    overlayMode: baseEffort === 'low' ? 'turbo' : 'acting',
    reason: '常规任务，保持均衡强度',
  }
}
