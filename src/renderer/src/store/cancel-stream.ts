import { computePersistSegments, flatContent } from './streaming-helpers'
import { buildPersistPatch, removeActiveStream, type SetState } from './stream-persist'
import type { StoreState } from './useStore'

/**
 * 取消当前活跃会话的流式传输（不影响其他正在后台运行的会话）：
 * 1. 向主进程发送带 sessionId 的 chat:cancel
 * 2. 立即解除当前会话的流式发送锁，由 runStream 的 done/catch/finally 持久化本会话已完成内容
 * 3. 10s 安全兜底：仅清理该会话自己的 activeStreams[convId]，绝不触碰其他并发会话
 */
export async function cancelStream(get: () => StoreState, set: SetState): Promise<void> {
  const state = get()
  const convId = state.currentConversationId && state.activeStreams[state.currentConversationId]
    ? state.currentConversationId
    : state.streamingConversationId
  if (!convId) return

  const cancelledAssistantId = state.activeStreams[convId]?.assistantId

  await window.api.chat.cancel(convId)

  // 仅在当前正查看这个会话时立即解锁前台发送按钮，runStream 的 done/finally 会完成最终持久化
  if (get().currentConversationId === convId && get().isStreaming) {
    set({ isStreaming: false })
  }

  setTimeout(() => {
    const latest = get()
    const snap = latest.activeStreams[convId]
    // 严格校验 assistantId：防止用户取消后迅速重新发送，10s 旧定时器误杀新发起的活跃流！
    if (!snap || (cancelledAssistantId && snap.assistantId !== cancelledAssistantId)) return
    const assistantId = snap.assistantId
    if (snap.content || snap.reasoning || snap.toolCalls.length > 0) {
      const persistSegments = computePersistSegments(snap.segments)
      set((s) =>
        buildPersistPatch(
          s,
          convId,
          {
            content: flatContent(snap.segments) || snap.content,
            reasoningContent: snap.reasoning || undefined,
            segments: persistSegments,
            model: latest.settings?.model,
            tokens: snap.tokens ?? undefined,
            cacheHitTokens: snap.cacheHitTokens ?? undefined,
          },
          snap.tokens
            ? {
                total: snap.tokens,
                prompt: snap.promptTokens ?? 0,
                cacheHit: snap.cacheHitTokens ?? 0,
                cacheMiss: snap.cacheMissTokens ?? 0,
              }
            : null,
          undefined,
          snap.contextTokens ?? undefined,
          assistantId,
        ),
      )
      void latest._persist()
    } else {
      set((s) =>
        removeActiveStream(s, convId, {
          conversations: s.conversations.map((c) =>
            c.id === convId
              ? { ...c, messages: c.messages.filter((m) => m.id !== assistantId), updatedAt: Date.now() }
              : c,
          ),
        }),
      )
      void latest._persist()
    }
  }, 10_000)
}
