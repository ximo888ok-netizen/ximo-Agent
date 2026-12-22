import type { StateCreator } from 'zustand'
import type { Conversation, Mode } from '@shared/types'
import type { StoreState } from '@renderer/store/types'
import { genId, makeTitle } from '../store-utils'
import { projectStreamView, removeActiveStream } from '../stream-persist'

export type ConversationSlice = Pick<StoreState,
  | 'conversations'
  | 'currentConversationId'
  | 'currentConversationIds'
  | 'newConversation'
  | 'selectConversation'
  | 'deleteConversation'
  | 'renameConversation'
  | 'clearAllConversations'
  | 'getCurrentConversation'
  | 'reloadConversations'
>

export const createConversationSlice: StateCreator<StoreState, [], [], ConversationSlice> = (set, get) => ({
  conversations: [],
  currentConversationId: null,
  currentConversationIds: { office: null, coding: null, design: null },

  newConversation: (mode) => {
    const useMode = mode ?? get().currentMode
    const id = genId()
    const currentProjectPath = get().projectPath
    const conversation: Conversation = {
      id,
      title: '新对话',
      mode: useMode,
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      projectPath: (useMode === 'coding' || useMode === 'design') && currentProjectPath ? currentProjectPath : undefined
    }
    set((state) => ({
      conversations: [conversation, ...state.conversations],
      currentConversationId: id,
      currentConversationIds: { ...state.currentConversationIds, [useMode]: id },
      currentMode: useMode,
      // 切到新对话时只刷新当前视图镜像，不取消旧会话后台运行
      ...projectStreamView(undefined),
      error: null
    }))
    void get()._persist()
    return id
  },

  selectConversation: (id) => {
    // 无感切换会话：绝不取消旧会话的后台流式任务！
    // 后台会话继续在 activeStreams[oldId] 中静默推进；切到目标会话时把目标会话的流式视图同步到前台
    const conv = get().conversations.find((c) => c.id === id)
    if (conv) {
      set((s) => ({
        currentConversationId: id,
        currentConversationIds: { ...s.currentConversationIds, [conv.mode]: id },
        currentMode: conv.mode,
        projectPath: conv.projectPath || '',
        ...projectStreamView(s.activeStreams[id]),
        // 切回曾因后台错误中断的会话时，把上次真实中断原因展示在错误条上
        error: conv.lastError ?? null
      }))
      get().restoreAgentTodos()
    }
  },

  deleteConversation: (id) => {
    const state = get()
    if (state.activeStreams[id]) {
      void window.api.chat.cancel(id)
    }
    const remaining = state.conversations.filter((c) => c.id !== id)
    const ids = { ...state.currentConversationIds }
    const deletedConv = state.conversations.find((c) => c.id === id)
    let nextConvId = state.currentConversationId
    let nextProjectPath = state.projectPath

    for (const mode of Object.keys(ids) as Mode[]) {
      if (ids[mode] === id) {
        // 删除的是当前模式的活跃会话 — 找同模式最近的会话回退
        const fallback = remaining
          .filter((c) => c.mode === mode)
          .sort((a, b) => b.updatedAt - a.updatedAt)[0]
        ids[mode] = fallback?.id ?? null
        // 如果删除的是当前选中的会话，切换到回退会话
        if (state.currentConversationId === id) {
          nextConvId = fallback?.id ?? null
          nextProjectPath = fallback?.projectPath || ''
        }
      }
    }

    const nextTodos = { ...state.agentTodosByConv }
    delete nextTodos[id]
    set((s) => ({
      ...removeActiveStream(s, id),
      conversations: remaining,
      currentConversationId: nextConvId,
      currentConversationIds: ids,
      projectPath: nextProjectPath,
      agentTodosByConv: nextTodos,
      ...(nextConvId ? projectStreamView(s.activeStreams[nextConvId]) : {}),
    }))
    void get()._persist()
    // 持久化回退的会话 ID — 下次启动恢复
    if (deletedConv) {
      void get().updateSettings({ lastConversationId: nextConvId ?? undefined })
    }
  },

  renameConversation: (id, title) => {
    set((state) => ({
      conversations: state.conversations.map((c) =>
        c.id === id ? { ...c, title, updatedAt: Date.now() } : c
      )
    }))
    void get()._persist()
  },

  clearAllConversations: () => {
    for (const activeId of Object.keys(get().activeStreams)) {
      void window.api.chat.cancel(activeId)
    }
    set({
      conversations: [],
      currentConversationId: null,
      currentConversationIds: { office: null, coding: null, design: null },
      activeStreams: {},
      ...projectStreamView(undefined),
    })
    void get()._persist()
  },

  getCurrentConversation: () => {
    const { conversations, currentConversationId } = get()
    return conversations.find((c) => c.id === currentConversationId) ?? null
  },

  reloadConversations: async () => {
    const conversations = await window.api.conversations.load()
    const oldIds = get().currentConversationIds
    const currentConversationIds: Record<Mode, string | null> = {
      office: oldIds.office && conversations.find((c) => c.id === oldIds.office) ? oldIds.office : null,
      coding: oldIds.coding && conversations.find((c) => c.id === oldIds.coding) ? oldIds.coding : null,
      design: oldIds.design && conversations.find((c) => c.id === oldIds.design) ? oldIds.design : null
    }
    const convId = get().currentConversationId
    const currentConv = conversations.find((c) => c.id === convId)
    const nextConvId = currentConv ? convId : null
    set((s) => ({
      conversations,
      currentConversationIds,
      currentConversationId: nextConvId,
      projectPath: currentConv?.projectPath || '',
      ...projectStreamView(nextConvId ? s.activeStreams[nextConvId] : undefined),
    }))
  },
})
