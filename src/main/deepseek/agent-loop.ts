import type { ChatRequest, ToolDefinition, ToolContext } from '@shared/types'
import { getCheckpointStore } from '@main/CheckpointStore'
import { callDeepSeekStream, isTransientRetryableError, sleepWithAbort, type EphemeralVisualFrame, type RequestProtocolOptions } from './api'
import { agentConfig, isLeadingOnlyModel } from './context'
import type { StreamHandlers } from './types'
import type { ProviderCapabilities } from './provider'
import {
  ContextManager,
  compactWithSummary,
  emergencyCompactMessages,
  estimateMessagesTokens,
  estimateTokens
} from '@shared/cache'
import type { MutableMessage } from '@shared/cache'
import { captureShape, compareShape } from '@main/cache/prefix-shape'
import type { PrefixShape } from '@shared/cache/types'
import { runPlanningPhase, runTaskIntentAnalysis } from './planning-phase'
import { executeToolCalls } from './tool-execution'
import { extractKnowledgeFromConversation } from './knowledge-extract'
import { ComputerUseGuard } from './computer-use-guard'
import { decideRoundReasoningEffort } from './adaptive-effort'
import { computerOverlay } from '@main/ComputerOverlay/overlay-manager'
import {
  buildPersistentProtocolPrompt,
  PERSISTENT_MAX_CONTINUATIONS,
  PERSISTENT_ROUNDS_PER_SEGMENT,
  PersistentSessionTracker,
} from './persistent-loop'
import { runProjectStopHooks } from './persistent-stop-hook'
import { runRedTeamStopAudit, buildRedTeamCorrectionMessage } from './supervisor'

/** 懒加载 Sleep-Time Compute 引擎 — 避免在测试/无 Electron 环境中模块加载阶段访问 userData 路径 */
async function loadSleepTimeEngine(): Promise<typeof import('@main/evolution/SleepTimeEngine').sleepTimeEngine | null> {
  try {
    const mod = await import('@main/evolution/SleepTimeEngine')
    return mod.sleepTimeEngine
  } catch {
    return null
  }
}

// ---------- 上下文超限识别与预检预算 ----------

/** 识别上游返回的 400 上下文超限错误（如 `prompt is too long: 2927563 tokens > 1048576 maximum`） */
export function parsePromptTooLongError(error?: string): { isOverflow: boolean; maxTokens?: number } {
  if (!error) return { isOverflow: false }
  const isOverflow =
    /prompt is too long|context_length_exceeded|maximum context length|too many tokens|input.*too long|exceeds.*context|tokens\s*>\s*\d+/i.test(
      error
    )
  if (!isOverflow) return { isOverflow: false }
  const maxMatch =
    error.match(/>\s*(\d{4,9})\s*(?:maximum|max|limit|tokens)?/i) ??
    error.match(/maximum(?:\s+context\s+length)?(?:\s+is)?\s*[:=]?\s*(\d{4,9})/i)
  const maxTokens = maxMatch ? Number(maxMatch[1]) : undefined
  return {
    isOverflow: true,
    maxTokens: maxTokens && Number.isFinite(maxTokens) && maxTokens >= 4096 ? maxTokens : undefined,
  }
}

/** 估算 tools schema 占用的 token 预算 */
function estimateToolsTokens(tools?: ToolDefinition[]): number {
  if (!tools || tools.length === 0) return 0
  try {
    return estimateTokens(JSON.stringify(tools))
  } catch {
    return tools.length * 250
  }
}

// ---------- Agent Loop：工具调用循环 ----------

/**
 * Agent Loop — 带工具调用的主循环
 * 参考 Reasonix 的 agent.go 设计：
 *   思考 → 工具调用 → 观察 → 思考 → ... → 最终回答
 *
 * 缓存优化集成（参考 Reasonix）：
 * - A1 字节稳定前缀：消息只追加不重排
 * - A2' reasoning_content 原样回传（思考模式 + 带 tools 时是硬要求，否则 400）
 * - B1/B2 四档 compaction + stuck 暂停
 * - D2 PrefixShape 哈希诊断
 */
export async function agentLoop(
  apiKey: string,
  baseUrl: string,
  request: ChatRequest,
  handlers: StreamHandlers,
  context?: ToolContext,
  sessionId?: string,
  sessionOverrides?: {
    contextWindow?: number
    capabilities?: ProviderCapabilities
    maxToolRounds?: number
    planningEnabled?: boolean
    /** Swarm v3：每轮开始前拉取来自主控/用户的实时纠偏指令（中途不杀实例直接转向） */
    consumeSteeringMessages?: () => string[]
  }
): Promise<void> {
  const { onChunk, signal } = handlers

  const isLocalEndpoint = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl)
  if (!apiKey && !isLocalEndpoint) {
    onChunk({ done: true, error: '未配置 API Key，请前往设置填写你的 API 密钥。' })
    return
  }

  // 通知 Sleep-Time Compute 引擎当前有活跃前台交互，推迟后台反思蒸馏（懒加载容错）
  void loadSleepTimeEngine().then((engine) => engine?.touchActivity()).catch(() => {})

  // 按本会话独立冻结一份 agentConfig 快照（优先采用调用方显式传入的 sessionOverrides，彻底根治多会话/多子 Agent 并发覆盖全局配置）
  const loopCfg = {
    ...agentConfig,
    ...(sessionOverrides?.contextWindow !== undefined ? { contextWindow: sessionOverrides.contextWindow } : {}),
    ...(sessionOverrides?.maxToolRounds !== undefined ? { maxToolRounds: sessionOverrides.maxToolRounds } : {}),
    ...(sessionOverrides?.planningEnabled !== undefined ? { planningEnabled: sessionOverrides.planningEnabled } : {}),
    capabilities: { ...(sessionOverrides?.capabilities ?? agentConfig.capabilities) },
  }

  // Checkpoint: 开启新轮次（记录用户消息的检查点）
  if (sessionId && loopCfg.checkpointEnabled) {
    const store = getCheckpointStore(sessionId)
    const lastUserMsg = [...request.messages].reverse().find(m => m.role === 'user')
    const prompt = lastUserMsg?.content?.slice(0, 200) || ''
    const turn = store.nextTurn()
    store.begin(turn, prompt, request.messages.length)
  }

  // 获取该模式对应的工具
  let tools = request.tools && request.tools.length > 0 ? request.tools : undefined

  // A1 字节稳定前缀 — 消息列表只追加，不重排序、不重写字段
  // A2' reasoning_content 只做透传：渲染层已经按"是否需要回传"决策过一遍，
  //   Loop 内不再二次判断，避免两条构造路径（渲染层重建 / Loop 内追加）出现分歧。
  //   官方约束：请求带 tools 参数时，历史里**所有** assistant 轮的 reasoning_content
  //   都必须原样回传（含没有发生工具调用的轮次），漏传直接 400。
  const messages: MutableMessage[] = [
    ...request.messages.map((m) => ({
      role: m.role,
      content: m.content,
      ...(m.tool_calls ? { tool_calls: m.tool_calls } : {}),
      ...(m.tool_call_id ? { tool_call_id: m.tool_call_id } : {}),
      ...(m.reasoning_content !== undefined ? { reasoning_content: m.reasoning_content } : {}),
      ...(m.server_tool_calls !== undefined ? { server_tool_calls: m.server_tool_calls } : {})
    }))
  ]

  // ── Phase 0: 规划轮 ──
  // 用文本目录（~300 tokens）替代完整工具 schema（~15000 tokens），让 Agent 先理解任务、选出所需工具
  // 触发条件：规划轮开关开启 且 工具数 > 5 且用户消息较长（复杂任务才值得规划往返开销）
  // planningEnabled 由 settings 注入（chat-handler → request 无此字段，从 agentConfig 读取）
  const lastUserMsg = messages.filter(m => m.role === 'user').pop()
  const userMsgLen = lastUserMsg?.content?.length ?? 0
  // 规划轮仅对支持 in-history system 的模型启用；Pro（leading-only）禁用以免中途 system/tools 变更失效
  if (loopCfg.planningEnabled && !isLeadingOnlyModel(request.model) && tools && tools.length > 5 && userMsgLen > 30 && !signal?.aborted) {
    const filtered = await runPlanningPhase(apiKey, baseUrl, request, messages, tools, handlers, loopCfg.capabilities)
    if (filtered && filtered.length > 0) {
      tools = filtered
    }
  }

  // ── 长任务模式：任务意图深度分析 ──
  // 在规划阶段之前，先深度分析用户真实需求、验收标准、约束与风险
  // 分析结果注入 messages 作为执行上下文，让后续每轮工作都锚定于真实意图
  if (request.longTask && !signal?.aborted) {
    await runTaskIntentAnalysis(apiKey, baseUrl, request, messages, handlers, loopCfg.capabilities)
  }

  // 监督审查 — ultra 思考强度时启用
  const supervisionEnabled = request.reasoningEffort === 'ultra'
  // 监督基准取「最近一条」用户消息 — 多轮会话中用户可能已切换任务方向，
  // 若始终以第一条消息为基准，监督会误判新任务为"跑偏"并注入错误纠正指令
  const userMsgs = messages.filter(m => m.role === 'user')
  const originalTask = (userMsgs[userMsgs.length - 1] ?? userMsgs[0])?.content?.slice(0, 1000) || ''

  // B1/B2 四档 compaction + stuck 保护
  const ctxManager = new ContextManager()

  // 长程 Computer Use 停滞保护 + 原生多模态瞬态画面帧 + 自适应思考强度追踪
  const computerUseGuard = new ComputerUseGuard()
  let pendingVisualFrame: EphemeralVisualFrame | undefined
  let lastVisualFrame: EphemeralVisualFrame | undefined
  let lastRoundHadComputerUse = false
  let anyComputerUseInSession = false
  let recentFailures = 0

  // D2 PrefixShape 哈希诊断
  let lastPrefixShape: PrefixShape | null = null

  // 上下文窗口 — 使用本会话冻结快照，避免并发多会话互相覆盖
  const contextWindow = loopCfg.contextWindow

  // ── 持续模式（Codex Persistent Mode）协议注入 + 证据账本初始化 ──
  const isPersistent = Boolean(request.persistentMode)
  const deepEffort = request.reasoningEffort === 'max' || request.reasoningEffort === 'ultra'
  const persistentIdleOptions = isPersistent || deepEffort
    ? { firstTokenMs: 240_000, streamIdleMs: 150_000 }
    : undefined

  // 官方 DeepSeek 协议扩展（native web tools / latest_reminder / user_id / title / 原生图片）
  const protocolOptions: RequestProtocolOptions = {
    contextWindow,
    nativeWebTools: request.nativeWebTools,
    latestReminder: request.latestReminder,
    userId: request.userId,
    title: request.titleEnabled,
    nativeImages: request.nativeImages,
  }
  const persistentTracker = isPersistent ? new PersistentSessionTracker() : null
  if (persistentTracker) {
    // 紧接前置 system 消息块插入，避免在 user 消息之后出现 role='system' 触发第三方 OpenAI 兼容端点 400
    let insertIdx = 0
    while (insertIdx < messages.length && messages[insertIdx].role === 'system') insertIdx++
    messages.splice(insertIdx, 0, { role: 'system', content: buildPersistentProtocolPrompt() })
    onChunk({
      persistentState: persistentTracker.toUiState('working', 0, '自主推进中'),
    })
  }

  // ── 长任务模式续跑参数 ──
  // 持续模式使用更长自治预算（80 轮 × 16 批），长任务模式次之，普通模式不续跑
  const roundsPerSegment = isPersistent
    ? PERSISTENT_ROUNDS_PER_SEGMENT
    : request.longTask
      ? loopCfg.longTaskRoundsPerSegment
      : loopCfg.maxToolRounds
  const maxContinuations = isPersistent
    ? PERSISTENT_MAX_CONTINUATIONS
    : request.longTask
      ? loopCfg.longTaskMaxContinuations
      : 0

  let round = 0
  let continuationCount = 0
  // 持续模式轮次级瞬态自愈与 length 无缝续写保护计数
  const MAX_PERSISTENT_ROUND_RETRIES = 4
  const PERSISTENT_RETRY_DELAYS_MS = [3_000, 8_000, 15_000, 30_000]
  const MAX_CONSECUTIVE_LENGTH_CONTINUATIONS = 10
  const MAX_CONTEXT_OVERFLOW_RETRIES = 2
  const MAX_REDTEAM_AUDITS = 2
  let roundRetryCount = 0
  let consecutiveLengthHits = 0
  let emptyToolCallRetries = 0
  let contextOverflowRetries = 0
  let redTeamAuditRounds = 0
  const sessionEditedFiles = new Set<string>()
  const sessionTestEvidence: string[] = []
  const sessionChangeSummary: string[] = []

  /** 发送请求前的上下文预算预检：防止超长多轮历史直接首包撞 400 prompt is too long */
  const runPreflightBudgetGuard = async (activeTools?: ToolDefinition[]): Promise<void> => {
    const effectiveWindow = contextWindow > 0 ? contextWindow : 128_000
    const toolsOverhead = estimateToolsTokens(activeTools)
    const estimated = estimateMessagesTokens(messages) + toolsOverhead
    const preflightTrigger = Math.floor(effectiveWindow * 0.80)
    if (estimated <= preflightTrigger) return

    onChunk({ toolStatus: 'thinking', toolName: 'context' })
    if (persistentTracker) {
      onChunk({
        persistentState: persistentTracker.toUiState('recovering', round, '上下文接近上限 · 自动压缩中'),
      })
    }

    // 优先尝试 LLM 结构化摘要（renderTranscript 已限流 100k 字符，不会自身 400）
    const summaryRes = await compactWithSummary(
      apiKey, baseUrl, request.model,
      messages, effectiveWindow, loopCfg.recentKeep, signal
    ).catch(() => ({ tier: 'none' as const, snippedResults: 0, prunedResults: 0, savedChars: 0, stuckPaused: false }))
    if (summaryRes.tier !== 'none') {
      ctxManager.rewriteVersion++
    }

    // 若仍高于安全水位（例如单轮巨型历史导致 tail 过长），执行确定性紧急压缩确保 100% 落入安全区
    const afterSummary = estimateMessagesTokens(messages) + toolsOverhead
    if (afterSummary > Math.floor(effectiveWindow * 0.72)) {
      const targetBudget = Math.max(8_192, Math.floor(effectiveWindow * 0.60) - toolsOverhead)
      const emerg = emergencyCompactMessages(messages, targetBudget, loopCfg.recentKeep)
      if (emerg.tier !== 'none') {
        ctxManager.rewriteVersion++
      }
    }
  }

  // 外层循环：续跑批次控制（普通模式 maxContinuations=0，只执行一次）
  continuationLoop: while (true) {
    while (round < roundsPerSegment) {
      if (signal?.aborted) {
        onChunk({ done: true })
        return
      }

      round++

      // Swarm v3 实时中途纠偏注入：消费来自主 Agent/用户的排队指令，无需杀死子 Agent 即可原地转向
      const steeringMsgs = sessionOverrides?.consumeSteeringMessages?.()
      if (steeringMsgs && steeringMsgs.length > 0) {
        messages.push({
          role: 'user',
          content: `[主控实时纠偏指令]\n${steeringMsgs.join('\n\n')}\n\n请立即按以上最新指令调整后续执行方向。`,
        })
      }

      // Pre-flight 预算守卫 — 在真正调用 API 之前拦截潜在超限（特别是多轮长程任务续发时）
      await runPreflightBudgetGuard(tools)

      // D2 捕获前缀形状 — 拼接全部前置 system 消息，覆盖 envBlocks 与持续模式协议
      const systemPrompt = messages.filter(m => m.role === 'system').map(m => m.content).join('\n')
      const prefixShape = captureShape(systemPrompt, tools || [], ctxManager.rewriteVersion)
      const prevShape = lastPrefixShape ?? prefixShape

      // 单次 API 调用（自适应按任务难度与操控阶段调节思考强度 + 同步虚拟光标速度）
      const frameForRound = pendingVisualFrame
      pendingVisualFrame = undefined
      const adaptive = decideRoundReasoningEffort({
        baseEffort: request.reasoningEffort,
        thinkingMode: request.thinkingMode,
        adaptiveEnabled: loopCfg.adaptiveReasoning,
        taskText: originalTask,
        round,
        hasVisualFrame: Boolean(frameForRound),
        lastRoundHadComputerUse,
        recentFailures,
      })
      computerOverlay.setReasoningProfile(adaptive.effort, adaptive.cursorMs, adaptive.overlayMode)
      if (lastRoundHadComputerUse || frameForRound) {
        void computerOverlay.emitAction({
          actionLabel: adaptive.effort === 'low' ? '极速决策中…' : '深度分析界面…',
          cursorTag: adaptive.effort === 'low' ? '极速分析' : '深度思考',
          mode: adaptive.overlayMode,
        })
      }

      const result = frameForRound
        ? await callDeepSeekStream(
            apiKey, baseUrl, request.model, messages, tools,
            request.thinkingMode, adaptive.effort, request.temperature,
            request.maxTokens, handlers, loopCfg.capabilities,
            frameForRound, persistentIdleOptions, protocolOptions
          )
        : await callDeepSeekStream(
            apiKey, baseUrl, request.model, messages, tools,
            request.thinkingMode, adaptive.effort, request.temperature,
            request.maxTokens, handlers, loopCfg.capabilities,
            undefined, persistentIdleOptions, protocolOptions
          )

      // D2 诊断对比 — 每轮 API 调用后
      const cacheDiag = compareShape(prevShape, prefixShape, result.usage)
      if (cacheDiag.prefixChanged || result.usage) {
        onChunk({ cacheDiagnostics: cacheDiag })
      }
      lastPrefixShape = prefixShape

      // 官方联网工具 server_tool_calls：透传给前端持久化，供下一轮历史原样回传
      if (result.serverToolCalls?.length) {
        onChunk({ serverToolCalls: result.serverToolCalls })
      }
      // 官方 title 扩展：新会话首轮免费生成高质量标题
      if (result.title) {
        onChunk({ title: result.title })
      }

      // B1/B2 maybeCompact — 每轮 API 调用后根据 usage 决定是否压缩
      if (result.usage && contextWindow > 0) {
        const compactStats = ctxManager.maybeCompact({
          messages,
          config: {
            maxToolResultChars: loopCfg.maxToolResultChars,
            maxContextChars: loopCfg.maxContextChars,
            recentKeep: loopCfg.recentKeep,
            snippedKeep: loopCfg.snippedKeep,
            prunedKeep: loopCfg.prunedKeep
          },
          promptTokens: result.usage.promptTokens,
          contextWindow,
          compactionRatio: loopCfg.compactionRatio
        })
        if (compactStats.tier === 'soft') {
          onChunk({ toolStatus: 'thinking', toolName: 'context' })
        }
        // compact/force 阶段 — 调用 LLM 生成摘要替换旧消息
        if (compactStats.tier === 'compact' || compactStats.tier === 'force') {
          const summaryStats = await compactWithSummary(
            apiKey, baseUrl, request.model,
            messages, contextWindow, loopCfg.recentKeep, signal
          )
          // 若单轮巨型历史导致 compactWithSummary 折不动（tier='none'）且已到 force 阈值，立即触发确定性紧急压缩兜底
          if (summaryStats.tier === 'none' && compactStats.tier === 'force') {
            const targetBudget = Math.max(8_192, Math.floor(contextWindow * 0.60) - estimateToolsTokens(tools))
            emergencyCompactMessages(messages, targetBudget, loopCfg.recentKeep)
            ctxManager.rewriteVersion++
          }
        }
      }

      // 拒绝类终止（内容安全拒答）— 向前端透传拒答标识，前端应隐藏已流式片段
      if (result.refusal) {
        onChunk({ refusal: result.refusal, toolStatus: 'done' })
        onChunk({ done: true })
        return
      }

      // 用户取消 — 不当作正常结束，发送 cancelled 标记
      if (result.finishReason === 'cancelled') {
        if (anyComputerUseInSession) void computerOverlay.hide()
        onChunk({ done: true, error: '用户已取消任务' })
        return
      }

      // 错误处理 — ① 上下文超限 400（所有模式通用）即时紧急压缩并重试；② 持续模式瞬态抖动指数退避自愈
      if (result.finishReason === 'error') {
        const overflow = parsePromptTooLongError(result.error)
        if (overflow.isOverflow && !signal?.aborted && contextOverflowRetries < MAX_CONTEXT_OVERFLOW_RETRIES) {
          contextOverflowRetries += 1
          const toolsOverhead = estimateToolsTokens(tools)
          const effectiveLimit = overflow.maxTokens ?? (contextWindow > 0 ? contextWindow : 128_000)
          const targetRatio = contextOverflowRetries === 1 ? 0.55 : 0.35
          const targetBudget = Math.max(8_192, Math.floor(effectiveLimit * targetRatio) - toolsOverhead)
          emergencyCompactMessages(
            messages,
            targetBudget,
            Math.max(2, Math.floor(loopCfg.recentKeep / 2))
          )
          ctxManager.rewriteVersion++
          ctxManager.compactStuck = false
          ctxManager.consecutiveCompacts = 0
          onChunk({
            toolStatus: 'thinking',
            toolName: 'context',
            ...(persistentTracker
              ? {
                  persistentState: persistentTracker.toUiState(
                    'recovering',
                    round,
                    `上下文超限 · 紧急压缩恢复 (${contextOverflowRetries}/${MAX_CONTEXT_OVERFLOW_RETRIES})`,
                  ),
                }
              : {}),
          })
          round = Math.max(0, round - 1)
          continue
        }

        if (
          persistentTracker &&
          !signal?.aborted &&
          isTransientRetryableError(result.error) &&
          roundRetryCount < MAX_PERSISTENT_ROUND_RETRIES
        ) {
          roundRetryCount += 1
          const delayMs = PERSISTENT_RETRY_DELAYS_MS[roundRetryCount - 1] ?? 30_000
          const waitSec = Math.max(1, Math.round(delayMs / 1000))
          onChunk({
            persistentState: persistentTracker.toUiState(
              'recovering',
              round,
              `网络抖动 · ${waitSec}s 后自愈重试 (${roundRetryCount}/${MAX_PERSISTENT_ROUND_RETRIES})`,
            ),
            toolStatus: 'thinking',
          })
          const stayedAlive = await sleepWithAbort(delayMs, signal)
          if (!stayedAlive || signal?.aborted) {
            if (anyComputerUseInSession) void computerOverlay.hide()
            onChunk({ done: true, error: '用户已取消任务' })
            return
          }
          onChunk({
            persistentState: persistentTracker.toUiState('working', round, '已恢复 · 继续推进'),
          })
          round = Math.max(0, round - 1)
          continue
        }
        if (anyComputerUseInSession) computerOverlay.scheduleIdleHide(1200)
        onChunk({ done: true, error: result.error })
        return
      }

      // 本轮 API 正常返回 → 清零连续瞬态重试与上下文超限重试计数
      roundRetryCount = 0
      contextOverflowRetries = 0

      // 输出长度截断（finishReason === 'length'）：持续模式下自动无缝续写，绝不静默中断！
      if (result.finishReason === 'length') {
        if (persistentTracker && !signal?.aborted && consecutiveLengthHits < MAX_CONSECUTIVE_LENGTH_CONTINUATIONS) {
          consecutiveLengthHits += 1
          const assistantRec: MutableMessage = {
            role: 'assistant',
            content: result.content || '',
            ...(result.serverToolCalls?.length ? { server_tool_calls: result.serverToolCalls } : {})
          }
          if (result.reasoningContent || (request.thinkingMode && adaptive.effort !== 'off')) {
            assistantRec.reasoning_content = result.reasoningContent ?? ''
          }
          messages.push(assistantRec)
          messages.push({
            role: 'user',
            content: `[持续模式 · 输出长度自动续写 ${consecutiveLengthHits}/${MAX_CONSECUTIVE_LENGTH_CONTINUATIONS}] 上一轮回复因达到单次输出长度上限被截断，请紧接上文未完之处无缝继续完成，不要重复已输出的内容。`,
          })
          onChunk({
            persistentState: persistentTracker.toUiState('continuing', round, `输出截断 · 自动续写 (${consecutiveLengthHits}/${MAX_CONSECUTIVE_LENGTH_CONTINUATIONS})`),
            toolStatus: 'thinking',
          })
          continue
        }
        if (anyComputerUseInSession) computerOverlay.scheduleIdleHide(1800)
        onChunk({ done: true })
        return
      }

      consecutiveLengthHits = 0

      // LLM 直接返回文本（无工具调用） → 持续模式下经过「确定性证据门控 + 项目 Stop Hook」验证后再休眠结束
      if (result.finishReason === 'stop') {
        const runRedTeamGate = async (): Promise<boolean> => {
          if (signal?.aborted) return false
          const eligible =
            (persistentTracker !== null || request.reasoningEffort === 'ultra') &&
            redTeamAuditRounds < MAX_REDTEAM_AUDITS &&
            typeof runRedTeamStopAudit === 'function'
          if (!eligible) return false
          const editedFiles = Array.from(new Set([
            ...(persistentTracker ? [...persistentTracker.editedFiles] : []),
            ...sessionEditedFiles,
          ]))
          const evidence = Array.from(new Set([
            ...(persistentTracker ? [...persistentTracker.verificationsPassed] : []),
            ...sessionTestEvidence,
          ]))
          if (editedFiles.length === 0 && evidence.length === 0 && request.reasoningEffort !== 'ultra') return false
          onChunk({ toolStatus: 'thinking', toolName: 'red-team' })
          const diffSummary = editedFiles.length > 0 || sessionChangeSummary.length > 0
            ? [
                `改动文件（${editedFiles.length}）：`,
                ...editedFiles.slice(-20).map((f) => `- ${f}`),
                ...(sessionChangeSummary.length > 0 ? ['最近改动操作摘要：', ...sessionChangeSummary.slice(-20)] : []),
              ].join('\n')
            : undefined
          const audit = await runRedTeamStopAudit({
            apiKey,
            baseUrl,
            model: request.model,
            reasoningEffort: request.reasoningEffort,
            originalTask,
            editedFiles,
            testEvidence: evidence,
            diffSummary,
            round,
            signal,
            caps: loopCfg.capabilities,
          })
          if (audit && audit.verdict === 'reject' && (audit.severity === 'high' || audit.severity === 'medium')) {
            redTeamAuditRounds += 1
            const correction = buildRedTeamCorrectionMessage(audit, redTeamAuditRounds, MAX_REDTEAM_AUDITS)
            const assistantRec: MutableMessage = {
              role: 'assistant',
              content: result.content || '',
              ...(result.serverToolCalls?.length ? { server_tool_calls: result.serverToolCalls } : {})
            }
            if (result.reasoningContent || (request.thinkingMode && adaptive.effort !== 'off')) {
              assistantRec.reasoning_content = result.reasoningContent ?? ''
            }
            messages.push(assistantRec)
            messages.push({ role: 'user', content: correction })
            onChunk({
              toolStatus: 'thinking',
              ...(persistentTracker
                ? { persistentState: persistentTracker.toUiState('fixing', round, `红队审计驳回 · 修复中 (${redTeamAuditRounds}/${MAX_REDTEAM_AUDITS})`) }
                : {}),
            })
            return true
          }
          return false
        }

        if (persistentTracker && !signal?.aborted) {
          const decision = persistentTracker.evaluateStopGate(
            result.content || '',
            originalTask,
            round,
          )

          const pushAssistantAndFollowUp = (prompt: string, nextPhase: typeof decision.nextPhase, statusLabel: string, gateReason: string): void => {
            const assistantRec: MutableMessage = { role: 'assistant', content: result.content || '' }
            if (result.reasoningContent || (request.thinkingMode && adaptive.effort !== 'off')) {
              assistantRec.reasoning_content = result.reasoningContent ?? ''
            }
            messages.push(assistantRec)
            messages.push({ role: 'user', content: prompt })
            onChunk({
              persistentState: persistentTracker.toUiState(nextPhase, round, statusLabel, gateReason),
              toolStatus: 'thinking',
            })
          }

          if (!decision.allowStop && decision.prompt) {
            pushAssistantAndFollowUp(decision.prompt, decision.nextPhase, decision.statusLabel, decision.reason)
            continue
          }

          // 门控初步通过且存在文件改动时，若项目配置了 `.ximo/hooks.json` / `.codex/hooks.json`，执行确定性 Stop Hook
          if (decision.allowStop && persistentTracker.editedFiles.size > 0 && request.projectPath) {
            onChunk({
              persistentState: persistentTracker.toUiState('hook_check', round, '运行确定性校验钩子'),
            })
            const hookResult = await runProjectStopHooks(request.projectPath, signal)
            if (hookResult.ran && !hookResult.passed && !signal?.aborted) {
              const hookDecision = persistentTracker.buildStopHookFailureDecision(
                hookResult.command || 'stop-hook',
                hookResult.exitCode ?? 1,
                hookResult.output || '',
              )
              if (!hookDecision.allowStop && hookDecision.prompt) {
                pushAssistantAndFollowUp(hookDecision.prompt, hookDecision.nextPhase, hookDecision.statusLabel, hookDecision.reason)
                continue
              }
            } else if (hookResult.ran && hookResult.passed) {
              persistentTracker.verificationsPassed.push(`hook: ${hookResult.command || 'stop'}`)
              persistentTracker.dirtySinceLastVerify = false
            }
          }

          const skipRedTeamReasons = new Set(['read_only_complete', 'stall_guard', 'budget_reached'])
          if (decision.allowStop && !skipRedTeamReasons.has(decision.reason) && (await runRedTeamGate())) {
            continue
          }

          onChunk({
            persistentState: persistentTracker.toUiState('resting', round, decision.statusLabel, decision.reason),
          })
        } else if (await runRedTeamGate()) {
          continue
        }
        if (anyComputerUseInSession) computerOverlay.scheduleIdleHide(1800)
        onChunk({ done: true })
        // 跨会话知识沉淀 + Sleep-Time Compute 情景轨迹捕获（供空闲期自动蒸馏技能与双时态记忆）
        if (round >= 3) {
          const usedTools: string[] = []
          const recoveredErrors: string[] = []
          for (const m of messages) {
            if (Array.isArray(m.tool_calls)) {
              for (const tc of m.tool_calls as Array<{ function?: { name?: string } }>) {
                if (tc?.function?.name) usedTools.push(tc.function.name)
              }
            }
            if (m.role === 'tool' && typeof m.content === 'string' && m.content.startsWith('Error:')) {
              recoveredErrors.push(m.content.slice(0, 180))
            }
          }
          void loadSleepTimeEngine().then((engine) => engine?.recordEpisode({
            mode: request.mode,
            task: originalTask,
            rounds: round,
            toolsUsed: usedTools,
            errorsRecovered: recoveredErrors,
            outcomeSummary: (result.content || '').slice(0, 800),
          })).catch(() => { /* 静默失败 */ })
          void extractKnowledgeFromConversation(
            apiKey, baseUrl, request.model, messages, request.mode, round, signal
          ).catch(() => { /* 静默失败 */ })
        }
        return
      }

      // LLM 请求调用工具 — 委托给 tool-execution 模块（支持冲突安全并行调度 + 长程 Computer Use 保护）
      if (result.finishReason === 'tool_calls' && result.toolCalls.length > 0) {
        emptyToolCallRetries = 0
        const outcome = await executeToolCalls({
          result, messages, tools, request, handlers, context, sessionId,
          round, originalTask, supervisionEnabled, apiKey, baseUrl, computerUseGuard,
          previousVisualFrame: lastVisualFrame,
          capabilities: loopCfg.capabilities
        })
        tools = outcome.tools
        if (outcome.latestVisualFrame) lastVisualFrame = outcome.latestVisualFrame
        pendingVisualFrame = outcome.latestVisualFrame
        // 记录本会话改动文件与真实校验证据（供异构红队审计）
        for (const tc of result.toolCalls) {
          if (['file_write', 'file_edit', 'multi_edit', 'move_file', 'file_delete'].includes(tc.name)) {
            const fp = tc.arguments.filePath ?? tc.arguments.path ?? tc.arguments.targetPath ?? tc.arguments.sourcePath ?? tc.arguments.destPath
            if (typeof fp === 'string' && fp.trim()) sessionEditedFiles.add(fp.trim())
            try {
              sessionChangeSummary.push(`- ${tc.name} ${JSON.stringify(tc.arguments).slice(0, 300)}`)
            } catch { /* ignore */ }
          }
          if (tc.name === 'terminal_exec' || tc.name === 'code_execute') {
            const cmd = String(tc.arguments.command ?? tc.arguments.code ?? '')
            if (/(tsc|typecheck|vitest|jest|pytest|test|build|lint|check)/i.test(cmd)) {
              const tr = outcome.roundToolResults?.find((r) => r.toolCallId === tc.id)
              if (tr?.success) sessionTestEvidence.push(`${tc.name}: ${cmd.slice(0, 160)}`)
            }
          }
        }
        lastRoundHadComputerUse = Boolean(outcome.hadComputerUse)
        if (lastRoundHadComputerUse) anyComputerUseInSession = true
        recentFailures = (outcome.failedCount ?? 0) > 0 ? recentFailures + 1 : 0
        if (persistentTracker) {
          persistentTracker.recordToolRound(result.toolCalls, outcome.roundToolResults ?? [])
          const livePhase = (outcome.failedCount ?? 0) > 0
            ? 'fixing'
            : persistentTracker.dirtySinceLastVerify
              ? 'working'
              : persistentTracker.verificationsPassed.length > 0
                ? 'verifying'
                : 'working'
          const liveLabel = (outcome.failedCount ?? 0) > 0
            ? '自愈修复中'
            : persistentTracker.dirtySinceLastVerify
              ? '自主推进中'
              : persistentTracker.verificationsPassed.length > 0
                ? '已通过校验 · 继续推进'
                : '自主推进中'
          onChunk({
            persistentState: persistentTracker.toUiState(livePhase, round, liveLabel),
          })
        }
        continue
      }

      // 极少数上游异常返回 finish_reason='tool_calls' 但 toolCalls 为空：持续模式下自动重试一次而不静默中断
      if (persistentTracker && !signal?.aborted && result.finishReason === 'tool_calls' && emptyToolCallRetries < 2) {
        emptyToolCallRetries += 1
        onChunk({
          persistentState: persistentTracker.toUiState('recovering', round, '工具帧残缺 · 自动重试'),
          toolStatus: 'thinking',
        })
        const ok = await sleepWithAbort(1_500, signal)
        if (ok && !signal?.aborted) {
          round = Math.max(0, round - 1)
          continue
        }
      }

      // 理论上不应该到这里
      onChunk({ done: true })
      return
    }

    // 内层 while 正常退出 = round >= roundsPerSegment（达到本批次轮次上限）
    // 长任务模式且未超过续跑安全阀 → 自动续跑
    if (continuationCount < maxContinuations) {
      continuationCount++
      const totalRoundsDone = continuationCount * roundsPerSegment
      onChunk({
        continuation: {
          segment: continuationCount + 1,
          maxSegments: maxContinuations + 1,
          completedRounds: totalRoundsDone
        }
      })
      // 注入续跑指令 — 持续模式注入「活体检查点进度快照」防止长程上下文腐烂
      messages.push({
        role: 'user',
        content: persistentTracker
          ? persistentTracker.buildLivingCheckpointContinuationPrompt(
              continuationCount,
              maxContinuations,
              totalRoundsDone,
            )
          : `[自动续跑 ${continuationCount}/${maxContinuations}] 你已经完成了 ${totalRoundsDone} 轮工具调用。请检查 todo_write 中的任务状态，继续从上次中断处工作。不要重复已完成的工作，直接继续未完成的任务。如果所有任务已完成，请给出最终总结。`,
      })
      if (persistentTracker) {
        onChunk({
          persistentState: persistentTracker.toUiState(
            'continuing',
            totalRoundsDone,
            `自动续跑 · 第 ${continuationCount + 1} 批`,
          ),
        })
      }
      round = 0
      onChunk({ toolStatus: 'thinking', toolName: 'continuation' })
      continue continuationLoop
    }

    break continuationLoop
  }

  // 达到最大轮次（或续跑安全阀上限），强制再请求一次让 LLM 总结（不传 tools，防止再次触发工具调用；含瞬态自愈重试）
  onChunk({ toolStatus: 'thinking' })
  messages.push({
    role: 'user',
    content: '你已经完成了所有工具调用。请基于已有信息直接给出最终回答，不要再调用任何工具。'
  })
  await runPreflightBudgetGuard(undefined)
  let finalResult = await callDeepSeekStream(
    apiKey, baseUrl, request.model, messages, undefined,
    request.thinkingMode, request.reasoningEffort, request.temperature, request.maxTokens, handlers,
    loopCfg.capabilities, undefined, persistentIdleOptions
  )
  if (finalResult.finishReason === 'error' && isTransientRetryableError(finalResult.error) && !signal?.aborted) {
    const alive = await sleepWithAbort(3_000, signal)
    if (alive && !signal?.aborted) {
      finalResult = await callDeepSeekStream(
        apiKey, baseUrl, request.model, messages, undefined,
        request.thinkingMode, request.reasoningEffort, request.temperature, request.maxTokens, handlers,
        loopCfg.capabilities, undefined, persistentIdleOptions
      )
    }
  }
  if (finalResult.finishReason === 'cancelled') {
    onChunk({ done: true, error: '用户已取消任务' })
  } else if (finalResult.finishReason === 'error') {
    onChunk({ done: true, error: finalResult.error })
  } else {
    if (persistentTracker) {
      onChunk({
        persistentState: persistentTracker.toUiState('resting', round, '已达最大续跑上限 · 总结完成', 'budget_reached'),
      })
    }
    onChunk({ done: true })
    // 跨会话知识沉淀 — 后台提取
    if (round >= 3) {
      void extractKnowledgeFromConversation(
        apiKey, baseUrl, request.model, messages, request.mode, round, signal
      ).catch(() => { /* 静默失败 */ })
    }
  }
}
