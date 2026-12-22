/**
 * AgentSystemStore v2 — Agent 定义库 + 统一后台实例引擎（本地流式 agentLoop + 远程 ximo-OS）
 */
import { loadConversations, saveConversations } from './store'
import { hostClient } from './ipc/host-handlers'
import {
  DEFAULT_AGENT_ID,
  resolveComputerUseMode,
  resolveExecutionTarget,
  type AgentComputerUseMode,
  type AgentDefinition,
  type AgentExecutionTarget,
  type AgentInstance,
  type AgentMode,
} from '@shared/agent-definition'
import type { ChatMessage } from '@shared/types'
import { DefinitionStore } from './AgentSystem/DefinitionStore'
import { InstanceRegistry } from './AgentSystem/InstanceRegistry'
import { buildWorkContext } from './AgentSystem/work-context'
import { genId } from './AgentSystem/gen-id'
import { runLocalInstance } from './AgentSystem/instance-runner'
import { runRemoteInstance } from './AgentSystem/remote-dispatcher'
import { AgentWebhookServer } from './AgentSystem/webhook-server'
import { InstanceApprovalGate } from './AgentSystem/approval-gate'
import { createWorktreeSandbox, inspectWorktreeDiff, mergeWorktreeSandbox, discardWorktreeSandbox } from './AgentSystem/worktree-sandbox'
import { pushImApprovalNotice, pushImCompletionNotice } from './AgentSystem/im-bridge'
import {
  appendConversationMessages,
  notifyDesktop,
  pushConversationUpdated,
  pushInstanceActivity,
  pushInstanceUpdate,
} from './AgentSystem/instance-notifier'

const MAX_CONCURRENT = 5
const MAX_LIVE_LOG = 16

export interface InstanceDraft {
  agentId?: string
  task: string
  mode?: AgentMode
  workspacePath?: string
  executionTarget?: AgentExecutionTarget
  computerUseMode?: AgentComputerUseMode
  teamRunId?: string
  source?: { scheduleId: string; scheduleName: string }
}

interface QueuedRun {
  instanceId: string
  def: AgentDefinition
  task: string
}

class AgentSystemStoreImpl {
  private defs = new DefinitionStore()
  private registry = new InstanceRegistry()
  private controllers = new Map<string, AbortController>()
  private desktopQueue: QueuedRun[] = []
  private approvalGate = new InstanceApprovalGate()
  private completionWaiters = new Map<string, Set<(ins: AgentInstance) => void>>()
  private webhook = new AgentWebhookServer(
    (draft) => this.startInstance(draft),
    (insId, reqId, allow) => this.respondApproval(insId, reqId, allow),
  )

  private pushInstanceUpdate(): void { pushInstanceUpdate() }
  private pushConversationUpdated(): void { pushConversationUpdated() }
  private notify(title: string, body: string): void { notifyDesktop(title, body) }

  private resolveWaiters(ins: AgentInstance): void {
    const set = this.completionWaiters.get(ins.id)
    if (!set) return
    this.completionWaiters.delete(ins.id)
    for (const fn of set) fn(ins)
  }

  // 对外 API — 定义库、查询、Webhook
  async listDefinitions(): Promise<AgentDefinition[]> { return this.defs.listDefinitions() }
  async createDefinition(draft: Omit<AgentDefinition, 'id'>): Promise<AgentDefinition | null> { return this.defs.createDefinition(draft) }
  async updateDefinition(id: string, patch: Omit<AgentDefinition, 'id'>): Promise<AgentDefinition | null> { return this.defs.updateDefinition(id, patch) }
  async deleteDefinition(id: string): Promise<void> { return this.defs.deleteDefinition(id) }
  async listInstances(): Promise<AgentInstance[]> { return this.registry.listInstances() }
  async getWebhookInfo(): Promise<{ url: string; token: string; running: boolean }> { return this.webhook.getInfo() }
  async rotateWebhookToken(): Promise<{ url: string; token: string }> { return this.webhook.rotate() }

  /** 等待指定实例进入终态（completed / error），供团队编排与主对话工具使用 */
  async waitForInstance(instanceId: string, timeoutMs = 600_000): Promise<AgentInstance | null> {
    await this.registry.loadInstances()
    const existing = this.registry.instances.find((i) => i.id === instanceId)
    if (!existing) return null
    if (existing.status === 'completed' || existing.status === 'error') return existing

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.completionWaiters.get(instanceId)?.delete(onDone)
        resolve(this.registry.instances.find((i) => i.id === instanceId) ?? null)
      }, timeoutMs)
      const onDone = (ins: AgentInstance): void => {
        clearTimeout(timer)
        resolve(ins)
      }
      const set = this.completionWaiters.get(instanceId) ?? new Set()
      set.add(onDone)
      this.completionWaiters.set(instanceId, set)
    })
  }

  // -----------------------------------------------------------------------
  // 实例引擎
  // -----------------------------------------------------------------------

  async startInstance(draft: InstanceDraft): Promise<{ success: boolean; instance?: AgentInstance; message?: string }> {
    await this.defs.loadDefinitions()
    await this.registry.loadInstances()

    const task = draft.task.trim()
    if (!task) return { success: false, message: '任务内容为空' }

    const activeCount = this.registry.instances.filter(
      (i) => i.status === 'running' || i.status === 'awaiting_approval',
    ).length
    if (activeCount >= MAX_CONCURRENT) {
      return { success: false, message: `并行实例已达上限（${MAX_CONCURRENT}），请等待其中一个完成` }
    }

    const baseDef = this.defs.definitions.find((d) => d.id === draft.agentId)
      ?? this.defs.definitions.find((d) => d.name === draft.agentId)
      ?? this.defs.definitions.find((d) => d.id === DEFAULT_AGENT_ID)
      ?? this.defs.definitions[0]
    if (!baseDef) return { success: false, message: '没有可用的 Agent 定义' }

    // 合并调用级覆盖参数（模式 / 工作目录 / 执行目标 / 桌面操控模式）
    const def: AgentDefinition = {
      ...baseDef,
      ...(draft.mode ? { mode: draft.mode } : {}),
      ...(draft.workspacePath ? { workspacePath: draft.workspacePath } : {}),
      ...(draft.executionTarget ? { executionTarget: draft.executionTarget } : {}),
      ...(draft.computerUseMode ? { computerUseMode: draft.computerUseMode } : {}),
    }

    const target = resolveExecutionTarget(def)
    const cuMode = resolveComputerUseMode(def)
    const mode: AgentMode = def.mode ?? 'office'

    // WSL 隔离桌面互斥队列 — 同一 Xvfb :99 桌面一次只跑一个 WSL 桌面实例
    const wslDesktopBusy = cuMode === 'wsl' && (
      this.desktopQueue.length > 0
      || this.registry.instances.some((i) =>
        (i.status === 'running' || i.status === 'awaiting_approval') && i.computerUseMode === 'wsl',
      )
    )

    const now = Date.now()
    const conversationId = genId('conv')
    const conversations = await loadConversations()
    const userMsg: ChatMessage = { id: genId('msg'), role: 'user', content: task, timestamp: now }
    conversations.push({
      id: conversationId,
      title: `[${def.name}] ${task.slice(0, 24)}`,
      mode,
      projectPath: def.workspacePath || undefined,
      messages: [userMsg],
      createdAt: now,
      updatedAt: now,
    })
    await saveConversations(conversations)

    const instance: AgentInstance = {
      id: genId('ins'),
      agentId: def.id,
      agentName: def.name,
      task,
      conversationId,
      mode,
      status: wslDesktopBusy ? 'queued' : 'running',
      startedAt: now,
      executionTarget: target,
      computerUseMode: cuMode,
      model: def.model,
      teamRunId: draft.teamRunId,
      liveLog: [],
      source: draft.source,
    }
    this.registry.instances.unshift(instance)

    if (wslDesktopBusy) {
      this.desktopQueue.push({ instanceId: instance.id, def, task })
      await this.registry.saveInstances()
      this.pushInstanceUpdate()
      this.pushConversationUpdated()
      return { success: true, instance }
    }

    await this.registry.saveInstances()
    this.pushInstanceUpdate()
    this.pushConversationUpdated()
    void this.runInstance(instance, def, task)
    return { success: true, instance }
  }

  /** 响应后台实例的交互式审批（同时支持本地 agentLoop 与远程 ximo-OS 实例） */
  respondApproval(instanceId: string, reqId: string, allow: boolean): { success: boolean } {
    const ins = this.registry.instances.find((i) => i.id === instanceId)
    if (ins?.executionTarget === 'remote-host' && ins.pendingApproval?.reqId === reqId) {
      hostClient.respondApproval(reqId, allow)
      ins.pendingApproval = undefined
      if (ins.status === 'awaiting_approval') ins.status = 'running'
      this.approvalGate.pushEvent(instanceId, null)
      this.pushInstanceUpdate()
      return { success: true }
    }
    const ok = this.approvalGate.respond(ins, instanceId, reqId, allow)
    if (ok) this.pushInstanceUpdate()
    return { success: ok }
  }

  private async runInstance(instance: AgentInstance, def: AgentDefinition, task: string): Promise<void> {
    const controller = new AbortController()
    this.controllers.set(instance.id, controller)

    const pushActivity = (activity: string): void => {
      instance.activity = activity
      instance.liveLog = [...(instance.liveLog ?? []).slice(-(MAX_LIVE_LOG - 1)), activity]
      pushInstanceActivity(instance.id, activity)
    }

    const requestLocalApproval = (tool: string, summary: string): Promise<boolean> =>
      this.approvalGate.request(instance, tool, summary, {
        onActivity: pushActivity,
        onUpdate: () => this.pushInstanceUpdate(),
        onNotify: () => {
          this.notify(`${def.emoji || '🤖'} ${def.name} · 请求审批`, `${tool}: ${summary.slice(0, 90)}`)
          if (instance.pendingApproval) void pushImApprovalNotice(instance, instance.pendingApproval)
        },
      })

    try {
      const workContext = await buildWorkContext(this.registry.instances)
      const target = resolveExecutionTarget(def)

      // 编程模式自动启用 Git Worktree 隔离沙箱（不污染主工作区）
      let effectiveDef = def
      if (target === 'local' && def.mode === 'coding' && def.workspacePath?.trim()) {
        const wt = await createWorktreeSandbox(def.workspacePath.trim(), instance.id).catch(() => null)
        if (wt) {
          instance.worktree = wt
          effectiveDef = { ...def, workspacePath: wt.worktreePath }
          pushActivity(`🌿 已创建隔离沙箱分支 ${wt.branchName}`)
          this.pushInstanceUpdate()
        }
      }

      let finalText = ''
      let finalReasoning = ''
      let toolCalls: { name: string; status: 'calling' | 'done'; args?: string; result?: string; toolCallId?: string }[] = []

      if (target === 'remote-host') {
        const remote = await runRemoteInstance(instance, effectiveDef, task, workContext, controller.signal, {
          onActivity: pushActivity,
          onApprovalPending: (approval) => {
            instance.pendingApproval = approval
            this.approvalGate.pushEvent(instance.id, approval ?? null)
            if (approval) {
              this.notify(`${def.emoji || '🤖'} ${def.name} · 远程审批`, `${approval.tool}: ${approval.summary.slice(0, 90)}`)
              void pushImApprovalNotice(instance, approval)
            }
          },
          onStatusChange: (status) => { instance.status = status },
          onProgress: () => this.pushInstanceUpdate(),
        })
        finalText = remote.content
        toolCalls = remote.toolCalls
      } else {
        const local = await runLocalInstance(instance, effectiveDef, task, workContext, controller.signal, {
          onActivity: pushActivity,
          onApprovalRequest: requestLocalApproval,
          onProgress: () => this.pushInstanceUpdate(),
        })
        if (local.error && !local.content) throw new Error(local.error)
        finalText = local.content
        finalReasoning = local.reasoning
        toolCalls = local.toolCalls
      }

      if (instance.worktree) {
        const diff = await inspectWorktreeDiff(instance.worktree.worktreePath)
        instance.worktree = { ...instance.worktree, ...diff }
      }

      instance.status = 'completed'
      instance.finishedAt = Date.now()
      instance.pendingApproval = undefined
      instance.resultPreview = finalText.slice(0, 300)

      const assistantMsg: ChatMessage = {
        id: genId('msg'),
        role: 'assistant',
        content: finalText,
        timestamp: Date.now(),
        ...(toolCalls.length > 0 || finalReasoning
          ? { segments: [{ reasoning: finalReasoning, content: finalText, toolCalls }] }
          : {}),
      }
      await this.appendConversationMessages(instance.conversationId, [assistantMsg])
      this.notify(`${def.emoji || '🤖'} ${def.name} · 任务完成`, finalText.slice(0, 120))
      void pushImCompletionNotice(instance)
    } catch (e) {
      const aborted = controller.signal.aborted
      instance.status = 'error'
      instance.finishedAt = Date.now()
      instance.pendingApproval = undefined
      instance.error = aborted ? '已手动中止' : (e as Error).message.slice(0, 300)
      const errMsg: ChatMessage = {
        id: genId('msg'),
        role: 'assistant',
        content: aborted ? '⚠️ 任务已手动中止。' : `⚠️ 任务执行失败：${(e as Error).message}`,
        timestamp: Date.now(),
      }
      await this.appendConversationMessages(instance.conversationId, [errMsg]).catch(() => {})
      this.notify(`${def.name} · 任务${aborted ? '已中止' : '失败'}`, instance.error.slice(0, 120))
      void pushImCompletionNotice(instance)
    } finally {
      this.approvalGate.clear(instance.id)
      this.controllers.delete(instance.id)
      instance.activity = undefined
      await this.registry.saveInstances()
      this.pushInstanceUpdate()
      this.pushConversationUpdated()
      this.resolveWaiters(instance)
      this.pumpQueue()
    }
  }

  private pumpQueue(): void {
    const next = this.desktopQueue.shift()
    if (!next) return
    const ins = this.registry.instances.find((i) => i.id === next.instanceId)
    if (!ins || ins.status !== 'queued') {
      this.pumpQueue()
      return
    }
    ins.status = 'running'
    this.pushInstanceUpdate()
    void this.runInstance(ins, next.def, next.task)
  }

  stopInstance(id: string): { success: boolean } {
    const queuedIdx = this.desktopQueue.findIndex((q) => q.instanceId === id)
    if (queuedIdx !== -1) {
      this.desktopQueue.splice(queuedIdx, 1)
      const ins = this.registry.instances.find((i) => i.id === id)
      if (ins) {
        ins.status = 'error'
        ins.error = '已取消（排队中移除）'
        ins.finishedAt = Date.now()
        this.resolveWaiters(ins)
      }
      void this.registry.saveInstances()
      this.pushInstanceUpdate()
      return { success: true }
    }
    const controller = this.controllers.get(id)
    if (!controller) return { success: false }
    controller.abort()
    return { success: true }
  }

  /** 一键合并或丢弃实例的 Git Worktree 代码沙箱 */
  async resolveWorktree(instanceId: string, action: 'merge' | 'discard'): Promise<{ ok: boolean; message: string }> {
    await this.registry.loadInstances()
    const ins = this.registry.instances.find((i) => i.id === instanceId)
    if (!ins?.worktree) return { ok: false, message: '该实例未关联 Worktree 沙箱' }
    const res = action === 'merge'
      ? await mergeWorktreeSandbox(ins.worktree)
      : await discardWorktreeSandbox(ins.worktree)
    if (res.ok) {
      ins.worktree = action === 'merge' ? { ...ins.worktree, merged: true } : undefined
      await this.registry.saveInstances()
      this.pushInstanceUpdate()
    }
    return res
  }

  /** 本地 Webhook（强制 Bearer Token + application/json 防 CSRF） */
  startWebhookServer(): void {
    this.webhook.start()
  }

  private appendConversationMessages(conversationId: string, messages: ChatMessage[]): Promise<void> {
    return appendConversationMessages(conversationId, messages)
  }
}

export const agentSystemStore = new AgentSystemStoreImpl()
