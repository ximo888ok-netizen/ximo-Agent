/**
 * preload API 分部 — 流式聊天
 * 支持多会话并行独立流式：按 request.sessionId 严格路由每个 chat:chunk，
 * 切换会话或同时运行多个会话时互不干扰、互不串台。
 */

import { ipcRenderer } from 'electron'
import type { ChatRequest, StreamChunk, TestResult } from '@shared/types'

export const chatApi = {
  // 流式聊天：注册 chunk 回调，返回 Promise（结束时 resolve）
  chat: {
    stream: (
      request: ChatRequest,
      onChunk: (chunk: StreamChunk) => void
    ): Promise<void> => {
      const targetSessionId = request.sessionId
      let removed = false
      const handler = (_event: unknown, chunk: StreamChunk): void => {
        // 多会话并发隔离：忽略不属于本请求的 sessionId chunk
        if (targetSessionId && chunk.sessionId && chunk.sessionId !== targetSessionId) {
          return
        }
        onChunk(chunk)
        if (chunk.done && !removed) {
          removed = true
          ipcRenderer.removeListener('chat:chunk', handler as never)
        }
      }
      ipcRenderer.on('chat:chunk', handler as never)
      return ipcRenderer
        .invoke('chat:start', request)
        .finally(() => {
          if (!removed) {
            removed = true
            ipcRenderer.removeListener('chat:chunk', handler as never)
          }
        })
    },
    cancel: (sessionId?: string): Promise<void> => ipcRenderer.invoke('chat:cancel', sessionId),
    test: (apiKey: string, baseUrl: string, model: string, providerId?: string): Promise<TestResult> =>
      ipcRenderer.invoke('chat:test', apiKey, baseUrl, model, providerId),
    enhancePrompt: (data: { text: string; mode: string; recentContext?: string; projectPath?: string }): Promise<{ success: boolean; enhancedText?: string; error?: string }> =>
      ipcRenderer.invoke('chat:enhance-prompt', data)
  },
}
