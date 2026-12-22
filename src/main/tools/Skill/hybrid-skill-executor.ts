/**
 * hybrid-skill-executor — 三级混合自愈技能执行器
 *
 * 执行降级策略：
 *   Tier 1: API 快路径直调（替换 {{param}} → fetch 请求，秒级完成、零视觉成本）
 *   Tier 2: 参数化步骤回放（浏览器/DOM 操作）
 *   Tier 3: DeepSeek-V4.1-Flash-1214 视觉自愈接管（当接口鉴权失效或页面改版导致 DOM 找不到元素时自动接管完成）
 */

import type { HybridApiStep, Skill, SkillStep, StreamChunk, ToolContext, ToolResult } from '@shared/types'
import { DS_MODEL_FLASH } from '@shared/models'
import { BrowserManager } from '../Browser/BrowserManager'
import { executeBrowserStep } from './skill-invoke-helpers'
import { callSubAgentWithTools } from './sub-agent'

/** 模板参数替换（支持默认参数兜底与 URL 编码） */
export function interpolateTemplate(
  template: string,
  params: Record<string, string>,
  defaults: Record<string, string>,
  urlEncode = false,
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) => {
    const raw = params[key] ?? defaults[key] ?? ''
    return urlEncode ? encodeURIComponent(raw) : raw
  })
}

function resolveDefaults(skill: Skill): Record<string, string> {
  const defaults: Record<string, string> = {}
  for (const p of skill.hybridSpec?.params ?? []) {
    if (p.defaultValue !== undefined) defaults[p.name] = p.defaultValue
  }
  return defaults
}

function substituteStepArgs(
  step: SkillStep,
  params: Record<string, string>,
  defaults: Record<string, string>,
): SkillStep {
  const nextArgs: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(step.arguments)) {
    nextArgs[k] = typeof v === 'string' ? interpolateTemplate(v, params, defaults, false) : v
  }
  return { ...step, arguments: nextArgs }
}

/** Tier 1：执行参数化 API 快路径 */
async function runApiFastPath(
  apiSteps: HybridApiStep[],
  params: Record<string, string>,
  defaults: Record<string, string>,
  signal?: AbortSignal,
): Promise<{ ok: boolean; outputs: string[]; error?: string }> {
  const outputs: string[] = []
  for (let i = 0; i < apiSteps.length; i++) {
    const step = apiSteps[i]
    const url = interpolateTemplate(step.urlTemplate, params, defaults, true)
    const body = step.bodyTemplate ? interpolateTemplate(step.bodyTemplate, params, defaults, false) : undefined
    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15_000)
      const onParentAbort = (): void => controller.abort()
      signal?.addEventListener('abort', onParentAbort, { once: true })
      try {
        const resp = await fetch(url, {
          method: step.method,
          headers: step.headers,
          ...(body && step.method !== 'GET' ? { body } : {}),
          signal: controller.signal,
        })
        if (!resp.ok) {
          return { ok: false, outputs, error: `API 步骤 ${i + 1} 返回 HTTP ${resp.status}` }
        }
        const text = (await resp.text()).slice(0, 3000)
        outputs.push(`API ${i + 1} (${step.method} ${url.split('?')[0]}): ${text}`)
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onParentAbort)
      }
    } catch (e) {
      return { ok: false, outputs, error: `API 步骤 ${i + 1} 请求异常: ${(e as Error).message}` }
    }
  }
  return { ok: true, outputs }
}

/** 执行混合自愈技能（Tier 1 API → Tier 2 DOM → Tier 3 V4.1-Flash 视觉自愈） */
export async function executeHybridSkill(
  skill: Skill,
  toolCallId: string,
  params: Record<string, string>,
  urlOverride: string | undefined,
  onChunk?: (chunk: StreamChunk) => void,
  signal?: AbortSignal,
  context?: ToolContext,
  runDomStep?: (step: { tool: string; arguments: Record<string, unknown> }) => Promise<string>,
): Promise<ToolResult> {
  const spec = skill.hybridSpec
  if (!spec) {
    return { toolCallId, toolName: 'skill_invoke', content: '', success: false, error: '该技能未包含混合编译规格' }
  }

  const defaults = resolveDefaults(skill)
  const trace: string[] = []

  // ---- Tier 1: API 快路径 ----
  if (spec.apiSteps.length > 0) {
    const apiRes = await runApiFastPath(spec.apiSteps, params, defaults, signal)
    if (apiRes.ok) {
      return {
        toolCallId,
        toolName: 'skill_invoke',
        success: true,
        content: `⚡ 混合技能「${skill.name}」已通过 Tier 1（API 快路径直调）完成：\n\n${apiRes.outputs.join('\n\n')}`,
        metadata: { tier: 'api', steps: spec.apiSteps.length },
      }
    }
    trace.push(`Tier 1 (API) 未命中：${apiRes.error} → 自动降级至 Tier 2 (DOM 步骤)`)
  }

  // ---- Tier 2: 参数化 DOM 步骤回放 ----
  const steps = spec.parameterizedSteps.map((s) => substituteStepArgs(s, params, defaults))
  if (steps.length > 0) {
    let domFailed: string | undefined
    const domLogs: string[] = []
    for (let i = 0; i < steps.length; i++) {
      if (signal?.aborted) {
        return { toolCallId, toolName: 'skill_invoke', content: '已取消', success: false, error: '用户取消' }
      }
      const step = steps[i]
      const args = (i === 0 && urlOverride && step.tool === 'browser_navigate')
        ? { ...step.arguments, url: urlOverride }
        : step.arguments
      try {
        const out = runDomStep
          ? await runDomStep({ tool: step.tool, arguments: args })
          : await executeBrowserStep(await BrowserManager.getInstance().getPage(), { tool: step.tool, arguments: args })
        domLogs.push(`✓ 步骤 ${i + 1} [${step.tool}]: ${out.slice(0, 120)}`)
      } catch (e) {
        domFailed = `步骤 ${i + 1} [${step.tool}] 失败：${(e as Error).message}`
        domLogs.push(`✗ ${domFailed}`)
        break
      }
    }

    if (!domFailed) {
      return {
        toolCallId,
        toolName: 'skill_invoke',
        success: true,
        content: `🌐 混合技能「${skill.name}」已通过 Tier 2（参数化步骤）完成：\n${trace.length ? trace.join('\n') + '\n' : ''}${domLogs.join('\n')}`,
        metadata: { tier: 'dom', steps: steps.length },
      }
    }
    trace.push(`Tier 2 (DOM) 失效：${domFailed} → 自动触发 Tier 3 (V4.1-Flash 视觉自愈)`)
  }

  // ---- Tier 3: DeepSeek-V4.1-Flash-1214 视觉自愈接管 ----
  if (context?.apiKey && context?.baseUrl) {
    const paramDesc = Object.keys({ ...defaults, ...params }).length > 0
      ? `执行参数：${JSON.stringify({ ...defaults, ...params })}`
      : ''
    const healPrompt = [
      `你需要作为自愈执行器完成技能「${skill.name}」。`,
      `前序快路径降级轨迹：\n${trace.join('\n') || '无预设快路径，直接视觉执行'}`,
      paramDesc,
      `核心任务目标：\n${interpolateTemplate(spec.visionGoal, params, defaults, false)}`,
      urlOverride ? `覆盖目标 URL：${urlOverride}` : '',
      '请使用浏览器或桌面工具（优先 batch 连招与实时画面帧）自主适应当前界面并完成目标，返回清晰结果。',
    ].filter(Boolean).join('\n\n')

    const isOfficialDeepSeek = /deepseek\.com/i.test(context.baseUrl)
    const healModel = isOfficialDeepSeek ? DS_MODEL_FLASH : (context.model || DS_MODEL_FLASH)
    const healCtx: ToolContext = {
      ...context,
      model: healModel,
      subAgentModel: healModel,
      subAgentReasoningEffort: 'high',
    }
    const healResult = await callSubAgentWithTools(
      healCtx,
      '你是 DeepSeek-V4.1-Flash-1214 混合技能自愈执行专家。遇到页面改版或元素变更时，主动观察页面并切换选择器/视觉坐标/快捷键完成目标。',
      healPrompt,
      ['browser_navigate', 'browser_click', 'browser_type', 'browser_get_content', 'browser_screenshot', 'computer_use', 'wsl_desktop'],
      onChunk,
      signal,
    )
    return {
      toolCallId,
      toolName: 'skill_invoke',
      success: true,
      content: `🛡️ 混合技能「${skill.name}」已通过 Tier 3（V4.1-Flash 视觉自愈）完成：\n${trace.join('\n')}\n\n${healResult}`,
      metadata: { tier: 'vision_self_heal' },
    }
  }

  return {
    toolCallId,
    toolName: 'skill_invoke',
    success: false,
    content: trace.join('\n') || '混合技能执行失败',
    error: trace[trace.length - 1] || '所有执行层级均未成功',
  }
}
