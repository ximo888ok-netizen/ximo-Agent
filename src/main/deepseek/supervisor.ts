/**
 * 监督审查 Agent — ultra 思考强度专用
 *
 * 在主 Agent Loop 的每轮工具调用后并行运行，审查主 Agent 是否：
 * 1. 偷懒（跳过验证步骤、用占位符代替实现、未读取完整文件就修改）
 * 2. 跑偏（偏离用户原始任务目标）
 * 3. 违反五锁协议（未确认计划就写代码、超出范围修改等）
 *
 * 审查结果通过 StreamChunk.supervision 推送到前端，
 * 若发现问题则将纠正指令注入主 Agent 的上下文。
 */

import type { ReasoningEffort } from '@shared/types'
import type { ProviderCapabilities } from './provider'
import { toApiEffort } from './api'
import { DS_MODEL_FLASH, DS_MODEL_PRO, normalizeModelId } from '@shared/models'

// ---------- 官方通道 / 异构模型选择 ----------

/** 是否官方 DeepSeek 通道（异构双脑红队仅官方通道启用） */
export function isOfficialDeepSeekBaseUrl(baseUrl: string): boolean {
  if (!baseUrl) return false
  try {
    return new URL(baseUrl).hostname.toLowerCase() === 'api.deepseek.com'
  } catch {
    return /(^|\/\/)api\.deepseek\.com/i.test(baseUrl)
  }
}

/**
 * 监督审查模型选择：
 * - 官方通道 + 主模型为 deepseek-flash → 自动改用 deepseek-v4-pro（max）审查
 *   打破同模型自审的确认偏差，以异构强模型压测 Flash 的执行质量
 */
export function selectSupervisionModel(
  model: string,
  baseUrl: string,
  reasoningEffort: ReasoningEffort
): { model: string; reasoningEffort: ReasoningEffort } {
  if (isOfficialDeepSeekBaseUrl(baseUrl) && normalizeModelId(model) === DS_MODEL_FLASH) {
    return { model: DS_MODEL_PRO, reasoningEffort: 'max' }
  }
  return { model, reasoningEffort }
}

// ---------- 类型 ----------

export interface SupervisionResult {
  verdict: 'on_track' | 'lazy' | 'off_track' | 'violation'
  issues: string[]
  correction?: string
  severity: 'low' | 'medium' | 'high'
}

export interface AgentRoundSnapshot {
  /** 当前轮次（从 1 开始） */
  round: number
  /** 用户原始任务 */
  originalTask: string
  /** 主 Agent 本轮的思考链摘要 */
  reasoning: string
  /** 主 Agent 本轮的正文输出 */
  content: string
  /** 主 Agent 本轮请求的工具调用 */
  toolCalls: { name: string; args: string }[]
  /** 已完成的工具调用及其结果摘要 */
  toolResults: { name: string; success: boolean; summary: string }[]
}

// ---------- 常量 ----------

/** 监督 Agent 超时（毫秒）— 异构 Pro-Max 深度审查需更长思考窗口 */
const SUPERVISOR_TIMEOUT_MS = 60_000

/** 监督 Agent 系统提示词 */
const SUPERVISOR_SYSTEM_PROMPT = `你是监督审查 Agent，负责监督主 Agent 的工作质量。

## 你的职责
审查主 Agent 在当前轮次的工作，判断它是否存在以下问题：

1. **偷懒 (lazy)**：跳过必要的验证步骤、用占位符/TODO 代替实现、未读取完整文件就修改、仅修复表面症状而非根因、敷衍回答
2. **跑偏 (off_track)**：偏离用户原始任务目标、做无关的改进或重构、插入无关的技术闲聊
3. **违规 (violation)**：违反五锁协议——未确认计划就写代码、超出确认范围修改、遇到不确定时猜测而非上报、未验证就标记完成、引入未经许可的依赖
4. **正常 (on_track)**：主 Agent 正在正确执行任务，无上述问题

## 输出格式
严格输出以下 JSON（不要输出其他任何内容）：
\`\`\`json
{
  "verdict": "on_track | lazy | off_track | violation",
  "issues": ["具体问题描述"],
  "correction": "如果发现问题，给出主 Agent 必须遵守的纠正指令；无问题则为空字符串",
  "severity": "low | medium | high"
}
\`\`\`

## 审查标准
- severity=high：严重偷懒或违规（如：未读文件就改代码、用占位符交付、完全跑偏）
- severity=medium：中度问题（如：跳过验证步骤、做了少量计划外修改）
- severity=low：轻微问题（如：回答略显简略但方向正确）
- verdict=on_track 时 severity 应为 low，issues 为空数组

## 重要原则
- 你是监督者，不是执行者——只审查、只纠正，不替代主 Agent 工作
- 纠正指令必须具体、可操作，主 Agent 会直接看到并执行
- 如果主 Agent 正在按计划正常工作，不要过度干预`

// ---------- 核心函数 ----------

/**
 * 运行一次监督审查 — 非流式 API 调用，返回结构化审查结果。
 *
 * 设计为可并行：在主 Agent 执行工具期间运行，不阻塞主流程。
 * 超时或出错时返回 null，不影响主 Agent。
 */
export async function runSupervisionCheck(
  apiKey: string,
  baseUrl: string,
  model: string,
  reasoningEffort: ReasoningEffort,
  snapshot: AgentRoundSnapshot,
  signal?: AbortSignal,
  caps?: ProviderCapabilities
): Promise<SupervisionResult | null> {
  if (!apiKey) return null

  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`
  // 异构双脑：主模型为官方 deepseek-flash 时，由 deepseek-v4-pro (max) 独立审查
  const supervisorTarget = selectSupervisionModel(model, baseUrl, reasoningEffort)

  // 构建审查上下文 — 只发送摘要，不发送完整消息历史，控制成本
  const toolCallSummary = snapshot.toolCalls.length > 0
    ? snapshot.toolCalls.map((tc, i) => `  ${i + 1}. ${tc.name}(${tc.args.slice(0, 200)})`).join('\n')
    : '  (本轮无工具调用)'

  const toolResultSummary = snapshot.toolResults.length > 0
    ? snapshot.toolResults.map((tr, i) =>
        `  ${i + 1}. ${tr.name}: ${tr.success ? '✅' : '❌'} ${tr.summary.slice(0, 300)}`
      ).join('\n')
    : '  (暂无工具结果)'

  const reasoningSnippet = snapshot.reasoning.slice(0, 800)
  const contentSnippet = snapshot.content.slice(0, 800)

  const userMessage = `## 用户原始任务
${snapshot.originalTask.slice(0, 1000)}

## 主 Agent 第 ${snapshot.round} 轮工作

### 思考链摘要
${reasoningSnippet || '(无思考链)'}

### 正文输出摘要
${contentSnippet || '(无正文输出)'}

### 本轮请求的工具调用
${toolCallSummary}

### 已完成的工具结果
${toolResultSummary}

请审查主 Agent 在本轮的工作，输出 JSON 审查结果。`

  // 构建请求体
  const body: Record<string, unknown> = {
    model: supervisorTarget.model,
    messages: [
      { role: 'system', content: SUPERVISOR_SYSTEM_PROMPT },
      { role: 'user', content: userMessage }
    ],
    stream: false,
    max_tokens: 8192
  }

  // 监督 Agent 也使用思考模式（如果主 Agent 使用了）
  // 能力门控：自定义服务商 sendReasoningParams=false 时不发送 thinking 专属参数
  // （否则第三方 API 可能拒绝未知字段 → 监督静默失败，每轮白费一次无效请求）
  if (supervisorTarget.reasoningEffort !== 'off' && caps?.sendReasoningParams !== false) {
    body.thinking = { type: 'enabled' }
    body.reasoning_effort = toApiEffort(supervisorTarget.reasoningEffort)
    if (normalizeModelId(supervisorTarget.model) === DS_MODEL_FLASH) {
      body.top_p = 0.95
    }
  } else {
    // 显式关闭思考（或非 reasoning 服务商）时才写 temperature
    if (caps?.sendReasoningParams !== false) body.thinking = { type: 'disabled' }
    body.temperature = 0.3
  }

  // 超时控制 — 不阻塞主 Agent
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), SUPERVISOR_TIMEOUT_MS)
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true })

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    })

    if (!response.ok) {
      return null
    }

    const data = await response.json()
    const rawContent: string = data?.choices?.[0]?.message?.content || ''

    return parseSupervisionResult(rawContent)
  } catch {
    // 超时或网络错误 — 不影响主 Agent
    return null
  } finally {
    clearTimeout(timeout)
  }
}

// ---------- 辅助函数 ----------

/** 从 LLM 响应中解析 JSON 审查结果 */
function parseSupervisionResult(raw: string): SupervisionResult | null {
  // 尝试从 markdown 代码块中提取 JSON
  let jsonStr = raw.trim()

  // 移除可能的 markdown 代码块包裹
  const codeBlockMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (codeBlockMatch) {
    jsonStr = codeBlockMatch[1].trim()
  }

  try {
    const parsed = JSON.parse(jsonStr)

    // 验证字段
    const verdict = parsed.verdict
    if (verdict !== 'on_track' && verdict !== 'lazy' && verdict !== 'off_track' && verdict !== 'violation') {
      return null
    }

    return {
      verdict,
      issues: Array.isArray(parsed.issues) ? parsed.issues.map(String) : [],
      correction: typeof parsed.correction === 'string' && parsed.correction.trim() ? parsed.correction.trim() : undefined,
      severity: parsed.severity === 'high' || parsed.severity === 'medium' ? parsed.severity : 'low'
    }
  } catch {
    // JSON 解析失败 — 宽松容错：从原始文本中提取关键信息（verdict/severity/问题行）
    const verdictMatch = raw.match(/on_track|lazy|off_track|violation/)
    if (!verdictMatch) return null
    const severityMatch = raw.match(/\b(high|medium|low)\b/)
    const lines = raw.split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('{') && !l.startsWith('}') && !l.startsWith('```'))
    const issues = lines
      .filter((l) => l.startsWith('-') || l.startsWith('•') || /^\d+[.、]/.test(l))
      .map((l) => l.replace(/^[-•\d.、\s]+/, '').trim())
      .filter(Boolean)
    return {
      verdict: verdictMatch[0] as SupervisionResult['verdict'],
      issues: issues.length > 0 ? issues : ['（监督输出非标准格式，已尽力提取）'],
      correction: lines.join(' ').slice(0, 500) || undefined,
      severity: severityMatch && (severityMatch[0] === 'high' || severityMatch[0] === 'medium')
        ? severityMatch[0] as 'high' | 'medium'
        : 'low'
    }
  }
}

/**
 * 判断监督结果是否需要注入纠正指令。
 * 只有 verdict !== 'on_track' 且有 correction 时才注入。
 */
export function needsCorrection(result: SupervisionResult | null): result is SupervisionResult & { correction: string } {
  return result !== null && result.verdict !== 'on_track' && !!result.correction
}

/** 构建注入主 Agent 上下文的纠正消息 */
export function buildCorrectionMessage(result: SupervisionResult, round: number): string {
  const verdictLabel: Record<SupervisionResult['verdict'], string> = {
    on_track: '正常',
    lazy: '偷懒',
    off_track: '跑偏',
    violation: '违规'
  }

  return `--- 监督审查（第 ${round} 轮）---
⚠️ 审查结论：${verdictLabel[result.verdict]}（严重程度：${result.severity}）

**发现的问题：**
${result.issues.map((issue, i) => `${i + 1}. ${issue}`).join('\n')}

**纠正指令（必须遵守）：**
${result.correction}

请立即根据以上纠正指令调整你的工作方式。`
}

// ---------- 异构双脑红队收口审计（Pro-Max 独立审计） ----------

/** 红队审计超时（毫秒）— Pro Max 深度审计需更长窗口 */
const RED_TEAM_TIMEOUT_MS = 120_000

/** 红队审计系统提示词 */
const RED_TEAM_SYSTEM_PROMPT = `你是独立红队审计专家（异构双脑验收方），负责在主 Agent 即将收口前严厉审查其交付。

## 专查五类实质缺陷
1. 逻辑漏洞：条件写反、边界错位、状态机缺分支、错误传播错误
2. 竞态条件：并发读写、异步乱序、资源竞争、锁/缓存/幂等问题
3. 边界遗漏：空值/空数组/超长输入/异常输入/平台差异/时区与编码
4. 静默吞错：catch 为空、错误被忽略、校验失败被当作通过、假绿报告
5. 未满足需求：未完成原始目标、遗漏验收标准、引入回归、只改表面症状

## 输出格式（严格 JSON，不要输出其他内容）
\`\`\`json
{
  "verdict": "approve | reject",
  "severity": "low | medium | high",
  "defects": ["具体缺陷描述（含文件/位置/触发条件/后果）"],
  "correction": "若 reject，给出主 Agent 必须逐项修复的具体指令；若 approve 则为空字符串"
}
\`\`\`

## 审查标准
- 发现 high/medium 实质缺陷 → verdict=reject，并在 correction 中列出必须修复项与重测要求
- 仅措辞/风格/可维护性建议且无实质风险 → verdict=approve，severity=low
- 不要放行任何“已修复但未重新运行真实校验”的交付`

export interface RedTeamStopAuditInput {
  apiKey: string
  baseUrl: string
  /** 主 Agent 当前模型 */
  model: string
  reasoningEffort: ReasoningEffort
  originalTask: string
  editedFiles: string[]
  testEvidence: string[]
  diffSummary?: string
  round: number
  signal?: AbortSignal
  caps?: ProviderCapabilities
}

export interface RedTeamStopAuditResult {
  verdict: 'approve' | 'reject'
  severity: 'low' | 'medium' | 'high'
  defects: string[]
  correction?: string
  /** 实际执行审计的模型 */
  model: string
  reasoningEffort: ReasoningEffort
  raw?: string
}

function parseRedTeamAudit(
  raw: string,
  model: string,
  reasoningEffort: ReasoningEffort
): RedTeamStopAuditResult | null {
  let jsonStr = raw.trim()
  const codeBlockMatch = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (codeBlockMatch) jsonStr = codeBlockMatch[1].trim()
  if (!jsonStr.startsWith('{')) {
    const brace = jsonStr.match(/\{[\s\S]*\}/)
    if (brace) jsonStr = brace[0]
  }
  try {
    const parsed = JSON.parse(jsonStr) as Record<string, unknown>
    const severity = parsed.severity === 'high' || parsed.severity === 'medium' ? parsed.severity : 'low'
    const defectsRaw = Array.isArray(parsed.defects) ? parsed.defects : Array.isArray(parsed.issues) ? parsed.issues : []
    const defects = defectsRaw.map((d) => String(d)).filter((d) => d.trim().length > 0)
    const verdict = parsed.verdict === 'reject' || ((severity === 'high' || severity === 'medium') && defects.length > 0)
      ? 'reject'
      : 'approve'
    const correction = typeof parsed.correction === 'string' && parsed.correction.trim() ? parsed.correction.trim() : undefined
    return { verdict, severity, defects, correction, model, reasoningEffort, raw }
  } catch {
    return null
  }
}

/**
 * 异构双脑红队收口审计：把「原始目标 + 改动文件 + 测试证据」交给 deepseek-v4-pro (max)
 * 独立审查逻辑漏洞/竞态条件/边界遗漏/静默吞错/未满足需求。
 * 失败/超时返回 null（fail-open，不阻断收口）。
 */
export async function runRedTeamStopAudit(input: RedTeamStopAuditInput): Promise<RedTeamStopAuditResult | null> {
  if (!input.apiKey) return null
  const official = isOfficialDeepSeekBaseUrl(input.baseUrl)
  const auditModel = official ? DS_MODEL_PRO : input.model
  const auditEffort: ReasoningEffort = official
    ? 'max'
    : input.reasoningEffort === 'off'
      ? 'high'
      : input.reasoningEffort

  const userMessage = [
    '## 原始目标',
    input.originalTask.slice(0, 4000) || '(空)',
    '',
    `## 改动文件（${input.editedFiles.length}）`,
    input.editedFiles.length > 0 ? input.editedFiles.slice(-40).map((f, i) => `${i + 1}. ${f}`).join('\n') : '(无文件改动)',
    '',
    '## Diff 摘要',
    (input.diffSummary || '(未提供)').slice(0, 12_000),
    '',
    '## 本地测试/校验证据',
    input.testEvidence.length > 0
      ? input.testEvidence.slice(-20).map((e, i) => `${i + 1}. ${e}`).join('\n')
      : '(无校验证据)',
    '',
    `这是第 ${input.round} 轮即将收口前的红队审计。请判断是否放行，严格输出 JSON。`
  ].join('\n')

  const body: Record<string, unknown> = {
    model: auditModel,
    messages: [
      { role: 'system', content: RED_TEAM_SYSTEM_PROMPT },
      { role: 'user', content: userMessage }
    ],
    stream: false,
    max_tokens: 16_384
  }

  if (input.caps?.sendReasoningParams !== false) {
    body.thinking = { type: 'enabled' }
    body.reasoning_effort = toApiEffort(auditEffort)
    if (normalizeModelId(auditModel) === DS_MODEL_FLASH) body.top_p = 0.95
  } else {
    body.temperature = 0.1
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), RED_TEAM_TIMEOUT_MS)
  if (input.signal) {
    if (input.signal.aborted) controller.abort()
    else input.signal.addEventListener('abort', () => controller.abort(), { once: true })
  }

  try {
    const response = await fetch(`${input.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${input.apiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    if (!response.ok) return null
    const data = await response.json() as { choices?: Array<{ message?: { content?: string } }> }
    const raw = data?.choices?.[0]?.message?.content || ''
    return parseRedTeamAudit(raw, auditModel, auditEffort)
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

/** 将红队驳回缺陷格式化为主 Agent 可执行的纠正指令 */
export function buildRedTeamCorrectionMessage(result: RedTeamStopAuditResult, round: number, maxRounds = 2): string {
  return [
    `--- 异构双脑红队审计（第 ${round}/${maxRounds} 轮）---`,
    `⚠️ 独立审计模型 ${result.model}（${result.reasoningEffort}）驳回交付，严重程度：${result.severity}`,
    '',
    '**发现缺陷：**',
    ...(result.defects.length > 0 ? result.defects.map((d, i) => `${i + 1}. ${d}`) : ['（审计未列出明细，请按纠正指令全面复查）']),
    '',
    '**修复要求（必须逐项完成并重新运行真实校验）：**',
    result.correction || '逐项核查上述缺陷，修复后重新运行 typecheck / test / build 等真实校验并附证据。',
    '',
    '修复并实测通过后再输出最终总结，准备重新送审。'
  ].join('\n')
}
