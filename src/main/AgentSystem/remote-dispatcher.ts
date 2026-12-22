/**
 * remote-dispatcher — 将 Agent 系统任务统一派发至 24×7 远程 ximo-OS 主机
 *
 * 打通本地 AgentSystemStore 与远程 HostClient 的孤岛：
 * - 支持定时任务 / 工作分摊 / Agent 定义 / Webhook / 主对话工具将任务无缝派给远程 ximo-OS
 * - 实时映射远程 task.chunk / task.status / approval.request / task.done 到统一 AgentInstance
 * - 审批请求与取消操作双向透传，完成后自动写回本地会话
 */

import { hostClient } from '../ipc/host-handlers'
import type { AgentDefinition, AgentInstance, PendingInstanceApproval } from '@shared/agent-definition'
import type { HostMsg } from '@shared/types'

export interface RemoteRunCallbacks {
  onActivity: (activity: string) => void
  onApprovalPending: (approval: PendingInstanceApproval | undefined) => void
  onStatusChange: (status: AgentInstance['status']) => void
  onProgress: () => void
}

export interface RemoteRunOutcome {
  content: string
  toolCalls: { name: string; status: 'calling' | 'done'; args?: string; result?: string }[]
  error?: string
}

export async function runRemoteInstance(
  instance: AgentInstance,
  def: AgentDefinition,
  task: string,
  workContext: string,
  signal: AbortSignal,
  callbacks: RemoteRunCallbacks,
): Promise<RemoteRunOutcome> {
  if (!hostClient.isConnected()) {
    throw new Error('远程 ximo-OS 主机未连接，请先在「Agent 系统 → 远程主机」连接主机')
  }

  const prompt = [
    def.systemPrompt ? `[角色设定：${def.name}]\n${def.systemPrompt}` : '',
    workContext,
    `[任务指令]\n${task}`,
  ].filter(Boolean).join('\n\n')

  callbacks.onActivity('📡 正在向远程 ximo-OS 主机派发任务…')
  const dispatched = await hostClient.dispatch(prompt, def.mode ?? 'office')
  if (!dispatched.ok || !dispatched.id) {
    throw new Error(dispatched.error || '远程主机受理任务失败')
  }

  const remoteTaskId = dispatched.id
  instance.remoteTaskId = remoteTaskId
  instance.executionTarget = 'remote-host'
  callbacks.onProgress()
  callbacks.onActivity(`📡 远程任务 ${remoteTaskId} 已受理`)

  const toolCalls: RemoteRunOutcome['toolCalls'] = []
  let content = ''

  return new Promise<RemoteRunOutcome>((resolve, reject) => {
    const onAbort = (): void => {
      hostClient.cancel(remoteTaskId)
      cleanup()
      reject(new Error('已手动中止'))
    }

    const offEvent = hostClient.onHostEvent((msg: HostMsg) => {
      if ('id' in msg && msg.id !== remoteTaskId) return

      if (msg.t === 'task.status') {
        if (msg.stage === 'awaiting_approval') {
          callbacks.onStatusChange('awaiting_approval')
          callbacks.onActivity('⏳ 远程主机等待审批…')
        } else if (msg.stage === 'running') {
          callbacks.onApprovalPending(undefined)
          callbacks.onStatusChange('running')
        }
        callbacks.onProgress()
        return
      }

      if (msg.t === 'approval.request') {
        callbacks.onStatusChange('awaiting_approval')
        callbacks.onApprovalPending({
          reqId: msg.reqId,
          tool: msg.tool,
          summary: msg.summary,
          createdAt: Date.now(),
        })
        callbacks.onActivity(`🔐 等待审批：${msg.tool}`)
        callbacks.onProgress()
        return
      }

      if (msg.t === 'task.chunk') {
        const delta = msg.delta
        if (delta.type === 'text') {
          content += delta.text
        } else if (delta.type === 'tool') {
          callbacks.onActivity(`▶ [远程] ${delta.name} ${delta.argsSummary.slice(0, 60)}`)
          toolCalls.push({ name: delta.name, status: 'calling', args: delta.argsSummary })
        } else if (delta.type === 'tool_result') {
          callbacks.onActivity(`${delta.success ? '✓' : '✗'} [远程] ${delta.name}`)
          const target = [...toolCalls].reverse().find((t) => t.name === delta.name && t.status === 'calling')
          if (target) {
            target.status = 'done'
            target.result = delta.content.slice(0, 2000)
          } else {
            toolCalls.push({ name: delta.name, status: 'done', result: delta.content.slice(0, 2000) })
          }
        }
        return
      }

      if (msg.t === 'task.done') {
        callbacks.onApprovalPending(undefined)
        cleanup()
        if (msg.status === 'completed') {
          resolve({ content: msg.result || content || '(远程任务已完成)', toolCalls })
        } else {
          reject(new Error(msg.error || (msg.status === 'cancelled' ? '远程任务已取消' : '远程任务执行失败')))
        }
      }
    })

    const cleanup = (): void => {
      offEvent()
      signal.removeEventListener('abort', onAbort)
    }

    if (signal.aborted) {
      onAbort()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}
