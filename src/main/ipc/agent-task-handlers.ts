/**
 * Agent 任务 IPC 处理器 — 定时任务、Agent 系统（定义 + 实例）、工作分摊
 */

import { ipcMain } from 'electron'
import type { ScheduleDraft } from '@shared/agent-schedule'
import type {
  AgentComputerUseMode,
  AgentDefinition,
  AgentExecutionTarget,
  AgentMode,
  AgentRolePreset,
} from '@shared/agent-definition'
import type { TeamRunDraft } from '@main/AgentSystem/TeamOrchestrator'

export function registerAgentTaskHandlers(): void {
  // ---------- Agent 定时任务 ----------
  ipcMain.handle('schedule:list', async () => {
    const { scheduleStore } = await import('@main/ScheduleStore')
    return { success: true, schedules: await scheduleStore.list() }
  })
  ipcMain.handle('schedule:create', async (_event, draft: ScheduleDraft) => {
    const { scheduleStore } = await import('@main/ScheduleStore')
    const schedule = await scheduleStore.create(draft)
    return schedule
      ? { success: true, schedule }
      : { success: false, message: '任务参数不完整：名称/指令/调度规则需填写完整' }
  })
  ipcMain.handle('schedule:update', async (_event, id: string, draft: ScheduleDraft) => {
    const { scheduleStore } = await import('@main/ScheduleStore')
    const schedule = await scheduleStore.update(id, draft)
    return schedule
      ? { success: true, schedule }
      : { success: false, message: '任务不存在或参数不完整' }
  })
  ipcMain.handle('schedule:delete', async (_event, id: string) => {
    const { scheduleStore } = await import('@main/ScheduleStore')
    await scheduleStore.remove(id)
    return { success: true }
  })
  ipcMain.handle('schedule:getPaused', async () => {
    const { scheduleStore } = await import('@main/ScheduleStore')
    return { paused: await scheduleStore.isPaused() }
  })
  ipcMain.handle('schedule:setPaused', async (_event, paused: boolean) => {
    const { scheduleStore } = await import('@main/ScheduleStore')
    await scheduleStore.setPaused(paused)
    return { success: true, paused }
  })

  // ---------- Agent 系统（定义 + 实例） ----------
  ipcMain.handle('agent-system:definitions:list', async () => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return { success: true, definitions: await agentSystemStore.listDefinitions() }
  })
  ipcMain.handle('agent-system:definitions:create', async (_event, draft: Omit<AgentDefinition, 'id'>) => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    const definition = await agentSystemStore.createDefinition(draft)
    return definition
      ? { success: true, definition }
      : { success: false, message: 'Agent 名称不能为空' }
  })
  ipcMain.handle('agent-system:definitions:update', async (_event, id: string, patch: Omit<AgentDefinition, 'id'>) => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    const definition = await agentSystemStore.updateDefinition(id, patch)
    return definition
      ? { success: true, definition }
      : { success: false, message: 'Agent 定义不存在或参数不完整' }
  })
  ipcMain.handle('agent-system:definitions:delete', async (_event, id: string) => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    await agentSystemStore.deleteDefinition(id)
    return { success: true }
  })
  ipcMain.handle('agent-system:instances:list', async () => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return { success: true, instances: await agentSystemStore.listInstances() }
  })
  ipcMain.handle('agent-system:instances:start', async (
    _event,
    draft: {
      agentId?: string
      task: string
      mode?: AgentMode
      workspacePath?: string
      executionTarget?: AgentExecutionTarget
      computerUseMode?: AgentComputerUseMode
      rolePreset?: AgentRolePreset
      roleName?: string
      customSystemPrompt?: string
      model?: string
      useWorktree?: boolean
    },
  ) => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return agentSystemStore.startInstance(draft)
  })
  ipcMain.handle('agent-system:instances:steer', async (_event, instanceId: string, message: string) => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return agentSystemStore.steerInstance(String(instanceId), String(message))
  })
  ipcMain.handle('agent-system:instances:resume', async (_event, instanceId: string, followUp: string) => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return agentSystemStore.resumeInstance(String(instanceId), String(followUp))
  })
  ipcMain.handle('agent-system:a2a:discover', async (_event, baseUrl: string) => {
    const { discoverA2aAgent } = await import('@main/AgentSystem/A2aClient')
    return discoverA2aAgent(String(baseUrl))
  })
  ipcMain.handle('agent-system:wide:list', async () => {
    const { wideSwarmEngine } = await import('@main/AgentSystem/WideSwarmEngine')
    return { success: true, runs: wideSwarmEngine.listRuns() }
  })
  ipcMain.handle('agent-system:wide:retry', async (_event, runId: string) => {
    const { wideSwarmEngine } = await import('@main/AgentSystem/WideSwarmEngine')
    return wideSwarmEngine.retryFailed(String(runId), false)
  })
  ipcMain.handle('agent-system:wide:stop', async (_event, runId: string) => {
    const { wideSwarmEngine } = await import('@main/AgentSystem/WideSwarmEngine')
    return wideSwarmEngine.stopRun(String(runId))
  })
  ipcMain.handle('agent-system:instances:stop', async (_event, id: string) => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return agentSystemStore.stopInstance(id)
  })
  ipcMain.handle('agent-system:instances:approve', async (_event, instanceId: string, reqId: string, allow: boolean, trustSession?: boolean) => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return agentSystemStore.respondApproval(String(instanceId), String(reqId), !!allow, !!trustSession)
  })
  ipcMain.handle('agent-system:instances:approveAll', async (_event, allow: boolean, trustAll?: boolean) => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return agentSystemStore.approveAllPending(!!allow, !!trustAll)
  })
  ipcMain.handle('agent-system:webhook:info', async () => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return agentSystemStore.getWebhookInfo()
  })
  ipcMain.handle('agent-system:webhook:rotate', async () => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return agentSystemStore.rotateWebhookToken()
  })
  ipcMain.handle('agent-system:team:start', async (_event, draft: TeamRunDraft) => {
    const { teamOrchestrator } = await import('@main/AgentSystem/TeamOrchestrator')
    return teamOrchestrator.startTeamRun(draft, false)
  })
  ipcMain.handle('agent-system:team:list', async () => {
    const { teamOrchestrator } = await import('@main/AgentSystem/TeamOrchestrator')
    return { success: true, runs: teamOrchestrator.listRuns() }
  })
  ipcMain.handle('agent-system:worktree:resolve', async (_event, instanceId: string, action: 'merge' | 'discard') => {
    const { agentSystemStore } = await import('@main/AgentSystemStore')
    return agentSystemStore.resolveWorktree(String(instanceId), action === 'merge' ? 'merge' : 'discard')
  })
  ipcMain.handle('agent-system:im:test', async (_event, cfg: { enabled: boolean; platform: 'feishu' | 'dingtalk' | 'wecom'; webhookUrl: string; secret?: string }) => {
    const { testImBridge } = await import('@main/AgentSystem/im-bridge')
    return testImBridge(cfg)
  })

  // ---------- 工作分摊（AssistWatcher — 感知用户电脑 → 弹窗征求 → 后台分摊） ----------
  ipcMain.handle('assist:get', async () => {
    const { assistWatcher } = await import('@main/AssistWatcher')
    return { enabled: assistWatcher.isEnabled(), lastCheckAt: assistWatcher.getLastCheckAt() }
  })
  ipcMain.handle('assist:set', async (_event, on: boolean) => {
    const { assistWatcher } = await import('@main/AssistWatcher')
    return assistWatcher.setEnabled(!!on)
  })
  ipcMain.handle('assist:respond', async (_event, proposalId: string, accepted: boolean) => {
    const { assistWatcher } = await import('@main/AssistWatcher')
    assistWatcher.respondProposal(String(proposalId), !!accepted)
    return { success: true }
  })
}
