import { useStore } from '@renderer/store/useStore'
import { getActiveContextWindow } from '@renderer/lib/providers'
import type { Conversation } from '@shared/types'

interface Props {
  conversation: Conversation | null
}

function formatCompactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 10_000) return `${(n / 1_000).toFixed(1)}k`
  return n.toLocaleString()
}

/**
 * 会话级 Token & 速率遥测条 — 兼容官方 DeepSeek 与任意第三方 OpenAI 兼容 API
 *
 * 实时展示：
 * - 上下文占用进度条与百分比（精确显示当前占用 / 窗口上限）
 * - 输入 / 输出 Token 分项（第三方未返回 usage 时自动本地估算并以 ~ 诚实标注）
 * - 输出生成速率 tok/s（流式期间实时刷新，完成后保留本轮速率，悬停可见首字延迟 TTFT）
 * - 对话轮数与缓存命中率
 */
export function SessionTokenStats({ conversation }: Props): React.ReactElement | null {
  const isStreaming = useStore((s) => s.isStreaming)
  const contextWindow = useStore((s) => getActiveContextWindow(s.settings))
  const streamingConvId = useStore((s) => s.streamingConversationId)
  const streamingTokens = useStore((s) => s.streamingTokens)
  const streamingCacheHit = useStore((s) => s.streamingCacheHitTokens)
  const streamingCacheMiss = useStore((s) => s.streamingCacheMissTokens)
  const streamingPrompt = useStore((s) => s.streamingPromptTokens)
  const streamingCompletion = useStore((s) => s.streamingCompletionTokens)
  const streamingContext = useStore((s) => s.streamingContextTokens)
  const streamingTps = useStore((s) => s.streamingTokensPerSec)
  const streamingTtft = useStore((s) => s.streamingFirstTokenMs)
  const streamingEstimated = useStore((s) => s.streamingUsageEstimated)

  const isThisStreaming = isStreaming && streamingConvId === conversation?.id

  const convTotal = conversation?.totalTokens ?? 0
  const convCacheHit = conversation?.cacheHitTokens ?? 0
  const convCacheMiss = conversation?.cacheMissTokens ?? 0
  const convPrompt = conversation?.promptTokens ?? 0
  const convCompletion = conversation?.completionTokens ?? (convTotal > convPrompt ? convTotal - convPrompt : 0)

  const promptTokens = isThisStreaming ? convPrompt + (streamingPrompt ?? 0) : convPrompt
  const completionTokens = isThisStreaming ? convCompletion + (streamingCompletion ?? 0) : convCompletion
  const totalTokens = isThisStreaming
    ? Math.max(convTotal + (streamingTokens ?? 0), promptTokens + completionTokens)
    : convTotal
  const cacheHitTokens = isThisStreaming ? convCacheHit + (streamingCacheHit ?? 0) : convCacheHit
  const cacheMissTokens = isThisStreaming ? convCacheMiss + (streamingCacheMiss ?? 0) : convCacheMiss

  const CONTEXT_WINDOW = contextWindow
  const contextTokens = isThisStreaming
    ? (streamingContext ?? 0) || (conversation?.contextTokens ?? 0)
    : (conversation?.contextTokens ?? 0)
  const contextPct = contextTokens > 0 ? (contextTokens / CONTEXT_WINDOW) * 100 : 0

  const tokensPerSec = isThisStreaming
    ? (streamingTps ?? conversation?.lastTokensPerSec ?? 0)
    : (conversation?.lastTokensPerSec ?? 0)
  const firstTokenMs = isThisStreaming
    ? (streamingTtft ?? conversation?.lastFirstTokenMs)
    : conversation?.lastFirstTokenMs
  const isEstimated = isThisStreaming ? streamingEstimated : Boolean(conversation?.usageEstimated)

  const barToneClass = contextPct >= 80
    ? 'bg-state-error'
    : contextPct >= 55
      ? 'bg-state-warning'
      : 'bg-accent'
  const textToneClass = contextPct >= 80
    ? 'text-state-error'
    : contextPct >= 55
      ? 'text-state-warning'
      : 'text-text-secondary'

  const totalCacheDenom = cacheHitTokens + cacheMissTokens
  const hitRate = totalCacheDenom > 0
    ? (cacheHitTokens / totalCacheDenom) * 100
    : (promptTokens > 0 && cacheHitTokens > 0 ? (cacheHitTokens / promptTokens) * 100 : 0)

  const turns = conversation?.messages.filter((m) => m.role === 'user').length ?? 0

  if (turns === 0 && totalTokens === 0 && cacheHitTokens === 0 && contextTokens === 0 && tokensPerSec === 0) {
    return null
  }

  const approxPrefix = isEstimated ? '~' : ''

  return (
    <div className="ml-auto flex h-6 shrink-0 flex-wrap items-center justify-end gap-x-2.5 gap-y-1 text-[11px] text-text-muted">
      {/* 上下文窗口占用 */}
      {contextTokens > 0 && (
        <div
          className="flex items-center gap-1.5"
          title={`上下文占用：${approxPrefix}${contextTokens.toLocaleString()} / ${CONTEXT_WINDOW.toLocaleString()} tokens (${contextPct.toFixed(1)}%)${isEstimated ? ' · 第三方未回传 usage，已本地估算' : ''}`}
        >
          <span>上下文</span>
          <div className="relative h-1.5 w-12 overflow-hidden rounded-full bg-border-subtle">
            <div
              className={`absolute inset-y-0 left-0 rounded-full transition-[width] duration-base ${barToneClass}`}
              style={{ width: `${Math.min(contextPct, 100)}%` }}
            />
          </div>
          <span className={`font-mono font-medium tabular-nums ${textToneClass}`}>
            {contextPct.toFixed(1)}%
          </span>
        </div>
      )}

      {contextTokens > 0 && <span className="text-text-quaternary" aria-hidden="true">·</span>}

      {/* 输入 / 输出 Token 分项 */}
      {(promptTokens > 0 || completionTokens > 0 || totalTokens > 0) && (
        <>
          <span
            className="inline-flex items-center gap-1"
            title={`总消耗 ${approxPrefix}${totalTokens.toLocaleString()} tokens · 输入 ${approxPrefix}${promptTokens.toLocaleString()} · 输出 ${approxPrefix}${completionTokens.toLocaleString()}${isEstimated ? '（估算）' : ''}`}
          >
            <span>入</span>
            <span className="font-mono font-medium tabular-nums text-text-secondary">
              {promptTokens > 0 ? `${approxPrefix}${formatCompactTokens(promptTokens)}` : '—'}
            </span>
            <span className="text-text-quaternary">/</span>
            <span>出</span>
            <span className="font-mono font-medium tabular-nums text-text-secondary">
              {completionTokens > 0 ? `${approxPrefix}${formatCompactTokens(completionTokens)}` : '—'}
            </span>
          </span>
          <span className="text-text-quaternary" aria-hidden="true">·</span>
        </>
      )}

      {/* 实时 / 本轮生成速率 tok/s */}
      {tokensPerSec > 0 && (
        <>
          <span
            className="inline-flex items-center gap-1"
            title={`生成速率 ${tokensPerSec.toFixed(1)} tokens/s${firstTokenMs !== undefined ? ` · 首字延迟 ${(firstTokenMs / 1000).toFixed(2)}s` : ''}`}
          >
            <span className={`font-mono font-medium tabular-nums ${isThisStreaming ? 'text-accent' : 'text-text-secondary'}`}>
              {tokensPerSec.toFixed(1)}
            </span>
            <span>tok/s</span>
          </span>
          <span className="text-text-quaternary" aria-hidden="true">·</span>
        </>
      )}

      {/* 对话轮数 */}
      <span className="inline-flex items-center gap-1">
        <span>轮数</span>
        <span className="font-mono font-medium tabular-nums text-text-secondary">{turns > 0 ? turns : '—'}</span>
      </span>

      {/* 缓存命中率（仅当命中 > 0 或服务端报告缓存明细时展示） */}
      {(totalCacheDenom > 0 || cacheHitTokens > 0) && (
        <>
          <span className="text-text-quaternary" aria-hidden="true">·</span>
          <span
            className="inline-flex items-center gap-1"
            title={`缓存命中 ${cacheHitTokens.toLocaleString()} tokens · 聚合命中率 ${hitRate.toFixed(1)}%`}
          >
            <span>缓存</span>
            <span className={`font-mono font-medium tabular-nums ${hitRate >= 50 ? 'text-state-success' : 'text-text-secondary'}`}>
              {hitRate.toFixed(0)}%
            </span>
          </span>
        </>
      )}
    </div>
  )
}
