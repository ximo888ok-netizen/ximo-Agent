// ── ToolCard — 单个工具调用卡片 + 同类工具分组 ─────────────────────────
// Floating Sheet Studio 风格：克制中性完成态、等宽摘要/耗时、支持内嵌画面帧预览

import { memo, useEffect, useState } from 'react'
import {
  ChevronRight, Loader2, Check, CheckCircle, XCircle, Terminal, FileText,
  Search, Edit3, GitBranch, Cpu, Monitor, Layers, Database, Brain, Plug,
  FileSpreadsheet, Globe, Eye, Sparkles, Camera, Copy,
} from 'lucide-react'
import type { ToolItem, ToolGroupKind } from '@renderer/lib/transcriptTypes'
import { toolLabel, cleanShellSummary } from '@renderer/lib/transcriptAdapter/toolMeta'

const TOOL_ICONS: Record<string, React.ReactNode> = {
  file_read: <FileText size={13} />,
  file_write: <Edit3 size={13} />,
  file_edit: <Edit3 size={13} />,
  file_delete: <Edit3 size={13} />,
  multi_edit: <Edit3 size={13} />,
  move_file: <Edit3 size={13} />,
  file_list: <FileText size={13} />,
  file_search: <Search size={13} />,
  terminal_exec: <Terminal size={13} />,
  git_operations: <GitBranch size={13} />,
  web_search: <Globe size={13} />,
  web_fetch: <Globe size={13} />,
  web_research: <Globe size={13} />,
  web_cache: <Database size={13} />,
  project_context: <Search size={13} />,
  project_index: <Search size={13} />,
  code_execute: <Cpu size={13} />,
  code_lint: <CheckCircle size={13} />,
  code_format: <Edit3 size={13} />,
  code_review: <Eye size={13} />,
  computer_use: <Monitor size={13} />,
  wsl_desktop: <Layers size={13} />,
  desktop: <Monitor size={13} />,
  virtual_desktop: <Layers size={13} />,
  office_docs: <FileSpreadsheet size={13} />,
  vision_analyze: <Eye size={13} />,
  knowledge: <Database size={13} />,
  memory_update: <Brain size={13} />,
  mcp_discover: <Plug size={13} />,
  agent_expert: <Sparkles size={13} />,
  skill_invoke: <Sparkles size={13} />,
  skill_record: <Sparkles size={13} />,
  browser_navigate: <Globe size={13} />,
  browser_screenshot: <Camera size={13} />,
}

function toolIcon(name: string): React.ReactNode {
  return TOOL_ICONS[name] || <Cpu size={13} />
}

function prettyArgs(args: string): string {
  try {
    return JSON.stringify(JSON.parse(args), null, 2)
  } catch {
    return args
  }
}

function extractQuery(args: string): string {
  try {
    const parsed = JSON.parse(args) as Record<string, unknown>
    if (typeof parsed.command === 'string' && parsed.command.trim()) {
      return cleanShellSummary(parsed.command)
    }
    return String(
      parsed.query || parsed.question || parsed.url || parsed.path || parsed.filePath || parsed.window || parsed.action || ''
    )
  } catch {
    return ''
  }
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

export const ToolCard = memo(function ToolCard({ item, compact = false }: { item: ToolItem; compact?: boolean }): React.ReactElement {
  const isRunning = item.status === 'running'
  const isError = item.status === 'error'
  const [expanded, setExpanded] = useState(isError)
  const [zoomShot, setZoomShot] = useState(false)
  const [copiedKey, setCopiedKey] = useState<'args' | 'output' | null>(null)
  const query = item.summary || extractQuery(item.args)
  const durationLabel = formatDuration(item.durationMs)
  const hasDetails = Boolean(item.args || item.output || item.error || item.screenshot)

  // 工具从运行中转为失败时自动破壳展开，第一时间暴露报错摘要
  useEffect(() => {
    if (isError) setExpanded(true)
  }, [isError])

  const copyText = (key: 'args' | 'output', text: string): void => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 1600)
    })
  }

  return (
    <div className={`turn-tool${compact ? ' turn-tool--compact' : ''}${expanded ? ' turn-tool--expanded' : ''}`} data-status={item.status}>
      <button
        type="button"
        className="turn-tool__head"
        onClick={() => hasDetails && setExpanded((v) => !v)}
        aria-expanded={hasDetails ? expanded : undefined}
      >
        <span className={`turn-tool__icon turn-tool__icon--${item.status}`}>
          {isRunning ? (
            <Loader2 size={12.5} className="animate-spin" />
          ) : isError ? (
            <XCircle size={12.5} />
          ) : (
            toolIcon(item.name)
          )}
        </span>
        <span className="turn-tool__label">{toolLabel(item.name)}</span>
        {query && <span className="turn-tool__query">{query}</span>}
        <span className={`turn-tool__status${isRunning ? ' turn-tool__status--running' : isError ? ' turn-tool__status--error' : ''}`}>
          {item.screenshot && <Camera size={11} className="turn-tool__shot-badge" aria-label="含画面帧" />}
          {durationLabel && <span className="turn-tool__dur">{durationLabel}</span>}
          {isRunning ? (
            <span>执行中</span>
          ) : isError ? (
            <span>失败</span>
          ) : !durationLabel ? (
            <Check size={11} className="turn-tool__done-check" aria-label="完成" />
          ) : null}
          {hasDetails && (
            <ChevronRight size={11} className={`turn-tool__chevron${expanded ? ' turn-tool__chevron--open' : ''}`} />
          )}
        </span>
      </button>
      {expanded && hasDetails && (
        <div className="turn-tool__body">
          {item.screenshot && (
            <div className="turn-tool__section">
              <div className="turn-tool__section-head">
                <span className="turn-tool__section-label">画面帧</span>
                <button type="button" className="turn-tool__copy" onClick={() => setZoomShot((z) => !z)}>
                  {zoomShot ? '收起尺寸' : '放大查看'}
                </button>
              </div>
              <div className={`turn-tool__shot-wrap${zoomShot ? ' turn-tool__shot-wrap--zoom' : ''}`}>
                <img
                  src={item.screenshot}
                  alt={`${toolLabel(item.name)} 画面帧`}
                  className="turn-tool__shot"
                  onClick={() => setZoomShot((z) => !z)}
                />
              </div>
            </div>
          )}
          {item.args && (
            <div className="turn-tool__section">
              <div className="turn-tool__section-head">
                <span className="turn-tool__section-label">参数</span>
                <button type="button" className="turn-tool__copy" onClick={() => copyText('args', prettyArgs(item.args))}>
                  {copiedKey === 'args' ? <Check size={11} /> : <Copy size={11} />}
                  <span>{copiedKey === 'args' ? '已复制' : '复制'}</span>
                </button>
              </div>
              <pre className="turn-tool__code">{prettyArgs(item.args)}</pre>
            </div>
          )}
          {item.output && (
            <div className="turn-tool__section">
              <div className="turn-tool__section-head">
                <span className="turn-tool__section-label">输出</span>
                <button type="button" className="turn-tool__copy" onClick={() => copyText('output', item.output!)}>
                  {copiedKey === 'output' ? <Check size={11} /> : <Copy size={11} />}
                  <span>{copiedKey === 'output' ? '已复制' : '复制'}</span>
                </button>
              </div>
              <pre className="turn-tool__output">{item.output.slice(0, 2000)}{item.output.length > 2000 ? '\n…（截断）' : ''}</pre>
            </div>
          )}
          {item.error && (
            <div className="turn-tool__section">
              <span className="turn-tool__section-label">错误</span>
              <pre className="turn-tool__error">{item.error}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
})

// ── ToolGroup — 同类连续工具分组（≥2 项才分组） ─────────────────────────

function groupTitle(kind: ToolGroupKind): string {
  switch (kind) {
    case 'explore': return '探索'
    case 'modify': return '修改'
    case 'delegate': return '委派'
    case 'shell': return '终端'
  }
}

export const ToolGroup = memo(function ToolGroup({
  kind,
  items,
  compact = false,
}: {
  kind: ToolGroupKind
  items: ToolItem[]
  compact?: boolean
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const doneCount = items.filter((i) => i.status === 'done').length
  const errorCount = items.filter((i) => i.status === 'error').length
  const runningCount = items.filter((i) => i.status === 'running').length

  const summaries = items.map((i) => i.summary || extractQuery(i.args)).filter(Boolean)
  const summaryText = summaries.slice(0, 2).join(' · ') + (summaries.length > 2 ? ` 等 ${summaries.length} 项` : '')

  return (
    <div className={`tool-group${compact ? ' tool-group--compact' : ''}${open ? ' tool-group--open' : ''}`} data-has-error={errorCount > 0 ? '' : undefined}>
      <button
        type="button"
        className="tool-group__head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className={`tool-group__icon${runningCount > 0 ? ' tool-group__icon--running' : errorCount > 0 ? ' tool-group__icon--error' : ''}`}>
          {runningCount > 0 ? <Loader2 size={12} className="animate-spin" /> : errorCount > 0 ? <XCircle size={12} /> : <Check size={12} />}
        </span>
        <span className="tool-group__label">{groupTitle(kind)}</span>
        <span className="tool-group__count">{items.length}</span>
        {summaryText && <span className="tool-group__summary">{summaryText}</span>}
        <span className={`tool-group__status${errorCount > 0 ? ' tool-group__status--error' : ''}`}>
          {runningCount > 0 ? '执行中…' : errorCount > 0 ? `${errorCount} 项失败` : `${doneCount}/${items.length}`}
          <ChevronRight size={11} className={`tool-group__chevron${open ? ' tool-group__chevron--open' : ''}`} />
        </span>
      </button>
      {open && (
        <div className="tool-group__body">
          {items.map((item) => (
            <ToolCard key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  )
})

// ── ReadOnlyBatch — 只读工具批量折叠 ───────────────────────────────────

export const ReadOnlyBatch = memo(function ReadOnlyBatch({ items }: { items: ToolItem[] }): React.ReactElement {
  const [open, setOpen] = useState(false)
  const readCount = items.filter((i) => i.name === 'file_read' || i.name === 'file_list').length
  const searchCount = items.filter((i) => i.name === 'file_search' || i.name === 'web_search' || i.name === 'web_fetch').length

  const parts: string[] = []
  if (readCount > 0) parts.push(`${readCount} 次读取`)
  if (searchCount > 0) parts.push(`${searchCount} 次搜索`)
  const otherCount = items.length - readCount - searchCount
  if (otherCount > 0) parts.push(`${otherCount} 次查阅`)
  const label = parts.join(' · ')

  if (!label || items.length === 0) return <></>

  return (
    <div className={`readonly-batch${open ? ' readonly-batch--open' : ''}`}>
      <button
        type="button"
        className="readonly-batch__head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <ChevronRight size={12} className={`readonly-batch__chevron${open ? ' readonly-batch__chevron--open' : ''}`} />
        <span className="readonly-batch__label">{label}</span>
      </button>
      {open && (
        <div className="readonly-batch__body">
          {items.map((item) => (
            <ToolCard key={item.id} item={item} />
          ))}
        </div>
      )}
    </div>
  )
})
