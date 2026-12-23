// ── 对话历史 → API 消息转换 ────────────────────────────────────────────
// buildApiMessages 的最后阶段：把 conversation.messages 重放为
// assistant/tool/user 消息序列（保留 tool_calls 配对与 reasoning_content 回传）。
// 从 buildApiMessages 拆出：无状态纯函数，结果追加进调用方传入的 messages。

import type { ApiMessage, ChatMessage, Conversation, ReasoningEffort } from '@shared/types'
import { truncateToolResult, type AgentConfig } from '@shared/context-compress'
import { isToolPairComplete, buildInterruptedToolNote } from '@shared/tool-pair'

/** 已完成的历史轮次（后面已有新 user 消息）中，单轮思维链回传字符上限（保留末尾推理结论，保字段不丢避免 A2' 400） */
const HISTORICAL_REASONING_MAX_CHARS = 12_000
/** 已完成的历史轮次中，工具调用数或工具结果总量超过阈值时折叠为结构化文本摘要，避免长程持续模式下一轮 200+ 工具重放撑爆 1M 上下文 */
const HISTORICAL_TURN_FOLD_TOOL_COUNT = 36
const HISTORICAL_TURN_FOLD_RESULT_CHARS = 160_000
const HISTORICAL_MEDIUM_TOOL_COUNT = 12
const HISTORICAL_MEDIUM_TOOL_MAX_CHARS = 2_000

/** 裁剪已完成历史轮次的巨型 reasoning_content（仅在超限时截取尾部，保留字段本身满足 DeepSeek A2'） */
function capHistoricalReasoning(raw: string | undefined, maxChars: number): string {
  if (!raw) return ''
  if (raw.length <= maxChars) return raw
  return `[...较早思考过程已省略 ${raw.length - maxChars} 字符]\n` + raw.slice(-maxChars)
}

/** 将超长历史工具轮次折叠为结构化文本摘要（无 tool_calls / 无孤儿 tool 消息，完整保留文件改动与最终答复） */
function buildFoldedHistoricalTurnContent(msg: ChatMessage): string {
  const toolCalls = msg.toolCalls ?? []
  const toolResults = msg.toolResults ?? []
  const counts = new Map<string, number>()
  const touchedFiles = new Set<string>()

  for (const tc of toolCalls) {
    counts.set(tc.name, (counts.get(tc.name) ?? 0) + 1)
    const fp = tc.arguments?.filePath ?? tc.arguments?.path ?? tc.arguments?.targetPath
    if (typeof fp === 'string' && fp.trim()) {
      touchedFiles.add(fp.trim())
    }
  }

  const breakdown = [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 12)
    .map(([name, n]) => `${name}×${n}`)
    .join(', ')

  const failedCount = toolResults.filter((r) => !r.success).length
  const recentTail = toolCalls.slice(-8).map((tc, idx) => {
    const res = toolResults.find((r) => r.toolCallId === tc.id) ?? toolResults[toolCalls.length - 8 + idx]
    const status = res ? (res.success ? 'OK' : `ERR: ${(res.error || '').slice(0, 80)}`) : 'DONE'
    const argPreview = JSON.stringify(tc.arguments ?? {}).slice(0, 100)
    return `- ${tc.name}(${argPreview}) → ${status}`
  })

  const headerLines = [
    `[历史长程执行已折叠 — 本轮共执行 ${toolCalls.length} 次工具调用（失败 ${failedCount} 次）：${breakdown}]`,
  ]
  if (touchedFiles.size > 0) {
    const filesList = [...touchedFiles].slice(0, 30).join(', ')
    headerLines.push(`[涉及文件 (${touchedFiles.size})：${filesList}${touchedFiles.size > 30 ? ' ...' : ''}]`)
  }
  if (recentTail.length > 0) {
    headerLines.push('[末段工具调用记录]', ...recentTail)
  }

  const finalText = (msg.content || '').trim()
  return finalText
    ? `${headerLines.join('\n')}\n\n${finalText}`
    : headerLines.join('\n')
}

/**
 * 把对话历史重放为 API 消息并追加到 messages（含 system 消息过滤、长程历史折叠与 A2' 回传）
 */
export function appendHistoryMessages(
  messages: ApiMessage[],
  conversation: Conversation,
  config: AgentConfig,
  thinkingMode?: boolean,
  reasoningEffort?: ReasoningEffort
): void {
  // ── A2' reasoning_content 回传策略 ──
  // 官方约束（api-docs.deepseek.com/guides/thinking_mode）：
  // 请求携带 tools 参数时，历史里**所有** assistant 轮的 reasoning_content 都必须
  // 原样回传 —— 包括没有发生工具调用的轮次。回传不正确 = 400
  // 「The reasoning_content in the thinking mode must be passed back to the API」。
  //
  // 两条判定：
  //   1. 本次是思考模式 → 历史每个 assistant 轮都要带（没有存储值的补空串，
  //      至少保证字段存在；空串不影响 API 侧的上下文拼接）
  //   2. 本轮自身存了 reasoning → 带真实内容（思考模式中途关掉时，
  //      历史里已有的思维链仍须回传，否则下一次带 tools 的请求照样 400）
  const replayReasoning = Boolean(thinkingMode && reasoningEffort !== 'off')

  // 定位最后一条 user 消息索引：位于其之前的 assistant 轮均为已完成历史轮次
  let lastUserIdx = -1
  for (let i = conversation.messages.length - 1; i >= 0; i--) {
    if (conversation.messages[i].role === 'user') {
      lastUserIdx = i
      break
    }
  }

  for (let idx = 0; idx < conversation.messages.length; idx++) {
    const msg = conversation.messages[idx]
    const isCompletedPastTurn = idx < lastUserIdx

    // 保留持久化的 system 消息（监督纠正等 Loop 内注入的），跳过运行时的 system 消息（记忆等）
    // 监督纠正消息以「--- 监督审查（第 X 轮）---」开头（buildCorrectionMessage 格式），
    // 主进程 Loop 内已注入 messages 末尾，重建时必须保留，否则前缀字节漂移 → 缓存 miss
    if (msg.role === 'system') {
      if (msg.content.startsWith('--- 监督审查') || msg.content.startsWith('⚠️ 审查结论') || msg.content.startsWith('## 任务意图分析结果')) {
        messages.push({ role: 'system', content: msg.content })
      }
      continue
    }

    if (msg.role === 'assistant') {
      const needReasoningField = replayReasoning || msg.reasoningContent !== undefined
      const reasoningVal = isCompletedPastTurn
        ? capHistoricalReasoning(msg.reasoningContent, HISTORICAL_REASONING_MAX_CHARS)
        : (msg.reasoningContent ?? '')

      // 如果 assistant 消息携带了工具调用，需要完整保留 tool_calls 和 tool 结果
      if (msg.toolCalls && msg.toolCalls.length > 0) {
        // 配对完整性保护：tool_calls 与 tool 结果必须一一对应，
        // 否则（流中断/部分结果丢失）放弃 tool_calls 结构，转文本说明，
        // 避免产生孤儿 tool_calls 触发 DeepSeek 400。
        if (!isToolPairComplete(msg.toolCalls, msg.toolResults)) {
          messages.push({
            role: 'assistant',
            content: (msg.content || '') + buildInterruptedToolNote(msg.toolCalls, msg.toolResults),
            ...(msg.serverToolCalls?.length ? { server_tool_calls: msg.serverToolCalls } : {}),
            ...(needReasoningField ? { reasoning_content: reasoningVal } : {})
          })
          continue
        }

        // 长程持续模式保护：如果一个已完成历史轮次包含海量工具调用（例如运行 4 小时累积 200+ 次工具），
        // 直接原样重放会在下一轮首包就超出 1M 上下文窗口（400 prompt is too long）。
        // 折叠为结构化文本摘要（无 tool_calls / 无孤儿 tool），既保留关键产物与结论，又确保下一轮秒开不爆窗。
        const totalToolResultChars = (msg.toolResults ?? []).reduce(
          (acc, r) => acc + Math.min((r.content?.length ?? 0) + (r.error?.length ?? 0), config.maxToolResultChars),
          0
        )
        const totalToolArgChars = msg.toolCalls.reduce(
          (acc, tc) => acc + (tc.arguments ? JSON.stringify(tc.arguments).length : 0),
          0
        )
        if (
          isCompletedPastTurn &&
          (msg.toolCalls.length > HISTORICAL_TURN_FOLD_TOOL_COUNT ||
            totalToolResultChars + totalToolArgChars > HISTORICAL_TURN_FOLD_RESULT_CHARS)
        ) {
          messages.push({
            role: 'assistant',
            content: buildFoldedHistoricalTurnContent(msg),
            ...(msg.serverToolCalls?.length ? { server_tool_calls: msg.serverToolCalls } : {}),
            ...(needReasoningField
              ? { reasoning_content: capHistoricalReasoning(msg.reasoningContent, 4_000) }
              : {})
          })
          continue
        }

        messages.push({
          role: 'assistant',
          content: msg.content || '',
          tool_calls: msg.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function' as const,
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) }
          })),
          // A2' 回传真实 reasoning（原来是空串 —— 空串就是"思维链丢了"，直接 400）
          ...(msg.serverToolCalls?.length ? { server_tool_calls: msg.serverToolCalls } : {}),
          ...(needReasoningField ? { reasoning_content: reasoningVal } : {})
        })
        // 追加每条 tool 结果作为 tool 角色消息
        // 使用 truncateToolResult 截断 — 与 Agent Loop 中的截断逻辑一致，确保缓存前缀一致
        const effectiveConfig: AgentConfig =
          isCompletedPastTurn && msg.toolCalls.length > HISTORICAL_MEDIUM_TOOL_COUNT
            ? { ...config, maxToolResultChars: Math.min(config.maxToolResultChars, HISTORICAL_MEDIUM_TOOL_MAX_CHARS) }
            : config
        if (msg.toolResults) {
          for (const result of msg.toolResults) {
            const rawContent = result.success ? (result.content || '') : `Error: ${result.error || '未知错误'}`
            messages.push({
              role: 'tool',
              content: truncateToolResult(rawContent, effectiveConfig),
              tool_call_id: result.toolCallId
            })
          }
        }
      } else {
        // 纯文本 assistant 轮 —— 同样要回传 reasoning_content。
        // 官方明确「即使是模型没有进行工具调用的轮次也要回传」，
        // 这条原先完全没带，是 400 最常见的触发点（每轮无工具回答都会留下一个缺字段的消息）
        messages.push({
          role: 'assistant',
          content: msg.content,
          ...(msg.serverToolCalls?.length ? { server_tool_calls: msg.serverToolCalls } : {}),
          ...(needReasoningField ? { reasoning_content: reasoningVal } : {})
        })
      }
    } else {
      // user 消息 — 如果携带 slashCommand，将 systemHint 拼接到 content 前面发送给 API
      // systemHint 可能在旧版本持久化数据中不存在（undefined），用 ?? '' 兜底
      const userContent = msg.slashCommand ? (msg.slashCommand.systemHint ?? '') + msg.content : msg.content
      messages.push({ role: msg.role, content: userContent })
    }
  }
}
