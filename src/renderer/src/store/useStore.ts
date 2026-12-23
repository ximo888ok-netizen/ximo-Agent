import { create } from 'zustand'
import type { Mode } from '@shared/types'
import type {
  StoreState, AgentTodo, CanvasItem, StreamingToolCall, ComponentMeta,
} from './types'
import { createDesignSlice } from './slices/designSlice'
import { normalizeAutoMode } from '@renderer/lib/auto-mode'
import { createBrowserSlice } from './slices/browserSlice'
import { createDesktopSlice } from './slices/desktopSlice'
import { createSkillsSlice } from './slices/skillsSlice'
import { createAgentSlice } from './slices/agentSlice'
import { createConversationSlice } from './slices/conversationSlice'
import { createProjectSlice } from './slices/projectSlice'
import { createChatSlice } from './slices/chatSlice'
import { projectStreamView } from './stream-persist'

// StoreState 统一由 ./types 定义，此处 re-export 保持向后兼容
export type { StoreState, AgentTodo, CanvasItem, StreamingToolCall, ComponentMeta, ChatMessage } from './types'

// 串行化设置保存队列 — 防止两个相邻的 updateSettings 并发覆盖彼此的改动
let settingsSaveQueue: Promise<void> = Promise.resolve()

export const useStore = create<StoreState>()((...args) => {
  const [set, get] = args
  return {
  // ---- Slices ----
  ...createConversationSlice(...args),
  ...createProjectSlice(...args),
  ...createChatSlice(...args),
  ...createDesignSlice(...args),
  ...createBrowserSlice(...args),
  ...createDesktopSlice(...args),
  ...createSkillsSlice(...args),
  ...createAgentSlice(...args),

  // ---- 核心状态 ----
  settings: null,
  currentMode: 'office',
  activeStreams: {},
  isStreaming: false,
  streamingContent: '',
  streamingReasoning: '',
  streamingSegments: [],
  streamingConversationId: null,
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
  streamingAssistantId: null,
  streamingPersistentState: null,
  showSettings: false,
  error: null,
  networkSearchOn: false,
  autoModeLevel: 'off',
  attachedFiles: [],
  pastedImagePaths: [],

  // ---- 虚拟桌面 ----
  desktopOpen: false,
  desktopList: [],
  desktopWindows: [],
  desktopActiveId: '',
  desktopLoading: false,
  desktopError: null,

  _persist: async () => {
    await window.api.conversations.save(get().conversations)
  },

  init: async () => {
    const [settings, conversations] = await Promise.all([
      window.api.settings.load(),
      window.api.conversations.load()
    ])
    // 为每个模式找到最近的会话作为默认选中
    const currentConversationIds: Record<Mode, string | null> = { office: null, coding: null, design: null }
    for (const mode of ['office', 'coding', 'design'] as Mode[]) {
      const latest = conversations
        .filter((c) => c.mode === mode)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (latest) currentConversationIds[mode] = latest.id
    }

    // 启动恢复 — 从 settings 中恢复上次使用的模式与会话
    const lastMode = (settings.lastMode && ['office', 'coding', 'design'].includes(settings.lastMode))
      ? settings.lastMode as Mode
      : 'office'
    const restoreConvId = settings.lastConversationId
      && conversations.find((c) => c.id === settings.lastConversationId)
      ? settings.lastConversationId
      : currentConversationIds[lastMode]

    const currentConversationId = restoreConvId ?? currentConversationIds.office
    const currentConv = conversations.find((c) => c.id === currentConversationId) ?? null
    set({
      settings,
      conversations,
      currentMode: lastMode,
      currentConversationIds,
      currentConversationId,
      projectPath: currentConv?.projectPath || '',
      autoModeLevel: normalizeAutoMode(settings.defaultAutoModeLevel),
      networkSearchOn: settings.defaultNetworkSearchOn ?? false,
      // 缺省收起 — 未设置过的用户也走「左栏 + 会话区」的默认形态
      rightPanelCollapsed: settings.rightPanelCollapsed ?? true
    })
  },

  updateSettings: async (partial) => {
    if (!get().settings) return false
    set((s) => (s.settings ? { settings: { ...s.settings, ...partial } } : {}))
    const toPersist = get().settings
    if (!toPersist) return false
    const run = settingsSaveQueue.then(async () => {
      const ok = await window.api.settings.save(toPersist)
      if (!ok) {
        set({ error: '保存设置失败，请检查磁盘权限或重试。' })
      }
      return ok
    })
    settingsSaveQueue = run.then(() => undefined, () => undefined)
    try {
      return await run
    } catch {
      set({ error: '保存设置失败，请检查磁盘权限或重试。' })
      return false
    }
  },

  setShowSettings: (show) => set({ showSettings: show }),

  setMode: (mode) => {
    // 无感切换模式：绝不取消旧会话的后台流式任务！仅切换前台视图到目标模式会话
    const state = get()
    const ids = state.currentConversationIds
    const convId = ids[mode] ?? null
    const conv = convId ? state.conversations.find((c) => c.id === convId) : null
    set({
      currentMode: mode,
      currentConversationId: convId,
      projectPath: conv?.projectPath || '',
      ...projectStreamView(convId ? state.activeStreams[convId] : undefined),
      error: null
    })
    get().restoreAgentTodos()
    // 持久化模式切换 — 下次启动恢复
    void get().updateSettings({ lastMode: mode, lastConversationId: convId ?? undefined })
  },

  setNetworkSearchOn: (on) => set({ networkSearchOn: on }),

  setLongTask: (flag) => {
    const convId = get().currentConversationId
    if (!convId) return
    set((s) => ({
      conversations: s.conversations.map((c) =>
        c.id === convId ? { ...c, longTask: flag, updatedAt: Date.now() } : c
      ),
      // 长任务开启时自动展开任务列表面板，实时展示阶段进度
      taskListCollapsedByConv: flag
        ? { ...s.taskListCollapsedByConv, [convId]: false }
        : s.taskListCollapsedByConv
    }))
    void get()._persist()
  },

  setAutoModeLevel: (level) => {
    set({ autoModeLevel: level })
    const settings = get().settings
    if (settings && settings.defaultAutoModeLevel !== level) {
      // 归一化后再落盘，避免非法值进 settings。
      // `yoloMode` 是历史遗留的布尔镜像，仍同步写以兼容老读取方；
      // 权限判定已改为只看 autoModeLevel（见 chat-handler）。
      const next = normalizeAutoMode(level)
      void get().updateSettings({ defaultAutoModeLevel: next, yoloMode: next === 'yolo' })
    }
  },

  addAttachedFile: (path) => set((s) => ({
    attachedFiles: s.attachedFiles.includes(path) ? s.attachedFiles : [...s.attachedFiles, path]
  })),
  removeAttachedFile: (path) => set((s) => ({
    attachedFiles: s.attachedFiles.filter((f) => f !== path)
  })),
  clearAttachedFiles: () => set({ attachedFiles: [] }),
  addPastedImage: (path) => set((s) => ({
    pastedImagePaths: s.pastedImagePaths.includes(path) ? s.pastedImagePaths : [...s.pastedImagePaths, path]
  })),
  clearPastedImages: () => set({ pastedImagePaths: [] }),
  }
})
