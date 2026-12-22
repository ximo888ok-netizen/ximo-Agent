/**
 * hybrid-skill-compiler — 演示 → API/GUI 混合自愈技能编译器
 *
 * 将一次录制会话（操作步骤 + 抓包 HTTP 请求 + 起始 URL）编译为：
 * 1. HybridSkillSpec：
 *    - params：自动抽离的可复用参数（查询词、输入文本、日期、URL 等）
 *    - apiSteps（Tier 1）：过滤静态资源与埋点后的参数化 HTTP API 直调快路径
 *    - parameterizedSteps（Tier 2）：参数化的浏览器/桌面操作回退序列
 *    - visionGoal（Tier 3）：供 DeepSeek-V4.1-Flash-1214 视觉接管自愈的语义目标
 * 2. 标准 SKILL.md：带 YAML frontmatter，可直接导入或跨端分享
 */

import type { HybridApiStep, HybridSkillParam, HybridSkillSpec, SkillStep } from '@shared/types'
import { DS_MODEL_FLASH } from '@shared/models'

export interface CapturedHttpEntry {
  method: string
  url: string
  headers?: Record<string, string>
  postData?: string
  status?: number
  resourceType?: string
}

export interface CompileSkillInput {
  name: string
  description?: string
  startUrl?: string
  steps: SkillStep[]
  capturedRequests?: CapturedHttpEntry[]
  apiKey?: string
  baseUrl?: string
  model?: string
}

export interface CompiledSkillBundle {
  spec: HybridSkillSpec
  skillMd: string
}

const STATIC_EXT_RE = /\.(js|css|png|jpg|jpeg|gif|webp|svg|ico|woff2?|ttf|eot|map|mp4|mp3)(\?|$)/i
const NOISE_HOST_RE = /(google-analytics|googletagmanager|doubleclick|hm\.baidu|sentry\.io|clarity\.ms|hotjar)/i
const SENSITIVE_HEADER_RE = /^(authorization|cookie|set-cookie|x-csrf-token|x-api-key)$/i
const VALID_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])

/** 过滤静态资源与统计埋点，提取真正有业务语义的 API 请求 */
function extractBusinessApis(requests: CapturedHttpEntry[]): CapturedHttpEntry[] {
  const seen = new Set<string>()
  const picked: CapturedHttpEntry[] = []
  for (const req of requests) {
    const method = String(req.method || 'GET').toUpperCase()
    if (!VALID_METHODS.has(method)) continue
    if (!req.url || STATIC_EXT_RE.test(req.url) || NOISE_HOST_RE.test(req.url)) continue
    if (req.resourceType && !['xhr', 'fetch', 'document'].includes(req.resourceType.toLowerCase())) continue
    if (req.status && req.status >= 400) continue
    const sig = `${method}:${req.url.split('?')[0]}`
    if (seen.has(sig)) continue
    seen.add(sig)
    picked.push(req)
    if (picked.length >= 6) break
  }
  return picked
}

/** 清理请求头（剥离敏感凭据，避免落盘泄漏） */
function sanitizeHeaders(headers?: Record<string, string>): Record<string, string> | undefined {
  if (!headers) return undefined
  const safe: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    if (SENSITIVE_HEADER_RE.test(k)) continue
    if (k.toLowerCase() === 'content-type' || k.toLowerCase() === 'accept') {
      safe[k] = v
    }
  }
  return Object.keys(safe).length > 0 ? safe : undefined
}

/** 确定性启发式编译：无需联网也可稳定抽离参数、API 快路径与视觉目标 */
function compileDeterministic(input: CompileSkillInput): HybridSkillSpec {
  const params: HybridSkillParam[] = []
  const paramValues = new Map<string, string>() // literalValue -> paramName

  const registerParam = (baseName: string, defaultValue: string, desc: string): string => {
    const existing = paramValues.get(defaultValue)
    if (existing) return existing
    let name = baseName
    let idx = 2
    while (params.some((p) => p.name === name)) {
      name = `${baseName}_${idx++}`
    }
    params.push({ name, description: desc, defaultValue, required: false })
    paramValues.set(defaultValue, name)
    return name
  }

  // 1) 从输入型步骤抽离文本参数
  const parameterizedSteps: SkillStep[] = input.steps.map((step) => {
    const nextArgs: Record<string, unknown> = { ...step.arguments }
    if ((step.tool === 'browser_type' || step.tool === 'computer_use' || step.tool === 'wsl_desktop')
      && typeof nextArgs.text === 'string' && nextArgs.text.trim().length >= 2) {
      const pName = registerParam('input_text', nextArgs.text.trim(), `输入文本（录制默认值：${nextArgs.text.trim().slice(0, 24)}）`)
      nextArgs.text = `{{${pName}}}`
    }
    if (step.tool === 'browser_navigate' && typeof nextArgs.url === 'string' && nextArgs.url.includes('?')) {
      try {
        const parsed = new URL(nextArgs.url)
        for (const [qk, qv] of parsed.searchParams.entries()) {
          if (qv.trim().length >= 2 && /^(q|query|keyword|search|wd|date|start|end|page)$/i.test(qk)) {
            const pName = registerParam(qk.toLowerCase(), qv, `查询参数 ${qk}`)
            parsed.searchParams.set(qk, `{{${pName}}}`)
          }
        }
        nextArgs.url = decodeURIComponent(parsed.toString())
      } catch { /* 非法 URL 保持原样 */ }
    }
    return { ...step, arguments: nextArgs }
  })

  // 2) 从捕获的业务 API 构建 Tier 1 参数化快路径
  const bizApis = extractBusinessApis(input.capturedRequests ?? [])
  const apiSteps: HybridApiStep[] = bizApis.map((req) => {
    let urlTemplate = req.url
    let bodyTemplate = req.postData
    for (const [literal, pName] of paramValues.entries()) {
      if (literal.length >= 2) {
        const encoded = encodeURIComponent(literal)
        urlTemplate = urlTemplate.split(encoded).join(`{{${pName}}}`).split(literal).join(`{{${pName}}}`)
        if (bodyTemplate) bodyTemplate = bodyTemplate.split(literal).join(`{{${pName}}}`)
      }
    }
    return {
      method: req.method.toUpperCase() as HybridApiStep['method'],
      urlTemplate,
      headers: sanitizeHeaders(req.headers),
      ...(bodyTemplate ? { bodyTemplate } : {}),
      description: `${req.method.toUpperCase()} ${req.url.split('?')[0].slice(0, 80)}`,
    }
  })

  // 3) 构建 Tier 3 视觉自愈目标
  const stepSummary = input.steps
    .slice(0, 12)
    .map((s, i) => `${i + 1}. ${s.tool}(${JSON.stringify(s.arguments).slice(0, 90)})`)
    .join('\n')

  const visionGoal = [
    `目标技能：${input.name}${input.description ? ` — ${input.description}` : ''}`,
    input.startUrl ? `起始页面：${input.startUrl}` : '',
    params.length > 0 ? `可变参数：${params.map((p) => `${p.name}（默认 ${p.defaultValue ?? ''}）`).join('，')}` : '',
    stepSummary ? `参考演示步骤：\n${stepSummary}` : '',
  ].filter(Boolean).join('\n')

  return {
    version: 1,
    compiledAt: Date.now(),
    params,
    apiSteps,
    parameterizedSteps,
    visionGoal,
  }
}

/** 可选使用 DeepSeek-V4.1-Flash-1214 润色视觉目标与参数说明（超时/离线自动回退确定性结果） */
async function refineVisionGoalWithFlash(
  spec: HybridSkillSpec,
  apiKey: string,
  baseUrl: string,
  model?: string,
): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12_000)
  const resolvedModel = model?.trim() || DS_MODEL_FLASH
  try {
    const resp = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      signal: controller.signal,
      body: JSON.stringify({
        model: resolvedModel,
        stream: false,
        max_tokens: 400,
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content: '你是技能编译器。把演示步骤提炼为一段清晰、可执行的中文目标说明（不超过 180 字），便于视觉 Agent 在网页改版时自主完成相同任务。只输出提炼后的目标正文。',
          },
          { role: 'user', content: spec.visionGoal },
        ],
      }),
    })
    if (!resp.ok) return spec.visionGoal
    const data = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> }
    const refined = data.choices?.[0]?.message?.content?.trim()
    return refined && refined.length >= 12 ? refined : spec.visionGoal
  } catch {
    return spec.visionGoal
  } finally {
    clearTimeout(timer)
  }
}

/** 渲染标准可分享的 SKILL.md 文档 */
export function renderHybridSkillMarkdown(name: string, description: string, spec: HybridSkillSpec): string {
  const paramLines = spec.params.length > 0
    ? spec.params.map((p) => `- \`${p.name}\`: ${p.description}${p.defaultValue ? `（默认：\`${p.defaultValue}\`）` : ''}`).join('\n')
    : '- 无必填参数'

  const apiLines = spec.apiSteps.length > 0
    ? spec.apiSteps.map((a, i) => `${i + 1}. \`${a.method} ${a.urlTemplate}\``).join('\n')
    : '（无可用直调 API，执行时自动走 DOM / 视觉自愈）'

  return [
    '---',
    `name: ${name}`,
    `description: ${description || name}`,
    `triggers: [${name}]`,
    'compiler: ximo-hybrid-v1',
    '---',
    '',
    `# ${name}`,
    '',
    '## 可复用参数',
    paramLines,
    '',
    '## Tier 1 · API 直调快路径',
    apiLines,
    '',
    '## Tier 3 · DeepSeek-V4.1-Flash 视觉自愈目标',
    spec.visionGoal,
    '',
  ].join('\n')
}

/** 编译录制会话为 API/GUI 混合自愈技能 + 标准 SKILL.md */
export async function compileRecordedSkill(input: CompileSkillInput): Promise<CompiledSkillBundle> {
  const spec = compileDeterministic(input)
  if (input.apiKey && input.baseUrl && input.steps.length > 0) {
    spec.visionGoal = await refineVisionGoalWithFlash(spec, input.apiKey, input.baseUrl, input.model)
  }
  const skillMd = renderHybridSkillMarkdown(input.name, input.description || input.name, spec)
  return { spec, skillMd }
}
