import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Zap, HelpCircle, Infinity as InfinityIcon } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { isReasoningCapable } from '@renderer/lib/providers'
import {
  LEVEL_COUNT,
  REASONING_LEVELS,
  effortIndex,
  isThinking,
  normalizeEffort
} from '@renderer/lib/reasoning-levels'
import { deriveAccentTokens } from '@renderer/lib/accent'
import type { ReasoningEffort } from '@shared/types'
import { ReasoningMosaicTrack } from './ReasoningMosaicTrack'
import { PersistentStarTrack } from './PersistentStarTrack'
import { PersistentToggleButton } from './PersistentToggleButton'

/** 轨道高度与圆点直径 —— 圆点内嵌在轨道里（对应参考设计的"瓶子 + 内嵌白球"） */
const TRACK_H = 30
const KNOB_D = 24

/** 思考强度调节器（含 Codex 风格右侧 ∞ 持续模式开关与星空轨道） */
export function ReasoningSlider({ compact = false }: { compact?: boolean }): React.ReactElement {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const isStreaming = useStore((s) => s.isStreaming)

  const effort: ReasoningEffort = normalizeEffort(settings?.reasoningEffort)
  const persistentMode = Boolean(settings?.persistentMode)
  const idx = effortIndex(effort)
  const thinking = isThinking(effort) || persistentMode
  // 当前服务商不支持 reasoning 参数时禁用调节（主进程会剥离这些参数）
  const reasoningCapable = isReasoningCapable(settings)

  const [open, setOpen] = useState(false)
  const [showHelp, setShowHelp] = useState(false)
  const [trackW, setTrackW] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [pointerRatio, setPointerRatio] = useState<number | null>(null)

  const rootRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const sliderRef = useRef<HTMLDivElement>(null)

  /** 点阵颜色取全局强调色填充支（与 lib/accent.ts 同源） */
  const mosaicColor = useMemo(() => {
    const raw = settings?.themeColor
    if (!raw) return '#3b82f6'
    const tokens = deriveAccentTokens(raw, settings?.theme === 'light' ? 'light' : 'dark')
    return tokens['--accent-fill'] ?? raw
  }, [settings?.themeColor, settings?.theme])

  /* 轨道宽度 —— 必须在 open 与 persistentMode 切换时重新测量，否则退出持续模式后 trackW 停在 0 导致白球错位/无法拖动 */
  useEffect(() => {
    if (!open || persistentMode) return
    const el = trackRef.current
    if (!el) return
    const measure = (): void => setTrackW(el.clientWidth)
    measure()
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => ro.disconnect()
  }, [open, persistentMode])

  /* 点击外部关闭；Escape 关闭 */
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

  /* 展开后把焦点交给滑块 —— 键盘用户可以立刻用方向键调节 */
  useEffect(() => {
    if (open) sliderRef.current?.focus({ preventScroll: true })
  }, [open])

  const commit = useCallback(
    (next: ReasoningEffort): void => {
      if (!reasoningCapable) return
      const cur = useStore.getState().settings
      if (!cur?.persistentMode && next === normalizeEffort(cur?.reasoningEffort)) return
      // 选择手动档位时自动退出持续模式，并联动思考模式开关
      void updateSettings(
        next === 'off'
          ? { reasoningEffort: next, thinkingMode: false, persistentMode: false }
          : { reasoningEffort: next, thinkingMode: true, persistentMode: false }
      )
    },
    [reasoningCapable, updateSettings]
  )

  const togglePersistent = useCallback((): void => {
    if (!reasoningCapable) return
    const next = !useStore.getState().settings?.persistentMode
    void updateSettings(
      next ? { persistentMode: true, thinkingMode: true } : { persistentMode: false }
    )
  }, [reasoningCapable, updateSettings])

  /* 圆点的可移动行程：两端各留出半个圆点，保证圆点始终完整可见 */
  const travel = Math.max(0, trackW - KNOB_D)
  const knobLeft = KNOB_D / 2 + (idx / (LEVEL_COUNT - 1)) * travel
  const mosaicFill = trackW > 0 ? knobLeft / trackW : 0

  /** 指针 x → 轨道比例（0–1，已按圆点行程归一化） */
  const ratioFromX = useCallback(
    (clientX: number): number => {
      const el = trackRef.current
      if (!el || travel <= 0) return 0
      const x = clientX - el.getBoundingClientRect().left - KNOB_D / 2
      return Math.max(0, Math.min(1, x / travel))
    },
    [travel]
  )

  const levelFromX = useCallback(
    (clientX: number): ReasoningEffort =>
      REASONING_LEVELS[Math.round(ratioFromX(clientX) * (LEVEL_COUNT - 1))].value,
    [ratioFromX]
  )

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!reasoningCapable) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
    setPointerRatio(ratioFromX(e.clientX))
    commit(levelFromX(e.clientX))
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragging) return
    setPointerRatio(ratioFromX(e.clientX))
    commit(levelFromX(e.clientX))
  }

  const endDrag = (e: React.PointerEvent<HTMLDivElement>): void => {
    if (!dragging) return
    setDragging(false)
    setPointerRatio(null)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (!reasoningCapable) return
    let next = idx
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = Math.max(0, idx - 1)
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = Math.min(LEVEL_COUNT - 1, idx + 1)
    else if (e.key === 'Home') next = 0
    else if (e.key === 'End') next = LEVEL_COUNT - 1
    else return
    e.preventDefault()
    commit(REASONING_LEVELS[next].value)
  }

  const current = REASONING_LEVELS[idx]

  return (
    <div className="relative" ref={rootRef}>
      {/* 触发按钮 */}
      <button
        type="button"
        onClick={() => {
          if (reasoningCapable) setOpen(!open)
        }}
        aria-expanded={open}
        aria-haspopup="dialog"
        className={
          compact
            ? `flex h-7 cursor-pointer items-center gap-1.5 rounded-control px-2.5 text-xs font-medium transition-colors duration-fast active:scale-95 ${
                !reasoningCapable ? 'opacity-40 cursor-not-allowed text-text-muted' : open ? 'bg-bg-surface text-accent shadow-elev-1' : !thinking ? 'text-text-muted hover:bg-bg-surface hover:text-text-primary' : 'text-accent hover:bg-bg-surface'
              }`
            : `chip flex cursor-pointer items-center gap-1 px-2 py-1 text-caption transition-[color,background-color,border-color,opacity,transform,box-shadow,filter] duration-fast active:scale-95 ${
                !reasoningCapable ? 'opacity-40 cursor-not-allowed text-text-muted' : open ? 'border-accent/40 text-accent bg-accent/8' : !thinking ? 'text-text-muted hover:text-text-secondary' : 'border-accent/30 text-accent bg-accent/10'
              }`
        }
        title={
          !reasoningCapable
            ? '当前服务商不支持思考参数'
            : persistentMode
              ? '持续模式（Persistent）：自主验证与持续闭环执行'
              : '思考强度'
        }
      >
        {persistentMode ? (
          <>
            <InfinityIcon size={13} className="text-accent" />
            <span>持续</span>
          </>
        ) : (
          <>
            <Zap size={12} className={thinking ? 'text-accent' : ''} />
            <span>{current.label}</span>
          </>
        )}
      </button>

      {/* 向上展开的面板 */}
      {open && (
        <div
          role="dialog"
          aria-label="思考强度"
          className="popover-menu absolute bottom-full right-0 z-40 mb-2 w-[292px] p-3 animate-fade-scale"
        >
          {/* 标题行：两种形态保持完全一致的左对齐与高度，切换零跳动 */}
          <div className="mb-2.5 flex items-center gap-1.5">
            {persistentMode ? (
              <>
                <InfinityIcon size={14} className="text-accent" />
                <span className="text-sm font-semibold text-accent">持续模式</span>
                <span className="rounded-full bg-bg-surface-soft px-1.5 py-0.5 text-caption text-text-muted">
                  额度消耗更快
                </span>
              </>
            ) : (
              <>
                <span className="text-sm text-text-secondary">推理</span>
                <span className="text-sm font-semibold text-accent">{current.label}</span>
              </>
            )}
            <button
              type="button"
              onClick={() => setShowHelp((v) => !v)}
              aria-label={persistentMode ? '持续模式说明' : '档位说明'}
              aria-expanded={showHelp}
              className={`focus-ring ml-auto grid h-4 w-4 shrink-0 place-items-center rounded-full border transition-colors duration-fast active:scale-[0.97] ${
                showHelp
                  ? 'border-accent/50 text-accent'
                  : 'border-border text-text-quaternary hover:border-accent/40 hover:text-accent'
              }`}
            >
              <HelpCircle size={11} />
            </button>
          </div>

          {showHelp && (
            <p className="mb-2.5 rounded-card bg-bg-surface-soft px-2 py-1.5 text-caption leading-relaxed text-text-muted animate-fade-in">
              {persistentMode
                ? '持续模式（Persistent）：开启后锁定高自治思考框架，自动发起自主复核、校验与自愈修复，直到 100% 验证通过后休眠（休眠不消耗额度）。'
                : current.desc}
            </p>
          )}

          {/* 轴标行：两种形态等高占位，切换无高度跳变 */}
          <div className="mb-1.5 flex items-center gap-2">
            <span className="text-caption text-text-tertiary">{persistentMode ? 'Persistent' : '更快'}</span>
            <span
              aria-hidden
              className="h-px flex-1"
              style={{
                background: `linear-gradient(to right, transparent, color-mix(in srgb, ${mosaicColor} ${persistentMode ? 55 : 45}%, transparent))`
              }}
            />
            <span className={`text-caption ${persistentMode ? 'text-accent' : 'text-text-tertiary'}`}>
              {persistentMode ? '自主验证闭环' : '更聪明'}
            </span>
            {!persistentMode && <span className="w-[30px] shrink-0 text-center text-caption text-text-tertiary">持续</span>}
          </div>

          {/* 轨道区：共享 .mosaic-track + .mosaic-sheen + 3D 白色圆钮统一视觉体系 */}
          {persistentMode ? (
            <PersistentStarTrack
              active={isStreaming}
              themeColor={mosaicColor}
              height={TRACK_H}
              knobDiameter={KNOB_D}
              onExit={togglePersistent}
              onPickRatio={(ratio) => {
                const target = REASONING_LEVELS[Math.round(ratio * (LEVEL_COUNT - 1))]
                if (target) commit(target.value)
              }}
            />
          ) : (
            <div className="flex items-center gap-2">
              <div
                ref={trackRef}
                className="mosaic-track relative flex-1 overflow-hidden rounded-full"
                style={{ height: `${TRACK_H}px` }}
              >
                <ReasoningMosaicTrack
                  fill={thinking ? mosaicFill : 0}
                  level={idx}
                  active={isStreaming}
                  pointerX={pointerRatio}
                  themeColor={mosaicColor}
                  className="absolute inset-0"
                />
                <span aria-hidden className="mosaic-sheen pointer-events-none absolute inset-0 rounded-full" />

                <div
                  ref={sliderRef}
                  role="slider"
                  tabIndex={reasoningCapable ? 0 : -1}
                  aria-label="思考强度"
                  aria-orientation="horizontal"
                  aria-valuemin={1}
                  aria-valuemax={LEVEL_COUNT}
                  aria-valuenow={idx + 1}
                  aria-valuetext={`${current.label} —— ${current.desc}`}
                  aria-disabled={!reasoningCapable}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={endDrag}
                  onPointerCancel={endDrag}
                  onKeyDown={handleKeyDown}
                  className={`focus-ring absolute inset-0 ${reasoningCapable ? (dragging ? 'cursor-grabbing' : 'cursor-grab') : 'cursor-not-allowed'}`}
                >
                  <span
                    aria-hidden
                    className="pointer-events-none absolute top-1/2 rounded-full transition-[width,height,left,box-shadow,background] duration-base ease-out-quart"
                    style={{
                      left: `${knobLeft}px`,
                      width: `${dragging ? KNOB_D + 3 : KNOB_D}px`,
                      height: `${dragging ? KNOB_D + 3 : KNOB_D}px`,
                      transform: 'translate(-50%, -50%)',
                      background: 'radial-gradient(circle at 34% 26%, #ffffff 0%, #f4f6f9 58%, #dce1ea 100%)',
                      border: `1px solid ${thinking ? `color-mix(in srgb, ${mosaicColor} 30%, transparent)` : 'var(--border-subtle)'}`,
                      boxShadow: thinking ? '0 1px 2px rgba(0,0,0,0.18), 0 3px 8px -1px rgba(0,0,0,0.22)' : '0 1px 2px rgba(0,0,0,0.14), 0 2px 5px -1px rgba(0,0,0,0.18)',
                      opacity: thinking ? 1 : 0.82
                    }}
                  />
                </div>
              </div>

              <PersistentToggleButton
                size={TRACK_H}
                disabled={!reasoningCapable}
                pressed={persistentMode}
                onClick={togglePersistent}
              />
            </div>
          )}

          {/* 底部档位刻度：6 档对齐（5 档手动 + 右侧 ∞ 持续），零跳动且任意点击可自由切换 */}
          <div className="mt-2 flex items-center gap-2">
            <div className="flex flex-1 justify-between">
              {REASONING_LEVELS.map((level, i) => {
                const isCurrent = !persistentMode && i === idx
                return (
                  <button
                    type="button"
                    key={level.value}
                    onClick={() => commit(level.value)}
                    disabled={!reasoningCapable}
                    aria-current={isCurrent}
                    className="focus-ring rounded-control px-1 text-caption transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-40"
                    style={{ minWidth: '1.5rem' }}
                  >
                    <span
                      className={`inline-block transition-[color,transform] duration-fast ease-out-quart ${
                        isCurrent
                          ? 'text-accent font-semibold'
                          : 'text-text-tertiary hover:text-text-secondary'
                      }`}
                      style={{ transform: isCurrent ? 'translateY(-0.5px)' : 'none' }}
                    >
                      {level.label}
                    </span>
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              onClick={togglePersistent}
              disabled={!reasoningCapable}
              aria-current={persistentMode}
              className="focus-ring w-[30px] shrink-0 rounded-control text-center text-caption transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className={persistentMode ? 'font-semibold text-accent' : 'text-text-tertiary hover:text-text-secondary'}>
                持续
              </span>
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
