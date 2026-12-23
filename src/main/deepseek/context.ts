import type { ToolCall } from '@shared/types'
import type { SingleCallResult } from './types'
import { truncateToolResult as _truncate, type AgentConfig } from '@shared/context-compress'
import type { ProviderCapabilities } from './provider'
import { normalizeModelId, DS_MODEL_PRO } from '@shared/models'

// ---------- 常量 ----------

/** Agent Loop 可配置参数 — 从 settings 注入，默认值与 DEFAULT_SETTINGS 一致 */
export const agentConfig = {
  maxToolRounds: 30,
  maxToolResultChars: 8000,
  maxContextChars: 300000,
  recentKeep: 5,
  snippedKeep: 200,
  prunedKeep: 80,
  checkpointEnabled: true,
  /** 规划轮开关 — 默认关闭（取消 Phase-0 预猜盲剪工具，避免复杂任务缺工具绕弯路） */
  planningEnabled: false,
  /** 按任务难度自动调节思考强度与电脑操控速度（默认开启） */
  adaptiveReasoning: true,
  /** 当前服务商上下文窗口（tokens）— 内置 DeepSeek 为 1,048,576，自定义服务商按配置 */
  contextWindow: 1_048_576,
  /** 当前服务商能力开关 — 缺省全开（DeepSeek 行为不变） */
  capabilities: { sendReasoningParams: true, sendStreamUsage: true } as ProviderCapabilities,
  /** 上下文压缩触发比例（0.5~0.95，默认 0.8）— promptTokens 占窗口比例达到此值时触发压缩 */
  compactionRatio: 0.8,
  // ---- 长任务模式参数 ----
  /** 长任务模式每批次最大轮次 — 到达后自动续跑 */
  longTaskRoundsPerSegment: 50,
  /** 长任务模式最大续跑批次 — 安全阀，防止无限循环（50 �轮 × 10 批 = 500 轮上限） */
  longTaskMaxContinuations: 10,
}

/** 从外部设置 agent 配置（由 index.ts 在 agentLoop 调用前注入） */
export function configureAgentLoop(config: Partial<typeof agentConfig>): void {
  Object.assign(agentConfig, config)
}

// ---------- 工具函数 ----------

/** 构造错误返回值 */
export function errorResult(error: string): SingleCallResult {
  return { finishReason: 'error', content: '', reasoningContent: '', toolCalls: [], error }
}

/**
 * 目标模型是否仅支持 leading-only system 提示词更新（DeepSeek-V4-Pro）。
 * 官方模型元数据：Pro 的 system_prompt_update = leading-only / tool_update = leading-only，
 * 中途 role='system' 消息不会被视为提示词更新；中途修改 tools 也会击穿前缀缓存。
 */
export function isLeadingOnlyModel(model?: string): boolean {
  return normalizeModelId(model) === DS_MODEL_PRO
}

/**
 * 构造对话中段注入的指令消息：
 * - Flash 等 in-history 模型 → 直接 role='system'
 * - Pro（leading-only）→ 禁止中途 system，改用结构化 role='user' 指令包裹
 */
export function buildMidConversationInstruction(
  model: string | undefined,
  content: string
): { role: 'system' | 'user'; content: string } {
  if (isLeadingOnlyModel(model)) {
    return { role: 'user', content: `[系统指令 · 必须遵守]\n${content}` }
  }
  return { role: 'system', content }
}

/** 从流式累积的 toolCallsAcc 中收集最终 ToolCall[] */
export function collectToolCalls(acc: Map<number, { id: string; name: string; arguments: string }>): ToolCall[] {
  return Array.from(acc.values()).map((tc) => {
    let args: Record<string, unknown> = {}
    try { args = JSON.parse(tc.arguments) } catch { /* keep empty */ }
    return { id: tc.id, name: tc.name, arguments: args } as ToolCall
  })
}

/** 截断超长工具结果，防爆上下文 — 委托给 shared/context-compress 保持逻辑一致 */
export function truncateToolResult(content: string): string {
  return _truncate(content, agentConfig as AgentConfig)
}

/**
 * 净化文本内容，移除会导致 API JSON 解析失败的不可见字符。
 *
 * 根因：web_search / web_fetch 抓取的网页内容中可能包含：
 * - 控制字符（0x00-0x1F 除 \n \r \t）
 * - 孤立 Unicode 代理对（lone surrogates, 0xD800-0xDFFF）
 * - 非 printable 字符（0x7F）
 * 这些字符经 JSON.stringify 后产生的转义序列，部分 API JSON 解析器无法正确解析，
 * 报 "unexpected end of hex escape" 错误。
 */
export function sanitizeContent(text: string): string {
  if (!text) return text
  // 移除控制字符（保留 \n \r \t）和 DEL 字符
  // 移除孤立代理对（0xD800-0xDFFF）
  return text
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/[\uD800-\uDFFF]/g, '\uFFFD')
}


