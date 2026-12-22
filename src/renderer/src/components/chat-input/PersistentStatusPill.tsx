import { useEffect, useState } from 'react'
import { Infinity as InfinityIcon, Square } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'

function formatElapsed(sec: number): string {
  if (sec < 60) return `${sec}秒`
  const m = Math.floor(sec / 60)
  const s = sec % 60
  return s > 0 ? `${m}分${s}秒` : `${m}分`
}

/**
 * 输入框上方居中悬浮的 Codex 风格「∞ 处理中 X秒」持续模式状态胶囊
 */
export function PersistentStatusPill(): React.ReactElement | null {
  const isStreaming = useStore((s) => s.isStreaming)
  const persistentEnabled = useStore((s) => Boolean(s.settings?.persistentMode))
  const persistentState = useStore((s) => s.streamingPersistentState)
  const cancelStream = useStore((s) => s.cancelStream)
  const [elapsedSec, setElapsedSec] = useState(0)

  const active = isStreaming && (persistentEnabled || Boolean(persistentState))
  const startedAt = persistentState?.startedAt ?? 0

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

  const label = persistentState?.label || '处理中'

  return (
    <div className="mb-2.5 flex justify-center animate-fade-in">
      <div className="status-capsule inline-flex items-center gap-2.5 rounded-full py-1.5 pl-2 pr-2.5 text-[12.5px]">
        <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-accent/12 text-accent">
          <InfinityIcon size={13.5} strokeWidth={2.2} className="animate-pulse" />
        </span>
        <span className="font-semibold tracking-tight text-text-primary">{label}</span>
        <span className="h-3 w-px bg-border-subtle" aria-hidden="true" />
        <span className="font-mono text-xs font-medium tabular-nums text-text-secondary">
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
