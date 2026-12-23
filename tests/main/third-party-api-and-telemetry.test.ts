/**
 * 回归测试 — 第三方 API 模型 ID 原样透传 + OpenAI 兼容末尾 usage 捕获 + 估算兜底 + tok/s 速率遥测
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { tmpdir } from 'os'

vi.mock('electron', () => ({
  app: { getPath: () => tmpdir() },
}))

import { routeModelDecision } from '../../src/main/deepseek/model-router'
import { callDeepSeekStream } from '../../src/main/deepseek/api'
import { callDeepSeekStreamOnce } from '../../src/main/deepseek/api-stream-once'
import { normaliseUsage } from '../../src/shared/cache/normalize-usage'
import { inferModelContextWindow } from '../../src/main/deepseek/provider'
import type { AppSettings, StreamChunk } from '../../src/shared/types'
import { DEFAULT_SETTINGS } from '../../src/main/constants'

function sseResponse(lines: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream({
    start(controller) {
      for (const l of lines) {
        controller.enqueue(encoder.encode(`data: ${l}\n\n`))
      }
      controller.close()
    },
  })
  return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('第三方 API 模型名透传（不误改写为内置别名）', () => {
  it('第三方服务商配置 deepseek-v4.1-flash 时，routeModelDecision 必须原样保留 deepseek-v4.1-flash', async () => {
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      activeProviderId: 'custom_relay',
      model: 'deepseek-v4.1-flash',
      providers: [
        {
          id: 'custom_relay',
          name: '中转站',
          apiKey: 'sk-relay',
          baseUrl: 'https://relay.example.com/v1',
          models: ['deepseek-v4.1-flash', 'claude-sonnet-4'],
        },
      ],
    }

    const decision = await routeModelDecision({
      settings,
      requestedProviderId: 'custom_relay',
      requestedModel: 'deepseek-v4.1-flash',
      mode: 'office',
      messages: [{ role: 'user', content: '扫描 C 盘垃圾文件' }],
    })

    expect(decision.provider.isDeepSeek).toBe(false)
    expect(decision.model).toBe('deepseek-v4.1-flash')
  })

  it('内置官方 DeepSeek 服务商仍正常归一化历史别名 deepseek-v4.1-flash → deepseek-flash', async () => {
    const settings: AppSettings = {
      ...DEFAULT_SETTINGS,
      activeProviderId: 'deepseek',
      model: 'deepseek-v4.1-flash',
    }

    const decision = await routeModelDecision({
      settings,
      requestedProviderId: 'deepseek',
      requestedModel: 'deepseek-v4.1-flash',
      mode: 'office',
      messages: [{ role: 'user', content: '你好' }],
    })

    expect(decision.provider.isDeepSeek).toBe(true)
    expect(decision.model).toBe('deepseek-flash')
  })
})

describe('第三方 SSE 末尾 usage 捕获、reasoning 兼容、估算兜底与 tok/s', () => {
  it('OpenAI 规范下 finish_reason 在前、独立 usage 帧在后 → 完整捕获 usage 与 tok/s', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      JSON.stringify({ choices: [{ delta: { reasoning: '先分析一下' } }] }),
      JSON.stringify({ choices: [{ delta: { content: '你好，这是第三方模型的回复。' } }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: null }),
      JSON.stringify({
        choices: [],
        usage: { prompt_tokens: 1200, completion_tokens: 48, total_tokens: 1248, prompt_tokens_details: { cached_tokens: 600 } },
      }),
      '[DONE]',
    ])))

    const chunks: StreamChunk[] = []
    const emittedRef = { value: false }
    const res = await callDeepSeekStreamOnce(
      'sk-test', 'https://relay.example.com/v1', 'deepseek-v4.1-flash',
      [{ role: 'user', content: '你好' }], undefined, true, 'high', 0.7, 4096,
      { onChunk: (c) => chunks.push(c) }, emittedRef,
    )

    expect(res.finishReason).toBe('stop')
    expect(res.reasoningContent).toBe('先分析一下')
    expect(res.content).toBe('你好，这是第三方模型的回复。')
    expect(res.usage?.promptTokens).toBe(1200)
    expect(res.usage?.completionTokens).toBe(48)
    expect(res.usage?.totalTokens).toBe(1248)
    expect(res.usage?.cacheHitTokens).toBe(600)

    const usageChunk = chunks.find((c) => c.usage)?.usage
    expect(usageChunk).toBeDefined()
    expect(usageChunk?.promptTokens).toBe(1200)
    expect(usageChunk?.completionTokens).toBe(48)
    expect(usageChunk?.tokensPerSec).toBeGreaterThan(0)
    expect(usageChunk?.estimated).toBeUndefined()
  })

  it('第三方端点完全不返回 usage 时 → 自动估算输入输出与 tok/s 并标记 estimated: true', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseResponse([
      JSON.stringify({ choices: [{ delta: { content: '这是一段没有服务端 usage 字段的流式回复内容。' } }] }),
      JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
      '[DONE]',
    ])))

    const chunks: StreamChunk[] = []
    const emittedRef = { value: false }
    const res = await callDeepSeekStreamOnce(
      'sk-test', 'https://legacy-relay.example.com/v1', 'custom-model',
      [{ role: 'user', content: '帮我分析一下项目结构' }], undefined, false, 'off', 0.7, 4096,
      { onChunk: (c) => chunks.push(c) }, emittedRef,
    )

    expect(res.finishReason).toBe('stop')
    expect(res.usage?.promptTokens).toBeGreaterThan(0)
    expect(res.usage?.completionTokens).toBeGreaterThan(0)
    const usageChunk = chunks.find((c) => c.usage)?.usage
    expect(usageChunk?.estimated).toBe(true)
    expect(usageChunk?.tokensPerSec).toBeGreaterThan(0)
  })

  it('第三方中转站 400 拒绝 thinking / stream_options 时自动剥离参数重试成功', async () => {
    const bodies: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>
      bodies.push(body)
      if (bodies.length === 1) {
        return new Response(JSON.stringify({ error: { message: 'Unknown parameter: thinking' } }), { status: 400 })
      }
      return sseResponse([
        JSON.stringify({ choices: [{ delta: { content: '重试成功' } }] }),
        JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }),
        '[DONE]',
      ])
    }))

    const res = await callDeepSeekStream(
      'sk-test', 'https://strict-openai.example.com/v1', 'gpt-4o',
      [{ role: 'user', content: 'hi' }], undefined, true, 'high', 0.7, 4096,
      { onChunk: () => {} },
    )

    expect(res.finishReason).toBe('stop')
    expect(res.content).toBe('重试成功')
    expect(bodies).toHaveLength(2)
    expect(bodies[0].thinking).toEqual({ type: 'enabled' })
    expect(bodies[0].reasoning_effort).toBe('high')
    expect(bodies[0].enable_thinking).toBeUndefined()
    expect(bodies[1].thinking).toBeUndefined()
    expect(bodies[1].reasoning_effort).toBeUndefined()
    expect(bodies[1].temperature).toBe(0.7)
  })

  it('normaliseUsage 兼容 Anthropic/Gemini 代理的 input_tokens / output_tokens / cache_read_input_tokens', () => {
    const u = normaliseUsage({ input_tokens: 5000, output_tokens: 320, cache_read_input_tokens: 2000 })
    expect(u.promptTokens).toBe(5000)
    expect(u.completionTokens).toBe(320)
    expect(u.totalTokens).toBe(5320)
    expect(u.cacheHitTokens).toBe(2000)
    expect(u.cacheMissTokens).toBe(3000)
  })

  it('inferModelContextWindow 正确推断第三方常见模型上下文窗口', () => {
    expect(inferModelContextWindow('deepseek-v4.1-flash')).toBe(1_048_576)
    expect(inferModelContextWindow('claude-sonnet-4')).toBe(200_000)
    expect(inferModelContextWindow('gemini-2.5-pro')).toBe(1_000_000)
    expect(inferModelContextWindow('qwen3-coder-plus')).toBe(131_072)
  })
})
