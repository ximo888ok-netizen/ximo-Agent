import { useCallback, useMemo } from 'react'
import { useStore } from '@renderer/store/useStore'
import { MODE_CONFIGS } from '@renderer/modes'
import { ModeWelcome } from '@renderer/components/shared/ModeWelcome'
import { ErrorBanner } from '@renderer/components/shared/ErrorBanner'
import { Transcript } from '@renderer/components/transcript/Transcript'
import { adaptMessages, buildLiveStream } from '@renderer/lib/transcriptAdapter'
import { getModelShortLabel } from '@shared/models'
import type { Mode, ChatMessage } from '@shared/types'

/**
 * OfficeLayout — 办公模式
 *
 * 会话区与 Coding / Design 共用 `Transcript`（同一套渲染）：
 * 思考与工具按真实发生顺序交错、扁平流出、折叠收起。
 * 之前这里走的是旧的 `MessageItem` 逐条渲染，三个模式各长一个样。
 * 空态仍保留模式专属的 ModeWelcome —— 那是有意的入口设计，不属于会话渲染。
 */
export function OfficeLayout(): React.ReactElement {
  // 精确选择当前会话 — 避免订阅整个 conversations 数组
  const conversation = useStore((s) => s.conversations.find((c) => c.id === s.currentConversationId) ?? null)
  const currentMode = useStore((s) => s.currentMode)
  const isStreaming = useStore((s) => s.isStreaming)
  const streamingContent = useStore((s) => s.streamingContent)
  const streamingReasoning = useStore((s) => s.streamingReasoning)
  const streamingConversationId = useStore((s) => s.streamingConversationId)
  const streamingToolCalls = useStore((s) => s.streamingToolCalls)
  const streamingAssistantId = useStore((s) => s.streamingAssistantId)
  const streamingSegments = useStore((s) => s.streamingSegments)
  const activeStreamStartedAt = useStore((s) => (s.currentConversationId ? s.activeStreams[s.currentConversationId]?.startedAt : undefined))
  const error = useStore((s) => s.error)
  const regenerate = useStore((s) => s.regenerate)
  const editMessage = useStore((s) => s.editMessage)
  const clearDraft = useStore((s) => s.clearDraft)
  const sendMessage = useStore((s) => s.sendMessage)
  const fontSize = useStore((s) => s.settings?.fontSize) ?? 'md'
  const projectPath = useStore((s) => s.projectPath)

  const handleExportDoc = (format: 'md' | 'doc' = 'md'): void => {
    if (!conversation) return
    const lastAssistant = [...conversation.messages].reverse().find((m) => m.role === 'assistant' && m.content)
    if (!lastAssistant) return
    const baseName = conversation.title || 'ximo-doc'
    if (format === 'doc') {
      const escaped = lastAssistant.content
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/\n/g, '<br/>')
      const wordHtml = `<!DOCTYPE html><html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word"><head><meta charset="utf-8"><title>${baseName}</title><style>body{font-family:"Microsoft YaHei",sans-serif;line-height:1.75;padding:32px;color:#111827;}</style></head><body>${escaped}</body></html>`
      const blob = new Blob([wordHtml], { type: 'application/msword;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = `${baseName}.doc`
      a.click()
      URL.revokeObjectURL(url)
      return
    }
    const blob = new Blob([lastAssistant.content], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${baseName}.md`
    a.click()
    URL.revokeObjectURL(url)
  }

  const isEmpty = !conversation || conversation.messages.length === 0
  const isStreamingThis = isStreaming && streamingConversationId === conversation?.id

  // ── 适配：ChatMessage[] → 扁平 TranscriptItem[] ──
  const items = useMemo(() => {
    if (!conversation) return []
    return adaptMessages(
      conversation.messages,
      isStreamingThis ? streamingToolCalls : undefined,
      isStreamingThis ? streamingAssistantId : undefined,
      isStreamingThis ? streamingSegments : undefined,
    )
  }, [conversation, isStreamingThis, streamingToolCalls, streamingAssistantId, streamingSegments])

  // ── 流式 LiveStream ──
  const live = useMemo(() => {
    if (!isStreamingThis || !conversation) return undefined
    const lastAssistantId = conversation.messages[conversation.messages.length - 1]?.id
    if (!lastAssistantId) return undefined
    return buildLiveStream(lastAssistantId, streamingContent, streamingReasoning)
  }, [isStreamingThis, conversation, streamingContent, streamingReasoning])

  // ── 编辑消息回调 ──
  const handleEditMessage = useCallback((turn: number, text: string) => {
    if (!conversation) return
    const target = conversation.messages.filter((m: ChatMessage) => m.role === 'user')[turn]
    if (target) {
      editMessage(target.id)
      clearDraft()
      void sendMessage(text, target.slashCommand ? { slashCommand: target.slashCommand } : undefined)
    }
  }, [conversation, editMessage, clearDraft, sendMessage])

  // 主入口状态 — 只展示内容，输入框由 GlobalChatInput 统一管理
  if (isEmpty) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="flex flex-1 flex-col items-center justify-center px-6 py-10">
          <ModeWelcome
            icon={MODE_CONFIGS.office.icon}
            title={MODE_CONFIGS.office.name}
            description={MODE_CONFIGS.office.description}
            projectPath={projectPath}
          />
        </div>

        {error && <ErrorBanner message={error} />}
      </div>
    )
  }

  // 对话状态 — 只展示消息列表，输入框由 GlobalChatInput 管理
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ChatHeader mode={(conversation?.mode ?? currentMode) as Mode} title={conversation?.title} onExport={handleExportDoc} />
      {/* 包一层只为把字号设置（--chat-font-size）传下去，布局类与 CodingLayout 保持一致 */}
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col chat-fs-${fontSize}`}>
        <Transcript
          items={items}
          live={live}
          running={isStreamingThis}
          turnStartAt={isStreamingThis ? (activeStreamStartedAt ?? conversation?.messages[conversation.messages.length - 1]?.timestamp ?? Date.now()) : undefined}
          onEditMessage={handleEditMessage}
          onRegenerate={regenerate}
          canRegenerate={!isStreamingThis}
        />
      </div>
      {error && <ErrorBanner message={error} />}
    </div>
  )
}

function ChatHeader({ mode, title, onExport }: { mode: Mode; title?: string; onExport: (format?: 'md' | 'doc') => void }): React.ReactElement {
  const thinkingMode = useStore((s) => s.settings?.thinkingMode)
  const model = useStore((s) => s.settings?.model)
  const config = MODE_CONFIGS[mode]
  return (
    <div className="flex h-11 shrink-0 items-center justify-between border-b border-border-subtle bg-bg-surface px-5">
      <div className="flex min-w-0 items-center gap-2 no-drag">
        <span className="text-[13px] font-medium text-text-secondary">{config.name}</span>
        {title && <><span className="text-text-quaternary">/</span><span className="truncate text-[13px] font-medium text-text-primary">{title}</span></>}
      </div>
      <div className="flex shrink-0 items-center gap-2 no-drag">
        <button aria-label="导出为 Markdown" onClick={() => onExport('md')} className="btn-ghost rounded-control px-2 py-1 text-xs font-medium" title="导出最后一条回复为 Markdown">
          导出 MD
        </button>
        <button aria-label="导出为 Word 文档" onClick={() => onExport('doc')} className="btn-ghost rounded-control px-2 py-1 text-xs font-medium" title="导出为 Word 可打开文档 (.doc)">
          导出 Word
        </button>
        {thinkingMode !== undefined && model && <span className="rounded-control border border-border-subtle bg-bg-surface-soft px-2.5 py-1 font-mono text-caption tabular-nums text-text-muted">{thinkingMode ? '思考' : '快速'} · {getModelShortLabel(model)}</span>}
      </div>
    </div>
  )
}
