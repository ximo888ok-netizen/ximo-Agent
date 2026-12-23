import { memo, useState, useRef, useEffect } from 'react'
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { getActiveContextWindow } from '@renderer/lib/providers'

interface ConversationItemProps {
  conv: { id: string; title: string; mode: string; projectPath?: string; contextTokens?: number }
  activeId: string | null
  onSelect: (id: string) => void
  onDelete: (id: string) => void
  onRename: (id: string, title: string) => void
  contextMenuId: string | null
  onContextMenu: (id: string | null) => void
}

// 对话列表项
export const ConversationItem = memo(function ConversationItem({
  conv,
  activeId,
  onSelect,
  onDelete,
  onRename,
  contextMenuId,
  onContextMenu
}: ConversationItemProps): React.ReactElement {
  const isActive = conv.id === activeId
  const [editing, setEditing] = useState(false)
  const [editTitle, setEditTitle] = useState('')
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  // 提交守卫 — 防止 Enter 提交与 onBlur 并发导致重复提交/双重退出编辑
  const commitGuardRef = useRef(false)

  // 菜单关闭时重置删除二次确认态
  useEffect(() => {
    if (contextMenuId !== conv.id && confirmingDelete) {
      setConfirmingDelete(false)
    }
  }, [contextMenuId, conv.id, confirmingDelete])

  // 上下文窗口占用指示器 — 窗口大小随活跃服务商变化（内置 DeepSeek = 1M）
  // 选中原始数值（而非整个 settings 对象）— 仅在窗口值变化时重渲染
  const CONTEXT_WINDOW = useStore((s) => getActiveContextWindow(s.settings))
  const isRunningBg = useStore((s) => Boolean(s.activeStreams[conv.id]))
  const ctxTokens = conv.contextTokens ?? 0
  const ctxPct = ctxTokens > 0 ? Math.min(100, (ctxTokens / CONTEXT_WINDOW) * 100) : 0
  const ctxToneClass = ctxPct >= 80
    ? 'text-state-error'
    : ctxPct >= 50
      ? 'text-state-warning'
      : 'text-text-muted'

  const startEditing = (): void => {
    setEditTitle(conv.title)
    commitGuardRef.current = false // 重置提交守卫，允许再次进入编辑
    setEditing(true)
    onContextMenu(null)
  }

  const commitRename = (): void => {
    // 防抖守卫必须在调用 onRename 之前执行：Enter 提交与 onBlur 并发时严格只提交一次
    if (commitGuardRef.current) return
    commitGuardRef.current = true
    const trimmed = editTitle.trim()
    if (trimmed && trimmed !== conv.title) {
      onRename(conv.id, trimmed)
    }
    setEditing(false)
  }

  const cancelEditing = (): void => {
    setEditing(false)
  }

  // 编辑模式自动聚焦
  useEffect(() => {
    if (editing && inputRef.current) {
      inputRef.current.focus()
      inputRef.current.select()
    }
  }, [editing])

  // 编辑模式下不显示按钮和上下文菜单
  if (editing) {
    return (
      <div className="relative px-3 py-2">
        <input
          ref={inputRef}
          value={editTitle}
          onChange={(e) => setEditTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitRename()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              cancelEditing()
            }
          }}
          onBlur={commitRename}
          className="w-full rounded-card border border-accent/40 bg-bg-elevated px-2 py-1 text-sm text-text-primary focus:border-accent focus-ring"
        />
      </div>
    )
  }

  return (
    <div className="relative my-0.5">
      <button
        onClick={() => onSelect(conv.id)}
        onContextMenu={(e) => {
          e.preventDefault()
          onContextMenu(contextMenuId === conv.id ? null : conv.id)
        }}
        className={`rail-item group flex w-full items-center gap-2.5 px-3 py-2 text-left text-[13px] leading-snug ${
          isActive
            ? 'rail-item--active'
            : 'text-text-secondary hover:text-text-primary'
        }`}
      >
        <span
          className={`h-2 w-2 shrink-0 rounded-full transition-colors ${
            isRunningBg
              ? 'bg-accent animate-pulse ring-2 ring-accent/30'
              : isActive
                ? 'bg-accent ring-2 ring-accent/20'
                : 'bg-transparent group-hover:bg-border-hover'
          }`}
          title={isRunningBg ? '后台运行中' : undefined}
        />
        <span className="truncate flex-1">{conv.title}</span>
        {isRunningBg && (
          <span className="shrink-0 text-[10px] font-medium text-accent">运行中</span>
        )}
        {!isRunningBg && ctxPct >= 1 && (
          <span
            className={`shrink-0 rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums group-hover:hidden ${
              isActive ? 'bg-bg-surface ' : ''
            }${ctxToneClass}`}
            title={`上下文占用 ${ctxPct.toFixed(1)}% (${ctxTokens.toLocaleString()} / ${CONTEXT_WINDOW.toLocaleString()})`}
          >
            {Math.round(ctxPct)}%
          </span>
        )}
        <span
          role="button"
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation()
            onContextMenu(contextMenuId === conv.id ? null : conv.id)
          }}
          className="hidden group-hover:inline-flex text-text-muted hover:text-text-primary shrink-0 rounded-control p-0.5 hover:bg-bg-hover"
        >
          <MoreHorizontal size={14} />
        </span>
      </button>
      {/* 右键菜单 */}
      {contextMenuId === conv.id && (
        <div
          className="popover-menu absolute left-0 top-full z-50 mt-1 w-full py-1 animate-scale-in"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            onClick={startEditing}
            className="flex w-full items-center gap-2 px-3 py-2 text-xs text-text-secondary hover:bg-bg-hover hover:text-text-primary transition-colors active:scale-[0.97]"
          >
            <Pencil size={11} /> 重命名
          </button>
          {confirmingDelete ? (
            <div className="border-t border-border-subtle px-2.5 py-2">
              <p className="mb-1.5 text-[11px] text-state-error">确认永久删除该会话？</p>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setConfirmingDelete(false)}
                  className="flex-1 rounded-control border border-border-subtle bg-bg-surface px-2 py-1 text-[11px] text-text-secondary hover:bg-bg-hover"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmingDelete(false)
                    onDelete(conv.id)
                    onContextMenu(null)
                  }}
                  className="flex-1 rounded-control bg-state-error px-2 py-1 text-[11px] font-medium text-white hover:opacity-90"
                >
                  确认删除
                </button>
              </div>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmingDelete(true)}
              className="flex w-full items-center gap-2 px-3 py-2 text-xs text-state-error hover:bg-state-error/10 transition-colors active:scale-[0.97]"
            >
              <Trash2 size={11} /> 删除
            </button>
          )}
        </div>
      )}
    </div>
  )
})
