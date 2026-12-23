import type { ChatRequest, ToolDefinition, ReasoningEffort } from '@shared/types'
import { errorResult } from './context'
import type { StreamHandlers, SingleCallResult } from './types'
import type { ProviderCapabilities } from './provider'
import { callDeepSeekStreamOnce, type StreamIdleOptions } from './api-stream-once'
import type { EphemeralVisualFrame, RequestProtocolOptions } from './api-request-builder'

// re-export — 保持 index.ts 和 sub-agent.ts 的导入路径不变
export { toApiEffort, type EphemeralVisualFrame, type RequestProtocolOptions } from './api-request-builder'
export { type StreamIdleOptions } from './api-stream-once'
export { testConnection } from './api-test'

// ---------- 常量 ----------

/** 流式连接断开/瞬态限流最大重试次数 — 重放便宜是因为 prompt cache 命中 */
const MAX_STREAM_RECONNECTS = 3
const STREAM_RETRY_DELAYS_MS = [1_500, 3_500, 7_000]

/** 可被 AbortSignal 立即打断的指数退避等待 */
export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort)
      resolve(true)
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve(false)
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
  })
}

// ---------- 公开接口：带 emitted 标志 + 零输出重放的流式调用 ----------

/**
 * callDeepSeekStream — C1 emitted 标志 + 零输出重放
 *
 * - 维护 emitted 标志：任何 reasoning/text/tool_call chunk 已发出则为 true
 * - 连接断开时：emitted=false → 重放整个请求（≤ MAX_STREAM_RECONNECTS 次）
 * - 连接断开时：emitted=true → 上报错误，不重放（避免重复输出）
 * - 重放便宜是因为 prompt cache 命中
 */
export async function callDeepSeekStream(
  apiKey: string,
  baseUrl: string,
  model: string,
  messages: { role: string; content: string; tool_calls?: unknown; tool_call_id?: string; reasoning_content?: string; server_tool_calls?: unknown }[],
  tools: ToolDefinition[] | undefined,
  thinkingMode: boolean,
  reasoningEffort: ReasoningEffort,
  temperature: number,
  maxTokens: number,
  handlers: StreamHandlers,
  caps?: ProviderCapabilities,
  ephemeralFrame?: EphemeralVisualFrame,
  idleOptions?: StreamIdleOptions,
  protocol?: RequestProtocolOptions
): Promise<SingleCallResult> {
  const isLocalEndpoint = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl)
  if (!apiKey && !isLocalEndpoint) {
    return errorResult('未配置 API Key。')
  }

  // 若自定义中转端点不支持原生多模态 image_url / stream_options / thinking 而返回 400/422，自动降级重试一次
  let activeFrame = ephemeralFrame
  let fellBackFromMultimodal = false
  let activeCaps: ProviderCapabilities | undefined = caps ? { ...caps } : undefined
  let fellBackFromParams = false

  for (let attempt = 0; attempt <= MAX_STREAM_RECONNECTS; attempt++) {
    const emittedRef = { value: false }
    const result = await callDeepSeekStreamOnce(
      apiKey, baseUrl, model, messages, tools,
      thinkingMode, reasoningEffort, temperature, maxTokens,
      handlers, emittedRef, activeCaps, activeFrame, idleOptions, protocol
    )

    // 用户取消 — 不重试，直接返回
    if (result.finishReason === 'cancelled') return result
    // 成功直接返回
    if (result.finishReason !== 'error') return result

    // 瞬态视觉帧触发 400（例如非官方中转站剥离了视觉接口）→ 降级纯文本立刻重试一次
    if (activeFrame && !fellBackFromMultimodal && !emittedRef.value && result.error?.includes('(400)')) {
      activeFrame = undefined
      fellBackFromMultimodal = true
      attempt--
      continue
    }

    // 第三方中转站不支持 DeepSeek 专属参数（thinking / reasoning_effort / stream_options）返回 400/422 → 剥离后自动重试一次
    if (
      !fellBackFromParams &&
      !emittedRef.value &&
      result.error &&
      (/\((400|422)\)/.test(result.error)) &&
      /(stream_options|include_usage|enable_thinking|thinking|reasoning_effort|unknown|extra_forbidden|unrecognized|not supported)/i.test(result.error)
    ) {
      const lower = result.error.toLowerCase()
      activeCaps = {
        sendReasoningParams: lower.includes('stream_options') || lower.includes('include_usage')
          ? (activeCaps?.sendReasoningParams ?? true)
          : false,
        sendStreamUsage: (lower.includes('stream_options') || lower.includes('include_usage'))
          ? false
          : (activeCaps?.sendStreamUsage ?? true),
      }
      fellBackFromParams = true
      attempt--
      continue
    }

    if (!isTransientRetryableError(result.error)) return result

    // 已有部分输出 → 此层不直接重放（避免重复发送相同 chunk）；
    // 持续模式由 agent-loop 轮次级退避自愈接管完整重放！
    if (emittedRef.value) {
      return { ...result, error: `流式传输中断（已有部分输出，不重放）：${result.error}` }
    }

    // 零输出 + 瞬态连接/限流/5xx/超时 → 退避等待后重放
    if (attempt >= MAX_STREAM_RECONNECTS) {
      return { ...result, error: `流式连接断开，已重试 ${MAX_STREAM_RECONNECTS} 次仍失败：${result.error}` }
    }
    const waitMs = STREAM_RETRY_DELAYS_MS[attempt] ?? 7_000
    const stayedAlive = await sleepWithAbort(waitMs, handlers.signal)
    if (!stayedAlive) {
      return { finishReason: 'cancelled', content: '', reasoningContent: '', toolCalls: [], emitted: false }
    }
    // 继续重试
  }

  return errorResult('重试次数已用尽')
}

/**
 * 判断错误是否为可自动退避重试的瞬态网络/限流/网关/断流故障
 * 明确排除用户主动取消以及 400/401/403/404 等永久性配置错误
 */
export function isTransientRetryableError(error?: string): boolean {
  if (!error) return false
  const lower = error.toLowerCase()
  if (lower.includes('取消') || lower.includes('user abort')) return false
  if (/\((400|401|403|404|422)\)/.test(lower)) return false
  return (
    /\b(429|500|502|503|504|529)\b/.test(lower) ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('overloaded') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('超时') ||
    lower.includes('network') ||
    lower.includes('连接') ||
    lower.includes('中断') ||
    lower.includes('eof') ||
    lower.includes('premature') ||
    lower.includes('reset') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('econnrefused') ||
    lower.includes('socket') ||
    lower.includes('terminated') ||
    lower.includes('fetch') ||
    lower.includes('aborted')
  )
}

// ---------- 兼容旧接口：无工具调用的简单流式（向后兼容）----------

/**
 * 简单流式聊天（无 Agent Loop / 无工具调用）
 * 保留用于不需要工具的场景
 */
export async function streamChat(
  apiKey: string,
  baseUrl: string,
  request: ChatRequest,
  handlers: StreamHandlers,
  caps?: ProviderCapabilities
): Promise<void> {
  const { onChunk, signal } = handlers

  const isLocalEndpoint = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl)
  if (!apiKey && !isLocalEndpoint) {
    onChunk({ done: true, error: '未配置 API Key，请在设置中填写你的 API 密钥。' })
    return
  }

  const idleOptions = request.persistentMode || request.reasoningEffort === 'max' || request.reasoningEffort === 'ultra'
    ? { firstTokenMs: 240_000, streamIdleMs: 150_000 }
    : undefined
  const result = await callDeepSeekStream(
    apiKey,
    baseUrl,
    request.model,
    request.messages.map((m) => ({ role: m.role, content: m.content, ...(m.reasoning_content !== undefined ? { reasoning_content: m.reasoning_content } : {}), ...(m.server_tool_calls !== undefined ? { server_tool_calls: m.server_tool_calls } : {}) })),
    undefined, // 无工具
    request.thinkingMode,
    request.reasoningEffort,
    request.temperature,
    request.maxTokens,
    { onChunk, signal },
    caps,
    undefined,
    idleOptions,
    {
      contextWindow: request.contextWindow,
      nativeWebTools: request.nativeWebTools,
      latestReminder: request.latestReminder,
      userId: request.userId,
      title: request.titleEnabled,
      nativeImages: request.nativeImages
    }
  )

  if (result.finishReason === 'error') {
    onChunk({ done: true, error: result.error })
  } else {
    onChunk({ done: true })
  }
}
