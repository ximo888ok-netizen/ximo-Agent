/**
 * WebSearchCard — 专用联网检索 / 网页抓取来源卡（接管 web_search / web_fetch / web_research / web_cache）
 *
 * 对标 Claude / Perplexity / 智谱沉思：
 * - 单行显示搜索关键词 / 抓取目标 + 命中来源数 + 耗时
 * - 下方平铺紧凑可点击域名来源胶囊（Source Chips），替代杂乱的纯文本截断
 */

import { memo, useMemo, useState } from 'react'
import { Globe, ExternalLink, ChevronRight, Loader2, XCircle } from 'lucide-react'
import type { ToolItem } from '@renderer/lib/transcriptTypes'

export interface WebSourceChip {
  title: string
  url: string
  host: string
}

function safeHost(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url.slice(0, 28)
  }
}

/** 从工具参数与输出中提取去重的来源链接列表 */
export function extractWebSources(item: ToolItem): { query: string; sources: WebSourceChip[] } {
  let query = ''
  const seen = new Set<string>()
  const sources: WebSourceChip[] = []

  const addSource = (url: string, title?: string): void => {
    const clean = url.replace(/[),.;\]>`'"]+$/, '').trim()
    if (!/^https?:\/\//i.test(clean) || seen.has(clean)) return
    seen.add(clean)
    const host = safeHost(clean)
    sources.push({
      url: clean,
      host,
      title: (title || host).replace(/\s+/g, ' ').trim().slice(0, 48),
    })
  }

  try {
    const parsed = JSON.parse(item.args || '{}') as Record<string, unknown>
    query = String(parsed.query || parsed.question || parsed.url || '')
    if (typeof parsed.url === 'string' && parsed.url) addSource(parsed.url)
  } catch { /* ignore */ }

  const out = item.output || ''
  // 1. Markdown 链接 [标题](https://...)
  const mdLinkRe = /\[([^\]]{1,80})\]\((https?:\/\/[^\s)]+)\)/g
  let m: RegExpExecArray | null
  while ((m = mdLinkRe.exec(out)) !== null && sources.length < 12) {
    addSource(m[2], m[1])
  }
  // 2. 裸 URL 兜底
  const rawUrlRe = /https?:\/\/[^\s<>)\]"'`]+/g
  while ((m = rawUrlRe.exec(out)) !== null && sources.length < 12) {
    addSource(m[0])
  }

  return { query: query || item.summary || '联网检索', sources }
}

function formatDuration(ms?: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return ''
  return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`
}

export const WebSearchCard = memo(function WebSearchCard({
  item,
  compact = true,
}: {
  item: ToolItem
  compact?: boolean
}): React.ReactElement {
  const isError = item.status === 'error'
  const isRunning = item.status === 'running'
  const [expanded, setExpanded] = useState(isError)

  const { query, sources } = useMemo(() => extractWebSources(item), [item])
  const durationLabel = formatDuration(item.durationMs)
  const verb = item.name === 'web_fetch' ? '抓取网页' : item.name === 'web_research' ? '深度调研' : '联网搜索'

  return (
    <div
      className={`ev-card ev-web${compact ? ' ev-card--compact' : ''}${expanded ? ' ev-card--open' : ''}`}
      data-status={item.status}
    >
      <button
        type="button"
        className="ev-card__head"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span className={`ev-card__icon ev-card__icon--${item.status}`}>
          {isRunning ? <Loader2 size={12.5} className="animate-spin" /> : isError ? <XCircle size={12.5} /> : <Globe size={12.5} />}
        </span>
        <span className="ev-card__verb">{verb}</span>
        <span className="ev-web__query" title={query}>{query}</span>
        <span className="ev-card__right">
          {sources.length > 0 && <span className="ev-web__badge">{sources.length} 来源</span>}
          {durationLabel && <span className="ev-card__dur">{durationLabel}</span>}
          {isRunning && <span className="ev-card__state ev-card__state--running">检索中</span>}
          {isError && <span className="ev-card__state ev-card__state--error">失败</span>}
          <ChevronRight size={11} className={`ev-card__chevron${expanded ? ' ev-card__chevron--open' : ''}`} />
        </span>
      </button>

      {/* 默认直接平铺最多 6 个精简域名来源胶囊，零信息过载 */}
      {sources.length > 0 && (
        <div className="ev-web__chips">
          {sources.slice(0, expanded ? 12 : 6).map((src) => (
            <a
              key={src.url}
              href={src.url}
              target="_blank"
              rel="noreferrer"
              className="ev-web__chip"
              title={`${src.title}\n${src.url}`}
            >
              <span className="ev-web__chip-host">{src.host}</span>
              <ExternalLink size={9.5} className="ev-web__chip-ext" />
            </a>
          ))}
          {!expanded && sources.length > 6 && (
            <button type="button" className="ev-web__more" onClick={() => setExpanded(true)}>
              +{sources.length - 6}
            </button>
          )}
        </div>
      )}

      {expanded && (item.output || item.error) && (
        <div className="ev-card__body">
          {isError && (item.error || item.output) ? (
            <div className="ev-error-strip">
              <XCircle size={12} className="ev-error-strip__icon" />
              <pre className="ev-error-strip__text">{(item.error || item.output || '').slice(0, 500)}</pre>
            </div>
          ) : (
            <pre className="turn-tool__output">
              {(item.output || '').slice(0, 1800)}
              {(item.output || '').length > 1800 ? '\n…（已截断）' : ''}
            </pre>
          )}
        </div>
      )}
    </div>
  )
})
