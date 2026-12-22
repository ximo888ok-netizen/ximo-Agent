/**
 * persistent-loop — Codex 风格持续模式（Persistent Mode）自主验证闭环引擎
 *
 * 1:1 复刻 Codex Persistent Mode 运行机理：
 * 1. 激活后锁定高自治思考框架，拉长单段执行轮次（80 轮 × 16 续跑批次）
 * 2. 仍严格遵守当前沙箱与审批策略，不绕过用户权限护栏
 * 3. 当模型产出初步回复准备停下时，引擎不立即结束，而是自动驱动「自主质疑 → 实际验证 → 发现缺口自动修复」闭环
 * 4. 仅当模型完成验证并在末尾输出 `<!-- PERSISTENT_VERIFIED -->` 或达到自主复核上限后，才优雅进入休眠态（Resting，零 Token 消耗）
 */

export const PERSISTENT_VERIFIED_TOKEN = '<!-- PERSISTENT_VERIFIED -->'
export const MAX_PERSISTENT_AUDIT_PASSES = 4
export const PERSISTENT_ROUNDS_PER_SEGMENT = 80
export const PERSISTENT_MAX_CONTINUATIONS = 16

export type PersistentPhase = 'working' | 'verifying' | 'continuing' | 'resting'

export interface PersistentLoopState {
  phase: PersistentPhase
  pass: number
  maxPasses: number
  startedAt: number
  label?: string
}

/** 持续模式启动协议（注入本轮会话，不覆盖沙箱与审批约束） */
export function buildPersistentProtocolPrompt(): string {
  return [
    '## 持续模式（Persistent Mode）执行协议',
    '当前已开启 Codex 风格持续自治模式。你的目标是端到端彻底完成用户任务，而不是在第一步尝试后就停下等待追问：',
    '1. 主动拆解任务、自主推进实现、检查边界条件与潜在回归。',
    '2. 每完成一轮修改或操作，优先运行真实校验（typecheck、单测、构建、或屏幕核验）来验证你的假设。',
    '3. 若发现任何错误、遗漏或未验证项，立即自行修复并复测，不要把半成品交回给用户。',
    '4. 严格遵守当前环境的沙箱与审批策略，不越权绕过。',
    `5. 只有当你确认所有目标 100% 达成且验证全部通过后，才在最终回复末尾附加标记 \`${PERSISTENT_VERIFIED_TOKEN}\` 结束持续循环。`,
  ].join('\n')
}

/** 判断在模型尝试结束（finishReason='stop'）时，是否应触发下一轮自主验证与自纠 */
export function shouldTriggerPersistentAudit(
  content: string,
  currentAuditPass: number,
  maxPasses = MAX_PERSISTENT_AUDIT_PASSES
): boolean {
  if (currentAuditPass >= maxPasses) return false
  if (content.includes(PERSISTENT_VERIFIED_TOKEN)) return false
  return true
}

/** 构造 append-only 自主复核追问（保持 A1 前缀缓存稳定） */
export function buildPersistentAuditPrompt(
  pass: number,
  maxPasses: number,
  originalTask: string
): string {
  const goalSnippet = originalTask.trim().slice(0, 240)
  return [
    `[持续模式 · 自主复核 ${pass}/${maxPasses}] 请暂停交稿并主动质疑你刚才的结果：`,
    goalSnippet ? `原始目标：「${goalSnippet}」` : '',
    '1. 对照目标逐项核对：是否有遗漏的需求、未覆盖的边界情况、或未经工具实测的假设？',
    '2. 若涉及代码/命令/桌面操作，请用工具跑真实检查（类型检查、测试、构建或截屏确认），发现问题立刻修复并复测。',
    `3. 若经核实所有目标均已 100% 闭环达成且无需进一步操作，请输出精炼最终总结并在末尾附上 \`${PERSISTENT_VERIFIED_TOKEN}\` 进入休眠态。`,
  ].filter(Boolean).join('\n')
}

/** 从最终呈现文本中剥离内部验证标记 */
export function stripPersistentMarker(text: string): string {
  return text.replace(/\s*<!--\s*PERSISTENT_VERIFIED\s*-->\s*/g, '').trimEnd()
}
