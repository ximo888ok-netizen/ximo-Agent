import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react'

/** 独立面板折叠后的限高（px）—— 超过这么多才出现「展开」 */
const CLAMP_PX = 320

/**
 * 推理正文渲染 —— 把一段裸文本切成段落，并高亮「正在写的那一段」。
 */
export function splitReasoningParagraphs(text: string): string[] {
  const byBlank = text.split(/\n{2,}/)
  if (byBlank.length > 1) return byBlank.map((s) => s.trim()).filter(Boolean)
  return text.split(/\n/).map((s) => s.trim()).filter(Boolean)
}

/** 从一段思考文本提炼单行可读摘要（用于已完成思考的自动微缩行） */
export function summarizeReasoningTitle(text: string): string {
  const lines = text
    .split('\n')
    .map((l) => l.replace(/^[#>*\-+\d.\s`]+/, '').trim())
    .filter((l) => l.length >= 2)
  const first = lines[0] ?? text.replace(/\s+/g, ' ').trim()
  if (!first) return '已完成思考'
  // 截取第一句或前 44 字
  const sentenceEnd = first.search(/[。！？!?；;]/)
  const picked = sentenceEnd >= 6 && sentenceEnd <= 44 ? first.slice(0, sentenceEnd) : first
  return picked.length > 44 ? `${picked.slice(0, 43)}…` : picked
}

export function ReasoningText({ text, running }: { text: string; running?: boolean }): React.ReactElement | null {
  const paragraphs = useMemo(() => splitReasoningParagraphs(text), [text])
  if (paragraphs.length === 0) return null

  return (
    <div className="reasoning-text">
      {paragraphs.map((paragraph, i) => {
        const isTail = Boolean(running) && i === paragraphs.length - 1
        return (
          <p
            key={i}
            className={`reasoning-text__p${isTail ? ' reasoning-text__p--tail' : ''}`}
          >
            {paragraph}
          </p>
        )
      })}
    </div>
  )
}

/**
 * 过程面板内的聚焦式思考步骤：
 * - 进行中（running）：4 行聚焦实时视窗（~92px，顶部柔和渐隐，自动贴底），看清当下思考而不刷屏；
 * - 已完成（!running）：自动微缩成单行可展开摘要（~28px），点击才展开完整思考链，彻底告别灰字瀑布墙。
 */
export function CompactReasoningStep({
  text,
  running,
  stepIndex,
}: {
  text: string
  running?: boolean
  stepIndex?: number
}): React.ReactElement | null {
  const [expanded, setExpanded] = useState(false)
  const liveBoxRef = useRef<HTMLDivElement>(null)
  const trimmed = text.trim()

  useLayoutEffect(() => {
    const el = liveBoxRef.current
    if (!el || !running) return
    el.scrollTop = el.scrollHeight
  }, [trimmed, running])

  if (!trimmed) return null

  const summary = summarizeReasoningTitle(trimmed)

  if (running) {
    return (
      <div className="step-reasoning step-reasoning--live">
        <div className="step-reasoning__live-head">
          <span className="step-reasoning__pulse" aria-hidden />
          <span className="step-reasoning__live-label">
            {stepIndex ? `正在思考 · 第 ${stepIndex} 步` : '正在思考'}
          </span>
        </div>
        <div ref={liveBoxRef} className="step-reasoning__live-viewport">
          <ReasoningText text={trimmed} running={true} />
        </div>
      </div>
    )
  }

  return (
    <div className={`step-reasoning${expanded ? ' step-reasoning--expanded' : ''}`}>
      <button
        type="button"
        className="step-reasoning__row"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
      >
        <Sparkles size={12} className="step-reasoning__icon" aria-hidden />
        <span className="step-reasoning__tag">思考</span>
        <span className="step-reasoning__summary">{summary}</span>
        <ChevronRight
          size={11}
          className={`step-reasoning__chevron${expanded ? ' step-reasoning__chevron--open' : ''}`}
        />
      </button>
      {expanded && (
        <div className="step-reasoning__full">
          <ReasoningText text={trimmed} running={false} />
        </div>
      )}
    </div>
  )
}

/**
 * 独立思考链正文容器（用于非 TurnCollapse 独立推理面板场景）
 */
export function ReasoningBody({ text, running }: { text: string; running?: boolean }): React.ReactElement | null {
  const clampRef = useRef<HTMLDivElement>(null)
  const innerRef = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [overflowing, setOverflowing] = useState(false)

  useLayoutEffect(() => {
    const el = innerRef.current
    if (!el) return
    const measure = (): void => setOverflowing(el.scrollHeight > CLAMP_PX + 4)
    measure()
    const raf = requestAnimationFrame(measure)
    if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(raf)
    const ro = new ResizeObserver(measure)
    ro.observe(el)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  useLayoutEffect(() => {
    const el = clampRef.current
    if (!el || expanded) return
    if (running) el.scrollTop = el.scrollHeight
  }, [text, running, expanded])

  if (!text.trim()) return null

  const showToggle = overflowing || text.length > 800

  return (
    <div className="reasoning-block">
      <div className="reasoning-body">
        <div
          ref={clampRef}
          className={`reasoning-clamp${expanded ? ' reasoning-clamp--open' : ''}`}
          data-running={running ? '' : undefined}
        >
          <div ref={innerRef}>
            <ReasoningText text={text} running={running} />
          </div>
        </div>
      </div>
      {showToggle && (
        <button
          type="button"
          className="reasoning-toggle"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
        >
          <ChevronDown size={12} className={`reasoning-toggle__chevron${expanded ? ' reasoning-toggle__chevron--open' : ''}`} />
          {expanded ? '收起思考链' : '展开全部思考链'}
        </button>
      )}
    </div>
  )
}
