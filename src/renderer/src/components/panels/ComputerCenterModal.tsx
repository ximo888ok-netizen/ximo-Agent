import { X, History, Cpu } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { ComputerHistoryView } from './ComputerCenter/ComputerHistoryView'
import { ComputerControlView } from './ComputerCenter/ComputerControlView'

/** 电脑历史记录与本机电脑操控统一中心 */
export function ComputerCenterModal(): React.ReactElement | null {
  const show = useStore((s) => s.showComputerCenter)
  const tab = useStore((s) => s.computerCenterTab)
  const setShow = useStore((s) => s.setShowComputerCenter)
  const setTab = useStore((s) => s.setComputerCenterTab)

  if (!show) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[6px] animate-fade-in"
      onClick={() => setShow(false)}
    >
      <div
        className="glass-panel flex h-[78vh] w-[720px] max-w-[94vw] flex-col overflow-hidden animate-fade-scale"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 顶部轻量切换栏 */}
        <div className="flex items-center justify-between border-b border-border-subtle bg-bg-surface px-6 py-3">
          <div className="rail-tray inline-flex items-center gap-0.5 p-0.5">
            <button
              type="button"
              onClick={() => setTab('history')}
              className={`inline-flex items-center gap-1.5 rounded-control px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === 'history' ? 'rail-active font-semibold text-text-primary' : 'text-text-muted hover:text-text-primary'
              }`}
            >
              <History size={13} className={tab === 'history' ? 'text-accent' : 'text-text-muted'} />
              电脑历史记录
            </button>
            <button
              type="button"
              onClick={() => setTab('control')}
              className={`inline-flex items-center gap-1.5 rounded-control px-3 py-1.5 text-xs font-medium transition-colors ${
                tab === 'control' ? 'rail-active font-semibold text-text-primary' : 'text-text-muted hover:text-text-primary'
              }`}
            >
              <Cpu size={13} className={tab === 'control' ? 'text-accent' : 'text-text-muted'} />
              电脑操控
            </button>
          </div>

          <button
            type="button"
            onClick={() => setShow(false)}
            className="icon-btn rounded-control p-1.5"
            aria-label="关闭"
          >
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {tab === 'history' ? (
            <ComputerHistoryView onAskDone={() => setShow(false)} />
          ) : (
            <ComputerControlView onActionStarted={() => setShow(false)} />
          )}
        </div>
      </div>
    </div>
  )
}
