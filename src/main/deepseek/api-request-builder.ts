import type { ToolDefinition, ReasoningEffort } from '@shared/types'
import { isNativeMultimodalModel } from '@shared/models'
import { sanitizeContent } from './context'
import type { ProviderCapabilities } from './provider'

/**
 * 瞬态实时画面帧 — 专用于原生多模态模型（如 DeepSeek-V4.1-Flash-1214 / deepseek-flash）的长程 Computer Use。
 *
 * 仅在紧邻的下一轮 API 请求末尾以标准 OpenAI user `image_url` 多模态块瞬态注入，
 * 不写回历史 messages[]，从而同时保证：
 * 1. 历史消息保持纯文本与 A1 字节稳定前缀（ContextManager / tokenizer / 缓存命中零破坏）
 * 2. 长程 50~500 轮桌面操控不会在上下文中堆积旧截图 base64
 * 3. 避免在 role='tool' 内放 image_url 触发严格 OpenAI 兼容端点的 400 错误
 */
export interface EphemeralVisualFrame {
  dataUrl: string
  source?: string
}

/**
 * 将应用层 ReasoningEffort 映射为 DeepSeek API 支持的 reasoning_effort 值。
 * 'ultra' 是应用层自定义等级（工程范式 + 监督审查），API 层等价于 'max'。
 * 其余取值一一透传 —— 官方接受 `low/high/max`（'off' 表示调用方不会走这个分支）。
 */
export function toApiEffort(effort: ReasoningEffort): 'off' | 'low' | 'high' | 'max' {
  return effort === 'ultra' ? 'max' : effort
}

/**
 * 构建 /chat/completions 请求体。
 *
 * 能力门控：caps 缺省或全开时，输出与内置 DeepSeek 历史行为逐字段一致；
 * 自定义服务商可通过开关裁剪 DeepSeek 专属参数：
 * - sendReasoningParams=false → 不写 enable_thinking/reasoning_effort，并剥离消息中的 reasoning_content
 * - sendStreamUsage=false     → 不写 stream_options.include_usage
 */
export function buildRequestBody(
  model: string,
  messages: { role: string; content: string; tool_calls?: unknown; tool_call_id?: string; reasoning_content?: string }[],
  tools: ToolDefinition[] | undefined,
  thinkingMode: boolean,
  reasoningEffort: ReasoningEffort,
  temperature: number,
  maxTokens: number,
  caps?: ProviderCapabilities,
  ephemeralFrame?: EphemeralVisualFrame
): Record<string, unknown> {
  const sendReasoning = caps?.sendReasoningParams !== false
  const sendUsage = caps?.sendStreamUsage !== false

  // 净化所有消息内容，移除不可见字符防止 API JSON 解析失败
  // 非 reasoning 服务商额外剥离 reasoning_content（防第三方 API 拒绝未知字段）
  const sanitizedMessages: Record<string, unknown>[] = messages.map((m) => {
    const clean: Record<string, unknown> = { ...m, content: sanitizeContent(m.content) }
    if (!sendReasoning) delete clean.reasoning_content
    return clean
  })

  // 原生多模态模型（DeepSeek-V4.1-Flash-1214 等）瞬态注入最新一帧桌面截图
  if (ephemeralFrame?.dataUrl && isNativeMultimodalModel(model)) {
    const label = sanitizeContent(ephemeralFrame.source || 'desktop')
    sanitizedMessages.push({
      role: 'user',
      content: [
        {
          type: 'text',
          text: `[实时画面帧 · ${label}] 上一轮桌面工具已返回最新屏幕截图，请结合画面直接规划下一步操作（无需额外调用 vision_analyze 重复看图）。`
        },
        {
          type: 'image_url',
          image_url: { url: ephemeralFrame.dataUrl }
        }
      ]
    })
  }

  // maxTokens 安全防护 — 防止过大值导致 API 拒绝
  // DeepSeek-V4 支持最大 393216 输出 token，自定义服务商通常上限 8192
  // 此处统一钳制到合理范围内，具体上限由 provider.maxOutputTokens 控制
  const safeMaxTokens = Math.max(1, Math.min(maxTokens, 393216))

  const body: Record<string, unknown> = {
    model,
    messages: sanitizedMessages,
    stream: true,
    max_tokens: safeMaxTokens
  }

  if (sendUsage) {
    body.stream_options = { include_usage: true }
  }

  // A4 工具 schema 已由 chat-handler.ts 在调用前完成字典序归一化排序，此处直接使用
  if (tools && tools.length > 0) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters
      }
    }))
    body.tool_choice = 'auto'
  }

  if (!thinkingMode || reasoningEffort === 'off' || !sendReasoning) {
    body.temperature = temperature
  } else {
    body.enable_thinking = true
    body.reasoning_effort = toApiEffort(reasoningEffort)
  }

  return body
}
