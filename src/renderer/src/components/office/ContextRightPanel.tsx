import { lazy, Suspense, useEffect, useMemo, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import { Plus, Globe, Terminal, FolderOpen, LayoutDashboard, Monitor, X } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { OfficeOverviewPanel } from './OfficeOverviewPanel'
import { SpinnerBlock } from '@renderer/components/shared/Spinner'

const EmbeddedBrowserPanel = lazy(() => import('./EmbeddedBrowserPanel').then(m => ({ default: m.EmbeddedBrowserPanel })))
const OfficeTerminalPanel = lazy(() => import('./OfficeTerminalPanel').then(m => ({ default: m.OfficeTerminalPanel })))
const OfficeFilePanel = lazy(() => import('./OfficeFilePanel').then(m => ({ default: m.OfficeFilePanel })))
const AgentWorkspacePanel = lazy(() => import('@renderer/components/desktop/AgentWorkspacePanel').then(m => ({ default: m.AgentWorkspacePanel })))

interface PanelDef {
  id: string
  label: string
  icon: LucideIcon
  hint: string
}

/** 「+」可新建的面板 — 四者都走真实通道 */
const PANEL_DEFS: PanelDef[] = [
  { id: 'browser', label: '浏览器', icon: Globe, hint: '浏览及调试网页' },
  { id: 'terminal', label: '终端', icon: Terminal, hint: '执行命令及脚本' },
  { id: 'file', label: '文件', icon: FolderOpen, hint: '浏览和预览任务文件' },
  { id: 'desktop', label: 'Agent 桌面', icon: Monitor, hint: 'WSL 隔离 Linux 桌面' },
]

const TAB_META: Record<string, { label: string; icon: LucideIcon }> = {
  overview: { label: '概览', icon: LayoutDashboard },
  ...Object.fromEntries(PANEL_DEFS.map((d) => [d.id, { label: d.label, icon: d.icon }])),
}

/**
 * ContextRightPanel — 办公模式右栏工作区
 *
 * 默认是「概览」分层页（任务待办 / 任务产物 / 意识更新），通过左上角「+」按需新建
 * 浏览器 / 终端 / 文件 面板。技能列表已迁出为左栏「能力 · 技能」浮层，不再出现在这里。
 *
 * 面板状态：overview 常驻；browser 由 browserOpen 派生（webview / 抓包 / 录制都挂在它上面，
 * 不能另存一份 tab 状态）；terminal / file 存在 store 的 officePanelTabs 里。
 */
export function ContextRightPanel({ hasConversation: _hasConversation }: { hasConversation: boolean }): React.ReactElement {
  const panelTabs = useStore((s) => s.officePanelTabs)
  const panelActive = useStore((s) => s.officePanelActive)
  const browserOpen = useStore((s) => s.browserOpen)
  const desktopOpen = useStore((s) => s.desktopOpen)
  const openPanel = useStore((s) => s.openOfficePanel)
  const closePanel = useStore((s) => s.closeOfficePanel)
  const setActive = useStore((s) => s.setOfficePanelActive)
  const toggleDesktop = useStore((s) => s.toggleDesktop)
  const [menuOpen, setMenuOpen] = useState(false)

  const tabs = useMemo(() => {
    const list = ['overview', ...panelTabs.filter((t) => t !== 'browser' && t !== 'desktop')]
    if (browserOpen) list.push('browser')
    if (desktopOpen) list.push('desktop')
    return list
  }, [panelTabs, browserOpen, desktopOpen])

  // 当前 tab 被关掉时回落到概览
  const active = tabs.includes(panelActive) ? panelActive : 'overview'

  // 从别处（工具面板 / 斜杠命令）打开内嵌浏览器时，自动切到浏览器 tab，
  // 否则浏览器开了却停在概览页，用户看不到它
  useEffect(() => {
    if (browserOpen) setActive('browser')
  }, [browserOpen, setActive])

  // 虚拟桌面开启时自动切到桌面 tab
  useEffect(() => {
    if (desktopOpen) setActive('desktop')
  }, [desktopOpen, setActive])

  // 「+」菜单中点击 desktop 时调用 toggleDesktop 而非 openPanel
  const handleOpenPanel = (id: string): void => {
    if (id === 'desktop') {
      toggleDesktop()
    } else {
      openPanel(id)
    }
  }

  return (
    <aside className="flex h-full w-full flex-col">
      {/* 顶栏：「+ 新建」+ 已打开面板的 tab 条（与主画布顶栏同高 h-11 对齐） */}
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-b border-border-subtle bg-bg-surface px-2.5">
        <div className="relative shrink-0">
          <button
            type="button"
            onClick={() => setMenuOpen(!menuOpen)}
            className={`icon-btn flex h-7 w-7 items-center justify-center rounded-control ${menuOpen ? 'bg-bg-hover text-accent' : ''}`}
            title="新建面板"
          >
            <Plus size={14} />
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div className="popover-menu absolute left-0 top-full z-50 mt-1.5 w-[256px] p-1.5 animate-fade-scale">
                <div className="px-2.5 pb-1 pt-0.5 text-caption font-medium text-text-muted">从这里开始</div>
                {PANEL_DEFS.map((def) => {
                  const DefIcon = def.icon
                  const alreadyOpen = tabs.includes(def.id)
                  return (
                    <button
                      type="button"
                      key={def.id}
                      onClick={() => { handleOpenPanel(def.id); setMenuOpen(false) }}
                      className="flex w-full items-center gap-2 rounded-card px-2.5 py-2 text-left transition-colors hover:bg-bg-hover"
                    >
                      <DefIcon size={13.5} className="shrink-0 text-text-muted" />
                      <span className="text-xs font-medium text-text-primary">{def.label}</span>
                      <span className="ml-auto text-caption text-text-muted">
                        {alreadyOpen ? '已打开' : def.hint}
                      </span>
                    </button>
                  )
                })}
              </div>
            </>
          )}
        </div>

        {tabs.length > 1 && (
          <div className="flex min-w-0 items-center gap-1 overflow-x-auto">
            {tabs.map((id) => {
              const meta = TAB_META[id]
              const TabIcon = meta.icon
              const isActive = id === active
              return (
                <div
                  key={id}
                  className={`group flex h-7 shrink-0 items-center rounded-control transition-colors ${
                    isActive ? 'bg-accent/12 text-accent font-medium' : 'text-text-muted hover:bg-bg-hover hover:text-text-primary'
                  }`}
                >
                  <button type="button" onClick={() => setActive(id)} className="flex items-center gap-1.5 py-1 pl-2.5 pr-1.5 text-xs">
                    <TabIcon size={12} />
                    {meta.label}
                  </button>
                  {id !== 'overview' && (
                    <button
                      type="button"
                      onClick={() => {
                        if (id === 'desktop') toggleDesktop()
                        else closePanel(id)
                      }}
                      className="py-1 pl-0.5 pr-1.5 opacity-0 transition-opacity group-hover:opacity-100"
                      title={`关闭${meta.label}`}
                    >
                      <X size={11.5} />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 面板内容 */}
      <div className="flex min-h-0 flex-1 flex-col">
        {active === 'overview' && <OfficeOverviewPanel />}
        {active === 'browser' && (
          <Suspense fallback={<PanelSpinner />}><EmbeddedBrowserPanel /></Suspense>
        )}
        {active === 'terminal' && (
          <Suspense fallback={<PanelSpinner />}><OfficeTerminalPanel /></Suspense>
        )}
        {active === 'file' && (
          <Suspense fallback={<PanelSpinner />}><OfficeFilePanel /></Suspense>
        )}
        {active === 'desktop' && (
          <Suspense fallback={<PanelSpinner />}><AgentWorkspacePanel /></Suspense>
        )}
      </div>
    </aside>
  )
}

function PanelSpinner(): React.ReactElement {
  return <SpinnerBlock className="h-full" />
}
