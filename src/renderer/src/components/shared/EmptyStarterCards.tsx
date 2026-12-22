import { Monitor, Globe, Puzzle, FolderOpen, GitBranch, SearchCode, LayoutTemplate, Compass } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { getSlashCommands } from '@renderer/components/chat-input/constants'
import type { Mode } from '@shared/types'

interface EmptyStarterCardsProps {
  currentMode: Mode
  projectPath: string
  onSlashCommand: (cmd: string, systemHint?: string) => void
  onFocusInput: () => void
}

interface StarterCardItem {
  id: string
  icon: typeof Monitor
  title: string
  subtitle: string
  active?: boolean
  onClick: () => void
}

/**
 * EmptyStarterCards — 空态工作台 3 格真实动作入口
 *
 * 每一张卡片均直接绑定真实 Zustand 状态与功能（零模拟数据），
 * 仅在当前会话为空态时出现，点击即刻触发对应能力或载入真实工作流。
 */
export function EmptyStarterCards({
  currentMode,
  projectPath,
  onSlashCommand,
  onFocusInput,
}: EmptyStarterCardsProps): React.ReactElement {
  const desktopOpen = useStore((s) => s.desktopOpen)
  const toggleDesktop = useStore((s) => s.toggleDesktop)
  const networkSearchOn = useStore((s) => s.networkSearchOn)
  const setNetworkSearchOn = useStore((s) => s.setNetworkSearchOn)
  const setShowSkillPanel = useStore((s) => s.setShowSkillPanel)
  const openProject = useStore((s) => s.openProject)
  const rightPanelCollapsed = useStore((s) => s.rightPanelCollapsed)
  const setRightPanelCollapsed = useStore((s) => s.setRightPanelCollapsed)

  const codingCmds = getSlashCommands('coding')
  const planCmd = codingCmds.find((c) => c.cmd === '/plan') ?? codingCmds[0]
  const reviewCmd = codingCmds.find((c) => c.cmd === '/review') ?? codingCmds[1]

  const cardsByMode: Record<Mode, StarterCardItem[]> = {
    office: [
      {
        id: 'desktop',
        icon: Monitor,
        title: desktopOpen ? '隔离桌面已就绪' : 'Agent 隔离桌面',
        subtitle: desktopOpen ? '点击切换右侧桌面工作台' : '开启独立桌面执行 GUI 自动化',
        active: desktopOpen,
        onClick: () => {
          if (!desktopOpen) toggleDesktop()
          if (rightPanelCollapsed) setRightPanelCollapsed(false)
        },
      },
      {
        id: 'web-research',
        icon: Globe,
        title: networkSearchOn ? '联网调研已开启' : '深度联网调研',
        subtitle: '实时检索公开资料并交叉验证',
        active: networkSearchOn,
        onClick: () => {
          if (!networkSearchOn) setNetworkSearchOn(true)
          onFocusInput()
        },
      },
      {
        id: 'skills',
        icon: Puzzle,
        title: '技能与操作录制',
        subtitle: '管理导入技能或录制重复流程',
        onClick: () => setShowSkillPanel(true),
      },
    ],
    coding: [
      {
        id: 'open-project',
        icon: FolderOpen,
        title: projectPath ? projectPath.split(/[/\\]/).pop() || '已绑定项目' : '打开本地项目',
        subtitle: projectPath ? '点击切换当前代码工作区' : '绑定代码目录以启用完整读写',
        active: Boolean(projectPath),
        onClick: () => void openProject(),
      },
      {
        id: 'plan',
        icon: GitBranch,
        title: planCmd ? `架构规划 (${planCmd.cmd})` : '架构规划',
        subtitle: '拆解改动步骤并确认实现方案',
        onClick: () => {
          if (planCmd) onSlashCommand(planCmd.cmd, planCmd.systemHint)
          onFocusInput()
        },
      },
      {
        id: 'review',
        icon: SearchCode,
        title: reviewCmd ? `代码审查 (${reviewCmd.cmd})` : 'AI 代码审查',
        subtitle: '检查变更缺陷、类型安全与边界',
        onClick: () => {
          if (reviewCmd) onSlashCommand(reviewCmd.cmd, reviewCmd.systemHint)
          onFocusInput()
        },
      },
    ],
    design: [
      {
        id: 'design-project',
        icon: FolderOpen,
        title: projectPath ? projectPath.split(/[/\\]/).pop() || '已绑定项目' : '打开设计项目',
        subtitle: projectPath ? '切换当前前端工程目录' : '选择目录直接生成可运行页面',
        active: Boolean(projectPath),
        onClick: () => void openProject(),
      },
      {
        id: 'design-canvas',
        icon: LayoutTemplate,
        title: rightPanelCollapsed ? '展开实时画布' : '实时画布已展开',
        subtitle: '多端视口预览与视觉标注调试',
        active: !rightPanelCollapsed,
        onClick: () => setRightPanelCollapsed(false),
      },
      {
        id: 'design-research',
        icon: Compass,
        title: networkSearchOn ? '联网参考已开启' : '联网设计参考',
        subtitle: '检索行业标杆界面与配色规范',
        active: networkSearchOn,
        onClick: () => {
          if (!networkSearchOn) setNetworkSearchOn(true)
          onFocusInput()
        },
      },
    ],
  }

  const cards = cardsByMode[currentMode]

  return (
    <div className="mt-4 grid grid-cols-3 gap-3">
      {cards.map((card) => {
        const Icon = card.icon
        return (
          <button
            key={card.id}
            type="button"
            onClick={card.onClick}
            className={`group flex flex-col items-start gap-2 rounded-panel border p-3.5 text-left transition-[border-color,background-color] duration-fast ease-out-quart active:scale-[0.985] ${
              card.active
                ? 'border-accent/30 bg-accent/[0.045] hover:border-accent/45'
                : 'border-border-subtle bg-bg-surface-soft hover:border-border-DEFAULT hover:bg-bg-surface'
            }`}
          >
            <div className="flex w-full items-center justify-between">
              <span
                className={`flex h-8 w-8 items-center justify-center rounded-card border transition-colors ${
                  card.active
                    ? 'border-accent/25 bg-accent/10 text-accent'
                    : 'border-border-subtle bg-bg-surface text-text-muted group-hover:text-text-primary'
                }`}
              >
                <Icon size={15} strokeWidth={1.85} />
              </span>
              {card.active && (
                <span className="h-2 w-2 rounded-full bg-accent ring-2 ring-accent/20" aria-hidden="true" />
              )}
            </div>
            <div className="min-w-0 w-full">
              <div className="truncate text-[13px] font-semibold text-text-primary">
                {card.title}
              </div>
              <div className="mt-0.5 line-clamp-1 text-[11.5px] text-text-muted">
                {card.subtitle}
              </div>
            </div>
          </button>
        )
      })}
    </div>
  )
}
