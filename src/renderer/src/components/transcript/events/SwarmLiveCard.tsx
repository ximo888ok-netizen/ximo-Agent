import { memo, useEffect, useMemo, useState, useCallback } from 'react'
import {
  Loader2, CheckCircle2, XCircle, GitBranch, Layers, Compass, RotateCw,
  MessageSquare, Square, Scale, Sparkles, ChevronDown, Send,
} from 'lucide-react'
import type { ToolItem } from '@renderer/lib/transcriptTypes'
import type { AgentInstance, AgentTeamRun } from '@shared/agent-definition'
import { useStore } from '@renderer/store/useStore'

interface WideRun {
  id: string
  title: string
  model: string
  concurrency: number
  status: 'running' | 'completed' | 'error' | 'stopped'
  startedAt: number
  finishedAt?: number
  totalTokens: number
  summaryMarkdown?: string
  items: Array<{
    index: number
    label: string
    status: 'queued' | 'running' | 'completed' | 'error'
    tokens?: number
    output?: string
    error?: string
  }>
}

function safeParseArgs(raw: string): Record<string, unknown> {
  try {
    const p = JSON.parse(raw)
    return p && typeof p === 'object' ? (p as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function extractId(text: string | undefined, prefix: string): string | null {
  if (!text) return null
  const re = new RegExp(`\\b(${prefix}_[a-z0-9_]+)\\b`, 'i')
  return text.match(re)?.[1] ?? null
}

/**
 * SwarmLiveCard — L1 主对话框内联活体 Swarm 进度卡（Swarm v3.5）
 *
 * 自动识别 background_agent 动作并呈现最匹配的实时可视化视图：
 * - `wide_swarm` → 百路热力矩阵格（点击任意格子直看该子任务完整输出）+ 实时进度条 + 失败项单点重试
 * - `team`       → 多 Agent 编排进度条（流水线 / 并行 / DAG 依赖 / Best-of-N 异构裁判终稿）
 * - `dispatch`   → 单兵子 Agent 活体卡（角色档位 + 实时工具动作流 + Worktree 状态 + 中途纠偏/跳会话）
 */
export const SwarmLiveCard = memo(function SwarmLiveCard({ item }: { item: ToolItem }): React.ReactElement {
  const args = useMemo(() => safeParseArgs(item.args), [item.args])
  const action = String(args.action || 'dispatch')
  const selectConversation = useStore((s) => s.selectConversation)

  const [wideRun, setWideRun] = useState<WideRun | null>(null)
  const [teamRun, setTeamRun] = useState<AgentTeamRun | null>(null)
  const [instance, setInstance] = useState<AgentInstance | null>(null)
  const [liveActivity, setLiveActivity] = useState<string>('')
  const [selectedTileIdx, setSelectedTileIdx] = useState<number | null>(null)
  const [showSteer, setShowSteer] = useState(false)
  const [steerInput, setSteerInput] = useState('')
  const [showDetails, setShowDetails] = useState(false)

  const targetWideId = useMemo(() => extractId(item.output, 'wide'), [item.output])
  const targetTeamId = useMemo(() => extractId(item.output, 'team'), [item.output])
  const targetInsId = useMemo(() => extractId(item.output, 'ins'), [item.output])

  const refresh = useCallback(async () => {
    try {
      if (action === 'wide_swarm' || targetWideId) {
        const res = await window.api.agentSystem.listWideSwarms()
        if (res.success && res.runs.length > 0) {
          const hit = (targetWideId ? res.runs.find((r) => r.id === targetWideId) : null)
            ?? (typeof args.title === 'string' ? res.runs.find((r) => r.title === args.title) : null)
            ?? res.runs[0]
          if (hit) setWideRun(hit)
        }
      } else if (action === 'team' || targetTeamId) {
        const res = await window.api.agentSystem.listTeamRuns()
        if (res.success && res.runs.length > 0) {
          const hit = (targetTeamId ? res.runs.find((r) => r.id === targetTeamId) : null)
            ?? (typeof args.title === 'string' ? res.runs.find((r) => r.title === args.title) : null)
            ?? res.runs[0]
          if (hit) setTeamRun(hit)
        }
      } else if (action === 'dispatch' || targetInsId) {
        const res = await window.api.agentSystem.listInstances()
        if (res.success && res.instances.length > 0) {
          const hit = (targetInsId ? res.instances.find((i) => i.id === targetInsId) : null)
            ?? (typeof args.task === 'string' ? res.instances.find((i) => i.task === args.task) : null)
            ?? res.instances[0]
          if (hit) setInstance(hit)
        }
      }
    } catch { /* ignore */ }
  }, [action, targetWideId, targetTeamId, targetInsId, args.title, args.task])

  const isWideCard = action === 'wide_swarm' || Boolean(targetWideId)
  const isTeamCard = action === 'team' || Boolean(targetTeamId)
  const isDispatchCard = action === 'dispatch' || Boolean(targetInsId)

  // 仅在卡片处于运行/调用中时订阅对应 IPC 频道，已终结的历史卡片自动退订，杜绝长对话 IPC 风暴
  const needsLiveSub =
    item.status === 'running'
    || (isWideCard && (!wideRun || wideRun.status === 'running'))
    || (isTeamCard && (!teamRun || teamRun.status === 'running'))
    || (isDispatchCard && (!instance || instance.status === 'running' || instance.status === 'queued' || instance.status === 'awaiting_approval'))

  useEffect(() => {
    void refresh()
  }, [refresh])

  useEffect(() => {
    if (!needsLiveSub) return
    const unsubs: Array<() => void> = []
    if (isWideCard) {
      unsubs.push(window.api.agentSystem.onWideSwarmUpdated(() => { void refresh() }))
    } else if (isTeamCard || isDispatchCard) {
      unsubs.push(window.api.agentSystem.onInstancesUpdated(() => { void refresh() }))
    }
    if (isDispatchCard && instance?.id) {
      const targetId = instance.id
      unsubs.push(window.api.agentSystem.onInstanceActivity((ev) => {
        if (ev.instanceId === targetId) setLiveActivity(ev.activity)
      }))
    }
    return () => { unsubs.forEach((fn) => fn()) }
  }, [needsLiveSub, isWideCard, isTeamCard, isDispatchCard, instance?.id, refresh])

  const openConv = (convId?: string, mode?: 'office' | 'coding' | 'design'): void => {
    if (!convId) return
    if (mode && useStore.getState().currentMode !== mode) useStore.getState().setMode(mode)
    selectConversation(convId)
  }

  // ── 1. 百路宽域热力网格视图（WideSwarm） ──
  if (action === 'wide_swarm' && wideRun) {
    const total = wideRun.items.length
    const okCount = wideRun.items.filter((i) => i.status === 'completed').length
    const failCount = wideRun.items.filter((i) => i.status === 'error').length
    const runCount = wideRun.items.filter((i) => i.status === 'running').length
    const pct = total > 0 ? Math.round(((okCount + failCount) / total) * 100) : 0
    const activeTile = selectedTileIdx !== null ? wideRun.items[selectedTileIdx] : null

    return (
      <div className="my-1.5 overflow-hidden rounded-panel border border-border-subtle bg-bg-surface-soft">
        <div className="flex items-center justify-between gap-2 border-b border-border-subtle-soft px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            {wideRun.status === 'running'
              ? <Loader2 size={13} className="shrink-0 animate-spin text-accent" />
              : <Layers size={13} className="shrink-0 text-accent" />}
            <span className="truncate text-xs font-semibold text-text-primary">{wideRun.title}</span>
            <span className="shrink-0 rounded-control bg-accent/12 px-1.5 py-0.5 font-mono text-[10px] text-accent">
              {total} 路 · 并发 {wideRun.concurrency}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums text-text-muted">
            <span>{okCount}/{total} ({pct}%)</span>
            {wideRun.totalTokens > 0 && <span>{(wideRun.totalTokens / 1000).toFixed(1)}k tok</span>}
            {wideRun.status === 'running' && (
              <button
                type="button"
                onClick={() => void window.api.agentSystem.stopWideSwarm(wideRun.id)}
                className="icon-btn rounded p-0.5 text-state-error"
                title="中止宽域集群"
              >
                <Square size={11} />
              </button>
            )}
            {wideRun.status !== 'running' && failCount > 0 && (
              <button
                type="button"
                onClick={() => {
                  void window.api.agentSystem.retryWideSwarm(wideRun.id).then(() => { void refresh() })
                }}
                className="flex items-center gap-1 rounded-control bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent hover:bg-accent/25"
              >
                <RotateCw size={10} /> 重试 {failCount} 项
              </button>
            )}
          </div>
        </div>

        {/* 进度条 */}
        <div className="h-1 w-full bg-bg-surface">
          <div className="h-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
        </div>

        {/* 百路热力矩阵格（每格 = 1 个轻量子 Agent，点击直看详情） */}
        <div className="px-3 py-2.5">
          <div className="flex flex-wrap gap-1">
            {wideRun.items.map((tile) => {
              const bg = tile.status === 'completed'
                ? 'bg-emerald-500/80 hover:bg-emerald-400'
                : tile.status === 'running'
                  ? 'bg-accent animate-pulse'
                  : tile.status === 'error'
                    ? 'bg-rose-500/85 hover:bg-rose-400'
                    : 'bg-border hover:bg-border-hover'
              const isSelected = selectedTileIdx === tile.index
              return (
                <button
                  key={tile.index}
                  type="button"
                  onClick={() => setSelectedTileIdx(isSelected ? null : tile.index)}
                  title={`#${tile.index + 1} ${tile.label} · ${tile.status}`}
                  className={`h-3.5 w-3.5 rounded-[3px] transition-transform ${bg} ${isSelected ? 'ring-2 ring-text-primary scale-110' : ''}`}
                />
              )
            })}
          </div>
          <div className="mt-1.5 flex items-center gap-3 text-[10px] text-text-muted">
            <span>● 完成 {okCount}</span>
            {runCount > 0 && <span className="text-accent">● 运行中 {runCount}</span>}
            {failCount > 0 && <span className="text-state-error">● 失败 {failCount}</span>}
            <span className="ml-auto">点击任意格子查看单条子任务产出</span>
          </div>

          {activeTile && (
            <div className="mt-2 rounded-card border border-border-subtle bg-bg-surface p-2.5 text-xs">
              <div className="flex items-center justify-between gap-2 font-medium text-text-primary">
                <span>#{activeTile.index + 1} · {activeTile.label}</span>
                <span className="font-mono text-[10px] text-text-muted">{activeTile.status}</span>
              </div>
              <p className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap text-caption leading-relaxed text-text-secondary">
                {activeTile.output || activeTile.error || '等待执行…'}
              </p>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ── 2. 团队编排活体视图（Pipeline / Parallel / DAG / Best-of-N） ──
  if (action === 'team' && teamRun) {
    const done = teamRun.steps.filter((s) => s.status === 'completed').length
    const stratLabel = teamRun.strategy === 'dag'
      ? 'DAG 依赖图'
      : teamRun.strategy === 'best_of_n'
        ? 'Best-of-N 异构裁判'
        : teamRun.strategy === 'parallel'
          ? '并行汇聚'
          : '流水线'

    return (
      <div className="my-1.5 overflow-hidden rounded-panel border border-border-subtle bg-bg-surface-soft">
        <div className="flex items-center justify-between gap-2 border-b border-border-subtle-soft px-3 py-2">
          <div className="flex min-w-0 items-center gap-2">
            {teamRun.status === 'running'
              ? <Loader2 size={13} className="shrink-0 animate-spin text-accent" />
              : <GitBranch size={13} className="shrink-0 text-accent" />}
            <span className="truncate text-xs font-semibold text-text-primary">{teamRun.title}</span>
            <span className="shrink-0 rounded-control bg-accent/12 px-1.5 py-0.5 text-[10px] text-accent">{stratLabel}</span>
          </div>
          <span className="shrink-0 font-mono text-[11px] text-text-muted">{done}/{teamRun.steps.length}</span>
        </div>

        <div className="space-y-1.5 px-3 py-2">
          {teamRun.steps.map((step, idx) => (
            <div key={step.id} className="flex items-center gap-2 rounded-card border border-border-subtle bg-bg-surface px-2.5 py-1.5 text-caption">
              {step.status === 'running'
                ? <Loader2 size={11.5} className="shrink-0 animate-spin text-accent" />
                : step.status === 'completed'
                  ? <CheckCircle2 size={11.5} className="shrink-0 text-state-success" />
                  : step.status === 'error'
                    ? <XCircle size={11.5} className="shrink-0 text-state-error" />
                    : <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-border" />}
              <span className="shrink-0 font-mono text-[10px] text-text-muted">{idx + 1}.</span>
              <span className="shrink-0 font-medium text-text-primary">{step.agentName || step.agentId}</span>
              {step.dependsOn && step.dependsOn.length > 0 && (
                <span className="shrink-0 rounded bg-bg-surface-soft px-1 font-mono text-[10px] text-text-muted">
                  ← {step.dependsOn.join(',')}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-text-secondary">{step.resultPreview || step.error || step.task}</span>
            </div>
          ))}

          {teamRun.synthesizedVerdict && (
            <div className="rounded-card border border-accent/25 bg-accent/6 p-2.5">
              <button
                type="button"
                onClick={() => setShowDetails((v) => !v)}
                className="flex w-full items-center gap-1.5 text-left text-xs font-semibold text-accent"
              >
                <Scale size={12} />
                <span>异构裁判综合裁决（DeepSeek-V4-Pro max）</span>
                <ChevronDown size={12} className={`ml-auto transition-transform ${showDetails ? 'rotate-180' : ''}`} />
              </button>
              <p className={`mt-1 whitespace-pre-wrap text-caption leading-relaxed text-text-secondary ${showDetails ? '' : 'line-clamp-4'}`}>
                {teamRun.synthesizedVerdict}
              </p>
            </div>
          )}
        </div>
      </div>
    )
  }

  // ── 3. 单兵动态子 Agent 活体卡（dispatch） ──
  if (action === 'dispatch' && instance) {
    const busy = instance.status === 'running' || instance.status === 'awaiting_approval'
    const act = liveActivity || instance.activity
    return (
      <div className="my-1.5 overflow-hidden rounded-panel border border-border-subtle bg-bg-surface-soft px-3 py-2">
        <div className="flex items-center gap-2">
          {busy
            ? <Loader2 size={13} className="shrink-0 animate-spin text-accent" />
            : instance.status === 'completed'
              ? <CheckCircle2 size={13} className="shrink-0 text-state-success" />
              : <XCircle size={13} className="shrink-0 text-state-error" />}
          <span className="text-xs font-semibold text-text-primary">{instance.agentName}</span>
          {instance.rolePreset && (
            <span className="rounded-control bg-accent/12 px-1.5 py-0.5 text-[10px] text-accent">{instance.rolePreset}</span>
          )}
          <span className="min-w-0 flex-1 truncate text-caption text-text-secondary">{instance.task}</span>
          {busy && (
            <button
              type="button"
              onClick={() => setShowSteer((v) => !v)}
              className="flex shrink-0 items-center gap-1 rounded-control border border-border-subtle bg-bg-surface px-1.5 py-0.5 text-[10px] text-text-secondary hover:text-accent"
              title="向运行中的子 Agent 发送实时纠偏指令"
            >
              <Compass size={10} /> 纠偏
            </button>
          )}
          <button
            type="button"
            onClick={() => openConv(instance.conversationId, instance.mode)}
            className="flex shrink-0 items-center gap-1 rounded-control border border-border-subtle bg-bg-surface px-1.5 py-0.5 text-[10px] text-accent hover:bg-accent/10"
          >
            <MessageSquare size={10} /> 看详情
          </button>
        </div>

        {busy && act && (
          <p className="mt-1 truncate font-mono text-[11px] text-accent">{act}</p>
        )}
        {instance.worktree && (
          <p className="mt-1 font-mono text-[10px] text-text-muted">
            🌿 {instance.worktree.branchName} · {instance.worktree.changedFiles ?? 0} 项改动
          </p>
        )}
        {showSteer && busy && (
          <div className="mt-2 flex items-center gap-1.5">
            <input
              value={steerInput}
              onChange={(e) => setSteerInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && steerInput.trim()) {
                  void window.api.agentSystem.steerInstance(instance.id, steerInput.trim())
                  setSteerInput('')
                  setShowSteer(false)
                }
              }}
              placeholder="输入中途纠偏指令，回车实时下发…"
              className="flex-1 rounded-control border border-border bg-bg-surface px-2 py-1 text-xs text-text-primary focus-ring"
              autoFocus
            />
            <button
              type="button"
              onClick={() => {
                if (!steerInput.trim()) return
                void window.api.agentSystem.steerInstance(instance.id, steerInput.trim())
                setSteerInput('')
                setShowSteer(false)
              }}
              className="rounded-control bg-accent px-2 py-1 text-caption text-white"
            >
              <Send size={11} />
            </button>
          </div>
        )}
      </div>
    )
  }

  // 兜底轻量渲染（list / status / steer / resume 等短调用）
  return (
    <div className="my-1 rounded-card border border-border-subtle bg-bg-surface-soft px-3 py-1.5 text-caption">
      <div className="flex items-center gap-1.5 text-text-secondary">
        <Sparkles size={11.5} className="text-accent" />
        <span className="font-medium">Swarm · {action}</span>
        <span className="ml-auto font-mono text-[10px] text-text-muted">{item.status}</span>
      </div>
      {item.output && (
        <p className="mt-1 line-clamp-3 whitespace-pre-wrap text-text-muted">{item.output}</p>
      )}
    </div>
  )
})
