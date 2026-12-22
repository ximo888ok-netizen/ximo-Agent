import type { NormalizedUsage } from './types'

/**
 * normaliseUsage — 多服务商 Usage 字段归一化
 *
 * 兼容以下主流与第三方中转形态：
 * - DeepSeek: prompt_cache_hit_tokens / prompt_cache_miss_tokens 在 usage 顶层
 * - OpenAI / OneAPI / NewAPI / OpenRouter / vLLM / 硅基流动 / 火山 / 百炼:
 *     prompt_tokens / completion_tokens / total_tokens + prompt_tokens_details.cached_tokens
 * - Anthropic / Gemini 兼容代理:
 *     input_tokens / output_tokens + cache_read_input_tokens
 *
 * 哪边报告非零值就用哪边；当只有 hit 时派生 miss = prompt - hit，
 * 保证 hit + miss == prompt，状态行百分比正确。
 */
export function normaliseUsage(raw: {
  prompt_tokens?: number
  completion_tokens?: number
  total_tokens?: number
  input_tokens?: number
  output_tokens?: number
  prompt_cache_hit_tokens?: number
  prompt_cache_miss_tokens?: number
  cache_read_input_tokens?: number
  prompt_tokens_details?: { cached_tokens?: number; reasoning_tokens?: number }
  completion_tokens_details?: { reasoning_tokens?: number }
  finish_reason?: string
}): NormalizedUsage {
  const promptTokens = raw.prompt_tokens ?? raw.input_tokens ?? 0
  const completionTokens = raw.completion_tokens ?? raw.output_tokens ?? 0
  let hit = raw.prompt_cache_hit_tokens ?? 0
  let miss = raw.prompt_cache_miss_tokens ?? 0

  // OpenAI/MiMo 形态：嵌套在 prompt_tokens_details 下
  if (hit === 0 && raw.prompt_tokens_details?.cached_tokens) {
    hit = raw.prompt_tokens_details.cached_tokens
  }
  // Anthropic 代理形态：cache_read_input_tokens
  if (hit === 0 && raw.cache_read_input_tokens) {
    hit = raw.cache_read_input_tokens
  }

  // 派生 miss — 当后端只给 hit 时，miss = prompt - hit
  if (miss === 0 && hit > 0 && promptTokens > hit) {
    miss = promptTokens - hit
  }

  let reasoningTokens = 0
  if (raw.completion_tokens_details?.reasoning_tokens) {
    reasoningTokens = raw.completion_tokens_details.reasoning_tokens
  } else if (raw.prompt_tokens_details?.reasoning_tokens) {
    reasoningTokens = raw.prompt_tokens_details.reasoning_tokens
  }

  const rawTotal = raw.total_tokens ?? 0
  const totalTokens = rawTotal > 0 ? rawTotal : promptTokens + completionTokens

  return {
    promptTokens,
    completionTokens,
    totalTokens,
    cacheHitTokens: hit,
    cacheMissTokens: miss,
    reasoningTokens,
    finishReason: raw.finish_reason ?? ''
  }
}
