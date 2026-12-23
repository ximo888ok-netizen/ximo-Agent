import type { ChatMessage, StreamChunk, ToolCall, ToolResult, StreamingSegment, SegmentEvent } from '@shared/types'
import { ensureAgentsLoaded } from '@renderer/agents'
import { buildApiMessages } from './buildApiMessages'
import type { StoreState } from './useStore'
import type { AgentTodo } from './useStore'
import { StreamingBatcher, trimTrailingEmpty, computePersistSegments, flatContent, flatReasoning } from './streaming-helpers'
import { persistAssistantMessage, patchActiveStream, removeActiveStream, type SetState } from './stream-persist'
import { pushEvent } from './stream-events'
import { handleSupervisionChunk, handleContinuationChunk, handleTaskIntentChunk } from './stream-meta-handlers'

const stripInternalMarkers = (s: string): string =>
  s.replace(/\s*<!--\s*PERSISTENT_VERIFIED\s*-->\s*/g, '').trimEnd()

const sanitizePersistSegments = (segs: StreamingSegment[] | undefined): StreamingSegment[] | undefined =>
  segs?.map((seg) => ({
    ...seg,
    content: stripInternalMarkers(seg.content),
    ...(seg.events
      ? {
          events: seg.events.map((ev) =>
            ev.type === 'content' && ev.text ? { ...ev, text: stripInternalMarkers(ev.text) } : ev,
          ),
        }
      : {}),
  }))

export async function runStream(get: () => StoreState, set: SetState, conversationId: string, attachedImages?: string[]): Promise<void> {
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
    projectPath: conversation.projectPath || get().projectPath || undefined,
    ...(attachedImages && attachedImages.length > 0 ? { nativeImages: attachedImages } : {}),
  }
  const assistantId = get().activeStreams[conversationId]?.assistantId ?? get().streamingAssistantId ?? ''

  if (isPersistent) {
    set((s) => patchActiveStream(s, conversationId, {
      persistentState: {
        phase: 'working',
        pass: 0,
        maxPasses: 4,
        startedAt: Date.now(),
        label: '处理中',
      },
    }))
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
  const collectedServerToolCalls: unknown[] = []

  // 持久化守卫 — done/catch 分支已持久化时，finally 不再二次覆盖（消除竞态）
  let persistedRef = false
  // 仅当任务无报错且未被取消正常结束时才允许将待办面板标记完成（避免中途崩溃/取消把未完待办错标绿勾）
  let completedCleanly = false
  // 持续模式长程运行安全网：每 60 秒或每 8 条工具结果静默向磁盘写一次阶段快照，防进程崩溃/断电丢失数小时进度
  let lastDiskCheckpointAt = Date.now()
  let toolResultsSinceCheckpoint = 0

  const flushPeriodicCheckpoint = (force = false): void => {
    if (!isPersistent || !assistantId) return
    const now = Date.now()
    if (!force && now - lastDiskCheckpointAt < 60_000 && toolResultsSinceCheckpoint < 8) return
    lastDiskCheckpointAt = now
    toolResultsSinceCheckpoint = 0
    const snapContent = stripInternalMarkers(flatContent(segments))
    const snapReasoning = flatReasoning(segments)
    const snapSegments = sanitizePersistSegments(computePersistSegments(segments))
    const hasTools = collectedToolCalls.length > 0 || collectedToolResults.length > 0
    if (!snapContent && !snapReasoning && !hasTools) return
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === conversationId
          ? {
              ...c,
              messages: c.messages.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: snapContent,
                      reasoningContent: snapReasoning || undefined,
                      segments: snapSegments,
                      toolCalls: hasTools ? [...collectedToolCalls] : undefined,
                      toolResults: hasTools ? [...collectedToolResults] : undefined,
                      timestamp: now,
                    }
                  : m
              ),
              updatedAt: now,
            }
          : c
      ),
    }))
    void get()._persist()
  }

  const batcher = new StreamingBatcher(
    (segCopy) => set((s) => patchActiveStream(s, conversationId, {
      segments: segCopy,
      content: flatContent(segments),
      reasoning: flatReasoning(segments),
      toolCalls: segments.flatMap((seg) => seg.toolCalls),
    })),
    () => segments,
  )

  try {
    await window.api.chat.stream(request, (chunk: StreamChunk) => {
      // 内容安全拒答：服务端已流式下发的内容不可撤回，前端必须丢弃已展示片段并改为拒答提示
      if (chunk.refusal) {
        segments.length = 0
        segments.push({ reasoning: '', content: '', toolCalls: [], events: [] })
        set((s) => ({
          ...patchActiveStream(s, conversationId, { segments: [], content: '', reasoning: '', toolCalls: [] }),
          ...(s.currentConversationId === conversationId ? { error: `内容安全审核未通过（${chunk.refusal}）` } : {}),
        }))
      }
      const isToolStreamUpdate = chunk.toolStatus !== undefined && chunk.toolName !== undefined && chunk.toolCall === undefined
      if (chunk.content && !isToolStreamUpdate) { const seg = currentSeg(); seg.content += chunk.content; pushEvent(seg, { type: 'content', text: chunk.content }); batcher.schedule() }
      if (chunk.reasoningContent) { const seg = currentSeg(); seg.reasoning += chunk.reasoningContent; pushEvent(seg, { type: 'reasoning', text: chunk.reasoningContent }); batcher.schedule() }
      if (chunk.streamMetrics) {
        lastTokensPerSec = chunk.streamMetrics.tokensPerSec
        lastFirstTokenMs = chunk.streamMetrics.firstTokenMs
        set((s) => patchActiveStream(s, conversationId, {
          completionTokens: completionTokensAccum + chunk.streamMetrics!.completionTokens,
          tokensPerSec: chunk.streamMetrics!.tokensPerSec,
          firstTokenMs: chunk.streamMetrics!.firstTokenMs,
        }))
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
        set((s) => patchActiveStream(s, conversationId, {
          tokens: totalTokensAccum,
          cacheHitTokens: cacheHitTokensAccum,
          cacheMissTokens: cacheMissTokensAccum,
          promptTokens: promptTokensAccum,
          completionTokens: completionTokensAccum,
          contextTokens: currentContextTokens,
          tokensPerSec: lastTokensPerSec > 0 ? lastTokensPerSec : null,
          firstTokenMs: lastFirstTokenMs ?? null,
          usageEstimated,
        }))
      }

      if (chunk.serverToolCalls && chunk.serverToolCalls.length > 0) {
        collectedServerToolCalls.push(...chunk.serverToolCalls)
      }
      if (chunk.title) {
        const aiTitle = chunk.title.trim()
        if (aiTitle) {
          set((s) => ({
            conversations: s.conversations.map((c) =>
              c.id === conversationId ? { ...c, title: aiTitle } : c
            ),
          }))
        }
      }
      if (chunk.toolStatus === 'calling' && chunk.toolName) {
        if (chunk.toolCall) {
          const seg = currentSeg()
          const safeId = chunk.toolCall.id || `tc-${segments.length}-${seg.toolCalls.length}`
          const normalizedTc = chunk.toolCall.id ? chunk.toolCall : { ...chunk.toolCall, id: safeId }
          // 防御第三方中转偶发重复 toolCall 帧导致双行渲染
          if (!seg.toolCalls.some((t) => t.toolCallId === safeId)) {
            collectedToolCalls.push(normalizedTc)
            const startedAt = Date.now()
            const tcEntry = {
              name: chunk.toolName,
              status: 'calling' as const,
              args: normalizedTc.arguments ? JSON.stringify(normalizedTc.arguments) : undefined,
              toolCallId: safeId,
              startedAt,
            }
            seg.toolCalls.push(tcEntry)
            pushEvent(seg, {
              type: 'tool',
              toolName: chunk.toolName,
              toolCallId: safeId,
              args: tcEntry.args,
              status: 'calling',
              startedAt,
            })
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
        const finalStatus = chunk.toolResult.success ? ('done' as const) : ('error' as const)
        const now = Date.now()
        const seg = currentSeg()
        // 记下**实际匹配到的** toolCallId（两条匹配路径都要记），
        // 否则下面的事件状态更新会被跳过 —— 事件永远停在 calling，
        // 按事件流渲染时那件工具就会永久显示成"执行中"。
        let matchedId: string | null = null
        let matchedDurationMs: number | undefined
        for (let i = 0; i < seg.toolCalls.length; i++) {
          if (resultId && seg.toolCalls[i].toolCallId === resultId) {
            const startedAt = seg.toolCalls[i].startedAt
            matchedDurationMs = startedAt ? Math.max(1, now - startedAt) : undefined
            seg.toolCalls[i] = {
              ...seg.toolCalls[i],
              status: finalStatus,
              result: chunk.toolResult.content,
              ...(matchedDurationMs !== undefined ? { durationMs: matchedDurationMs } : {}),
            }
            matchedId = seg.toolCalls[i].toolCallId ?? null
            break
          }
        }
        if (!matchedId) {
          for (let i = seg.toolCalls.length - 1; i >= 0; i--) {
            if (seg.toolCalls[i].name === chunk.toolResult.toolName && seg.toolCalls[i].status === 'calling') {
              const startedAt = seg.toolCalls[i].startedAt
              matchedDurationMs = startedAt ? Math.max(1, now - startedAt) : undefined
              seg.toolCalls[i] = {
                ...seg.toolCalls[i],
                status: finalStatus,
                result: chunk.toolResult.content,
                ...(matchedDurationMs !== undefined ? { durationMs: matchedDurationMs } : {}),
              }
              matchedId = seg.toolCalls[i].toolCallId ?? null
              break
            }
          }
        }
        if (matchedId && seg.events) {
          for (let i = seg.events.length - 1; i >= 0; i--) {
            if (seg.events[i].type === 'tool' && seg.events[i].toolCallId === matchedId && seg.events[i].status === 'calling') {
              const evStart = seg.events[i].startedAt
              const dur = matchedDurationMs ?? (evStart ? Math.max(1, now - evStart) : undefined)
              seg.events[i] = {
                ...seg.events[i],
                status: finalStatus,
                result: chunk.toolResult.content,
                ...(dur !== undefined ? { durationMs: dur } : {}),
              }
              break
            }
          }
        }
        batcher.schedule()
        toolResultsSinceCheckpoint += 1
        flushPeriodicCheckpoint()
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
        set((s) => patchActiveStream(s, conversationId, { persistentState: chunk.persistentState ?? null }))
      }

      if (chunk.taskIntent) {
        handleTaskIntentChunk(chunk.taskIntent, collectedToolCalls, collectedToolResults, currentSeg, () => batcher.schedule())
      }

      if (chunk.done) {
        batcher.cancel()
        trimTrailingEmpty(segments)
        const allContent = stripInternalMarkers(flatContent(segments))
        const allReasoning = flatReasoning(segments)
        const persistSegments = sanitizePersistSegments(computePersistSegments(segments))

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

        const activeSnap = get().activeStreams[conversationId]
        const targetAssistantId = assistantId || activeSnap?.assistantId || undefined

        if (chunk.error) {
          const hasTokenData = totalTokensAccum > 0
          if (targetAssistantId && (allContent || allReasoning || hasTokenData || collectedToolCalls.length > 0)) {
            persistAssistantMessage(get, set, conversationId, {
              content: allContent, reasoningContent: allReasoning || undefined, segments: persistSegments,
              tokens: hasTokenData ? totalTokensAccum : undefined, cacheHitTokens: cacheHitTokensAccum > 0 ? cacheHitTokensAccum : undefined,
              toolCalls: collectedToolCalls.length > 0 ? collectedToolCalls : undefined,
              toolResults: collectedToolResults.length > 0 ? collectedToolResults : undefined,
              ...(collectedServerToolCalls.length > 0 ? { serverToolCalls: [...collectedServerToolCalls] } : {}),
            }, hasTokenData ? buildTokenPatch() : null, chunk.error, currentContextTokens || undefined, targetAssistantId)
            persistedRef = true
          } else {
            // 首包即报错时也要把 lastError 持久化到该会话并清掉空占位消息（后台会话切回时才不会静默丢错！）
            set((s) => removeActiveStream(s, conversationId, {
              ...(s.currentConversationId === conversationId ? { error: chunk.error } : {}),
              conversations: s.conversations.map((c) =>
                c.id === conversationId
                  ? {
                      ...c,
                      messages: targetAssistantId ? c.messages.filter((m) => m.id !== targetAssistantId) : c.messages,
                      lastError: chunk.error,
                      updatedAt: Date.now(),
                    }
                  : c
              ),
            }))
            void get()._persist()
            persistedRef = true
          }
          return
        }

        const finalTokens = totalTokensAccum > 0 ? totalTokensAccum : (tokens ?? activeSnap?.tokens)
        const hasToolData = collectedToolCalls.length > 0 || collectedToolResults.length > 0
        persistAssistantMessage(get, set, conversationId, {
          content: allContent || stripInternalMarkers(activeSnap?.content || ''), reasoningContent: allReasoning || undefined,
          segments: persistSegments, model: get().settings?.model, tokens: finalTokens ?? undefined,
          cacheHitTokens: cacheHitTokensAccum || undefined,
          toolCalls: hasToolData ? collectedToolCalls : undefined, toolResults: hasToolData ? collectedToolResults : undefined,
          ...(collectedServerToolCalls.length > 0 ? { serverToolCalls: [...collectedServerToolCalls] } : {}),
        }, buildTokenPatch(), undefined, currentContextTokens || undefined, targetAssistantId)
        completedCleanly = true
        persistedRef = true
      }
    })
  } catch (e) {
    batcher.cancel()
    trimTrailingEmpty(segments)
    const msg = e instanceof Error ? e.message : String(e)
    const allContent = stripInternalMarkers(flatContent(segments))
    const allReasoning = flatReasoning(segments)
    const persistSegments = sanitizePersistSegments(computePersistSegments(segments))
    const hasTokenData = totalTokensAccum > 0
    const targetAssistantId = assistantId || get().activeStreams[conversationId]?.assistantId || undefined

    if (conversationId && targetAssistantId && (allContent || allReasoning || hasTokenData || collectedToolCalls.length > 0)) {
      persistAssistantMessage(get, set, conversationId, {
        content: allContent, reasoningContent: allReasoning || undefined, segments: persistSegments,
        tokens: hasTokenData ? totalTokensAccum : undefined, cacheHitTokens: cacheHitTokensAccum > 0 ? cacheHitTokensAccum : undefined,
        toolCalls: collectedToolCalls.length > 0 ? collectedToolCalls : undefined,
        toolResults: collectedToolResults.length > 0 ? collectedToolResults : undefined,
        ...(collectedServerToolCalls.length > 0 ? { serverToolCalls: [...collectedServerToolCalls] } : {}),
      }, hasTokenData ? { total: totalTokensAccum, prompt: promptTokensAccum, completion: completionTokensAccum, cacheHit: cacheHitTokensAccum, cacheMiss: cacheMissTokensAccum, tokensPerSec: lastTokensPerSec || undefined, firstTokenMs: lastFirstTokenMs, estimated: usageEstimated } : null, `发送失败：${msg}`, currentContextTokens || undefined, targetAssistantId)
    } else {
      set((s) => removeActiveStream(s, conversationId, {
        ...(s.currentConversationId === conversationId ? { error: `发送失败：${msg}` } : {}),
        conversations: s.conversations.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                messages: targetAssistantId ? c.messages.filter((m) => m.id !== targetAssistantId) : c.messages,
                lastError: `发送失败：${msg}`,
                updatedAt: Date.now(),
              }
            : c
        ),
      }))
      void get()._persist()
    }
    persistedRef = true
  } finally {
    batcher.cancel()
    const activeSnap = get().activeStreams[conversationId]
    if (!persistedRef && activeSnap) {
      trimTrailingEmpty(segments)
      const finalContent = stripInternalMarkers(flatContent(segments) || activeSnap.content)
      const finalReasoning = flatReasoning(segments) || activeSnap.reasoning
      const persistSegments = sanitizePersistSegments(computePersistSegments(segments))
      const hasToolData = collectedToolCalls.length > 0 || collectedToolResults.length > 0
      const targetAssistantId = assistantId || activeSnap.assistantId

      if (conversationId && targetAssistantId && (finalContent || finalReasoning || hasToolData)) {
        persistAssistantMessage(get, set, conversationId, {
          content: finalContent, reasoningContent: finalReasoning || undefined, segments: persistSegments,
          model: get().settings?.model, tokens: (tokens ?? activeSnap.tokens) ?? undefined,
          cacheHitTokens: cacheHitTokensAccum || undefined,
          toolCalls: hasToolData ? collectedToolCalls : undefined, toolResults: hasToolData ? collectedToolResults : undefined,
          ...(collectedServerToolCalls.length > 0 ? { serverToolCalls: [...collectedServerToolCalls] } : {}),
        }, { total: totalTokensAccum, prompt: promptTokensAccum, completion: completionTokensAccum, cacheHit: cacheHitTokensAccum, cacheMiss: cacheMissTokensAccum, tokensPerSec: lastTokensPerSec || undefined, firstTokenMs: lastFirstTokenMs, estimated: usageEstimated }, undefined, currentContextTokens || undefined, targetAssistantId)
      } else if (conversationId && targetAssistantId) {
        set((s) => removeActiveStream(s, conversationId, {
          conversations: s.conversations.map((c) =>
            c.id === conversationId
              ? { ...c, messages: c.messages.filter((m) => m.id !== targetAssistantId), updatedAt: Date.now() }
              : c
          ),
        }))
        void get()._persist()
      } else {
        set((s) => removeActiveStream(s, conversationId))
      }
    }
    if (completedCleanly && get().currentConversationId === conversationId) {
      get().markTodosComplete()
    }
  }
}
