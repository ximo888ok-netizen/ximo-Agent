/**
 * 工具执行模块 — 从 agent-loop.ts 提取
 *
 * 负责工具调用的完整生命周期：
 *   权限评估 → 并行执行 → 结果处理 → 监督审查
 */

import type { ChatRequest, ToolCall, ToolResult, ToolContext, ToolDefinition } from '@shared/types'
import { isNativeMultimodalModel } from '@shared/models'
import type { MutableMessage } from '@shared/cache'
import { toolRegistry } from '@main/tools'
import { isRecording, appendStep } from '@main/SkillStore'
import { getCheckpointStore } from '@main/CheckpointStore'
import { agentConfig, truncateToolResult, sanitizeContent, buildMidConversationInstruction, isLeadingOnlyModel } from './context'
import type { SingleCallResult, StreamHandlers } from './types'
import type { ProviderCapabilities } from './provider'
import { runSupervisionCheck, needsCorrection, buildCorrectionMessage } from './supervisor'
import type { AgentRoundSnapshot } from './supervisor'
import { checkPermissions } from './tool-permissions'
import { runParallelToolBatch } from './parallel-scheduler'
import type { EphemeralVisualFrame } from './api-request-builder'
import type { ComputerUseGuard } from './computer-use-guard'

/** 工具执行所需的参数 */
export interface ExecuteToolCallsParams {
  result: SingleCallResult
  messages: MutableMessage[]
  tools: ToolDefinition[] | undefined
  request: ChatRequest
  handlers: StreamHandlers
  context?: ToolContext
  sessionId?: string
  round: number
  originalTask: string
  supervisionEnabled: boolean
  apiKey: string
  baseUrl: string
  computerUseGuard?: ComputerUseGuard
  /** 上一轮的画面帧（用于双帧视觉差分） */
  previousVisualFrame?: EphemeralVisualFrame
  /** 本会话冻结的能力开关（避免读全局 agentConfig 引起并发串台） */
  capabilities?: ProviderCapabilities
}

/** 单轮工具执行产出 */
export interface ExecuteToolCallsOutcome {
  tools: ToolDefinition[] | undefined
  /** 原生多模态模型（如 DeepSeek-V4.1-Flash-1214）在下一轮紧邻请求的瞬态实时画面帧 */
  latestVisualFrame?: EphemeralVisualFrame
  /** 本轮是否调用了桌面/电脑操控工具 */
  hadComputerUse?: boolean
  /** 本轮失败的工具数量（用于自适应思考强度升档自愈） */
  failedCount?: number
  /** 本轮全部工具执行结果（供持续模式证据账本实时记账） */
  roundToolResults?: ToolResult[]
}

/**
 * 单工具执行兜底超时 — 个别工具（terminal、fetch、playwright 等）在极端情况下可能永不 resolve：
 * 子进程不退出、网络连接挂起等。这里用 Promise.race 包一层，超时后返回错误 ToolResult，
 * 避免整个 Agent Loop 卡死在这一轮工具执行上。
 */
const TOOL_EXEC_TIMEOUT_MS = 180_000 // 3 分钟兜底，正常工具远不会触及

function withToolTimeout<T>(promise: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeoutPromise = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(onTimeout()), ms)
  })
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer)
  })
}

/**
 * 冲突安全地并行执行所有未取消的工具调用
 *
 * 经 parallel-scheduler 按泳道调度：只读/无冲突工具全并行，
 * 同文件写操作与 GUI/Computer Use 操控自动按因果序串行防竞态。
 */
async function executeActiveCalls(
  activeCalls: ToolCall[],
  onChunk: StreamHandlers['onChunk'],
  signal: AbortSignal | undefined,
  context: ToolContext | undefined,
  sessionId: string | undefined
): Promise<PromiseSettledResult<{ tc: ToolCall; result: ToolResult }>[]> {
  return runParallelToolBatch(activeCalls, async (tc): Promise<{ tc: ToolCall; result: ToolResult }> => {
    const tool = toolRegistry.get(tc.name)
    if (!tool) {
      return { tc, result: { toolCallId: tc.id, toolName: tc.name, content: '', success: false, error: `未知工具：${tc.name}` } }
    }

    // Checkpoint: writer 工具执行前记录文件快照
    if (sessionId && agentConfig.checkpointEnabled) {
      const store = getCheckpointStore(sessionId)
      const writerTools = ['file_edit', 'file_write', 'multi_edit', 'move_file', 'file_delete']
      if (writerTools.includes(tc.name)) {
        const filePath = (tc.arguments.filePath as string) || (tc.arguments.sourcePath as string) || ''
        if (filePath) {
          const { resolve, normalize } = await import('path')
          await store.snapshot(normalize(resolve(filePath)))
        }
      }
    }

    const timeoutMs = tc.name === 'background_agent' ? 600_000 : TOOL_EXEC_TIMEOUT_MS
    const toolResult = await withToolTimeout(
      tool.execute(tc, onChunk, signal, context),
      timeoutMs,
      () => ({
        toolCallId: tc.id, toolName: tc.name,
        content: '', success: false,
        error: `工具执行超时（超过 ${timeoutMs / 1000}s 无响应），已自动中断以避免卡死`
      })
    )
    return { tc, result: toolResult }
  })
}

/**
 * 执行工具调用的完整流程：权限评估 → 冲突安全并行执行 → 结果处理 → 长程保护 → 监督审查
 *
 * @returns 更新后的 tools 数组及原生多模态模型的最新瞬态画面帧
 */
export async function executeToolCalls(params: ExecuteToolCallsParams): Promise<ExecuteToolCallsOutcome> {
  const { result, messages, tools, request, handlers, context, sessionId, round, originalTask, supervisionEnabled, apiKey, baseUrl, computerUseGuard, previousVisualFrame, capabilities } = params
  const { onChunk, signal } = handlers

  // 通知前端：正在执行工具
  for (const tc of result.toolCalls) {
    onChunk({ toolStatus: 'calling', toolName: tc.name, toolCall: tc })
  }

  // A2' reasoning_content 原样回传 —— 官方约束：请求带 tools 时，历史里所有 assistant
  // 轮的 reasoning_content 都必须回传。这里用**真实内容**而不是空串：
  // 空串等于"这一轮的思维链丢了"，DeepSeek 会以 400 拒绝整个请求。
  const assistantMsg: MutableMessage = {
    role: 'assistant',
    content: result.content || '',
    tool_calls: result.toolCalls.map((tc) => ({
      id: tc.id, type: 'function',
      function: { name: tc.name, arguments: JSON.stringify(tc.arguments) }
    })),
    ...(result.serverToolCalls?.length ? { server_tool_calls: result.serverToolCalls } : {})
  }
  if (request.thinkingMode && request.reasoningEffort !== 'off') {
    assistantMsg.reasoning_content = result.reasoningContent ?? ''
  }
  messages.push(assistantMsg)

  // 权限评估
  const cancelledIds = await checkPermissions(result.toolCalls, request, handlers, messages)

  // 并行执行所有未取消的工具调用
  const activeCalls = result.toolCalls.filter((tc) => !cancelledIds.has(tc.id))
  const execResults = await executeActiveCalls(activeCalls, onChunk, signal, context, sessionId)

  // 按顺序处理结果
  let updatedTools = tools
  let latestVisualFrame: EphemeralVisualFrame | undefined
  const nativeVision = isNativeMultimodalModel(request.model)
  const roundToolResults: ToolResult[] = []

  for (let i = 0; i < execResults.length; i++) {
    const item = execResults[i]
    const tc = activeCalls[i]

    if (item.status === 'fulfilled') {
      const { result: toolResult } = item.value
      roundToolResults.push(toolResult)
      onChunk({ toolResult, toolStatus: 'done', toolName: tc.name })

      // 原生多模态模型（DeepSeek-V4.1-Flash-1214）直接捕获桌面/浏览器工具返回的最新截图作为下一轮瞬态画面帧
      if (nativeVision && toolResult.success && toolResult.screenshot) {
        const url = toolResult.screenshot.trim()
        if (url.startsWith('data:image/') || url.startsWith('https://') || url.startsWith('http://')) {
          const actionTag = typeof tc.arguments.action === 'string' && tc.arguments.action
            ? `${tc.name}(${tc.arguments.action})`
            : tc.name
          const prevUrl = previousVisualFrame?.dataUrl && previousVisualFrame.dataUrl !== url
            ? previousVisualFrame.dataUrl
            : undefined
          latestVisualFrame = {
            dataUrl: url,
            ...(prevUrl ? { previousDataUrl: prevUrl } : {}),
            source: actionTag,
            highDetail: tc.arguments.highDetail === true
          }
        }
      }

      // 动态工具创建 — 将新工具定义加入 tools 数组
      // Pro（leading-only）不锁定 tools 会逐轮击穿前缀缓存，故 Pro 会话全程保持工具定义不变
      if (!isLeadingOnlyModel(request.model) && tc.name === 'create_tool' && toolResult.success && toolResult.metadata?.newToolDefinition) {
        updatedTools = [...(updatedTools || []), toolResult.metadata.newToolDefinition as ToolDefinition]
      }
      // MCP 2.0 渐进式按需加载 — 将 mcp_discover 返回的 Schema 动态合并进 tools 数组
      if (!isLeadingOnlyModel(request.model) && tc.name === 'mcp_discover' && toolResult.success && Array.isArray(toolResult.metadata?.loadedToolDefinitions)) {
        const existingNames = new Set((updatedTools || []).map((t) => t.name))
        const newlyLoaded = (toolResult.metadata.loadedToolDefinitions as ToolDefinition[]).filter(
          (d) => !existingNames.has(d.name)
        )
        if (newlyLoaded.length > 0) {
          updatedTools = [...(updatedTools || []), ...newlyLoaded]
        }
      }

      // 录制钩子
      if (isRecording() && tc.name !== 'skill_record' && tc.name !== 'skill_invoke') {
        appendStep({
          tool: tc.name,
          arguments: tc.arguments,
          description: toolResult.success ? undefined : toolResult.error
        })
      }

      // 工具执行失败时，将 error 信息作为 content 传给 LLM
      // 失败统一为 "Error: xxx" 格式 — 与渲染层 buildApiMessages 重建格式（`Error: ${result.error}`）一致，避免前缀字节漂移
      const toolContent = toolResult.success
        ? toolResult.content
        : `Error: ${toolResult.error || toolResult.content || '工具执行失败'}`
      messages.push({
        role: 'tool',
        content: sanitizeContent(truncateToolResult(toolContent)),
        tool_call_id: tc.id
      })
    } else {
      const msg = item.reason instanceof Error ? item.reason.message : String(item.reason)
      const errorResult: ToolResult = {
        toolCallId: tc.id, toolName: tc.name,
        content: '', success: false, error: msg
      }
      roundToolResults.push(errorResult)
      onChunk({ toolResult: errorResult, toolStatus: 'done', toolName: tc.name })
      messages.push({ role: 'tool', content: `Error: ${msg}`, tool_call_id: tc.id })
    }
  }

  // 长程 Computer Use 停滞/连续失败纠偏（append-only 追加在末尾，不破坏既有前缀缓存）
  if (computerUseGuard && !signal?.aborted) {
    const guardHint = computerUseGuard.recordRound(result.toolCalls, roundToolResults)
    if (guardHint) {
      messages.push(buildMidConversationInstruction(request.model, guardHint))
    }
  }

  // 监督审查 — 工具执行完成后运行，基于真实执行结果构建快照
  // （此前在工具执行前并行启动，toolResults 恒为空数组，监督看不到执行结果）
  let supervisionResult: Awaited<ReturnType<typeof runSupervisionCheck>> = null
  if (supervisionEnabled && !signal?.aborted) {
    const snapshot: AgentRoundSnapshot = {
      round, originalTask,
      reasoning: result.reasoningContent,
      content: result.content,
      toolCalls: result.toolCalls.map(tc => ({ name: tc.name, args: JSON.stringify(tc.arguments).slice(0, 300) })),
      toolResults: execResults
        .map((item, i) => {
          const tc = activeCalls[i]
          if (!tc || item.status !== 'fulfilled') return null
          const tr = item.value.result
          return {
            name: tc.name,
            success: tr.success,
            summary: (tr.content || tr.error || '(无输出)').slice(0, 300)
          }
        })
        .filter((x): x is { name: string; success: boolean; summary: string } => x !== null)
    }
    // 兜底超时：即使 runSupervisionCheck 内部超时失效，也不阻塞 Agent Loop 继续
    supervisionResult = await Promise.race([
      runSupervisionCheck(apiKey, baseUrl, request.model, request.reasoningEffort, snapshot, signal, capabilities ?? agentConfig.capabilities),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), 90_000))
    ])
  }
  if (supervisionResult) {
      // 纠正消息全文 — 随 chunk 发送给渲染层持久化，重建消息时保持一致（缓存友好）
      const correctionMessage = needsCorrection(supervisionResult)
        ? buildCorrectionMessage(supervisionResult, round)
        : undefined
      onChunk({
        supervision: {
          verdict: supervisionResult.verdict,
          issues: supervisionResult.issues,
          correction: supervisionResult.correction,
          severity: supervisionResult.severity,
          round,
          ...(correctionMessage ? { message: correctionMessage } : {})
        }
      })
      if (correctionMessage) {
        // 末尾追加（在所有工具结果之后）— Loop 内前缀保持 append-only 稳定；
        // 渲染层持久化该消息后，重建消息列表时可保持位置与字节一致
        messages.push(buildMidConversationInstruction(request.model, correctionMessage))
      }
    }

  // 检测 todo_write 是否已标记全部任务完成 — 若是则注入收尾指令并剥离工具，强制 LLM 给出最终总结
  let allTodosDone = false
  for (const item of execResults) {
    if (item.status !== 'fulfilled') continue
    const tr = item.value.result
    if (tr.toolName === 'todo_write' && tr.success && tr.metadata) {
      const meta = tr.metadata as { done?: number; total?: number; active?: number; pending?: number }
      if (meta.total && meta.done === meta.total && (meta.active ?? 0) === 0 && (meta.pending ?? 0) === 0) {
        allTodosDone = true
        break
      }
    }
  }

  // 持续模式下严禁因 TODO 全勾就剥离工具 —— 后续确定性门控与 Stop Hook 修复仍需调用真实校验/编辑工具！
  if (allTodosDone && !request.persistentMode) {
    messages.push(buildMidConversationInstruction(
      request.model,
      '所有任务已标记为完成。请基于已有工作成果，直接给出最终总结回复，无需再调用任何工具。'
    ))
    onChunk({ toolStatus: 'thinking' })
    return { tools: undefined, roundToolResults }
  }

  // 工具执行完毕，继续下一轮循环
  onChunk({ toolStatus: 'thinking' })

  const hadComputerUse = activeCalls.some(
    (tc) => tc.name === 'computer_use' || tc.name === 'wsl_desktop' || tc.name === 'desktop'
  )
  const failedCount = roundToolResults.filter((r) => !r.success).length

  return { tools: updatedTools, latestVisualFrame, hadComputerUse, failedCount, roundToolResults }
}
