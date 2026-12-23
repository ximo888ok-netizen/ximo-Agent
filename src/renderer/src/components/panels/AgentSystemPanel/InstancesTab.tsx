import { useEffect, useState } from 'react'
import {
  Loader2, CheckCircle2, XCircle, Square, Plus, MessageSquare,
  RotateCw, Play, Hourglass, Coins, ShieldAlert, GitBranch, Monitor, Server,
  Compass, Send, Scale,
} from 'lucide-react'
import type { AgentDefinition, AgentInstance, AgentMode, AgentTeamRun, AgentTeamStrategy } from '@shared/agent-definition'
import { getModelShortLabel } from '@shared/models'
import { TeamRunComposer } from './TeamRunComposer'

interface InstancesTabProps {
  instances: AgentInstance[]
  teamRuns: AgentTeamRun[]
  definitions: AgentDefinition[]
  /** 实时活动流 — instanceId → 当前动作 */
  activityMap: Record<string, string>
  starting: boolean
  onStart: (agentId: string, task: string) => void
  onStartTeam: (draft: {
    title: string
    strategy: AgentTeamStrategy
    steps: Array<{ agentId: string; task: string; outputKey?: string; dependsOn?: string[] }>
  }) => void
  onStop: (id: string) => void
  onApprove: (instanceId: string, reqId: string, allow: boolean) => void
  onRetry: (agentId: string, task: string) => void
  onOpenConversation: (conversationId: string, mode?: AgentMode) => void
}

const fmtTokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

const CU_BADGE: Record<string, string> = {
  local: '本机桌面',
  wsl: 'WSL 桌面',
  remote: '远程桌面',
}

/** 实例管理 — 后台流式并行执行 + 交互式审批挂起 + 多 Agent 协作团队视图 */
export function InstancesTab({
  instances, teamRuns, definitions, activityMap, starting,
  onStart, onStartTeam, onStop, onApprove, onRetry, onOpenConversation,
}: InstancesTabProps): React.ReactElement {
  const [activeForm, setActiveForm] = useState<'none' | 'single' | 'team'>('none')
  const [agentId, setAgentId] = useState('')
  const [task, setTask] = useState('')
  const [worktreeMsg, setWorktreeMsg] = useState<Record<string, { ok: boolean; text: string }>>({})
  const [steerMap, setSteerMap] = useState<Record<string, string>>({})
  const [activeActionRow, setActiveActionRow] = useState<{ id: string; kind: 'steer' | 'resume' } | null>(null)
  const [, setTick] = useState(0)

  const handleSteerOrResume = async (instanceId: string, kind: 'steer' | 'resume'): Promise<void> => {
    const text = (steerMap[instanceId] || '').trim()
    if (!text) return
    const res = kind === 'steer'
      ? await window.api.agentSystem.steerInstance(instanceId, text)
      : await window.api.agentSystem.resumeInstance(instanceId, text)
    setWorktreeMsg((prev) => ({ ...prev, [instanceId]: { ok: res.success, text: res.message || (res.success ? '已下发' : '失败') } }))
    if (res.success) {
      setSteerMap((prev) => ({ ...prev, [instanceId]: '' }))
      setActiveActionRow(null)
    }
  }

  const handleResolveWorktree = async (instanceId: string, action: 'merge' | 'discard'): Promise<void> => {
    const res = await window.api.agentSystem.resolveWorktree(instanceId, action)
    setWorktreeMsg((prev) => ({ ...prev, [instanceId]: { ok: res.ok, text: res.message } }))
  }

  useEffect(() => {
    if (!instances.some((i) => i.status === 'running' || i.status === 'awaiting_approval')) return
    const timer = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(timer)
  }, [instances])

  const effectiveAgentId = agentId || definitions[0]?.id || ''
  const runningCount = instances.filter((i) => i.status === 'running' || i.status === 'awaiting_approval').length
  const awaitingCount = instances.filter((i) => i.status === 'awaiting_approval' && i.pendingApproval).length
  const canStart = !starting && effectiveAgentId && task.trim().length > 0 && runningCount < 12

  const today = new Date().toDateString()
  const todayTokens = instances
    .filter((i) => i.finishedAt && new Date(i.finishedAt).toDateString() === today)
    .reduce((sum, i) => sum + (i.tokens?.total ?? 0), 0)

  const submit = (): void => {
    if (!canStart) return
    onStart(effectiveAgentId, task.trim())
    setTask('')
    setActiveForm('none')
  }

  const elapsed = (ins: AgentInstance): string => {
    const end = ins.finishedAt ?? Date.now()
    const sec = Math.max(0, Math.round((end - ins.startedAt) / 1000))
    return sec >= 60 ? `${Math.floor(sec / 60)} 分 ${sec % 60} 秒` : `${sec} 秒`
  }

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <div className="flex items-center justify-between gap-2 px-1">
        <p className="text-caption text-text-muted">
          Swarm v3 流式并行（上限 12 路 · DAG / Best-of-N 异构裁判 · 支持中途纠偏与唤醒续跑）
          {todayTokens > 0 && (
            <span className="ml-2 inline-flex items-center gap-0.5 font-mono tabular-nums text-text-secondary">
              <Coins size={10} />今日 {fmtTokens(todayTokens)}
            </span>
          )}
        </p>
        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveForm((v) => (v === 'team' ? 'none' : 'team'))}
            className="flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface-soft px-2 py-1 text-xs text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary"
          >
            <GitBranch size={11} />
            {activeForm === 'team' ? '收起' : '协作编排'}
          </button>
          <button
            type="button"
            onClick={() => setActiveForm((v) => (v === 'single' ? 'none' : 'single'))}
            className="flex items-center gap-1 rounded-control bg-accent/15 px-2 py-1 text-xs font-medium text-accent hover:bg-accent/25"
          >
            {activeForm === 'single' ? '收起' : <><Plus size={11} />新建实例</>}
          </button>
        </div>
      </div>

      {activeForm === 'single' && (
        <div className="flex flex-col gap-2 rounded-card border border-border-subtle bg-bg-surface-soft p-3">
          <select
            value={effectiveAgentId}
            onChange={(e) => setAgentId(e.target.value)}
            className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent/40"
          >
            {definitions.map((d) => (
              <option key={d.id} value={d.id}>
                {d.emoji} {d.name}{d.computerUseMode && d.computerUseMode !== 'none' ? ` · ${CU_BADGE[d.computerUseMode]}` : ''}{d.executionTarget === 'remote-host' ? ' · 远程主机' : ''}
              </option>
            ))}
          </select>
          <textarea
            value={task}
            onChange={(e) => setTask(e.target.value)}
            placeholder="任务指令，如：打开桌面浏览器检索今日行业动态并整理简报"
            rows={2}
            className="resize-none rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
          />
          <button
            type="button"
            onClick={submit}
            disabled={!canStart}
            className="btn-liquid rounded-control px-2 py-1.5 text-xs font-medium disabled:opacity-40"
          >
            {starting ? '启动中…' : canStart ? '启动后台实例' : '并行已满或信息不完整'}
          </button>
        </div>
      )}

      {activeForm === 'team' && (
        <TeamRunComposer
          definitions={definitions}
          starting={starting}
          onStartTeam={onStartTeam}
          onClose={() => setActiveForm('none')}
        />
      )}

      {/* 协作编排进度卡片 */}
      {teamRuns.length > 0 && (
        <div className="space-y-1.5">
          {teamRuns.slice(0, 3).map((run) => (
            <div key={run.id} className="rounded-card border border-border-subtle bg-bg-surface-soft px-3 py-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 min-w-0">
                  <GitBranch size={12} className="shrink-0 text-accent" />
                  <span className="truncate text-xs font-semibold text-text-primary">{run.title}</span>
                  <span className="rounded-control bg-bg-surface px-1.5 py-0.5 text-[10px] text-text-muted">
                    {run.strategy === 'pipeline'
                      ? '流水线'
                      : run.strategy === 'dag'
                        ? 'DAG 依赖图'
                        : run.strategy === 'best_of_n'
                          ? 'Best-of-N 裁判'
                          : '并行汇聚'}
                  </span>
                </div>
                <span className={`font-mono text-[10px] ${
                  run.status === 'completed' ? 'text-state-success' : run.status === 'error' ? 'text-state-error' : 'text-accent'
                }`}>
                  {run.status === 'running' ? '执行中' : run.status === 'completed' ? '已完成' : '失败'}
                </span>
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {run.steps.map((step, i) => (
                  <span
                    key={step.id}
                    className={`inline-flex items-center gap-1 rounded-control border px-1.5 py-0.5 text-[10px] ${
                      step.status === 'completed'
                        ? 'border-state-success/30 bg-state-success/10 text-state-success'
                        : step.status === 'error'
                          ? 'border-state-error/30 bg-state-error/10 text-state-error'
                          : step.status === 'running'
                            ? 'border-accent/30 bg-accent/10 text-accent'
                            : 'border-border-subtle bg-bg-surface text-text-muted'
                    }`}
                  >
                    {i + 1}. {step.agentName || step.agentId}
                  </span>
                ))}
              </div>
              {run.synthesizedVerdict && (
                <div className="mt-2 rounded-control border border-accent/25 bg-accent/6 px-2.5 py-1.5 text-caption text-text-secondary">
                  <div className="mb-0.5 flex items-center gap-1 font-semibold text-accent">
                    <Scale size={11} /> 异构裁判最终裁决
                  </div>
                  <p className="line-clamp-4 whitespace-pre-wrap">{run.synthesizedVerdict}</p>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* 多实例待审批一键批量处理条 */}
      {awaitingCount >= 2 && (
        <div className="flex items-center justify-between gap-2 rounded-card border border-state-warning/35 bg-state-warning/10 px-3 py-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-state-warning">
            <ShieldAlert size={13} />
            <span>当前有 {awaitingCount} 个子 Agent 正在等待审批</span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => void window.api.agentSystem.approveAllInstances(true, false)}
              className="btn-ghost rounded-control border border-border px-2.5 py-1 text-caption font-medium"
            >
              一键全部允许
            </button>
            <button
              type="button"
              onClick={() => void window.api.agentSystem.approveAllInstances(true, true)}
              className="btn-liquid rounded-control px-2.5 py-1 text-caption font-medium"
              title="全部放行，且当前运行中的所有子 Agent 后续不再弹窗询问"
            >
              全部放行 · 本轮免问
            </button>
          </div>
        </div>
      )}

      {/* 实例列表 */}
      {instances.length === 0 ? (
        <p className="py-8 text-center text-caption text-text-muted">还没有实例记录 — 新建单个实例、发起协作编排，或在主对话直接让 AI 派发后台任务</p>
      ) : (
        instances.map((ins) => {
          const def = definitions.find((d) => d.id === ins.agentId)
          const activity = activityMap[ins.id] ?? ins.activity
          const isBusy = ins.status === 'running' || ins.status === 'awaiting_approval'
          return (
            <div key={ins.id} className="flex flex-col gap-2 rounded-card border border-border-subtle bg-bg-surface-soft px-3 py-2">
              <div className="flex items-start gap-2">
                {ins.status === 'running' ? (
                  <Loader2 size={14} className="mt-0.5 shrink-0 animate-spin text-accent" />
                ) : ins.status === 'awaiting_approval' ? (
                  <ShieldAlert size={14} className="mt-0.5 shrink-0 text-state-warning" />
                ) : ins.status === 'queued' ? (
                  <Hourglass size={14} className="mt-0.5 shrink-0 text-state-warning" />
                ) : ins.status === 'completed' ? (
                  <CheckCircle2 size={14} className="mt-0.5 shrink-0 text-state-success" />
                ) : (
                  <XCircle size={14} className="mt-0.5 shrink-0 text-state-error" />
                )}
                <button
                  type="button"
                  onClick={() => ins.conversationId && onOpenConversation(ins.conversationId, ins.mode)}
                  className="min-w-0 flex-1 text-left"
                  title="打开对应会话"
                >
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="shrink-0">{def?.emoji ?? '🤖'}</span>
                    <span className="truncate text-xs font-medium text-text-primary">{ins.task}</span>
                    {ins.model && (
                      <span className="rounded-control border border-border-subtle bg-bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
                        {getModelShortLabel(ins.model)}
                      </span>
                    )}
                    {ins.computerUseMode && ins.computerUseMode !== 'none' && (
                      <span className="inline-flex items-center gap-0.5 rounded-control bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">
                        <Monitor size={9} />{CU_BADGE[ins.computerUseMode]}
                      </span>
                    )}
                    {ins.executionTarget === 'remote-host' && (
                      <span className="inline-flex items-center gap-0.5 rounded-control bg-state-info/10 px-1.5 py-0.5 text-[10px] text-state-info">
                        <Server size={9} />远程主机
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 truncate font-mono text-caption tabular-nums text-text-muted">
                    {ins.agentName}
                    {ins.status === 'queued' && ' · 排队中（WSL 桌面串行）'}
                    {ins.status === 'awaiting_approval' && ' · 等待审批'}
                    {ins.status === 'running' && ` · 运行中 ${elapsed(ins)}`}
                    {!isBusy && ins.status !== 'queued' && ` · ${elapsed(ins)}`}
                    {ins.tokens && ins.tokens.total > 0 && ` · ${fmtTokens(ins.tokens.total)} tok`}
                    {ins.source && ` · ${ins.source.scheduleName}`}
                  </p>
                  {isBusy && activity && (
                    <p className="mt-0.5 truncate font-mono text-caption text-accent">{activity}</p>
                  )}
                  {ins.status === 'completed' && ins.resultPreview && (
                    <p className="mt-0.5 truncate text-caption text-text-secondary">{ins.resultPreview}</p>
                  )}
                  {ins.status === 'error' && ins.error && (
                    <p className="mt-0.5 truncate text-caption text-state-error">{ins.error}</p>
                  )}
                </button>
                {(isBusy || ins.status === 'queued') && (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveActionRow(activeActionRow?.id === ins.id ? null : { id: ins.id, kind: 'steer' })}
                      className="icon-btn shrink-0 rounded-control p-1 text-text-muted hover:text-accent"
                      title="发送中途实时纠偏指令"
                      aria-label="纠偏实例"
                    >
                      <Compass size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => onStop(ins.id)}
                      className="icon-btn shrink-0 rounded-control p-1 text-text-muted hover:text-state-error"
                      title="中止"
                      aria-label="中止实例"
                    >
                      <Square size={11} />
                    </button>
                  </>
                )}
                {ins.status === 'error' && (
                  <button
                    type="button"
                    onClick={() => onRetry(ins.agentId, ins.task)}
                    className="icon-btn shrink-0 rounded-control p-1 text-text-muted hover:text-accent"
                    title="重试"
                    aria-label="重试实例"
                  >
                    <RotateCw size={12} />
                  </button>
                )}
                {!isBusy && ins.status !== 'queued' && (
                  <>
                    <button
                      type="button"
                      onClick={() => setActiveActionRow(activeActionRow?.id === ins.id ? null : { id: ins.id, kind: 'resume' })}
                      className="icon-btn shrink-0 rounded-control p-1 text-text-muted hover:text-accent"
                      title="保留上下文原地唤醒续跑"
                      aria-label="唤醒续跑"
                    >
                      <Play size={12} />
                    </button>
                    <button
                      type="button"
                      onClick={() => ins.conversationId && onOpenConversation(ins.conversationId, ins.mode)}
                      className="icon-btn shrink-0 rounded-control p-1 text-text-muted hover:text-accent"
                      title="打开对应会话"
                      aria-label="打开对应会话"
                    >
                      <MessageSquare size={12} />
                    </button>
                  </>
                )}
              </div>

              {/* 内联中途纠偏 / 唤醒续跑输入条 */}
              {activeActionRow?.id === ins.id && (
                <div className="flex items-center gap-1.5 rounded-control border border-accent/35 bg-bg-surface px-2 py-1.5">
                  <input
                    value={steerMap[ins.id] || ''}
                    onChange={(e) => setSteerMap((prev) => ({ ...prev, [ins.id]: e.target.value }))}
                    onKeyDown={(e) => { if (e.key === 'Enter') void handleSteerOrResume(ins.id, activeActionRow.kind) }}
                    placeholder={activeActionRow.kind === 'steer' ? '输入实时纠偏指令（下轮生效，不杀实例）…' : '输入唤醒续跑指令（继承完整对话与 Worktree）…'}
                    className="min-w-0 flex-1 bg-transparent text-xs text-text-primary outline-none placeholder:text-text-muted"
                    autoFocus
                  />
                  <button
                    type="button"
                    onClick={() => void handleSteerOrResume(ins.id, activeActionRow.kind)}
                    className="flex items-center gap-1 rounded-control bg-accent px-2 py-1 text-caption font-medium text-white"
                  >
                    <Send size={10.5} />
                    {activeActionRow.kind === 'steer' ? '纠偏' : '续跑'}
                  </button>
                </div>
              )}

              {/* Git Worktree 沙箱分支操作条 */}
              {ins.worktree && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-control border border-border-subtle bg-bg-surface px-2.5 py-1.5">
                  <div className="flex min-w-0 items-center gap-1.5 text-caption text-text-secondary">
                    <GitBranch size={11} className="shrink-0 text-accent" />
                    <span className="truncate font-mono">{ins.worktree.branchName}</span>
                    {typeof ins.worktree.changedFiles === 'number' && (
                      <span className="text-text-muted">· {ins.worktree.changedFiles} 项变更</span>
                    )}
                    {ins.worktree.merged && <span className="text-state-success">· 已合并</span>}
                  </div>
                  {!isBusy && !ins.worktree.merged && (
                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleResolveWorktree(ins.id, 'discard')}
                        className="btn-ghost rounded-control px-2 py-0.5 text-caption"
                      >
                        丢弃沙箱
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleResolveWorktree(ins.id, 'merge')}
                        className="btn-liquid rounded-control px-2 py-0.5 text-caption font-medium"
                      >
                        合并到主分支
                      </button>
                    </div>
                  )}
                  {worktreeMsg[ins.id] && (
                    <p className={`w-full text-caption ${worktreeMsg[ins.id].ok ? 'text-state-success' : 'text-state-error'}`}>
                      {worktreeMsg[ins.id].text}
                    </p>
                  )}
                </div>
              )}

              {/* 交互式后台审批挂起条 — 直接在实例卡片上允许/拒绝，不再静默失败 */}
              {ins.status === 'awaiting_approval' && ins.pendingApproval && (
                <div className="flex items-center justify-between gap-2 rounded-control border border-state-warning/30 bg-state-warning/10 px-2.5 py-2">
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-state-warning">
                      请求执行敏感工具：{ins.pendingApproval.tool}
                    </div>
                    <div className="truncate font-mono text-caption text-text-secondary">
                      {ins.pendingApproval.summary}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onApprove(ins.id, ins.pendingApproval!.reqId, false)}
                      className="btn-ghost rounded-control px-2.5 py-1 text-caption font-medium"
                    >
                      拒绝
                    </button>
                    <button
                      type="button"
                      onClick={() => onApprove(ins.id, ins.pendingApproval!.reqId, true)}
                      className="btn-ghost rounded-control border border-accent/40 px-2.5 py-1 text-caption font-medium text-accent"
                    >
                      允许一次
                    </button>
                    <button
                      type="button"
                      onClick={() => void window.api.agentSystem.approveInstance(ins.id, ins.pendingApproval!.reqId, true, true)}
                      className="btn-liquid rounded-control px-2.5 py-1 text-caption font-medium"
                      title="放行本次，且该实例后续操作全程免打扰"
                    >
                      信任本实例
                    </button>
                  </div>
                </div>
              )}
            </div>
          )
        })
      )}
    </div>
  )
}
