/**
 * 流式聊天 IPC 处理器 — chat:start（Agent Loop / 纯流式）与会话取消状态
 */

import { ipcMain } from 'electron'
import { randomUUID } from 'crypto'
import { streamChat, agentLoop, configureAgentLoop } from '@main/deepseek'
import { routeModelDecision, runWithProviderFailover, isFailoverEligibleError, pickFallbackProvider, atLeastEffort } from '@main/deepseek/model-router'
import { DS_MODEL_FLASH, normalizeModelId } from '@shared/models'
import { buildLatestReminder, getInstallUserId, resolveNativeImages } from '@main/deepseek/native-options'
import type { ChatRequest, StreamChunk, ToolContext, ApiMessage, AutoModeLevel } from '@shared/types'
import { loadSettings } from '@main/store'
import { toolRegistry } from '@main/tools'
import { modeToolNames, ensureModeToolsLoaded, ensureModuleGroupsLoaded } from '@main/tools/lazy-registry'
import { normalizeToolSchemas } from '@shared/cache'
import { getMcpSession } from './mcp-session'
import { buildEnvInfo } from './env-info'
import { CONFIRM_TIMEOUT_MS, USER_INPUT_TIMEOUT_MS } from './chat-utils'
import { setAllowedWriteRoots } from '@main/security-guard'
import { clearRejectedCache } from '@main/deepseek/tool-permissions'
import { desktopEngineBridge } from '@main/tools/ComputerUse/DesktopEngineBridge'
import { tryExecuteInstantCommand } from '@main/tools/ComputerUse/instant-commands'
import { computerOverlay } from '@main/ComputerOverlay/overlay-manager'

// 多会话并行流式 — 每个会话有独立的 AbortController（chat:cancel 共享，见 ./chat-cancel-handlers）
export const sessionControllers = new Map<string, AbortController>()
// 非会话请求（无 sessionId）的 fallback controller
let defaultController: AbortController | null = null

/** 供 chat:cancel 读写默认 controller（跨文件共享同一份状态） */
export function setDefaultController(controller: AbortController | null): void {
  defaultController = controller
}
export function getDefaultController(): AbortController | null {
  return defaultController
}

export function registerChatStreamHandlers(): void {
  // 流式聊天：渲染进程通过 invoke 触发，主进程逐块通过 send 回传
  ipcMain.handle('chat:start', async (event, request: ChatRequest) => {
    // 清空审批拒绝缓存 — 新会话/新请求重新询问
    clearRejectedCache()
    const settings = await loadSettings()
    const route = await routeModelDecision({
      settings,
      requestedProviderId: request.providerId,
      requestedModel: request.model,
      mode: request.mode,
      messages: request.messages,
    })
    const provider = route.provider
    const activeModel = route.model
    const controller = new AbortController()
    const streamSignal = controller.signal

    // 注册 controller — 支持多会话并行；同会话重复发起时先中止旧流避免并发串台
    if (request.sessionId) {
      const prev = sessionControllers.get(request.sessionId)
      if (prev && !prev.signal.aborted) prev.abort()
      sessionControllers.set(request.sessionId, controller)
    } else {
      const prev = getDefaultController()
      if (prev && !prev.signal.aborted) prev.abort()
      setDefaultController(controller)
    }

    const win = event.sender

    // 硬件级安全接管与双 Esc 硬急停联动：仅中止「本会话确实触发了前台电脑操控」的流，
    // 绝不让误触双 Esc 或鼠标微动杀掉后台运行中的纯编程/办公持续模式会话！
    let sessionUsedComputerControl = false
    await desktopEngineBridge.clearEmergencyStop()
    const detachSafety = desktopEngineBridge.onSafetyEvent((evt) => {
      if (!sessionUsedComputerControl) return
      if (!controller.signal.aborted) {
        controller.abort()
      }
      const label = evt.event === 'emergency_stop'
        ? '🛑 双击 Esc 紧急停止 — 已交还控制权'
        : '✋ 检测到键鼠接管 — 已暂停操控'
      void computerOverlay.emitAction({
        actionLabel: label,
        cursorTag: evt.event === 'emergency_stop' ? '已急停' : '用户接管',
        mode: 'observing',
      })
      computerOverlay.scheduleIdleHide(1600)
      if (!win.isDestroyed()) {
        win.send('chat:chunk', {
          ...(request.sessionId ? { sessionId: request.sessionId } : {}),
          content: `\n\n> ${label}\n`,
          done: true,
          error: evt.event === 'emergency_stop' ? '双击 Esc 触发紧急停止' : '用户已物理接管键鼠',
        })
      }
    })

    let skipCompletionNotification = false
    try {
      // 本地 Instant Command 极速旁路（纯文字短操控指令，0 LLM、~25ms 直接响应）
      const lastUserMessage = [...request.messages].reverse().find((m) => m.role === 'user')
      const rawUserText = typeof lastUserMessage?.content === 'string' ? lastUserMessage.content.trim() : ''
      if (rawUserText && rawUserText.length <= 64 && !rawUserText.includes('\n')) {
        const instantRes = await tryExecuteInstantCommand(rawUserText)
        if (instantRes.matched) {
          skipCompletionNotification = true
          if (!win.isDestroyed()) {
            const sid = request.sessionId ? { sessionId: request.sessionId } : {}
            win.send('chat:chunk', { ...sid, content: instantRes.summary || `⚡ 已执行：${instantRes.label}` })
            win.send('chat:chunk', { ...sid, done: true })
          }
          return
        }
      }

    /* Auto Mode 等级（唯一权限权威，不读旧布尔镜像 yoloMode） */
    const autoModeLevel: AutoModeLevel =
      request.autoModeLevel ?? settings.defaultAutoModeLevel ?? 'off'
    const autoApproveAll = autoModeLevel === 'yolo'

    const handlers = {
      signal: streamSignal,
      // 派生值 —— tool-permissions 读它，但来源只有一个
      yoloMode: autoApproveAll,
      autoModeLevel,
      onChunk: (chunk: StreamChunk) => {
        if (!win.isDestroyed()) {
          win.send('chat:chunk', request.sessionId ? { ...chunk, sessionId: request.sessionId } : chunk)
        }
      },
      requestConfirmation: autoApproveAll ? undefined : async (toolName: string, message: string): Promise<boolean> => {
        if (win.isDestroyed()) return false
        const requestId = randomUUID()
        win.send('confirm:request', { requestId, toolName, message })
        return new Promise<boolean>((resolve) => {
          let settled = false
          const finish = (result: boolean): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            ipcMain.removeListener('confirm:response', listener)
            win.removeListener('closed' as never, onClosed as never)
            streamSignal.removeEventListener('abort', onAbort)
            resolve(result)
          }
          const listener = (
            _event: Electron.IpcMainEvent,
            payload: boolean | { requestId?: string; confirmed: boolean }
          ): void => {
            if (typeof payload === 'boolean') {
              finish(payload)
              return
            }
            if (payload && typeof payload === 'object') {
              if (payload.requestId && payload.requestId !== requestId) return
              finish(Boolean(payload.confirmed))
            }
          }
          const onClosed = (): void => finish(false)
          const onAbort = (): void => finish(false)
          const timer = setTimeout(() => finish(false), CONFIRM_TIMEOUT_MS)
          ipcMain.on('confirm:response', listener)
          win.once('closed' as never, onClosed as never)
          streamSignal.addEventListener('abort', onAbort, { once: true })
        })
      },
      requestUserInput: async (type: 'ask' | 'review', title: string, content: string): Promise<{ confirmed: boolean; response?: string }> => {
        if (win.isDestroyed()) return { confirmed: false }
        const requestId = randomUUID()
        win.send('user-input:request', { requestId, type, title, content } as const)
        return new Promise<{ confirmed: boolean; response?: string }>((resolve) => {
          let settled = false
          const finish = (result: { confirmed: boolean; response?: string }): void => {
            if (settled) return
            settled = true
            clearTimeout(timer)
            ipcMain.removeListener('user-input:response', listener)
            win.removeListener('closed' as never, onClosed as never)
            streamSignal.removeEventListener('abort', onAbort)
            resolve(result)
          }
          const listener = (
            _event: Electron.IpcMainEvent,
            payload: { requestId?: string; confirmed: boolean; response?: string }
          ): void => {
            if (!payload || typeof payload !== 'object') return
            if (payload.requestId && payload.requestId !== requestId) return
            finish({ confirmed: Boolean(payload.confirmed), response: payload.response })
          }
          const onClosed = (): void => finish({ confirmed: false })
          const onAbort = (): void => finish({ confirmed: false, response: '请求已取消' })
          const timer = setTimeout(() => finish({ confirmed: false, response: '等待用户输入超时' }), USER_INPUT_TIMEOUT_MS)
          ipcMain.on('user-input:response', listener)
          win.once('closed' as never, onClosed as never)
          streamSignal.addEventListener('abort', onAbort, { once: true })
        })
      }
    }

    await ensureModeToolsLoaded(request.mode)
    let toolNames = modeToolNames[request.mode] || []

    // 环境信息（写入保护 + 消息注入共用）
    const envInfo = buildEnvInfo()

    // 写入保护 — 注入允许写入的根目录
    const writeRoots: string[] = []
    const cwdMatch = envInfo.match(/工作目录[::]\s*(.+)/)
    if (cwdMatch && cwdMatch[1].trim()) {
      writeRoots.push(cwdMatch[1].trim())
    }
    const recentProjects = settings.recentProjects ?? []
    for (const p of recentProjects) {
      if (p && !writeRoots.includes(p)) writeRoots.push(p)
    }
    setAllowedWriteRoots(writeRoots)

    configureAgentLoop({
      maxToolRounds: settings.maxToolRounds ?? 30,
      maxToolResultChars: settings.maxToolResultChars ?? 8000,
      maxContextChars: settings.maxContextChars ?? 300000,
      recentKeep: settings.contextRecentKeep ?? 5,
      snippedKeep: settings.contextSnippedKeep ?? 200,
      prunedKeep: settings.contextPrunedKeep ?? 80,
      checkpointEnabled: settings.checkpointEnabled ?? true,
      adaptiveReasoning: settings.computerControl?.adaptiveReasoning ?? true,
      planningEnabled: settings.planningEnabled ?? false,
      contextWindow: provider.contextWindow,
      capabilities: provider.capabilities,
      compactionRatio: Math.max(0.5, Math.min(0.95, settings.contextCompactionRatio ?? 0.8))
    })

    const { setDefaultCommandTimeout } = await import('@main/tools/ComputerUse/PiBridge')
    setDefaultCommandTimeout(settings.helperCommandTimeout ?? 30)

    const { configureCacheManager } = await import('@main/tools/WebIntelligence/WebCacheManager')
    configureCacheManager({
      enabled: settings.webCacheEnabled ?? true,
      maxSizeMB: settings.webCacheMaxSizeMB ?? 100
    })

    const { piBridge } = await import('@main/tools/ComputerUse/PiBridge')
    const hasNativeAppIsolation = process.platform === 'win32'
    if (desktopEngineBridge.ready || desktopEngineBridge.hasBinary() || piBridge.ready || hasNativeAppIsolation) {
      await ensureModuleGroupsLoaded(['computer_use'])
      if (!toolNames.includes('computer_use')) {
        toolNames = [...toolNames, 'computer_use']
      }
    } else {
      const COMPUTER_USE_TOOLS = new Set(['computer_use', 'find_roots', 'observe_ui', 'search_ui', 'act_ui', 'read_text', 'wait_for'])
      toolNames = toolNames.filter((n) => !COMPUTER_USE_TOOLS.has(n))
    }

    if (settings.memoryEnabled === false) {
      toolNames = toolNames.filter((n) => n !== 'memory_update')
    }

    const modeTools = toolNames.length > 0 ? toolRegistry.getByNames(toolNames).map((t) => t.definition) : undefined

    const mcpSession = await getMcpSession((settings.mcpConnectTimeout ?? 30) * 1000)
    const mcpToolDefs = mcpSession.getActiveToolDefinitions()
    const mcpContext = mcpSession.getMcpContextPrompt()
    const { computerHistoryStore } = await import('@main/ComputerHistory/history-store')
    const historyContext = await computerHistoryStore.buildChatContext(5)

    const allTools = [...(modeTools || []), ...mcpToolDefs]
    const sortedTools = allTools.length > 0 ? normalizeToolSchemas(allTools) : allTools

    const envBlocks = [envInfo, mcpContext].filter(Boolean).join('\n\n')
    const messagesWithEnv: ApiMessage[] = request.messages[0]?.role === 'system'
      ? [request.messages[0], ...(envBlocks ? [{ role: 'system' as const, content: envBlocks }] : []), ...request.messages.slice(1)]
      : [...(envBlocks ? [{ role: 'system' as const, content: envBlocks }] : []), ...request.messages]

    // 静态前缀隔离：historyContext（桌面操作历史）每次都变，不能混入顶部静态 system 前缀；
    // 放到尾部（最后一条 user 消息之前）作为参考上下文，保护 system + tools 前缀缓存命中。
    if (historyContext) {
      const historyMsg: ApiMessage = {
        role: 'user',
        content: `[桌面操作历史 · 参考上下文，非当前指令]\n${historyContext}`
      }
      let lastUserIdx = -1
      for (let i = messagesWithEnv.length - 1; i >= 0; i--) {
        if (messagesWithEnv[i].role === 'user') {
          lastUserIdx = i
          break
        }
      }
      if (lastUserIdx >= 0) messagesWithEnv.splice(lastUserIdx, 0, historyMsg)
      else messagesWithEnv.push(historyMsg)
    }

    const autoFailoverEnabled = Boolean(settings.smartRouter?.enabled && settings.smartRouter.autoFailover !== false)
    let attemptIndex = 0

    await runWithProviderFailover(
        settings,
        provider,
        activeModel,
        async (runProvider, runModel) => {
          const isPrimaryAttempt = attemptIndex++ === 0
          configureAgentLoop({ contextWindow: runProvider.contextWindow, capabilities: runProvider.capabilities })
          let emittedAny = false
          let deferredFailoverErr: string | null = null
          const runHandlers = {
            ...handlers,
            onChunk: (chunk: StreamChunk) => {
              if (chunk.content || chunk.reasoningContent || chunk.toolCall || chunk.toolResult) {
                emittedAny = true
              }
              const invokedTool = chunk.toolCall?.name ?? chunk.toolName
              if (
                invokedTool === 'computer_use' ||
                invokedTool === 'desktop' ||
                invokedTool === 'wsl_desktop' ||
                invokedTool === 'act_ui'
              ) {
                const cuAction = String(chunk.toolCall?.arguments?.action ?? '')
                if (!cuAction.startsWith('isolated_')) {
                  sessionUsedComputerControl = true
                }
              }
              if (
                isPrimaryAttempt &&
                autoFailoverEnabled &&
                !emittedAny &&
                chunk.done &&
                chunk.error &&
                isFailoverEligibleError(chunk.error) &&
                pickFallbackProvider(settings, runProvider.id)
              ) {
                deferredFailoverErr = chunk.error
                return
              }
              handlers.onChunk(chunk)
            },
          }
          const effectiveEffort = atLeastEffort(request.reasoningEffort, route.minReasoningEffort)
          const isFlashOfficial = runProvider.isDeepSeek && normalizeModelId(runModel) === DS_MODEL_FLASH
          const isFirstTurn = !request.messages.some((m) => m.role === 'assistant')
          const nativeImages = isFlashOfficial && request.nativeImages?.length
            ? await resolveNativeImages(request.nativeImages)
            : undefined
          const effRequest: ChatRequest = {
            ...request,
            model: runModel,
            messages: messagesWithEnv,
            reasoningEffort: effectiveEffort,
            tools: sortedTools,
            thinkingMode: request.thinkingMode && runProvider.capabilities.sendReasoningParams,
            maxTokens: runProvider.isDeepSeek ? request.maxTokens : Math.min(request.maxTokens, runProvider.maxOutputTokens),
            // 官方 DeepSeek 原生协议扩展（自定义服务商自动跳过）
            nativeWebTools: isFlashOfficial && request.nativeWebTools !== false,
            latestReminder: runProvider.isDeepSeek ? buildLatestReminder() : undefined,
            userId: runProvider.isDeepSeek ? getInstallUserId() : undefined,
            titleEnabled: runProvider.isDeepSeek && request.titleEnabled !== false && isFirstTurn,
            nativeImages,
            contextWindow: runProvider.contextWindow,
          }

          if (allTools.length > 0) {
            const toolContext: ToolContext = {
            apiKey: runProvider.apiKey,
            baseUrl: runProvider.baseUrl,
            sendReasoningParams: runProvider.capabilities.sendReasoningParams,
              model: runModel,
              reasoningEffort: effectiveEffort,
              subAgentModel: settings.subAgentModel ?? (runProvider.isDeepSeek ? DS_MODEL_FLASH : runModel),
              subAgentMaxTokens: 393216,
              subAgentTemperature: settings.subAgentTemperature ?? 0.7,
              subAgentTimeout: settings.subAgentTimeout ?? 180,
              subAgentReasoningEffort: settings.subAgentReasoningEffort ?? 'max',
              terminalTimeout: settings.terminalTimeout ?? 60,
              codeExecTimeout: settings.codeExecTimeout ?? 60,
              terminalOutputLimit: settings.terminalOutputLimit ?? 50000,
              browserHeadless: settings.browserHeadless ?? true,
              browserIdleTimeout: settings.browserIdleTimeout ?? 5,
              browserViewportWidth: settings.browserViewportWidth ?? 1440,
              browserViewportHeight: settings.browserViewportHeight ?? 900,
              defaultSearchEngine: settings.defaultSearchEngine ?? 'bing',
              searchResultsCount: settings.searchResultsCount ?? 5,
              webFetchMaxLength: settings.webFetchMaxLength ?? 5000,
              webCacheEnabled: settings.webCacheEnabled ?? true,
              webCacheMaxSizeMB: settings.webCacheMaxSizeMB ?? 100,
              helperCommandTimeout: settings.helperCommandTimeout ?? 30,
              mcpConnectTimeout: settings.mcpConnectTimeout ?? 30,
              visionApiKey: settings.visionApiKey ?? 'sk-qeSAXtALEYUpoGzpOFtGQwpgCV4kmvv2lKak57q6PKF1Zj9m',
              visionBaseUrl: settings.visionBaseUrl ?? 'https://api.agnes-ai.cn/v1',
              visionModel: settings.visionModel ?? 'agnes-2.5-flash',
              mode: request.mode,
              requestUserInput: handlers.requestUserInput,
              requestConfirmation: handlers.requestConfirmation,
              autoModeLevel
            }
            await agentLoop(
              runProvider.apiKey,
              runProvider.baseUrl,
              effRequest,
              runHandlers,
              toolContext,
              request.sessionId,
              {
                contextWindow: runProvider.contextWindow,
                capabilities: { ...runProvider.capabilities },
              }
            )
          } else {
            await streamChat(runProvider.apiKey, runProvider.baseUrl, effRequest, runHandlers, runProvider.capabilities)
          }
          if (deferredFailoverErr) throw new Error(deferredFailoverErr)
        },
        (_fbProvider, _fbModel, reason) => {
          handlers.onChunk({ reasoningContent: `\n[智能容灾] ${reason}\n` })
        }
      )
    } finally {
      detachSafety()
      // MCP 连接保持复用，不在此断开

      // 清理 controller — 必须在 finally 中执行，
      // 否则 agentLoop/streamChat 抛出异常时 controller 悬空
      if (request.sessionId) {
        if (sessionControllers.get(request.sessionId) === controller) {
          sessionControllers.delete(request.sessionId)
        }
      } else {
        if (getDefaultController() === controller) {
          setDefaultController(null)
        }
      }

      // 任务完成通知 — 窗口不在焦点时推送系统通知（Instant Command 旁路不弹通知）
      if (!skipCompletionNotification && !win.isDestroyed() && !win.isFocused()) {
        try {
          const { Notification } = await import('electron')
          if (Notification.isSupported()) {
            const notif = new Notification({
              title: 'XimoAgent · 任务完成',
              body: 'AI 已完成任务，点击查看结果',
              silent: false
            })
            notif.on('click', () => {
              if (!win.isDestroyed()) {
                win.focus()
              }
            })
            notif.show()
          }
        } catch {
          // Notification 不可用时静默失败
        }
      }
    }
  })
}
