import { useState, useMemo, useRef, useEffect, useCallback } from 'react'
import { Plus, Brain, Library, Server, Puzzle, RefreshCw, BarChart3, Settings, Folder, Monitor, Cpu } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { MODE_CONFIGS } from '@renderer/modes'
import { ProjectGroup } from './sidebar/ProjectGroup'
import { ConversationItem } from './sidebar/ConversationItem'
import { useSidebarNavCounts } from './sidebar/useSidebarNavCounts'

export function Sidebar(): React.ReactElement {
  const allConversations = useStore((s) => s.conversations)
  const currentConversationId = useStore((s) => s.currentConversationId)
  const currentMode = useStore((s) => s.currentMode)
  const newConversation = useStore((s) => s.newConversation)
  const selectConversation = useStore((s) => s.selectConversation)
  const deleteConversation = useStore((s) => s.deleteConversation)
  const renameConversation = useStore((s) => s.renameConversation)
  const reloadConversations = useStore((s) => s.reloadConversations)
  const setShowSettings = useStore((s) => s.setShowSettings)
  const setShowTokenStats = useStore((s) => s.setShowTokenStats)
  const openProject = useStore((s) => s.openProject)
  const memoryEnabled = useStore((s) => s.settings?.memoryEnabled ?? true)
  const computerUseRunning = useStore((s) => s.computerUseRunning)
  const computerHistoryOn = useStore((s) => Boolean(s.settings?.computerHistory?.enabled && !s.settings?.computerHistory?.paused))
  const openComputerCenter = useStore((s) => s.openComputerCenter)
  // 导航项的真实计数（记忆行数 / 知识库条数 / MCP 启用数 / 技能数）
  const counts = useSidebarNavCounts()
  // 技能 = 导入 + 录制两套存储之和（悬停提示里给出分解）
  const skillTotal = counts.skillImported === null && counts.skillRecorded === null
    ? null
    : (counts.skillImported ?? 0) + (counts.skillRecorded ?? 0)
  const collapsedProjects = useStore((s) => s.collapsedProjects)
  const toggleProjectCollapsed = useStore((s) => s.toggleProjectCollapsed)
  const newConversationForProject = useStore((s) => s.newConversationForProject)
  const removeProject = useStore((s) => s.removeProject)

  // 按当前模式过滤会话列表 — useMemo 避免每次 store 更新都重新 filter
  const conversations = useMemo(
    () => allConversations.filter((c) => c.mode === currentMode),
    [allConversations, currentMode],
  )
  const modeConfig = MODE_CONFIGS[currentMode]

  const isProjectMode = currentMode === 'coding' || currentMode === 'design'

  const handleNew = (): void => {
    if (isProjectMode) {
      void openProject()
    } else {
      newConversation()
    }
  }

  const [contextMenuId, setContextMenuId] = useState<string | null>(null)

  // 交错动画仅在首次挂载播放，后续 re-render 不重播
  const mountedRef = useRef(false)
  const shouldAnimateList = !mountedRef.current
  mountedRef.current = true

  const handleRefresh = async (): Promise<void> => { await reloadConversations() }
  const handleMemory = (): void => { useStore.getState().setShowMemoryPanel(true) }
  const handleKnowledge = (): void => { useStore.getState().setShowKnowledgePanel(true) }
  const handleMcp = (): void => { useStore.getState().setShowMcpPanel(true) }
  const handleSkill = (): void => { useStore.getState().setShowSkillPanel(true) }
  const handleAgentSystem = (): void => { useStore.getState().setShowAgentSystemPanel(true) }

  // Agent 系统状态徽标 — 运行中实例数 / 未读完成结果（打开面板即计为已读）
  const [agentSystemBadge, setAgentSystemBadge] = useState({ running: 0, unread: 0 })
  const loadAgentSystemStatus = useCallback(async (): Promise<void> => {
    try {
      const res = await window.api.agentSystem.listInstances()
      if (!res.success) return
      const lastSeen = Number(localStorage.getItem('ximo-agent-system-last-seen') ?? 0)
      setAgentSystemBadge({
        running: res.instances.filter((i) => i.status === 'running' || i.status === 'queued').length,
        unread: res.instances.filter((i) => i.status !== 'running' && i.status !== 'queued' && (i.finishedAt ?? 0) > lastSeen).length,
      })
    } catch { /* 静默 */ }
  }, [])
  useEffect(() => {
    void loadAgentSystemStatus()
    const off = window.api.agentSystem.onInstancesUpdated(() => { void loadAgentSystemStatus() })
    const timer = setInterval(() => { void loadAgentSystemStatus() }, 15_000)
    return () => { off(); clearInterval(timer) }
  }, [loadAgentSystemStatus])

  // coding/design 模式：按 projectPath 分组
  const projectGroups = useMemo(() => {
    if (!isProjectMode) return []
    const groups: Record<string, typeof conversations> = {}
    for (const conv of conversations) {
      const path = conv.projectPath || ''
      if (!groups[path]) groups[path] = []
      groups[path].push(conv)
    }
    for (const path of Object.keys(groups)) {
      groups[path].sort((a, b) => b.updatedAt - a.updatedAt)
    }
    return Object.entries(groups).sort(([, a], [, b]) => {
      const aLatest = a[0]?.updatedAt ?? 0
      const bLatest = b[0]?.updatedAt ?? 0
      return bLatest - aLatest
    })
  }, [conversations, isProjectMode])

  // 2×2 精工能力微卡片 + 底部通栏 Agent 系统卡片（空间舒展、自带实时计数、不挤压文字）
  const gridItems = [
    {
      id: 'memory',
      label: '记忆',
      icon: Brain,
      onClick: handleMemory,
      badge: !memoryEnabled ? '关' : counts.memoryLines !== null && counts.memoryLines > 0 ? String(counts.memoryLines) : undefined,
      badgeTone: !memoryEnabled ? 'text-text-quaternary' : 'text-text-muted',
      title: !memoryEnabled
        ? '记忆已关闭 — 点击开启'
        : `记忆 · ${counts.memoryLines ?? 0} 行`,
    },
    {
      id: 'knowledge',
      label: '知识库',
      icon: Library,
      onClick: handleKnowledge,
      badge: counts.knowledgeTotal !== null && counts.knowledgeTotal > 0 ? String(counts.knowledgeTotal) : undefined,
      badgeTone: 'text-text-muted',
      title: `知识库 · ${counts.knowledgeTotal ?? 0} 条`,
    },
    {
      id: 'mcp',
      label: 'MCP',
      icon: Server,
      onClick: handleMcp,
      badge: counts.mcpTotal !== null && counts.mcpTotal > 0 ? `${counts.mcpEnabled}/${counts.mcpTotal}` : undefined,
      badgeTone: counts.mcpTotal && counts.mcpEnabled !== counts.mcpTotal ? 'text-state-warning' : 'text-state-success',
      title: counts.mcpTotal
        ? `MCP 服务器 · 已启用 ${counts.mcpEnabled}/${counts.mcpTotal}`
        : '管理 MCP 服务器',
    },
    {
      id: 'skill',
      label: '技能',
      icon: Puzzle,
      onClick: handleSkill,
      badge: skillTotal !== null && skillTotal > 0 ? String(skillTotal) : undefined,
      badgeTone: 'text-text-muted',
      title: counts.skillImported === null && counts.skillRecorded === null
        ? '管理技能'
        : `技能 · 导入 ${counts.skillImported ?? 0} 个 · 录制 ${counts.skillRecorded ?? 0} 个`,
    },
  ]

  return (
    <aside className="rail-surface flex h-full w-full flex-col select-none">
      {/* 主操作 — 与主对话框同源的清朗白瓷按钮 */}
      <div className="px-3 pt-3 pb-2.5">
        <button
          type="button"
          onClick={handleNew}
          className="btn-ink flex h-10 w-full items-center justify-between rounded-card px-3.5 text-[13px] font-semibold"
        >
          <span className="flex items-center gap-2">
            <Plus size={15} strokeWidth={2.2} className="text-accent" />
            {isProjectMode ? '打开项目' : '新建任务'}
          </span>
          {!isProjectMode && (
            <span className="rounded-control border border-border-subtle bg-bg-surface-soft px-1.5 py-0.5 font-mono text-[10px] font-medium text-text-muted">
              Ctrl+N
            </span>
          )}
        </button>
      </div>

      {/* 精工 Bento 能力网格 — 2×3 立体陶瓷触感微卡 */}
      <div className="px-3 pb-3">
        <div className="grid grid-cols-2 gap-2">
          {gridItems.map((item) => {
            const Icon = item.icon
            return (
              <button
                type="button"
                key={item.id}
                onClick={item.onClick}
                title={item.title}
                className="rail-card group flex h-[38px] items-center gap-2 px-3 text-left active:scale-[0.98]"
              >
                <Icon
                  size={14.5}
                  strokeWidth={1.85}
                  className="shrink-0 text-text-muted transition-colors group-hover:text-accent"
                />
                <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-text-primary">
                  {item.label}
                </span>
                {item.badge && (
                  <span className={`shrink-0 font-mono text-[10.5px] tabular-nums ${item.badgeTone}`}>
                    {item.badge}
                  </span>
                )}
              </button>
            )
          })}

          {/* 底部对称双卡：Agent 系统 + 电脑历史与操控 */}
          <button
            type="button"
            onClick={handleAgentSystem}
            title={
              agentSystemBadge.running > 0
                ? `Agent 系统 · ${agentSystemBadge.running} 个后台实例运行中`
                : agentSystemBadge.unread > 0
                  ? `Agent 系统 · ${agentSystemBadge.unread} 条未读结果`
                  : 'Agent 系统（后台实例 / 定时任务 / 角色定义 / 专家模板库）'
            }
            className="rail-card group flex h-[38px] items-center gap-2 px-3 text-left active:scale-[0.98]"
          >
            <Monitor
              size={14.5}
              strokeWidth={1.85}
              className={`shrink-0 transition-colors ${
                agentSystemBadge.running > 0
                  ? 'text-state-success'
                  : 'text-text-muted group-hover:text-accent'
              }`}
            />
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-text-primary">
              Agent
            </span>
            {agentSystemBadge.running > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-state-success/12 px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-state-success">
                <span className="h-1.5 w-1.5 rounded-full bg-state-success animate-pulse" />
                {agentSystemBadge.running}
              </span>
            ) : agentSystemBadge.unread > 0 ? (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-state-warning/15 px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-state-warning">
                {agentSystemBadge.unread}
              </span>
            ) : null}
          </button>

          <button
            type="button"
            onClick={() => openComputerCenter('history')}
            title="电脑历史记录与本机电脑操控中心"
            className="rail-card group flex h-[38px] items-center gap-2 px-3 text-left active:scale-[0.98]"
          >
            <Cpu
              size={14.5}
              strokeWidth={1.85}
              className={`shrink-0 transition-colors ${
                computerUseRunning
                  ? 'text-state-success'
                  : computerHistoryOn
                    ? 'text-accent'
                    : 'text-text-muted group-hover:text-accent'
              }`}
            />
            <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-text-primary">
              电脑操控
            </span>
            {(computerUseRunning || computerHistoryOn) && (
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  computerUseRunning ? 'bg-state-success animate-pulse' : 'bg-accent'
                }`}
              />
            )}
          </button>
        </div>
      </div>

      {/* 列表标题 */}
      <div className="mx-3 mb-1.5 h-px bg-border-subtle" />
      <div className="flex items-center justify-between px-3.5 pt-1 pb-1.5">
        <span className="text-[11.5px] font-semibold tracking-wide text-text-muted">
          {modeConfig.name} · {isProjectMode ? '项目' : '任务'}
        </span>
        <button
          aria-label="刷新列表"
          onClick={handleRefresh}
          className="icon-btn p-1"
          title="刷新列表"
        >
          <RefreshCw size={12.5} />
        </button>
      </div>

      {/* 列表内容 */}
      <div className="flex-1 overflow-y-auto px-2.5 pb-2.5">
        {isProjectMode ? (
          <>
            {projectGroups.map(([projectPath, convs]) => {
              const isCollapsed = collapsedProjects[projectPath] ?? false
              const folderName = projectPath ? projectPath.split(/[/\\]/).pop() || projectPath : '未分组'
              return (
                <ProjectGroup
                  key={projectPath || '__ungrouped__'}
                  projectPath={projectPath}
                  folderName={folderName}
                  conversations={convs}
                  isCollapsed={isCollapsed}
                  activeId={currentConversationId}
                  onSelect={selectConversation}
                  onDelete={deleteConversation}
                  onRename={renameConversation}
                  onToggle={toggleProjectCollapsed}
                  onNewConversation={() => newConversationForProject(projectPath)}
                  onRemove={() => {
                    const msg = convs.length > 0
                      ? `确定移除项目「${folderName}」吗？\n这将永久删除该项目下的 ${convs.length} 个会话，并中止其中正在运行的任务（不会删除磁盘上的项目代码）。`
                      : `确定从列表中移除项目「${folderName}」吗？`
                    if (window.confirm(msg)) {
                      removeProject(projectPath)
                    }
                  }}
                  contextMenuId={contextMenuId}
                  onContextMenu={setContextMenuId}
                />
              )
            })}
            {projectGroups.length === 0 && (
              <div className="mt-8 flex flex-col items-center gap-2 px-4 text-center">
                <div className="rail-card flex h-9 w-9 items-center justify-center text-text-muted">
                  <Folder size={16} />
                </div>
                <div>
                  <p className="text-xs font-medium text-text-secondary">还没有项目</p>
                  <p className="mt-0.5 text-caption text-text-muted">点击上方「打开项目」开始</p>
                </div>
              </div>
            )}
          </>
        ) : (
          <>
            {conversations.map((conv, idx) => (
              <div
                key={conv.id}
                className={shouldAnimateList ? 'animate-slide-up' : ''}
                style={shouldAnimateList ? { animationDelay: `${Math.min(idx * 25, 200)}ms`, animationFillMode: 'backwards' } : undefined}
              >
                <ConversationItem
                  conv={conv}
                  activeId={currentConversationId}
                  onSelect={selectConversation}
                  onDelete={deleteConversation}
                  onRename={renameConversation}
                  contextMenuId={contextMenuId}
                  onContextMenu={setContextMenuId}
                />
              </div>
            ))}
            {conversations.length === 0 && (
              <div className="mt-8 flex flex-col items-center gap-2 px-4 text-center">
                <div className="rail-card flex h-9 w-9 items-center justify-center text-text-muted">
                  <Plus size={16} />
                </div>
                <div>
                  <p className="text-xs font-medium text-text-secondary">还没有任务</p>
                  <p className="mt-0.5 text-caption text-text-muted">点击上方「新建任务」开始</p>
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* 底部：微分割线 + 舒展工具栏 */}
      <div className="mx-3 h-px bg-border-subtle" />
      <div className="flex flex-shrink-0 items-center gap-1 px-3 py-2">
        <button
          type="button"
          onClick={() => setShowTokenStats(true)}
          className="rail-item flex h-8 flex-1 items-center justify-center gap-1.5 px-2 text-[12.5px] font-medium text-text-muted hover:text-text-primary"
          title="查看 Token 用量与缓存统计"
        >
          <BarChart3 size={14} />
          <span>用量</span>
        </button>
        <span className="h-3.5 w-px bg-border-subtle" aria-hidden="true" />
        <button
          type="button"
          onClick={() => setShowSettings(true)}
          className="rail-item flex h-8 flex-1 items-center justify-center gap-1.5 px-2 text-[12.5px] font-medium text-text-muted hover:text-text-primary"
          title="打开应用设置 (Ctrl+,)"
        >
          <Settings size={14} />
          <span>设置</span>
        </button>
      </div>
    </aside>
  )
}
