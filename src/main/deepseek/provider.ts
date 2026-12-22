/**
 * 服务商解析层 — 将 settings 解析为当前活跃的模型服务商配置。
 *
 * 内置 DeepSeek 服务商（id='deepseek'）复用顶层 apiKey/baseUrl 字段，
 * 能力全开，行为与历史版本完全一致。
 * 自定义服务商从 providers 列表读取，DeepSeek 专属参数由能力开关门控。
 */

import type { AppSettings } from '@shared/types'

/** 服务商能力开关 — 控制是否发送 DeepSeek 专属请求参数 */
export interface ProviderCapabilities {
  /** 发送 enable_thinking / reasoning_effort，并保留消息中的 reasoning_content 字段 */
  sendReasoningParams: boolean
  /** 发送 stream_options.include_usage */
  sendStreamUsage: boolean
}

/** 解析后的活跃服务商 */
export interface ResolvedProvider {
  id: string
  name: string
  apiKey: string
  baseUrl: string
  /** 上下文窗口大小（tokens） */
  contextWindow: number
  /** 单次最大输出 token */
  maxOutputTokens: number
  /** 是否为内置 DeepSeek 服务商 */
  isDeepSeek: boolean
  capabilities: ProviderCapabilities
}

/** 内置 DeepSeek 服务商 ID */
export const DEEPSEEK_PROVIDER_ID = 'deepseek'

/** DeepSeek-V4 系列上下文窗口 */
const DEEPSEEK_CONTEXT_WINDOW = 1_000_000

/** 自定义服务商缺省上下文窗口 */
const DEFAULT_CUSTOM_CONTEXT_WINDOW = 131_072

/** 自定义服务商缺省最大输出 token */
const DEFAULT_CUSTOM_MAX_OUTPUT = 8192

/**
 * 解析活跃服务商。
 * @param settings   应用设置
 * @param providerId 指定服务商 ID（缺省取 settings.activeProviderId）
 *
 * 自定义服务商不存在时回退到内置 DeepSeek，保证链路不中断。
 */
/** 常见模型上下文窗口推断（仅在第三方服务商未显式配置 contextWindowTokens 时作为兜底） */
export function inferModelContextWindow(model: string | undefined, fallback = DEFAULT_CUSTOM_CONTEXT_WINDOW): number {
  const m = (model ?? '').toLowerCase()
  if (!m) return fallback
  if (m.includes('deepseek-v4') || m.includes('deepseek-flash')) return DEEPSEEK_CONTEXT_WINDOW
  if (m.includes('gemini-2') || m.includes('gemini-3') || m.includes('gemini-1.5')) return 1_000_000
  if (m.includes('claude')) return 200_000
  if (m.includes('gpt-5') || m.includes('gpt-4.1') || m.includes('o3') || m.includes('o4')) return 200_000
  if (m.includes('kimi') || m.includes('moonshot') || m.includes('qwen3') || m.includes('qwen2.5')) return 131_072
  if (m.includes('glm-4') || m.includes('glm-5') || m.includes('doubao') || m.includes('minimax')) return 131_072
  return fallback
}

export function resolveActiveProvider(settings: AppSettings, providerId?: string): ResolvedProvider {
  const id = providerId || settings.activeProviderId || DEEPSEEK_PROVIDER_ID

  if (id === DEEPSEEK_PROVIDER_ID) {
    return {
      id: DEEPSEEK_PROVIDER_ID,
      name: 'DeepSeek',
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      contextWindow: DEEPSEEK_CONTEXT_WINDOW,
      maxOutputTokens: settings.maxTokens,
      isDeepSeek: true,
      capabilities: { sendReasoningParams: true, sendStreamUsage: true }
    }
  }

  const cfg = (settings.providers ?? []).find((p) => p.id === id)
  if (!cfg) {
    return resolveActiveProvider(settings, DEEPSEEK_PROVIDER_ID)
  }

  const activeCustomModel = cfg.models?.includes(settings.model) ? settings.model : undefined
  return {
    id: cfg.id,
    name: cfg.name,
    apiKey: cfg.apiKey,
    baseUrl: cfg.baseUrl,
    contextWindow: cfg.contextWindowTokens ?? inferModelContextWindow(activeCustomModel, DEFAULT_CUSTOM_CONTEXT_WINDOW),
    maxOutputTokens: cfg.maxOutputTokens ?? DEFAULT_CUSTOM_MAX_OUTPUT,
    isDeepSeek: false,
    capabilities: {
      sendReasoningParams: cfg.sendReasoningParams ?? true,
      sendStreamUsage: cfg.sendStreamUsage ?? true
    }
  }
}
