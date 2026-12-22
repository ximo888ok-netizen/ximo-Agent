/**
 * 国产多模型智能成本 / 能力 / 容灾路由器
 *
 * 1. 隐私路由：检测涉密/敏感关键词 → 强制路由至用户配置的本地端侧服务商（Ollama / LM Studio）
 * 2. 成本与能力路由（内置 DeepSeek）：
 *    - 深度架构 / /plan / /spec / 复杂安全审计 → 自动升档 DeepSeek V4 Pro
 *    - 桌面 GUI / Computer Use / 常规巡检 / 摘要翻译 → 自动下沉 DeepSeek-V4.1-Flash-1214
 * 3. 容灾熔断（Circuit Breaker）：
 *    - 429 限流 / 502-504 网关异常 / 超时 → 标记主通道熔断 60s，自动切换至已配置的国产备胎服务商
 */

import type { ApiMessage, AppSettings, Mode, ModelId } from '@shared/types'
import { DS_MODEL_FLASH, DS_MODEL_PRO, normalizeModelId } from '@shared/models'
import { DEEPSEEK_PROVIDER_ID, resolveActiveProvider, type ResolvedProvider } from './provider'
import { recordRouteDecision, type RouteCategory } from './router-telemetry'

export interface RouteDecision {
  provider: ResolvedProvider
  model: ModelId
  category: RouteCategory
  reason: string
  routed: boolean
}

const PRIVACY_REGEX = /(涉密|绝密|机密|仅本地处理|离线脱敏|不要上传|私钥|id_rsa|身份证号|银行卡号|社保号)/i
const PRO_ESCALATE_REGEX = /(^\/(plan|spec)\b|架构设计|系统重构|根因分析|深度审计|安全审计|形式化证明|并发竞态|死锁排查|性能架构)/i
const FLASH_ROUTINE_REGEX = /(截图|点击|打开软件|操作桌面|桌面自动|总结一下|翻译成|提取要点|整理纪要|批量处理|巡检|查一下|列一下)/i

/** 从消息数组提取最近一条用户纯文本 */
function extractLastUserText(messages: ApiMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.role !== 'user') continue
    if (typeof m.content === 'string') return m.content.trim()
  }
  return ''
}

/** 估算一次从 Pro 下沉至 V4.1-Flash 节省的人民币成本（按国内 2026-12 公开单价差估算） */
function estimateFlashSavingsCny(promptChars: number): number {
  const approxTokens = Math.max(2000, Math.ceil(promptChars / 2))
  // Pro 与 Flash 百万 Token 综合价差约 ¥12/M → 每次下沉真实节省按输入规模计算
  return Number(Math.max(0.015, (approxTokens / 1_000_000) * 12).toFixed(4))
}

/**
 * 429 / 5xx / 超时熔断器 — 避免故障期间重复撞墙
 */
export class FailoverCircuitBreaker {
  private cooldownUntil = new Map<string, number>()
  private readonly cooldownMs: number

  constructor(cooldownMs = 60_000) {
    this.cooldownMs = cooldownMs
  }

  markFailed(providerId: string): void {
    this.cooldownUntil.set(providerId, Date.now() + this.cooldownMs)
  }

  markHealthy(providerId: string): void {
    this.cooldownUntil.delete(providerId)
  }

  isOpen(providerId: string): boolean {
    const until = this.cooldownUntil.get(providerId)
    if (!until) return false
    if (Date.now() >= until) {
      this.cooldownUntil.delete(providerId)
      return false
    }
    return true
  }

  reset(): void {
    this.cooldownUntil.clear()
  }
}

export const providerCircuitBreaker = new FailoverCircuitBreaker(60_000)

/** 判断错误是否属于可自动切备胎的瞬态服务商故障 */
export function isFailoverEligibleError(err: unknown): boolean {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase()
  if (msg.includes('abort') || msg.includes('cancel') || msg.includes('取消')) return false
  return (
    /\b(429|502|503|504|529)\b/.test(msg) ||
    msg.includes('rate limit') ||
    msg.includes('too many requests') ||
    msg.includes('overloaded') ||
    msg.includes('timeout') ||
    msg.includes('timed out') ||
    msg.includes('econnreset') ||
    msg.includes('fetch failed')
  )
}

/** 为故障主通道挑选下一个健康且已配置密钥的备胎服务商与默认模型 */
export function pickFallbackProvider(
  settings: AppSettings,
  failedProviderId: string,
  breaker: FailoverCircuitBreaker = providerCircuitBreaker
): { provider: ResolvedProvider; model: ModelId } | null {
  const candidates: Array<{ providerId: string; model: ModelId }> = []

  for (const p of settings.providers ?? []) {
    if (p.id === failedProviderId) continue
    if (!p.baseUrl?.trim()) continue
    // 本地服务（localhost / 127.0.0.1）允许空 key，云端服务商需要有效 key
    const isLocal = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(p.baseUrl)
    if (!isLocal && !p.apiKey?.trim()) continue
    if (breaker.isOpen(p.id)) continue
    const firstModel = p.models?.[0]
    if (!firstModel) continue
    candidates.push({ providerId: p.id, model: firstModel })
  }

  if (failedProviderId !== DEEPSEEK_PROVIDER_ID && settings.apiKey?.trim() && !breaker.isOpen(DEEPSEEK_PROVIDER_ID)) {
    candidates.push({ providerId: DEEPSEEK_PROVIDER_ID, model: DS_MODEL_FLASH })
  }

  const chosen = candidates[0]
  if (!chosen) return null
  return {
    provider: resolveActiveProvider(settings, chosen.providerId),
    model: chosen.model,
  }
}

export interface RouteModelInput {
  settings: AppSettings
  requestedProviderId?: string
  requestedModel: ModelId
  mode: Mode
  messages: ApiMessage[]
  hasDesktopTools?: boolean
  breaker?: FailoverCircuitBreaker
}

/** 根据任务意图、隐私标记、成本策略与健康状态计算最终路由决策 */
export async function routeModelDecision(input: RouteModelInput): Promise<RouteDecision> {
  const { settings, requestedProviderId, messages, hasDesktopTools } = input
  const breaker = input.breaker ?? providerCircuitBreaker
  const baseProvider = resolveActiveProvider(settings, requestedProviderId)
  // 第三方服务商原样保留模型 ID（禁止把第三方目录里的 deepseek-v4.1-flash 改写成 deepseek-flash 导致 404）
  const requestedModel = (
    baseProvider.isDeepSeek
      ? (normalizeModelId(input.requestedModel) ?? input.requestedModel)
      : input.requestedModel
  ) as ModelId
  const cfg = settings.smartRouter

  if (!cfg?.enabled) {
    return {
      provider: baseProvider,
      model: requestedModel,
      category: 'passthrough',
      reason: '智能路由未启用',
      routed: false,
    }
  }

  const lastUser = extractLastUserText(messages)

  // 1. 隐私敏感任务 → 强制路由至端侧本地模型服务商
  if (cfg.localPrivacyProviderId && PRIVACY_REGEX.test(lastUser)) {
    const localCfg = (settings.providers ?? []).find((p) => p.id === cfg.localPrivacyProviderId)
    if (localCfg && localCfg.models?.[0]) {
      const localProvider = resolveActiveProvider(settings, localCfg.id)
      const localModel = localCfg.models[0]
      const reason = `检测到敏感/涉密关键词，自动切换至端侧隐私模型 ${localProvider.name} (${localModel})`
      await recordRouteDecision({
        category: 'privacy_local',
        fromModel: requestedModel,
        toModel: localModel,
        providerName: localProvider.name,
        reason,
        estimatedSavedCny: estimateFlashSavingsCny(lastUser.length),
      })
      return { provider: localProvider, model: localModel, category: 'privacy_local', reason, routed: true }
    }
  }

  // 2. 主通道处于熔断期 → 直接走健康备胎
  if (cfg.autoFailover !== false && breaker.isOpen(baseProvider.id)) {
    const fb = pickFallbackProvider(settings, baseProvider.id, breaker)
    if (fb) {
      const reason = `主服务商 ${baseProvider.name} 处于容灾熔断期，自动路由至备胎 ${fb.provider.name} (${fb.model})`
      await recordRouteDecision({
        category: 'failover',
        fromModel: requestedModel,
        toModel: fb.model,
        providerName: fb.provider.name,
        reason,
        estimatedSavedCny: 0,
      })
      return { provider: fb.provider, model: fb.model, category: 'failover', reason, routed: true }
    }
  }

  // 3. 内置 DeepSeek 能力/成本自适应分流
  if (baseProvider.isDeepSeek && cfg.preferFlashForRoutine !== false) {
    if (PRO_ESCALATE_REGEX.test(lastUser)) {
      if (requestedModel !== DS_MODEL_PRO) {
        const reason = '识别为深度架构/规划/根因排查任务，自动升档至 DeepSeek V4 Pro'
        await recordRouteDecision({
          category: 'pro_escalate',
          fromModel: requestedModel,
          toModel: DS_MODEL_PRO,
          providerName: baseProvider.name,
          reason,
          estimatedSavedCny: 0,
        })
        return { provider: baseProvider, model: DS_MODEL_PRO, category: 'pro_escalate', reason, routed: true }
      }
    } else if (hasDesktopTools || FLASH_ROUTINE_REGEX.test(lastUser)) {
      if (requestedModel !== DS_MODEL_FLASH) {
        const saved = estimateFlashSavingsCny(lastUser.length)
        const reason = hasDesktopTools
          ? '桌面/GUI 交互任务自动路由至原生多模态 DeepSeek-V4.1-Flash-1214'
          : '常规巡检/整理任务自动下沉至 DeepSeek-V4.1-Flash-1214 降本提速'
        await recordRouteDecision({
          category: 'flash_offload',
          fromModel: requestedModel,
          toModel: DS_MODEL_FLASH,
          providerName: baseProvider.name,
          reason,
          estimatedSavedCny: saved,
        })
        return { provider: baseProvider, model: DS_MODEL_FLASH, category: 'flash_offload', reason, routed: true }
      }
    }
  }

  return {
    provider: baseProvider,
    model: requestedModel,
    category: 'passthrough',
    reason: '保持当前选定模型',
    routed: false,
  }
}

/** 带 429/超时熔断自动切备胎的执行包装器 */
export async function runWithProviderFailover<T>(
  settings: AppSettings,
  primaryProvider: ResolvedProvider,
  primaryModel: ModelId,
  execute: (provider: ResolvedProvider, model: ModelId) => Promise<T>,
  onFailover?: (fallbackProvider: ResolvedProvider, fallbackModel: ModelId, reason: string) => void
): Promise<T> {
  try {
    const out = await execute(primaryProvider, primaryModel)
    providerCircuitBreaker.markHealthy(primaryProvider.id)
    return out
  } catch (err) {
    const autoFailover = settings.smartRouter?.enabled && settings.smartRouter.autoFailover !== false
    if (!autoFailover || !isFailoverEligibleError(err)) throw err

    providerCircuitBreaker.markFailed(primaryProvider.id)
    const fallback = pickFallbackProvider(settings, primaryProvider.id)
    if (!fallback) throw err

    const errMsg = err instanceof Error ? err.message : String(err)
    const reason = `${primaryProvider.name} 异常 (${errMsg.slice(0, 80)})，已自动切换至 ${fallback.provider.name} (${fallback.model})`
    await recordRouteDecision({
      category: 'failover',
      fromModel: primaryModel,
      toModel: fallback.model,
      providerName: fallback.provider.name,
      reason,
      estimatedSavedCny: 0,
    })
    onFailover?.(fallback.provider, fallback.model, reason)
    const out = await execute(fallback.provider, fallback.model)
    providerCircuitBreaker.markHealthy(fallback.provider.id)
    return out
  }
}
