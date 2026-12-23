/**
 * 2026 五大核心创新能力端到端单元测试：
 * #1 混合自愈技能编译器（API/DOM/视觉三层降级 + SKILL.md 编译）
 * #2 Git Worktree 沙箱隔离合并 + 国产 IM（飞书/钉钉）签名桥接
 * #3 本地智能体记忆湖（四层治理冲突合并 + BM25×语义 RRF + 本地文件夹只读挂载）
 * #4 MCP 2.0（Streamable HTTP 会话与 SSE 解析 + Skills over MCP + 渐进式按需加载）
 * #6 国产多模型智能路由（成本分流 + 涉密端侧路由 + 429 熔断自动切备胎 + 真实遥测）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

const testUserData = vi.hoisted(() => {
  const { mkdtempSync: mk } = require('fs') as typeof import('fs')
  const { join: j } = require('path') as typeof import('path')
  const { tmpdir: td } = require('os') as typeof import('os')
  return mk(j(td(), 'ximo-innovations-test-'))
})

vi.mock('electron', () => ({
  app: {
    getPath: () => testUserData,
    getVersion: () => '1.3.2-test',
  },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: { isSupported: () => false },
}))

import { compileRecordedSkill } from '@main/tools/Skill/hybrid-skill-compiler'
import { executeHybridSkill } from '@main/tools/Skill/hybrid-skill-executor'
import {
  createWorktreeSandbox,
  inspectWorktreeDiff,
  mergeWorktreeSandbox,
} from '@main/AgentSystem/worktree-sandbox'
import { testImBridge } from '@main/AgentSystem/im-bridge'
import { cosineSimilarity, hashSemanticVector } from '@main/MemoryLake/local-embedder'
import { rrfFuse } from '@main/MemoryLake/hybrid-search'
import { addKnowledge, searchKnowledge } from '@main/KnowledgeStore'
import { upsertMemoryFact, queryRelevantMemories, loadMemoryFacts } from '@main/MemoryLake/memory-lake'
import { indexMountedFolder, searchMountedFolders, removeMountedFolderIndex } from '@main/MemoryLake/folder-indexer'
import { McpStreamableHttpTransport, parseSseJsonRpc } from '@main/tools/Mcp/mcp-streamable-http'
import { extractMcpSkills, McpDiscoverTool } from '@main/tools/Mcp/progressive-discovery'
import {
  FailoverCircuitBreaker,
  routeModelDecision,
  runWithProviderFailover,
} from '@main/deepseek/model-router'
import { getRouterStats, resetRouterStats } from '@main/deepseek/router-telemetry'
import { DS_MODEL_FLASH, DS_MODEL_PRO } from '@shared/models'
import type { AppSettings, Skill } from '@shared/types'

const origFetch = globalThis.fetch

function makeTestSettings(overrides?: Partial<AppSettings>): AppSettings {
  return {
    apiKey: 'sk-deepseek-test',
    baseUrl: 'https://api.deepseek.com/v1',
    model: DS_MODEL_PRO,
    thinkingMode: true,
    reasoningEffort: 'high',
    maxTokens: 8192,
    temperature: 0.7,
    theme: 'light',
    customPrompt: '',
    activeProviderId: 'deepseek',
    providers: [
      {
        id: 'qwen-backup',
        name: '通义千问备胎',
        apiKey: 'sk-qwen-backup',
        baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
        models: ['qwen3-coder-plus'],
      },
      {
        id: 'local-ollama',
        name: '本地 Ollama',
        apiKey: '',
        baseUrl: 'http://127.0.0.1:11434/v1',
        models: ['qwen3:8b'],
      },
    ],
    smartRouter: {
      enabled: true,
      preferFlashForRoutine: true,
      autoFailover: true,
      localPrivacyProviderId: 'local-ollama',
    },
    ...overrides,
  } as AppSettings
}

afterEach(() => {
  globalThis.fetch = origFetch
})

describe('创新 #1：混合自愈技能编译器（API / DOM / 视觉三层降级）', () => {
  it('能从录制步骤与抓包自动抽取参数、脱敏敏感头、过滤静态资源并产出 SKILL.md', async () => {
    const compiled = await compileRecordedSkill({
      name: '查询订单详情',
      description: '输入订单号查询后台订单状态',
      startUrl: 'https://erp.example.cn/orders',
      steps: [
        { tool: 'browser_type', arguments: { selector: '#order-input', text: 'ORD20261214' }, timestamp: 1 },
        { tool: 'browser_click', arguments: { selector: '#search-btn' }, timestamp: 2 },
      ],
      capturedRequests: [
        {
          method: 'GET',
          url: 'https://erp.example.cn/static/logo.png',
          resourceType: 'image',
          headers: {},
        },
        {
          method: 'POST',
          url: 'https://erp.example.cn/api/v1/orders/search?keyword=ORD20261214',
          resourceType: 'xhr',
          headers: {
            'Content-Type': 'application/json',
            Authorization: 'Bearer secret-token',
            Cookie: 'sid=123',
            'X-Tenant': 'cn-hz',
          },
          postData: JSON.stringify({ orderNo: 'ORD20261214' }),
          status: 200,
        },
      ],
    })

    expect(compiled.spec.apiSteps).toHaveLength(1)
    expect(compiled.spec.apiSteps[0].headers?.Authorization).toBeUndefined()
    expect(compiled.spec.apiSteps[0].headers?.Cookie).toBeUndefined()
    expect(compiled.spec.apiSteps[0].headers?.['Content-Type']).toBe('application/json')
    expect(compiled.spec.params.length).toBeGreaterThan(0)
    expect(compiled.skillMd).toContain('name: 查询订单详情')
    expect(compiled.skillMd).toContain('Tier 1')
    expect(compiled.skillMd).toContain('Tier 3')
  })

  it('Tier 1 API 极速执行成功时直接返回；失败时自动降级到 Tier 2 DOM 并支持 Tier 3 视觉接管', async () => {
    const skill: Skill = {
      id: 'sk_1',
      name: '查询订单',
      description: '查询订单',
      createdAt: 1,
      updatedAt: 1,
      invokeCount: 0,
      steps: [],
      apiEndpoints: ['https://erp.example.cn/api/order'],
      tags: [],
      source: 'recorded',
      hybridSpec: {
        version: 1,
        visionGoal: '查询订单状态',
        params: [{ name: 'orderNo', description: '订单号', defaultValue: 'ORD1' }],
        apiSteps: [
          {
            method: 'POST',
            urlTemplate: 'https://erp.example.cn/api/order',
            bodyTemplate: '{"orderNo":"{{orderNo}}"}',
          },
        ],
        parameterizedSteps: [{ tool: 'browser_click', arguments: { selector: '#btn-{{orderNo}}' }, timestamp: 1 }],
        compiledAt: Date.now(),
      },
    }

    // Tier 1 成功
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => '{"status":"shipped","orderNo":"ORD999"}',
    }) as unknown as typeof fetch

    const okRes = await executeHybridSkill(skill, 'tc_1', { orderNo: 'ORD999' }, undefined)
    expect(okRes.success).toBe(true)
    expect(okRes.metadata?.tier).toBe('api')
    expect(okRes.content).toContain('ORD999')

    // Tier 1 返回 500 → 自动降级 Tier 2（执行器失败）→ 触发 Tier 3 视觉降级提示
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => 'Internal Error',
    }) as unknown as typeof fetch

    const fallbackRes = await executeHybridSkill(
      skill,
      'tc_2',
      { orderNo: 'ORD999' },
      undefined,
      undefined,
      undefined,
      undefined,
      async () => { throw new Error('selector not found') },
    )
    expect(fallbackRes.content).toContain('Tier 2')
    expect(fallbackRes.content).toContain('Tier 3')
  })
})

describe('创新 #2：Git Worktree 隔离沙箱 + 国产 IM 桥接', () => {
  it('真实 Git 仓库可创建 Worktree 沙箱、检测变更并一键合并回主分支', { timeout: 40_000 }, async () => {
    const repoDir = mkdtempSync(join(tmpdir(), 'ximo-wt-repo-'))
    try {
      execFileSync('git', ['init'], { cwd: repoDir })
      execFileSync('git', ['config', 'user.email', 'test@ximo.cn'], { cwd: repoDir })
      execFileSync('git', ['config', 'user.name', 'XimoTest'], { cwd: repoDir })
      writeFileSync(join(repoDir, 'README.md'), 'init\n', 'utf-8')
      execFileSync('git', ['add', '.'], { cwd: repoDir })
      execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir })

      const wt = await createWorktreeSandbox(repoDir, 'ins_demo_01')
      expect(wt).not.toBeNull()
      writeFileSync(join(wt!.worktreePath, 'feature.ts'), 'export const ok = true\n', 'utf-8')

      const diff = await inspectWorktreeDiff(wt!.worktreePath)
      expect(diff.changedFiles).toBeGreaterThanOrEqual(1)

      const merged = await mergeWorktreeSandbox(wt!)
      expect(merged.ok).toBe(true)
      expect(readFileSync(join(repoDir, 'feature.ts'), 'utf-8')).toContain('export const ok = true')
    } finally {
      rmSync(repoDir, { recursive: true, force: true })
    }
  })

  it('飞书与钉钉 IM 桥接正确生成加签字段与推送载荷', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = []
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) })
      return { ok: true, status: 200, json: async () => ({ code: 0 }), text: async () => '{"code":0}' } as Response
    }) as unknown as typeof fetch

    const fsRes = await testImBridge({
      enabled: true,
      platform: 'feishu',
      webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test',
      secret: 'fs-secret',
    })
    expect(fsRes.ok).toBe(true)
    expect(calls[0].body.msg_type).toBe('interactive')
    expect(typeof calls[0].body.sign).toBe('string')

    const dtRes = await testImBridge({
      enabled: true,
      platform: 'dingtalk',
      webhookUrl: 'https://oapi.dingtalk.com/robot/send?access_token=abc',
      secret: 'SEC_test_secret',
    })
    expect(dtRes.ok).toBe(true)
    expect(calls[1].url).toContain('timestamp=')
    expect(calls[1].url).toContain('sign=')
    expect(calls[1].body.msg_type ?? calls[1].body.msgtype).toBe('markdown')
  })
})

describe('创新 #3：本地智能体记忆湖（RRF 混合检索 + 四层治理 + 文件夹挂载）', () => {
  it('端侧语义向量支持中文跨词同义召回，且 RRF 正确融合 BM25 与向量排序', async () => {
    const v1 = hashSemanticVector('登录绕过处理方案')
    const v2 = hashSemanticVector('鉴权漏洞排查与修复')
    const v3 = hashSemanticVector('下午茶咖啡机清洗流程')
    expect(cosineSimilarity(v1, v2)).toBeGreaterThan(cosineSimilarity(v1, v3))

    const fused = rrfFuse(
      [{ id: 'docA', score: 10 }, { id: 'docB', score: 5 }],
      [{ id: 'docB', score: 0.9 }, { id: 'docC', score: 0.8 }]
    )
    expect(fused[0].id).toBe('docB')

    await addKnowledge('coding', {
      title: '后端鉴权漏洞排查手册',
      content: '检查 JWT 校验中间件与越权访问边界。',
      tags: ['安全', '鉴权'],
    })
    const res = await searchKnowledge('coding', '登录绕过', 1, 5)
    expect(res.results.some((r) => r.title.includes('鉴权漏洞'))).toBe(true)
  })

  it('四层记忆湖自动检测同层语义冲突合并，且支持只读挂载本地目录检索', async () => {
    const first = await upsertMemoryFact('coding', {
      layer: 'preferences',
      content: '代码评审时优先输出中文简明结论和风险等级',
    })
    expect(first.merged).toBe(false)

    const second = await upsertMemoryFact('coding', {
      layer: 'preferences',
      content: '代码评审时优先输出中文简明结论与风险等级清单',
    })
    expect(second.merged).toBe(true)

    const all = await loadMemoryFacts('coding')
    expect(all.length).toBe(1)

    const recalled = await queryRelevantMemories('coding', '代码评审输出习惯', 5)
    expect(recalled[0].id).toBe(second.fact.id)

    const mountDir = mkdtempSync(join(tmpdir(), 'ximo-mount-docs-'))
    try {
      writeFileSync(join(mountDir, 'deploy-guide.md'), '# 生产发布规范\n灰度发布前必须执行数据库备份与容器健康检查。\n', 'utf-8')
      const idxRes = await indexMountedFolder(mountDir)
      expect(idxRes.fileCount).toBe(1)
      expect(idxRes.chunkCount).toBeGreaterThanOrEqual(1)

      const hits = await searchMountedFolders('上线灰度检查', 3)
      expect(hits.length).toBeGreaterThan(0)
      expect(hits[0].relPath).toBe('deploy-guide.md')
      await removeMountedFolderIndex(mountDir)
    } finally {
      rmSync(mountDir, { recursive: true, force: true })
    }
  })
})

describe('创新 #4：MCP 2.0 Streamable HTTP + Skills over MCP + 渐进式按需加载', () => {
  it('Streamable HTTP 正确追踪 Mcp-Session-Id、解析 SSE 响应并在 close 时发送 DELETE', async () => {
    const sseBody = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":[{"name":"search"}]}}\n\n'
    const parsed = parseSseJsonRpc(sseBody, 1)
    expect(parsed?.id).toBe(1)

    const seenHeaders: Array<Record<string, string>> = []
    const methods: string[] = []
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      methods.push(init?.method || 'GET')
      seenHeaders.push((init?.headers || {}) as Record<string, string>)
      return {
        ok: true,
        status: 200,
        headers: new Headers({
          'content-type': 'text/event-stream',
          'Mcp-Session-Id': 'sess-2026-xyz',
        }),
        text: async () => sseBody,
      } as Response
    }) as unknown as typeof fetch

    const transport = new McpStreamableHttpTransport('https://mcp.example.cn/mcp')
    const r1 = await transport.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    expect(r1).toEqual({ tools: [{ name: 'search' }] })
    expect(transport.currentSessionId).toBe('sess-2026-xyz')

    await transport.send({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    expect(seenHeaders[1]['Mcp-Session-Id']).toBe('sess-2026-xyz')

    await transport.close()
    expect(methods[methods.length - 1]).toBe('DELETE')
  })

  it('extractMcpSkills 提取远程技能指令，McpDiscoverTool 支持按需检索与动态加载 Schema', async () => {
    const fakeClient = {
      listResources: async () => [{ uri: 'skill://feishu/weekly-report/SKILL.md', name: '周报技能' }],
      readResource: async () => '每周五汇总飞书项目进度并生成周报。',
      listPrompts: async () => [{ name: 'deploy_workflow', description: '发布 SOP 工作流' }],
      getPrompt: async () => '先跑单测再构建 Docker 镜像。',
    }
    const skills = await extractMcpSkills(fakeClient, 'feishu-mcp')
    expect(skills).toHaveLength(2)
    expect(skills[0].instruction).toContain('周报')

    const defs = Array.from({ length: 16 }, (_, i) => ({
      name: `mcp__tool_${i}`,
      description: i === 7 ? '查询飞书多维表格记录' : `通用外部工具 ${i}`,
      parameters: { type: 'object' as const, properties: {} },
    }))
    const discover = new McpDiscoverTool(defs)
    const listRes = await discover.execute({ id: 'c1', name: 'mcp_discover', arguments: { action: 'list', query: '多维表格' } })
    expect(listRes.success).toBe(true)
    expect(listRes.content).toContain('mcp__tool_7')

    const loadRes = await discover.execute({
      id: 'c2',
      name: 'mcp_discover',
      arguments: { action: 'load', toolNames: ['mcp__tool_7'] },
    })
    expect(loadRes.success).toBe(true)
    expect((loadRes.metadata?.loadedToolDefinitions as Array<{ name: string }>)[0].name).toBe('mcp__tool_7')
  })
})

describe('创新 #6：国产多模型智能成本/隐私/容灾路由', () => {
  beforeEach(async () => {
    await resetRouterStats()
  })

  it('按任务意图分流（桌面→V4.1-Flash、/plan→V4 Pro、涉密→端侧 Ollama）并记录真实省钱遥测', async () => {
    const settings = makeTestSettings()

    const flashRoute = await routeModelDecision({
      settings,
      requestedModel: DS_MODEL_PRO,
      mode: 'office',
      messages: [{ role: 'user', content: '帮我截图并总结一下当前窗口的表格要点' }],
      hasDesktopTools: true,
    })
    expect(flashRoute.model).toBe(DS_MODEL_FLASH)
    expect(flashRoute.category).toBe('flash_offload')

    const proRoute = await routeModelDecision({
      settings,
      requestedModel: DS_MODEL_FLASH,
      mode: 'coding',
      messages: [{ role: 'user', content: '/plan 重新设计多租户权限与并发架构' }],
    })
    expect(proRoute.model).toBe(DS_MODEL_PRO)
    expect(proRoute.category).toBe('pro_escalate')

    const localRoute = await routeModelDecision({
      settings,
      requestedModel: DS_MODEL_PRO,
      mode: 'office',
      messages: [{ role: 'user', content: '这是涉密合同和私钥清单，请仅本地处理脱敏摘要' }],
    })
    expect(localRoute.provider.id).toBe('local-ollama')
    expect(localRoute.category).toBe('privacy_local')

    const stats = await getRouterStats()
    expect(stats.flashOffloaded).toBe(1)
    expect(stats.proEscalated).toBe(1)
    expect(stats.privacyLocal).toBe(1)
    expect(stats.estimatedSavedCny).toBeGreaterThan(0)
  })

  it('主通道遭遇 429 限流时自动熔断并无缝切换至国产备胎服务商', async () => {
    const settings = makeTestSettings()
    const breaker = new FailoverCircuitBreaker(60_000)
    const primary = (await routeModelDecision({
      settings,
      requestedModel: DS_MODEL_FLASH,
      mode: 'coding',
      messages: [{ role: 'user', content: '普通对话' }],
      breaker,
    })).provider

    const attempted: string[] = []
    const result = await runWithProviderFailover(
      settings,
      primary,
      DS_MODEL_FLASH,
      async (prov, model) => {
        attempted.push(`${prov.id}:${model}`)
        if (prov.id === 'deepseek') {
          throw new Error('HTTP 429 Too Many Requests: rate limit exceeded')
        }
        return `ok-from-${prov.id}`
      }
    )

    expect(result).toBe('ok-from-qwen-backup')
    expect(attempted).toEqual(['deepseek:deepseek-flash', 'qwen-backup:qwen3-coder-plus'])

    const stats = await getRouterStats()
    expect(stats.failoverCount).toBe(1)
  })
})
