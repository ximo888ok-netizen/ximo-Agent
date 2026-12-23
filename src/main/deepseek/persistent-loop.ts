/**
 * persistent-loop — Codex 极致版持续模式（Persistent Mode）自主验证与确定性门控引擎
 *
 * 深度对标 OpenAI Codex Persistent Mode (2026) 的 5 大核心机理：
 * 1. 「三槽目标框架（Three-Slot Goal）」：端到端目标终态 + 可证伪验收标准 + 硬性约束，防漂移与刷分
 * 2. 「执行证据账本（PersistentSessionTracker）」：实时追踪改动文件、脏改动（改后未复测）、
 *    真实校验记录（typecheck / test / build / lint / 截屏）、TODO 进度、工具报错与停滞检测
 * 3. 「确定性防假绿门控（Deterministic Stop Gate）」：
 *    - 若仍有未完成 TODO → 拒绝结束（哪怕模型输出了 `PERSISTENT_VERIFIED` 也不放行！）
 *    - 若最近一轮工具报错未解决 → 拒绝结束
 *    - 若修改了代码但之后未跑过真实校验（`dirtyEdits === true`）→ 拒绝假绿放行，逼出真实检验！
 *    - 若项目配置了 `.ximo/hooks.json` / `.codex/hooks.json` Stop Hook 且失败 → 确定性回灌报错自愈
 *    - 纯只读问答（未改文件、无未完 TODO、无失败）→ 快速优雅完成，绝不浪费多余复核 Token
 * 4. 「停滞保护 + 预算安全阀」：连续停滞或触及最大复核/钩子重试上限时自动安全休眠，杜绝死循环烧额度
 * 5. 「活体检查点续跑（Living Checkpoint）」：跨批次自动续跑时注入精确工作进度快照，消除上下文腐烂
 */

import type { ToolCall, ToolResult } from '@shared/types'

export const PERSISTENT_VERIFIED_TOKEN = '<!-- PERSISTENT_VERIFIED -->'
/** 连续无实质新推进时的自主复核预算上限 */
export const MAX_PERSISTENT_AUDIT_PASSES = 4
/** 跨里程碑长程任务的总门控干预安全阀（允许有效推进后刷新连续审计计数） */
export const MAX_PERSISTENT_TOTAL_INTERVENTIONS = 16
export const MAX_PERSISTENT_HOOK_RETRIES = 3
export const PERSISTENT_ROUNDS_PER_SEGMENT = 80
export const PERSISTENT_MAX_CONTINUATIONS = 16

export type PersistentPhase = 'working' | 'verifying' | 'fixing' | 'hook_check' | 'recovering' | 'continuing' | 'resting'

export interface PersistentLoopState {
  phase: PersistentPhase
  pass: number
  maxPasses: number
  startedAt: number
  label?: string
  round?: number
  editedFilesCount?: number
  verifiedCount?: number
  dirtyEdits?: boolean
  todoDone?: number
  todoTotal?: number
  gateReason?: string
}

export type StopGateReason =
  | 'incomplete_todos'
  | 'recent_tool_failure'
  | 'unverified_edits'
  | 'stop_hook_failed'
  | 'self_audit'
  | 'verified_clean'
  | 'read_only_complete'
  | 'stall_guard'
  | 'budget_reached'

export interface StopGateDecision {
  allowStop: boolean
  reason: StopGateReason
  nextPhase: PersistentPhase
  statusLabel: string
  /** 当 allowStop=false 时注入给模型的精准纠偏/复核提示 */
  prompt?: string
}

const FILE_MUTATION_TOOLS = new Set([
  'file_write',
  'file_edit',
  'multi_edit',
  'move_file',
  'file_delete',
  'office_docs',
])

const VERIFICATION_TOOLS = new Set([
  'code_lsp',
  'code_lint',
  'code_review',
  'dependency_check',
  'design_visual_verify',
  'design_audit',
  'design_a11y',
])

/** 识别 terminal_exec / bg_start 中具备真实校验意义的命令（编译/类型检查/测试/构建/Lint/脚本运行，兼容 .bat/.py/.exe/.cmd 封装） */
const VERIFICATION_CMD_RE =
  /\b(?:tsc|typecheck|vitest|jest|pytest(?:\.exe)?|unittest|mocha|rustc|ctest|cargo(?:\.exe|\.bat|\.py)?\s+(?:check|test|build|clippy|fmt)|go\s+(?:test|vet|build)|(?:npm|pnpm|yarn)(?:\.cmd)?\s+(?:test|run\s+(?:test|build|typecheck|lint|check|verify))|eslint|ruff|mypy|flake8|dotnet\s+(?:test|build)|mvn\s+test|gradle\s+test|make\s+(?:test|check)|python(?:3)?\s+-m\s+(?:pytest|unittest|py_compile)|node\s+--check)\b/i

function extractTargetPath(args: Record<string, unknown>): string {
  const raw = String(args.filePath || args.path || args.outputPath || args.targetPath || args.file || '').trim()
  return raw ? raw.replace(/\\/g, '/') : ''
}

function isRealVerificationCall(tc: ToolCall): { isVerify: boolean; summary: string } {
  if (VERIFICATION_TOOLS.has(tc.name)) {
    return { isVerify: true, summary: tc.name }
  }
  if (tc.name === 'terminal_exec' || tc.name === 'bg_start') {
    const cmd = String(tc.arguments.command || '').trim()
    if (VERIFICATION_CMD_RE.test(cmd)) {
      return { isVerify: true, summary: cmd.slice(0, 72) }
    }
  }
  if (tc.name === 'computer_use') {
    const action = String(tc.arguments.action || '')
    if (action === 'screenshot' || action === 'observe' || action === 'isolated_capture') {
      return { isVerify: true, summary: `computer_use(${action})` }
    }
  }
  if (tc.name === 'browser_screenshot') {
    return { isVerify: true, summary: 'browser_screenshot' }
  }
  return { isVerify: false, summary: '' }
}

/**
 * PersistentSessionTracker — 单次持续模式运行的活体证据账本
 */
export class PersistentSessionTracker {
  readonly startedAt: number
  readonly editedFiles = new Set<string>()
  readonly verificationsPassed: string[] = []
  readonly verificationsFailed: string[] = []
  dirtySinceLastVerify = false
  todoDone = 0
  todoTotal = 0
  todoPending = 0
  totalToolCalls = 0
  lastRoundHadFailure = false
  lastFailureSummary = ''
  /** 连续无实质新推进时的门控审计次数（一旦产生实质工具推进会自动刷新，防止 20 分钟长任务被误杀） */
  auditPass = 0
  /** 全会话累计门控干预次数（总安全阀 MAX_PERSISTENT_TOTAL_INTERVENTIONS） */
  totalGateInterventions = 0
  hookRetryCount = 0
  /** 记录连续多少次复核后模型没有调用任何新工具就再次企图停下（防空转停滞） */
  private toolCallsAtLastAudit = -1
  private consecutiveNoProgressAudits = 0

  constructor(startedAt = Date.now()) {
    this.startedAt = startedAt
  }

  /** 每轮工具执行结束后记账，精准维护「是否脏改动」「最新校验结果」「TODO 进度」 */
  recordToolRound(toolCalls: readonly ToolCall[], toolResults: readonly ToolResult[]): void {
    const resultById = new Map<string, ToolResult>()
    for (const r of toolResults) resultById.set(r.toolCallId, r)

    let roundFailed = false
    let latestFailMsg = ''

    for (const tc of toolCalls) {
      this.totalToolCalls += 1
      const tr = resultById.get(tc.id)
      const ok = tr ? tr.success : true

      if (!ok) {
        roundFailed = true
        latestFailMsg = `${tc.name}: ${(tr?.error || tr?.content || '执行失败').slice(0, 160)}`
      }

      // 1. 文件修改记账 → 立即标记为脏改动（必须重新校验后才能洗白）
      if (FILE_MUTATION_TOOLS.has(tc.name) && ok) {
        if (tc.name === 'office_docs') {
          const action = String(tc.arguments.action || '')
          if (action === 'read' || action === 'info' || action === 'sheets') continue
        }
        const path = extractTargetPath(tc.arguments)
        this.editedFiles.add(path || tc.name)
        this.dirtySinceLastVerify = true
      }

      // 2. 真实校验命令记账
      const verify = isRealVerificationCall(tc)
      if (verify.isVerify) {
        if (ok) {
          this.verificationsPassed.push(verify.summary)
          // 只有真实校验通过，才清除「改后未校验」的脏标记
          this.dirtySinceLastVerify = false
        } else {
          this.verificationsFailed.push(verify.summary)
        }
      }

      // 3. TODO 进度记账
      if (tc.name === 'todo_write' && ok && tr?.metadata) {
        const meta = tr.metadata as { done?: number; total?: number; active?: number; pending?: number }
        if (typeof meta.total === 'number') {
          this.todoTotal = meta.total
          this.todoDone = meta.done ?? 0
          this.todoPending = (meta.active ?? 0) + (meta.pending ?? 0)
        }
      }
    }

    this.lastRoundHadFailure = roundFailed
    this.lastFailureSummary = latestFailMsg

    // 里程碑进展刷新：一旦模型在被门控召回后产生了实质工具推进（≥2 次工具调用），
    // 说明任务在健康前进而非卡死，自动重置连续审计计数，避免 20 分钟大工程在第 4 次阶段停顿时被误杀！
    if (this.toolCallsAtLastAudit >= 0 && this.totalToolCalls - this.toolCallsAtLastAudit >= 2) {
      this.auditPass = 0
      this.consecutiveNoProgressAudits = 0
    }
  }

  /** 生成推送给前端悬浮胶囊的实时状态快照 */
  toUiState(phase: PersistentPhase, round: number, label: string, gateReason?: string): PersistentLoopState {
    return {
      phase,
      pass: this.auditPass,
      maxPasses: MAX_PERSISTENT_AUDIT_PASSES,
      startedAt: this.startedAt,
      label,
      round,
      editedFilesCount: this.editedFiles.size,
      verifiedCount: this.verificationsPassed.length,
      dirtyEdits: this.dirtySinceLastVerify,
      todoDone: this.todoDone,
      todoTotal: this.todoTotal,
      ...(gateReason ? { gateReason } : {}),
    }
  }

  /**
   * 确定性停止门控评估（在模型试图 finishReason='stop' 时调用）：
   * 优先级：预算/停滞熔断 > 未完成 TODO > 未解决的工具报错 > 改后未校验（防假绿） > 自主复核 > 放行
   */
  evaluateStopGate(
    assistantContent: string,
    originalTask: string,
    round: number,
    maxPasses = MAX_PERSISTENT_AUDIT_PASSES,
  ): StopGateDecision {
    const hasVerifiedMarker = assistantContent.includes(PERSISTENT_VERIFIED_TOKEN)

    // 停滞检测：如果上次已经拦截并要求复核，但模型本轮 0 工具调用就再次直接交稿
    if (this.auditPass > 0) {
      if (this.totalToolCalls === this.toolCallsAtLastAudit) {
        this.consecutiveNoProgressAudits += 1
      } else {
        this.consecutiveNoProgressAudits = 0
      }
    }

    // 停滞熔断：连续 2 次拦截后仍未执行任何新工具，说明模型已确认无工具可调/已达最优，优雅休眠防止空烧
    if (this.consecutiveNoProgressAudits >= 2) {
      return {
        allowStop: true,
        reason: 'stall_guard',
        nextPhase: 'resting',
        statusLabel: '已达稳态 · 进入休眠',
      }
    }

    // 达到连续复核预算或总门控安全阀上限，安全收尾
    if (this.auditPass >= maxPasses || this.totalGateInterventions >= MAX_PERSISTENT_TOTAL_INTERVENTIONS) {
      return {
        allowStop: true,
        reason: 'budget_reached',
        nextPhase: 'resting',
        statusLabel: '已达复核上限 · 完成',
      }
    }

    const goalSnippet = originalTask.trim().slice(0, 240)
    const blockWith = (
      reason: StopGateReason,
      nextPhase: PersistentPhase,
      statusLabel: string,
      directive: string,
    ): StopGateDecision => {
      this.auditPass += 1
      this.totalGateInterventions += 1
      this.toolCallsAtLastAudit = this.totalToolCalls
      return {
        allowStop: false,
        reason,
        nextPhase,
        statusLabel,
        prompt: [
          `[持续模式 · 确定性门控拦截 ${this.auditPass}/${maxPasses}]`,
          goalSnippet ? `原始目标：「${goalSnippet}」` : '',
          directive,
          `完成并实测通过后，再输出最终总结并在末尾附加 \`${PERSISTENT_VERIFIED_TOKEN}\` 进入休眠态。`,
        ].filter(Boolean).join('\n'),
      }
    }

    // 门控 1：TODO 仍有未完成项 → 严禁提前交稿（哪怕附带了 PERSISTENT_VERIFIED 也拦截！）
    if (this.todoTotal > 0 && this.todoPending > 0) {
      return blockWith(
        'incomplete_todos',
        'fixing',
        `仍有 ${this.todoPending} 项待办未完成`,
        `检测到任务清单尚有 ${this.todoPending}/${this.todoTotal} 项处于未完成/进行中状态。请继续逐项完成剩余任务，并用 todo_write 同步更新为 completed。`,
      )
    }

    // 门控 2：上一轮存在工具报错尚未修复 → 拒绝带着报错收尾
    if (this.lastRoundHadFailure) {
      return blockWith(
        'recent_tool_failure',
        'fixing',
        '发现报错 · 自动修复中',
        `上一轮工具调用存在未解决的错误（${this.lastFailureSummary}）。请定位根因、修复问题并重新运行验证，确认完全通过后再结束。`,
      )
    }

    // 门控 3（核心防假绿）：改过代码/文件，但在最后一次修改之后从未跑过真实校验！
    if (this.editedFiles.size > 0 && this.dirtySinceLastVerify) {
      const filesList = [...this.editedFiles].slice(-6).join('、')
      return blockWith(
        'unverified_edits',
        'verifying',
        `校验 ${this.editedFiles.size} 处改动`,
        `你已修改文件（${filesList}），但在最近一次修改后尚未运行任何真实校验（如 typecheck、单测、构建、lint 或运行验证）。禁止仅凭口头判断宣称完成！请立即调用工具跑真实检查并确认退出码为 0。`,
      )
    }

    // 纯只读轻量问答（未改文件、无待办、无报错且轮次很短）→ 直接优雅完成，零多余复核浪费
    const isLightReadOnly =
      this.editedFiles.size === 0 &&
      this.todoTotal === 0 &&
      !this.lastRoundHadFailure &&
      round <= 2
    if (isLightReadOnly) {
      return {
        allowStop: true,
        reason: 'read_only_complete',
        nextPhase: 'resting',
        statusLabel: '已完成 · 休眠',
      }
    }

    // 空正文防呆：若本轮已经执行过工具但模型没产出任何总结文字，绝不静默收尾
    if (!assistantContent.trim() && this.totalToolCalls > 0) {
      return blockWith(
        'self_audit',
        'verifying',
        '补齐阶段总结并校验',
        '你刚才停下时没有输出任何进展或最终总结。请核查所有改动与校验状态：若仍有未完步骤请继续执行；若全部完成请输出清晰总结并在末尾附上验证标记。',
      )
    }

    // 模型已带校验通过证据 + 显式声明验证完成 → 放行（外部还将执行项目 Stop Hook）
    if (hasVerifiedMarker) {
      return {
        allowStop: true,
        reason: 'verified_clean',
        nextPhase: 'resting',
        statusLabel: '已验证完成',
      }
    }

    // 门控 4：复杂多轮任务未显式验证收尾 → 触发 1 次聚焦自主复核
    const passedSummary = this.verificationsPassed.length > 0
      ? `已通过校验：${this.verificationsPassed.slice(-3).join('；')}。`
      : ''
    return blockWith(
      'self_audit',
      'verifying',
      `自主复核 ${this.auditPass + 1}/${maxPasses}`,
      `${passedSummary}请暂停交稿并主动质疑你的结果：对照原始目标逐项核对是否存在遗漏需求、边界情况或潜在回归；若发现缺口立刻修复并复测。`,
    )
  }

  /** 记录项目 Stop Hook 失败，构造精准自愈回灌提示 */
  buildStopHookFailureDecision(command: string, exitCode: number, output: string): StopGateDecision {
    if (this.hookRetryCount >= MAX_PERSISTENT_HOOK_RETRIES) {
      return {
        allowStop: true,
        reason: 'budget_reached',
        nextPhase: 'resting',
        statusLabel: '校验钩子达重试上限',
      }
    }
    this.hookRetryCount += 1
    this.auditPass = Math.min(this.auditPass + 1, MAX_PERSISTENT_AUDIT_PASSES)
    this.toolCallsAtLastAudit = this.totalToolCalls
    this.dirtySinceLastVerify = true

    return {
      allowStop: false,
      reason: 'stop_hook_failed',
      nextPhase: 'fixing',
      statusLabel: `校验钩子未通过 · 自愈 ${this.hookRetryCount}/${MAX_PERSISTENT_HOOK_RETRIES}`,
      prompt: [
        `[持续模式 · 确定性 Stop Hook 拦截 (${this.hookRetryCount}/${MAX_PERSISTENT_HOOK_RETRIES})]`,
        `项目收尾校验命令 \`${command}\` 退出码为 ${exitCode}，已拦截结束：`,
        '```',
        output || '(无输出)',
        '```',
        `请根据上述真实报错直接定位并修复代码，复测通过后再输出最终总结并附上 \`${PERSISTENT_VERIFIED_TOKEN}\`。`,
      ].join('\n'),
    }
  }

  /** 构造跨批次自动续跑的「活体检查点摘要」，防止长程上下文腐烂 */
  buildLivingCheckpointContinuationPrompt(
    continuationIndex: number,
    maxContinuations: number,
    totalRoundsDone: number,
  ): string {
    const edited = this.editedFiles.size > 0
      ? [...this.editedFiles].slice(-8).join(', ')
      : '无'
    const verified = this.verificationsPassed.length > 0
      ? this.verificationsPassed.slice(-4).join(' | ')
      : '尚未执行'
    const todoLine = this.todoTotal > 0
      ? `${this.todoDone}/${this.todoTotal} 已完成（剩余 ${this.todoPending} 项）`
      : '未建清单'
    const elapsedMin = ((Date.now() - this.startedAt) / 60_000).toFixed(1)

    return [
      `[持续模式 · 活体检查点自动续跑 ${continuationIndex}/${maxContinuations}]`,
      `当前进度快照（已运行 ${elapsedMin} 分钟，累计 ${totalRoundsDone} 轮）：`,
      `- 已改动文件（${this.editedFiles.size}）：${edited}`,
      `- 任务清单：${todoLine}`,
      `- 已通过校验：${verified}`,
      `- 改动校验态：${this.dirtySinceLastVerify ? '⚠️ 存在改动尚未重新校验' : '✅ 最近改动已校验'}`,
      '请直接从当前检查点无缝继续推进，不要重复已完成步骤；全部验收通过后附上验证结论结束。',
    ].join('\n')
  }
}

/** 持续模式启动协议（Codex 三槽目标框架：目标终态 + 确定性验收 + 硬约束） */
export function buildPersistentProtocolPrompt(): string {
  return [
    '## 持续模式（Codex Persistent Mode）执行协议',
    '当前已开启高自治持续执行引擎。你必须在结束前通过系统的「确定性证据门控」，不能在初步尝试后就交回半成品：',
    '1. **目标拆解与三槽锚定**：先明确【目标终态】、【可证伪验收标准】与【不可破坏约束】；多步骤任务先用 `todo_write` 建立清晰清单并实时推进。',
    '2. **以真实工具结果为准**：凡修改代码或配置，修改完成后必须运行真实校验（如 `typecheck` / 单测 / 构建 / `lint` / 屏幕核验）；若未校验或校验失败，门控会自动拦截并要求你继续修复。',
    '3. **发现问题当场自愈**：看到编译报错、单测失败、路径异常或边界遗漏，直接定位根因修复并复测，直到全部变绿。',
    '4. **严守安全边界**：持续模式不放宽权限与沙箱策略，所有操作仍严格遵守当前审批等级。',
    `5. **优雅休眠收尾**：只有当所有待办清零、改动已通过真实校验且确认无回归时，才在最终回复末尾附加 \`${PERSISTENT_VERIFIED_TOKEN}\` 触发休眠态（零额外 Token 消耗）。`,
  ].join('\n')
}

/** 兼容旧调用的快捷判断函数 */
export function shouldTriggerPersistentAudit(
  content: string,
  currentAuditPass: number,
  maxPasses = MAX_PERSISTENT_AUDIT_PASSES,
): boolean {
  if (currentAuditPass >= maxPasses) return false
  if (content.includes(PERSISTENT_VERIFIED_TOKEN)) return false
  return true
}

/** 兼容旧调用的 append-only 自主复核追问 */
export function buildPersistentAuditPrompt(
  pass: number,
  maxPasses: number,
  originalTask: string,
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
