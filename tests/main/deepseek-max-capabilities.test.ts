/**
 * DeepSeek V4 极限能力压榨 — 官方协议/能力路由/满血思考/异构红队 单测
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const testUserData = vi.hoisted(() => {
  const { mkdtempSync: mk } = require('fs') as typeof import('fs')
  const { join: j } = require('path') as typeof import('path')
  const { tmpdir: td } = require('os') as typeof import('os')
  return mk(j(td(), 'ximo-max-cap-test-'))
})

vi.mock('electron', () => ({
  app: {
    getPath: () => testUserData,
    getVersion: () => '1.5.2-test',
  },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: { isSupported: () => false },
}))

import {
  DEEPSEEK_CONTEXT_WINDOW,
  getDeepSeekContextWindow,
  refreshDeepSeekModelMetadata,
  resetDeepSeekModelMetadataForTests,
} from '../../src/main/deepseek/provider'
import {
  agentConfig,
  buildMidConversationInstruction,
  isLeadingOnlyModel,
} from '../../src/main/deepseek/context'
import {
  atLeastEffort,
  routeModelDecision,
} from '../../src/main/deepseek/model-router'
import {
  DEFAULT_PARALLEL_CONCURRENCY,
  runParallelToolBatch,
} from '../../src/main/deepseek/parallel-scheduler'
import {
  DS_MODEL_FLASH,
  DS_MODEL_PRO,
  normalizeModelId,
} from '../../src/shared/models'
import {
  buildLatestReminder,
  getInstallUserId,
  resolveNativeImages,
} from '../../src/main/deepseek/native-options'
import {
  buildRedTeamCorrectionMessage,
  isOfficialDeepSeekBaseUrl,
  runRedTeamStopAudit,
  runSupervisionCheck,
  selectSupervisionModel,
} from '../../src/main/deepseek/supervisor'
import { callDeepSeekStreamOnce } from '../../src/main/deepseek/api-stream-once'
import { DEFAULT_SETTINGS } from '../../src/shared/defaults'
import type { AppSettings, ToolCall } from '../../src/shared/types'

const origFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = origFetch
  vi.unstubAllGlobals()
  resetDeepSeekModelMetadataForTests()
})

function makeSettings(overrides: Partial<AppSettings> = {}): AppSettings {
  return {
    ...DEFAULT_SETTINGS,
    apiKey: 'sk-test',
    activeProviderId: 'deepseek',
    model: DS_MODEL_PRO,
    smartRouter: {
      enabled: true,
      preferFlashForRoutine: true,
      autoFailover: true,
      localPrivacyProviderId: undefined,
    },
    ...overrides,
  } as AppSettings
}

function makeReadCall(id: string): ToolCall {
  return { id, name: 'file_read', arguments: { filePath: `${id}.ts` } }
}

describe('1. 官方协议与精确窗口', () => {
  it('上下文窗口使用官方精确值 1,048,576，并支持 /models 动态刷新回退', async () => {
    expect(DEEPSEEK_CONTEXT_WINDOW).toBe(1_048_576)
    expect(getDeepSeekContextWindow()).toBe(1_048_576)

    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      data: [{ id: 'deepseek-flash', context_window: 2_000_000 }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })))

    const refreshed = await refreshDeepSeekModelMetadata('https://api.deepseek.com/v1', 'sk-test')
    expect(refreshed).toBe(2_000_000)
    expect(getDeepSeekContextWindow()).toBe(2_000_000)

    resetDeepSeekModelMetadataForTests()
    expect(getDeepSeekContextWindow()).toBe(1_048_576)
  })

  it('agentConfig 默认关闭 Phase-0 盲剪规划，上下文窗口为 1,048,576', () => {
    expect(agentConfig.planningEnabled).toBe(false)
    expect(agentConfig.contextWindow).toBe(1_048_576)
  })

  it('思维链回传 / Pro leading-only 中途指令适配', () => {
    expect(isLeadingOnlyModel(DS_MODEL_PRO)).toBe(true)
    expect(isLeadingOnlyModel(DS_MODEL_FLASH)).toBe(false)
    const proMsg = buildMidConversationInstruction(DS_MODEL_PRO, '必须遵守约束')
    expect(proMsg.role).toBe('user')
    expect(proMsg.content).toContain('系统指令')
    const flashMsg = buildMidConversationInstruction(DS_MODEL_FLASH, '必须遵守约束')
    expect(flashMsg.role).toBe('system')
    expect(flashMsg.content).toBe('必须遵守约束')
  })
})

describe('2. 能力分工路由 + 满血思考下限', () => {
  it('视觉/桌面任务锁定 Flash，即使请求 Pro 也绝不路由给无视觉/无 CUA 的 Pro', async () => {
    const settings = makeSettings()
    const res = await routeModelDecision({
      settings,
      requestedProviderId: 'deepseek',
      requestedModel: DS_MODEL_PRO,
      mode: 'office',
      messages: [{ role: 'user', content: '帮我截图并点击当前窗口的提交按钮' }],
    })
    expect(res.model).toBe(DS_MODEL_FLASH)
    expect(res.category).toBe('flash_offload')
    expect(res.minReasoningEffort).toBe('high')

    const desktopRes = await routeModelDecision({
      settings,
      requestedProviderId: 'deepseek',
      requestedModel: DS_MODEL_PRO,
      mode: 'coding',
      messages: [{ role: 'user', content: '处理当前任务' }],
      hasDesktopTools: true,
    })
    expect(desktopRes.model).toBe(DS_MODEL_FLASH)
    expect(desktopRes.reason).toContain('Flash')
  })

  it('并行编码探索 / 实时深度联网搜索锁定 Flash max', async () => {
    const settings = makeSettings()
    const res = await routeModelDecision({
      settings,
      requestedProviderId: 'deepseek',
      requestedModel: DS_MODEL_PRO,
      mode: 'coding',
      messages: [{ role: 'user', content: '并行编码探索三个不同实现方案' }],
    })
    expect(res.model).toBe(DS_MODEL_FLASH)
    expect(res.minReasoningEffort).toBe('max')
  })

  it('仅 1M 超长精确多跳检索 / 无检索高难知识 / 形式数学 / 极难算法才升档 Pro max', async () => {
    const settings = makeSettings()
    const res = await routeModelDecision({
      settings,
      requestedProviderId: 'deepseek',
      requestedModel: DS_MODEL_FLASH,
      mode: 'office',
      messages: [{ role: 'user', content: '对这份 1M 超长文档做精确多跳检索，找出全部关键条款' }],
    })
    expect(res.model).toBe(DS_MODEL_PRO)
    expect(res.category).toBe('pro_escalate')
    expect(res.minReasoningEffort).toBe('max')
  })

  it('普通对话不被错误路由/降档', async () => {
    const settings = makeSettings()
    const res = await routeModelDecision({
      settings,
      requestedProviderId: 'deepseek',
      requestedModel: DS_MODEL_FLASH,
      mode: 'office',
      messages: [{ role: 'user', content: '你好，解释一下这段代码' }],
    })
    expect(res.model).toBe(DS_MODEL_FLASH)
    expect(res.category).toBe('passthrough')
    expect(res.minReasoningEffort).toBeUndefined()
  })

  it('atLeastEffort 仅升不降', () => {
    expect(atLeastEffort('low', 'high')).toBe('high')
    expect(atLeastEffort('max', 'high')).toBe('max')
    expect(atLeastEffort('ultra', 'max')).toBe('ultra')
    expect(atLeastEffort('off', 'high')).toBe('high')
    expect(atLeastEffort('low', undefined)).toBe('low')
  })
})

describe('3. 16 路并行调度', () => {
  it('DEFAULT_PARALLEL_CONCURRENCY 提升至 16 并真正拉满并行', async () => {
    expect(DEFAULT_PARALLEL_CONCURRENCY).toBe(16)
    const calls = Array.from({ length: 12 }, (_, i) => makeReadCall(`t${i}`))
    let active = 0
    let maxActive = 0
    const res = await runParallelToolBatch(calls, async (tc) => {
      active++
      maxActive = Math.max(maxActive, active)
      await new Promise((r) => setTimeout(r, 15))
      active--
      return tc.id
    })
    expect(maxActive).toBeGreaterThan(8)
    expect(res.every((r) => r.status === 'fulfilled')).toBe(true)
  })
})

describe('4. 异构双脑监督 + Red Team 收口审计', () => {
  it('官方 DeepSeek + Flash 自动切换 Pro(max) 监督，非官方通道保持原模型', () => {
    expect(isOfficialDeepSeekBaseUrl('https://api.deepseek.com/v1')).toBe(true)
    expect(isOfficialDeepSeekBaseUrl('https://relay.example.com/v1')).toBe(false)
    expect(selectSupervisionModel(DS_MODEL_FLASH, 'https://api.deepseek.com/v1', 'high')).toEqual({
      model: DS_MODEL_PRO,
      reasoningEffort: 'max',
    })
    expect(selectSupervisionModel(DS_MODEL_FLASH, 'https://relay.example.com/v1', 'high')).toEqual({
      model: DS_MODEL_FLASH,
      reasoningEffort: 'high',
    })
    expect(normalizeModelId('deepseek-v4.1-flash')).toBe(DS_MODEL_FLASH)
  })

  it('runSupervisionCheck 在官方 Flash 下使用 deepseek-v4-pro(max) + thinking 协议', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({ verdict: 'lazy', issues: ['跳过验证'], correction: '请跑真实校验', severity: 'high' }),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    const result = await runSupervisionCheck(
      'sk-test',
      'https://api.deepseek.com/v1',
      DS_MODEL_FLASH,
      'high',
      {
        round: 2,
        originalTask: '修复登录 bug',
        reasoning: '思考',
        content: '完成',
        toolCalls: [{ name: 'file_edit', args: '{}' }],
        toolResults: [{ name: 'file_edit', success: true, summary: 'ok' }],
      }
    )
    expect(result?.verdict).toBe('lazy')
    expect(result?.severity).toBe('high')
    expect(bodies[0].model).toBe(DS_MODEL_PRO)
    expect(bodies[0].thinking).toEqual({ type: 'enabled' })
    expect(bodies[0].reasoning_effort).toBe('max')
    expect(bodies[0].temperature).toBeUndefined()
    expect(bodies[0].enable_thinking).toBeUndefined()
  })

  it('runRedTeamStopAudit 由 Pro(max) 独立审计并拦截 high/medium 缺陷', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return new Response(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              verdict: 'reject',
              severity: 'high',
              defects: ['并发竞态：缓存写入未加锁'],
              correction: '给缓存写入加互斥并从新跑 npm test',
            }),
          },
        }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    const audit = await runRedTeamStopAudit({
      apiKey: 'sk-test',
      baseUrl: 'https://api.deepseek.com/v1',
      model: DS_MODEL_FLASH,
      reasoningEffort: 'high',
      originalTask: '修复并发写入问题',
      editedFiles: ['src/cache.ts'],
      testEvidence: ['npm test passed'],
      round: 5,
    })
    expect(audit).not.toBeNull()
    expect(audit?.verdict).toBe('reject')
    expect(audit?.severity).toBe('high')
    expect(audit?.defects).toContain('并发竞态：缓存写入未加锁')
    expect(audit?.model).toBe(DS_MODEL_PRO)
    expect(audit?.reasoningEffort).toBe('max')
    expect(bodies[0].model).toBe(DS_MODEL_PRO)
    expect(bodies[0].thinking).toEqual({ type: 'enabled' })
    expect(bodies[0].reasoning_effort).toBe('max')
    expect(bodies[0].temperature).toBeUndefined()

    const msg = buildRedTeamCorrectionMessage(audit!, 1, 2)
    expect(msg).toContain('1/2')
    expect(msg).toContain('并发竞态：缓存写入未加锁')
    expect(msg).toContain('给缓存写入加互斥并从新跑 npm test')
  })

  it('非官方通道红队使用主模型且尊重 sendReasoningParams=false', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>)
      return new Response(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ verdict: 'approve', severity: 'low', defects: [] }) } }],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    const audit = await runRedTeamStopAudit({
      apiKey: 'sk-test',
      baseUrl: 'https://relay.example.com/v1',
      model: 'custom-model',
      reasoningEffort: 'high',
      originalTask: '任务',
      editedFiles: [],
      testEvidence: [],
      round: 1,
      caps: { sendReasoningParams: false, sendStreamUsage: true },
    })
    expect(audit?.model).toBe('custom-model')
    expect(bodies[0].model).toBe('custom-model')
    expect(bodies[0].thinking).toBeUndefined()
    expect(bodies[0].temperature).toBeDefined()
  })
})

describe('5. 官方原生元信息 / 原生图片 / 拒答与 server_tool_calls 流式解析', () => {
  it('latest_reminder 格式正确，安装级 user_id 稳定匿名', () => {
    expect(buildLatestReminder(new Date(2026, 11, 23))).toBe('2026-12-23,星期三,,Desktop,中文')
    const id1 = getInstallUserId()
    const id2 = getInstallUserId()
    expect(id1).toBe(id2)
    expect(id1).toMatch(/^[a-f0-9]{32}$/)
  })

  it('resolveNativeImages 透传 data URL / https，并将本地图片转 base64 data URL', async () => {
    const tmpFile = join(tmpdir(), `ximo-native-img-${Date.now()}.png`)
    writeFileSync(tmpFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    try {
      const urls = await resolveNativeImages([
        tmpFile,
        'https://example.com/a.png',
        'data:image/jpeg;base64,AAA',
      ])
      expect(urls).toHaveLength(3)
      expect(urls[0].startsWith('data:image/png;base64,')).toBe(true)
      expect(urls[1]).toBe('https://example.com/a.png')
      expect(urls[2]).toBe('data:image/jpeg;base64,AAA')
    } finally {
      rmSync(tmpFile, { force: true })
    }
  })

  it('识别 content_filter / refusal 并捕获 server_tool_calls，SSE keep-alive 不误判', async () => {
    const encoder = new TextEncoder()
    const payload = [
      ': keep-alive\n\n',
      `data: ${JSON.stringify({ choices: [{ delta: { content: '部分内容', server_tool_calls: [{ id: 'srv-1', type: 'web_search_call' }] } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { refusal: '内容安全拒答', title: '新会话标题' }, finish_reason: 'content_filter' }] })}\n\n`,
      'data: [DONE]\n\n',
    ].join('')
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(payload))
        controller.close()
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })))

    const emittedRef = { value: false }
    const res = await callDeepSeekStreamOnce(
      'sk-test',
      'https://api.deepseek.com/v1',
      DS_MODEL_FLASH,
      [{ role: 'user', content: '你好' }],
      undefined,
      true,
      'high',
      0.7,
      8192,
      { onChunk: () => {} },
      emittedRef
    )
    expect(res.finishReason).toBe('stop')
    expect(res.refusal).toContain('内容安全拒答')
    expect(res.serverToolCalls).toHaveLength(1)
    expect(res.title).toBe('新会话标题')
  })

  it('识别 finish_reason=refusal 并返回拒答状态', async () => {
    const encoder = new TextEncoder()
    const payload = [
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'x' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'refusal' }] })}\n\n`,
      'data: [DONE]\n\n',
    ].join('')
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(payload))
        controller.close()
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    })))
    const res = await callDeepSeekStreamOnce(
      'sk-test',
      'https://api.deepseek.com/v1',
      DS_MODEL_FLASH,
      [{ role: 'user', content: '你好' }],
      undefined,
      true,
      'high',
      0.7,
      8192,
      { onChunk: () => {} },
      { value: false }
    )
    expect(res.finishReason).toBe('stop')
    expect(res.refusal).toBeTruthy()
  })
})
