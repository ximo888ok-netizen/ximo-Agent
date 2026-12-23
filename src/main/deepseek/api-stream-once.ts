/**
 * callDeepSeekStreamOnce — 单次流式请求（兼容官方 DeepSeek 与任意 OpenAI 兼容第三方 API）
 *
 * 关键兼容性设计：
 * 1. 不在 choice.finish_reason 提前 return —— 继续读到 data: [DONE] 或 EOF，
 *    确保捕获 OpenAI/OneAPI/NewAPI/OpenRouter/vLLM/硅基流动/火山/百炼在末尾独立帧发送的 usage。
 * 2. 同时识别 delta.reasoning_content 与 delta.reasoning（兼容第三方中转站思考字段）。
 * 3. 全程实测 TTFT（首字延迟）与 tok/s（实时流式 + 精确终态），并在第三方未返回 usage 时
 *    自动以本地轻量分词估算兜底（标注 estimated: true），避免上下文与输入输出显示空白。
 */

import type { ToolDefinition, ReasoningEffort } from '@shared/types'
import { collectToolCalls } from './context'
import type { StreamHandlers, SingleCallResult } from './types'
import { normaliseUsage } from '@shared/cache'
import type { NormalizedUsage } from '@shared/cache'
import type { ProviderCapabilities } from './provider'
import { buildRequestBody, type EphemeralVisualFrame, type RequestProtocolOptions } from './api-request-builder'

/** 轻量多语种 Token 估算（CJK 约 1.5 字/tok，ASCII/代码约 3.8 字符/tok）— 零重型依赖，永不抛错 */
export function estimateTokensApprox(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x30ff) || (code >= 0xff00 && code <= 0xffef)) {
      cjk++
    } else {
      other++
    }
  }
  return Math.max(1, Math.ceil(cjk / 1.45 + other / 3.8))
}

function estimatePromptTokens(
  messages: { role: string; content: string; tool_calls?: unknown; reasoning_content?: string }[],
  tools?: ToolDefinition[],
): number {
  let total = 0
  for (const m of messages) {
    total += 4 + estimateTokensApprox(m.content || '')
    if (m.reasoning_content) total += estimateTokensApprox(m.reasoning_content)
    if (m.tool_calls) total += estimateTokensApprox(JSON.stringify(m.tool_calls))
  }
  if (tools && tools.length > 0) {
    total += estimateTokensApprox(JSON.stringify(tools))
  }
  return total
}

function computeSpeed(completionTokens: number, requestStartAt: number, firstTokenAt: number | null, endAt: number): {
  tokensPerSec: number
  firstTokenMs: number
  elapsedMs: number
} {
  const elapsedMs = Math.max(1, endAt - requestStartAt)
  const firstTokenMs = firstTokenAt ? Math.max(0, firstTokenAt - requestStartAt) : elapsedMs
  // 生成速率按首字到达后的净生成时长计算（最低 80ms 防首包除零尖刺）
  const genMs = firstTokenAt ? Math.max(80, endAt - firstTokenAt) : Math.max(80, elapsedMs)
  const tokensPerSec = completionTokens > 0
    ? Number((completionTokens / (genMs / 1000)).toFixed(1))
    : 0
  return { tokensPerSec, firstTokenMs, elapsedMs }
}

export interface StreamIdleOptions {
  /** 首字到达前最大空闲超时（ms），默认 180s（持续模式 / max / ultra 240s） */
  firstTokenMs?: number
  /** 首字到达后流式帧间最大空闲超时（ms），默认 150s */
  streamIdleMs?: number
}

/**
 * emitted 标志：任何 reasoning/text/tool_call chunk 已发出则为 true。
 * 中断时由上层 callDeepSeekStream 决定是否重放。
 */
export async function callDeepSeekStreamOnce(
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
  emittedRef: { value: boolean },
  caps?: ProviderCapabilities,
  ephemeralFrame?: EphemeralVisualFrame,
  idleOptions?: StreamIdleOptions,
  protocol?: RequestProtocolOptions
): Promise<SingleCallResult> {
  const { onChunk, signal } = handlers
  const url = `${baseUrl.replace(/\/$/, '')}/chat/completions`
  const body = buildRequestBody(
    model, messages, tools, thinkingMode, reasoningEffort, temperature, maxTokens, caps, ephemeralFrame, protocol
  )

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`

  const requestStartAt = Date.now()
  let response: Response
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal
    })
  } catch (e) {
    if ((e as Error).name === 'AbortError') {
      return { finishReason: 'cancelled', content: '', reasoningContent: '', toolCalls: [], emitted: false }
    }
    const msg = e instanceof Error ? e.message : String(e)
    return { finishReason: 'error', content: '', reasoningContent: '', toolCalls: [], error: `网络请求失败：${msg}`, emitted: false }
  }

  if (!response.ok) {
    let errText = ''
    try {
      errText = await response.text()
      const errJson = JSON.parse(errText)
      errText = errJson?.error?.message || errText
    } catch { /* keep raw */ }
    return { finishReason: 'error', content: '', reasoningContent: '', toolCalls: [], error: `API 请求失败 (${response.status})：${errText || response.statusText}`, emitted: false }
  }

  if (!response.body) {
    return { finishReason: 'error', content: '', reasoningContent: '', toolCalls: [], error: 'API 返回了空响应体。', emitted: false }
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  let content = ''
  let reasoningContent = ''
  let refusalReason = ''
  let sawContentFilter = false
  let responseTitle = ''
  let serverToolCalls: unknown[] = []
  const toolCallsAcc = new Map<number, { id: string; name: string; arguments: string }>()
  let normalizedUsage: NormalizedUsage | undefined
  let pendingFinishReason: 'stop' | 'tool_calls' | 'length' | null = null
  let firstTokenAt: number | null = null
  let lastMetricsEmitAt = 0
  let toolArgsChars = 0

  const markOutputAndEmitSpeed = (): void => {
    const now = Date.now()
    if (firstTokenAt === null) firstTokenAt = now
    if (now - lastMetricsEmitAt >= 250) {
      lastMetricsEmitAt = now
      const estOut = estimateTokensApprox(content) + estimateTokensApprox(reasoningContent) + Math.ceil(toolArgsChars / 3.8)
      const speed = computeSpeed(estOut, requestStartAt, firstTokenAt, now)
      onChunk({
        streamMetrics: {
          completionTokens: estOut,
          tokensPerSec: speed.tokensPerSec,
          firstTokenMs: speed.firstTokenMs,
          elapsedMs: speed.elapsedMs,
        },
      })
    }
  }

  // ── 空闲看门狗（默认首字 180s / 流中 150s；持续模式与 max/ultra 档放宽至 240s / 150s）──
  const FIRST_TOKEN_IDLE_MS = idleOptions?.firstTokenMs ?? 180_000
  const STREAM_IDLE_MS = idleOptions?.streamIdleMs ?? 150_000
  let sawDoneSignal = false
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let idleTimedOut = false
  const resetIdleTimer = (): void => {
    if (idleTimer) clearTimeout(idleTimer)
    const timeoutMs = firstTokenAt === null ? FIRST_TOKEN_IDLE_MS : STREAM_IDLE_MS
    idleTimer = setTimeout(() => {
      idleTimedOut = true
      reader.cancel().catch(() => {})
    }, timeoutMs)
  }
  resetIdleTimer()
  const clearIdleTimer = (): void => {
    if (idleTimer) {
      clearTimeout(idleTimer)
      idleTimer = null
    }
  }

  /** 统一收尾：上报精确（或兜底估算）usage + tok/s 速率 */
  const finalize = (): SingleCallResult => {
    clearIdleTimer()
    const endAt = Date.now()
    const tcArray = collectToolCalls(toolCallsAcc)
    let finalUsage = normalizedUsage
    let estimated = false

    // 若第三方 API 完全未返回 usage（即使带了 stream_options.include_usage），启用本地诚实估算兜底
    if (!finalUsage && (content || reasoningContent || tcArray.length > 0)) {
      const estPrompt = estimatePromptTokens(messages, tools)
      const estOut = estimateTokensApprox(content)
        + estimateTokensApprox(reasoningContent)
        + (tcArray.length > 0 ? estimateTokensApprox(JSON.stringify(tcArray)) : 0)
      finalUsage = {
        promptTokens: estPrompt,
        completionTokens: estOut,
        totalTokens: estPrompt + estOut,
        cacheHitTokens: 0,
        cacheMissTokens: 0,
        reasoningTokens: reasoningContent ? estimateTokensApprox(reasoningContent) : 0,
        finishReason: pendingFinishReason ?? 'stop',
      }
      estimated = true
    }

    if (finalUsage) {
      const speed = computeSpeed(finalUsage.completionTokens, requestStartAt, firstTokenAt, endAt)
      onChunk({
        usage: {
          promptTokens: finalUsage.promptTokens,
          completionTokens: finalUsage.completionTokens,
          totalTokens: finalUsage.totalTokens,
          promptCacheHitTokens: finalUsage.cacheHitTokens,
          promptCacheMissTokens: finalUsage.cacheMissTokens,
          tokensPerSec: speed.tokensPerSec,
          firstTokenMs: speed.firstTokenMs,
          elapsedMs: speed.elapsedMs,
          ...(estimated ? { estimated: true } : {}),
        },
      })
    }

    const refusal = refusalReason || (sawContentFilter ? 'content_filter' : '')
    const titleField = responseTitle ? { title: responseTitle } : {}
    if (refusal) {
      return {
        finishReason: 'stop',
        content,
        reasoningContent,
        toolCalls: [],
        usage: finalUsage,
        emitted: emittedRef.value,
        refusal,
        ...(serverToolCalls.length > 0 ? { serverToolCalls } : {}),
        ...titleField
      }
    }

    const serverCallsField = serverToolCalls.length > 0 ? { serverToolCalls } : {}
    if (pendingFinishReason === 'tool_calls' || tcArray.length > 0) {
      return { finishReason: 'tool_calls', content, reasoningContent, toolCalls: tcArray, usage: finalUsage, emitted: emittedRef.value, ...serverCallsField, ...titleField }
    }
    if (pendingFinishReason === 'length') {
      return { finishReason: 'length', content, reasoningContent, toolCalls: [], usage: finalUsage, emitted: emittedRef.value, ...serverCallsField, ...titleField }
    }
    return { finishReason: 'stop', content, reasoningContent, toolCalls: [], usage: finalUsage, emitted: emittedRef.value, ...serverCallsField, ...titleField }
  }

  try {
    while (true) {
      resetIdleTimer()
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })

      let lineEnd: number
      while ((lineEnd = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, lineEnd).trim()
        buffer = buffer.slice(lineEnd + 1)

        if (!line || line.startsWith(':')) {
          // SSE keep-alive 注释必须重置空闲计时器（否则深度思考长首字会被误判超时）
          if (line.startsWith(':')) resetIdleTimer()
          continue
        }
        if (!line.startsWith('data:')) continue

        const data = line.slice(5).trim()
        if (data === '[DONE]') {
          sawDoneSignal = true
          return finalize()
        }

        try {
          const json = JSON.parse(data)
          const choice = json.choices?.[0]
          const delta = choice?.delta

          if (delta?.content) {
            content += delta.content
            emittedRef.value = true
            markOutputAndEmitSpeed()
            onChunk({ content: delta.content })
          }
          // 兼容官方 reasoning_content 与 OpenRouter / NewAPI / 硅基流动等第三方 reasoning 字段
          const reasoningDelta = delta?.reasoning_content || delta?.reasoning
          if (reasoningDelta) {
            reasoningContent += reasoningDelta
            emittedRef.value = true
            markOutputAndEmitSpeed()
            onChunk({ reasoningContent: reasoningDelta })
          }

          if (delta?.tool_calls) {
            emittedRef.value = true
            for (const tc of delta.tool_calls) {
              const idx = tc.index ?? 0
              if (!toolCallsAcc.has(idx)) {
                toolCallsAcc.set(idx, { id: tc.id ?? '', name: '', arguments: '' })
              }
              const acc = toolCallsAcc.get(idx)!
              if (tc.id) acc.id = tc.id
              if (tc.function?.name) {
                acc.name += tc.function.name
                toolArgsChars += tc.function.name.length
              }
              if (tc.function?.arguments) {
                acc.arguments += tc.function.arguments
                toolArgsChars += tc.function.arguments.length
              }
            }
            markOutputAndEmitSpeed()
          }

          if (json.usage) {
            normalizedUsage = normaliseUsage(json.usage)
          }

          // 内容安全拒答（Chat Completions 扩展：message.refusal / delta.refusal / finish_reason=content_filter）
          const refusalDelta = typeof delta?.refusal === 'string'
            ? delta.refusal
            : typeof choice?.message?.refusal === 'string'
              ? choice.message.refusal
              : typeof choice?.refusal === 'string'
                ? choice.refusal
                : ''
          if (refusalDelta) refusalReason += refusalDelta

          // 官方联网工具 server_tool_calls（多轮历史需原样回传）
          const serverCalls = delta?.server_tool_calls ?? choice?.message?.server_tool_calls ?? (json as Record<string, unknown>).server_tool_calls
          if (Array.isArray(serverCalls)) serverToolCalls.push(...serverCalls)

          // 官方会话标题（title:{enabled:true}）：流式在最后 chunk 的 delta.title，非流式在 message.title
          const titleChunk = typeof delta?.title === 'string'
            ? delta.title
            : typeof choice?.message?.title === 'string'
              ? choice.message.title
              : typeof (json as Record<string, unknown>).title === 'string'
                ? (json as Record<string, unknown>).title as string
                : ''
          if (titleChunk) responseTitle = titleChunk

          // ⚠ 不在此提前 return：OpenAI 规范下 finish_reason 在前、独立 usage 帧在后，
          // 必须记录 finish_reason 并继续读到 [DONE] / EOF 才能完整拿到第三方 API 的 usage。
          if (choice?.finish_reason) {
            const fr = choice.finish_reason
            if (fr === 'tool_calls') pendingFinishReason = 'tool_calls'
            else if (fr === 'length') pendingFinishReason = 'length'
            else if (fr === 'content_filter' || fr === 'refusal') {
              sawContentFilter = true
              pendingFinishReason = 'stop'
            } else if (fr === 'stop') pendingFinishReason = 'stop'
          }
        } catch {
          // 不完整的 JSON，跳过
        }
      }
    }
    if (idleTimedOut) {
      clearIdleTimer()
      return {
        finishReason: 'error',
        content,
        reasoningContent,
        toolCalls: [],
        usage: normalizedUsage,
        error: `流式响应空闲超时（${firstTokenAt === null ? `${Math.round(FIRST_TOKEN_IDLE_MS / 1000)}s 无首字` : `${Math.round(STREAM_IDLE_MS / 1000)}s 无数据`}）`,
        emitted: emittedRef.value,
      }
    }

    // 精准识别上游异常 EOF 断流：既未收到 data: [DONE]，也未收到 choice.finish_reason
    // 绝不能伪装成 finishReason='stop' 静默结束长程持续任务！
    if (!sawDoneSignal && pendingFinishReason === null) {
      let hasTruncatedToolArgs = false
      for (const tc of toolCallsAcc.values()) {
        const rawArgs = tc.arguments.trim()
        if (rawArgs) {
          try { JSON.parse(rawArgs) } catch { hasTruncatedToolArgs = true; break }
        }
      }
      if (toolCallsAcc.size === 0 || hasTruncatedToolArgs) {
        clearIdleTimer()
        return {
          finishReason: 'error',
          content,
          reasoningContent,
          toolCalls: [],
          usage: normalizedUsage,
          error: '流式连接异常中断（上游未发送结束标记即断开 EOF）',
          emitted: emittedRef.value,
        }
      }
    }

    return finalize()
  } catch (e) {
    clearIdleTimer()
    if ((e as Error).name === 'AbortError') {
      return { finishReason: 'cancelled', content, reasoningContent, toolCalls: [], usage: normalizedUsage, emitted: emittedRef.value }
    }
    const msg = e instanceof Error ? e.message : String(e)
    return { finishReason: 'error', content, reasoningContent, toolCalls: [], usage: normalizedUsage, error: `流式读取中断：${msg}`, emitted: emittedRef.value }
  }
}
