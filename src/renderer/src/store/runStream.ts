import type { ChatMessage, StreamChunk, ToolCall, ToolResult, StreamingSegment, SegmentEvent } from '@shared/types'
import { ensureAgentsLoaded } from '@renderer/agents'
import { buildApiMessages } from './buildApiMessages'
import type { StoreState } from './useStore'
import type { AgentTodo } from './useStore'
import { StreamingBatcher, trimTrailingEmpty, computePersistSegments, flatContent, flatReasoning } from './streaming-helpers'
import { persistAssistantMessage, STREAMING_RESET, type SetState } from './stream-persist'
import { pushEvent } from './stream-events'
import { handleSupervisionChunk, handleContinuationChunk, handleTaskIntentChunk } from './stream-meta-handlers'

export async function runStream(get: () => StoreState, set: SetState, conversationId: string): Promise<void> {
  const conversation = get().conversations.find((c) => c.id === conversationId)
  if (!conversation) return
  const settings = get().settings
  if (!settings) return

  if (get().activeExperts.length > 0 || settings.mainAgentExpertId) await ensureAgentsLoaded()

  // 持续模式 / 长任务模式：自动锁定高自治思考强度（不覆盖用户原手动设置）
  const isPersistent = Boolean(settings.persistentMode)
  const effectiveReasoningEffort = (conversation.longTask && settings.reasoningEffort !== 'off')
    ? 'ultra' as const
    : isPersistent
      ? 'max' as const
      : settings.reasoningEffort
  const effectiveThinkingMode = effectiveReasoningEffort !== 'off'
    ? true
    : settings.thinkingMode

  const apiMessages = await buildApiMessages(
    conversation, settings.customPrompt, get().activeExperts, settings.orchestratorEnforce,
    get().browserOpen, get().computerUseRunning, get().activeStyleId,
    settings.mainAgentCustomPrompt, settings.mainAgentExpertId,
    {
      maxToolResultChars: settings.maxToolResultChars ?? 8000,
      maxContextChars: settings.maxContextChars ?? 300000,
      recentKeep: settings.contextRecentKeep ?? 5,
      snippedKeep: settings.contextSnippedKeep ?? 200,
      prunedKeep: settings.contextPrunedKeep ?? 80,
    },
    // 必须传 effectiveThinkingMode 而非 settings.thinkingMode —
    // 长任务模式会强制开启 thinking；buildApiMessages 依据它决定历史 assistant 轮
    // 是否回传 reasoning_content（官方约束：带 tools 时缺了就是 400）
    effectiveReasoningEffort, settings.memoryEnabled, effectiveThinkingMode,
  )
  const request = {
    mode: conversation.mode, messages: apiMessages, model: settings.model,
    thinkingMode: effectiveThinkingMode, reasoningEffort: effectiveReasoningEffort,
    temperature: settings.temperature, maxTokens: 393216, sessionId: conversationId,
    autoModeLevel: get().autoModeLevel,
    // 活跃服务商 — 'deepseek'=内置，其余对应 settings.providers 中的自定义服务商
    providerId: settings.activeProviderId ?? 'deepseek',
    longTask: conversation.longTask,
    persistentMode: isPersistent,
  }
  if (isPersistent) {
    set({
      streamingPersistentState: {
        phase: 'working',
        pass: 0,
        maxPasses: 4,
        startedAt: Date.now(),
        label: '处理中',
      },
    })
  }

  const segments: StreamingSegment[] = [{ reasoning: '', content: '', toolCalls: [] }]
  const currentSeg = (): StreamingSegment => segments[segments.length - 1]

  let tokens: number | null = null
  let totalTokensAccum = 0, promptTokensAccum = 0, completionTokensAccum = 0, cacheHitTokensAccum = 0, cacheMissTokensAccum = 0
  let currentContextTokens = 0
  let lastTokensPerSec = 0
  let lastFirstTokenMs: number | undefined
  let usageEstimated = false

  const collectedToolCalls: ToolCall[] = []
  const collectedToolResults: ToolResult[] = []

  // 持久化守卫 — done/catch 分支已持久化时，finally 不再二次覆盖（消除竞态）
  let persistedRef = false

  const batcher = new StreamingBatcher(
    (segCopy) => set({
      streamingSegments: segCopy,
      streamingContent: flatContent(segments),
      streamingReasoning: flatReasoning(segments),
      streamingToolCalls: segments.flatMap(s => s.toolCalls),
    }),
    () => segments,
  )

  try {
    await window.api.chat.stream(request, (chunk: StreamChunk) => {
      const isToolStreamUpdate = chunk.toolStatus !== undefined && chunk.toolName !== undefined && chunk.toolCall === undefined
      if (chunk.content && !isToolStreamUpdate) { const seg = currentSeg(); seg.content += chunk.content; pushEvent(seg, { type: 'content', text: chunk.content }); batcher.schedule() }
      if (chunk.reasoningContent) { const seg = currentSeg(); seg.reasoning += chunk.reasoningContent; pushEvent(seg, { type: 'reasoning', text: chunk.reasoningContent }); batcher.schedule() }
      if (chunk.streamMetrics) {
        lastTokensPerSec = chunk.streamMetrics.tokensPerSec
        lastFirstTokenMs = chunk.streamMetrics.firstTokenMs
        set({
          streamingCompletionTokens: completionTokensAccum + chunk.streamMetrics.completionTokens,
          streamingTokensPerSec: chunk.streamMetrics.tokensPerSec,
          streamingFirstTokenMs: chunk.streamMetrics.firstTokenMs,
        })
      }
      if (chunk.usage) {
        tokens = chunk.usage.totalTokens
        totalTokensAccum += chunk.usage.totalTokens
        promptTokensAccum += chunk.usage.promptTokens
        completionTokensAccum += chunk.usage.completionTokens
        cacheHitTokensAccum += chunk.usage.promptCacheHitTokens ?? 0
        cacheMissTokensAccum += chunk.usage.promptCacheMissTokens ?? 0
        currentContextTokens = chunk.usage.totalTokens
        if (chunk.usage.tokensPerSec && chunk.usage.tokensPerSec > 0) lastTokensPerSec = chunk.usage.tokensPerSec
        if (chunk.usage.firstTokenMs !== undefined) lastFirstTokenMs = chunk.usage.firstTokenMs
        if (chunk.usage.estimated) usageEstimated = true
        set({
          streamingTokens: totalTokensAccum,
          streamingCacheHitTokens: cacheHitTokensAccum,
          streamingCacheMissTokens: cacheMissTokensAccum,
          streamingPromptTokens: promptTokensAccum,
          streamingCompletionTokens: completionTokensAccum,
          streamingContextTokens: currentContextTokens,
          streamingTokensPerSec: lastTokensPerSec > 0 ? lastTokensPerSec : null,
          streamingFirstTokenMs: lastFirstTokenMs ?? null,
          streamingUsageEstimated: usageEstimated,
        })
      }

      if (chunk.toolStatus === 'calling' && chunk.toolName) {
        if (chunk.toolCall) {
          const seg = currentSeg()
          const safeId = chunk.toolCall.id || `tc-${segments.length}-${seg.toolCalls.length}`
          const normalizedTc = chunk.toolCall.id ? chunk.toolCall : { ...chunk.toolCall, id: safeId }
          // 防御第三方中转偶发重复 toolCall 帧导致双行渲染
          if (!seg.toolCalls.some((t) => t.toolCallId === safeId)) {
            collectedToolCalls.push(normalizedTc)
            const tcEntry = { name: chunk.toolName, status: 'calling' as const, args: normalizedTc.arguments ? JSON.stringify(normalizedTc.arguments) : undefined, toolCallId: safeId }
            seg.toolCalls.push(tcEntry)
            pushEvent(seg, { type: 'tool', toolName: chunk.toolName, toolCallId: safeId, args: tcEntry.args, status: 'calling' })
          }
        } else {
          const seg = currentSeg()
          for (let i = seg.toolCalls.length - 1; i >= 0; i--) {
            if (seg.toolCalls[i].name === chunk.toolName && seg.toolCalls[i].status === 'calling') {
              seg.toolCalls[i] = { ...seg.toolCalls[i], result: chunk.content }; break
            }
          }
        }
        batcher.schedule()
      }

      if (chunk.toolResult) {
        collectedToolResults.push(chunk.toolResult)
        if (chunk.toolResult.toolName === 'todo_write' && chunk.toolResult.success && chunk.toolResult.metadata?.todos) {
          const todos = chunk.toolResult.metadata.todos as AgentTodo[]
          if (Array.isArray(todos) && todos.length > 0 && conversationId) {
            set((s) => ({ agentTodosByConv: { ...s.agentTodosByConv, [conversationId]: todos } }))
          }
        }
        if (chunk.toolResult.success && chunk.toolResult.metadata?.settingsPatch) {
          const patch = chunk.toolResult.metadata.settingsPatch as Record<string, unknown>
          if (Object.keys(patch).length > 0) void get().updateSettings(patch)
        }

        const resultId = chunk.toolResult.toolCallId
        const seg = currentSeg()
        // 记下**实际匹配到的** toolCallId（两条匹配路径都要记），
        // 否则下面的事件状态更新会被跳过 —— 事件永远停在 calling，
        // 按事件流渲染时那件工具就会永久显示成"执行中"。
        let matchedId: string | null = null
        for (let i = 0; i < seg.toolCalls.length; i++) {
          if (resultId && seg.toolCalls[i].toolCallId === resultId) {
            seg.toolCalls[i] = { ...seg.toolCalls[i], status: 'done' as const, result: chunk.toolResult.content }
            matchedId = seg.toolCalls[i].toolCallId ?? null
            break
          }
        }
        if (!matchedId) {
          for (let i = seg.toolCalls.length - 1; i >= 0; i--) {
            if (seg.toolCalls[i].name === chunk.toolResult.toolName && seg.toolCalls[i].status === 'calling') {
              seg.toolCalls[i] = { ...seg.toolCalls[i], status: 'done' as const, result: chunk.toolResult.content }
              matchedId = seg.toolCalls[i].toolCallId ?? null
              break
            }
          }
        }
        if (matchedId && seg.events) {
          for (let i = seg.events.length - 1; i >= 0; i--) {
            if (seg.events[i].type === 'tool' && seg.events[i].toolCallId === matchedId && seg.events[i].status === 'calling') {
              seg.events[i] = { ...seg.events[i], status: 'done', result: chunk.toolResult.content }; break
            }
          }
        }
        batcher.schedule()
      }

      if (chunk.supervision) {
        handleSupervisionChunk(
          chunk.supervision, collectedToolCalls, collectedToolResults,
          currentSeg, set as unknown as (p: Record<string, unknown> | ((s: unknown) => Record<string, unknown>)) => void,
          conversationId, () => batcher.schedule()
        )
      }

      if (chunk.toolStatus === 'thinking') {
        const seg = currentSeg()
        for (let i = 0; i < seg.toolCalls.length; i++) {
          if (seg.toolCalls[i].status === 'calling') seg.toolCalls[i] = { ...seg.toolCalls[i], status: 'done' as const }
        }
        if (seg.events) {
          for (let i = 0; i < seg.events.length; i++) {
            const ev = seg.events[i]
            if (ev.type === 'tool' && ev.status === 'calling') {
              seg.events[i] = { ...ev, status: 'done' }
            }
          }
        }
        segments.push({ reasoning: '', content: '', toolCalls: [], events: [] })
        batcher.schedule()
      }

      // 子 Agent 工作过程事件 — 专家团编排时逐轮可视化专家的进度
      if (chunk.subAgentEvent) {
        const seg = currentSeg()
        if (!seg.expertEvents) seg.expertEvents = []
        const lastEvent = seg.expertEvents[seg.expertEvents.length - 1]
        const isDuplicate = lastEvent &&
          lastEvent.expertId === chunk.subAgentEvent.expertId &&
          lastEvent.stage === chunk.subAgentEvent.stage &&
          lastEvent.detail === chunk.subAgentEvent.detail
        if (!isDuplicate) {
          seg.expertEvents.push({ ...chunk.subAgentEvent })
          batcher.schedule()
        }
      }

      if (chunk.continuation) {
        handleContinuationChunk(chunk.continuation, collectedToolCalls, collectedToolResults, currentSeg, () => batcher.schedule())
      }

      if (chunk.persistentState) {
        set({ streamingPersistentState: chunk.persistentState })
      }

      if (chunk.taskIntent) {
        handleTaskIntentChunk(chunk.taskIntent, collectedToolCalls, collectedToolResults, currentSeg, () => batcher.schedule())
      }

      if (chunk.done) {
        batcher.cancel()
        trimTrailingEmpty(segments)
        const stripMarker = (s: string): string => s.replace(/\s*<!--\s*PERSISTENT_VERIFIED\s*-->\s*/g, '').trimEnd()
        const allContent = stripMarker(flatContent(segments))
        const allReasoning = flatReasoning(segments)
        const persistSegments = computePersistSegments(segments)?.map((seg) => ({
          ...seg,
          content: stripMarker(seg.content),
          ...(seg.events
            ? {
                events: seg.events.map((ev) =>
                  ev.type === 'content' && ev.text ? { ...ev, text: stripMarker(ev.text) } : ev
                ),
              }
            : {}),
        }))

        const buildTokenPatch = () => ({
          total: totalTokensAccum,
          prompt: promptTokensAccum,
          completion: completionTokensAccum,
          cacheHit: cacheHitTokensAccum,
          cacheMiss: cacheMissTokensAccum,
          tokensPerSec: lastTokensPerSec > 0 ? lastTokensPerSec : undefined,
          firstTokenMs: lastFirstTokenMs,
          estimated: usageEstimated,
        })

        if (chunk.error) {
          const hasTokenData = totalTokensAccum > 0
          if (get().streamingAssistantId && (allContent || allReasoning || hasTokenData)) {
            persistAssistantMessage(get, set, conversationId, {
              content: allContent, reasoningContent: allReasoning || undefined, segments: persistSegments,
              tokens: hasTokenData ? totalTokensAccum : undefined, cacheHitTokens: cacheHitTokensAccum > 0 ? cacheHitTokensAccum : undefined,
            }, hasTokenData ? buildTokenPatch() : null, chunk.error, currentContextTokens || undefined)
            persistedRef = true
          } else {
            set({ error: chunk.error, ...STREAMING_RESET })
            persistedRef = true
          }
          return
        }

        const finalTokens = totalTokensAccum > 0 ? totalTokensAccum : (tokens ?? get().streamingTokens)
        const hasToolData = collectedToolCalls.length > 0 || collectedToolResults.length > 0
        persistAssistantMessage(get, set, conversationId, {
          content: allContent || get().streamingContent, reasoningContent: allReasoning || undefined,
          segments: persistSegments, model: get().settings?.model, tokens: finalTokens ?? undefined,
          cacheHitTokens: cacheHitTokensAccum || undefined,
          toolCalls: hasToolData ? collectedToolCalls : undefined, toolResults: hasToolData ? collectedToolResults : undefined,
        }, buildTokenPatch(), undefined, currentContextTokens || undefined)
        persistedRef = true
      }
    })
  } catch (e) {
    batcher.cancel()
    trimTrailingEmpty(segments)
    const msg = e instanceof Error ? e.message : String(e)
    const allContent = flatContent(segments)
    const allReasoning = flatReasoning(segments)
    const persistSegments = computePersistSegments(segments)
    const hasTokenData = totalTokensAccum > 0

    if (conversationId && get().streamingAssistantId && (allContent || allReasoning || hasTokenData)) {
      persistAssistantMessage(get, set, conversationId, {
        content: allContent, reasoningContent: allReasoning || undefined, segments: persistSegments,
        tokens: hasTokenData ? totalTokensAccum : undefined, cacheHitTokens: cacheHitTokensAccum > 0 ? cacheHitTokensAccum : undefined,
      }, hasTokenData ? { total: totalTokensAccum, prompt: promptTokensAccum, completion: completionTokensAccum, cacheHit: cacheHitTokensAccum, cacheMiss: cacheMissTokensAccum, tokensPerSec: lastTokensPerSec || undefined, firstTokenMs: lastFirstTokenMs, estimated: usageEstimated } : null, `发送失败：${msg}`, currentContextTokens || undefined)
    } else {
      set({ error: `发送失败：${msg}`, ...STREAMING_RESET })
    }
    persistedRef = true
  } finally {
    batcher.cancel()
    if (!persistedRef && get().isStreaming) {
      trimTrailingEmpty(segments)
      const finalContent = flatContent(segments) || get().streamingContent
      const finalReasoning = flatReasoning(segments) || get().streamingReasoning
      const persistSegments = computePersistSegments(segments)
      const hasToolData = collectedToolCalls.length > 0 || collectedToolResults.length > 0

      if (conversationId && get().streamingAssistantId && (finalContent || finalReasoning)) {
        persistAssistantMessage(get, set, conversationId, {
          content: finalContent, reasoningContent: finalReasoning || undefined, segments: persistSegments,
          model: get().settings?.model, tokens: (tokens ?? get().streamingTokens) ?? undefined,
          cacheHitTokens: cacheHitTokensAccum || undefined,
          toolCalls: hasToolData ? collectedToolCalls : undefined, toolResults: hasToolData ? collectedToolResults : undefined,
        }, { total: totalTokensAccum, prompt: promptTokensAccum, completion: completionTokensAccum, cacheHit: cacheHitTokensAccum, cacheMiss: cacheMissTokensAccum, tokensPerSec: lastTokensPerSec || undefined, firstTokenMs: lastFirstTokenMs, estimated: usageEstimated }, undefined, currentContextTokens || undefined)
      } else {
        // 空响应（无内容无推理）— 移除空占位消息，避免残留空白气泡
        const assistantId = get().streamingAssistantId
        if (conversationId && assistantId) {
          set((s) => ({
            conversations: s.conversations.map((c) =>
              c.id === conversationId
                ? { ...c, messages: c.messages.filter((m) => m.id !== assistantId), updatedAt: Date.now() }
                : c
            ),
            ...STREAMING_RESET,
          }))
          void get()._persist()
        } else {
          set(STREAMING_RESET)
        }
      }
    }
    get().markTodosComplete()
  }
}
