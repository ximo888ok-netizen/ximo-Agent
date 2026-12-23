/**
 * instance-runner — 本地后台 Agent 实例流式执行引擎
 *
 * 彻底替代旧版非流式 callSubAgentWithTools：
 * - 直接复用主链路流式 agentLoop（A1 前缀缓存、原生并行工具调度、四档上下文压缩、长任务续跑）
 * - 100% 深度适配 DeepSeek-V4.1-Flash-1214 Computer Use：
 *   * 桌面类角色自动路由至 deepseek-flash（除非角色显式锁定其他模型）
 *   * 原生多模态实时视觉帧直传（EphemeralVisualFrame）+ ComputerUseGuard 防死循环
 *   * WSL 隔离桌面自动冷启动（无人值守可用）+ 本地 Windows / WSL 均支持 batch 连招
 * - 真实 Token 用量累计与可选预算软上限
 * - 交互式后台审批挂起（awaiting_approval），不再逼用户二选一「全拒绝」或「yolo 裸奔」
 */

import { agentLoop } from '../deepseek/agent-loop'
import { resolveActiveProvider } from '../deepseek/provider'
import { loadSettings } from '../store'
import { ensureModeToolsLoaded, ensureModuleGroupsLoaded, modeToolNames } from '../tools/lazy-registry'
import { toolRegistry } from '../tools/ToolRegistry'
import { addAllowedWriteRoots } from '../security-guard'
import { DS_MODEL_FLASH, DS_MODEL_PRO, isNativeMultimodalModel } from '@shared/models'
import {
  resolveApprovalPolicy,
  resolveComputerUseMode,
  type AgentDefinition,
  type AgentInstance,
  type AgentMode,
  type AgentRolePreset,
} from '@shared/agent-definition'
import type { ApiMessage, ChatRequest, ModelId, StreamChunk, ToolContext } from '@shared/types'

/** 只读探索员（explorer）与红队裁判（critic）允许使用的零副作用工具白名单 */
const READ_ONLY_SWARM_TOOLS = new Set([
  'file_read', 'file_list', 'file_search', 'project_context', 'project_index',
  'code_lsp', 'repo_map', 'code_lint', 'code_review', 'dependency_check',
  'web_search', 'web_fetch', 'web_cache', 'web_research',
  'browser_navigate', 'browser_screenshot', 'browser_get_content', 'browser_network', 'webmcp_bridge',
  'doc_parse', 'data_analyst', 'ptc_exec', 'vision_analyze', 'knowledge', 'todo_write',
])

export interface LocalRunCallbacks {
  onActivity: (activity: string) => void
  onApprovalRequest: (tool: string, summary: string) => Promise<boolean>
  onProgress: () => void
  /** 拉取中途注入给该运行实例的纠偏指令 */
  consumeSteeringMessages?: () => string[]
}

export interface LocalRunOptions {
  /** Swarm v3 动态角色分级 */
  rolePreset?: AgentRolePreset
  /** 唤醒续跑时传入的既有对话历史 */
  priorMessages?: ApiMessage[]
}

export interface LocalRunOutcome {
  content: string
  reasoning: string
  toolCalls: { name: string; status: 'calling' | 'done'; args?: string; result?: string; toolCallId?: string }[]
  usage: { prompt: number; completion: number; total: number }
  error?: string
}

/** 构造面向 DeepSeek-V4.1-Flash-1214 Computer Use 的执行协议提示词 */
function buildComputerUseGuide(cuMode: ReturnType<typeof resolveComputerUseMode>, nativeVision: boolean): string {
  if (cuMode === 'none') return ''
  const visionLine = nativeVision
    ? '你当前运行在 DeepSeek-V4.1-Flash-1214 原生多模态模式下：每次截屏/桌面动作返回的最新画面帧会自动直传给你，直接看图定位坐标，无需额外调用 vision_analyze。'
    : '需要识别画面文字或坐标时，可结合截图路径调用 vision_analyze。'

  if (cuMode === 'wsl') {
    return [
      '## 桌面操控协议（WSL 隔离桌面）',
      '任务在独立隔离图形桌面（1280x800，Xvfb :99）中执行，优先使用 `wsl_desktop` 工具。',
      visionLine,
      '长程提速：连续点击/输入/粘贴/回车等交互请优先使用 `wsl_desktop(action="batch", steps=[...])`（单次最多 10 步，末尾自动回传终态画面）。',
      '防卡死原则：同一交互连续失败或界面无变化时，先调用 `window_list` / `screenshot` 重新观测，改用快捷键、剪贴板粘贴或 `exec` 命令完成。',
    ].join('\n')
  }

  return [
    '## 桌面操控协议（本机 Windows 桌面 · DeepSeek-V4.1-Flash-1214）',
    '使用一体化 `computer_use` 工具执行本机桌面自动化（先 `observe` / `find_window` / `screenshot` 观测，再用 `batch` 合并多步交互）。',
    visionLine,
    '优先通过 `batch` 连招减少往返（单次最多 10 步，自动传递 stateId 并在末尾返回最新截图）；涉及不可逆或高风险操作前确认窗口焦点正确。',
  ].join('\n')
}

export async function runLocalInstance(
  instance: AgentInstance,
  def: AgentDefinition,
  task: string,
  workContext: string,
  signal: AbortSignal,
  callbacks: LocalRunCallbacks,
  options?: LocalRunOptions,
): Promise<LocalRunOutcome> {
  const settings = await loadSettings()
  const provider = resolveActiveProvider(settings)
  const isLocalEndpoint = /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/i.test(provider.baseUrl)
  if (!provider.apiKey && !isLocalEndpoint) {
    throw new Error('未配置 API Key，请前往设置填写模型密钥')
  }

  const rolePreset: AgentRolePreset = options?.rolePreset ?? instance.rolePreset ?? 'general'
  const mode: AgentMode = def.mode ?? 'office'
  const cuMode = resolveComputerUseMode(def)

  // 审批策略智能继承：
  // 1. 优先继承主对话/全局更宽松的审批等级（例如主对话已开「完全访问 yolo」或「自动审批 safe」时，子 Agent 自动放行不再反复弹窗）
  // 2. 兼容旧版 agents.json（无 approvalPolicy 字段的旧定义默认按 safe 放行常规读写与构建测试，仅拦破坏性操作）
  const POLICY_RANK: Record<'ask' | 'safe' | 'yolo', number> = { ask: 0, safe: 1, yolo: 2 }
  const defPolicy: 'ask' | 'safe' | 'yolo' = def.approvalPolicy
    ? resolveApprovalPolicy(def)
    : (def.autoApprove ? 'yolo' : 'safe')
  const globalPolicy: 'ask' | 'safe' | 'yolo' = (settings.yoloMode || settings.defaultAutoModeLevel === 'yolo')
    ? 'yolo'
    : settings.defaultAutoModeLevel === 'safe'
      ? 'safe'
      : 'ask'
  const approvalPolicy: 'ask' | 'safe' | 'yolo' =
    POLICY_RANK[globalPolicy] >= POLICY_RANK[defPolicy] ? globalPolicy : defPolicy

  const isBuiltInDeepSeek = !settings.activeProviderId || settings.activeProviderId === 'deepseek'

  // Swarm v3 角色智能配脑：
  // - critic（异构红队裁判）在内置 DeepSeek 下强制使用 V4-Pro (max)，消除同源盲区
  // - explorer / worker / 桌面操控角色在内置 DeepSeek 下默认使用 V4.1-Flash
  const resolvedModel: ModelId = (
    def.model?.trim()
    || (isBuiltInDeepSeek && rolePreset === 'critic' ? DS_MODEL_PRO : undefined)
    || (isBuiltInDeepSeek && (cuMode !== 'none' || rolePreset === 'explorer' || rolePreset === 'worker') ? DS_MODEL_FLASH : undefined)
    || settings.model
    || DS_MODEL_FLASH
  ) as ModelId
  const reasoningEffort = def.reasoningEffort
    ?? (rolePreset === 'critic' || rolePreset === 'worker' ? 'max' : (cuMode !== 'none' ? 'high' : (settings.reasoningEffort ?? 'high')))
  const nativeVision = isNativeMultimodalModel(resolvedModel)

  instance.model = resolvedModel
  instance.mode = mode
  instance.computerUseMode = cuMode
  instance.rolePreset = rolePreset
  callbacks.onProgress()

  // 加载模式工具域 + 桌面操控必备模块
  await ensureModeToolsLoaded(mode)
  const extraGroups: string[] = []
  if (cuMode === 'wsl') extraGroups.push('agent_workspace')
  if (cuMode === 'local') extraGroups.push('computer_use')
  if (extraGroups.length > 0) await ensureModuleGroupsLoaded(extraGroups)

  // WSL 隔离桌面按需自动冷启动（无人值守 100% 可用）
  if (cuMode === 'wsl') {
    const { agentWorkspaceManager } = await import('../tools/AgentWorkspace/AgentWorkspaceManager')
    if (!agentWorkspaceManager.getState().running) {
      callbacks.onActivity('🚀 正在自动启动 WSL 隔离桌面…')
      const started = await agentWorkspaceManager.start()
      if (!started.running) {
        throw new Error(`WSL 隔离桌面自动启动失败：${started.error || '请检查 WSL 环境'}`)
      }
    }
  }

  // 汇总工具清单（剔除防递归工具与旧版冗余散工具；explorer/critic 强制只读安全子集）
  const baseNames = new Set<string>(modeToolNames[mode] ?? modeToolNames.office ?? [])
  if (cuMode === 'wsl') baseNames.add('wsl_desktop')
  if (cuMode === 'local') baseNames.add('computer_use')
  baseNames.delete('agent_expert')
  baseNames.delete('background_agent')

  const filteredNames = (rolePreset === 'explorer' || rolePreset === 'critic')
    ? [...baseNames].filter((n) => READ_ONLY_SWARM_TOOLS.has(n))
    : [...baseNames]

  const toolDefs = toolRegistry.getByNames(filteredNames).map((t) => t.definition)

  // 彻底废除全局 configureAgentLoop 写操作，避免 12 路并行子 Agent 互相覆盖配置（全部通过 sessionOverrides 隔离传递）
  if (def.workspacePath?.trim()) {
    addAllowedWriteRoots([def.workspacePath.trim()])
  }

  const systemPrompt = [
    `你是「${def.name}」— ${def.description}`,
    def.systemPrompt ? `职责与工作方式：\n${def.systemPrompt}` : '',
    def.workspacePath ? `当前工作目录：${def.workspacePath}` : '',
    buildComputerUseGuide(cuMode, nativeVision),
    '工作要求：独立高质量完成任务；遇到只读查询或独立检查项时尽量在同一轮并行调用工具提速；最终输出清晰、结构化的完成汇报。',
    workContext,
  ].filter(Boolean).join('\n\n')

  const autoModeLevel = approvalPolicy === 'yolo' ? 'yolo' : approvalPolicy === 'safe' ? 'safe' : 'off'
  const toolContext: ToolContext = {
    apiKey: provider.apiKey,
    baseUrl: provider.baseUrl,
    sendReasoningParams: provider.capabilities.sendReasoningParams,
    model: resolvedModel,
    reasoningEffort,
    subAgentModel: settings.subAgentModel ?? (provider.isDeepSeek ? 'deepseek-flash' : resolvedModel),
    subAgentMaxTokens: 393216,
    subAgentTemperature: settings.subAgentTemperature ?? 0.7,
    subAgentTimeout: Math.max(120, settings.subAgentTimeout ?? 180),
    subAgentReasoningEffort: settings.subAgentReasoningEffort ?? 'max',
    terminalTimeout: settings.terminalTimeout ?? 90,
    codeExecTimeout: settings.codeExecTimeout ?? 90,
    terminalOutputLimit: settings.terminalOutputLimit ?? 50000,
    browserHeadless: settings.browserHeadless ?? true,
    browserIdleTimeout: settings.browserIdleTimeout ?? 5,
    browserViewportWidth: settings.browserViewportWidth ?? 1440,
    browserViewportHeight: settings.browserViewportHeight ?? 900,
    defaultSearchEngine: settings.defaultSearchEngine ?? 'bing',
    searchResultsCount: settings.searchResultsCount ?? 5,
    webFetchMaxLength: settings.webFetchMaxLength ?? 6000,
    webCacheEnabled: settings.webCacheEnabled ?? true,
    webCacheMaxSizeMB: settings.webCacheMaxSizeMB ?? 100,
    helperCommandTimeout: settings.helperCommandTimeout ?? 30,
    mcpConnectTimeout: settings.mcpConnectTimeout ?? 30,
    visionApiKey: settings.visionApiKey ?? '',
    visionBaseUrl: settings.visionBaseUrl ?? 'https://api.agnes-ai.cn/v1',
    visionModel: settings.visionModel ?? 'agnes-2.5-flash',
    mode,
    autoModeLevel,
    requestConfirmation: approvalPolicy === 'yolo' ? undefined : callbacks.onApprovalRequest,
  }

  let content = ''
  let reasoning = ''
  let streamError: string | undefined
  const toolCalls: LocalRunOutcome['toolCalls'] = []
  const usage = { prompt: 0, completion: 0, total: 0 }
  const budgetController = new AbortController()
  const onParentAbort = (): void => budgetController.abort()
  signal.addEventListener('abort', onParentAbort, { once: true })

  const initialMessages: ApiMessage[] = options?.priorMessages && options.priorMessages.length > 0
    ? [
        { role: 'system', content: systemPrompt },
        ...options.priorMessages.filter((m) => m.role !== 'system'),
        { role: 'user', content: task },
      ]
    : [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: task },
      ]

  const request: ChatRequest = {
    mode,
    model: resolvedModel,
    thinkingMode: reasoningEffort !== 'off',
    reasoningEffort,
    temperature: settings.temperature ?? 0.7,
    maxTokens: settings.maxTokens || 32768,
    messages: initialMessages,
    tools: toolDefs,
    sessionId: instance.conversationId,
    autoModeLevel,
    // 桌面操控与编码工人自动开启长任务分段续跑
    longTask: cuMode !== 'none' || rolePreset === 'worker',
  }

  try {
    await agentLoop(
      provider.apiKey,
      provider.baseUrl,
      request,
      {
        signal: budgetController.signal,
        autoModeLevel,
        requestConfirmation: approvalPolicy === 'yolo' ? undefined : callbacks.onApprovalRequest,
        onChunk: (chunk: StreamChunk) => {
          if (chunk.content) content += chunk.content
          if (chunk.reasoningContent) reasoning += chunk.reasoningContent
          if (chunk.usage) {
            usage.prompt += chunk.usage.promptTokens
            usage.completion += chunk.usage.completionTokens
            usage.total += chunk.usage.totalTokens
            instance.tokens = { ...usage }
            callbacks.onProgress()
            if (def.maxTokensBudget && def.maxTokensBudget > 0 && usage.total >= def.maxTokensBudget) {
              callbacks.onActivity(`⚠️ 已达 Token 预算上限（${def.maxTokensBudget.toLocaleString()}），正在收尾`)
              budgetController.abort()
            }
          }
          if (chunk.toolCall) {
            const argPreview = typeof chunk.toolCall.arguments === 'string'
              ? chunk.toolCall.arguments
              : JSON.stringify(chunk.toolCall.arguments) ?? ''
            callbacks.onActivity(`▶ ${chunk.toolCall.name} ${argPreview.slice(0, 64)}`)
            toolCalls.push({
              name: chunk.toolCall.name,
              status: 'calling',
              args: argPreview.slice(0, 2000),
              toolCallId: chunk.toolCall.id,
            })
          }
          if (chunk.toolResult) {
            const statusMark = chunk.toolResult.success ? '✓' : '✗'
            callbacks.onActivity(`${statusMark} ${chunk.toolResult.toolName}`)
            const target = [...toolCalls].reverse().find((t) =>
              (chunk.toolResult?.toolCallId && t.toolCallId === chunk.toolResult?.toolCallId)
              || (!chunk.toolResult?.toolCallId && t.name === chunk.toolResult?.toolName && t.status === 'calling'),
            )
            const resText = (chunk.toolResult.success ? chunk.toolResult.content : chunk.toolResult.error || chunk.toolResult.content)?.slice(0, 2000)
            if (target) {
              target.status = 'done'
              target.result = resText
            } else {
              toolCalls.push({
                name: chunk.toolResult.toolName,
                status: 'done',
                result: resText,
                toolCallId: chunk.toolResult.toolCallId,
              })
            }
          }
          if (chunk.done && chunk.error) {
            streamError = chunk.error
          }
        },
      },
      toolContext,
      instance.conversationId,
      {
        contextWindow: provider.contextWindow,
        capabilities: { ...provider.capabilities },
        maxToolRounds: cuMode !== 'none' ? 40 : (settings.maxToolRounds ?? 30),
        planningEnabled: false,
        consumeSteeringMessages: callbacks.consumeSteeringMessages,
      },
    )
  } finally {
    signal.removeEventListener('abort', onParentAbort)
  }

  return {
    content: content.trim() || (streamError ? '' : '(任务已完成，无额外正文输出)'),
    reasoning: reasoning.trim(),
    toolCalls,
    usage,
    error: streamError,
  }
}
