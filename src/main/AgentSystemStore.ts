/**
 * AgentSystemStore v2 — Agent 定义库 + 统一后台实例引擎（本地流式 agentLoop + 远程 ximo-OS）
 */
import { loadConversations, saveConversations } from './store'
import { hostClient } from './ipc/host-handlers'
import {
  CRITIC_AGENT_ID,
  DEFAULT_AGENT_ID,
  EXPLORER_AGENT_ID,
  WORKER_AGENT_ID,
  resolveComputerUseMode,
  resolveExecutionTarget,
  type AgentApprovalPolicy,
  type AgentComputerUseMode,
  type AgentDefinition,
  type AgentExecutionTarget,
  type AgentInstance,
  type AgentMode,
  type AgentReasoningEffort,
  type AgentRolePreset,
} from '@shared/agent-definition'
import type { ApiMessage, ChatMessage } from '@shared/types'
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

const MAX_CONCURRENT = 12
const MAX_LIVE_LOG = 16

export interface InstanceDraft {
  agentId?: string
  task: string
  mode?: AgentMode
  /** 可选覆盖审批策略（如从主对话继承 yolo / safe，避免重复弹窗） */
  approvalPolicy?: AgentApprovalPolicy
  workspacePath?: string
  executionTarget?: AgentExecutionTarget
  computerUseMode?: AgentComputerUseMode
  /** Swarm v3 动态角色分级（explorer 只读极速 / worker Worktree 隔离 / critic 异构 V4-Pro 裁判） */
  rolePreset?: AgentRolePreset
  /** 可选临时自定义角色名与系统指令（无需预建 Definition 即可动态拉起） */
  roleName?: string
  customSystemPrompt?: string
  model?: string
  reasoningEffort?: AgentReasoningEffort
  /** 显式开关 Git Worktree 沙箱（缺省：coding 模式非只读角色自动开启） */
  useWorktree?: boolean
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
  /** Swarm v3 运行中实例的实时纠偏消息队列（不杀死实例，下轮自动注入） */
  private steeringQueues = new Map<string, string[]>()
  /** 本次运行期间用户已勾选「信任本实例」的实例 ID（后续工具调用免审批） */
  private trustedInstanceIds = new Set<string>()
  /** 审批系统通知防刷屏节流时间戳 */
  private lastApprovalNotifyAt = 0
  /** 记录每个实例启动时使用的有效定义快照，供 resumeInstance 唤醒续跑复用 */
  private instanceDefs = new Map<string, AgentDefinition>()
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

  /** 等待指定实例进入终态（completed / error），支持 AbortSignal 及时取消等待 */
  async waitForInstance(instanceId: string, timeoutMs = 600_000, signal?: AbortSignal): Promise<AgentInstance | null> {
    await this.registry.loadInstances()
    const existing = this.registry.instances.find((i) => i.id === instanceId)
    if (!existing) return null
    if (existing.status === 'completed' || existing.status === 'error') return existing
    if (signal?.aborted) return existing

    return new Promise((resolve) => {
      const cleanup = (): void => {
        clearTimeout(timer)
        this.completionWaiters.get(instanceId)?.delete(onDone)
        signal?.removeEventListener('abort', onAbort)
      }
      const timer = setTimeout(() => {
        cleanup()
        resolve(this.registry.instances.find((i) => i.id === instanceId) ?? null)
      }, timeoutMs)
      const onDone = (ins: AgentInstance): void => {
        cleanup()
        resolve(ins)
      }
      const onAbort = (): void => {
        cleanup()
        resolve(this.registry.instances.find((i) => i.id === instanceId) ?? null)
      }
      const set = this.completionWaiters.get(instanceId) ?? new Set()
      set.add(onDone)
      this.completionWaiters.set(instanceId, set)
      signal?.addEventListener('abort', onAbort, { once: true })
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

    const presetFallbackId = draft.rolePreset === 'explorer'
      ? EXPLORER_AGENT_ID
      : draft.rolePreset === 'worker'
        ? WORKER_AGENT_ID
        : draft.rolePreset === 'critic'
          ? CRITIC_AGENT_ID
          : DEFAULT_AGENT_ID

    const baseDef = (draft.agentId
      ? this.defs.definitions.find((d) => d.id === draft.agentId || d.name === draft.agentId)
      : undefined)
      ?? this.defs.definitions.find((d) => d.id === presetFallbackId)
      ?? this.defs.definitions.find((d) => d.id === DEFAULT_AGENT_ID)
      ?? this.defs.definitions[0]
    if (!baseDef) return { success: false, message: '没有可用的 Agent 定义' }

    const rolePreset: AgentRolePreset = draft.rolePreset
      ?? (baseDef.id === EXPLORER_AGENT_ID ? 'explorer'
        : baseDef.id === WORKER_AGENT_ID ? 'worker'
          : baseDef.id === CRITIC_AGENT_ID ? 'critic'
            : 'general')

    // 合并调用级覆盖参数（支持零摩擦动态捏角色：自定义 roleName / customSystemPrompt / model / effort）
    const def: AgentDefinition = {
      ...baseDef,
      ...(draft.roleName?.trim() ? { name: draft.roleName.trim() } : {}),
      ...(draft.customSystemPrompt?.trim()
        ? { systemPrompt: `${baseDef.systemPrompt ? `${baseDef.systemPrompt}\n\n` : ''}${draft.customSystemPrompt.trim()}` }
        : {}),
      ...(draft.model?.trim() ? { model: draft.model.trim() } : {}),
      ...(draft.reasoningEffort ? { reasoningEffort: draft.reasoningEffort } : {}),
      ...(draft.mode ? { mode: draft.mode } : {}),
      ...(draft.approvalPolicy ? { approvalPolicy: draft.approvalPolicy } : {}),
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
      rolePreset,
      liveLog: [],
      source: draft.source,
    }
    this.registry.instances.unshift(instance)
    this.instanceDefs.set(instance.id, def)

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
    void this.runInstance(instance, def, task, { useWorktree: draft.useWorktree })
    return { success: true, instance }
  }

  /**
   * Swarm v3 中途实时纠偏：向运行中的子 Agent 注入最新指示（不杀实例，下轮自动生效）
   */
  steerInstance(instanceId: string, message: string): { success: boolean; message: string } {
    const clean = message.trim()
    if (!clean) return { success: false, message: '纠偏消息不能为空' }
    const ins = this.registry.instances.find((i) => i.id === instanceId)
    if (!ins) return { success: false, message: `未找到实例 ${instanceId}` }
    if (ins.status !== 'running' && ins.status !== 'awaiting_approval') {
      return { success: false, message: `实例 ${instanceId} 当前状态为 ${ins.status}，请改用 resume 唤醒续跑` }
    }
    const q = this.steeringQueues.get(instanceId) ?? []
    q.push(clean)
    this.steeringQueues.set(instanceId, q)
    ins.steeredCount = (ins.steeredCount ?? 0) + 1
    const act = `🧭 收到实时纠偏：${clean.slice(0, 60)}`
    ins.activity = act
    ins.liveLog = [...(ins.liveLog ?? []).slice(-(MAX_LIVE_LOG - 1)), act]
    pushInstanceActivity(instanceId, act)
    this.pushInstanceUpdate()
    return { success: true, message: `已向运行中的实例 ${instanceId} 注入纠偏指令，下一轮自动生效` }
  }

  /**
   * Swarm v3 唤醒续跑：重新激活已结束/中止的子 Agent，完整加载既有对话上下文与 Worktree 接着干活
   */
  async resumeInstance(instanceId: string, followUp: string): Promise<{ success: boolean; instance?: AgentInstance; message?: string }> {
    const clean = followUp.trim()
    if (!clean) return { success: false, message: '续跑指令不能为空' }
    await this.defs.loadDefinitions()
    await this.registry.loadInstances()

    const ins = this.registry.instances.find((i) => i.id === instanceId)
    if (!ins) return { success: false, message: `未找到实例 ${instanceId}` }
    if (ins.status === 'running' || ins.status === 'queued' || ins.status === 'awaiting_approval') {
      const steered = this.steerInstance(instanceId, clean)
      return { success: steered.success, instance: ins, message: steered.message }
    }

    // 读取既有会话历史，保留子 Agent 全部上下文记忆
    const conversations = await loadConversations()
    const conv = conversations.find((c) => c.id === ins.conversationId)
    const priorMessages: ApiMessage[] = (conv?.messages ?? [])
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => ({ role: m.role, content: m.content }))

    // 追加新用户追问到持久化会话
    await this.appendConversationMessages(ins.conversationId, [{
      id: genId('msg'),
      role: 'user',
      content: clean,
      timestamp: Date.now(),
    }])

    const cachedDef = this.instanceDefs.get(ins.id)
    const fallbackDef = this.defs.definitions.find((d) => d.id === ins.agentId) ?? this.defs.definitions[0]
    if (!cachedDef && !fallbackDef) return { success: false, message: '未找到对应角色定义' }

    const def: AgentDefinition = {
      ...(cachedDef ?? fallbackDef!),
      ...(ins.worktree?.worktreePath ? { workspacePath: ins.worktree.worktreePath } : {}),
    }

    ins.status = 'running'
    ins.error = undefined
    ins.finishedAt = undefined
    ins.resumedCount = (ins.resumedCount ?? 0) + 1
    await this.registry.saveInstances()
    this.pushInstanceUpdate()
    this.pushConversationUpdated()

    void this.runInstance(ins, def, clean, { priorMessages, useWorktree: false })
    return { success: true, instance: ins, message: `已唤醒实例 ${instanceId} 原地续跑` }
  }

  /** 响应后台实例的交互式审批（支持 trustSession：信任该实例本次后续全部操作免打扰） */
  respondApproval(instanceId: string, reqId: string, allow: boolean, trustSession = false): { success: boolean } {
    if (allow && trustSession) {
      this.trustedInstanceIds.add(instanceId)
    }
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

  /** 一键批量处理当前所有待审批的子 Agent（支持同时信任本轮全部实例） */
  approveAllPending(allow: boolean, trustAll = false): { success: boolean; count: number } {
    let count = 0
    for (const ins of this.registry.instances) {
      if (ins.status === 'awaiting_approval' && ins.pendingApproval) {
        const res = this.respondApproval(ins.id, ins.pendingApproval.reqId, allow, allow && trustAll)
        if (res.success) count++
      }
    }
    if (allow && trustAll) {
      for (const ins of this.registry.instances) {
        if (ins.status === 'running' || ins.status === 'queued') {
          this.trustedInstanceIds.add(ins.id)
        }
      }
    }
    return { success: true, count }
  }

  private async runInstance(
    instance: AgentInstance,
    def: AgentDefinition,
    task: string,
    opts?: { priorMessages?: ApiMessage[]; useWorktree?: boolean },
  ): Promise<void> {
    const controller = new AbortController()
    this.controllers.set(instance.id, controller)

    const consumeSteeringMessages = (): string[] => {
      const q = this.steeringQueues.get(instance.id)
      if (!q || q.length === 0) return []
      this.steeringQueues.set(instance.id, [])
      return q
    }

    const pushActivity = (activity: string): void => {
      instance.activity = activity
      instance.liveLog = [...(instance.liveLog ?? []).slice(-(MAX_LIVE_LOG - 1)), activity]
      pushInstanceActivity(instance.id, activity)
    }

    const requestLocalApproval = (tool: string, summary: string): Promise<boolean> => {
      if (this.trustedInstanceIds.has(instance.id)) {
        return Promise.resolve(true)
      }
      return this.approvalGate.request(instance, tool, summary, {
        onActivity: pushActivity,
        onUpdate: () => this.pushInstanceUpdate(),
        onNotify: () => {
          const now = Date.now()
          if (now - this.lastApprovalNotifyAt >= 4000) {
            this.lastApprovalNotifyAt = now
            this.notify(`${def.emoji || '🤖'} ${def.name} · 请求审批`, `${tool}: ${summary.slice(0, 90)}`)
          }
          if (instance.pendingApproval) void pushImApprovalNotice(instance, instance.pendingApproval)
        },
      })
    }

    try {
      const workContext = await buildWorkContext(this.registry.instances)
      const target = resolveExecutionTarget(def)

      // 仅对显式 useWorktree 或 coding 模式下的工程工人（worker）启用 Git Worktree 沙箱
      // 避免只读探索/审查型子 Agent（explorer / critic / general）白建大量空分支与目录
      let effectiveDef = def
      const shouldCreateWorktree =
        opts?.useWorktree !== false
        && !instance.worktree
        && target === 'local'
        && (opts?.useWorktree === true || (instance.rolePreset === 'worker' && def.mode === 'coding'))
        && Boolean(def.workspacePath?.trim())

      if (shouldCreateWorktree && def.workspacePath?.trim()) {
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
        const local = await runLocalInstance(
          instance,
          effectiveDef,
          task,
          workContext,
          controller.signal,
          {
            onActivity: pushActivity,
            onApprovalRequest: requestLocalApproval,
            onProgress: () => this.pushInstanceUpdate(),
            consumeSteeringMessages,
          },
          {
            rolePreset: instance.rolePreset,
            priorMessages: opts?.priorMessages,
          },
        )
        if (local.error && !local.content) throw new Error(local.error)
        finalText = local.content
        finalReasoning = local.reasoning
        toolCalls = local.toolCalls
      }

      if (instance.worktree) {
        const diff = await inspectWorktreeDiff(instance.worktree.worktreePath)
        if (diff.changedFiles === 0) {
          // 零文件改动时自动回收空 Worktree 与临时分支，不污染用户 Git 仓库
          await discardWorktreeSandbox(instance.worktree).catch(() => {})
          instance.worktree = undefined
        } else {
          instance.worktree = { ...instance.worktree, ...diff }
        }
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
      this.steeringQueues.delete(instance.id)
      this.trustedInstanceIds.delete(instance.id)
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
