/**
 * FileDiffCard — 专用文件变更事件组件（接管 file_edit / multi_edit / file_write / file_delete / move_file）
 *
 * 告别原始 JSON 参数堆叠：
 * - 单行头部直接呈现文件名 + 路径微标 + 红绿变更统计（+N -M）+ 耗时
 * - 展开呈现轻量红绿行级 Unified Diff 视图（含一键复制变更后内容与目录定位）
 * - 执行失败自动破壳展开紧凑错误摘要（TRAE SOLO 风格）
 */

import { memo, useEffect, useMemo, useState } from 'react'
import {
  FileEdit, FilePlus2, FileMinus2, ArrowRightLeft, ChevronRight,
  Loader2, XCircle, Check, Copy,
} from 'lucide-react'
import type { ToolItem } from '@renderer/lib/transcriptTypes'

export interface DiffLine {
  kind: 'ctx' | 'add' | 'del'
  text: string
}

export interface ParsedFileDiff {
  action: 'edit' | 'write' | 'delete' | 'move'
  fileName: string
  dirHint: string
  fullPath: string
  targetPath?: string
  lines: DiffLine[]
  added: number
  removed: number
  truncated: boolean
  afterText?: string
}

const MAX_DIFF_LINES = 160

/** 轻量行级 diff（无重型外部依赖，大文本自动截断保护 60FPS 滚动） */
export function computeLineDiff(oldText: string, newText: string): { lines: DiffLine[]; added: number; removed: number; truncated: boolean } {
  const a = oldText ? oldText.replace(/\r\n/g, '\n').split('\n') : []
  const b = newText ? newText.replace(/\r\n/g, '\n').split('\n') : []

  // 若完全是新建写入，直接全行标绿
  if (a.length === 0) {
    const truncated = b.length > MAX_DIFF_LINES
    return {
      lines: b.slice(0, MAX_DIFF_LINES).map((text) => ({ kind: 'add', text })),
      added: b.length,
      removed: 0,
      truncated,
    }
  }
  // 若完全删除
  if (b.length === 0) {
    const truncated = a.length > MAX_DIFF_LINES
    return {
      lines: a.slice(0, MAX_DIFF_LINES).map((text) => ({ kind: 'del', text })),
      added: 0,
      removed: a.length,
      truncated,
    }
  }

  // 去掉公共首尾行，聚焦真正变动区域
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length - 1
  let endB = b.length - 1
  while (endA >= start && endB >= start && a[endA] === b[endB]) {
    endA--
    endB--
  }

  const out: DiffLine[] = []
  let added = 0
  let removed = 0

  // 保留变动前最多 2 行上下文
  const ctxBefore = Math.max(0, start - 2)
  for (let i = ctxBefore; i < start; i++) out.push({ kind: 'ctx', text: a[i] })

  for (let i = start; i <= endA; i++) {
    out.push({ kind: 'del', text: a[i] })
    removed++
  }
  for (let i = start; i <= endB; i++) {
    out.push({ kind: 'add', text: b[i] })
    added++
  }

  // 保留变动后最多 2 行上下文
  const ctxAfterEnd = Math.min(a.length, endA + 3)
  for (let i = endA + 1; i < ctxAfterEnd; i++) out.push({ kind: 'ctx', text: a[i] })

  const truncated = out.length > MAX_DIFF_LINES
  return {
    lines: truncated ? out.slice(0, MAX_DIFF_LINES) : out,
    added,
    removed,
    truncated,
  }
}

function splitPathParts(rawPath: string): { fileName: string; dirHint: string } {
  const normalized = rawPath.replace(/\\/g, '/').trim()
  if (!normalized) return { fileName: '未命名文件', dirHint: '' }
  const parts = normalized.split('/').filter(Boolean)
  const fileName = parts[parts.length - 1] || normalized
  const dirParts = parts.slice(Math.max(0, parts.length - 3), -1)
  return { fileName, dirHint: dirParts.join('/') }
}

/** 从 ToolItem.args 提取结构化文件变更详情 */
export function parseFileDiffFromTool(item: ToolItem): ParsedFileDiff {
  let parsed: Record<string, unknown> = {}
  try {
    parsed = JSON.parse(item.args || '{}') as Record<string, unknown>
  } catch { /* ignore */ }

  const fullPath = String(parsed.path || parsed.filePath || parsed.source || parsed.from || '')
  const targetPath = String(parsed.destination || parsed.to || parsed.newPath || '')
  const { fileName, dirHint } = splitPathParts(fullPath)

  if (item.name === 'file_delete') {
    return {
      action: 'delete',
      fileName,
      dirHint,
      fullPath,
      lines: [{ kind: 'del', text: `删除文件: ${fullPath || fileName}` }],
      added: 0,
      removed: 1,
      truncated: false,
    }
  }

  if (item.name === 'move_file') {
    const destName = splitPathParts(targetPath).fileName
    return {
      action: 'move',
      fileName: targetPath ? `${fileName} → ${destName}` : fileName,
      dirHint,
      fullPath,
      targetPath,
      lines: [
        { kind: 'del', text: fullPath },
        { kind: 'add', text: targetPath || '(目标路径)' },
      ],
      added: 1,
      removed: 1,
      truncated: false,
    }
  }

  if (item.name === 'file_write') {
    const content = String(parsed.content ?? '')
    const diff = computeLineDiff('', content)
    return {
      action: 'write',
      fileName,
      dirHint,
      fullPath,
      ...diff,
      afterText: content,
    }
  }

  if (item.name === 'multi_edit' && Array.isArray(parsed.edits)) {
    const allLines: DiffLine[] = []
    let added = 0
    let removed = 0
    let truncated = false
    for (const rawEdit of parsed.edits) {
      const e = rawEdit as Record<string, unknown>
      const oldStr = String(e.old_str ?? e.oldString ?? e.oldText ?? e.target ?? e.search ?? '')
      const newStr = String(e.new_str ?? e.newString ?? e.newText ?? e.replacement ?? e.replace ?? '')
      const d = computeLineDiff(oldStr, newStr)
      added += d.added
      removed += d.removed
      if (allLines.length < MAX_DIFF_LINES) {
        if (allLines.length > 0) allLines.push({ kind: 'ctx', text: '···' })
        allLines.push(...d.lines)
      }
      if (d.truncated || allLines.length > MAX_DIFF_LINES) truncated = true
    }
    return {
      action: 'edit',
      fileName,
      dirHint,
      fullPath,
      lines: allLines.slice(0, MAX_DIFF_LINES),
      added,
      removed,
      truncated,
    }
  }

  // file_edit
  const oldStr = String(parsed.old_str ?? parsed.oldString ?? parsed.oldText ?? parsed.target ?? parsed.search ?? '')
  const newStr = String(parsed.new_str ?? parsed.newString ?? parsed.newText ?? parsed.replacement ?? parsed.replace ?? '')
  const diff = computeLineDiff(oldStr, newStr)
  return {
    action: 'edit',
    fileName,
    dirHint,
    fullPath,
    ...diff,
    afterText: newStr,
  }
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

export const FileDiffCard = memo(function FileDiffCard({
  item,
  compact = true,
  defaultExpanded = false,
}: {
  item: ToolItem
  compact?: boolean
  defaultExpanded?: boolean
}): React.ReactElement {
  const isError = item.status === 'error'
  const isRunning = item.status === 'running'
  const [expanded, setExpanded] = useState(defaultExpanded || isError)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (isError) setExpanded(true)
  }, [isError])

  const diff = useMemo(() => parseFileDiffFromTool(item), [item])
  const durationLabel = formatDuration(item.durationMs)
  const hasBody = diff.lines.length > 0 || Boolean(item.error) || Boolean(item.output)

  const ActionIcon = diff.action === 'write'
    ? FilePlus2
    : diff.action === 'delete'
      ? FileMinus2
      : diff.action === 'move'
        ? ArrowRightLeft
        : FileEdit

  const actionVerb = diff.action === 'write'
    ? '写入'
    : diff.action === 'delete'
      ? '删除'
      : diff.action === 'move'
        ? '移动'
        : '修改'

  const handleCopy = (): void => {
    const text = diff.afterText ?? diff.lines.filter((l) => l.kind !== 'del').map((l) => l.text).join('\n')
    void navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    })
  }

  return (
    <div
      className={`ev-card ev-diff${compact ? ' ev-card--compact' : ''}${expanded ? ' ev-card--open' : ''}`}
      data-status={item.status}
    >
      <button
        type="button"
        className="ev-card__head"
        onClick={() => hasBody && setExpanded((v) => !v)}
        aria-expanded={hasBody ? expanded : undefined}
      >
        <span className={`ev-card__icon ev-card__icon--${item.status}`}>
          {isRunning ? <Loader2 size={12.5} className="animate-spin" /> : isError ? <XCircle size={12.5} /> : <ActionIcon size={12.5} />}
        </span>
        <span className="ev-card__verb">{actionVerb}</span>
        <span className="ev-diff__filename" title={diff.fullPath || diff.fileName}>{diff.fileName}</span>
        {diff.dirHint && <span className="ev-diff__dir">{diff.dirHint}</span>}
        <span className="ev-card__right">
          {diff.added > 0 && <span className="ev-diff__stat ev-diff__stat--add">+{diff.added}</span>}
          {diff.removed > 0 && <span className="ev-diff__stat ev-diff__stat--del">-{diff.removed}</span>}
          {durationLabel && <span className="ev-card__dur">{durationLabel}</span>}
          {isRunning ? (
            <span className="ev-card__state ev-card__state--running">执行中</span>
          ) : isError ? (
            <span className="ev-card__state ev-card__state--error">失败</span>
          ) : null}
          {hasBody && <ChevronRight size={11} className={`ev-card__chevron${expanded ? ' ev-card__chevron--open' : ''}`} />}
        </span>
      </button>

      {expanded && hasBody && (
        <div className="ev-card__body">
          {(item.error || (isError && item.output)) && (
            <div className="ev-error-strip">
              <XCircle size={12} className="ev-error-strip__icon" />
              <pre className="ev-error-strip__text">{(item.error || item.output || '').slice(0, 480)}</pre>
            </div>
          )}
          {diff.lines.length > 0 && (
            <div className="ev-diff__viewer">
              <div className="ev-diff__toolbar">
                <span className="ev-diff__path">{diff.fullPath || diff.fileName}</span>
                <button type="button" className="ev-mini-btn" onClick={handleCopy}>
                  {copied ? <Check size={11} /> : <Copy size={11} />}
                  <span>{copied ? '已复制' : '复制内容'}</span>
                </button>
              </div>
              <div className="ev-diff__lines">
                {diff.lines.map((line, i) => (
                  <div key={i} className={`ev-diff__line ev-diff__line--${line.kind}`}>
                    <span className="ev-diff__gutter" aria-hidden>
                      {line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}
                    </span>
                    <span className="ev-diff__code">{line.text || ' '}</span>
                  </div>
                ))}
                {diff.truncated && (
                  <div className="ev-diff__trunc">… 仅展示前 {MAX_DIFF_LINES} 行变更</div>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
})
