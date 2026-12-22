/**
 * approval-gate — 后台实例交互式审批挂起门控
 *
 * 负责管理本地后台实例的 awaiting_approval 等待队列与超时 fail-closed 机制。
 */

import { BrowserWindow } from 'electron'
import { genId } from './gen-id'
import type { AgentInstance, PendingInstanceApproval } from '@shared/agent-definition'

const APPROVAL_TIMEOUT_MS = 120_000

interface PendingApprovalEntry {
  reqId: string
  resolve: (allow: boolean) => void
  timer: ReturnType<typeof setTimeout>
}

export class InstanceApprovalGate {
  private pending = new Map<string, PendingApprovalEntry>()

  pushEvent(instanceId: string, approval: PendingInstanceApproval | null): void {
    const win = BrowserWindow.getAllWindows()[0]
    if (win && !win.isDestroyed()) {
      win.webContents.send('agent-instance:approval', { instanceId, approval })
    }
  }

  /** 挂起本地实例等待用户审批；无可见窗口或超过 120s 一律 fail-closed 拒绝 */
  request(
    instance: AgentInstance,
    tool: string,
    summary: string,
    hooks: { onActivity: (text: string) => void; onUpdate: () => void; onNotify: () => void },
  ): Promise<boolean> {
    const win = BrowserWindow.getAllWindows()[0]
    if (!win || win.isDestroyed()) return Promise.resolve(false)

    const reqId = genId('apr')
    const approval: PendingInstanceApproval = { reqId, tool, summary, createdAt: Date.now() }
    instance.status = 'awaiting_approval'
    instance.pendingApproval = approval
    hooks.onActivity(`🔐 等待审批：${tool}`)
    this.pushEvent(instance.id, approval)
    hooks.onUpdate()
    hooks.onNotify()

    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(instance.id)
        instance.pendingApproval = undefined
        if (instance.status === 'awaiting_approval') instance.status = 'running'
        this.pushEvent(instance.id, null)
        hooks.onUpdate()
        resolve(false)
      }, APPROVAL_TIMEOUT_MS)
      this.pending.set(instance.id, { reqId, resolve, timer })
    })
  }

  /** 响应指定本地实例的审批请求 */
  respond(instance: AgentInstance | undefined, instanceId: string, reqId: string, allow: boolean): boolean {
    const entry = this.pending.get(instanceId)
    if (!entry || entry.reqId !== reqId) return false
    clearTimeout(entry.timer)
    this.pending.delete(instanceId)
    if (instance) {
      instance.pendingApproval = undefined
      if (instance.status === 'awaiting_approval') instance.status = 'running'
    }
    this.pushEvent(instanceId, null)
    entry.resolve(allow)
    return true
  }

  /** 实例终止时清理未结算审批（防止 Promise 悬挂泄漏） */
  clear(instanceId: string): void {
    const entry = this.pending.get(instanceId)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(instanceId)
    entry.resolve(false)
  }
}
