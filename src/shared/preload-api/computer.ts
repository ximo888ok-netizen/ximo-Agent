/**
 * preload API 分部 — 电脑操控 / 虚拟桌面 / WSL 工作区
 * 从 preload/index.ts 提取；由 index.ts 按原始键顺序展开合并
 */

import { ipcRenderer } from 'electron'
import type {
  VirtualDesktopInfo,
  DesktopWindowInfo,
  ComputerHistoryConfig,
  ComputerHistoryEntry,
  ComputerHistoryState,
  HistoryClearRange,
  ComputerUseDiagnosis,
  AppIsolationMode,
  IsolatedWindowCandidate,
  IsolatedAppSession,
  IsolatedActionResult,
} from '@shared/types'

export const computerApi = {
  // 操控电脑（pi-computer-use）启停、诊断与紧急停止
  computerUse: {
    start: (): Promise<{ success: boolean; running: boolean; error?: string }> =>
      ipcRenderer.invoke('computer-use:start'),
    stop: (): Promise<{ success: boolean; running: boolean }> =>
      ipcRenderer.invoke('computer-use:stop'),
    status: (): Promise<{ running: boolean }> =>
      ipcRenderer.invoke('computer-use:status'),
    diagnose: (): Promise<ComputerUseDiagnosis> =>
      ipcRenderer.invoke('computer-use:diagnose'),
    emergencyStop: (): Promise<{ success: boolean; running: boolean }> =>
      ipcRenderer.invoke('computer-use:emergency-stop'),
    previewOverlay: (): Promise<{ ok: boolean }> =>
      ipcRenderer.invoke('computer-use:preview-overlay'),
  },
  // Windows 独立应用隔离舱（DeepSeek Harness 风格单独截取与后台操作，不抢屏幕）
  appIsolation: {
    listWindows: (): Promise<IsolatedWindowCandidate[]> =>
      ipcRenderer.invoke('app-isolation:listWindows'),
    getSessions: (): Promise<IsolatedAppSession[]> =>
      ipcRenderer.invoke('app-isolation:getSessions'),
    attach: (query: string, mode?: AppIsolationMode): Promise<{ ok: boolean; session?: IsolatedAppSession; error?: string }> =>
      ipcRenderer.invoke('app-isolation:attach', query, mode),
    launch: (executable: string, args?: string[], mode?: AppIsolationMode): Promise<{ ok: boolean; session?: IsolatedAppSession; error?: string }> =>
      ipcRenderer.invoke('app-isolation:launch', executable, args, mode),
    capture: (target?: string): Promise<IsolatedActionResult> =>
      ipcRenderer.invoke('app-isolation:capture', target),
    release: (target?: string): Promise<{ ok: boolean; releasedId?: string; error?: string }> =>
      ipcRenderer.invoke('app-isolation:release', target),
    releaseAll: (): Promise<{ ok: boolean; count: number }> =>
      ipcRenderer.invoke('app-isolation:releaseAll'),
  },
  // 电脑历史记录（屏幕活动时间线与隐私权限）
  computerHistory: {
    getState: (): Promise<ComputerHistoryState> =>
      ipcRenderer.invoke('computer-history:getState'),
    updateConfig: (patch: Partial<ComputerHistoryConfig>): Promise<ComputerHistoryState> =>
      ipcRenderer.invoke('computer-history:updateConfig', patch),
    togglePause: (): Promise<ComputerHistoryState> =>
      ipcRenderer.invoke('computer-history:togglePause'),
    captureNow: (): Promise<{ entry: ComputerHistoryEntry | null; state: ComputerHistoryState }> =>
      ipcRenderer.invoke('computer-history:captureNow'),
    clear: (range: HistoryClearRange): Promise<ComputerHistoryState> =>
      ipcRenderer.invoke('computer-history:clear', range),
    deleteEntry: (id: string): Promise<ComputerHistoryState> =>
      ipcRenderer.invoke('computer-history:deleteEntry', id),
    buildAskPrompt: (entryId?: string): Promise<string> =>
      ipcRenderer.invoke('computer-history:buildAskPrompt', entryId),
    onUpdated: (callback: (state: ComputerHistoryState) => void): (() => void) => {
      const handler = (_event: unknown, state: ComputerHistoryState): void => callback(state)
      ipcRenderer.on('computer-history:updated', handler)
      return () => ipcRenderer.removeListener('computer-history:updated', handler)
    },
  },
  // Agent 隔离工作区（虚拟桌面）— 逻辑分组管理
  virtualDesktop: {
    list: (): Promise<{ success: boolean; desktops?: VirtualDesktopInfo[]; error?: string }> =>
      ipcRenderer.invoke('virtual-desktop:list'),
    switch: (desktopId: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('virtual-desktop:switch', desktopId),
    create: (name?: string): Promise<{ success: boolean; desktops?: VirtualDesktopInfo[]; error?: string }> =>
      ipcRenderer.invoke('virtual-desktop:create', name),
    remove: (desktopId: string): Promise<{ success: boolean; desktops?: VirtualDesktopInfo[]; error?: string }> =>
      ipcRenderer.invoke('virtual-desktop:remove', desktopId),
    rename: (desktopId: string, name: string): Promise<{ success: boolean; desktops?: VirtualDesktopInfo[]; error?: string }> =>
      ipcRenderer.invoke('virtual-desktop:rename', desktopId, name),
    listWindows: (desktopId?: string): Promise<{ success: boolean; windows?: DesktopWindowInfo[]; error?: string }> =>
      ipcRenderer.invoke('virtual-desktop:listWindows', desktopId),
    moveWindow: (windowTitle: string, desktopId?: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('virtual-desktop:moveWindow', windowTitle, desktopId)
  },
  // Agent 隔离工作区（WSL Xvfb 桌面）
  workspace: {
    start: (): Promise<{ running: boolean; error: string | null; installedApps: string[]; setupStage: string; setupMessage: string; streamAvailable: boolean }> =>
      ipcRenderer.invoke('workspace:start'),
    stop: (): Promise<{ running: boolean; error: string | null }> =>
      ipcRenderer.invoke('workspace:stop'),
    state: (): Promise<{ running: boolean; error: string | null; lastScreenshot: string | null; setupStage: string; setupMessage: string; streamAvailable: boolean }> =>
      ipcRenderer.invoke('workspace:state'),
    screenshot: (): Promise<{ success: boolean; screenshot: string | null }> =>
      ipcRenderer.invoke('workspace:screenshot'),
    click: (x: number, y: number, button?: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('workspace:click', x, y, button),
    key: (keys: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('workspace:key', keys),
    type: (text: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('workspace:type', text),
    exec: (command: string): Promise<{ success: boolean; output: string; error: string }> =>
      ipcRenderer.invoke('workspace:exec', command),
    launch: (app: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('workspace:launch', app),
    /** 监听引导进度事件 */
    onProgress: (callback: (data: { stage: string; message: string }) => void): (() => void) => {
      const handler = (_event: unknown, data: { stage: string; message: string }): void => callback(data)
      ipcRenderer.on('workspace:progress', handler)
      return () => ipcRenderer.removeListener('workspace:progress', handler)
    },
  },
}
