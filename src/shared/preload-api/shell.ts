/**
 * preload API 分部 — 窗口 / 对话框 / 剪贴板 / 确认 / 用户输入
 * 从 preload/index.ts 提取；由 index.ts 按原始键顺序展开合并
 */

import { ipcRenderer } from 'electron'

export const shellApi = {
  window: {
    minimize: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
    maximize: (): Promise<void> => ipcRenderer.invoke('window:maximize'),
    close: (): Promise<void> => ipcRenderer.invoke('window:close'),
    isMaximized: (): Promise<boolean> => ipcRenderer.invoke('window:isMaximized'),
    ready: (): Promise<void> => ipcRenderer.invoke('window:ready'),
    onMaximizeChange: (callback: (isMaximized: boolean) => void): (() => void) => {
      const handler = (_event: unknown, isMaximized: boolean): void => callback(isMaximized)
      ipcRenderer.on('window:maximizeChange', handler as never)
      return () => ipcRenderer.removeListener('window:maximizeChange', handler as never)
    }
  },
  dialog: {
    openFolder: (): Promise<string | null> => ipcRenderer.invoke('dialog:openFolder'),
    openFile: (filters?: { name: string; extensions: string[] }[]): Promise<string[]> =>
      ipcRenderer.invoke('dialog:openFile', filters)
  },
  clipboard: {
    saveImage: (): Promise<string | null> => ipcRenderer.invoke('clipboard:saveImage'),
    deleteImages: (paths: string[]): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('clipboard:deleteImages', paths)
  },
  confirm: {
    // 推送/应答流携带 requestId，保证多会话并行弹确认时精确路由、不串台
    onRequest: (callback: (data: { requestId?: string; toolName: string; message: string }) => void): (() => void) => {
      const handler = (_event: unknown, data: { requestId?: string; toolName: string; message: string }): void => callback(data)
      ipcRenderer.on('confirm:request', handler as never)
      return () => ipcRenderer.removeListener('confirm:request', handler as never)
    },
    respond: (confirmed: boolean, requestId?: string): void => {
      ipcRenderer.send('confirm:response', requestId ? { requestId, confirmed } : confirmed)
    }
  },
  userInput: {
    onRequest: (callback: (data: { requestId?: string; type: 'ask' | 'review'; title: string; content: string }) => void): (() => void) => {
      const handler = (_event: unknown, data: { requestId?: string; type: 'ask' | 'review'; title: string; content: string }): void => callback(data)
      ipcRenderer.on('user-input:request', handler as never)
      return () => ipcRenderer.removeListener('user-input:request', handler as never)
    },
    respond: (data: { requestId?: string; confirmed: boolean; response?: string }): void => {
      ipcRenderer.send('user-input:response', data)
    }
  },
}
