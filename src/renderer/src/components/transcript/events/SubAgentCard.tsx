/**
 * SubAgentCard — 子 Agent / 专家团并行协作追踪卡（接通 seg.expertEvents + agent_expert / background_agent）
 *
 * 对标 MiniMax Agent (Mavis) / Manus Wide Research：
 * - 按专家/子代理维度聚合子事件，实时显示每个子代理的当前阶段（启动 → 子工具 → 完成）
 * - 避免多个子代理日志互相穿插冲乱主事件流
 */

import { memo, useMemo, useState } from 'react'
import { Sparkles, Check, Loader2, ChevronRight, Wrench } from 'lucide-react'
import type { ExpertProgressEvent } from '@renderer/lib/transcriptTypes'

interface GroupedExpert {
  expertId: string
  expertName: string
  taskSummary?: string
  done: boolean
  toolSteps: string[]
  latestDetail?: string
}

export const SubAgentCard = memo(function SubAgentCard({
  events,
}: {
  events: ExpertProgressEvent[]
}): React.ReactElement | null {
  const [open, setOpen] = useState(false)

  const experts = useMemo<GroupedExpert[]>(() => {
    const map = new Map<string, GroupedExpert>()
    for (const ev of events) {
      let cur = map.get(ev.expertId)
      if (!cur) {
        cur = {
          expertId: ev.expertId,
          expertName: ev.expertName || '子专家',
          taskSummary: ev.taskSummary,
          done: false,
          toolSteps: [],
        }
        map.set(ev.expertId, cur)
      }
      if (ev.taskSummary && !cur.taskSummary) cur.taskSummary = ev.taskSummary
      if (ev.stage === 'tool' && ev.detail) cur.toolSteps.push(ev.detail)
      if (ev.detail) cur.latestDetail = ev.detail
      if (ev.stage === 'finished') cur.done = true
    }
    return [...map.values()]
  }, [events])

  if (experts.length === 0) return null

  const doneCount = experts.filter((e) => e.done).length
  const running = doneCount < experts.length

  return (
    <div className={`ev-card ev-subagent ev-card--compact${open ? ' ev-card--open' : ''}`} data-status={running ? 'running' : 'done'}>
      <button
        type="button"
        className="ev-card__head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span className={`ev-card__icon ev-card__icon--${running ? 'running' : 'done'}`}>
          {running ? <Loader2 size={12.5} className="animate-spin" /> : <Sparkles size={12.5} />}
        </span>
        <span className="ev-card__verb">专家协作</span>
        <span className="ev-film__count">{doneCount}/{experts.length}</span>
        <span className="ev-film__latest">
          {experts.map((e) => e.expertName).slice(0, 3).join(' · ')}
          {experts.length > 3 ? ` 等 ${experts.length} 位` : ''}
        </span>
        <span className="ev-card__right">
          {running && <span className="ev-card__state ev-card__state--running">并行中</span>}
          <ChevronRight size={11} className={`ev-card__chevron${open ? ' ev-card__chevron--open' : ''}`} />
        </span>
      </button>

      {open && (
        <div className="ev-card__body ev-subagent__list">
          {experts.map((exp) => (
            <div key={exp.expertId} className={`ev-subagent__row${exp.done ? ' ev-subagent__row--done' : ''}`}>
              <span className="ev-subagent__status" aria-hidden>
                {exp.done ? <Check size={11.5} /> : <Loader2 size={11.5} className="animate-spin" />}
              </span>
              <div className="ev-subagent__info">
                <div className="ev-subagent__name">
                  <span>{exp.expertName}</span>
                  {exp.toolSteps.length > 0 && (
                    <span className="ev-subagent__tools">
                      <Wrench size={10} />
                      <span>{exp.toolSteps.length} 步</span>
                    </span>
                  )}
                </div>
                {(exp.latestDetail || exp.taskSummary) && (
                  <div className="ev-subagent__detail">{exp.latestDetail || exp.taskSummary}</div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
})
