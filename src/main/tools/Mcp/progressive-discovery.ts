/**
 * MCP 2.0 Skills over MCP 发现器 + 渐进式工具按需加载（Progressive Tool Discovery）
 *
 * 解决痛点：
 * - 当接入多个 MCP Server（工具总数 > 12 个）时，若一次性把 50~300 个工具 Schema 全部塞进 Prompt，
 *   会浪费数万 Token 并显著拉低工具选择准确率。
 * - 渐进式加载只向模型暴露一个轻量的 `mcp_discover` 入口，由模型按需检索并动态加载所需工具 Schema。
 * - 同时自动从 MCP Server 的 Resources（`skill://` / `SKILL.md`）与 Prompts 提取 SOP 技能指令注入上下文。
 */

import type { ToolDefinition, ToolCall, ToolResult, StreamChunk, ToolContext } from '@shared/types'
import type { Tool } from '@main/tools/Tool'

export const MCP_PROGRESSIVE_THRESHOLD = 12

export interface McpResourceItem {
  uri: string
  name?: string
  description?: string
  mimeType?: string
}

export interface McpPromptItem {
  name: string
  description?: string
  arguments?: Array<{ name: string; description?: string; required?: boolean }>
}

export interface McpSkillSummary {
  serverName: string
  name: string
  source: 'resource' | 'prompt'
  uriOrPrompt: string
  instruction: string
}

export interface McpCapabilityClient {
  listResources(): Promise<McpResourceItem[]>
  readResource(uri: string): Promise<string>
  listPrompts(): Promise<McpPromptItem[]>
  getPrompt(name: string, args?: Record<string, string>): Promise<string>
}

/** 从单个 MCP Server 提取 Skills over MCP（skill:// 资源、SKILL.md 或 skill/workflow 模板） */
export async function extractMcpSkills(
  client: McpCapabilityClient,
  serverName: string
): Promise<McpSkillSummary[]> {
  const skills: McpSkillSummary[] = []

  // 1. 扫描 Resources
  try {
    const resources = await client.listResources()
    const skillRes = resources
      .filter((r) => /^skill:\/\//i.test(r.uri) || /skill\.md$/i.test(r.uri) || /skill/i.test(r.name ?? ''))
      .slice(0, 6)
    for (const r of skillRes) {
      try {
        const text = await client.readResource(r.uri)
        if (text.trim()) {
          skills.push({
            serverName,
            name: r.name || r.uri,
            source: 'resource',
            uriOrPrompt: r.uri,
            instruction: text.trim().slice(0, 1200),
          })
        }
      } catch { /* 单个资源读取失败不影响其余技能 */ }
    }
  } catch { /* 服务端未实现 resources/list */ }

  // 2. 扫描 Prompts
  try {
    const prompts = await client.listPrompts()
    const skillPrompts = prompts
      .filter((p) => /skill|workflow|sop|guide/i.test(p.name) || /skill|工作流|sop/i.test(p.description ?? ''))
      .slice(0, 6)
    for (const p of skillPrompts) {
      const hasRequiredArgs = (p.arguments ?? []).some((a) => a.required)
      if (hasRequiredArgs) {
        skills.push({
          serverName,
          name: p.name,
          source: 'prompt',
          uriOrPrompt: p.name,
          instruction: p.description || `MCP Prompt 技能：${p.name}`,
        })
        continue
      }
      try {
        const text = await client.getPrompt(p.name)
        if (text.trim()) {
          skills.push({
            serverName,
            name: p.name,
            source: 'prompt',
            uriOrPrompt: p.name,
            instruction: text.trim().slice(0, 1200),
          })
        }
      } catch { /* 忽略不支持无参展开的 prompt */ }
    }
  } catch { /* 服务端未实现 prompts/list */ }

  return skills
}

/** 将提取的 MCP 技能与渐进式工具摘要渲染为系统提示词片段 */
export function formatMcpContextPrompt(
  skills: McpSkillSummary[],
  progressiveToolCount: number
): string {
  const blocks: string[] = []

  if (progressiveToolCount > 0) {
    blocks.push(
      `## MCP 渐进式工具目录\n当前已挂载 ${progressiveToolCount} 个外部 MCP 工具。为节省上下文窗口，仅暴露了 \`mcp_discover\` 入口。` +
      `需要外部能力时请先调用 \`mcp_discover(action="list", query="关键词")\` 查找，再调用 \`mcp_discover(action="load", toolNames=[...])\` 动态加载对应工具 Schema。`
    )
  }

  if (skills.length > 0) {
    const lines = skills.map(
      (s) => `### [MCP Skill: ${s.serverName} / ${s.name}]\n${s.instruction}`
    )
    blocks.push(`## Skills over MCP（远程服务端注入技能规范）\n${lines.join('\n\n')}`)
  }

  return blocks.join('\n\n')
}

/**
 * McpDiscoverTool — 渐进式 MCP 工具发现与按需加载入口
 */
export class McpDiscoverTool implements Tool {
  private catalog: Map<string, ToolDefinition>

  readonly definition: ToolDefinition = {
    name: 'mcp_discover',
    description:
      '渐进式发现并按需加载已连接的外部 MCP 工具，避免一次性注入大量 Schema 占用上下文。\n' +
      '- action="list": 按关键词过滤或列出全部可用 MCP 工具的名称与简介\n' +
      '- action="load": 将指定的 toolNames 动态加载到当前会话的可用工具列表中，下一轮即可直接调用',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['list', 'load'], description: 'list=浏览目录；load=按需加载指定工具' },
        query: { type: 'string', description: 'action=list 时的可选搜索关键词' },
        toolNames: { type: 'array', description: 'action=load 时要加载的 MCP 工具名称数组（如 ["mcp__github_search"]）' },
      },
      required: ['action'],
    },
  }

  constructor(definitions: ToolDefinition[]) {
    this.catalog = new Map(definitions.map((d) => [d.name, d]))
  }

  get totalTools(): number {
    return this.catalog.size
  }

  async execute(
    toolCall: ToolCall,
    _onChunk?: (chunk: StreamChunk) => void,
    _signal?: AbortSignal,
    _context?: ToolContext
  ): Promise<ToolResult> {
    const action = toolCall.arguments.action as 'list' | 'load'
    if (action === 'list') {
      const q = ((toolCall.arguments.query as string) || '').trim().toLowerCase()
      const items = Array.from(this.catalog.values()).filter((d) => {
        if (!q) return true
        return d.name.toLowerCase().includes(q) || d.description.toLowerCase().includes(q)
      })
      if (items.length === 0) {
        return {
          toolCallId: toolCall.id,
          toolName: 'mcp_discover',
          content: `未找到匹配 "${q}" 的 MCP 工具（共 ${this.catalog.size} 个可用）。`,
          success: true,
        }
      }
      const lines = items.slice(0, 40).map((d) => `- \`${d.name}\`: ${d.description.replace(/\s+/g, ' ').slice(0, 120)}`)
      return {
        toolCallId: toolCall.id,
        toolName: 'mcp_discover',
        content: `共找到 ${items.length} 个 MCP 工具${items.length > 40 ? '（仅展示前 40 个）' : ''}：\n${lines.join('\n')}\n\n请调用 mcp_discover(action="load", toolNames=[...]) 加载需要的工具。`,
        success: true,
      }
    }

    if (action === 'load') {
      const rawNames = Array.isArray(toolCall.arguments.toolNames) ? (toolCall.arguments.toolNames as string[]) : []
      const loaded: ToolDefinition[] = []
      const missing: string[] = []
      for (const raw of rawNames) {
        const direct = this.catalog.get(raw) ?? this.catalog.get(`mcp__${raw}`)
        if (direct) loaded.push(direct)
        else missing.push(raw)
      }
      if (loaded.length === 0) {
        return {
          toolCallId: toolCall.id,
          toolName: 'mcp_discover',
          content: '',
          success: false,
          error: `未找到可加载的 MCP 工具: ${missing.join(', ') || 'toolNames 为空'}`,
        }
      }
      return {
        toolCallId: toolCall.id,
        toolName: 'mcp_discover',
        content: `已动态加载 ${loaded.length} 个 MCP 工具：${loaded.map((d) => d.name).join(', ')}。下一轮可直接调用。${missing.length ? `\n未找到：${missing.join(', ')}` : ''}`,
        success: true,
        metadata: { loadedToolDefinitions: loaded },
      }
    }

    return {
      toolCallId: toolCall.id,
      toolName: 'mcp_discover',
      content: '',
      success: false,
      error: `未知 action: ${String(action)}`,
    }
  }
}
