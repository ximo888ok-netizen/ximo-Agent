// ── ChatMessage[] → TranscriptItem[] 主转换 ────────────────────────────
// 支持图 1 式「正文与事件链按真实发生时间顺序自然交错」：
// - 存在有序 segments[].events 时，reasoning / tool / content 全部按真实时间顺序交错输出；
// - 流式与持久化走同一套 orderedProcess 管线，彻底杜绝结束跳变和历史假“正在思考”；
// - 没有 events 的老历史消息平滑回退到传统兜底路径，不丢任何内容。

import type { ChatMessage, ToolResult, StreamingSegment } from '@shared/types'
import type { TranscriptItem, ToolItem, AssistantItem } from '@renderer/lib/transcriptTypes'
import { isReadOnlyTool, isShellTool, summarizeToolResult } from './toolMeta'
import { processItemsFromSegments } from './orderedProcess'

export function adaptMessages(
  messages: ChatMessage[],
  streamingToolCalls?: {
    name: string
    status: 'thinking' | 'calling' | 'done' | 'error'
    args?: string
    result?: string
    toolCallId?: string
    durationMs?: number
  }[],
  streamingAssistantId?: string | null,
  streamingSegments?: StreamingSegment[],
): TranscriptItem[] {
  const items: TranscriptItem[] = []
  let seq = 0

  for (const msg of messages) {
    if (msg.role === 'user') {
      items.push({
        kind: 'user',
        id: msg.id,
        text: msg.content,
        timestamp: msg.timestamp,
        slashCommand: msg.slashCommand,
      })
      continue
    }

    if (msg.role === 'assistant') {
      const hasReasoning = Boolean(msg.reasoningContent?.trim())
      const hasText = Boolean(msg.content?.trim())
      const isStreamingPlaceholder = streamingAssistantId === msg.id

      const orderedSource = isStreamingPlaceholder
        ? (streamingSegments?.some((s) => s.events?.length || s.toolCalls.length || s.reasoning.trim() || s.content.trim())
            ? streamingSegments
            : null)
        : (msg.segments?.some((s) => s.events?.length || s.toolCalls?.length) ? msg.segments : null)

      const orderedItems = orderedSource
        ? processItemsFromSegments(
            orderedSource,
            msg.id,
            {
              calls: isStreamingPlaceholder
                ? (streamingToolCalls ?? []).map((tc) => ({
                    id: tc.toolCallId ?? '',
                    name: tc.name,
                    args: tc.args ?? '',
                    status: tc.status,
                    result: tc.result,
                    durationMs: tc.durationMs,
                  }))
                : (msg.toolCalls ?? []).map((tc) => ({
                    id: tc.id,
                    name: tc.name,
                    args: JSON.stringify(tc.arguments),
                    status: 'done',
                  })),
              results: msg.toolResults ?? [],
            },
            {
              isStreaming: isStreamingPlaceholder,
              model: msg.model,
            },
          )
        : null

      const useOrdered = Boolean(orderedItems && orderedItems.length > 0)
      const orderedHasContent = Boolean(
        orderedItems?.some((it) => it.kind === 'assistant' && Boolean(it.text.trim())),
      )

      if (useOrdered && orderedItems) {
        for (const it of orderedItems) items.push(it)
      } else if (hasReasoning) {
        items.push({
          kind: 'assistant',
          id: `${msg.id}-r`,
          text: '',
          reasoning: msg.reasoningContent!,
          streaming: false,
          reasoningComplete: true,
        })
      }

      if (msg.toolCalls && !useOrdered) {
        const resultMap = new Map<string, ToolResult>()
        if (msg.toolResults) {
          for (const tr of msg.toolResults) {
            resultMap.set(tr.toolCallId, tr)
          }
        }

        for (const tc of msg.toolCalls) {
          const result = resultMap.get(tc.id)
          const argsStr = JSON.stringify(tc.arguments)
          const isErr = result && !result.success
          items.push({
            kind: 'tool',
            id: tc.id,
            name: tc.name,
            args: argsStr,
            readOnly: isReadOnlyTool(tc.name),
            status: result ? (isErr ? 'error' : 'done') : 'done',
            output: result?.content,
            error: result?.error,
            screenshot: result?.screenshot,
            summary: summarizeToolResult(tc.name, argsStr, result?.content),
            isShell: isShellTool(tc.name),
          } as ToolItem)
        }
      }

      // 仅当有序交错流尚未产出正文时，才补充 msg.content（或首字等待占位）
      if (!orderedHasContent) {
        if (hasText) {
          items.push({
            kind: 'assistant',
            id: msg.id,
            text: msg.content,
            reasoning: '',
            streaming: false,
            reasoningComplete: true,
            model: msg.model,
            ...(isStreamingPlaceholder && useOrdered ? { liveTextOnly: true } : {}),
          } as AssistantItem)
        } else if (isStreamingPlaceholder && !useOrdered) {
          // 刚发消息、尚未收到任何 token 时的等待占位
          items.push({
            kind: 'assistant',
            id: msg.id,
            text: '',
            reasoning: '',
            streaming: true,
            reasoningComplete: false,
          } as AssistantItem)
        }
      }
      continue
    }
  }

  // 补漏：若 streamingToolCalls 里有极少数未写入 events 的工具，按 toolCallId 去重补齐
  if (streamingToolCalls && streamingAssistantId) {
    const alreadyEmitted = new Set(
      items.flatMap((it) => (it.kind === 'tool' ? [it.id] : [])),
    )
    for (const stc of streamingToolCalls) {
      const id = stc.toolCallId || `streaming-tool-${seq++}`
      if (alreadyEmitted.has(id)) continue
      const isRunning = stc.status === 'calling' || stc.status === 'thinking'
      const isErr = stc.status === 'error'
      items.push({
        kind: 'tool',
        id,
        name: stc.name,
        args: stc.args || '',
        readOnly: isReadOnlyTool(stc.name),
        status: isRunning ? 'running' : isErr ? 'error' : 'done',
        output: stc.result,
        durationMs: stc.durationMs,
        summary: stc.result ? summarizeToolResult(stc.name, stc.args || '', stc.result) : undefined,
        isShell: isShellTool(stc.name),
      } as ToolItem)
    }
  }

  return items
}
