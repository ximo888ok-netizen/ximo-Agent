/**
 * AgentSystem 实例窗口广播、桌面通知与会话回写辅助函数
 */

import { BrowserWindow, Notification } from 'electron'
import { loadConversations, saveConversations } from '@main/store'
import type { ChatMessage } from '@shared/types'

export function pushInstanceUpdate(): void {
  const win = BrowserWindow.getAllWindows()[0]
  if (win && !win.isDestroyed()) win.webContents.send('agent-instance:updated')
}

export function pushConversationUpdated(): void {
  const win = BrowserWindow.getAllWindows()[0]
  if (win && !win.isDestroyed()) win.webContents.send('conversation:updated')
}

export function pushInstanceActivity(instanceId: string, activity: string): void {
  const win = BrowserWindow.getAllWindows()[0]
  if (win && !win.isDestroyed()) {
    win.webContents.send('agent-instance:activity', { instanceId, activity })
  }
}

export function notifyDesktop(title: string, body: string): void {
  try {
    if (!Notification.isSupported()) return
    const notif = new Notification({ title, body: body.slice(0, 120), silent: false })
    notif.on('click', () => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win && !win.isDestroyed()) win.focus()
    })
    notif.show()
  } catch { /* 通知失败静默 */ }
}

export async function appendConversationMessages(
  conversationId: string,
  messages: ChatMessage[]
): Promise<void> {
  const conversations = await loadConversations()
  const conv = conversations.find((c) => c.id === conversationId)
  if (!conv) return
  conv.messages.push(...messages)
  conv.updatedAt = Date.now()
  await saveConversations(conversations)
  pushConversationUpdated()
}
