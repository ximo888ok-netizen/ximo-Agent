// ── 有序交错事件流 → TranscriptItem[] ──────────────────────────────────
// 严格按 StreamingSegment[].events 真实发生顺序交错输出：
//   正文段落 ↔ 轻轨工具/思考事件 ↔ 正文段落 ↔ 轻轨工具/思考事件
// 彻底消除“过程全堆上面、文字全堆下面”的割裂感，同时保证流式与持久化 100% 同序无跳变。
//
// ⚠️ 关键防呆：只有 `isStreaming === true` 时才允许给末尾事件挂 running / streaming 态；
// 任何历史/已结束/已取消会话一律强制收敛为 done/error，杜绝图 2 历史会话残留“正在思考”。

import type { ToolResult, StreamingSegment } from '@shared/types'
import type { TranscriptItem, ToolItem, AssistantItem, SubAgentItem } from '@renderer/lib/transcriptTypes'
import { isReadOnlyTool, isShellTool, summarizeToolResult } from './toolMeta'

export function processItemsFromSegments(
  segments: StreamingSegment[],
  assistantId: string,
  flat?: {
    calls: { id: string; name: string; args: string; status: string; result?: string; durationMs?: number }[]
    results: ToolResult[]
  },
  options?: {
    isStreaming?: boolean
    model?: string
  },
): TranscriptItem[] {
  const isStreaming = Boolean(options?.isStreaming)
  const model = options?.model
  const out: TranscriptItem[] = []
  const emittedToolIds = new Set<string>()
  let lastReasoningId: string | null = null
  let lastEventType: string | null = null
  let firstContentAssigned = false

  const flatById = new Map<string, { id: string; name: string; args: string; status: string; result?: string; durationMs?: number }>()
  for (const c of flat?.calls ?? []) if (c.id) flatById.set(c.id, c)
  const resultById = new Map<string, ToolResult>()
  for (const r of flat?.results ?? []) resultById.set(r.toolCallId, r)

  const buildToolItem = (
    id: string,
    evName: string,
    evArgs: string,
    evResult: string | undefined,
    evStatus: string | undefined,
    evDurationMs?: number,
  ): ToolItem => {
    const info = flatById.get(id)
    const res = resultById.get(id)
    const name = info?.name || evName
    const args = info?.args || evArgs
    const output = res?.content ?? info?.result ?? evResult
    const rawStatus = info?.status ?? evStatus ?? 'done'
    // 非活跃流（已结束/已取消/历史会话）绝不允许出现 running 态
    const calling = isStreaming && (rawStatus === 'calling' || rawStatus === 'thinking')
    const isErr = Boolean((res && !res.success) || rawStatus === 'error' || evStatus === 'error')
    const durationMs = info?.durationMs ?? evDurationMs
    return {
      kind: 'tool',
      id,
      name,
      args,
      readOnly: isReadOnlyTool(name),
      status: calling ? 'running' : isErr ? 'error' : 'done',
      output,
      error: res?.error,
      durationMs,
      screenshot: res?.screenshot,
      summary: summarizeToolResult(name, args, output),
      isShell: isShellTool(name),
    } as ToolItem
  }

  const pushContentItem = (id: string, rawText: string): void => {
    const text = rawText.trim()
    if (!text) return
    out.push({
      kind: 'assistant',
      id,
      text: rawText,
      reasoning: '',
      streaming: false,
      reasoningComplete: true,
      liveTextOnly: true,
      ...(!firstContentAssigned && model ? { model } : {}),
    } as AssistantItem)
    firstContentAssigned = true
    lastEventType = 'content'
  }

  for (let si = 0; si < segments.length; si++) {
    const seg = segments[si]
    const events = seg.events
    const segTools = seg.toolCalls ?? []

    if (!events || events.length === 0) {
      if (seg.reasoning?.trim()) {
        const id = `${assistantId}-r${si}`
        out.push({
          kind: 'assistant',
          id,
          text: '',
          reasoning: seg.reasoning,
          streaming: false,
          reasoningComplete: true,
        } as AssistantItem)
        lastReasoningId = id
        lastEventType = 'reasoning'
      }
      if (seg.content?.trim()) {
        pushContentItem(`${assistantId}-c${si}`, seg.content)
      }
      for (let ti = 0; ti < segTools.length; ti++) {
        const tc = segTools[ti]
        const id = tc.toolCallId ?? `${assistantId}-t${si}-${ti}`
        if (emittedToolIds.has(id)) continue
        emittedToolIds.add(id)
        out.push(buildToolItem(id, tc.name, tc.args ?? '', tc.result, tc.status, tc.durationMs))
      }
      if (segTools.length > 0) lastEventType = 'tool'
      if (seg.expertEvents && seg.expertEvents.length > 0) {
        out.push({
          kind: 'subagent',
          id: `${assistantId}-sa-${si}`,
          events: seg.expertEvents,
        } as SubAgentItem)
      }
      continue
    }

    for (let ei = 0; ei < events.length; ei++) {
      const ev = events[ei]
      if (ev.type === 'reasoning') {
        if (!ev.text?.trim()) continue
        const id = `${assistantId}-r${si}-${ei}`
        out.push({
          kind: 'assistant',
          id,
          text: '',
          reasoning: ev.text,
          streaming: false,
          reasoningComplete: true,
        } as AssistantItem)
        lastReasoningId = id
        lastEventType = 'reasoning'
      } else if (ev.type === 'tool') {
        const id = ev.toolCallId ?? `${assistantId}-t${si}-${ei}`
        if (emittedToolIds.has(id)) continue
        emittedToolIds.add(id)
        out.push(buildToolItem(
          id,
          ev.toolName ?? '',
          ev.args ?? '',
          ev.result,
          ev.status,
          ev.durationMs,
        ))
        lastEventType = 'tool'
      } else if (ev.type === 'content') {
        if (ev.text?.trim()) {
          pushContentItem(`${assistantId}-c${si}-${ei}`, ev.text)
        }
      }
    }

    if (seg.expertEvents && seg.expertEvents.length > 0) {
      out.push({
        kind: 'subagent',
        id: `${assistantId}-sa-${si}`,
        events: seg.expertEvents,
      } as SubAgentItem)
    }
  }

  // 仅当本会话「确实正在实时流式运行」且末尾事件为 reasoning 时，才标记为进行中
  if (isStreaming && lastEventType === 'reasoning' && lastReasoningId) {
    const target = out.find((it) => it.id === lastReasoningId)
    if (target && target.kind === 'assistant') {
      target.streaming = true
      target.reasoningComplete = false
    }
  }

  return out
}
