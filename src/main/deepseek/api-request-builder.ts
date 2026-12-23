import type { ToolDefinition, ReasoningEffort } from '@shared/types'
import { normalizeModelId, isNativeMultimodalModel, DS_MODEL_FLASH } from '@shared/models'
import { sanitizeContent } from './context'
import type { ProviderCapabilities } from './provider'

/** 官方 DeepSeek V4 系列最大输出 token（模型元数据 max_output_tokens） */
export const DEEPSEEK_MAX_OUTPUT_TOKENS = 393_216
/** 官方 DeepSeek V4 系列上下文窗口（模型元数据 context_window = 1M） */
export const DEEPSEEK_DEFAULT_CONTEXT_WINDOW = 1_048_576
/** 为系统提示词/工具 schema 估算误差与输出预留的安全余量 */
const CONTEXT_SAFETY_RESERVE_TOKENS = 4096

/**
 * 瞬态实时画面帧 — 专用于原生多模态模型（如 DeepSeek-V4.1-Flash-1214 / deepseek-flash）的长程 Computer Use。
 *
 * 仅在紧邻的下一轮 API 请求末尾以标准 OpenAI user `image_url` 多模态块瞬态注入，
 * 不写回历史 messages[]，从而同时保证：
 * 1. 历史消息保持纯文本与 A1 字节稳定前缀（ContextManager / tokenizer / 缓存命中零破坏）
 * 2. 长程 50~500 轮桌面操控不会在上下文中堆积旧截图 base64
 * 3. 避免在 role='tool' 内放 image_url 触发严格 OpenAI 兼容端点的 400 错误
 *
 * 双帧视觉差分：previousDataUrl + dataUrl 并排喂入「操作前帧 + 操作后当前帧」，
 * 让 Flash 肉眼核验上一轮操作是否真正生效（图片只放 user 消息，绝不进入 assistant 消息）。
 */
export interface EphemeralVisualFrame {
  dataUrl: string
  /** 操作前帧 — 与 dataUrl 组成双帧差分 */
  previousDataUrl?: string
  source?: string
  /** 密集文字/代码界面：使用高保真（PNG/无损）截图 */
  highDetail?: boolean
}

/** 官方 DeepSeek 协议扩展开关（仅内置官方服务商注入） */
export interface RequestProtocolOptions {
  /** 上下文窗口（tokens）— 用于动态压缩 max_tokens，默认 1,048,576 */
  contextWindow?: number
  /** 官方 Flash 服务端深度搜索 + 读链接工具（deepseek_web_search / deepseek_read_url） */
  nativeWebTools?: boolean
  /** latest_reminder 内容：YYYY-MM-DD,星期X,,Desktop,中文 */
  latestReminder?: string
  /** 稳定匿名安装级 user_id（KV 缓存 / 限流 / 内容安全隔离） */
  userId?: string
  /** 新会话首轮生成会话标题（免费、零额外请求） */
  title?: boolean
  /** 用户原生图片输入（data URL / https URL），仅原生多模态模型生效 */
  nativeImages?: string[]
}

/** 输入消息（兼容字符串与多模态内容块数组） */
interface IncomingMessage {
  role: string
  content: unknown
  tool_calls?: unknown
  tool_call_id?: string
  reasoning_content?: string
  server_tool_calls?: unknown
}

/**
 * 将应用层 ReasoningEffort 映射为 DeepSeek API 支持的 reasoning_effort 值。
 * 'ultra' 是应用层自定义等级（工程范式 + 监督审查），API 层等价于 'max'。
 * 其余取值一一透传 —— 官方接受 `low/high/max`（'off' 表示调用方不会走这个分支）。
 */
export function toApiEffort(effort: ReasoningEffort): 'off' | 'low' | 'high' | 'max' {
  return effort === 'ultra' ? 'max' : effort
}

function sanitizeMessageContent(content: unknown): unknown {
  if (typeof content === 'string') return sanitizeContent(content)
  if (Array.isArray(content)) {
    return content.map((block) => {
      if (block && typeof block === 'object') {
        const rec = block as Record<string, unknown>
        if (typeof rec.text === 'string') return { ...rec, text: sanitizeContent(rec.text) }
      }
      return block
    })
  }
  return content
}

function estimateTokensLite(text: string): number {
  if (!text) return 0
  let cjk = 0
  let other = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3000 && code <= 0x30ff) || (code >= 0xff00 && code <= 0xffef)) {
      cjk++
    } else {
      other++
    }
  }
  return Math.max(1, Math.ceil(cjk / 1.45 + other / 3.8))
}

function serializeForBudget(value: unknown): string {
  if (typeof value === 'string') return value
  if (value === undefined || value === null) return ''
  try {
    return JSON.stringify(value)
  } catch {
    return ''
  }
}

/** 估算内容 token：文本按字符估算，图片块按官方单图上限 1024 tokens 计算（绝不对 base64 原文计数） */
function estimateContentTokens(content: unknown): number {
  if (typeof content === 'string') return estimateTokensLite(content)
  if (Array.isArray(content)) {
    let total = 0
    for (const block of content) {
      if (block && typeof block === 'object') {
        const rec = block as Record<string, unknown>
        if (rec.type === 'text' && typeof rec.text === 'string') total += estimateTokensLite(rec.text)
        else if (rec.type === 'image_url' || rec.type === 'image' || rec.type === 'file') total += 1024
        else total += estimateTokensLite(serializeForBudget(rec))
      }
    }
    return total
  }
  return estimateTokensLite(serializeForBudget(content))
}

function estimatePromptTokens(
  messages: Record<string, unknown>[],
  tools?: ToolDefinition[]
): number {
  let total = 0
  for (const m of messages) {
    total += 4
    total += estimateContentTokens(m.content ?? '')
    if (m.reasoning_content) total += estimateTokensLite(serializeForBudget(m.reasoning_content))
    if (m.tool_calls) total += estimateTokensLite(serializeForBudget(m.tool_calls))
    if (m.server_tool_calls) total += estimateTokensLite(serializeForBudget(m.server_tool_calls))
    if (m.tool_call_id) total += estimateTokensLite(serializeForBudget(m.tool_call_id))
  }
  if (tools && tools.length > 0) {
    total += estimateTokensLite(serializeForBudget(tools))
  }
  return total
}

/**
 * 构建 /chat/completions 请求体。
 *
 * 官方协议要点（DeepSeek-V4.1-Flash-1214 / V4-Pro）：
 * - 思考开关字段为 `thinking: {type:'enabled'|'disabled'}`；省略且不给 reasoning_effort 会默认开启思考（high）
 * - 思考模式忽略 temperature / presence_penalty / frequency_penalty（严禁发送）
 * - Flash 思考模式支持 top_p 0.95–1.0（低于 0.95 按 0.95 处理）；Pro 思考模式忽略 top_p
 * - 思考模式不支持 tool_choice: 'required' 或具名 function
 *
 * 能力门控：caps 缺省或全开时，输出与内置 DeepSeek 历史行为逐字段一致；
 * 自定义服务商可通过开关裁剪 DeepSeek 专属参数：
 * - sendReasoningParams=false → 不写 thinking/reasoning_effort，并剥离消息中的 reasoning_content
 * - sendStreamUsage=false     → 不写 stream_options.include_usage
 */
export function buildRequestBody(
  model: string,
  messages: IncomingMessage[],
  tools: ToolDefinition[] | undefined,
  thinkingMode: boolean,
  reasoningEffort: ReasoningEffort,
  temperature: number,
  maxTokens: number,
  caps?: ProviderCapabilities,
  ephemeralFrame?: EphemeralVisualFrame,
  protocol?: RequestProtocolOptions
): Record<string, unknown> {
  const sendReasoning = caps?.sendReasoningParams !== false
  const sendUsage = caps?.sendStreamUsage !== false

  // 净化所有消息内容，移除不可见字符防止 API JSON 解析失败
  // 非 reasoning 服务商额外剥离 reasoning_content / server_tool_calls（防第三方 API 拒绝未知字段）
  const sanitizedMessages: Record<string, unknown>[] = messages.map((m) => {
    const clean: Record<string, unknown> = { ...(m as unknown as Record<string, unknown>), content: sanitizeMessageContent(m.content) }
    if (!sendReasoning) {
      delete clean.reasoning_content
      delete clean.server_tool_calls
    }
    return clean
  })

  // ── latest_reminder：每条 user 消息紧邻之前注入官方用户元信息，并随历史逐轮回传 ──
  // 已存在的 latest_reminder 消息原样保留且不重复注入
  let bodyMessages = sanitizedMessages
  if (protocol?.latestReminder) {
    const withReminder: Record<string, unknown>[] = []
    for (const m of sanitizedMessages) {
      if (m.role === 'user' && withReminder[withReminder.length - 1]?.role !== 'latest_reminder') {
        withReminder.push({ role: 'latest_reminder', content: protocol.latestReminder })
      }
      withReminder.push(m)
    }
    bodyMessages = withReminder
  }

  const multimodal = isNativeMultimodalModel(model)

  // ── 用户原生图片输入（Flash 原生多模态）：作为 user 内容块直接进入主推理链 ──
  if (multimodal && protocol?.nativeImages && protocol.nativeImages.length > 0) {
    const blocks: Record<string, unknown>[] = [
      {
        type: 'text',
        text: `[用户原生图片输入 · ${protocol.nativeImages.length} 张] 用户随消息上传了以下原始图片，请直接观察图像内容并纳入推理。`
      },
      ...protocol.nativeImages.map((url) => ({
        type: 'image_url',
        image_url: { url }
      }))
    ]
    let insertAt = bodyMessages.length
    for (let i = bodyMessages.length - 1; i >= 0; i--) {
      if (bodyMessages[i].role === 'user') {
        insertAt = i + 1
        break
      }
    }
    bodyMessages = [
      ...bodyMessages.slice(0, insertAt),
      { role: 'user', content: blocks },
      ...bodyMessages.slice(insertAt)
    ]
  }

  // ── 原生多模态模型（DeepSeek-V4.1-Flash-1214 等）瞬态注入最新画面帧（支持双帧差分）──
  if (ephemeralFrame?.dataUrl && multimodal) {
    const label = sanitizeContent(ephemeralFrame.source || 'desktop')
    const imageBlock = (url: string): Record<string, unknown> => ({
      type: 'image_url',
      image_url: {
        url,
        ...(ephemeralFrame.highDetail ? { detail: 'high' } : {})
      }
    })
    const frameBlocks: Record<string, unknown>[] = []
    if (ephemeralFrame.previousDataUrl && ephemeralFrame.previousDataUrl !== ephemeralFrame.dataUrl) {
      frameBlocks.push(
        {
          type: 'text',
          text: `[双帧视觉差分 · ${label}] 以下依次为「操作前帧」与「操作后当前帧」。请逐像素对比两帧，肉眼核验上一轮桌面操作是否真正生效；若画面未按预期变化，请先重新观测确认状态，勿空耗重复动作。`
        },
        { type: 'text', text: '操作前帧：' },
        imageBlock(ephemeralFrame.previousDataUrl),
        { type: 'text', text: '操作后当前帧：' },
        imageBlock(ephemeralFrame.dataUrl)
      )
    } else {
      frameBlocks.push(
        {
          type: 'text',
          text: `[实时画面帧 · ${label}] 上一轮桌面工具已返回最新屏幕截图，请结合画面直接规划下一步操作（无需额外调用 vision_analyze 重复看图）。`
        },
        imageBlock(ephemeralFrame.dataUrl)
      )
    }
    bodyMessages = [...bodyMessages, { role: 'user', content: frameBlocks }]
  }

  // maxTokens 动态预算 — 1,048,576 为输入+输出合计：防止大上下文下固定发 393216 触发 400 超限
  const contextWindow = protocol?.contextWindow && protocol.contextWindow > 0
    ? protocol.contextWindow
    : DEEPSEEK_DEFAULT_CONTEXT_WINDOW
  const estimatedPromptTokens = estimatePromptTokens(bodyMessages, tools)
  const availableForOutput = contextWindow - estimatedPromptTokens - CONTEXT_SAFETY_RESERVE_TOKENS
  const safeMaxTokens = Math.max(1024, Math.min(maxTokens, DEEPSEEK_MAX_OUTPUT_TOKENS, availableForOutput))

  const body: Record<string, unknown> = {
    model,
    messages: bodyMessages,
    stream: true,
    max_tokens: safeMaxTokens
  }

  if (sendUsage) {
    body.stream_options = { include_usage: true }
  }

  // A4 工具 schema 已由 chat-handler.ts 在调用前完成字典序归一化排序，此处直接使用
  const toolPayload: Array<Record<string, unknown>> = []
  if (tools && tools.length > 0) {
    for (const t of tools) {
      toolPayload.push({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters
        }
      })
    }
  }
  // 官方 DeepSeek + deepseek-flash：服务端原生深度搜索 / 阅读链接工具（由模型自行判断是否联网）
  if (protocol?.nativeWebTools && normalizeModelId(model) === DS_MODEL_FLASH) {
    toolPayload.push({ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' })
  }
  if (toolPayload.length > 0) {
    body.tools = toolPayload
    // 思考模式下禁止 required / 具名 function：这里始终 auto
    body.tool_choice = 'auto'
  }

  // 官方扩展字段
  if (protocol?.userId) body.user_id = protocol.userId
  if (protocol?.title) body.title = { enabled: true }

  const wantThinking = sendReasoning && thinkingMode && reasoningEffort !== 'off'
  if (wantThinking) {
    body.thinking = { type: 'enabled' }
    body.reasoning_effort = toApiEffort(reasoningEffort)
    if (normalizeModelId(model) === DS_MODEL_FLASH) {
      // Flash 思考模式有效范围 0.95–1.0，取 0.95 更稳定；Pro 思考模式忽略 top_p，不发送
      body.top_p = 0.95
    }
    // 严禁发送 temperature / presence_penalty / frequency_penalty（思考模式不生效且属协议噪音）
  } else {
    // 显式关闭思考——否则省略 thinking 会按官方默认开启思考（high）并忽略 temperature
    if (sendReasoning) body.thinking = { type: 'disabled' }
    body.temperature = temperature
  }

  return body
}
