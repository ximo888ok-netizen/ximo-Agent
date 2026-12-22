import type React from 'react'
import { FolderOpen, X } from 'lucide-react'
import { getSlashCommands } from './constants'

interface ModeToolbarsProps {
  currentMode: string
  projectPath: string
  onOpenProject: () => void
  onClearProject: () => void
  onSlashCommand: (cmd: string, systemHint?: string) => void
  emptyState?: boolean
}

/**
 * ModeToolbars — 轻量上下文快捷条
 *
 * - office 模式：后台工具与技能已统一收敛进输入框「选项」面板，下方保持完全干净。
 * - coding 模式：空态由 EmptyStarterCards 承接快捷入口；进入对话后仅保留紧凑项目路径与斜杠快捷命令。
 * - design 模式：保持零噪点。
 */
export function ModeToolbars({
  currentMode, projectPath, onOpenProject, onClearProject, onSlashCommand, emptyState = false,
}: ModeToolbarsProps): React.ReactElement | null {
  if (currentMode !== 'coding') return null
  if (emptyState && !projectPath) return null

  return (
    <div className="flex flex-wrap items-center gap-1">
      <div className="inline-flex h-6 items-center overflow-hidden rounded-full border border-border-subtle bg-bg-surface-soft transition-colors hover:border-border-DEFAULT">
        <button
          type="button"
          onClick={onOpenProject}
          className="flex h-full items-center gap-1.5 pl-2.5 pr-2 font-mono text-[11px] text-text-secondary transition-colors hover:text-text-primary"
          title={projectPath ? `当前项目：${projectPath}（点击切换）` : '选择项目目录'}
        >
          <FolderOpen size={11.5} className="shrink-0 text-text-muted" />
          <span className="max-w-[160px] truncate">{projectPath ? projectPath.split(/[/\\]/).pop() : '打开项目'}</span>
        </button>
        {projectPath && (
          <button
            type="button"
            aria-label="解除项目绑定"
            onClick={onClearProject}
            className="flex h-full items-center justify-center border-l border-border-subtle px-1.5 text-text-muted transition-colors hover:bg-bg-hover hover:text-state-error"
            title="解除项目绑定"
          >
            <X size={10.5} />
          </button>
        )}
      </div>

      {!emptyState && (
        <>
          <span className="mx-0.5 h-3 w-px bg-border-subtle" aria-hidden="true" />
          {getSlashCommands(currentMode).map(({ cmd, systemHint }) => (
            <button
              type="button"
              key={cmd}
              onClick={() => onSlashCommand(cmd, systemHint)}
              className="inline-flex h-6 items-center rounded-full border border-transparent px-2 font-mono text-[11px] text-text-muted transition-colors hover:border-border-subtle hover:bg-bg-surface-soft hover:text-text-primary"
            >
              {cmd}
            </button>
          ))}
        </>
      )}
    </div>
  )
}
