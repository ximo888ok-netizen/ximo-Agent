import { readFile } from 'fs/promises'
import { resolve, relative, extname } from 'path'
import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'
import { collectSourceFiles, extractSymbols } from './project-index-symbols'

interface RankedModule {
  path: string
  exports: string[]
  classes: string[]
  functions: string[]
  interfaces: string[]
  inboundRefs: number
  imports: string[]
}

/**
 * RepoMapTool — 依赖权重排序的紧凑仓库骨架图（对标 Aider / Cursor RepoMap）
 *
 * 通过解析跨文件 import/symbol 被引用频次，将十万行仓库浓缩为按核心度排序的
 * 紧凑符号骨架图，让 Agent 在第 1 轮工具调用即可精准锁定架构中枢文件。
 */
export class RepoMapTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'repo_map',
    description:
      '生成按跨文件引用权重排序的紧凑仓库骨架图（RepoMap）。自动识别项目中最核心的枢纽模块及其导出函数/类/接口，支持按目录或关键词聚焦，帮助 1 轮看清大型代码库全貌。',
    parameters: {
      type: 'object',
      properties: {
        dirPath: {
          type: 'string',
          description: '项目根目录路径，默认为当前工作目录',
          default: '.'
        },
        focus: {
          type: 'string',
          description: '可选聚焦路径片段或关键词（如 "deepseek"、"components/coding"），优先提升相关模块权重'
        },
        maxFiles: {
          type: 'number',
          description: '最多展示的核心模块数（默认 45，最大 120）',
          default: 45
        }
      },
      required: []
    }
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const dirPath = resolve((toolCall.arguments.dirPath as string) || '.')
    const focus = ((toolCall.arguments.focus as string) || '').trim().toLowerCase()
    const maxFiles = Math.max(10, Math.min(120, Number(toolCall.arguments.maxFiles) || 45))

    onChunk?.({ toolStatus: 'calling', toolName: 'repo_map' })

    try {
      const files = await collectSourceFiles(dirPath, signal)
      const modules: RankedModule[] = []
      const allImportsText: string[] = []

      for (const f of files) {
        if (signal?.aborted) break
        let content = ''
        try {
          content = await readFile(f, 'utf-8')
        } catch {
          continue
        }
        const rel = relative(dirPath, f).replace(/\\/g, '/')
        const ext = extname(f)
        const syms = extractSymbols(content, ext)

        // 提取 import/from/use 依赖路径片段
        const imports: string[] = []
        const importRe = /(?:import\s+[\s\S]*?from\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\)|from\s+([\w.]+)\s+import)/g
        let m: RegExpExecArray | null
        while ((m = importRe.exec(content)) !== null) {
          const dep = (m[1] || m[2] || m[3] || '').trim()
          if (dep) imports.push(dep)
        }
        allImportsText.push(imports.join(' '))

        modules.push({
          path: rel,
          exports: syms.exports,
          classes: syms.classes,
          functions: syms.functions,
          interfaces: syms.interfaces,
          inboundRefs: 0,
          imports,
        })
      }

      const corpus = allImportsText.join('\n')
      for (const mod of modules) {
        const stem = mod.path.replace(/\.[^.]+$/, '').split('/').pop() || ''
        if (!stem || stem === 'index' || stem === 'types') {
          const parentStem = mod.path.split('/').slice(-2, -1)[0] || stem
          const re = new RegExp(`\\b${parentStem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g')
          mod.inboundRefs = (corpus.match(re) || []).length
        } else {
          const re = new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'g')
          mod.inboundRefs = (corpus.match(re) || []).length
        }
        if (focus && mod.path.toLowerCase().includes(focus)) {
          mod.inboundRefs += 100
        }
      }

      modules.sort((a, b) => {
        const scoreA = a.inboundRefs * 3 + a.exports.length + a.classes.length * 2 + a.interfaces.length
        const scoreB = b.inboundRefs * 3 + b.exports.length + b.classes.length * 2 + b.interfaces.length
        return scoreB - scoreA
      })

      const top = modules.slice(0, maxFiles)
      const lines = [
        `## 🗺️ 仓库核心架构骨架图（RepoMap · 共扫描 ${modules.length} 个源码文件，展示前 ${top.length} 个核心模块）`,
        focus ? `> 聚焦过滤：\`${focus}\`` : '',
        '',
      ].filter(Boolean)

      for (const m of top) {
        const parts: string[] = []
        if (m.classes.length) parts.push(`class: ${m.classes.slice(0, 4).join(', ')}`)
        if (m.interfaces.length) parts.push(`interface: ${m.interfaces.slice(0, 5).join(', ')}`)
        if (m.functions.length) parts.push(`fn: ${m.functions.slice(0, 6).join(', ')}`)
        if (parts.length === 0 && m.exports.length) parts.push(`export: ${m.exports.slice(0, 6).join(', ')}`)
        const refBadge = m.inboundRefs > 0 ? ` (refs:${m.inboundRefs >= 100 ? m.inboundRefs - 100 : m.inboundRefs})` : ''
        lines.push(`- \`${m.path}\`${refBadge}${parts.length ? ` — ${parts.join(' | ')}` : ''}`)
      }

      return {
        toolCallId: toolCall.id,
        toolName: 'repo_map',
        content: lines.join('\n'),
        success: true,
        displayType: 'text',
        metadata: { totalFiles: modules.length, shown: top.length },
      }
    } catch (e) {
      return {
        toolCallId: toolCall.id,
        toolName: 'repo_map',
        content: '',
        success: false,
        error: `生成 RepoMap 失败: ${(e as Error).message}`,
      }
    }
  }
}
