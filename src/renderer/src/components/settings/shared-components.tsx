import { useState } from 'react'
import { Minus, Plus, ChevronDown } from 'lucide-react'
// 默认设置统一从 shared/defaults 引用，主进程与渲染进程共用单一数据源
export { DEFAULT_SETTINGS as FALLBACK_SETTINGS } from '@shared/defaults'

// 主题颜色预设
export const THEME_PRESETS: { name: string; value: string }[] = [
  { name: 'Indigo', value: '#6366f1' },
  { name: 'Blue', value: '#3b82f6' },
  { name: 'Emerald', value: '#10b981' },
  { name: 'Rose', value: '#f43f5e' },
  { name: 'Amber', value: '#f59e0b' },
  { name: 'Violet', value: '#8b5cf6' },
  { name: 'Cyan', value: '#06b6d4' },
  { name: 'Orange', value: '#f97316' }
]

export type TabId = 'api' | 'model' | 'agent' | 'computer' | 'tools' | 'appearance' | 'about'
export type TestState = 'idle' | 'testing' | 'success' | 'error'

// 简单展示型组件从 shared-primitives 复用
export { SectionTitle, Divider, InfoCard, FeatureRow, LinkRow, DataRow } from './shared-primitives'

export function NumberInputRow({
  icon,
  label,
  desc,
  value,
  min,
  max,
  step,
  unit,
  onChange
}: {
  icon: React.ReactNode
  label: string
  desc: string
  value: number
  min: number
  max: number
  step: number
  unit: string
  onChange: (v: number) => void
}): React.ReactElement {
  const clamp = (v: number): number => Math.min(max, Math.max(min, v))
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="flex items-center gap-2 min-w-0">
        <span className="text-text-muted shrink-0">{icon}</span>
        <div className="min-w-0">
          <p className="text-sm font-medium text-text-primary">{label}</p>
          <p className="text-xs text-text-muted truncate">{desc}</p>
        </div>
      </div>
      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => onChange(clamp(value - step))}
          className="flex h-7 w-7 items-center justify-center rounded-control border border-border-subtle bg-bg-surface text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary"
        >
          <Minus size={13} />
        </button>
        <input
          type="number"
          value={value}
          min={min}
          max={max}
          step={step}
          onChange={(e) => {
            const v = parseInt(e.target.value)
            if (!isNaN(v)) onChange(clamp(v))
          }}
          className="w-20 rounded-control border border-border-subtle bg-bg-input px-2 py-1 text-center font-mono text-sm text-text-primary focus:border-accent focus-ring"
        />
        <span className="w-8 text-xs text-text-muted">{unit}</span>
        <button
          type="button"
          onClick={() => onChange(clamp(value + step))}
          className="flex h-7 w-7 items-center justify-center rounded-control border border-border-subtle bg-bg-surface text-text-secondary transition-colors hover:border-border-hover hover:text-text-primary"
        >
          <Plus size={13} />
        </button>
      </div>
    </div>
  )
}

export function CollapsibleSection({
  icon,
  title,
  desc,
  defaultOpen = false,
  children
}: {
  icon: React.ReactNode
  title: string
  desc?: string
  defaultOpen?: boolean
  children: React.ReactNode
}): React.ReactElement {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <div className="overflow-hidden rounded-card border border-border-subtle bg-bg-surface-soft">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex w-full items-center justify-between p-3.5 text-left transition-colors hover:bg-bg-hover"
      >
        <div className="flex items-center gap-2.5">
          <span className="text-accent">{icon}</span>
          <div>
            <p className="text-sm font-medium text-text-primary">{title}</p>
            {desc && <p className="text-xs text-text-muted">{desc}</p>}
          </div>
        </div>
        <ChevronDown
          size={16}
          className={`text-text-muted transition-transform duration-fast ${open ? 'rotate-180' : ''}`}
        />
      </button>
      {open && (
        <div className="border-t border-border-subtle bg-bg-surface px-3.5 py-2">
          {children}
        </div>
      )}
    </div>
  )
}

export function ModelCard({
  active,
  onClick,
  icon,
  title,
  subtitle,
  specs,
  desc
}: {
  active: boolean
  onClick: () => void
  icon: React.ReactNode
  title: string
  subtitle: string
  specs: string[]
  desc: string
}): React.ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-card border p-4 text-left transition-colors ${
        active
          ? 'border-accent/45 bg-accent/[0.04]'
          : 'border-border-subtle bg-bg-surface-soft hover:border-border-DEFAULT hover:bg-bg-surface'
      }`}
    >
      <div className="mb-2 flex items-center justify-between">
        <span className={active ? 'text-accent' : 'text-text-muted'}>{icon}</span>
        <span
          className={`rounded-control px-2 py-0.5 text-caption font-medium ${
            active ? 'bg-accent/15 text-accent' : 'bg-bg-surface text-text-muted'
          }`}
        >
          {subtitle}
        </span>
      </div>
      <p className={`text-base font-semibold ${active ? 'text-accent' : 'text-text-primary'}`}>
        {title}
      </p>
      <div className="mt-1.5 space-y-0.5">
        {specs.map((s) => (
          <p key={s} className="text-caption text-text-muted">
            {s}
          </p>
        ))}
      </div>
      <p className="mt-2 text-caption leading-relaxed text-text-secondary">{desc}</p>
    </button>
  )
}

export function ToggleRow({
  icon,
  label,
  desc,
  active,
  onToggle,
  activeText,
  inactiveText
}: {
  icon: React.ReactNode
  label: string
  desc: string
  active: boolean
  onToggle: () => void
  activeText: string
  inactiveText: string
}): React.ReactElement {
  return (
    <div
      className={`rounded-card border bg-bg-surface-soft p-3.5 transition-colors ${
        active ? 'border-accent/30' : 'border-border-subtle'
      }`}
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2.5">
          <span className={active ? 'text-accent' : 'text-text-muted'}>{icon}</span>
          <div>
            <p className="text-sm font-medium text-text-primary">{label}</p>
            <p className="text-xs text-text-muted">{active ? activeText : inactiveText}</p>
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={active}
          aria-label={label}
          onClick={onToggle}
          className={`relative h-[22px] w-[40px] shrink-0 rounded-full p-[2px] transition-colors duration-fast ${
            active ? 'bg-accent' : 'bg-border-hover'
          }`}
        >
          <span
            className={`block h-[18px] w-[18px] rounded-full bg-white shadow-elev-1 transition-transform duration-fast ${
              active ? 'translate-x-[18px]' : 'translate-x-0'
            }`}
          />
        </button>
      </div>
      <p className="mt-2 text-xs text-text-muted">{desc}</p>
    </div>
  )
}
