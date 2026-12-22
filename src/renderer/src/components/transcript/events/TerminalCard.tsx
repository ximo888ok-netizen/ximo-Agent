/**
 * TerminalCard — 专用终端/代码执行事件组件（接管 terminal_exec / code_execute / git_operations）
 *
 * - 单行头部展示清洗后的核心命令 + 退出码微标（exit 0 淡灰 / exit N 语义红）+ 耗时
 * - 展开呈现暗色等宽微终端输出窗（限高 220px + 一键复制命令/输出）
 * - 报错自动破壳展开，直接聚焦尾部关键错误行（TRAE SOLO 风格）
 */

import { memo, useEffect, useMemo, useState } from 'react'
import { Terminal, GitBranch, Cpu, ChevronRight, Loader2, XCircle, Check, Copy } from 'lucide-react'
import type { ToolItem } from '@renderer/lib/transcriptTypes'
import { cleanShellSummary } from '@renderer/lib/transcriptAdapter/toolMeta'

export interface ParsedTerminalInfo {
  rawCommand: string
  displayCommand: string
  exitCode: number | null
  outputTail: string
  fullOutput: string
}

export function parseTerminalFromTool(item: ToolItem): ParsedTerminalInfo {
  let rawCommand = ''
  try {
    const parsed = JSON.parse(item.args || '{}') as Record<string, unknown>
    rawCommand = String(parsed.command || parsed.code || parsed.subcommand || parsed.action || parsed.jobId || '').trim()
  } catch {
    rawCommand = item.args || ''
  }

  const displayCommand = rawCommand ? cleanShellSummary(rawCommand) : (item.summary || item.name)
  const fullOutput = (item.output || item.error || '').trim()

  // 从输出中提取常见退出码（exit code: N / 退出码: N）
  let exitCode: number | null = null
  const exitMatch = fullOutput.match(/(?:exit\s*code|退出码|returned\s+code)[:：\s]+(-?\d+)/i)
  if (exitMatch) {
    exitCode = Number(exitMatch[1])
  } else if (item.status === 'error') {
    exitCode = 1
  } else if (item.status === 'done') {
    exitCode = 0
  }

  // 报错自动破壳时聚焦尾部最关键的 8 行
  const lines = fullOutput.split('\n')
  const outputTail = lines.length > 10 ? lines.slice(-10).join('\n') : fullOutput

  return { rawCommand, displayCommand, exitCode, outputTail, fullOutput }
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

export const TerminalCard = memo(function TerminalCard({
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
  const [copiedKey, setCopiedKey] = useState<'cmd' | 'out' | null>(null)

  useEffect(() => {
    if (isError) setExpanded(true)
  }, [isError])

  const info = useMemo(() => parseTerminalFromTool(item), [item])
  const durationLabel = formatDuration(item.durationMs)
  const hasBody = Boolean(info.fullOutput || info.rawCommand)

  const IconComp = item.name === 'git_operations' ? GitBranch : item.name === 'code_execute' ? Cpu : Terminal

  const copyText = (key: 'cmd' | 'out', text: string): void => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((c) => (c === key ? null : c)), 1500)
    })
  }

  return (
    <div
      className={`ev-card ev-term${compact ? ' ev-card--compact' : ''}${expanded ? ' ev-card--open' : ''}`}
      data-status={item.status}
    >
      <button
        type="button"
        className="ev-card__head"
        onClick={() => hasBody && setExpanded((v) => !v)}
        aria-expanded={hasBody ? expanded : undefined}
      >
        <span className={`ev-card__icon ev-card__icon--${item.status}`}>
          {isRunning ? <Loader2 size={12.5} className="animate-spin" /> : isError ? <XCircle size={12.5} /> : <IconComp size={12.5} />}
        </span>
        <span className="ev-term__prompt" aria-hidden>$</span>
        <span className="ev-term__cmd" title={info.rawCommand || info.displayCommand}>
          {info.displayCommand}
        </span>
        <span className="ev-card__right">
          {!isRunning && info.exitCode !== null && (
            <span className={`ev-term__exit${info.exitCode !== 0 ? ' ev-term__exit--err' : ''}`}>
              exit {info.exitCode}
            </span>
          )}
          {durationLabel && <span className="ev-card__dur">{durationLabel}</span>}
          {isRunning && <span className="ev-card__state ev-card__state--running">运行中</span>}
          {hasBody && <ChevronRight size={11} className={`ev-card__chevron${expanded ? ' ev-card__chevron--open' : ''}`} />}
        </span>
      </button>

      {expanded && hasBody && (
        <div className="ev-card__body">
          <div className="ev-term__console">
            <div className="ev-term__console-bar">
              <span className="ev-term__console-cmd">$ {info.rawCommand || info.displayCommand}</span>
              <div className="ev-term__console-actions">
                {info.rawCommand && (
                  <button type="button" className="ev-mini-btn ev-mini-btn--dark" onClick={() => copyText('cmd', info.rawCommand)}>
                    {copiedKey === 'cmd' ? <Check size={10.5} /> : <Copy size={10.5} />}
                    <span>{copiedKey === 'cmd' ? '已复制' : '命令'}</span>
                  </button>
                )}
                {info.fullOutput && (
                  <button type="button" className="ev-mini-btn ev-mini-btn--dark" onClick={() => copyText('out', info.fullOutput)}>
                    {copiedKey === 'out' ? <Check size={10.5} /> : <Copy size={10.5} />}
                    <span>{copiedKey === 'out' ? '已复制' : '输出'}</span>
                  </button>
                )}
              </div>
            </div>
            {info.fullOutput ? (
              <pre className={`ev-term__out${isError ? ' ev-term__out--err' : ''}`}>
                {info.fullOutput.slice(0, 3000)}
                {info.fullOutput.length > 3000 ? '\n…（输出过长已截断）' : ''}
              </pre>
            ) : (
              <div className="ev-term__empty">{isRunning ? '正在等待命令输出…' : '（无标准输出）'}</div>
            )}
          </div>
        </div>
      )}
    </div>
  )
})
