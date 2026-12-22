import { useEffect, useState } from 'react'
import {
  Infinity as InfinityIcon,
  Square,
  ShieldCheck,
  Wrench,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
} from 'lucide-react'
import { useStore } from '@renderer/store/useStore'

function formatElapsed(sec: number): string {
  if (sec < 60) return `${sec}秒`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return s > 0 ? `${m}分${s}秒` : `${m}分`
}

/**
 * 输入框上方居中悬浮的 Codex 极致版持续模式实时状态胶囊：
 * - 动态切换阶段语义图标（推进中 / 自主复核 / 确定性钩子校验 / 自愈修复 / 活体续跑）
 * - 紧凑呈现真实证据遥测（轮次、TODO 完成度、已校验/待校验徽标、已运行时长）
 * - 点击右侧停止按钮立即优雅休眠（停止消耗 Token 额度）
 */
export function PersistentStatusPill(): React.ReactElement | null {
  const activeStream = useStore((s) => (s.currentConversationId ? s.activeStreams[s.currentConversationId] : undefined))
  const persistentEnabled = useStore((s) => Boolean(s.settings?.persistentMode))
  const persistentState = activeStream?.persistentState ?? null
  const cancelStream = useStore((s) => s.cancelStream)
  const [elapsedSec, setElapsedSec] = useState(0)

  const active = Boolean(activeStream) && (persistentEnabled || Boolean(persistentState))
  const startedAt = persistentState?.startedAt ?? activeStream?.startedAt ?? 0

  useEffect(() => {
    if (!active) {
      setElapsedSec(0)
      return
    }
    const base = startedAt || Date.now()
    const update = (): void => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - base) / 1000)))
    }
    update()
    const timer = setInterval(update, 1000)
    return () => clearInterval(timer)
  }, [active, startedAt])

  if (!active) return null

  const phase = persistentState?.phase ?? 'working'
  const label = persistentState?.label || '自主推进中'
  const round = persistentState?.round ?? 0
  const editedFilesCount = persistentState?.editedFilesCount ?? 0
  const verifiedCount = persistentState?.verifiedCount ?? 0
  const dirtyEdits = Boolean(persistentState?.dirtyEdits)
  const todoDone = persistentState?.todoDone ?? 0
  const todoTotal = persistentState?.todoTotal ?? 0

  const renderPhaseIcon = (): React.ReactElement => {
    switch (phase) {
      case 'verifying':
      case 'hook_check':
        return <ShieldCheck size={13} strokeWidth={2.2} className="animate-pulse" />
      case 'fixing':
        return <Wrench size={12.5} strokeWidth={2.2} />
      case 'recovering':
      case 'continuing':
        return <RefreshCw size={12.5} strokeWidth={2.2} className="animate-spin" />
      case 'resting':
        return <CheckCircle2 size={13} strokeWidth={2.2} />
      default:
        return <InfinityIcon size={13.5} strokeWidth={2.2} className="animate-pulse" />
    }
  }

  const iconToneClass =
    phase === 'fixing' || phase === 'recovering'
      ? 'bg-state-warning/14 text-state-warning'
      : phase === 'resting'
        ? 'bg-state-success/14 text-state-success'
        : 'bg-accent/12 text-accent'

  const tooltipLines = [
    `持续模式 · ${label}`,
    round > 0 ? `当前轮次：第 ${round} 轮` : '',
    editedFilesCount > 0 ? `已改动文件：${editedFilesCount} 个${dirtyEdits ? '（待重新校验）' : '（已校验）'}` : '',
    verifiedCount > 0 ? `已通过真实校验：${verifiedCount} 次` : '',
    todoTotal > 0 ? `任务进度：${todoDone}/${todoTotal}` : '',
  ].filter(Boolean).join('\n')

  return (
    <div className="mb-2.5 flex justify-center animate-fade-in">
      <div
        className="status-capsule inline-flex items-center gap-2 rounded-full py-1.5 pl-2 pr-2.5 text-[12px]"
        title={tooltipLines}
      >
        <span className={`inline-flex h-5 w-5 items-center justify-center rounded-full ${iconToneClass}`}>
          {renderPhaseIcon()}
        </span>

        <span className="font-semibold tracking-tight text-text-primary">{label}</span>

        {todoTotal > 0 && (
          <span className="rounded-full border border-border-subtle bg-bg-surface-soft px-1.5 py-0.5 font-mono text-[10.5px] tabular-nums text-text-secondary">
            {todoDone}/{todoTotal}
          </span>
        )}

        {editedFilesCount > 0 && (
          dirtyEdits ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-state-warning/30 bg-state-warning/10 px-1.5 py-0.5 text-[10.5px] font-medium text-state-warning">
              <AlertCircle size={10.5} />
              <span>待校验</span>
            </span>
          ) : verifiedCount > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full border border-state-success/30 bg-state-success/10 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-state-success">
              <CheckCircle2 size={10.5} />
              <span>{verifiedCount}</span>
            </span>
          ) : null
        )}

        {round > 1 && (
          <span className="font-mono text-[10.5px] tabular-nums text-text-muted">R{round}</span>
        )}

        <span className="h-3 w-px bg-border-subtle" aria-hidden="true" />

        <span className="font-mono text-[11.5px] font-medium tabular-nums text-text-secondary">
          {formatElapsed(elapsedSec)}
        </span>

        <button
          type="button"
          onClick={() => void cancelStream()}
          title="暂停并休眠持续模式（停止消耗额度）"
          aria-label="停止持续模式"
          className="ml-0.5 inline-flex h-5 w-5 items-center justify-center rounded-full border border-border-subtle bg-bg-surface-soft text-text-muted transition-colors hover:border-state-error/35 hover:bg-state-error/12 hover:text-state-error active:scale-95"
        >
          <Square size={8.5} fill="currentColor" />
        </button>
      </div>
    </div>
  )
}
