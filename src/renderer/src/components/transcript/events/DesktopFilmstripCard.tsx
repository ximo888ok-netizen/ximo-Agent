/**
 * DesktopFilmstripCard — 电脑操控 / 隔离舱 / 浏览器自动化横向胶片时间轴（借鉴 Devin Desktop & Manus）
 *
 * 将连续的桌面/浏览器操作步骤聚合为一条紧凑控制栏 + 横向缩略图胶片条（Filmstrip）：
 * - 零竖向刷屏：8 步桌面点击与截屏横向排成一条胶片，每帧附动作微标
 * - 点击任意缩略图展开高清回放视口，支持左右切换步进与查看详细参数
 */

import { memo, useMemo, useState } from 'react'
import { Monitor, Layers, Globe, ChevronRight, Loader2, XCircle, X, Camera } from 'lucide-react'
import type { ToolItem } from '@renderer/lib/transcriptTypes'

export const DESKTOP_FILMSTRIP_TOOLS = new Set([
  'computer_use',
  'wsl_desktop',
  'desktop',
  'virtual_desktop',
  'screen_capture',
  'observe_ui',
  'act_ui',
  'browser_navigate',
  'browser_screenshot',
  'browser_click',
  'browser_type',
])

export function isDesktopFilmstripTool(name: string): boolean {
  return DESKTOP_FILMSTRIP_TOOLS.has(name)
}

function shortActionLabel(item: ToolItem): string {
  if (item.summary) return item.summary
  try {
    const parsed = JSON.parse(item.args || '{}') as Record<string, unknown>
    if (typeof parsed.action === 'string' && parsed.action) return parsed.action
    if (typeof parsed.url === 'string' && parsed.url) {
      return parsed.url.replace(/^https?:\/\//, '').slice(0, 28)
    }
  } catch { /* ignore */ }
  return item.name
}

export const DesktopFilmstripCard = memo(function DesktopFilmstripCard({
  items,
  compact = true,
}: {
  items: ToolItem[]
  compact?: boolean
}): React.ReactElement | null {
  const [expanded, setExpanded] = useState(false)
  const [selectedShotIdx, setSelectedShotIdx] = useState<number | null>(null)

  const runningCount = items.filter((i) => i.status === 'running').length
  const errorCount = items.filter((i) => i.status === 'error').length
  const totalMs = items.reduce((acc, i) => acc + (i.durationMs ?? 0), 0)

  const frames = useMemo(
    () =>
      items
        .map((it, stepIdx) => ({
          id: it.id,
          stepIdx: stepIdx + 1,
          label: shortActionLabel(it),
          screenshot: it.screenshot,
          status: it.status,
          error: it.error,
        }))
        .filter((f): f is typeof f & { screenshot: string } => Boolean(f.screenshot)),
    [items],
  )

  if (items.length === 0) return null

  const isBrowser = items.every((i) => i.name.startsWith('browser_'))
  const isWsl = items.some((i) => i.name === 'wsl_desktop' || i.name === 'virtual_desktop')
  const HeaderIcon = isBrowser ? Globe : isWsl ? Layers : Monitor
  const title = isBrowser ? '浏览器操作' : isWsl ? '隔离桌面操作' : '电脑操控'

  const latest = items[items.length - 1]
  const latestLabel = shortActionLabel(latest)
  const durText = totalMs > 0 ? (totalMs < 1000 ? `${Math.round(totalMs)}ms` : `${(totalMs / 1000).toFixed(1)}s`) : ''

  const activeFrame = selectedShotIdx !== null ? frames[selectedShotIdx] ?? null : null

  return (
    <div
      className={`ev-card ev-film${compact ? ' ev-card--compact' : ''}${expanded ? ' ev-card--open' : ''}`}
      data-status={runningCount > 0 ? 'running' : errorCount > 0 ? 'error' : 'done'}
    >
      <button
        type="button"
        className="ev-card__head"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <span className={`ev-card__icon ev-card__icon--${runningCount > 0 ? 'running' : errorCount > 0 ? 'error' : 'done'}`}>
          {runningCount > 0 ? (
            <Loader2 size={12.5} className="animate-spin" />
          ) : errorCount > 0 ? (
            <XCircle size={12.5} />
          ) : (
            <HeaderIcon size={12.5} />
          )}
        </span>
        <span className="ev-card__verb">{title}</span>
        <span className="ev-film__count">{items.length} 步</span>
        <span className="ev-film__latest">{latestLabel}</span>
        <span className="ev-card__right">
          {frames.length > 0 && (
            <span className="ev-film__shots">
              <Camera size={10.5} />
              <span>{frames.length}</span>
            </span>
          )}
          {durText && <span className="ev-card__dur">{durText}</span>}
          {runningCount > 0 && <span className="ev-card__state ev-card__state--running">执行中</span>}
          {errorCount > 0 && runningCount === 0 && <span className="ev-card__state ev-card__state--error">{errorCount} 失败</span>}
          <ChevronRight size={11} className={`ev-card__chevron${expanded ? ' ev-card__chevron--open' : ''}`} />
        </span>
      </button>

      {/* 横向胶片缩略图条：默认直接外露，零竖向刷屏，点击即看高清回放 */}
      {frames.length > 0 && (
        <div className="ev-film__strip" role="list" aria-label="操控画面胶片条">
          {frames.map((frame, idx) => (
            <button
              key={frame.id}
              type="button"
              role="listitem"
              className={`ev-film__thumb${selectedShotIdx === idx ? ' ev-film__thumb--active' : ''}`}
              onClick={() => setSelectedShotIdx((cur) => (cur === idx ? null : idx))}
              title={`第 ${frame.stepIdx} 步 · ${frame.label}`}
            >
              <img src={frame.screenshot} alt={`步骤 ${frame.stepIdx}`} className="ev-film__thumb-img" />
              <span className="ev-film__thumb-caption">
                <span className="ev-film__thumb-idx">#{frame.stepIdx}</span>
                <span className="ev-film__thumb-lbl">{frame.label}</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {/* 选中帧高清预览面板 */}
      {activeFrame && (
        <div className="ev-film__preview">
          <div className="ev-film__preview-bar">
            <span>第 {activeFrame.stepIdx} 步 · {activeFrame.label}</span>
            <button type="button" className="ev-mini-btn" onClick={() => setSelectedShotIdx(null)} aria-label="关闭预览">
              <X size={11} />
              <span>关闭</span>
            </button>
          </div>
          <img src={activeFrame.screenshot} alt={activeFrame.label} className="ev-film__preview-img" />
        </div>
      )}

      {/* 展开显示每一步紧凑动作轨迹 */}
      {expanded && (
        <div className="ev-card__body ev-film__steps">
          {items.map((step, i) => (
            <div key={step.id} className={`ev-film__step ev-film__step--${step.status}`}>
              <span className="ev-film__step-num">{i + 1}</span>
              <span className="ev-film__step-label">{shortActionLabel(step)}</span>
              {step.durationMs ? (
                <span className="ev-card__dur">
                  {step.durationMs < 1000 ? `${Math.round(step.durationMs)}ms` : `${(step.durationMs / 1000).toFixed(1)}s`}
                </span>
              ) : null}
              {step.status === 'error' && step.error && (
                <span className="ev-film__step-err">{step.error.slice(0, 120)}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
})
