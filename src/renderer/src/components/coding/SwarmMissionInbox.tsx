import { useCallback, useEffect, useState } from 'react'
import {
  Users, Loader2, ShieldAlert, CheckCircle2, XCircle, Compass,
  RotateCw, MessageSquare, Layers, Send, ChevronDown,
} from 'lucide-react'
import type { AgentInstance } from '@shared/agent-definition'
import { useStore } from '@renderer/store/useStore'

interface WideRunBrief {
  id: string
  title: string
  status: 'running' | 'completed' | 'error' | 'stopped'
  concurrency: number
  totalTokens: number
  items: Array<{ index: number; label: string; status: 'queued' | 'running' | 'completed' | 'error' }>
}

/**
 * SwarmMissionInbox — L2 右侧栏常驻「Swarm Mission Control 收件箱」
 *
 * 按 2026 Mission Control 最佳实践三段置顶展示（无活跃任务时自动折叠保持界面清爽）：
 * 1. 🔴 待你审批（置顶一键放行/拒绝，绝不错过任何卡住的子 Agent）
 * 2. ⚡ 运行中 & 百路宽域热力条（实时动作流 + 内联中途纠偏）
 * 3. ✅ 近期完成（一键跳转独立会话查看全貌，或原地唤醒续跑）
 */
export function SwarmMissionInbox(): React.ReactElement | null {
  const selectConversation = useStore((s) => s.selectConversation)
  const [instances, setInstances] = useState<AgentInstance[]>([])
  const [wideRuns, setWideRuns] = useState<WideRunBrief[]>([])
  const [activityMap, setActivityMap] = useState<Record<string, string>>({})
  const [open, setOpen] = useState(true)
  const [inputTarget, setInputTarget] = useState<{ id: string; mode: 'steer' | 'resume' } | null>(null)
  const [inputVal, setInputVal] = useState('')

  const load = useCallback(async () => {
    try {
      const [insRes, wideRes] = await Promise.all([
        window.api.agentSystem.listInstances(),
        window.api.agentSystem.listWideSwarms(),
      ])
      if (insRes.success) setInstances(insRes.instances)
      if (wideRes.success) setWideRuns(wideRes.runs.slice(0, 3))
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    void load()
    const off1 = window.api.agentSystem.onInstancesUpdated(() => { void load() })
    const off2 = window.api.agentSystem.onWideSwarmUpdated(() => { void load() })
    const off3 = window.api.agentSystem.onInstanceActivity((ev) => {
      setActivityMap((prev) => ({ ...prev, [ev.instanceId]: ev.activity }))
    })
    return () => { off1(); off2(); off3() }
  }, [load])

  const awaiting = instances.filter((i) => i.status === 'awaiting_approval')
  const running = instances.filter((i) => i.status === 'running' || i.status === 'queued')
  const recentDone = instances.filter((i) => i.status === 'completed' || i.status === 'error').slice(0, 4)

  if (awaiting.length === 0 && running.length === 0 && recentDone.length === 0 && wideRuns.length === 0) {
    return null
  }

  const handleOpenConv = (ins: AgentInstance): void => {
    if (!ins.conversationId) return
    if (ins.mode && useStore.getState().currentMode !== ins.mode) {
      useStore.getState().setMode(ins.mode)
    }
    selectConversation(ins.conversationId)
  }

  const submitInput = async (): Promise<void> => {
    if (!inputTarget || !inputVal.trim()) return
    const msg = inputVal.trim()
    setInputVal('')
    if (inputTarget.mode === 'steer') {
      await window.api.agentSystem.steerInstance(inputTarget.id, msg)
    } else {
      await window.api.agentSystem.resumeInstance(inputTarget.id, msg)
    }
    setInputTarget(null)
    void load()
  }

  const activeCount = awaiting.length + running.length + wideRuns.filter((w) => w.status === 'running').length

  return (
    <section className="mt-2.5 overflow-hidden rounded-panel border border-border-subtle bg-bg-surface-soft">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-1.5 px-2.5 py-2 text-left transition-colors hover:bg-bg-hover"
      >
        <Users size={13} className="shrink-0 text-accent" />
        <span className="shrink-0 whitespace-nowrap text-xs font-medium text-text-secondary">Swarm 收件箱</span>
        {activeCount > 0 && (
          <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-accent/15 px-1.5 py-0.5 font-mono text-[10px] text-accent">
            <Loader2 size={9} className="shrink-0 animate-spin" /> {activeCount} 活跃
          </span>
        )}
        {awaiting.length > 0 && (
          <span className="shrink-0 whitespace-nowrap rounded-full bg-state-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-state-warning">
            待审 {awaiting.length}
          </span>
        )}
        <ChevronDown size={12.5} className={`ml-auto shrink-0 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="space-y-2 border-t border-border-subtle-soft px-2.5 py-2">
          {/* 1. 待审批（最高优先级置顶 + 批量放行/信任本轮） */}
          {awaiting.length >= 2 && (
            <div className="flex items-center gap-1.5 rounded-card border border-state-warning/35 bg-state-warning/12 px-2 py-1.5">
              <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-state-warning">
                {awaiting.length} 项待审批
              </span>
              <button
                type="button"
                onClick={() => void window.api.agentSystem.approveAllInstances(true, false)}
                className="shrink-0 whitespace-nowrap rounded-control border border-accent/40 bg-bg-surface px-2 py-0.5 text-[10.5px] font-medium text-accent hover:bg-accent/10"
              >
                全部允许
              </button>
              <button
                type="button"
                onClick={() => void window.api.agentSystem.approveAllInstances(true, true)}
                className="shrink-0 whitespace-nowrap rounded-control bg-accent px-2 py-0.5 text-[10.5px] font-medium text-white"
                title="放行当前所有待审批项，且本轮运行中子 Agent 后续操作不再弹窗询问"
              >
                本轮免问
              </button>
            </div>
          )}
          {awaiting.map((ins) => (
            <div key={ins.id} className="rounded-card border border-state-warning/35 bg-state-warning/10 p-2 text-caption">
              <div className="flex items-center gap-1.5 font-semibold text-state-warning">
                <ShieldAlert size={12} className="shrink-0" />
                <span className="truncate">{ins.agentName} · 请求审批</span>
              </div>
              {ins.pendingApproval && (
                <>
                  <p className="mt-0.5 truncate font-mono text-[11px] text-text-secondary" title={ins.pendingApproval.summary}>
                    {ins.pendingApproval.tool}: {ins.pendingApproval.summary}
                  </p>
                  <div className="mt-1.5 flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => void window.api.agentSystem.approveInstance(ins.id, ins.pendingApproval!.reqId, false)}
                      className="btn-ghost shrink-0 whitespace-nowrap rounded-control border border-border px-2 py-0.5 text-[11px]"
                    >
                      拒绝
                    </button>
                    <button
                      type="button"
                      onClick={() => void window.api.agentSystem.approveInstance(ins.id, ins.pendingApproval!.reqId, true, false)}
                      className="flex-1 whitespace-nowrap rounded-control border border-accent/40 bg-bg-surface py-0.5 text-[11px] font-medium text-accent hover:bg-accent/10"
                    >
                      允许一次
                    </button>
                    <button
                      type="button"
                      onClick={() => void window.api.agentSystem.approveInstance(ins.id, ins.pendingApproval!.reqId, true, true)}
                      className="flex-1 whitespace-nowrap rounded-control bg-accent py-0.5 text-[11px] font-medium text-white"
                      title="放行本次，且该子 Agent 本次任务后续操作不再询问"
                    >
                      信任本实例
                    </button>
                  </div>
                </>
              )}
            </div>
          ))}

          {/* 2. 百路宽域集群紧凑热力条 */}
          {wideRuns.map((wr) => {
            const ok = wr.items.filter((x) => x.status === 'completed').length
            const fail = wr.items.filter((x) => x.status === 'error').length
            return (
              <div key={wr.id} className="rounded-card border border-border-subtle bg-bg-surface p-2 text-caption">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="flex min-w-0 items-center gap-1 font-medium text-text-primary">
                    <Layers size={11} className="shrink-0 text-accent" />
                    <span className="truncate">{wr.title}</span>
                  </span>
                  <span className="shrink-0 font-mono text-[10px] text-text-muted">{ok}/{wr.items.length}</span>
                </div>
                <div className="mt-1.5 flex flex-wrap gap-0.5">
                  {wr.items.slice(0, 60).map((it) => (
                    <span
                      key={it.index}
                      title={`${it.label} (${it.status})`}
                      className={`h-2 w-2 rounded-[2px] ${
                        it.status === 'completed' ? 'bg-emerald-500/80'
                          : it.status === 'running' ? 'bg-accent animate-pulse'
                            : it.status === 'error' ? 'bg-rose-500'
                              : 'bg-border'
                      }`}
                    />
                  ))}
                </div>
                {wr.status !== 'running' && fail > 0 && (
                  <button
                    type="button"
                    onClick={() => void window.api.agentSystem.retryWideSwarm(wr.id)}
                    className="mt-1.5 text-[10px] text-accent hover:underline"
                  >
                    🔁 精准重试 {fail} 个失败项
                  </button>
                )}
              </div>
            )
          })}

          {/* 3. 运行中实例（支持一键中途纠偏） */}
          {running.map((ins) => (
            <div key={ins.id} className="rounded-card border border-accent/25 bg-accent/5 p-2 text-caption">
              <div className="flex items-center gap-1.5">
                <Loader2 size={11} className="shrink-0 animate-spin text-accent" />
                <span className="truncate font-medium text-text-primary">{ins.agentName}</span>
                {ins.rolePreset && (
                  <span className="rounded bg-bg-surface px-1 text-[10px] text-accent">{ins.rolePreset}</span>
                )}
                <button
                  type="button"
                  onClick={() => setInputTarget(inputTarget?.id === ins.id ? null : { id: ins.id, mode: 'steer' })}
                  className="ml-auto rounded p-0.5 text-text-muted hover:text-accent"
                  title="发送中途纠偏指令"
                >
                  <Compass size={11} />
                </button>
                <button
                  type="button"
                  onClick={() => handleOpenConv(ins)}
                  className="rounded p-0.5 text-text-muted hover:text-accent"
                  title="查看完整会话"
                >
                  <MessageSquare size={11} />
                </button>
              </div>
              <p className="mt-0.5 truncate font-mono text-[10px] text-accent">
                {activityMap[ins.id] || ins.activity || ins.task}
              </p>
            </div>
          ))}

          {/* 4. 近期完成（支持跳转详情或原地唤醒续跑） */}
          {recentDone.map((ins) => (
            <div key={ins.id} className="group flex items-center gap-1.5 rounded-card border border-border-subtle bg-bg-surface px-2 py-1.5 text-caption">
              {ins.status === 'completed'
                ? <CheckCircle2 size={11} className="shrink-0 text-state-success" />
                : <XCircle size={11} className="shrink-0 text-state-error" />}
              <button
                type="button"
                onClick={() => handleOpenConv(ins)}
                className="min-w-0 flex-1 truncate text-left text-text-secondary hover:text-accent"
                title={ins.task}
              >
                {ins.agentName} · {ins.task}
              </button>
              <button
                type="button"
                onClick={() => setInputTarget(inputTarget?.id === ins.id ? null : { id: ins.id, mode: 'resume' })}
                className="shrink-0 rounded p-0.5 text-text-muted opacity-0 transition-opacity hover:text-accent group-hover:opacity-100"
                title="原地唤醒续跑"
              >
                <RotateCw size={11} />
              </button>
            </div>
          ))}

          {/* 内联纠偏 / 唤醒续跑输入条 */}
          {inputTarget && (
            <div className="flex items-center gap-1 rounded-control border border-accent/35 bg-bg-surface p-1">
              <input
                value={inputVal}
                onChange={(e) => setInputVal(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void submitInput() }}
                placeholder={inputTarget.mode === 'steer' ? '发送实时纠偏指令…' : '输入唤醒续跑指令…'}
                className="min-w-0 flex-1 bg-transparent px-1.5 py-0.5 text-xs text-text-primary outline-none placeholder:text-text-muted"
                autoFocus
              />
              <button
                type="button"
                onClick={() => void submitInput()}
                className="rounded-control bg-accent p-1 text-white"
                title="发送"
              >
                <Send size={10.5} />
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
