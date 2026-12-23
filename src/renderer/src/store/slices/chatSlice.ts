import type { StateCreator } from 'zustand'
import type { ChatMessage } from '@shared/types'
import type { StoreState } from '@renderer/store/types'
import { runStream } from '../runStream'
import { cancelStream } from '../cancel-stream'
import { buildUserMessage } from '../buildUserMessage'
import { genId, makeTitle } from '../store-utils'
import { getActiveCustomProvider } from '@renderer/lib/providers'
import { normalizeModelId, DS_MODEL_FLASH } from '@shared/models'
import { buildHandoffTask } from '@renderer/lib/handoff'
import { createActiveStream, projectStreamView, type SetState } from '../stream-persist'

export type ChatSlice = Pick<StoreState,
  | 'sendMessage'
  | 'regenerate'
  | 'cancelStream'
>

export const createChatSlice: StateCreator<StoreState, [], [], ChatSlice> = (set, get) => ({
  sendMessage: async (text, options) => {
    const state = get()
    // 仅阻断「当前会话自身」重复发流；其他会话在后台运行时，本会话照常发消息并发执行
    if (state.currentConversationId && state.activeStreams[state.currentConversationId]) return
    if (!text.trim()) return

    // /persistent — 一键切换 Codex 风格持续模式（Persistent Mode）
    if (options?.slashCommand?.cmd === '/persistent' || text.trim() === '/persistent') {
      const cur = state.settings?.persistentMode ?? false
      await get().updateSettings(
        !cur ? { persistentMode: true, thinkingMode: true } : { persistentMode: false }
      )
      return
    }

    // /handoff — 工作交接：当前对话打包为后台实例任务，AI 同事接手（不走聊天管线）
    if (options?.slashCommand?.cmd === '/handoff') {
      const conv = state.getCurrentConversation()
      if (!conv || conv.messages.length === 0) {
        set({ error: '当前会话没有可交接的内容' })
        return
      }
      const { task, messageCount } = buildHandoffTask(conv, text)
      try {
        const res = await window.api.agentSystem.startInstance({ task })
        if (res.success && res.instance) {
          const receipt: ChatMessage = {
            id: genId(),
            role: 'assistant',
            content: `🤝 已将本对话近期 ${messageCount} 条消息转交后台 Agent 接手（「${res.instance.agentName}」）。\n在左侧栏「Agent 系统 → 实例」可查看进度，完成后结果会写回会话「[${conv.title}]」。`,
            timestamp: Date.now()
          }
          set((s) => ({
            conversations: s.conversations.map((c) =>
              c.id === conv.id
                ? { ...c, messages: [...c.messages, receipt], updatedAt: Date.now() }
                : c
            )
          }))
          void get()._persist()
        } else {
          set({ error: res.message ?? '转交失败' })
        }
      } catch (e) {
        set({ error: (e as Error).message })
      }
      return
    }

    const settings = state.settings
    if (!settings) return

    // 先做 API Key 预检（在清空附件和构建消息之前！），若未配置则保留附件并把文本回填输入框，避免用户输入凭空丢失
    const activeProvider = getActiveCustomProvider(settings)
    const activeBaseUrl = activeProvider ? activeProvider.baseUrl : settings.baseUrl
    const isLocalEndpoint = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(activeBaseUrl || '')
    const activeApiKey = activeProvider ? activeProvider.apiKey : settings.apiKey
    if (!activeApiKey.trim() && !isLocalEndpoint) {
      const tip = activeProvider
        ? `请先在设置中为服务商「${activeProvider.name}」配置 API Key 后再发送消息。`
        : '请先在设置中配置 API Key 后再发送消息。'
      set({
        error: tip,
        isStreaming: false,
        pendingDraft: { text, slashCommand: options?.slashCommand },
      })
      return
    }

    // 消息构建 — 联网搜索提示、附加文件、组件选择、@file 引用
    const IMAGE_EXTS_FOR_NATIVE = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp']
    const attachedImagesForSend = state.attachedFiles.filter((f) =>
      IMAGE_EXTS_FOR_NATIVE.includes((f.toLowerCase().match(/\.[^.]+$/)?.[0] || ''))
    )
    const activeModel = settings.model
    const nativeFlash = !getActiveCustomProvider(settings) && normalizeModelId(activeModel) === DS_MODEL_FLASH
    const { text: processedText, clearAttachedFiles, clearSelectedComponents } = await buildUserMessage({
      text,
      networkSearchOn: state.networkSearchOn,
      skipNetworkHint: options?.skipNetworkHint,
      attachedFiles: state.attachedFiles,
      selectedComponentIds: state.selectedComponentIds,
      currentMode: state.currentMode,
      projectPath: state.projectPath,
      nativeImageInput: nativeFlash
    })
    const trimmed = processedText
    if (!trimmed) return
    if (clearAttachedFiles) get().clearAttachedFiles()
    if (clearSelectedComponents) get().clearSelectedComponents()

    // 确保有当前会话
    let conversationId = state.currentConversationId
    let conversation = state.getCurrentConversation()
    if (!conversation) {
      conversationId = get().newConversation()
      conversation = get().conversations.find((c) => c.id === conversationId) ?? null
    }
    if (!conversation || !conversationId) {
      return
    }

    const userMsg: ChatMessage = {
      id: genId(),
      role: 'user',
      content: trimmed,
      timestamp: Date.now(),
      ...(options?.slashCommand ? { slashCommand: options.slashCommand } : {})
    }

    const isFirst = conversation.messages.length === 0
    const assistantMsgId = genId()
    const placeholderMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: Date.now()
    }
    const newStream = createActiveStream(conversationId, assistantMsgId)
    set((s) => {
      const nextActive = { ...s.activeStreams, [conversationId!]: newStream }
      return {
        conversations: s.conversations.map((c) =>
          c.id === conversationId
            ? {
                ...c,
                title: isFirst ? makeTitle(trimmed) : c.title,
                messages: [...c.messages, userMsg, placeholderMsg],
                lastError: undefined,
                updatedAt: Date.now()
              }
            : c
        ),
        activeStreams: nextActive,
        ...(s.currentConversationId === conversationId ? projectStreamView(newStream) : {}),
        error: null,
      }
    })

    await runStream(get as () => StoreState, set as SetState, conversationId, nativeFlash ? attachedImagesForSend : undefined)
  },

  regenerate: async () => {
    const state = get()
    const conversation = state.getCurrentConversation()
    if (!conversation || conversation.messages.length === 0) return
    if (state.activeStreams[conversation.id]) return

    const msgs = [...conversation.messages]
    while (msgs.length > 0 && msgs[msgs.length - 1].role === 'assistant') {
      msgs.pop()
    }
    if (msgs.length === 0) return

    const assistantMsgId = genId()
    const placeholderMsg: ChatMessage = {
      id: assistantMsgId,
      role: 'assistant',
      content: '',
      timestamp: Date.now()
    }

    const newStream = createActiveStream(conversation.id, assistantMsgId)
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === conversation.id ? { ...c, messages: [...msgs, placeholderMsg], lastError: undefined, updatedAt: Date.now() } : c
      ),
      activeStreams: { ...s.activeStreams, [conversation.id]: newStream },
      ...(s.currentConversationId === conversation.id ? projectStreamView(newStream) : {}),
      error: null,
    }))

    await runStream(get as () => StoreState, set as SetState, conversation.id)
  },

  cancelStream: async () => { await cancelStream(get as () => StoreState, set as SetState) },
})
