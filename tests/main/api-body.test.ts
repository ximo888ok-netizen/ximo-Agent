import { describe, it, expect } from 'vitest'
import { buildRequestBody } from '../../src/main/deepseek/api-request-builder'
import type { ToolDefinition } from '../../src/shared/types'

const MSGS = [
  { role: 'system', content: 'sys' },
  { role: 'user', content: 'hello' }
]

const REASONING_MSGS = [
  { role: 'assistant', content: 'ans', reasoning_content: 'thinking...' },
  { role: 'user', content: 'next' }
]

const TOOL: ToolDefinition = {
  name: 'demo_tool',
  description: 'demo',
  parameters: { type: 'object', properties: {} }
}

describe('deepseek/api — buildRequestBody 能力门控与官方协议', () => {
  describe('caps 缺省（内置 DeepSeek 行为）', () => {
    it('包含 stream_options.include_usage', () => {
      const body = buildRequestBody('m', MSGS, undefined, false, 'off', 0.7, 8192)
      expect(body.stream_options).toEqual({ include_usage: true })
    })

    it('思考模式显式写 thinking:{type:enabled} + reasoning_effort，不写 temperature', () => {
      const body = buildRequestBody('m', MSGS, undefined, true, 'high', 0.7, 8192)
      expect(body.thinking).toEqual({ type: 'enabled' })
      expect(body.reasoning_effort).toBe('high')
      expect(body.temperature).toBeUndefined()
      expect(body.enable_thinking).toBeUndefined()
      expect(body.presence_penalty).toBeUndefined()
      expect(body.frequency_penalty).toBeUndefined()
    })

    it('ultra 映射为 max', () => {
      const body = buildRequestBody('m', MSGS, undefined, true, 'ultra', 0.7, 8192)
      expect(body.reasoning_effort).toBe('max')
    })

    it('关闭思考时显式写 thinking:{type:disabled} 并写 temperature', () => {
      const body = buildRequestBody('m', MSGS, undefined, false, 'off', 0.7, 8192)
      expect(body.thinking).toEqual({ type: 'disabled' })
      expect(body.temperature).toBe(0.7)
      expect(body.reasoning_effort).toBeUndefined()
      expect(body.enable_thinking).toBeUndefined()
    })

    it('thinkingMode=false（即使 effort 非 off）也必须显式关闭思考', () => {
      const body = buildRequestBody('m', MSGS, undefined, false, 'high', 0.5, 8192)
      expect(body.thinking).toEqual({ type: 'disabled' })
      expect(body.temperature).toBe(0.5)
      expect(body.reasoning_effort).toBeUndefined()
    })

    it('Flash 思考模式附加 top_p=0.95；Pro 思考模式不发送 top_p', () => {
      const flashBody = buildRequestBody('deepseek-flash', MSGS, undefined, true, 'high', 0.7, 8192)
      expect(flashBody.top_p).toBe(0.95)
      const proBody = buildRequestBody('deepseek-v4-pro', MSGS, undefined, true, 'max', 0.7, 8192)
      expect(proBody.top_p).toBeUndefined()
      expect(proBody.thinking).toEqual({ type: 'enabled' })
      expect(proBody.reasoning_effort).toBe('max')
    })

    it('保留消息中的 reasoning_content 字段', () => {
      const body = buildRequestBody('m', REASONING_MSGS, undefined, true, 'high', 0.7, 8192)
      const msgs = body.messages as Record<string, unknown>[]
      expect(msgs[0].reasoning_content).toBe('thinking...')
    })

    it('工具映射为 function 形态且 tool_choice=auto（思考模式下也绝不 required）', () => {
      const body = buildRequestBody('m', MSGS, [TOOL], true, 'high', 0.7, 8192)
      expect(body.tool_choice).toBe('auto')
      expect(body.tools).toEqual([
        { type: 'function', function: { name: 'demo_tool', description: 'demo', parameters: TOOL.parameters } }
      ])
    })
  })

  describe('sendReasoningParams=false（非 reasoning 服务商）', () => {
    const caps = { sendReasoningParams: false, sendStreamUsage: true }

    it('不写 thinking / reasoning_effort，改写 temperature', () => {
      const body = buildRequestBody('m', MSGS, undefined, true, 'max', 0.5, 8192, caps)
      expect(body.thinking).toBeUndefined()
      expect(body.reasoning_effort).toBeUndefined()
      expect(body.temperature).toBe(0.5)
    })

    it('剥离消息中的 reasoning_content 字段', () => {
      const body = buildRequestBody('m', REASONING_MSGS, undefined, false, 'off', 0.7, 8192, caps)
      const msgs = body.messages as Record<string, unknown>[]
      expect('reasoning_content' in msgs[0]).toBe(false)
      expect(msgs[0].content).toBe('ans')
    })
  })

  describe('sendStreamUsage=false', () => {
    it('不写 stream_options', () => {
      const body = buildRequestBody('m', MSGS, undefined, false, 'off', 0.7, 8192, {
        sendReasoningParams: true,
        sendStreamUsage: false
      })
      expect(body.stream_options).toBeUndefined()
    })
  })

  describe('基础字段与动态 max_tokens 预算', () => {
    it('model / stream / max_tokens 恒存在', () => {
      const body = buildRequestBody('my-model', MSGS, undefined, false, 'off', 0.7, 4096)
      expect(body.model).toBe('my-model')
      expect(body.stream).toBe(true)
      expect(body.max_tokens).toBe(4096)
    })

    it('按 contextWindow 动态钳制 max_tokens，消除大上下文固定 393216 触发 400', () => {
      const body = buildRequestBody('deepseek-flash', MSGS, undefined, true, 'high', 0.7, 393_216, undefined, undefined, {
        contextWindow: 6000
      })
      const maxTokens = body.max_tokens as number
      expect(maxTokens).toBeGreaterThanOrEqual(1024)
      expect(maxTokens).toBeLessThan(2000)
      expect(maxTokens).toBeLessThan(393_216)
    })

    it('默认上下文窗口 1,048,576 下保留用户设定 maxTokens', () => {
      const body = buildRequestBody('deepseek-flash', MSGS, undefined, true, 'high', 0.7, 393_216)
      expect(body.max_tokens).toBe(393_216)
    })
  })

  describe('官方 Flash 原生能力（服务端联网 / latest_reminder / user_id / title / 原生图片 / 双帧差分）', () => {
    it('nativeWebTools 仅在官方 Flash 下追加 deepseek_web_search + deepseek_read_url', () => {
      const flashBody = buildRequestBody('deepseek-flash', MSGS, [TOOL], true, 'high', 0.7, 8192, undefined, undefined, {
        nativeWebTools: true
      })
      const tools = flashBody.tools as Array<{ type: string; function?: { name: string } }>
      expect(tools.some((t) => t.type === 'function' && t.function?.name === 'demo_tool')).toBe(true)
      expect(tools.some((t) => t.type === 'deepseek_web_search')).toBe(true)
      expect(tools.some((t) => t.type === 'deepseek_read_url')).toBe(true)
      expect(flashBody.tool_choice).toBe('auto')

      const proBody = buildRequestBody('deepseek-v4-pro', MSGS, [TOOL], true, 'max', 0.7, 8192, undefined, undefined, {
        nativeWebTools: true
      })
      const proTools = proBody.tools as Array<{ type: string }>
      expect(proTools.some((t) => t.type === 'deepseek_web_search')).toBe(false)
    })

    it('latest_reminder 注入在每条 user 消息紧邻之前', () => {
      const body = buildRequestBody(
        'deepseek-flash',
        [
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'u1' },
          { role: 'assistant', content: 'a1' },
          { role: 'user', content: 'u2' }
        ],
        undefined,
        true,
        'high',
        0.7,
        8192,
        undefined,
        undefined,
        { latestReminder: '2026-12-23,星期三,,Desktop,中文' }
      )
      const msgs = body.messages as Array<{ role: string; content: string }>
      expect(msgs.map((m) => m.role)).toEqual([
        'system',
        'latest_reminder', 'user',
        'assistant',
        'latest_reminder', 'user'
      ])
      expect(msgs[1].content).toBe('2026-12-23,星期三,,Desktop,中文')
    })

    it('已存在的 latest_reminder 不重复注入（历史原样回传）', () => {
      const body = buildRequestBody(
        'deepseek-flash',
        [
          { role: 'latest_reminder', content: '2026-12-23,星期三,,Desktop,中文' },
          { role: 'user', content: 'u1' }
        ],
        undefined,
        true,
        'high',
        0.7,
        8192,
        undefined,
        undefined,
        { latestReminder: '2026-12-23,星期三,,Desktop,中文' }
      )
      const msgs = body.messages as Array<{ role: string }>
      expect(msgs.map((m) => m.role)).toEqual(['latest_reminder', 'user'])
    })

    it('原生图片按官方单图 1024 tokens 上限估算，不因 base64 原文压扁动态 max_tokens', () => {
      const huge = 'data:image/jpeg;base64,' + 'A'.repeat(200_000)
      const body = buildRequestBody(
        'deepseek-flash',
        [{ role: 'user', content: '看图' }],
        undefined,
        true,
        'high',
        0.7,
        8192,
        undefined,
        { dataUrl: huge, previousDataUrl: huge },
        { contextWindow: 20_000, nativeImages: [huge] }
      )
      // 若不按 1024/图 估算，base64 原文字符会把可用输出预算压到 1024
      expect(body.max_tokens).toBe(8192)
    })

    it('user_id / title 透传官方扩展字段', () => {
      const body = buildRequestBody('deepseek-flash', MSGS, undefined, true, 'high', 0.7, 8192, undefined, undefined, {
        userId: 'uid-123',
        title: true
      })
      expect(body.user_id).toBe('uid-123')
      expect(body.title).toEqual({ enabled: true })
    })

    it('原生图片输入与双帧视觉差分只发往 Flash 多模态（图片只出现在 user 消息）', () => {
      const body = buildRequestBody(
        'deepseek-flash',
        [{ role: 'user', content: '看看这张图' }],
        undefined,
        true,
        'high',
        0.7,
        8192,
        undefined,
        {
          dataUrl: 'data:image/jpeg;base64,AFTER',
          previousDataUrl: 'data:image/jpeg;base64,BEFORE',
          source: 'computer_use(screenshot)',
          highDetail: true
        },
        { nativeImages: ['data:image/png;base64,USERIMG'] }
      )
      const msgs = body.messages as Array<{ role: string; content: unknown }>
      // 原生用户图片消息 + 双帧差分消息
      const imageBlocks = msgs.flatMap((m) =>
        Array.isArray(m.content)
          ? (m.content as Array<{ type: string; image_url?: { url: string; detail?: string } }>)
          : []
      ).filter((b) => b.type === 'image_url')
      expect(imageBlocks.length).toBe(3) // 用户原生图 1 + 前帧 1 + 当前帧 1
      const frameMsg = msgs[msgs.length - 1]
      expect(frameMsg.role).toBe('user')
      const frameBlocks = frameMsg.content as Array<{ type: string; text?: string; image_url?: { url: string; detail?: string } }>
      expect(frameBlocks.filter((b) => b.type === 'image_url').length).toBe(2)
      expect(frameBlocks.some((b) => b.text?.includes('双帧视觉差分'))).toBe(true)
      expect(frameBlocks.filter((b) => b.type === 'image_url').every((b) => b.image_url?.detail === 'high')).toBe(true)
      // 绝不使用 detail:'low'
      expect(frameBlocks.some((b) => b.image_url?.detail === 'low')).toBe(false)

      // Pro 无视觉：不注入图片消息
      const proBody = buildRequestBody(
        'deepseek-v4-pro',
        [{ role: 'user', content: '看看这张图' }],
        undefined,
        true,
        'max',
        0.7,
        8192,
        undefined,
        { dataUrl: 'data:image/jpeg;base64,AFTER', previousDataUrl: 'data:image/jpeg;base64,BEFORE' },
        { nativeImages: ['data:image/png;base64,USERIMG'] }
      )
      const proMsgs = proBody.messages as Array<{ content: unknown }>
      expect(proMsgs.every((m) => typeof m.content === 'string')).toBe(true)
    })
  })
})
