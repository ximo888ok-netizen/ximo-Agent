import type { ChatRequest, ToolDefinition, ToolContext } from '@shared/types'
import { getCheckpointStore } from '@main/CheckpointStore'
import { callDeepSeekStream, isTransientRetryableError, sleepWithAbort, type EphemeralVisualFrame } from './api'
import { agentConfig } from './context'
import type { StreamHandlers } from './types'
import { ContextManager, compactWithSummary } from '@shared/cache'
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
  sessionId?: string
): Promise<void> {
  const { onChunk, signal } = handlers

  const isLocalEndpoint = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(baseUrl)
  if (!apiKey && !isLocalEndpoint) {
    onChunk({ done: true, error: '未配置 API Key，请前往设置填写你的 API 密钥。' })
    return
  }

  // 按本会话独立冻结一份 agentConfig 快照，防止多会话并发运行时后发请求互相覆盖全局 contextWindow/capabilities
  const loopCfg = {
    ...agentConfig,
    capabilities: { ...agentConfig.capabilities },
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
      ...(m.reasoning_content !== undefined ? { reasoning_content: m.reasoning_content } : {})
    }))
  ]

  // ── Phase 0: 规划轮 ──
  // 用文本目录（~300 tokens）替代完整工具 schema（~15000 tokens），让 Agent 先理解任务、选出所需工具
  // 触发条件：规划轮开关开启 且 工具数 > 5 且用户消息较长（复杂任务才值得规划往返开销）
  // planningEnabled 由 settings 注入（chat-handler → request 无此字段，从 agentConfig 读取）
  const lastUserMsg = messages.filter(m => m.role === 'user').pop()
  const userMsgLen = lastUserMsg?.content?.length ?? 0
  if (agentConfig.planningEnabled && tools && tools.length > 5 && userMsgLen > 30 && !signal?.aborted) {
    const filtered = await runPlanningPhase(apiKey, baseUrl, request, messages, tools, handlers)
    if (filtered && filtered.length > 0) {
      tools = filtered
    }
  }

  // ── 长任务模式：任务意图深度分析 ──
  // 在规划阶段之前，先深度分析用户真实需求、验收标准、约束与风险
  // 分析结果注入 messages 作为执行上下文，让后续每轮工作都锚定于真实意图
  if (request.longTask && !signal?.aborted) {
    await runTaskIntentAnalysis(apiKey, baseUrl, request, messages, handlers)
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
  let lastRoundHadComputerUse = false
  let anyComputerUseInSession = false
  let recentFailures = 0

  // D2 PrefixShape 哈希诊断
  let lastPrefixShape: PrefixShape | null = null

  // 上下文窗口 — 使用本会话冻结快照，避免并发多会话互相覆盖
  const contextWindow = loopCfg.contextWindow

  // ── 持续模式（Codex Persistent Mode）协议注入 + 证据账本初始化 ──
  const isPersistent = Boolean(request.persistentMode)
  const persistentIdleOptions = isPersistent
    ? { firstTokenMs: 180_000, streamIdleMs: 120_000 }
    : undefined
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
      ? agentConfig.longTaskRoundsPerSegment
      : agentConfig.maxToolRounds
  const maxContinuations = isPersistent
    ? PERSISTENT_MAX_CONTINUATIONS
    : request.longTask
      ? agentConfig.longTaskMaxContinuations
      : 0

  let round = 0
  let continuationCount = 0
  // 持续模式轮次级瞬态自愈与 length 无缝续写保护计数
  const MAX_PERSISTENT_ROUND_RETRIES = 4
  const PERSISTENT_RETRY_DELAYS_MS = [3_000, 8_000, 15_000, 30_000]
  const MAX_CONSECUTIVE_LENGTH_CONTINUATIONS = 5
  let roundRetryCount = 0
  let consecutiveLengthHits = 0
  let emptyToolCallRetries = 0

  // 外层循环：续跑批次控制（普通模式 maxContinuations=0，只执行一次）
  continuationLoop: while (true) {
    while (round < roundsPerSegment) {
      if (signal?.aborted) {
        onChunk({ done: true })
        return
      }

      round++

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
        adaptiveEnabled: agentConfig.adaptiveReasoning,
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
            frameForRound, persistentIdleOptions
          )
        : await callDeepSeekStream(
            apiKey, baseUrl, request.model, messages, tools,
            request.thinkingMode, adaptive.effort, request.temperature,
            request.maxTokens, handlers, loopCfg.capabilities,
            undefined, persistentIdleOptions
          )

      // D2 诊断对比 — 每轮 API 调用后
      const cacheDiag = compareShape(prevShape, prefixShape, result.usage)
      if (cacheDiag.prefixChanged || result.usage) {
        onChunk({ cacheDiagnostics: cacheDiag })
      }
      lastPrefixShape = prefixShape

      // B1/B2 maybeCompact — 每轮 API 调用后根据 usage 决定是否压缩
      if (result.usage && contextWindow > 0) {
        const compactStats = ctxManager.maybeCompact({
          messages,
          config: {
            maxToolResultChars: agentConfig.maxToolResultChars,
            maxContextChars: agentConfig.maxContextChars,
            recentKeep: agentConfig.recentKeep,
            snippedKeep: agentConfig.snippedKeep,
            prunedKeep: agentConfig.prunedKeep
          },
          promptTokens: result.usage.promptTokens,
          contextWindow,
          compactionRatio: agentConfig.compactionRatio
        })
        if (compactStats.tier === 'soft') {
          onChunk({ toolStatus: 'thinking', toolName: 'context' })
        }
        // compact/force 阶段 — 调用 LLM 生成摘要替换旧消息
        if (compactStats.tier === 'compact' || compactStats.tier === 'force') {
          await compactWithSummary(
            apiKey, baseUrl, request.model,
            messages, contextWindow, agentConfig.recentKeep, signal
          )
        }
      }

      // 用户取消 — 不当作正常结束，发送 cancelled 标记
      if (result.finishReason === 'cancelled') {
        if (anyComputerUseInSession) void computerOverlay.hide()
        onChunk({ done: true, error: '用户已取消任务' })
        return
      }

      // 错误处理 — 持续模式下遇到瞬态断流/限流/5xx/超时，执行轮次级指数退避自愈，绝不因单次抖动杀死 20 分钟长任务！
      if (result.finishReason === 'error') {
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

      // 本轮 API 正常返回 → 清零连续瞬态重试计数
      roundRetryCount = 0

      // 输出长度截断（finishReason === 'length'）：持续模式下自动无缝续写，绝不静默中断！
      if (result.finishReason === 'length') {
        if (persistentTracker && !signal?.aborted && consecutiveLengthHits < MAX_CONSECUTIVE_LENGTH_CONTINUATIONS) {
          consecutiveLengthHits += 1
          const assistantRec: MutableMessage = { role: 'assistant', content: result.content || '' }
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
        if (persistentTracker && result.finishReason === 'stop' && !signal?.aborted) {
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

          onChunk({
            persistentState: persistentTracker.toUiState('resting', round, decision.statusLabel, decision.reason),
          })
        }
        if (anyComputerUseInSession) computerOverlay.scheduleIdleHide(1800)
        onChunk({ done: true })
        // 跨会话知识沉淀 — 后台提取，不阻塞返回（复杂会话才提取，简单问答自动跳过）
        if (round >= 3) {
          void extractKnowledgeFromConversation(
            apiKey, baseUrl, request.model, messages, request.mode, round, signal
          ).catch(() => { /* 静默失败 */ })
        }
        return
      }

      // LLM 请求调用工具 — 委托给 tool-execution 模块（支持冲突安全并行调度 + 长程 Computer Use 保护）
      if (result.finishReason === 'tool_calls' && result.toolCalls.length > 0) {
        const outcome = await executeToolCalls({
          result, messages, tools, request, handlers, context, sessionId,
          round, originalTask, supervisionEnabled, apiKey, baseUrl, computerUseGuard
        })
        tools = outcome.tools
        pendingVisualFrame = outcome.latestVisualFrame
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

  // 达到最大轮次（或续跑安全阀上限），强制再请求一次让 LLM 总结（不传 tools，防止再次触发工具调用）
  onChunk({ toolStatus: 'thinking' })
  messages.push({
    role: 'user',
    content: '你已经完成了所有工具调用。请基于已有信息直接给出最终回答，不要再调用任何工具。'
  })
  const finalResult = await callDeepSeekStream(
    apiKey, baseUrl, request.model, messages, undefined,
    request.thinkingMode, request.reasoningEffort, request.temperature, request.maxTokens, handlers,
    agentConfig.capabilities
  )
  if (finalResult.finishReason === 'cancelled') {
    onChunk({ done: true, error: '用户已取消任务' })
  } else if (finalResult.finishReason === 'error') {
    onChunk({ done: true, error: finalResult.error })
  } else {
    onChunk({ done: true })
    // 跨会话知识沉淀 — 后台提取
    if (round >= 3) {
      void extractKnowledgeFromConversation(
        apiKey, baseUrl, request.model, messages, request.mode, round, signal
      ).catch(() => { /* 静默失败 */ })
    }
  }
}
