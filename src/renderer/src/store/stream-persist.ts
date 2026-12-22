import type { ChatMessage, StoreState } from './useStore'
import type { ActiveStreamState } from './types'

export type SetState = (
  partial: Partial<StoreState> | ((s: StoreState) => Partial<StoreState>)
) => void

/** 流式结束后的通用重置字段（仅作用于当前视图镜像） */
export const STREAMING_RESET: Partial<StoreState> = {
  isStreaming: false,
  streamingContent: '',
  streamingReasoning: '',
  streamingSegments: [],
  streamingConversationId: null,
  streamingAssistantId: null,
  streamingTokens: null,
  streamingCacheHitTokens: null,
  streamingCacheMissTokens: null,
  streamingPromptTokens: null,
  streamingCompletionTokens: null,
  streamingContextTokens: null,
  streamingTokensPerSec: null,
  streamingFirstTokenMs: null,
  streamingUsageEstimated: false,
  streamingToolCalls: [],
  streamingPersistentState: null,
}

/** 创建单会话独立流式运行状态 */
export function createActiveStream(conversationId: string, assistantId: string): ActiveStreamState {
  return {
    conversationId,
    assistantId,
    startedAt: Date.now(),
    content: '',
    reasoning: '',
    segments: [{ reasoning: '', content: '', toolCalls: [], events: [] }],
    toolCalls: [],
    tokens: null,
    cacheHitTokens: null,
    cacheMissTokens: null,
    promptTokens: null,
    completionTokens: null,
    contextTokens: null,
    tokensPerSec: null,
    firstTokenMs: null,
    usageEstimated: false,
    persistentState: null,
  }
}

/** 把指定会话的活跃流快照映射为顶层 UI 镜像字段（未运行则返回 STREAMING_RESET） */
export function projectStreamView(stream: ActiveStreamState | undefined): Partial<StoreState> {
  if (!stream) return { ...STREAMING_RESET }
  return {
    isStreaming: true,
    streamingConversationId: stream.conversationId,
    streamingAssistantId: stream.assistantId,
    streamingContent: stream.content,
    streamingReasoning: stream.reasoning,
    streamingSegments: stream.segments,
    streamingToolCalls: stream.toolCalls,
    streamingTokens: stream.tokens,
    streamingCacheHitTokens: stream.cacheHitTokens,
    streamingCacheMissTokens: stream.cacheMissTokens,
    streamingPromptTokens: stream.promptTokens,
    streamingCompletionTokens: stream.completionTokens,
    streamingContextTokens: stream.contextTokens,
    streamingTokensPerSec: stream.tokensPerSec,
    streamingFirstTokenMs: stream.firstTokenMs,
    streamingUsageEstimated: stream.usageEstimated,
    streamingPersistentState: stream.persistentState,
  }
}

/**
 * 原地更新某个后台/前台会话的活跃流快照：
 * - 始终写入 `activeStreams[conversationId]`
 * - 仅当 `conversationId === s.currentConversationId` 时同步刷新顶层前台视图镜像，
 *   切换走之后后台会话继续静默累积，切回来瞬间恢复完整实时画面。
 */
export function patchActiveStream(
  s: StoreState,
  conversationId: string,
  patch: Partial<ActiveStreamState>,
): Partial<StoreState> {
  const prev = s.activeStreams[conversationId]
  if (!prev) return {}
  const updated: ActiveStreamState = { ...prev, ...patch }
  const nextActive = { ...s.activeStreams, [conversationId]: updated }
  if (s.currentConversationId === conversationId) {
    return { activeStreams: nextActive, ...projectStreamView(updated) }
  }
  return { activeStreams: nextActive }
}

/** 移除单个会话的活跃流并重新同步当前视图（不影响其他后台会话） */
export function removeActiveStream(
  s: StoreState,
  conversationId: string,
  extra?: Partial<StoreState>,
): Partial<StoreState> {
  const nextActive = { ...s.activeStreams }
  delete nextActive[conversationId]
  const currentView = s.currentConversationId ? projectStreamView(nextActive[s.currentConversationId]) : { ...STREAMING_RESET }
  return {
    activeStreams: nextActive,
    ...currentView,
    ...(extra ?? {}),
  }
}

export interface ConvTokenPatch {
  total: number
  prompt: number
  completion?: number
  cacheHit: number
  cacheMiss?: number
  tokensPerSec?: number
  firstTokenMs?: number
  estimated?: boolean
}

/** 构造「持久化 assistant 消息 + 仅清理本会话流式状态」的 state patch */
export function buildPersistPatch(
  s: StoreState, conversationId: string, msgPatch: Partial<ChatMessage>,
  convTokens: ConvTokenPatch | null,
  error?: string, contextTokens?: number,
  explicitAssistantId?: string,
): Partial<StoreState> {
  const stream = s.activeStreams[conversationId]
  const assistantId = explicitAssistantId ?? stream?.assistantId ?? (s.streamingConversationId === conversationId ? s.streamingAssistantId : null)
  const nextActive = { ...s.activeStreams }
  delete nextActive[conversationId]

  const isViewingThis = s.currentConversationId === conversationId
  const currentView = s.currentConversationId ? projectStreamView(nextActive[s.currentConversationId]) : { ...STREAMING_RESET }

  // 后台会话出错时，绝不能静默丢弃 error：写入会话 lastError，并在消息末尾附带醒目中断原因提示
  const effectiveMsgPatch: Partial<ChatMessage> = (() => {
    if (!error || isViewingThis) return msgPatch
    const errLine = `\n\n> ⚠️ 后台任务已中断：${error}`
    const nextContent = ((msgPatch.content ?? '') + errLine).trimStart()
    const nextSegments = msgPatch.segments && msgPatch.segments.length > 0
      ? msgPatch.segments.map((seg, idx) => {
          if (idx !== msgPatch.segments!.length - 1) return seg
          const prevEvents = seg.events ? [...seg.events] : []
          prevEvents.push({ type: 'content', text: errLine })
          return { ...seg, content: (seg.content || '') + errLine, events: prevEvents }
        })
      : msgPatch.segments
    return {
      ...msgPatch,
      content: nextContent,
      ...(nextSegments ? { segments: nextSegments } : {}),
    }
  })()

  return {
    conversations: s.conversations.map((c) =>
      c.id === conversationId
        ? {
            ...c,
            messages: c.messages.map((m) => m.id === assistantId ? { ...m, ...effectiveMsgPatch, timestamp: Date.now() } : m),
            lastError: error ?? undefined,
            ...(convTokens ? {
              totalTokens: (c.totalTokens ?? 0) + convTokens.total,
              promptTokens: (c.promptTokens ?? 0) + convTokens.prompt,
              completionTokens: (c.completionTokens ?? 0) + (convTokens.completion ?? 0),
              cacheHitTokens: (c.cacheHitTokens ?? 0) + convTokens.cacheHit,
              cacheMissTokens: (c.cacheMissTokens ?? 0) + (convTokens.cacheMiss ?? 0),
              ...(convTokens.tokensPerSec && convTokens.tokensPerSec > 0 ? { lastTokensPerSec: convTokens.tokensPerSec } : {}),
              ...(convTokens.firstTokenMs !== undefined ? { lastFirstTokenMs: convTokens.firstTokenMs } : {}),
              usageEstimated: Boolean(convTokens.estimated),
            } : {}),
            ...(contextTokens !== undefined ? { contextTokens } : {}),
            updatedAt: Date.now(),
          }
        : c,
    ),
    ...(error !== undefined && isViewingThis ? { error } : {}),
    activeStreams: nextActive,
    ...currentView,
  }
}

/** 统一持久化助手消息：更新 state + 触发磁盘写入 */
export function persistAssistantMessage(
  get: () => StoreState, set: SetState, conversationId: string, msgPatch: Partial<ChatMessage>,
  convTokens: ConvTokenPatch | null,
  error?: string, contextTokens?: number,
  explicitAssistantId?: string,
): void {
  set((s) => buildPersistPatch(s, conversationId, msgPatch, convTokens, error, contextTokens, explicitAssistantId))
  void get()._persist()
}
