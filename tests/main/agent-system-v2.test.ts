import { describe, it, expect, vi, beforeEach } from 'vitest'
import { tmpdir } from 'os'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: class { static isSupported = () => false; on() {}; show() {} },
  ipcMain: { handle: vi.fn(), on: vi.fn() },
  safeStorage: { isEncryptionAvailable: () => false },
}))

import {
  seedDefinitions,
  COMPUTER_USE_AGENT_ID,
  resolveApprovalPolicy,
  resolveComputerUseMode,
  resolveExecutionTarget,
  type AgentInstance,
} from '../../src/shared/agent-definition'
import { DS_MODEL_FLASH } from '../../src/shared/models'
import { verifyWebhookRequest } from '../../src/main/AgentSystem/webhook-auth'
import { DesktopBusTool } from '../../src/host/tools/desktop-tool'
import {
  evaluate,
  extractSubject,
  OFFICE_DEFAULT_CONFIG,
  CODING_DEFAULT_CONFIG,
  SAFE_CONFIG,
} from '../../src/main/Permission'
import type { DesktopBus } from '../../src/host/desktop/bus'
import type { ToolContext } from '../../src/shared/types'

describe('Agent System v2 — Schema & Compatibility', () => {
  it('seeds built-in DeepSeek-V4.1-Flash-1214 Computer Use expert', () => {
    const defs = seedDefinitions()
    const cuDef = defs.find((d) => d.id === COMPUTER_USE_AGENT_ID)
    expect(cuDef).toBeDefined()
    expect(cuDef?.model).toBe(DS_MODEL_FLASH)
    expect(resolveComputerUseMode(cuDef!)).toBe('local')
    expect(resolveApprovalPolicy(cuDef!)).toBe('safe')
    expect(resolveExecutionTarget(cuDef!)).toBe('local')
  })

  it('keeps backward compatibility with legacy useDesktop/autoApprove flags', () => {
    const legacy = { useDesktop: true, autoApprove: true }
    expect(resolveComputerUseMode(legacy)).toBe('wsl')
    expect(resolveApprovalPolicy(legacy)).toBe('yolo')
    expect(resolveExecutionTarget({ computerUseMode: 'remote' })).toBe('remote-host')
  })
})

describe('Agent System v2 — Webhook Auth & CSRF Protection', () => {
  const token = 'ximo_wh_0123456789abcdef0123456789abcdef'

  it('rejects non-JSON Content-Type (blocks browser no-cors CSRF)', () => {
    const res = verifyWebhookRequest({ 'content-type': 'text/plain', authorization: `Bearer ${token}` }, token)
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.status).toBe(415)
  })

  it('rejects missing or invalid Bearer token', () => {
    const missing = verifyWebhookRequest({ 'content-type': 'application/json' }, token)
    expect(missing.ok).toBe(false)
    if (!missing.ok) expect(missing.status).toBe(401)

    const wrong = verifyWebhookRequest({ 'content-type': 'application/json', authorization: 'Bearer wrong_token_value' }, token)
    expect(wrong.ok).toBe(false)
    if (!wrong.ok) expect(wrong.status).toBe(403)
  })

  it('accepts valid application/json + matching Bearer token', () => {
    const ok = verifyWebhookRequest(
      { 'content-type': 'application/json; charset=utf-8', authorization: `Bearer ${token}` },
      token,
    )
    expect(ok.ok).toBe(true)
  })
})

describe('Agent System v2 — DeepSeek-V4.1-Flash-1214 Remote Desktop Batch & Live Frame', () => {
  it('executes desktop batch sequentially, auto-captures trailing frame, and normalizes base64 for deepseek-flash', async () => {
    const calls: string[] = []
    const fakeBus = {
      enabled: true,
      dispatch: vi.fn(async (action: string) => {
        calls.push(action)
        if (action === 'screen.snapshot') {
          return { screenshot: 'iVBORw0KGgoAAAANSUhEUg==', savedPath: '/tmp/frame.png' }
        }
        return { ok: true }
      }),
    } as unknown as DesktopBus

    const tool = new DesktopBusTool(fakeBus)
    const flashCtx = { model: DS_MODEL_FLASH } as ToolContext
    const res = await tool.execute(
      {
        id: 'tc_batch_1',
        name: 'desktop',
        arguments: {
          action: 'batch',
          steps: [
            { action: 'window.op', op: 'activate', title: 'Firefox' },
            { action: 'mouse.click', x: 320, y: 120 },
            { action: 'type', text: 'deepseek' },
            { action: 'key', keys: 'Return' },
          ],
        },
      },
      undefined,
      undefined,
      flashCtx,
    )

    expect(res.success).toBe(true)
    expect(calls).toEqual(['window.op', 'mouse.click', 'type', 'key', 'screen.snapshot'])
    expect(res.screenshot).toBe('data:image/png;base64,iVBORw0KGgoAAAANSUhEUg==')
    expect(res.content).toContain('终态画面帧已直传')
  })

  it('stops batch immediately on failing step and preserves error', async () => {
    const fakeBus = {
      enabled: true,
      dispatch: vi.fn(async (action: string) => {
        if (action === 'mouse.click') throw new Error('目标窗口不可用')
        if (action === 'screen.snapshot') return { screenshot: 'data:image/png;base64,AAA=' }
        return { ok: true }
      }),
    } as unknown as DesktopBus

    const tool = new DesktopBusTool(fakeBus)
    const res = await tool.execute(
      {
        id: 'tc_batch_err',
        name: 'desktop',
        arguments: {
          action: 'batch',
          steps: [
            { action: 'mouse.click', x: 10, y: 10 },
            { action: 'type', text: 'should not run' },
          ],
        },
      },
      undefined,
      undefined,
      { model: DS_MODEL_FLASH } as ToolContext,
    )

    expect(res.success).toBe(false)
    expect(res.error).toContain('目标窗口不可用')
    expect(res.metadata?.stepsExecuted).toBe(1)
  })
})

describe('Agent System v2 — Permission Matrix for Computer Use & Background Agent', () => {
  it('allows read-only computer_use, wsl_desktop batch, and background_agent across modes', () => {
    expect(evaluate(OFFICE_DEFAULT_CONFIG, 'wsl_desktop', extractSubject('wsl_desktop', { action: 'batch' }))).toBe('allow')
    expect(evaluate(CODING_DEFAULT_CONFIG, 'wsl_desktop', extractSubject('wsl_desktop', { action: 'batch' }))).toBe('allow')
    expect(evaluate(OFFICE_DEFAULT_CONFIG, 'computer_use', extractSubject('computer_use', { action: 'screenshot' }))).toBe('allow')
    expect(evaluate(OFFICE_DEFAULT_CONFIG, 'computer_use', extractSubject('computer_use', { action: 'click' }))).toBe('ask')
    expect(evaluate(SAFE_CONFIG, 'computer_use', extractSubject('computer_use', { action: 'batch' }))).toBe('allow')
    expect(evaluate(OFFICE_DEFAULT_CONFIG, 'background_agent', '')).toBe('allow')
    expect(evaluate(CODING_DEFAULT_CONFIG, 'background_agent', '')).toBe('allow')
  })
})

describe('Agent System v2 — TeamOrchestrator Blackboard Pipeline & Parallel', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
  })

  it('passes step 1 output into step 2 prompt via shared blackboard in pipeline mode', { timeout: 20_000 }, async () => {
    const { agentSystemStore } = await import('../../src/main/AgentSystemStore')
    const { teamOrchestrator } = await import('../../src/main/AgentSystem/TeamOrchestrator')

    const seenTasks: string[] = []
    let counter = 0
    vi.spyOn(agentSystemStore, 'listDefinitions').mockResolvedValue(seedDefinitions())
    vi.spyOn(agentSystemStore, 'startInstance').mockImplementation(async (draft) => {
      seenTasks.push(draft.task)
      counter++
      const ins: AgentInstance = {
        id: `ins_test_${counter}`,
        agentId: draft.agentId || 'agent_default_assistant',
        agentName: '测试角色',
        task: draft.task,
        conversationId: `conv_${counter}`,
        status: 'running',
        startedAt: Date.now(),
      }
      return { success: true, instance: ins }
    })
    vi.spyOn(agentSystemStore, 'waitForInstance').mockImplementation(async (id) => ({
      id,
      agentId: 'agent_default_assistant',
      agentName: '测试角色',
      task: 't',
      conversationId: 'c',
      status: 'completed',
      startedAt: Date.now(),
      finishedAt: Date.now(),
      resultPreview: id.endsWith('_1') ? '【调研结论】2026 年国产大模型全面原生多模态化' : '【最终报告】已完成整理',
    }))

    const res = await teamOrchestrator.startTeamRun(
      {
        title: '调研并撰写报告',
        strategy: 'pipeline',
        steps: [
          { agentId: 'agent_default_assistant', task: '调研行业趋势', outputKey: 'research' },
          { agentId: 'agent_default_assistant', task: '基于调研撰写报告', outputKey: 'report' },
        ],
      },
      true,
    )

    expect(res.success).toBe(true)
    expect(res.run?.status).toBe('completed')
    expect(res.run?.blackboard.research).toContain('2026 年国产大模型')
    expect(seenTasks[1]).toContain('上游共享黑板产物')
    expect(seenTasks[1]).toContain('2026 年国产大模型')
  })
})
