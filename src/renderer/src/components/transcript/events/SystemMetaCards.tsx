/**
 * SystemMetaCards — 系统元事件专用组件：
 * - IntentChainCard：接通 tools.css 已有的 .intent-chain 样式，结构化展示任务意图/验收标准/约束/阶段
 * - SupervisionCard：监督审查判定徽章卡（正常/偷懒/跑偏/违规）
 * - MilestoneDivider：自动续跑 & 上下文压缩（compaction）极细居中分隔线
 */

import { memo, useMemo, useState } from 'react'
import { Target, CheckCircle2, AlertTriangle, Compass, ShieldCheck, ShieldAlert, RefreshCw, Minimize2, ChevronDown } from 'lucide-react'
import type { ToolItem, CompactionItem } from '@renderer/lib/transcriptTypes'

interface ParsedIntent {
  goal: string
  criteria: string[]
  constraints: string[]
  phases: string[]
}

function parseSectionList(output: string, heading: string): string[] {
  const re = new RegExp(`\\*\\*${heading}\\*\\*[:：]\\s*\\n([\\s\\S]*?)(?=\\n\\*\\*|$)`)
  const m = output.match(re)
  if (!m) return []
  return m[1]
    .split('\n')
    .map((l) => l.replace(/^\s*\d+\.\s*/, '').trim())
    .filter(Boolean)
}

export function parseIntentFromTool(item: ToolItem): ParsedIntent {
  const out = item.output || ''
  const goalMatch = out.match(/\*\*真实意图\*\*[:：]\s*(.+)/)
  let fallbackGoal = ''
  try {
    const parsed = JSON.parse(item.args || '{}') as Record<string, unknown>
    fallbackGoal = String(parsed.intent || '')
  } catch {
    fallbackGoal = item.args || ''
  }
  return {
    goal: (goalMatch?.[1] || fallbackGoal || '深度意图分析').trim(),
    criteria: parseSectionList(out, '验收标准'),
    constraints: parseSectionList(out, '约束与风险'),
    phases: parseSectionList(out, '建议阶段'),
  }
}

export const IntentChainCard = memo(function IntentChainCard({ item }: { item: ToolItem }): React.ReactElement {
  const [open, setOpen] = useState(false)
  const parsed = useMemo(() => parseIntentFromTool(item), [item])
  const countSummary = [
    parsed.criteria.length ? `${parsed.criteria.length} 项验收` : '',
    parsed.phases.length ? `${parsed.phases.length} 阶段` : '',
  ].filter(Boolean).join(' · ')

  return (
    <div className={`intent-chain${open ? ' intent-chain--open' : ''}`}>
      <button type="button" className="intent-chain__head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <Target size={13.5} className="intent-chain__icon" />
        <span className="intent-chain__title">意图分析</span>
        {countSummary && <span className="intent-chain__badge intent-chain__badge--accent">{countSummary}</span>}
        <span className="intent-chain__meta">{parsed.goal}</span>
        <ChevronDown size={13} className={`intent-chain__chevron${open ? ' intent-chain__chevron--open' : ''}`} />
      </button>
      {open && (
        <div className="intent-chain__body">
          <div className="intent-chain__goal">
            <div className="intent-chain__goal-label">目标锚点</div>
            <p className="intent-chain__goal-text">{parsed.goal}</p>
          </div>
          {parsed.criteria.length > 0 && (
            <div className="intent-chain__group">
              <div className="intent-chain__group-title">
                <CheckCircle2 size={11} className="intent-chain__group-icon--green" />
                <span>验收标准</span>
              </div>
              {parsed.criteria.map((c, i) => (
                <div key={i} className="intent-chain__row">
                  <span className="intent-chain__key">{i + 1}</span>
                  <span className="intent-chain__text">{c}</span>
                </div>
              ))}
            </div>
          )}
          {parsed.constraints.length > 0 && (
            <div className="intent-chain__group">
              <div className="intent-chain__group-title">
                <AlertTriangle size={11} className="intent-chain__group-icon--warn" />
                <span>约束与风险</span>
              </div>
              {parsed.constraints.map((c, i) => (
                <div key={i} className="intent-chain__row">
                  <span className="intent-chain__key">!</span>
                  <span className="intent-chain__text">{c}</span>
                </div>
              ))}
            </div>
          )}
          {parsed.phases.length > 0 && (
            <div className="intent-chain__group">
              <div className="intent-chain__group-title">
                <Compass size={11} className="intent-chain__group-icon--accent" />
                <span>建议阶段</span>
              </div>
              {parsed.phases.map((p, i) => (
                <div key={i} className="intent-chain__row">
                  <span className="intent-chain__key">P{i + 1}</span>
                  <span className="intent-chain__text">{p}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
})

export const SupervisionCard = memo(function SupervisionCard({ item }: { item: ToolItem }): React.ReactElement {
  let verdict = 'on_track'
  let round = ''
  try {
    const parsed = JSON.parse(item.args || '{}') as Record<string, unknown>
    verdict = String(parsed.verdict || 'on_track')
    round = parsed.round ? `第 ${parsed.round} 轮` : ''
  } catch { /* ignore */ }

  const ok = verdict === 'on_track'
  const [open, setOpen] = useState(!ok)
  const badgeText = verdict === 'on_track' ? '正常推进' : verdict === 'lazy' ? '需更深入' : verdict === 'violation' ? '策略纠正' : '偏离纠偏'

  return (
    <div className={`ev-card ev-supervision ev-card--compact${open ? ' ev-card--open' : ''}`} data-status={ok ? 'done' : 'error'}>
      <button type="button" className="ev-card__head" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span className={`ev-card__icon ev-card__icon--${ok ? 'done' : 'error'}`}>
          {ok ? <ShieldCheck size={12.5} /> : <ShieldAlert size={12.5} />}
        </span>
        <span className="ev-card__verb">监督审查</span>
        {round && <span className="ev-film__count">{round}</span>}
        <span className={`ev-supervision__badge${ok ? ' ev-supervision__badge--ok' : ' ev-supervision__badge--warn'}`}>
          {badgeText}
        </span>
        <span className="ev-card__right">
          <ChevronDown size={11} className={`ev-card__chevron${open ? ' ev-card__chevron--open' : ''}`} />
        </span>
      </button>
      {open && item.output && (
        <div className="ev-card__body">
          <pre className="turn-tool__output">{item.output}</pre>
        </div>
      )}
    </div>
  )
})

export const MilestoneDivider = memo(function MilestoneDivider({
  kind,
  text,
}: {
  kind: 'continuation' | 'compaction'
  text: string
}): React.ReactElement {
  return (
    <div className="ev-milestone" role="separator">
      <span className="ev-milestone__line" aria-hidden />
      <span className="ev-milestone__pill">
        {kind === 'compaction' ? <Minimize2 size={10.5} /> : <RefreshCw size={10.5} />}
        <span>{text}</span>
      </span>
      <span className="ev-milestone__line" aria-hidden />
    </div>
  )
})

export const CompactionDivider = memo(function CompactionDivider({ item }: { item: CompactionItem }): React.ReactElement {
  const label = item.pending
    ? '正在压缩早期上下文…'
    : `已智能压缩 ${item.messages} 条历史上下文`
  return <MilestoneDivider kind="compaction" text={label} />
})
