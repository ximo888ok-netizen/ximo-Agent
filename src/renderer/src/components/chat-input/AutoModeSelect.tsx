import { useCallback, useEffect, useRef, useState } from 'react'
import type { AutoModeLevel } from '@shared/types'
import { Check, ChevronDown } from 'lucide-react'
import {
  AUTO_MODE_OPTIONS,
  autoModeOption,
  normalizeAutoMode
} from '@renderer/lib/auto-mode'

/**
 * 自动化审批等级上展选择器 — 常驻输入框底栏
 *
 * 点击向上展开三档清晰说明（参考图 2 审批弹层排版）：
 * - 顶部引导语「应如何批准 Ximo 操作？」
 * - 三档宽松双行文案 + 右侧单勾选中态
 * - 危险档（完全访问）标题与说明均以警示色区分，防止误选
 */
export function AutoModeSelect({
  level,
  onChange
}: {
  level: AutoModeLevel
  onChange: (next: AutoModeLevel) => void
}): React.ReactElement {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const optionRefs = useRef<(HTMLButtonElement | null)[]>([])

  const current = autoModeOption(level)
  const CurrentIcon = current.icon
  const activeIndex = AUTO_MODE_OPTIONS.findIndex((o) => o.value === current.value)

  /* 点击外部 / Esc 关闭 */
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  /* 展开后把焦点交给当前档位 —— 键盘用户可以立刻用方向键换档 */
  useEffect(() => {
    if (!open) return
    const i = activeIndex >= 0 ? activeIndex : 0
    optionRefs.current[i]?.focus({ preventScroll: true })
  }, [open, activeIndex])

  const pick = useCallback(
    (next: AutoModeLevel): void => {
      onChange(normalizeAutoMode(next))
      setOpen(false)
    },
    [onChange]
  )

  const onOptionKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, i: number): void => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      const dir = e.key === 'ArrowDown' ? 1 : -1
      const next = (i + dir + AUTO_MODE_OPTIONS.length) % AUTO_MODE_OPTIONS.length
      optionRefs.current[next]?.focus({ preventScroll: true })
    } else if (e.key === 'Home') {
      e.preventDefault()
      optionRefs.current[0]?.focus({ preventScroll: true })
    } else if (e.key === 'End') {
      e.preventDefault()
      optionRefs.current[AUTO_MODE_OPTIONS.length - 1]?.focus({ preventScroll: true })
    }
  }

  const triggerToneClass = current.tone === 'danger'
    ? 'border-state-error/25 bg-state-error/10 text-state-error hover:bg-state-error/15'
    : current.tone === 'accent'
      ? 'border-accent/25 bg-accent/10 text-accent hover:bg-accent/15'
      : open
        ? 'border-border-DEFAULT bg-bg-hover text-text-primary'
        : 'border-transparent text-text-secondary hover:bg-bg-hover hover:text-text-primary'

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={`操作审批：${current.label}`}
        title={`操作审批：${current.label} — ${current.desc}`}
        className={`flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-control border px-2 text-xs font-medium transition-colors duration-fast active:scale-95 ${triggerToneClass}`}
      >
        <CurrentIcon size={13.5} />
        <span>{current.label}</span>
        <ChevronDown
          size={11.5}
          className={`opacity-70 transition-transform duration-fast ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          role="listbox"
          aria-label="应如何批准 Ximo 操作？"
          className="popover-menu absolute bottom-full left-0 z-40 mb-1.5 w-[228px] overflow-hidden p-1.5 animate-fade-scale"
        >
          {/* 顶部引导语（紧凑精致） */}
          <div className="px-2 pt-0.5 pb-1 text-caption font-medium text-text-muted">
            应如何批准 Ximo 操作？
          </div>

          <div className="space-y-0.5">
            {AUTO_MODE_OPTIONS.map((opt, i) => {
              const selected = opt.value === current.value
              const isDanger = opt.tone === 'danger'
              return (
                <button
                  type="button"
                  key={opt.value}
                  ref={(el) => {
                    optionRefs.current[i] = el
                  }}
                  role="option"
                  aria-selected={selected}
                  onClick={() => pick(opt.value)}
                  onKeyDown={(e) => onOptionKeyDown(e, i)}
                  onKeyUp={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      pick(opt.value)
                    }
                  }}
                  className={`focus-ring flex w-full items-center gap-2 rounded-control px-2 py-1.5 text-left transition-colors duration-fast ${
                    isDanger
                      ? selected
                        ? 'bg-state-warning/12'
                        : 'hover:bg-state-warning/10'
                      : selected
                        ? 'bg-bg-surface-soft'
                        : 'hover:bg-bg-hover'
                  }`}
                >
                  <span className="min-w-0 flex-1">
                    <span
                      className={`block text-xs font-semibold leading-tight ${
                        isDanger ? 'text-state-warning' : 'text-text-primary'
                      }`}
                    >
                      {opt.label}
                    </span>
                    <span
                      className={`mt-0.5 block text-caption leading-snug ${
                        isDanger ? 'text-state-warning/85' : 'text-text-muted'
                      }`}
                    >
                      {opt.desc}
                    </span>
                  </span>
                  {selected && (
                    <Check
                      size={13}
                      strokeWidth={2.2}
                      className={`shrink-0 ${isDanger ? 'text-state-warning' : 'text-text-primary'}`}
                    />
                  )}
                </button>
              )
            })}
          </div>
        </div>
      )}
    </div>
  )
}
