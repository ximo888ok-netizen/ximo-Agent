import { useEffect, useState } from 'react'
import { Minus, X, Briefcase, Code2, PenTool, PanelRightOpen, PanelRightClose, History, Cpu } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { getModelShortLabel } from '@shared/models'
import { DEEPSEEK_PROVIDER_ID } from '@renderer/lib/providers'
import { ModelLogo } from '@renderer/components/shared/ModelLogo'
import type { ComputerHistoryState, Mode } from '@shared/types'

function RestoreIcon({ size = 14 }: { size?: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25">
      <rect x="3" y="5" width="8" height="8" rx="1" />
      <path d="M5.5 5V3.5a1 1 0 0 1 1-1H12a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-1.5" />
    </svg>
  )
}

function MaximizeIcon({ size = 14 }: { size?: number }): React.ReactElement {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.25">
      <rect x="3" y="3" width="10" height="10" rx="1.5" />
    </svg>
  )
}

const TAB_ITEMS: { id: Mode; label: string; icon: typeof Briefcase; shortcut: string }[] = [
  { id: 'office', label: 'Work', icon: Briefcase, shortcut: 'Ctrl+1' },
  { id: 'coding', label: '+Code', icon: Code2, shortcut: 'Ctrl+2' },
  { id: 'design', label: 'Design', icon: PenTool, shortcut: 'Ctrl+3' }
]

export function TitleBar(): React.ReactElement {
  const currentMode = useStore((s) => s.currentMode)
  const setMode = useStore((s) => s.setMode)
  const conversations = useStore((s) => s.conversations)
  const currentConversationId = useStore((s) => s.currentConversationId)
  const isStreaming = useStore((s) => Boolean(s.currentConversationId && s.activeStreams[s.currentConversationId]))
  const browserOpen = useStore((s) => s.browserOpen)
  const desktopOpen = useStore((s) => s.desktopOpen)
  const rightPanelCollapsed = useStore((s) => s.rightPanelCollapsed)
  const toggleRightPanel = useStore((s) => s.toggleRightPanel)
  const activeModel = useStore((s) => s.settings?.model)
  const activeProviderId = useStore((s) => s.settings?.activeProviderId ?? DEEPSEEK_PROVIDER_ID)
  const activeProvider = useStore((s) => {
    const pid = s.settings?.activeProviderId ?? DEEPSEEK_PROVIDER_ID
    return pid === DEEPSEEK_PROVIDER_ID ? undefined : s.settings?.providers?.find((p) => p.id === pid)
  })
  const computerUseRunning = useStore((s) => s.computerUseRunning)
  const openComputerCenter = useStore((s) => s.openComputerCenter)
  const [isMaximized, setIsMaximized] = useState(false)
  const [historyState, setHistoryState] = useState<ComputerHistoryState | null>(null)

  const rightPanelLocked = browserOpen || desktopOpen

  useEffect(() => {
    void window.api.window.isMaximized().then(setIsMaximized)
    const unsubscribe = window.api.window.onMaximizeChange(setIsMaximized)
    void window.api.computerHistory.getState().then(setHistoryState).catch(() => {})
    const offHistory = window.api.computerHistory.onUpdated(setHistoryState)
    return () => {
      unsubscribe()
      offHistory()
    }
  }, [])

  const currentConv = conversations.find((c) => c.id === currentConversationId)
  const statusText = currentConv ? currentConv.title : 'Ximo-Agent'
  const modelShort = getModelShortLabel(activeModel)

  return (
    <header className="drag-region relative z-20 flex h-[46px] flex-shrink-0 items-center justify-between pr-0">
      {/* 左侧：与下方侧栏画布左缘严格对齐的精简模式切换槽（不越界、同材质） */}
      <div className="no-drag flex items-center pl-2">
        <div
          role="tablist"
          aria-label="工作模式"
          className="rail-tray flex items-center gap-0.5 p-0.5"
        >
          {TAB_ITEMS.map((tab) => {
            const IconCmp = tab.icon
            const isActive = currentMode === tab.id
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                onClick={() => setMode(tab.id)}
                title={`${tab.label} (${tab.shortcut})`}
                className={`relative flex items-center gap-1.5 rounded-control px-2.5 py-1 text-xs font-medium transition-[color,background-color,box-shadow] duration-fast ease-out-quart ${
                  isActive
                    ? 'rail-active text-text-primary font-semibold'
                    : 'text-text-muted hover:text-text-primary'
                }`}
              >
                <IconCmp size={13} strokeWidth={isActive ? 2 : 1.75} className={isActive ? 'text-accent' : 'text-text-muted'} />
                <span className="mode-tab-label">{tab.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      {/* 中间：当前会话面包屑与等宽模型遥测 */}
      <div className="flex flex-1 items-center justify-center gap-2 overflow-hidden px-4">
        <span
          className={`h-2 w-2 shrink-0 rounded-full transition-colors ${
            isStreaming ? 'bg-state-success animate-pulse' : 'bg-border-hover'
          }`}
        />
        <span
          className={`max-w-[360px] truncate text-[12.5px] transition-colors ${
            isStreaming ? 'text-shine font-semibold' : 'text-text-primary font-medium'
          }`}
        >
          {statusText}
        </span>
        {modelShort && (
          <span className="hidden shrink-0 items-center gap-1.5 rounded-full border border-border-subtle bg-bg-surface px-2.5 py-0.5 font-mono text-[11px] tabular-nums text-text-secondary md:inline-flex">
            <ModelLogo
              model={activeModel}
              providerId={activeProviderId}
              providerName={activeProvider?.name}
              baseUrl={activeProvider?.baseUrl}
              size={12}
            />
            <span>{modelShort}</span>
          </span>
        )}
      </div>

      {/* 右侧：录制/操控实时状态指示器 + 右侧栏开关 + 原生风窗口控制 */}
      <div className="no-drag flex h-full items-center">
        {historyState?.config.enabled && historyState.config.showIndicator && (
          <button
            type="button"
            onClick={() => openComputerCenter('history')}
            title={
              historyState.config.paused
                ? '电脑历史记录已暂停 — 点击管理或继续'
                : '电脑历史记录录制中 — 点击查看时间线或暂停'
            }
            className="mr-2 flex h-7 items-center gap-1.5 rounded-full border border-border-subtle bg-bg-surface px-3 text-xs font-medium text-text-secondary transition-colors hover:border-accent/40 hover:text-text-primary"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                historyState.config.paused ? 'bg-state-warning' : 'bg-state-error animate-pulse'
              }`}
            />
            <History size={12} className="text-text-muted" />
            <span>{historyState.config.paused ? '记录已暂停' : '记录中'}</span>
          </button>
        )}
        {computerUseRunning && (
          <button
            type="button"
            onClick={() => openComputerCenter('control')}
            title="电脑操控引擎运行中 — 点击管理或紧急停止"
            className="mr-2 flex h-7 items-center gap-1.5 rounded-full border border-state-success/30 bg-state-success/10 px-3 text-xs font-medium text-state-success transition-colors hover:bg-state-success/20"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-state-success animate-pulse" />
            <Cpu size={12} />
            <span>操控电脑</span>
          </button>
        )}
        <button
          aria-label={
            rightPanelLocked
              ? '内嵌浏览器或虚拟桌面开启中，右侧栏保持展开'
              : rightPanelCollapsed
                ? '展开右侧栏 (Ctrl+B)'
                : '收起右侧栏 (Ctrl+B)'
          }
          onClick={toggleRightPanel}
          disabled={rightPanelLocked}
          className={`flex h-full w-10 items-center justify-center transition-colors duration-fast disabled:cursor-not-allowed ${
            rightPanelLocked
              ? 'text-text-muted opacity-30'
              : rightPanelCollapsed
                ? 'text-text-muted hover:bg-bg-hover hover:text-text-primary'
                : 'text-accent hover:bg-bg-hover'
          }`}
          title={
            rightPanelLocked
              ? '内嵌浏览器或虚拟桌面开启中，右侧栏保持展开'
              : rightPanelCollapsed
                ? '展开右侧栏 (Ctrl+B)'
                : '收起右侧栏 (Ctrl+B)'
          }
        >
          {rightPanelCollapsed ? <PanelRightOpen size={15} /> : <PanelRightClose size={15} />}
        </button>
        <div className="mx-0.5 h-3.5 w-px bg-border-subtle" aria-hidden="true" />
        <button
          aria-label="最小化"
          onClick={() => void window.api.window.minimize()}
          className="flex h-full w-10 items-center justify-center text-text-secondary transition-colors duration-fast hover:bg-bg-hover hover:text-text-primary"
          title="最小化"
        >
          <Minus size={14} />
        </button>
        <button
          aria-label={isMaximized ? '还原' : '最大化'}
          onClick={() => void window.api.window.maximize()}
          className="flex h-full w-10 items-center justify-center text-text-secondary transition-colors duration-fast hover:bg-bg-hover hover:text-text-primary"
          title={isMaximized ? '还原' : '最大化'}
        >
          {isMaximized ? <RestoreIcon size={12} /> : <MaximizeIcon size={12} />}
        </button>
        <button
          aria-label="关闭"
          onClick={() => void window.api.window.close()}
          className="flex h-full w-10 items-center justify-center text-text-secondary transition-colors duration-fast hover:bg-state-error hover:text-white"
          title="关闭"
        >
          <X size={14} />
        </button>
      </div>
    </header>
  )
}
