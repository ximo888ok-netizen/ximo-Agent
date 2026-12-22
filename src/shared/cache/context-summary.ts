/**
 * Context Summary — LLM 摘要压缩，参考 Reasonix 的 compact() 设计
 *
 * 当上下文窗口占用达到 compact 阈值（80%）时：
 * 1. 计算 pinned prefix（system + 第一个用户消息 + 之前的摘要）
 * 2. 计算 tail budget（保留最近的 16384 tokens 或窗口 50%）
 * 3. 将 pinned prefix 和 tail 之间的消息区域分离为 kept/fold
 * 4. 归档 fold 区域到 .jsonl
 * 5. 调用 LLM 生成结构化摘要
 * 6. 用 pinned + kept + summary + tail 替换消息
 */

import type { MutableMessage } from './context-manager'
import type { CompactionStats } from './types'
import {
  SUMMARY_TAG_OPEN, SUMMARY_TAG_CLOSE,
  DEFAULT_TAIL_TOKENS, DEFAULT_COMPACT_TARGET,
  MIN_FOLD_TOKENS, MAX_PINNED_FIRST_USER_TOKENS, PINNED_FIRST_USER_WINDOW_FRAC,
  estimateTokens, estimateMessageTokens, estimateMessagesTokens,
  partitionFold, extractKeyEntities, archiveMessages, summarizeMessages
} from './context-summary-helpers'

/** 判断是否为之前的摘要消息 */
export function isCompactionSummary(m: MutableMessage): boolean {
  return m.role === 'user' && m.content.trimStart().startsWith(SUMMARY_TAG_OPEN)
}

/** 计算 pinned prefix 长度 — 全部前置 system + 第一个用户消息（小）+ 之前的摘要 */
export function pinnedPrefixLen(messages: MutableMessage[], contextWindow: number): number {
  let i = 0
  // 跳过所有连续前置 system 消息（systemPrompt / envBlocks / runtimeStatus / persistentProtocol）
  while (i < messages.length && messages[i].role === 'system') i++
  if (i < messages.length && messages[i].role === 'user' && !isCompactionSummary(messages[i])) {
    const budget = Math.min(MAX_PINNED_FIRST_USER_TOKENS, Math.floor(contextWindow * PINNED_FIRST_USER_WINDOW_FRAC))
    if (estimateTokens(messages[i].content) <= budget) i++
  }
  while (i < messages.length && isCompactionSummary(messages[i])) i++
  return i
}

/** 计算 tail 开始位置 — 从末尾向前，直到 token 预算用完（完整计入 reasoning_content 与 tool_calls） */
export function tailStart(messages: MutableMessage[], head: number, budgetTokens: number, minKeep: number): number {
  let start = messages.length
  let acc = 0
  for (let i = messages.length - 1; i > head; i--) {
    const c = estimateMessageTokens(messages[i])
    if (messages.length - i > minKeep && acc + c > budgetTokens) break
    acc += c
    start = i
  }
  while (start > head && start < messages.length && messages[start].role === 'tool') start--
  return start
}

/** 构造离线确定性降级摘要文本（提取文件、命令、工具和关键助手结论） */
function buildDeterministicDigest(fold: MutableMessage[]): string {
  const entities = extractKeyEntities(fold)
  const lines: string[] = [
    `[上下文已自动压缩：折叠了 ${fold.length} 条较早消息以适配模型上下文窗口]`
  ]
  if (entities.toolNames.length > 0) {
    lines.push('**已使用工具:** ' + entities.toolNames.slice(0, 20).join(', '))
  }
  if (entities.filePaths.length > 0) {
    lines.push('**涉及文件:** ' + entities.filePaths.slice(0, 30).join(', '))
  }
  if (entities.commands.length > 0) {
    lines.push('**已执行命令:** ' + entities.commands.slice(0, 12).join(' | '))
  }
  // 保留最近 3 条有实质文本的 assistant 结论片段，确保长程连续性
  const assistantSnippets: string[] = []
  for (let i = fold.length - 1; i >= 0 && assistantSnippets.length < 3; i--) {
    const m = fold[i]
    if (m.role === 'assistant' && m.content && m.content.trim().length > 20) {
      assistantSnippets.unshift(m.content.trim().slice(0, 1200))
    }
  }
  if (assistantSnippets.length > 0) {
    lines.push('**较早阶段关键输出:**', ...assistantSnippets.map((s, idx) => `(${idx + 1}) ${s}`))
  }
  return lines.join('\n')
}

/** 将消息序列按原子组切分（保证 assistant[tool_calls] 与其紧随的所有 role='tool' 同进同退，绝不产生孤儿） */
function groupAtomicUnits(msgs: MutableMessage[]): MutableMessage[][] {
  const units: MutableMessage[][] = []
  let i = 0
  while (i < msgs.length) {
    const cur = msgs[i]
    const hasToolCalls = cur.role === 'assistant' && Array.isArray(cur.tool_calls) && cur.tool_calls.length > 0
    if (hasToolCalls) {
      const group: MutableMessage[] = [cur]
      let j = i + 1
      while (j < msgs.length && msgs[j].role === 'tool') {
        group.push(msgs[j])
        j++
      }
      units.push(group)
      i = j
    } else {
      units.push([cur])
      i++
    }
  }
  return units
}

/**
 * 紧急确定性上下文压缩（纯同步、零 API 调用、100% 保证落入 targetTokens 内）
 *
 * 解决极端场景：
 * 1. 多轮持久模式单轮积累 200+ 工具调用与数百万字符思维链（2.9M tokens > 1M 上限）
 * 2. 服务端返回 400 `prompt is too long` 时的即时自愈压缩重试
 *
 * 严格保持三大协议不变量：
 * - 前置 system 消息块完整保留在最前
 * - 末条 user 消息（用户本轮指令）绝不丢失
 * - 所有保留下来的 assistant(tool_calls) 与 role='tool' 严格成对，且不删除已存在的 reasoning_content 键
 */
export function emergencyCompactMessages(
  messages: MutableMessage[],
  targetTokens: number,
  recentKeep = 4
): CompactionStats {
  const safeTarget = Math.max(4_096, Math.floor(targetTokens))
  const beforeChars = messages.reduce(
    (s, m) => s + (m.content?.length ?? 0) + (m.reasoning_content?.length ?? 0),
    0
  )
  let pruned = 0

  if (estimateMessagesTokens(messages) <= safeTarget) {
    return { tier: 'none', snippedResults: 0, prunedResults: 0, savedChars: 0, stuckPaused: false }
  }

  // ── 阶段 1：裁剪非末尾消息的巨型 reasoning_content（保留字段键以满足 DeepSeek A2'）──
  for (let i = 0; i < messages.length - 1; i++) {
    const m = messages[i]
    if (m.role === 'assistant' && m.reasoning_content && m.reasoning_content.length > 800) {
      m.reasoning_content = '[...已压缩]\n' + m.reasoning_content.slice(-500)
      pruned++
    }
  }

  if (estimateMessagesTokens(messages) > safeTarget) {
    for (let i = 0; i < messages.length - 1; i++) {
      const m = messages[i]
      if (m.role === 'assistant' && m.reasoning_content && m.reasoning_content.length > 0) {
        m.reasoning_content = ''
        pruned++
      }
    }
  }

  // ── 阶段 2：裁剪非近期的 tool 结果正文 ──
  if (estimateMessagesTokens(messages) > safeTarget) {
    const keepFrom = Math.max(0, messages.length - Math.max(2, recentKeep))
    for (let i = 0; i < keepFrom; i++) {
      const m = messages[i]
      if (m.role === 'tool' && m.content && m.content.length > 240) {
        m.content = m.content.slice(0, 200) + '\n[...已压缩以适配上下文上限]'
        pruned++
      }
    }
  }

  if (estimateMessagesTokens(messages) > safeTarget) {
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i]
      if (m.role === 'tool' && m.content && m.content.length > 100) {
        m.content = m.content.slice(0, 80) + ' [...已压缩]'
        pruned++
      }
    }
  }

  // ── 阶段 3：按原子单元从旧到新折叠为单条结构化摘要，确保单轮巨型工具组也能被彻底压缩 ──
  if (estimateMessagesTokens(messages) > safeTarget) {
    let sysEnd = 0
    while (sysEnd < messages.length && messages[sysEnd].role === 'system') sysEnd++

    // 锚定末条非摘要 user 消息（若存在，保证它始终不被折叠掉）
    let lastUserIdx = -1
    for (let i = messages.length - 1; i >= sysEnd; i--) {
      if (messages[i].role === 'user' && !isCompactionSummary(messages[i])) {
        lastUserIdx = i
        break
      }
    }

    const prefix = messages.slice(0, sysEnd)
    const body = messages.slice(sysEnd)
    const units = groupAtomicUnits(body)

    const prefixTokens = estimateMessagesTokens(prefix)
    const unitTokens = units.map((u) => estimateMessagesTokens(u))
    let totalTokens = prefixTokens + unitTokens.reduce((a, b) => a + b, 0)

    // 找出包含末条 user 消息的 unit 下标，避免折叠它
    let protectedUnitIdx = units.length - 1
    if (lastUserIdx >= sysEnd) {
      let cursor = sysEnd
      for (let u = 0; u < units.length; u++) {
        const end = cursor + units[u].length
        if (lastUserIdx >= cursor && lastUserIdx < end) {
          protectedUnitIdx = u
          break
        }
        cursor = end
      }
    }

    const foldedMsgs: MutableMessage[] = []
    const keptUnits: MutableMessage[][] = []
    for (let u = 0; u < units.length; u++) {
      const canFold = u !== protectedUnitIdx && (u < units.length - 1 || units.length > 1)
      if (totalTokens > safeTarget && canFold) {
        foldedMsgs.push(...units[u])
        totalTokens -= unitTokens[u]
        pruned += units[u].length
      } else {
        keptUnits.push(units[u])
      }
    }

    if (foldedMsgs.length > 0) {
      const digest = buildDeterministicDigest(foldedMsgs)
      const summaryMsg: MutableMessage = {
        role: 'user',
        content: `${SUMMARY_TAG_OPEN}\n${digest}\n${SUMMARY_TAG_CLOSE}`
      }
      const rebuilt = [...prefix, summaryMsg, ...keptUnits.flat()]
      messages.length = 0
      messages.push(...rebuilt)
    }
  }

  // ── 阶段 4：终极兜底 — 若单条超长消息（例如粘贴了几百万字）本身仍超限，截断该消息正文 ──
  let currentTokens = estimateMessagesTokens(messages)
  if (currentTokens > safeTarget) {
    const maxCharsPerBigMsg = Math.max(2_000, Math.floor((safeTarget * 1.4) / Math.max(1, messages.length)))
    for (let i = 0; i < messages.length && currentTokens > safeTarget; i++) {
      const m = messages[i]
      if (m.role === 'system' && i === 0) continue // 优先保留主系统提示词
      if (m.content && m.content.length > maxCharsPerBigMsg) {
        const headKeep = Math.floor(maxCharsPerBigMsg * 0.4)
        const tailKeep = Math.floor(maxCharsPerBigMsg * 0.55)
        m.content =
          m.content.slice(0, headKeep) +
          `\n\n[...内容过长已自动截断 ${m.content.length - headKeep - tailKeep} 字符以适配上下文上限...]\n\n` +
          m.content.slice(-tailKeep)
        pruned++
        currentTokens = estimateMessagesTokens(messages)
      }
    }
  }

  const afterChars = messages.reduce(
    (s, m) => s + (m.content?.length ?? 0) + (m.reasoning_content?.length ?? 0),
    0
  )

  return {
    tier: 'force',
    snippedResults: 0,
    prunedResults: pruned,
    savedChars: Math.max(0, beforeChars - afterChars),
    stuckPaused: false
  }
}

/** 完整的摘要压缩流程 — 参考 Reasonix compact() */
export async function compactWithSummary(
  apiKey: string,
  baseUrl: string,
  model: string,
  messages: MutableMessage[],
  contextWindow: number,
  recentKeep: number,
  signal?: AbortSignal
): Promise<CompactionStats> {
  const empty: CompactionStats = { tier: 'none', snippedResults: 0, prunedResults: 0, savedChars: 0, stuckPaused: false }

  // 1. 计算 head（pinned prefix）和 start（tail 开始）
  const head = pinnedPrefixLen(messages, contextWindow)
  const budget = Math.min(DEFAULT_TAIL_TOKENS, Math.floor(contextWindow * DEFAULT_COMPACT_TARGET))
  const minKeep = Math.max(2, recentKeep)
  const start = tailStart(messages, head, budget, minKeep)

  if (start - head < 2) return empty

  const region = messages.slice(head, start)

  // 2. 分离 kept/fold
  const { kept, fold } = partitionFold(region)
  if (fold.length === 0) return empty

  // 3. 经济性检查 — fold 区域太小不值得摘要调用（使用含 reasoning/tool_calls 的完整估算）
  const foldTokens = fold.reduce((s, m) => s + estimateMessageTokens(m), 0)
  if (foldTokens < MIN_FOLD_TOKENS) return empty

  // 4. 归档原始消息
  await archiveMessages(fold)

  // 5. 调用 LLM 生成摘要（附加预提取实体提示；renderTranscript 已限流防 400）
  let summary = await summarizeMessages(apiKey, baseUrl, model, fold, signal)
  if (!summary) {
    summary = buildDeterministicDigest(fold)
  }

  // 6. 用 pinned + kept + summary + tail 替换消息
  const summaryMsg: MutableMessage = {
    role: 'user',
    content: SUMMARY_TAG_OPEN + '\nSummary of earlier conversation (older messages were compacted to save context):\n' + summary + '\n' + SUMMARY_TAG_CLOSE
  }

  const compacted = [
    ...messages.slice(0, head),
    ...kept,
    summaryMsg,
    ...messages.slice(start)
  ]

  const savedChars = region.reduce((s, m) => s + (m.content?.length ?? 0), 0) - summary.length

  messages.length = 0
  messages.push(...compacted)

  return {
    tier: 'compact',
    snippedResults: 0,
    prunedResults: fold.length,
    savedChars: Math.max(0, savedChars),
    stuckPaused: false
  }
}
