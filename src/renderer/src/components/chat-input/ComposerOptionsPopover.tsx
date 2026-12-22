import { useEffect, useRef, useState } from 'react'
import {
  SlidersHorizontal,
  Globe,
  Infinity as InfinityIcon,
  Monitor,
  Compass,
  Cpu,
  CircleDot,
  Puzzle,
  ChevronRight,
  History,
} from 'lucide-react'
import { useStore } from '@renderer/store/useStore'

interface ComposerOptionsPopoverProps {
  currentMode: string
  networkSearchOn: boolean
  onToggleNetwork: () => void
}

function MiniSwitch({ on, tone = 'accent' }: { on: boolean; tone?: 'accent' | 'red' | 'green' }): React.ReactElement {
  const activeBg = tone === 'red' ? 'bg-state-error' : tone === 'green' ? 'bg-state-success' : 'bg-accent'
  return (
    <span
      className={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors duration-fast ${
        on ? activeBg : 'bg-border-DEFAULT'
      }`}
    >
      <span
        className={`inline-block h-3 w-3 rounded-full bg-white shadow-elev-1 transition-transform duration-fast ${
          on ? 'translate-x-3.5' : 'translate-x-0.5'
        }`}
      />
    </span>
  )
}

/**
 * ComposerOptionsPopover — 统一输入选项面板
 *
 * 将原本散落在输入框底栏与外围的「联网 / 长任务 / 审批级别 / 办公后台环境工具」
 * 收敛为单一精致入口，平时保持零干扰，激活项由外部轻量状态徽标直观反馈。
 */
export function ComposerOptionsPopover({
  currentMode,
  networkSearchOn,
  onToggleNetwork,
}: ComposerOptionsPopoverProps): React.ReactElement {
  const longTask = useStore((s) => s.conversations.find((c) => c.id === s.currentConversationId)?.longTask ?? false)
  const setLongTask = useStore((s) => s.setLongTask)
  const browserOpen = useStore((s) => s.browserOpen)
  const isBrowserRecording = useStore((s) => s.isBrowserRecording)
  const computerUseRunning = useStore((s) => s.computerUseRunning)
  const desktopOpen = useStore((s) => s.desktopOpen)
  const toggleBrowser = useStore((s) => s.toggleBrowser)
  const toggleBrowserRecording = useStore((s) => s.toggleBrowserRecording)
  const toggleComputerUse = useStore((s) => s.toggleComputerUse)
  const toggleDesktop = useStore((s) => s.toggleDesktop)
  const setShowSkillPanel = useStore((s) => s.setShowSkillPanel)
  const openComputerCenter = useStore((s) => s.openComputerCenter)

  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const activeCount = [
    networkSearchOn,
    longTask,
    computerUseRunning,
    currentMode === 'office' && browserOpen,
    currentMode === 'office' && desktopOpen,
    currentMode === 'office' && isBrowserRecording,
  ].filter(Boolean).length

  const handleToggleRecording = (): void => {
    if (isBrowserRecording) {
      window.dispatchEvent(new CustomEvent('ximo:stop-recording'))
    } else {
      toggleBrowserRecording()
    }
  }

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control border px-2 text-xs font-medium transition-colors duration-fast active:scale-95 ${
          open || activeCount > 0
            ? 'border-accent/25 bg-accent/10 text-accent'
            : 'border-transparent text-text-muted hover:bg-bg-hover hover:text-text-primary'
        }`}
        title="任务选项（联网、长任务与环境工具）"
      >
        <SlidersHorizontal size={13.5} />
        <span>选项</span>
        {activeCount > 0 && (
          <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-accent/15 px-1 font-mono text-[10px] tabular-nums text-accent">
            {activeCount}
          </span>
        )}
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="任务选项"
          className="popover-menu absolute bottom-full left-0 z-40 mb-2 w-[276px] overflow-hidden p-1.5 animate-fade-scale"
        >
          {/* 执行能力 */}
          <div className="px-2.5 pt-1 pb-1 text-caption font-medium tracking-wide text-text-muted">
            执行策略
          </div>

          <button
            type="button"
            onClick={onToggleNetwork}
            className="flex w-full items-center gap-2.5 rounded-card px-2.5 py-2 text-left transition-colors hover:bg-bg-hover"
          >
            <Globe size={14} className={networkSearchOn ? 'text-accent' : 'text-text-muted'} />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-text-primary">联网搜索</div>
              <div className="text-[11px] text-text-muted">实时检索公开网页与最新资料</div>
            </div>
            <MiniSwitch on={networkSearchOn} />
          </button>

          <button
            type="button"
            onClick={() => setLongTask(!longTask)}
            className="flex w-full items-center gap-2.5 rounded-card px-2.5 py-2 text-left transition-colors hover:bg-bg-hover"
          >
            <InfinityIcon size={14} className={longTask ? 'text-accent' : 'text-text-muted'} />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-text-primary">长任务模式</div>
              <div className="text-[11px] text-text-muted">自动拆解计划并持续执行至完成</div>
            </div>
            <MiniSwitch on={longTask} />
          </button>

          {/* 全模式通用：电脑操控与电脑历史记录 */}
          <div className="my-1.5 h-px bg-border-subtle" />
          <div className="px-2.5 pt-0.5 pb-1 text-caption font-medium tracking-wide text-text-muted">
            电脑操控与历史
          </div>

          <button
            type="button"
            onClick={() => void toggleComputerUse()}
            className="flex w-full items-center gap-2.5 rounded-card px-2.5 py-1.5 text-left transition-colors hover:bg-bg-hover"
          >
            <Cpu size={13} className={computerUseRunning ? 'text-state-success' : 'text-text-muted'} />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-text-primary">操控电脑</div>
              <div className="text-[11px] text-text-muted">全模式启用 V4.1-Flash 视觉键鼠操控</div>
            </div>
            <MiniSwitch on={computerUseRunning} tone="green" />
          </button>

          <button
            type="button"
            onClick={() => {
              setOpen(false)
              openComputerCenter('history')
            }}
            className="flex w-full items-center gap-2.5 rounded-card px-2.5 py-1.5 text-left text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
          >
            <History size={13} className="text-text-muted" />
            <span className="flex-1">电脑历史记录与操控中心</span>
            <ChevronRight size={12} className="text-text-muted" />
          </button>

          {/* 办公模式专属环境开关 */}
          {currentMode === 'office' && (
            <>
              <div className="my-1.5 h-px bg-border-subtle" />
              <div className="px-2.5 pt-0.5 pb-1 text-caption font-medium tracking-wide text-text-muted">
                办公扩展环境
              </div>

              <button
                type="button"
                onClick={toggleDesktop}
                className="flex w-full items-center gap-2.5 rounded-card px-2.5 py-1.5 text-left transition-colors hover:bg-bg-hover"
              >
                <Monitor size={13} className={desktopOpen ? 'text-accent' : 'text-text-muted'} />
                <span className="flex-1 text-xs text-text-primary">Agent 隔离桌面</span>
                <MiniSwitch on={desktopOpen} />
              </button>

              <button
                type="button"
                onClick={toggleBrowser}
                className="flex w-full items-center gap-2.5 rounded-card px-2.5 py-1.5 text-left transition-colors hover:bg-bg-hover"
              >
                <Compass size={13} className={browserOpen ? 'text-accent' : 'text-text-muted'} />
                <span className="flex-1 text-xs text-text-primary">内嵌浏览器</span>
                <MiniSwitch on={browserOpen} />
              </button>

              <button
                type="button"
                onClick={handleToggleRecording}
                disabled={!browserOpen}
                title={browserOpen ? '录制浏览器操作为技能' : '需先开启内嵌浏览器'}
                className="flex w-full items-center gap-2.5 rounded-card px-2.5 py-1.5 text-left transition-colors hover:bg-bg-hover disabled:cursor-not-allowed disabled:opacity-40"
              >
                <CircleDot size={13} className={isBrowserRecording ? 'text-state-error' : 'text-text-muted'} />
                <span className="flex-1 text-xs text-text-primary">
                  {isBrowserRecording ? '录制中 · 点击停止' : '录制技能'}
                </span>
                <MiniSwitch on={isBrowserRecording} tone="red" />
              </button>

              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  setShowSkillPanel(true)
                }}
                className="mt-0.5 flex w-full items-center gap-2.5 rounded-card px-2.5 py-1.5 text-left text-xs text-text-secondary transition-colors hover:bg-bg-hover hover:text-text-primary"
              >
                <Puzzle size={13} className="text-text-muted" />
                <span className="flex-1">管理已导入与录制技能</span>
                <ChevronRight size={12} className="text-text-muted" />
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
