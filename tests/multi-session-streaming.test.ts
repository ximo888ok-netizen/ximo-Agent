import { describe, it, expect } from 'vitest'
import type { StoreState } from '@renderer/store/types'
import {
  createActiveStream,
  patchActiveStream,
  projectStreamView,
  removeActiveStream,
  buildPersistPatch,
} from '@renderer/store/stream-persist'
import { extractTurnArtifacts } from '@renderer/components/transcript/events/ArtifactCard'
import type { ToolItem } from '@renderer/lib/transcriptTypes'

function makeMockStore(overrides?: Partial<StoreState>): StoreState {
  return {
    conversations: [
      {
        id: 'conv-a',
        title: '任务 A',
        mode: 'coding',
        messages: [
          { id: 'u-a', role: 'user', content: '分析项目 A', timestamp: 1000 },
          { id: 'a-a', role: 'assistant', content: '', timestamp: 1001 },
        ],
        createdAt: 1000,
        updatedAt: 1001,
      },
      {
        id: 'conv-b',
        title: '任务 B',
        mode: 'office',
        messages: [
          { id: 'u-b', role: 'user', content: '写周报', timestamp: 2000 },
          { id: 'a-b', role: 'assistant', content: '', timestamp: 2001 },
        ],
        createdAt: 2000,
        updatedAt: 2001,
      },
    ],
    currentConversationId: 'conv-a',
    activeStreams: {},
    isStreaming: false,
    streamingContent: '',
    streamingReasoning: '',
    streamingSegments: [],
    streamingConversationId: null,
    streamingAssistantId: null,
    streamingToolCalls: [],
    streamingTokens: null,
    streamingCacheHitTokens: null,
    streamingCacheMissTokens: null,
    streamingPromptTokens: null,
    streamingCompletionTokens: null,
    streamingContextTokens: null,
    streamingTokensPerSec: null,
    streamingFirstTokenMs: null,
    streamingUsageEstimated: false,
    streamingPersistentState: null,
    error: null,
    ...overrides,
  } as StoreState
}

describe('多会话并发后台运行与切换隔离', () => {
  it('会话 A 运行期间切到会话 B：A 继续在后台静默累积，B 视图独立且也可并发启动', () => {
    const streamA = createActiveStream('conv-a', 'a-a')
    let state = makeMockStore({
      currentConversationId: 'conv-a',
      activeStreams: { 'conv-a': streamA },
      ...projectStreamView(streamA),
    })

    // 1. 切到会话 B（不取消 A）
    state = {
      ...state,
      currentConversationId: 'conv-b',
      ...projectStreamView(state.activeStreams['conv-b']),
    }
    expect(state.isStreaming).toBe(false)
    expect(state.activeStreams['conv-a']).toBeDefined()

    // 2. 会话 A 在后台持续收到 chunk
    const patchFromA = patchActiveStream(state, 'conv-a', {
      content: '项目 A 后台扫描进度 60%',
      tokens: 1200,
    })
    state = { ...state, ...patchFromA }
    // 前台正在看 B，绝不能被 A 的 chunk 串扰
    expect(state.isStreaming).toBe(false)
    expect(state.streamingContent).toBe('')
    expect(state.activeStreams['conv-a']?.content).toBe('项目 A 后台扫描进度 60%')

    // 3. 在 B 并发启动新任务
    const streamB = createActiveStream('conv-b', 'a-b')
    state = {
      ...state,
      activeStreams: { ...state.activeStreams, 'conv-b': streamB },
      ...projectStreamView(streamB),
    }
    state = { ...state, ...patchActiveStream(state, 'conv-b', { content: '本周工作总结：' }) }
    expect(state.isStreaming).toBe(true)
    expect(state.streamingConversationId).toBe('conv-b')
    expect(state.streamingContent).toBe('本周工作总结：')

    // 4. 切回会话 A，瞬间恢复 A 的完整实时画面
    state = {
      ...state,
      currentConversationId: 'conv-a',
      ...projectStreamView(state.activeStreams['conv-a']),
    }
    expect(state.isStreaming).toBe(true)
    expect(state.streamingConversationId).toBe('conv-a')
    expect(state.streamingContent).toBe('项目 A 后台扫描进度 60%')
    expect(state.streamingTokens).toBe(1200)
  })

  it('后台会话 A 结束持久化时，不影响正在前台运行的会话 B', () => {
    const streamA = { ...createActiveStream('conv-a', 'a-a'), content: 'A 最终结论' }
    const streamB = { ...createActiveStream('conv-b', 'a-b'), content: 'B 正在输出...' }
    let state = makeMockStore({
      currentConversationId: 'conv-b',
      activeStreams: { 'conv-a': streamA, 'conv-b': streamB },
      ...projectStreamView(streamB),
    })

    const persistPatch = buildPersistPatch(
      state,
      'conv-a',
      { content: 'A 最终结论' },
      { total: 500, prompt: 400, completion: 100, cacheHit: 0 },
      undefined,
      500,
      'a-a',
    )
    state = { ...state, ...persistPatch }

    // A 已落盘并从 activeStreams 移除
    expect(state.activeStreams['conv-a']).toBeUndefined()
    const convA = state.conversations.find((c) => c.id === 'conv-a')
    expect(convA?.messages.find((m) => m.id === 'a-a')?.content).toBe('A 最终结论')

    // B 的前台流式视图纹丝不动
    expect(state.activeStreams['conv-b']).toBeDefined()
    expect(state.isStreaming).toBe(true)
    expect(state.streamingConversationId).toBe('conv-b')
    expect(state.streamingContent).toBe('B 正在输出...')

    // 清理 B 后才回到空闲
    state = { ...state, ...removeActiveStream(state, 'conv-b') }
    expect(state.isStreaming).toBe(false)
    expect(Object.keys(state.activeStreams)).toHaveLength(0)
  })

  it('后台会话出错中止时绝不静默吞掉报错：保留 lastError 并在消息中写明中断原因', () => {
    const streamA = { ...createActiveStream('conv-a', 'a-a'), content: '已完成前半段分析' }
    const streamB = { ...createActiveStream('conv-b', 'a-b'), content: 'B 正在输出...' }
    let state = makeMockStore({
      currentConversationId: 'conv-b',
      activeStreams: { 'conv-a': streamA, 'conv-b': streamB },
      ...projectStreamView(streamB),
    })

    const errPatch = buildPersistPatch(
      state,
      'conv-a',
      { content: '已完成前半段分析' },
      null,
      '流式响应空闲超时（120s 无数据）',
      undefined,
      'a-a',
    )
    state = { ...state, ...errPatch }

    // 前台正在看 B，不污染 B 的错误条
    expect(state.error).toBeNull()
    // A 保留了 lastError 并在消息中写入醒目中断说明，切回 A 一眼可见
    const convA = state.conversations.find((c) => c.id === 'conv-a')
    expect(convA?.lastError).toBe('流式响应空闲超时（120s 无数据）')
    expect(convA?.messages.find((m) => m.id === 'a-a')?.content).toContain('后台任务已中断：流式响应空闲超时')
  })
})

describe('交付产物过滤器（排除临时探测脚本）', () => {
  it('过滤 .tmp_*.py / tmp_* / C:\\temp\\ 临时脚本，保留真正的交付文档', () => {
    const toolItems: ToolItem[] = [
      {
        kind: 'tool',
        id: 't1',
        name: 'file_write',
        args: JSON.stringify({ path: 'E:\\ximo2\\qn-AI\\.tmp_inspect_db.py' }),
        readOnly: false,
        status: 'done',
      },
      {
        kind: 'tool',
        id: 't2',
        name: 'file_write',
        args: JSON.stringify({ path: 'C:\\temp\\tmp_outline.py' }),
        readOnly: false,
        status: 'done',
      },
      {
        kind: 'tool',
        id: 't3',
        name: 'office_docs',
        args: JSON.stringify({ path: 'D:\\reports\\Q4_复盘报告.docx' }),
        readOnly: false,
        status: 'done',
      },
      {
        kind: 'tool',
        id: 't4',
        name: 'file_write',
        args: JSON.stringify({ path: 'D:\\reports\\定价测算.xlsx' }),
        readOnly: false,
        status: 'done',
      },
    ]

    const artifacts = extractTurnArtifacts(toolItems)
    expect(artifacts.map((a) => a.fileName)).toEqual(['Q4_复盘报告.docx', '定价测算.xlsx'])
  })
})
