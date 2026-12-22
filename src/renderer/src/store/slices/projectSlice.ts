import type { StateCreator } from 'zustand'
import type { Conversation, Mode } from '@shared/types'
import type { StoreState } from '@renderer/store/types'
import { genId } from '../store-utils'
import { projectStreamView } from '../stream-persist'

export type ProjectSlice = Pick<StoreState,
  | 'projectPath'
  | 'collapsedProjects'
  | 'setProjectPath'
  | 'openProject'
  | 'toggleProjectCollapsed'
  | 'newConversationForProject'
  | 'removeProject'
>

export const createProjectSlice: StateCreator<StoreState, [], [], ProjectSlice> = (set, get) => ({
  projectPath: '',
  collapsedProjects: {},

  setProjectPath: (path) => {
    set({ projectPath: path })
    const convId = get().currentConversationId
    if (convId) {
      set((s) => ({
        conversations: s.conversations.map((c) =>
          c.id === convId ? { ...c, projectPath: path || undefined, updatedAt: Date.now() } : c
        )
      }))
      void get()._persist()
    }
  },

  openProject: async () => {
    const folder = await window.api.dialog.openFolder()
    if (!folder) return

    const folderName = folder.split(/[/\\]/).pop() || folder
    const state = get()
    const mode = state.currentMode === 'design' ? 'design' : 'coding'

    set({ projectPath: folder, currentMode: mode })

    const currentRecent = state.settings?.recentProjects ?? []
    const updatedRecent = [folder, ...currentRecent.filter((p) => p !== folder)].slice(0, 10)
    void get().updateSettings({ recentProjects: updatedRecent })

    const conversationId = state.currentConversationId
    const currentConv = state.getCurrentConversation()

    if (
      currentConv &&
      currentConv.mode === mode &&
      currentConv.messages.length === 0 &&
      !(conversationId && state.activeStreams[conversationId])
    ) {
      set((s) => ({
        conversations: s.conversations.map((c) =>
          c.id === conversationId
            ? { ...c, projectPath: folder, title: folderName, mode, updatedAt: Date.now() }
            : c
        ),
        ...projectStreamView(undefined),
      }))
    } else {
      const id = genId()
      const conversation: Conversation = {
        id,
        title: folderName,
        mode,
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        projectPath: folder
      }
      set((s) => ({
        conversations: [conversation, ...s.conversations],
        currentConversationId: id,
        currentConversationIds: { ...s.currentConversationIds, [mode]: id },
        currentMode: mode,
        // 切到新打开项目的空会话时重置前台流式视图，旧会话继续在 activeStreams 中后台运行
        ...projectStreamView(undefined),
        error: null
      }))
    }

    void get()._persist()
  },

  toggleProjectCollapsed: (projectPath) => {
    set((s) => ({
      collapsedProjects: {
        ...s.collapsedProjects,
        [projectPath]: !s.collapsedProjects[projectPath]
      }
    }))
  },

  newConversationForProject: (projectPath, mode) => {
    const useMode = mode ?? get().currentMode
    if (!projectPath) return null
    const folderName = projectPath.split(/[/\\]/).pop() || projectPath
    const id = genId()
    const conversation: Conversation = {
      id,
      title: '新对话',
      mode: useMode,
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      projectPath
    }
    set((state) => ({
      conversations: [conversation, ...state.conversations],
      currentConversationId: id,
      currentConversationIds: { ...state.currentConversationIds, [useMode]: id },
      currentMode: useMode,
      projectPath,
      // 切到项目下的新建空会话时刷新前台流式视图，不影响后台正在运行的其他会话
      ...projectStreamView(undefined),
      error: null
    }))
    void get()._persist()
    return id
  },

  removeProject: (projectPath) => {
    const state = get()
    const remaining = state.conversations.filter((c) => c.projectPath !== projectPath)
    const removedIds = state.conversations.filter((c) => c.projectPath === projectPath).map((c) => c.id)
    const ids = { ...state.currentConversationIds }
    for (const mode of Object.keys(ids) as Mode[]) {
      if (ids[mode] && removedIds.includes(ids[mode]!)) ids[mode] = null
    }
    const currentRecent = state.settings?.recentProjects ?? []
    const updatedRecent = currentRecent.filter((p) => p !== projectPath)
    void get().updateSettings({ recentProjects: updatedRecent })
    for (const rid of removedIds) {
      if (state.activeStreams[rid]) {
        void window.api.chat.cancel(rid)
      }
    }
    const nextConvId = removedIds.includes(state.currentConversationId ?? '') ? null : state.currentConversationId
    set((s) => {
      const nextActive = { ...s.activeStreams }
      for (const rid of removedIds) delete nextActive[rid]
      return {
        conversations: remaining,
        currentConversationId: nextConvId,
        currentConversationIds: ids,
        projectPath: removedIds.includes(state.currentConversationId ?? '') ? '' : state.projectPath,
        activeStreams: nextActive,
        ...projectStreamView(nextConvId ? nextActive[nextConvId] : undefined),
      }
    })
    void get()._persist()
  },
})
