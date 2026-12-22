/**
 * TaskPlanCard — 内联任务计划看板（接管 todo_write，单实例就地刷新，绝不重复堆叠多份清单）
 *
 * 对标 Manus / TRAE SOLO / Kimi OK Computer：
 * - 头部呈现任务进度计数（3 / 6）+ 迷你进度条 + 当前活跃步骤摘要
 * - 展开呈现带缩进层级的勾选清单：已完成打勾置灰、进行中微光脉冲、待办浅灰
 */

import { memo, useMemo, useState } from 'react'
import { ListChecks, CheckCircle2, Circle, Loader2, ChevronRight } from 'lucide-react'
import type { ToolItem } from '@renderer/lib/transcriptTypes'

export interface PlanTodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  activeForm?: string
  level?: number
  assignee?: string
}

export function parseTodosFromTool(item: ToolItem): PlanTodoItem[] {
  try {
    const parsed = JSON.parse(item.args || '{}') as Record<string, unknown>
    if (Array.isArray(parsed.todos)) {
      return parsed.todos
        .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
        .map((t) => ({
          content: String(t.content || t.title || '').trim(),
          status: (t.status === 'completed' || t.status === 'in_progress' ? t.status : 'pending') as PlanTodoItem['status'],
          activeForm: typeof t.activeForm === 'string' ? t.activeForm : undefined,
          level: typeof t.level === 'number' ? t.level : 0,
          assignee: typeof t.assignee === 'string' ? t.assignee : undefined,
        }))
        .filter((t) => Boolean(t.content))
    }
  } catch { /* ignore */ }
  return []
}

export const TaskPlanCard = memo(function TaskPlanCard({
  item,
  turnActive = false,
}: {
  item: ToolItem
  turnActive?: boolean
}): React.ReactElement | null {
  const todos = useMemo(() => parseTodosFromTool(item), [item])
  const [open, setOpen] = useState(turnActive)

  if (todos.length === 0) return null

  const completed = todos.filter((t) => t.status === 'completed').length
  const active = todos.find((t) => t.status === 'in_progress')
  const pct = Math.round((completed / todos.length) * 100)

  return (
    <div className={`ev-plan${open ? ' ev-plan--open' : ''}`}>
      <button
        type="button"
        className="ev-plan__head"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <ListChecks size={13} className="ev-plan__icon" />
        <span className="ev-plan__title">任务计划</span>
        <span className="ev-plan__count">{completed}/{todos.length}</span>
        <span className="ev-plan__bar" aria-hidden>
          <span className="ev-plan__bar-fill" style={{ width: `${pct}%` }} />
        </span>
        {active && (
          <span className="ev-plan__current">{active.activeForm || active.content}</span>
        )}
        <ChevronRight size={11} className={`ev-card__chevron${open ? ' ev-card__chevron--open' : ''}`} />
      </button>

      {open && (
        <ul className="ev-plan__list">
          {todos.map((t, idx) => (
            <li
              key={`${idx}-${t.content}`}
              className={`ev-plan__item ev-plan__item--${t.status}`}
              style={t.level ? { paddingLeft: `${Math.min(t.level, 3) * 14 + 8}px` } : undefined}
            >
              <span className="ev-plan__item-icon" aria-hidden>
                {t.status === 'completed' ? (
                  <CheckCircle2 size={12.5} />
                ) : t.status === 'in_progress' ? (
                  <Loader2 size={12.5} className="animate-spin" />
                ) : (
                  <Circle size={12.5} />
                )}
              </span>
              <span className="ev-plan__item-text">
                {t.status === 'in_progress' && t.activeForm ? t.activeForm : t.content}
              </span>
              {t.assignee && <span className="ev-plan__assignee">{t.assignee}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
})
