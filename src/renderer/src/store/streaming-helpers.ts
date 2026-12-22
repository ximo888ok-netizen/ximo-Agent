import type { StreamingSegment } from '@shared/types'

/** rAF 批处理器 — 将高频流式更新合并到每帧一次 */
export class StreamingBatcher {
  private rafId: number | null = null
  private dirty = false

  constructor(
    private readonly flush: (segments: StreamingSegment[]) => void,
    private readonly getSegments: () => StreamingSegment[],
  ) {}

  schedule(): void {
    this.dirty = true
    if (this.rafId !== null) return
    this.rafId = requestAnimationFrame(() => {
      this.rafId = null
      if (!this.dirty) return
      this.dirty = false
      const segCopy: StreamingSegment[] = this.getSegments().map(s => ({
        reasoning: s.reasoning,
        content: s.content,
        toolCalls: s.toolCalls.map(tc => ({ ...tc })),
        ...(s.expertEvents ? { expertEvents: s.expertEvents.map(e => ({ ...e })) } : {}),
        ...(s.events ? { events: s.events.map(e => ({ ...e })) } : {}),
      }))
      this.flush(segCopy)
    })
  }

  cancel(): void {
    if (this.rafId !== null) { cancelAnimationFrame(this.rafId); this.rafId = null }
    this.dirty = false
  }
}

/** 移除 'thinking' 创建的尾部空 segment */
export function trimTrailingEmpty(segments: StreamingSegment[]): void {
  while (segments.length > 1) {
    const last = segments[segments.length - 1]
    if (last && !last.reasoning && !last.content && !last.toolCalls.length && !last.expertEvents?.length && !last.events?.length) {
      segments.pop()
    } else {
      break
    }
  }
}

/** 判断某段是否还有后续工具调用（即该段内的 content 属于过程旁白而非最终正文） */
function segmentHasToolsAfterContent(seg: StreamingSegment): boolean {
  if (seg.events && seg.events.length > 0) {
    let lastContentIdx = -1
    let lastToolIdx = -1
    for (let i = 0; i < seg.events.length; i++) {
      const t = seg.events[i].type
      if (t === 'content' && seg.events[i].text?.trim()) lastContentIdx = i
      if (t === 'tool') lastToolIdx = i
    }
    return lastToolIdx > lastContentIdx
  }
  return seg.toolCalls.length > 0
}

/** 提取某段中位于最后一个工具调用之后的纯回答文本 */
function trailingContentAfterTools(seg: StreamingSegment): string {
  if (seg.events && seg.events.length > 0) {
    let lastToolIdx = -1
    for (let i = 0; i < seg.events.length; i++) {
      if (seg.events[i].type === 'tool') lastToolIdx = i
    }
    if (lastToolIdx < 0) return seg.content
    return seg.events
      .slice(lastToolIdx + 1)
      .filter((ev) => ev.type === 'content' && ev.text)
      .map((ev) => ev.text!)
      .join('')
  }
  return seg.toolCalls.length > 0 ? '' : seg.content
}

/**
 * 提取流式实时展示在正文区的回答文本：
 * - 只返回**当前最后一段且位于其所有工具调用之后**的回答文本；
 * - 早前轮次在调工具前输出的过渡旁白（如“我先查一下磁盘…”）留在过程区按序展示，
 *   不再错位挂在最底部正文区。
 */
export function extractLiveAnswer(segments: StreamingSegment[]): string {
  if (segments.length === 0) return ''
  const last = segments[segments.length - 1]
  if (!last) return ''
  if (segmentHasToolsAfterContent(last)) return ''
  return trailingContentAfterTools(last)
}

/**
 * 提取任务完成后的最终回答正文：
 * - 多轮工具任务中，只保留最后一个“位于全部工具之后的纯回答段”，彻底剥离中间过程旁白；
 * - 若整轮任务从未产出最终结论（例如中途取消或工具报错直接中断），兜底保留最后一段非空文本避免空白消息。
 */
export function extractFinalAnswer(segments: StreamingSegment[]): string {
  const nonEmpty = segments.filter(
    (s) => s.reasoning.trim() || s.content.trim() || s.toolCalls.length > 0 || (s.events?.length ?? 0) > 0,
  )
  if (nonEmpty.length === 0) return ''

  // 检查最后一段是否在全部工具之后产出了正式回答
  const last = nonEmpty[nonEmpty.length - 1]
  const lastTrailing = trailingContentAfterTools(last).trim()
  if (lastTrailing) return lastTrailing

  // 如果最后一段本身只是空的工具收尾，往前找最近一段无后续工具的回答
  for (let i = nonEmpty.length - 1; i >= 0; i--) {
    const seg = nonEmpty[i]
    const hasLaterTools = nonEmpty.slice(i + 1).some((s) => s.toolCalls.length > 0 || s.events?.some((e) => e.type === 'tool'))
    if (hasLaterTools) break
    const trailing = trailingContentAfterTools(seg).trim()
    if (trailing) return trailing
  }

  // 兜底：没有任何正式收尾正文时（如中途取消），退回最后一段非空文本
  for (let i = nonEmpty.length - 1; i >= 0; i--) {
    if (nonEmpty[i].content.trim()) return nonEmpty[i].content.trim()
  }
  return ''
}

/**
 * 计算持久化用的 segments：
 * - 只要存在有序 events 或工具调用（哪怕只有 1 个 segment！）都保留，
 *   确保单轮带工具的任务结束瞬间不丢失真实发生顺序、不发生布局跳变。
 */
export function computePersistSegments(segments: StreamingSegment[]): StreamingSegment[] | undefined {
  const nonEmpty = segments.filter(
    (s) => s.reasoning || s.content || s.toolCalls.length || s.expertEvents?.length || s.events?.length,
  )
  if (nonEmpty.length === 0) return undefined
  const hasProcess = nonEmpty.length > 1 || nonEmpty.some((s) => s.toolCalls.length > 0 || (s.events?.some((e) => e.type === 'tool' || e.type === 'reasoning') ?? false))
  if (!hasProcess) return undefined
  return nonEmpty.map((s) => ({
    reasoning: s.reasoning,
    content: s.content,
    toolCalls: s.toolCalls.map((tc) => ({
      ...tc,
      status: tc.status === 'error' ? 'error' as const : 'done' as const,
    })),
    ...(s.expertEvents ? { expertEvents: s.expertEvents.map((e) => ({ ...e })) } : {}),
    ...(s.events
      ? {
          events: s.events.map((e) =>
            e.type === 'tool'
              ? { ...e, status: e.status === 'error' ? 'error' as const : 'done' as const }
              : { ...e },
          ),
        }
      : {}),
  }))
}

/** 扁平化 segments 的内容（保留给纯兜底场景） */
export function flatContent(segments: StreamingSegment[]): string {
  return segments.map(s => s.content).filter(Boolean).join('\n\n')
}

/** 扁平化 segments 的推理内容 */
export function flatReasoning(segments: StreamingSegment[]): string {
  return segments.map(s => s.reasoning).filter(Boolean).join('\n\n')
}
