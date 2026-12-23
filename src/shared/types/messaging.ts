// ====== 消息与会话类型 ======

import type { Mode, ModelId, ReasoningEffort, AutoModeLevel } from './core'
import type { ToolCall, ToolResult, ToolDefinition } from './tools'
import type { CacheDiagnostics } from '../cache/types'

/** 流式输出的单个工作步骤（对应 Agent Loop 的一轮） */
export interface StreamingSegment {
  reasoning: string
  content: string
  toolCalls: {
    name: string
    status: 'thinking' | 'calling' | 'done' | 'error'
    args?: string
    result?: string
    toolCallId?: string
    startedAt?: number
    durationMs?: number
  }[]
  /** 子 Agent 工作过程事件（专家团编排时实时追加，按时间顺序） */
  expertEvents?: {
    expertId: string
    expertName: string
    stage: 'started' | 'tool' | 'toolResult' | 'message' | 'finished'
    taskSummary?: string
    detail?: string
    toolArgs?: string
    result?: string
  }[]
  /** 有序事件流 — 按实际发生顺序记录，渲染时按序输出而非同类型堆叠 */
  events?: SegmentEvent[]
}

/** Segment 内的有序事件 — 按实际发生时间排列，避免同类型信息堆叠 */
export interface SegmentEvent {
  type: 'reasoning' | 'content' | 'tool'
  /** reasoning/content 的文本片段 */
  text?: string
  /** tool 事件的信息 */
  toolName?: string
  toolCallId?: string
  args?: string
  result?: string
  status?: 'calling' | 'done' | 'error'
  startedAt?: number
  durationMs?: number
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant' | 'system'
  content: string
  reasoningContent?: string
  model?: ModelId
  tokens?: number
  /** 缓存命中 token 数（来自 API prompt_tokens_details.cached_tokens） */
  cacheHitTokens?: number
  timestamp: number
  /** 工具调用记录（assistant 消息可能包含） */
  toolCalls?: ToolCall[]
  /** 工具执行结果（针对 tool 角色的消息） */
  toolResults?: ToolResult[]
  /** 官方联网工具 server_tool_calls（多轮历史需原样回传 API） */
  serverToolCalls?: unknown[]
  /** 多轮工作步骤（按时间顺序展示思考链、正文和工具调用，仅多轮 Agent Loop 时存在） */
  segments?: StreamingSegment[]
  /** 斜杠命令元数据 — 用于在 UI 中显示胶囊而非完整提示词，systemHint 在 buildApiMessages 时拼接到 content 前面 */
  slashCommand?: { cmd: string; systemHint: string }
}

export interface Conversation {
  id: string
  title: string
  mode: Mode
  messages: ChatMessage[]
  createdAt: number
  updatedAt: number
  /** 长任务模式开关 — 按会话独立记忆，新会话默认 false */
  longTask?: boolean
  /** 绑定的项目目录路径（coding 模式专用） */
  projectPath?: string
  /** 会话累计总 token 消耗 */
  totalTokens?: number
  /** 会话累计输入（prompt）token 数 */
  promptTokens?: number
  /** 会话累计输出（completion）token 数 */
  completionTokens?: number
  /** 会话累计缓存命中 token — 不随压缩重置（D1） */
  cacheHitTokens?: number
  /** 会话累计缓存未命中 token — 不随压缩重置（D1） */
  cacheMissTokens?: number
  /** 当前上下文窗口占用（最新一轮的输入+输出 tokens） */
  contextTokens?: number
  /** 最近一次生成的输出速率（tokens / sec） */
  lastTokensPerSec?: number
  /** 最近一次生成的首字延迟（TTFT, ms） */
  lastFirstTokenMs?: number
  /** 最近一次用量是否为本地估算兜底（第三方端点未返回 usage 时为 true） */
  usageEstimated?: boolean
  /** 官方联网工具 server_tool_calls（需于多轮历史原样回传 API） */
  serverToolCalls?: unknown[]
  /** 后台运行失败时保留的最近一次错误摘要（切回会话时清晰提示，下次发送自动清空） */
  lastError?: string
}

export interface ApiMessage {
  role: 'user' | 'assistant' | 'system' | 'tool'
  content: string
  tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]
  tool_call_id?: string
  /** reasoning_content — DeepSeek 思考模式下必须原样回传。
   *  官方约束：请求带 tools 参数时，历史里所有 assistant 轮（含无工具调用的轮次）
   *  的 reasoning_content 都要回传，缺失或置空会被以 400 拒绝。
   *  非思考会话不带此字段。 */
  reasoning_content?: string
  /** 官方联网工具多轮历史需原样回传的 server_tool_calls */
  server_tool_calls?: unknown
}

// 发起聊天请求的参数
export interface ChatRequest {
  mode: Mode
  messages: ApiMessage[]
  model: ModelId
  thinkingMode: boolean
  reasoningEffort: ReasoningEffort
  temperature: number
  maxTokens: number
  /** 可用工具列表 */
  tools?: ToolDefinition[]
  /** 会话 ID（用于 Checkpoint 系统，可选） */
  sessionId?: string
  /** Auto Mode 等级 —— 语义见 AutoModeLevel */
  autoModeLevel?: AutoModeLevel
  /** 服务商 ID：'deepseek'=内置，其余对应 settings.providers 中的自定义服务商（缺省 deepseek） */
  providerId?: string
  /** 长任务模式 — 开启后注入长任务执行协议，持续工作直到满足用户需求 */
  longTask?: boolean
  /** 持续模式（Codex Persistent Mode）— 锁定高自治循环与自主复核闭环 */
  persistentMode?: boolean
  /** 当前绑定的项目根目录（供持续模式确定性 Stop Hook 等项目级能力定位 `.ximo/hooks.json`） */
  projectPath?: string
  /** 默认决策覆盖（无人值守场景）— 主机显式注入 'deny'：权限清单未匹配的工具
   *  直接拒绝而非回退 'ask'（fail-closed 下 ask≈永久不可用，必须显式声明并留日志）。
   *  主应用不设置此字段，保持各模式原生回退语义。 */
  defaultDecisionOverride?: 'allow' | 'ask' | 'deny'

  // ---- 官方 DeepSeek 原生协议扩展（仅官方服务商注入）----
  /** 官方 Flash 服务端深度搜索 + 阅读链接工具（deepseek_web_search / deepseek_read_url） */
  nativeWebTools?: boolean
  /** latest_reminder 元信息（YYYY-MM-DD,星期X,,Desktop,中文） */
  latestReminder?: string
  /** 稳定匿名安装级 user_id（KV 缓存 / 限流 / 内容安全隔离） */
  userId?: string
  /** 新会话首轮生成会话标题 */
  titleEnabled?: boolean
  /** 用户原生图片输入（data URL / https URL，仅 Flash 原生多模态生效） */
  nativeImages?: string[]
  /** 上下文窗口覆盖（tokens） */
  contextWindow?: number
}

// 流式传输的数据块
export interface StreamChunk {
  /** 所属会话 ID — 用于多会话并发流式时严格按会话路由 chunk，杜绝串台 */
  sessionId?: string
  content?: string
  reasoningContent?: string
  done?: boolean
  error?: string
  /** 内容安全拒答标识 — 前端收到后应隐藏已流式展示的回答并改为拒答文案 */
  refusal?: string
  /** 官方联网工具 server_tool_calls（前端持久化后供多轮历史回传） */
  serverToolCalls?: unknown[]
  /** 官方 title 扩展返回的会话标题 */
  title?: string
  usage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
    promptCacheHitTokens?: number
    /** D3 normaliseUsage — 缓存未命中 token（派生或直报） */
    promptCacheMissTokens?: number
    /** 本轮输出生成速率（tokens / sec） */
    tokensPerSec?: number
    /** 首字延迟（TTFT, ms） */
    firstTokenMs?: number
    /** 本轮流式总耗时（ms） */
    elapsedMs?: number
    /** 第三方端点未返回 usage 时的本地估算标记 */
    estimated?: boolean
  }
  /** 流式实时速度遥测（每 ~250ms 推送一次实时输出 token 与 tok/s） */
  streamMetrics?: {
    completionTokens: number
    tokensPerSec: number
    firstTokenMs: number
    elapsedMs: number
  }
  /** D2 PrefixShape 哈希诊断 — cache miss 原因归因 */
  cacheDiagnostics?: CacheDiagnostics
  /** 工具调用阶段：LLM 请求调用某个工具 */
  toolCall?: ToolCall
  /** 工具执行阶段：工具执行完毕返回结果 */
  toolResult?: ToolResult
  /** 工具调用状态变更 */
  toolStatus?: 'thinking' | 'calling' | 'done'
  toolName?: string
  /** 子 Agent 工作过程事件 — 专家团编排时实时推送专家的工作进度（阶段/工具调用/中间产出） */
  subAgentEvent?: {
    /** 专家唯一标识 */
    expertId: string
    /** 专家名称（含 emoji，用于展示） */
    expertName: string
    /** 事件阶段：started=开始工作, tool=工具调用, toolResult=工具结果, message=专家中间产出, finished=完成 */
    stage: 'started' | 'tool' | 'toolResult' | 'message' | 'finished'
    /** 当前处理的任务摘要 */
    taskSummary?: string
    /** 阶段详情（工具名/消息内容/结果摘要等） */
    detail?: string
    /** 工具调用参数摘要（可选） */
    toolArgs?: string
    /** 专家工作结果（finished 时携带） */
    result?: string
  }
  /** 监督审查 Agent 反馈（ultra 思考强度专用） */
  supervision?: {
    verdict: 'on_track' | 'lazy' | 'off_track' | 'violation'
    issues: string[]
    correction?: string
    severity: 'low' | 'medium' | 'high'
    round: number
    /** 纠正指令全文 — 主进程已注入 messages 末尾，渲染层需持久化以便重建时保持一致（缓存友好） */
    message?: string
  }
  /** 自动续跑通知 — 长任务模式下达到轮次上限时自动续跑 */
  continuation?: {
    /** 当前续跑批次（从 1 开始） */
    segment: number
    /** 最大续跑批次 */
    maxSegments: number
    /** 本批次已完成轮次 */
    completedRounds: number
  }
  /** 任务意图分析结果 — 长任务模式启动时深度分析用户需求 */
  taskIntent?: {
    /** 分析出的真实需求 */
    intent: string
    /** 验收标准 */
    successCriteria: string[]
    /** 识别的约束与风险 */
    constraints: string[]
    /** 建议的任务阶段 */
    phases: string[]
  }
  /** 持续模式实时阶段与证据遥测（驱动输入框上方 Codex 风格「∞」悬浮胶囊） */
  persistentState?: {
    phase: 'working' | 'verifying' | 'fixing' | 'hook_check' | 'recovering' | 'continuing' | 'resting'
    pass: number
    maxPasses: number
    startedAt: number
    label?: string
    /** 当前累计轮次 */
    round?: number
    /** 本轮已改动文件数 */
    editedFilesCount?: number
    /** 已通过的真实校验次数 */
    verifiedCount?: number
    /** 是否存在“改完代码但尚未重新校验”的脏改动 */
    dirtyEdits?: boolean
    /** 任务清单进度 */
    todoDone?: number
    todoTotal?: number
    /** 最近一次门控拦截原因（用于胶囊 tooltip / 状态提示） */
    gateReason?: string
  }
}
