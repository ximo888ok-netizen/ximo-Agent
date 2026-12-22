import { X, Server } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { McpListPanel } from '@renderer/components/office/McpListPanel'

/**
 * McpPanel — MCP 服务器管理浮层
 *
 * 从右侧栏 tab 迁出为独立浮层，与 AI 专家库 / 记忆 / 知识库 保持一致的入口形态。
 */
export function McpPanel(): React.ReactElement | null {
  const showMcpPanel = useStore((s) => s.showMcpPanel)
  const setShowMcpPanel = useStore((s) => s.setShowMcpPanel)

  if (!showMcpPanel) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[6px] animate-fade-in"
      onClick={() => setShowMcpPanel(false)}
    >
      <div
        className="glass-panel flex h-[76vh] w-[760px] max-w-[95vw] flex-col overflow-hidden animate-fade-scale"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 标题栏 */}
        <div className="flex items-center justify-between border-b border-border-subtle px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-card border border-border-subtle bg-bg-surface-soft text-accent">
              <Server size={16} />
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-text-primary">MCP 服务器</h2>
              <p className="mt-0.5 text-xs text-text-muted">导入 mcpServers JSON · 兼容 Cursor / Claude Code / Cline</p>
            </div>
          </div>
          <button type="button" onClick={() => setShowMcpPanel(false)} className="icon-btn rounded-control p-1.5" aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          <McpListPanel />
        </div>
      </div>
    </div>
  )
}
