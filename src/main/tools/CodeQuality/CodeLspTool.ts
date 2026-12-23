import { resolve, relative, join, extname } from 'path'
import { existsSync, readFileSync } from 'fs'
import { execFile } from 'child_process'
import { promisify } from 'util'
import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'
import { collectSourceFiles } from './project-index-symbols'

const execFileAsync = promisify(execFile)

type LspAction = 'diagnostics' | 'definition' | 'references' | 'symbols'

/**
 * CodeLspTool — 编译级语义诊断与符号追踪引擎
 *
 * - TypeScript / JavaScript：直接复用项目内置 `typescript` Compiler API（零外部进程开销），
 *   毫秒级提供真实类型诊断（精确 file:line:col [TSxxxx]）、精确定义定位与全仓库 AST 符号引用。
 * - Python / Rust / Go：按需调用本地 `py_compile` / `cargo check --message-format=short` / `go vet` 返回真实编译诊断。
 */
export class CodeLspTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'code_lsp',
    description:
      '编译级代码语义引擎：提供真实类型/语法诊断（diagnostics）、符号定义与签名定位（definition）、全仓库 AST 引用追踪（references）和单文件大纲（symbols）。\n' +
      '修改接口、重命名函数或修复类型错误前，优先用本工具精确查清所有引用与编译报错，比盲目文本搜索快且零误报。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['diagnostics', 'definition', 'references', 'symbols'],
          description: '操作类型：diagnostics=获取真实编译/类型错误；definition=查找符号定义与签名；references=追踪全仓库真实引用；symbols=提取单文件 AST 符号大纲'
        },
        dirPath: {
          type: 'string',
          description: '项目根目录路径，默认为当前工作目录',
          default: '.'
        },
        filePath: {
          type: 'string',
          description: '目标文件路径（diagnostics 可选按文件过滤；symbols 必填）'
        },
        symbol: {
          type: 'string',
          description: '要查询的符号名（definition / references 必填），如 agentLoop、ChatMessage'
        },
        tsconfigPath: {
          type: 'string',
          description: '可选自定义 tsconfig 路径（默认自动发现 tsconfig.json / tsconfig.node.json / tsconfig.web.json）'
        }
      },
      required: ['action']
    }
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const action = (toolCall.arguments.action as LspAction) || 'diagnostics'
    const dirPath = resolve((toolCall.arguments.dirPath as string) || '.')
    const filePath = toolCall.arguments.filePath ? resolve(dirPath, toolCall.arguments.filePath as string) : ''
    const symbol = ((toolCall.arguments.symbol as string) || '').trim()
    const tsconfigArg = (toolCall.arguments.tsconfigPath as string) || ''

    onChunk?.({ toolStatus: 'calling', toolName: 'code_lsp' })

    try {
      switch (action) {
        case 'diagnostics':
          return await this.runDiagnostics(toolCall.id, dirPath, filePath, tsconfigArg, signal)
        case 'definition':
          if (!symbol) return this.error(toolCall.id, 'definition 操作需要 symbol 参数')
          return await this.findSymbolAST(toolCall.id, dirPath, symbol, 'definition', signal)
        case 'references':
          if (!symbol) return this.error(toolCall.id, 'references 操作需要 symbol 参数')
          return await this.findSymbolAST(toolCall.id, dirPath, symbol, 'references', signal)
        case 'symbols':
          if (!filePath) return this.error(toolCall.id, 'symbols 操作需要 filePath 参数')
          return await this.listFileSymbols(toolCall.id, dirPath, filePath)
        default:
          return this.error(toolCall.id, `不支持的操作: ${action}`)
      }
    } catch (e) {
      return this.error(toolCall.id, `语义分析失败: ${(e as Error).message}`)
    }
  }

  private async loadTs(): Promise<typeof import('typescript') | null> {
    try {
      const mod = await import('typescript')
      return (mod.default ?? mod) as typeof import('typescript')
    } catch {
      return null
    }
  }

  private discoverTsConfigs(dirPath: string, explicit?: string): string[] {
    if (explicit) {
      const p = resolve(dirPath, explicit)
      return existsSync(p) ? [p] : []
    }
    const candidates = ['tsconfig.node.json', 'tsconfig.web.json', 'tsconfig.app.json', 'tsconfig.json']
    const found: string[] = []
    for (const c of candidates) {
      const p = join(dirPath, c)
      if (existsSync(p)) found.push(p)
    }
    // 若同时存在 node/web 子配置与根引用 tsconfig.json，优先跑子配置避免 references 空编译
    if (found.length > 1 && found.includes(join(dirPath, 'tsconfig.json'))) {
      return found.filter((p) => p !== join(dirPath, 'tsconfig.json'))
    }
    return found
  }

  private async runDiagnostics(
    toolCallId: string,
    dirPath: string,
    targetFile: string,
    tsconfigArg: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const started = Date.now()

    // 1. TypeScript / JavaScript 项目：使用 TS Compiler API 真实诊断
    const tsConfigs = this.discoverTsConfigs(dirPath, tsconfigArg)
    if (tsConfigs.length > 0 && (!targetFile || /\.(tsx?|mts|cts|jsx?)$/i.test(targetFile))) {
      const ts = await this.loadTs()
      if (ts) {
        const items: Array<{ file: string; line: number; col: number; code: number; severity: string; message: string }> = []
        for (const cfgPath of tsConfigs) {
          if (signal?.aborted) break
          const readRes = ts.readConfigFile(cfgPath, (p) => readFileSync(p, 'utf-8'))
          if (readRes.error) continue
          const parsed = ts.parseJsonConfigFileContent(readRes.config, ts.sys, dirPath)
          const options = { ...parsed.options, noEmit: true, incremental: false, composite: false }
          const program = ts.createProgram({ rootNames: parsed.fileNames, options })

          const sourceFiles = targetFile
            ? program.getSourceFiles().filter((sf) => resolve(sf.fileName).toLowerCase() === targetFile.toLowerCase())
            : undefined

          const diags = sourceFiles && sourceFiles.length > 0
            ? sourceFiles.flatMap((sf) => [
                ...program.getSyntacticDiagnostics(sf),
                ...program.getSemanticDiagnostics(sf),
              ])
            : ts.getPreEmitDiagnostics(program)

          for (const d of diags) {
            if (d.file && d.start !== undefined) {
              const pos = d.file.getLineAndCharacterOfPosition(d.start)
              const rel = relative(dirPath, d.file.fileName).replace(/\\/g, '/')
              if (targetFile && resolve(d.file.fileName).toLowerCase() !== targetFile.toLowerCase()) continue
              items.push({
                file: rel,
                line: pos.line + 1,
                col: pos.character + 1,
                code: d.code,
                severity: d.category === ts.DiagnosticCategory.Error ? 'error' : 'warning',
                message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
              })
            } else if (!targetFile) {
              items.push({
                file: relative(dirPath, cfgPath).replace(/\\/g, '/'),
                line: 0,
                col: 0,
                code: d.code,
                severity: 'error',
                message: ts.flattenDiagnosticMessageText(d.messageText, ' '),
              })
            }
          }
        }

        // 去重（多个 tsconfig 可能共享 src/shared）
        const seen = new Set<string>()
        const deduped = items.filter((it) => {
          const k = `${it.file}:${it.line}:${it.col}:${it.code}`
          if (seen.has(k)) return false
          seen.add(k)
          return true
        })

        const elapsedMs = Date.now() - started
        if (deduped.length === 0) {
          return {
            toolCallId,
            toolName: 'code_lsp',
            content: `✅ TypeScript 编译级诊断通过（0 个错误，耗时 ${elapsedMs}ms，配置：${tsConfigs.map((c) => relative(dirPath, c)).join(', ')}）`,
            success: true,
            displayType: 'text',
            metadata: { errorCount: 0, elapsedMs },
          }
        }

        const lines = [
          `## 🩺 TypeScript 编译诊断（共 ${deduped.length} 处问题，耗时 ${elapsedMs}ms）`,
          '',
          ...deduped.slice(0, 80).map((it) =>
            `- **${it.file}:${it.line}:${it.col}** \`TS${it.code}\` [${it.severity}] ${it.message}`
          ),
        ]
        if (deduped.length > 80) lines.push(`\n... 还有 ${deduped.length - 80} 条诊断已省略`)

        return {
          toolCallId,
          toolName: 'code_lsp',
          content: lines.join('\n'),
          success: true,
          displayType: 'text',
          metadata: { errorCount: deduped.length, elapsedMs, diagnostics: deduped.slice(0, 80) },
        }
      }
    }

    // 2. Rust 项目兜底：cargo check --message-format=short
    if (existsSync(join(dirPath, 'Cargo.toml'))) {
      return await this.runExternalCheck(toolCallId, 'cargo', ['check', '--message-format=short'], dirPath, 'Rust (cargo check)', signal)
    }

    // 3. Go 项目兜底：go vet ./...
    if (existsSync(join(dirPath, 'go.mod'))) {
      return await this.runExternalCheck(toolCallId, 'go', ['vet', './...'], dirPath, 'Go (go vet)', signal)
    }

    // 4. Python 单文件语法诊断
    if (targetFile && extname(targetFile) === '.py') {
      return await this.runExternalCheck(toolCallId, 'python', ['-m', 'py_compile', targetFile], dirPath, 'Python (py_compile)', signal)
    }

    return {
      toolCallId,
      toolName: 'code_lsp',
      content: '当前目录未检测到 tsconfig.json / Cargo.toml / go.mod，无法执行编译级诊断。',
      success: true,
      displayType: 'text',
    }
  }

  private async runExternalCheck(
    toolCallId: string,
    bin: string,
    args: string[],
    cwd: string,
    label: string,
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const started = Date.now()
    try {
      const { stdout, stderr } = await execFileAsync(bin, args, { cwd, timeout: 45_000, windowsHide: true, signal })
      const out = `${stdout}\n${stderr}`.trim()
      return {
        toolCallId,
        toolName: 'code_lsp',
        content: `✅ ${label} 诊断通过（耗时 ${Date.now() - started}ms）${out ? `\n\`\`\`\n${out.slice(0, 2000)}\n\`\`\`` : ''}`,
        success: true,
        displayType: 'text',
      }
    } catch (e) {
      const err = e as { stdout?: string; stderr?: string; message?: string }
      const out = `${err.stdout || ''}\n${err.stderr || ''}`.trim() || err.message || '执行失败'
      return {
        toolCallId,
        toolName: 'code_lsp',
        content: `## 🩺 ${label} 诊断发现问题（耗时 ${Date.now() - started}ms）\n\`\`\`\n${out.slice(0, 6000)}\n\`\`\``,
        success: true,
        displayType: 'text',
        metadata: { hasErrors: true },
      }
    }
  }

  private async findSymbolAST(
    toolCallId: string,
    dirPath: string,
    symbol: string,
    mode: 'definition' | 'references',
    signal?: AbortSignal
  ): Promise<ToolResult> {
    const ts = await this.loadTs()
    const files = await collectSourceFiles(dirPath, signal)
    const hits: Array<{ file: string; line: number; col: number; kind: string; preview: string }> = []

    for (const f of files) {
      if (signal?.aborted) break
      let content = ''
      try {
        content = readFileSync(f, 'utf-8')
      } catch {
        continue
      }
      if (!content.includes(symbol)) continue
      const rel = relative(dirPath, f).replace(/\\/g, '/')
      const lines = content.split('\n')

      if (ts && /\.(tsx?|mts|cts|jsx?)$/i.test(f)) {
        const scriptKind = f.endsWith('.tsx')
          ? ts.ScriptKind.TSX
          : f.endsWith('.jsx')
            ? ts.ScriptKind.JSX
            : f.endsWith('.js') || f.endsWith('.mjs') || f.endsWith('.cjs')
              ? ts.ScriptKind.JS
              : ts.ScriptKind.TS
        const sf = ts.createSourceFile(f, content, ts.ScriptTarget.Latest, true, scriptKind)

        const visit = (node: import('typescript').Node): void => {
          if (ts.isIdentifier(node) && node.text === symbol) {
            const parent = node.parent
            const isDef =
              (ts.isFunctionDeclaration(parent) && parent.name === node) ||
              (ts.isClassDeclaration(parent) && parent.name === node) ||
              (ts.isInterfaceDeclaration(parent) && parent.name === node) ||
              (ts.isTypeAliasDeclaration(parent) && parent.name === node) ||
              (ts.isEnumDeclaration(parent) && parent.name === node) ||
              (ts.isVariableDeclaration(parent) && parent.name === node) ||
              (ts.isMethodDeclaration(parent) && parent.name === node) ||
              (ts.isPropertyDeclaration(parent) && parent.name === node) ||
              (ts.isPropertySignature(parent) && parent.name === node)

            if (mode === 'definition' && !isDef) {
              ts.forEachChild(node, visit)
              return
            }

            const pos = sf.getLineAndCharacterOfPosition(node.getStart(sf))
            const kind = isDef
              ? 'definition'
              : ts.isImportSpecifier(parent) || ts.isImportClause(parent)
                ? 'import'
                : ts.isExportSpecifier(parent)
                  ? 'export'
                  : 'reference'
            hits.push({
              file: rel,
              line: pos.line + 1,
              col: pos.character + 1,
              kind,
              preview: (lines[pos.line] || '').trim().slice(0, 140),
            })
          }
          ts.forEachChild(node, visit)
        }
        visit(sf)
      } else {
        // 非 TS/JS 文件用单词边界精确回退
        const re = new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
        const defRe = new RegExp(`\\b(?:def|class|fn|struct|enum|trait|func|type|const|let|var)\\s+${symbol.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`)
        for (let i = 0; i < lines.length; i++) {
          const lineText = lines[i]
          if (!re.test(lineText)) continue
          const isDef = defRe.test(lineText)
          if (mode === 'definition' && !isDef) continue
          hits.push({
            file: rel,
            line: i + 1,
            col: lineText.indexOf(symbol) + 1,
            kind: isDef ? 'definition' : 'reference',
            preview: lineText.trim().slice(0, 140),
          })
        }
      }
    }

    if (hits.length === 0) {
      return {
        toolCallId,
        toolName: 'code_lsp',
        content: `未在项目中找到符号 \`${symbol}\` 的${mode === 'definition' ? '定义' : '引用'}。`,
        success: true,
        displayType: 'text',
        metadata: { symbol, count: 0 },
      }
    }

    // 定义排在前面
    hits.sort((a, b) => (a.kind === 'definition' ? -1 : b.kind === 'definition' ? 1 : a.file.localeCompare(b.file)))

    const title = mode === 'definition' ? `符号定义：\`${symbol}\`` : `全仓库 AST 引用：\`${symbol}\``
    const output = [
      `## 🎯 ${title}（共 ${hits.length} 处）`,
      '',
      ...hits.slice(0, 80).map((h) => `- \`${h.file}:${h.line}:${h.col}\` [${h.kind}] \`${h.preview}\``),
    ]
    if (hits.length > 80) output.push(`\n... 还有 ${hits.length - 80} 处已省略`)

    return {
      toolCallId,
      toolName: 'code_lsp',
      content: output.join('\n'),
      success: true,
      displayType: 'text',
      metadata: { symbol, count: hits.length },
    }
  }

  private async listFileSymbols(toolCallId: string, dirPath: string, filePath: string): Promise<ToolResult> {
    if (!existsSync(filePath)) return this.error(toolCallId, `文件不存在: ${filePath}`)
    const content = readFileSync(filePath, 'utf-8')
    const ts = await this.loadTs()
    const rel = relative(dirPath, filePath).replace(/\\/g, '/')
    const symbols: string[] = []

    if (ts && /\.(tsx?|mts|cts|jsx?)$/i.test(filePath)) {
      const sf = ts.createSourceFile(filePath, content, ts.ScriptTarget.Latest, true)
      const visit = (node: import('typescript').Node): void => {
        const line = sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1
        if (ts.isFunctionDeclaration(node) && node.name) {
          symbols.push(`- L${line} **function** \`${node.name.text}\``)
        } else if (ts.isClassDeclaration(node) && node.name) {
          symbols.push(`- L${line} **class** \`${node.name.text}\``)
          for (const m of node.members) {
            if (ts.isMethodDeclaration(m) && m.name && ts.isIdentifier(m.name)) {
              const ml = sf.getLineAndCharacterOfPosition(m.getStart(sf)).line + 1
              symbols.push(`  - L${ml} method \`${m.name.text}()\``)
            }
          }
        } else if (ts.isInterfaceDeclaration(node)) {
          symbols.push(`- L${line} **interface** \`${node.name.text}\``)
        } else if (ts.isTypeAliasDeclaration(node)) {
          symbols.push(`- L${line} **type** \`${node.name.text}\``)
        } else if (ts.isVariableStatement(node)) {
          const isExported = node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
          if (isExported) {
            for (const decl of node.declarationList.declarations) {
              if (ts.isIdentifier(decl.name)) {
                symbols.push(`- L${line} **export const** \`${decl.name.text}\``)
              }
            }
          }
        }
        ts.forEachChild(node, visit)
      }
      visit(sf)
    }

    return {
      toolCallId,
      toolName: 'code_lsp',
      content: symbols.length > 0
        ? `## 📑 AST 符号大纲：\`${rel}\`（${symbols.length} 项）\n\n${symbols.join('\n')}`
        : `未从 \`${rel}\` 提取到顶层 AST 符号。`,
      success: true,
      displayType: 'text',
      metadata: { file: rel, count: symbols.length },
    }
  }

  private error(toolCallId: string, msg: string): ToolResult {
    return { toolCallId, toolName: 'code_lsp', content: '', success: false, error: msg }
  }
}
