import type React from 'react'
import { ChevronDown, ChevronRight, Terminal, Globe, Power, Trash2 } from 'lucide-react'
import type { McpServerConfig } from '@shared/types'
import { formatServerConfig } from './mcp-helpers'

interface McpServerCardProps {
  server: McpServerConfig
  expanded: boolean
  onToggleExpand: () => void
  onToggle: (id: string) => void
  onDelete: (id: string) => void
}

/** 单个 MCP 服务器卡片 — 传输图标 + 名称 + 启停 + 展开详情 */
export function McpServerCard({ server, expanded, onToggleExpand, onToggle, onDelete }: McpServerCardProps): React.ReactElement {
  return (
    <div
      className={`group rounded-card border transition-colors ${
        server.enabled
          ? 'border-border-subtle bg-bg-surface-soft hover:border-border-DEFAULT hover:bg-bg-surface'
          : 'border-border-subtle bg-bg-surface-soft opacity-60'
      }`}
    >
      <div className="flex items-center gap-2.5 px-3.5 py-2.5">
        {/* 展开/折叠 */}
        <button
          type="button"
          onClick={onToggleExpand}
          className="text-text-muted transition-colors hover:text-text-primary"
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>

        {/* 传输方式图标 */}
        <div className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-control ${
          server.transport === 'stdio'
            ? 'bg-state-info/10 text-state-info'
            : 'bg-accent/10 text-accent'
        }`}>
          {server.transport === 'stdio' ? <Terminal size={13} /> : <Globe size={13} />}
        </div>

        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-text-primary">{server.name}</p>
          <p className="truncate font-mono text-caption text-text-muted">
            {server.transport === 'stdio'
              ? `${server.command || ''} ${(server.args || []).join(' ')}`
              : server.url || ''
            }
          </p>
        </div>

        {/* 传输标签 */}
        <span className={`rounded-control px-2 py-0.5 font-mono text-caption font-medium uppercase ${
          server.transport === 'stdio'
            ? 'bg-state-info/10 text-state-info'
            : 'bg-accent/10 text-accent'
        }`}>
          {server.transport}
        </span>

        {/* 启用/禁用 */}
        <button
          type="button"
          onClick={() => onToggle(server.id)}
          className={`icon-btn rounded-control p-1.5 transition-colors ${
            server.enabled
              ? 'text-state-success hover:bg-state-success/10'
              : 'text-text-muted hover:bg-bg-hover'
          }`}
          title={server.enabled ? '已启用 — 点击禁用' : '已禁用 — 点击启用'}
        >
          <Power size={13} />
        </button>

        {/* 删除 */}
        <button
          type="button"
          onClick={() => onDelete(server.id)}
          className="icon-btn rounded-control p-1.5 text-text-muted opacity-0 transition-opacity hover:text-state-error group-hover:opacity-100"
          title="删除"
        >
          <Trash2 size={13} />
        </button>
      </div>

      {/* 展开详情 */}
      {expanded && (
        <div className="border-t border-border-subtle px-3 py-2">
          <pre className="max-h-40 overflow-y-auto whitespace-pre-wrap rounded-control bg-bg-elevated-soft p-2 text-caption leading-relaxed text-text-secondary font-mono">
            {JSON.stringify(formatServerConfig(server), null, 2)}
          </pre>
          <div className="mt-2 text-caption text-text-muted">
            导入于 {new Date(server.importedAt).toLocaleString()}
          </div>
        </div>
      )}
    </div>
  )
}
