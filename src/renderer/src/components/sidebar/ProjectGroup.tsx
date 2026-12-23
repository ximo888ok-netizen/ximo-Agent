import { memo } from 'react'
import { ChevronRight, ChevronDown, Folder, Plus, X } from 'lucide-react'
import type { Conversation } from '@shared/types'
import { ConversationItem } from './ConversationItem'

interface ProjectGroupProps {
  projectPath: string
  folderName: string
  conversations: Conversation[]
  isCollapsed: boolean
  activeId: string | null
  onSelect: (id: string) => void
  onDelete: (id: string) => void
  onRename: (id: string, title: string) => void
  onToggle: (projectPath: string) => void
  onNewConversation: () => void
  onRemove: () => void
  contextMenuId: string | null
  onContextMenu: (id: string | null) => void
}

// 项目分组组件
export const ProjectGroup = memo(function ProjectGroup({
  projectPath,
  folderName,
  conversations,
  isCollapsed,
  activeId,
  onSelect,
  onDelete,
  onRename,
  onToggle,
  onNewConversation,
  onRemove,
  contextMenuId,
  onContextMenu
}: ProjectGroupProps): React.ReactElement {
  return (
    <div className="mb-1.5">
      {/* 项目头部 — 平时干净安静，悬停才浮现新建/移除图标 */}
      <div className="rail-item group flex items-center gap-1.5 px-2.5 py-2">
        <button
          type="button"
          onClick={() => onToggle(projectPath)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {isCollapsed
            ? <ChevronRight size={13} className="shrink-0 text-text-muted transition-transform" />
            : <ChevronDown size={13} className="shrink-0 text-text-muted transition-transform" />}
          <Folder size={14} strokeWidth={1.8} className="shrink-0 text-text-muted group-hover:text-accent transition-colors" />
          <span className="truncate text-[13px] font-medium text-text-primary">{folderName}</span>
          <span className="ml-auto shrink-0 rounded-full bg-bg-hover px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums text-text-muted group-hover:hidden">
            {conversations.length}
          </span>
        </button>
        <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onNewConversation()
            }}
            className="rounded-control p-0.5 text-text-muted transition-colors hover:bg-bg-hover hover:text-text-primary"
            title="在此项目下新建会话"
            aria-label="在此项目下新建会话"
          >
            <Plus size={12.5} />
          </button>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation()
              onRemove()
            }}
            className="rounded-control p-0.5 text-text-muted transition-colors hover:bg-bg-hover hover:text-state-error"
            title="删除项目及旗下所有会话"
            aria-label="删除项目及旗下所有会话"
          >
            <X size={12.5} />
          </button>
        </div>
      </div>
      {/* 会话列表 — 细线层级引导 */}
      {!isCollapsed && (
        <div className="ml-3.5 mt-0.5 space-y-0.5 border-l border-border-subtle pl-1.5">
          {conversations.map((conv) => (
            <ConversationItem
              key={conv.id}
              conv={conv}
              activeId={activeId}
              onSelect={onSelect}
              onDelete={onDelete}
              onRename={onRename}
              contextMenuId={contextMenuId}
              onContextMenu={onContextMenu}
            />
          ))}
        </div>
      )}
    </div>
  )
})
