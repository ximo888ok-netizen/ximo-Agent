import { Paperclip, AtSign, Globe, Infinity as InfinityIcon, ArrowUp, Square, Sparkles, Loader2, Undo2 } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { ModelSelector } from './ModelSelector'
import { ReasoningSlider } from './ReasoningSlider'
import { ComposerOptionsPopover } from './ComposerOptionsPopover'
import { AutoModeSelect } from './AutoModeSelect'
import type { AutoModeLevel } from '@shared/types'

interface ChatInputActionsProps {
  onAttachFile: () => Promise<void>
  onAtSign: () => void
  networkSearchOn: boolean
  onToggleNetwork: () => void
  autoModeLevel: AutoModeLevel
  onAutoModeChange: (next: AutoModeLevel) => void
  isStreaming: boolean
  streamingTokens: number | null
  text: string
  onSend: () => void
  onCancel: () => void
  currentMode: string
  onEnhancePrompt: () => void
  isEnhancing: boolean
  onUndoEnhance: () => void
  canUndo: boolean
  children?: React.ReactNode
}

export function ChatInputActions({
  onAttachFile, onAtSign,
  networkSearchOn, onToggleNetwork,
  autoModeLevel, onAutoModeChange,
  isStreaming, streamingTokens,
  text, onSend, onCancel,
  currentMode, onEnhancePrompt, isEnhancing, onUndoEnhance, canUndo,
  children,
}: ChatInputActionsProps): React.ReactElement {
  const longTask = useStore((s) => s.conversations.find((c) => c.id === s.currentConversationId)?.longTask ?? false)
  const setLongTask = useStore((s) => s.setLongTask)

  return (
    <div className="flex items-center justify-between gap-2 px-3 pb-2.5 pt-1.5">
      {/* 左侧：精简动作组 + 统一选项入口 + 审批与模式控件（单行基线对齐） */}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        <button
          type="button"
          onClick={() => void onAttachFile()}
          className="icon-btn flex h-8 w-7 shrink-0 items-center justify-center rounded-control"
          title="附加文件"
          aria-label="附加文件"
        >
          <Paperclip size={15} />
        </button>
        <button
          type="button"
          aria-label="@引用文件"
          onClick={onAtSign}
          className="icon-btn flex h-8 w-7 shrink-0 items-center justify-center rounded-control"
          title="@引用文件或桌面"
        >
          <AtSign size={15} />
        </button>
        {isEnhancing ? (
          <button
            type="button"
            aria-label="正在增强..."
            disabled
            className="icon-btn flex h-8 w-7 shrink-0 items-center justify-center rounded-control text-accent"
            title="正在增强..."
          >
            <Loader2 size={15} className="animate-spin" />
          </button>
        ) : canUndo ? (
          <button
            type="button"
            aria-label="撤销增强 — 恢复原始输入"
            onClick={onUndoEnhance}
            className="icon-btn flex h-8 w-7 shrink-0 items-center justify-center rounded-control text-accent"
            title="撤销增强 — 恢复原始输入"
          >
            <Undo2 size={15} />
          </button>
        ) : (
          <button
            type="button"
            aria-label="增强提示词 — AI 根据当前会话和模式优化你的输入"
            onClick={onEnhancePrompt}
            disabled={!text.trim()}
            className={`icon-btn flex h-8 w-7 shrink-0 items-center justify-center rounded-control ${
              text.trim() ? 'hover:text-accent' : 'opacity-35'
            }`}
            title="增强提示词 — AI 优化你的输入"
          >
            <Sparkles size={15} />
          </button>
        )}

        <span className="mx-0.5 h-4 w-px shrink-0 bg-border-subtle" aria-hidden="true" />

        <ComposerOptionsPopover
          currentMode={currentMode}
          networkSearchOn={networkSearchOn}
          onToggleNetwork={onToggleNetwork}
        />

        {/* 常驻固定：操作审批上展选择器 */}
        <AutoModeSelect level={autoModeLevel} onChange={onAutoModeChange} />

        {children}

        {/* 激活态轻提示胶囊：默认关闭时不占位，保持底栏极致通透 */}
        {networkSearchOn && (
          <button
            type="button"
            onClick={onToggleNetwork}
            className="flex h-6 items-center gap-1 rounded-control bg-accent/10 px-2 text-[11px] font-medium text-accent transition-colors hover:bg-accent/15"
            title="联网搜索已开启 — 点击关闭"
          >
            <Globe size={11} />
            <span>联网</span>
          </button>
        )}
        {longTask && (
          <button
            type="button"
            onClick={() => setLongTask(false)}
            className="flex h-6 items-center gap-1 rounded-control bg-accent/10 px-2 text-[11px] font-medium text-accent transition-colors hover:bg-accent/15"
            title="长任务模式已开启 — 点击恢复标准"
          >
            <InfinityIcon size={11} />
            <span>长任务</span>
          </button>
        )}
      </div>

      {/* 右侧：平雅微托盘（模型 + 推理档位）+ 主发送键 */}
      <div className="flex shrink-0 items-center gap-2">
        {streamingTokens !== null && isStreaming && (
          <span className="font-mono text-xs tabular-nums text-text-muted">
            {streamingTokens.toLocaleString()} tok
          </span>
        )}

        <div className="composer-tray flex items-center gap-0.5 p-0.5">
          <ModelSelector compact />
          <span className="mx-0.5 h-3.5 w-px bg-border-subtle" aria-hidden="true" />
          <ReasoningSlider compact />
        </div>

        {isStreaming ? (
          <button
            type="button"
            aria-label="取消"
            onClick={onCancel}
            className="btn-danger-solid flex h-9 w-9 shrink-0 items-center justify-center rounded-card"
            title="停止生成"
          >
            <Square size={12.5} fill="currentColor" />
          </button>
        ) : (
          <button
            type="button"
            aria-label="发送"
            onClick={onSend}
            disabled={!text.trim()}
            className="btn-liquid flex h-9 w-9 shrink-0 items-center justify-center rounded-card disabled:cursor-not-allowed disabled:opacity-35 disabled:shadow-none"
            title="发送 (Enter)"
          >
            <ArrowUp size={16} strokeWidth={2.3} />
          </button>
        )}
      </div>
    </div>
  )
}
