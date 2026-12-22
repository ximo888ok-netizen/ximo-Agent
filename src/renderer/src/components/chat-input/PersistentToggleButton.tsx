import { useState } from 'react'
import { Infinity as InfinityIcon } from 'lucide-react'

/** 滑块右侧独立的圆形 ∞ 持续模式激活钮（与 .mosaic-track 同一内凹玻璃质感） */
export function PersistentToggleButton({
  size = 30,
  disabled,
  pressed,
  onClick,
}: {
  size?: number
  disabled?: boolean
  pressed?: boolean
  onClick: () => void
}): React.ReactElement {
  const [hovered, setHovered] = useState(false)
  return (
    <div className="relative shrink-0">
      {hovered && (
        <div className="popover-menu pointer-events-none absolute bottom-full left-1/2 z-50 mb-1.5 -translate-x-1/2 whitespace-nowrap px-2.5 py-1 text-caption font-medium text-text-primary">
          Persistent · 持续模式
        </div>
      )}
      <button
        type="button"
        onClick={onClick}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={() => setHovered(false)}
        disabled={disabled}
        aria-label="开启持续模式 (Persistent)"
        aria-pressed={pressed}
        style={{ width: `${size}px`, height: `${size}px` }}
        className="mosaic-track focus-ring flex items-center justify-center rounded-full text-text-secondary transition-[color,transform,box-shadow] duration-fast hover:text-accent active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <InfinityIcon size={14} strokeWidth={2} />
      </button>
    </div>
  )
}
