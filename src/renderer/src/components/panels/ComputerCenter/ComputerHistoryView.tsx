import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronDown,
  Info,
  MessageCircle,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  AppWindow,
} from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import {
  DEFAULT_COMPUTER_HISTORY_CONFIG,
  type ComputerHistoryConfig,
  type ComputerHistoryEntry,
  type ComputerHistoryState,
  type HistoryClearRange,
} from '@shared/types'
import { HistoryPermissionsModal } from './HistoryPermissionsModal'

interface ComputerHistoryViewProps {
  onAskDone?: () => void
}

function formatDayGroup(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const startEntry = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const diffDays = Math.round((startToday - startEntry) / 86_400_000)
  if (diffDays === 0) return '今天'
  if (diffDays === 1) return '昨天'
  return d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
}

function formatClock(ts: number): string {
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: 'numeric', minute: '2-digit', hour12: false })
}

function SwitchControl({ checked, onChange, label }: { checked: boolean; onChange: () => void; label: string }): React.ReactElement {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className={`relative inline-flex h-[22px] w-[40px] shrink-0 items-center rounded-full p-[2px] transition-colors duration-fast ${
        checked ? 'bg-accent' : 'bg-border-hover'
      }`}
    >
      <span
        className={`block h-[18px] w-[18px] rounded-full bg-white shadow-elev-1 transition-transform duration-fast ${
          checked ? 'translate-x-[18px]' : 'translate-x-0'
        }`}
      />
    </button>
  )
}

/** 电脑历史记录视图 — 复刻清爽留白时间线与屏幕活动上下文设置 */
export function ComputerHistoryView({ onAskDone }: ComputerHistoryViewProps): React.ReactElement {
  const setPendingDraft = useStore((s) => s.setPendingDraft)
  const [state, setState] = useState<ComputerHistoryState>({
    config: DEFAULT_COMPUTER_HISTORY_CONFIG,
    entries: [],
    observedApps: [],
    capturing: false,
    lastCaptureAt: 0,
  })
  const [showPerms, setShowPerms] = useState(false)
  const [clearMenuOpen, setClearMenuOpen] = useState(false)
  const [collapsedDays, setCollapsedDays] = useState<Record<string, boolean>>({})
  const [capturingManual, setCapturingManual] = useState(false)
  const clearMenuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    void window.api.computerHistory.getState().then(setState).catch(() => {})
    return window.api.computerHistory.onUpdated(setState)
  }, [])

  useEffect(() => {
    if (!clearMenuOpen) return
    const onDown = (e: MouseEvent): void => {
      if (clearMenuRef.current && !clearMenuRef.current.contains(e.target as Node)) {
        setClearMenuOpen(false)
      }
    }
    document.addEventListener('mousedown', onDown)
    return () => document.removeEventListener('mousedown', onDown)
  }, [clearMenuOpen])

  const patchConfig = async (patch: Partial<ComputerHistoryConfig>): Promise<void> => {
    const next = await window.api.computerHistory.updateConfig(patch)
    setState(next)
  }

  const handleTogglePause = async (): Promise<void> => {
    const next = await window.api.computerHistory.togglePause()
    setState(next)
  }

  const handleCaptureNow = async (): Promise<void> => {
    setCapturingManual(true)
    try {
      const res = await window.api.computerHistory.captureNow()
      setState(res.state)
    } finally {
      setCapturingManual(false)
    }
  }

  const handleClear = async (range: HistoryClearRange): Promise<void> => {
    setClearMenuOpen(false)
    const next = await window.api.computerHistory.clear(range)
    setState(next)
  }

  const handleDelete = async (id: string): Promise<void> => {
    const next = await window.api.computerHistory.deleteEntry(id)
    setState(next)
  }

  const handleAskHistory = async (entryId?: string): Promise<void> => {
    const prompt = await window.api.computerHistory.buildAskPrompt(entryId)
    setPendingDraft(prompt)
    onAskDone?.()
  }

  const grouped = useMemo(() => {
    const map = new Map<string, ComputerHistoryEntry[]>()
    for (const item of state.entries) {
      const key = formatDayGroup(item.timestamp)
      const list = map.get(key) ?? []
      list.push(item)
      map.set(key, list)
    }
    return Array.from(map.entries())
  }, [state.entries])

  const { config } = state
  const permSummary = config.permissionMode === 'include'
    ? `仅记录 ${config.includedApps.length} 个应用`
    : `已排除 ${config.excludedApps.length} 个应用 · ${config.excludedDomains.length} 个网站`

  return (
    <div className="mx-auto max-w-[640px] space-y-6 px-7 py-6">
      {/* 标题与副标题 */}
      <div>
        <h2 className="text-lg font-semibold tracking-tight text-text-primary">电脑历史记录</h2>
        <p className="mt-1 text-xs text-text-muted">
          管理如何利用最近的屏幕活动为你的聊天提供上下文
        </p>
      </div>

      {/* 三项核心配置行 */}
      <div className="divide-y divide-border-subtle border-y border-border-subtle">
        {/* 行 1：电脑历史记录 + 暂停/继续 + 总开关 */}
        <div className="flex items-center justify-between gap-4 py-4">
          <div className="min-w-0">
            <div className="text-sm font-medium text-text-primary">电脑历史记录</div>
            <p className="mt-0.5 text-xs text-text-muted">
              利用你的电脑活动增强记忆，让 Ximo 能帮助你处理正在做的任何事情
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            {config.enabled && (
              <button
                type="button"
                onClick={() => void handleTogglePause()}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-border-subtle bg-bg-surface px-3 text-xs font-medium text-text-secondary transition-colors hover:border-border-hover hover:bg-bg-surface-soft hover:text-text-primary"
              >
                {config.paused ? <Play size={11} /> : <Pause size={11} />}
                {config.paused ? '继续' : '暂停'}
              </button>
            )}
            <SwitchControl
              checked={config.enabled}
              onChange={() => void patchConfig({ enabled: !config.enabled, paused: false })}
              label="开关电脑历史记录"
            />
          </div>
        </div>

        {/* 行 2：在菜单栏中显示指示器 */}
        <div className="flex items-center justify-between gap-4 py-4">
          <div className="min-w-0">
            <div className="text-sm font-medium text-text-primary">在菜单栏中显示指示器</div>
            <p className="mt-0.5 text-xs text-text-muted">在顶部菜单栏中查看录制状态</p>
          </div>
          <SwitchControl
            checked={config.showIndicator}
            onChange={() => void patchConfig({ showIndicator: !config.showIndicator })}
            label="在菜单栏中显示指示器"
          />
        </div>

        {/* 行 3：权限（应用与网站排除/纳入） */}
        <div className="flex items-center justify-between gap-4 py-4">
          <div className="min-w-0">
            <div className="text-sm font-medium text-text-primary">权限</div>
            <p className="mt-0.5 text-xs text-text-muted">
              选择要在电脑历史记录中排除或纳入的应用和网站（{permSummary}）
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowPerms(true)}
            className="h-7 shrink-0 rounded-full border border-border-subtle bg-bg-surface px-3.5 text-xs font-medium text-text-primary transition-colors hover:border-border-hover hover:bg-bg-surface-soft"
          >
            选择
          </button>
        </div>
      </div>

      {/* 历史记录时间线区域 */}
      <div>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <h3 className="text-sm font-semibold text-text-primary">历史记录</h3>
            <span
              className="text-text-muted"
              title="所有活动摘要仅保存在本机 userData 目录，绝不上传原始截图"
            >
              <Info size={13} />
            </span>
            <button
              type="button"
              onClick={() => void handleCaptureNow()}
              disabled={capturingManual || state.capturing}
              className="ml-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary disabled:opacity-40"
              title="立即采样当前屏幕活动并生成摘要"
            >
              <RefreshCw size={11} className={capturingManual || state.capturing ? 'animate-spin' : ''} />
              立即采集
            </button>
          </div>

          <div className="flex items-center gap-2">
            {/* 清除历史记录下拉 */}
            <div className="relative" ref={clearMenuRef}>
              <button
                type="button"
                onClick={() => setClearMenuOpen((v) => !v)}
                className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-bg-surface px-3 py-1 text-xs font-medium text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary"
              >
                清除历史记录
                <ChevronDown size={12} />
              </button>
              {clearMenuOpen && (
                <div className="popover-menu absolute right-0 top-full z-30 mt-1.5 w-40 p-1 animate-fade-scale">
                  {([
                    { range: '1h', label: '清除最近 1 小时' },
                    { range: 'today', label: '清除今天' },
                    { range: 'all', label: '清除全部历史' },
                  ] as const).map((opt) => (
                    <button
                      key={opt.range}
                      type="button"
                      onClick={() => void handleClear(opt.range)}
                      className={`flex w-full items-center rounded-control px-2.5 py-1.5 text-left text-xs transition-colors hover:bg-bg-hover ${
                        opt.range === 'all' ? 'text-state-error' : 'text-text-primary'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* 询问计算机历史 */}
            <button
              type="button"
              onClick={() => void handleAskHistory()}
              className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-bg-surface px-3 py-1 text-xs font-medium text-text-primary transition-colors hover:border-accent/40 hover:text-accent"
            >
              <MessageCircle size={12} />
              询问计算机历史
            </button>
          </div>
        </div>

        {/* 时间线列表 */}
        {grouped.length === 0 ? (
          <div className="rounded-card border border-dashed border-border-subtle px-5 py-10 text-center">
            <p className="text-xs font-medium text-text-secondary">暂无屏幕活动记录</p>
            <p className="mt-1 text-caption text-text-muted">
              开启上方「电脑历史记录」开关，或点击「立即采集」记录当前窗口活动摘要
            </p>
          </div>
        ) : (
          <div className="space-y-5">
            {grouped.map(([dayLabel, entries]) => {
              const collapsed = !!collapsedDays[dayLabel]
              return (
                <div key={dayLabel}>
                  <button
                    type="button"
                    onClick={() => setCollapsedDays((prev) => ({ ...prev, [dayLabel]: !prev[dayLabel] }))}
                    className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-text-secondary hover:text-text-primary"
                  >
                    <span>{dayLabel}</span>
                    <ChevronDown size={13} className={`transition-transform ${collapsed ? '-rotate-90' : ''}`} />
                  </button>

                  {!collapsed && (
                    <div className="space-y-5">
                      {entries.map((item) => (
                        <div key={item.id} className="group flex gap-3">
                          {/* 时间列 */}
                          <div className="w-11 shrink-0 pt-0.5 text-right font-mono text-caption tabular-nums text-text-muted">
                            {formatClock(item.timestamp)}
                          </div>

                          {/* 节点与垂直引导线 */}
                          <div className="relative flex flex-col items-center">
                            <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-border-hover transition-colors group-hover:bg-accent" />
                            <span className="mt-1.5 w-px flex-1 bg-border-subtle" />
                          </div>

                          {/* 内容主体 */}
                          <div className="min-w-0 flex-1 rounded-card border border-transparent px-2.5 py-1.5 -mt-1.5 transition-colors group-hover:border-border-subtle group-hover:bg-bg-surface-soft">
                            <div className="flex items-start justify-between gap-2">
                              <h4 className="text-xs font-semibold text-text-primary">{item.title}</h4>
                              <div className="flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-hover:opacity-100">
                                <button
                                  type="button"
                                  onClick={() => void handleAskHistory(item.id)}
                                  className="rounded-control px-1.5 py-0.5 text-caption font-medium text-text-secondary hover:bg-bg-surface hover:text-accent"
                                  title="基于此活动发起提问"
                                >
                                  提问
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDelete(item.id)}
                                  className="rounded-control p-1 text-text-muted hover:bg-bg-surface hover:text-state-error"
                                  aria-label="删除记录"
                                >
                                  <Trash2 size={11} />
                                </button>
                              </div>
                            </div>
                            <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                              {item.summary}
                            </p>
                            <div className="mt-2 flex items-center gap-1.5 text-caption text-text-muted">
                              <span className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-bg-surface px-2 py-0.5 font-medium text-text-secondary">
                                <AppWindow size={10} className="text-text-muted" />
                                {item.appName}
                              </span>
                              {item.domain && (
                                <span className="font-mono text-text-tertiary">{item.domain}</span>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {showPerms && (
        <HistoryPermissionsModal
          config={config}
          observedApps={state.observedApps}
          onSave={patchConfig}
          onClose={() => setShowPerms(false)}
        />
      )}
    </div>
  )
}
