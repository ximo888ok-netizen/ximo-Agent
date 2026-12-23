import { existsSync, readFileSync, statSync } from 'fs'
import { extname } from 'path'
import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk, ToolContext } from '@shared/types'
import { runCli, tryParseJson, getOfficeCliVersion, ensureOfficeCli } from './OfficeCliRunner'
import { assertSupportedExt, defaultOutputDir } from './OfficeCliManager'
import {
  SUPPORTED_ACTIONS,
  WRITE_ACTIONS,
  snapshotIfExists,
  propsToArgs,
  operationsToCommands
} from './office-docs-helpers'
import type { Action } from './office-docs-helpers'

/**
 * OfficeDocsTool — 办公文档创建/读取/编辑（Word/Excel/PowerPoint）
 *
 * 基于 OfficeCLI（Apache-2.0，单二进制）实现：
 * - 路径寻址：/slide[1]/shape[2]、/body/p[1]
 * - CSS-like 查询：row[Salary>5000]
 * - 结构化 JSON 输出 + 错误自愈（属性名拼错自动纠错建议）
 *
 * 所有写操作前自动对目标文件做快照备份（%TEMP%/ximo-agent-snapshots/），
 * 可回退，安全等级 = 可逆写。
 */

export class OfficeDocsTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'office_docs',
    description:
      '创建/读取/编辑 Microsoft Office 文档：Word(.docx)、Excel(.xlsx)、PowerPoint(.pptx)。' +
      '基于 OfficeCLI v1.0.143 实测语法（2026-08-04 验证）：\n' +
      '1. 属性设置必须用 --prop 前缀：set <file> <path> --prop text=xxx\n' +
      '2. 新增幻灯片用：add <file> / --type slide（挂根目录，非 /slides）\n' +
      '3. 新增 shape 用：add <file> /slide[N] --type shape --prop text=xxx（type 属性不受支持，默认 textbox）\n' +
      '4. 文件默认驻留后台（resident），用 save <file> 持久化到磁盘\n' +
      '5. 属性名不确定时用 help 查询：help add / help set / help <ext> <element>\n' +
      '6. 查询输出带 --json，结构化返回；错误带 code+suggestion 可自愈重试\n' +
      '路径寻址：/slide[1]/shape[2]；CSS-like 查询：row[Salary>5000]。' +
      'action 包括：create、get、query、set、add、remove、move、batch、merge、validate、dump、view、save、help。' +
      'view 用于截图预览（无需安装 Office）；save 用于将 resident 内存中的改动持久化到磁盘。' +
      '写操作自动快照备份（%TEMP%/ximo-agent-snapshots/），可回退。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: [...SUPPORTED_ACTIONS],
          description: '要执行的操作'
        },
        filePath: {
          type: 'string',
          description: '目标文档路径（.docx / .xlsx / .pptx）'
        },
        path: {
          type: 'string',
          description: '元素路径，如 /slide[1]/shape[2]（get/set/remove/move 使用）'
        },
        selector: {
          type: 'string',
          description: 'CSS-like 查询选择器，如 row[Salary>5000]（query 使用）'
        },
        properties: {
          type: 'object',
          description: '要设置的属性键值对（set 使用，如 { text: "标题" }）'
        },
        operations: {
          type: 'array',
          description: 'batch 批量操作列表，如 [{ action: "set", path: "/slide[1]/shape[1]", properties: { text: "新标题" } }]'
        },
        templateData: {
          type: 'object',
          description: 'merge 模板合并数据，替换 {{key}} 占位符'
        },
        outputPath: {
          type: 'string',
          description: '输出文件路径（create/dump/merge/view 使用，默认与 filePath 同目录）'
        },
        depth: {
          type: 'number',
          default: 1,
          description: 'get 递归深度，默认 1'
        },
        mode: {
          type: 'string',
          default: 'screenshot',
          description: 'view 模式：screenshot（截图预览，无需 Office）/ markdown / json 等'
        }
      },
      required: ['action', 'filePath']
    }
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    signal?: AbortSignal,
    _context?: ToolContext
  ): Promise<ToolResult> {
    const args = toolCall.arguments
    const action = (args.action as Action) || ''
    const filePath = (args.filePath as string) || ''

    if (!SUPPORTED_ACTIONS.includes(action)) {
      return this.error(toolCall.id, `未知操作: ${action}。支持: ${SUPPORTED_ACTIONS.join(', ')}`)
    }
    if (!filePath) {
      return this.error(toolCall.id, '缺少 filePath 参数')
    }

    // create 允许新建文件（不存在也合法）；其余操作要求扩展名合法
    if (action !== 'create') {
      const check = assertSupportedExt(filePath)
      if (!check.valid) return this.error(toolCall.id, check.error ?? '文件类型不支持')
    }

    // 检查二进制可用性
    const ready = await ensureOfficeCli()
    if (!ready.ok) {
      return this.error(toolCall.id, ready.hint ?? 'OfficeCLI 未安装')
    }

    // 写操作前快照备份（可回退安全网）
    if (WRITE_ACTIONS.has(action)) {
      const snap = await snapshotIfExists(filePath)
      if (snap) {
        console.log(`[office_docs] 已备份 ${filePath} → ${snap}`)
      }
    }

    onChunk?.({ toolStatus: 'calling', toolName: 'office_docs' })

    try {
      const result = await this.dispatch(action, args, filePath, signal)
      // 非零退出码 → 结构化为错误（透传 OfficeCLI 的 suggestion 供 Agent 自愈）
      if (result.exitCode !== 0) {
        const parsed = tryParseJson<{ error?: { error?: string; suggestion?: string } }>(result.stderr || result.stdout)
        const errMsg = parsed?.error?.error ?? (result.stderr.trim() || result.stdout.trim() || `退出码 ${result.exitCode}`)
        const suggestion = parsed?.error?.suggestion ? `\n建议: ${parsed.error.suggestion}` : ''
        return this.error(toolCall.id, `${errMsg}${suggestion}`)
      }

      return this.formatSuccess(toolCall.id, action, result.stdout, (args.outputPath as string) || '')
    } catch (e) {
      return this.error(toolCall.id, `OfficeCLI 执行失败: ${(e as Error).message}`)
    }
  }

  /** 按 action 分发为 officecli 命令 */
  private async dispatch(
    action: Action,
    args: Record<string, unknown>,
    filePath: string,
    signal?: AbortSignal
  ): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    const cliArgs: string[] = [action]
    const outputPath = (args.outputPath as string) || ''

    switch (action) {
      case 'create': {
        // officecli create 输出到 outputPath（默认与 filePath 同目录，文件名含扩展名）
        const out = outputPath || filePath
        cliArgs.push(out)
        break
      }
      case 'get': {
        cliArgs.push(filePath, (args.path as string) || '/')
        const depth = (args.depth as number) ?? 1
        if (depth > 1) cliArgs.push('--depth', String(depth))
        cliArgs.push('--json')
        break
      }
      case 'query': {
        cliArgs.push(filePath, (args.selector as string) || '')
        cliArgs.push('--json')
        break
      }
      case 'set': {
        cliArgs.push(filePath, (args.path as string) || '')
        cliArgs.push(...propsToArgs(args.properties as Record<string, unknown> | undefined))
        cliArgs.push('--json')
        break
      }
      case 'add': {
        // 实测：slide 挂根目录 '/'；shape 挂 /slide[N]；属性用 --prop
        const parent = (args.path as string) || ''
        // slide 类型：父路径必须是 '/'（根）
        const isSlide =
          (args.properties as Record<string, unknown> | undefined)?.type === 'slide' ||
          (args.type as string) === 'slide'
        // 若通过 properties.type 指定类型（如 { type: 'slide' }），将其提升为 --type 参数，
        // 否则会被 propsToArgs 过滤掉导致没有类型信息
        const propType = (args.properties as Record<string, unknown> | undefined)?.type
        const effectiveType = (args.type as string) || (typeof propType === 'string' ? propType : '')
        cliArgs.push(filePath, isSlide ? '/' : (parent || '/'))
        if (effectiveType) cliArgs.push('--type', effectiveType)
        cliArgs.push(...propsToArgs(args.properties as Record<string, unknown> | undefined))
        cliArgs.push('--json')
        break
      }
      case 'remove': {
        cliArgs.push(filePath, (args.path as string) || '')
        cliArgs.push('--json')
        break
      }
      case 'move': {
        cliArgs.push(filePath, (args.path as string) || '')
        cliArgs.push(...propsToArgs(args.properties as Record<string, unknown> | undefined))
        cliArgs.push('--json')
        break
      }
      case 'batch': {
        cliArgs.push(filePath)
        const ops = (args.operations as unknown[]) || []
        // officecli batch 期望 { command, path, props, ... } 结构（不是 { action, properties }）
        cliArgs.push('--commands', JSON.stringify(operationsToCommands(ops)))
        cliArgs.push('--json')
        break
      }
      case 'merge': {
        // officecli merge <template> <output> --data <json>（不是 --json 参数！）
        cliArgs.push(filePath) // template
        cliArgs.push(outputPath || defaultOutputDir(filePath)) // output 必填
        const data = args.templateData ?? {}
        cliArgs.push('--data', JSON.stringify(data))
        cliArgs.push('--json')
        break
      }
      case 'validate': {
        cliArgs.push(filePath)
        break
      }
      case 'dump': {
        cliArgs.push(filePath)
        if (outputPath) cliArgs.push('-o', outputPath)
        else cliArgs.push('--json')
        break
      }
      case 'view': {
        // officecli view <file> <mode> [-o output] — 实测：screenshot 模式无需 Office
        const mode = (args.mode as string) || 'screenshot'
        cliArgs.push(filePath, mode)
        if (outputPath) cliArgs.push('-o', outputPath)
        cliArgs.push('--json')
        break
      }
      case 'save': {
        // 将 resident 内存中的改动 flush 到磁盘
        cliArgs.push(filePath)
        break
      }
      case 'help': {
        // help [format] [command] — 从 args 提取
        cliArgs.push(filePath) // 复用 filePath 参数作为 format（.docx/.xlsx/.pptx）
        const sub = (args.path as string) || ''
        if (sub) cliArgs.push(sub)
        break
      }
      default:
        break
    }

    return runCli(cliArgs, { timeout: 90, signal })
  }

  /** 从 officecli view 输出中提取渲染截图路径并读取为 dataUrl，直接喂入原生 ViT 视觉自愈 */
  private extractRenderedScreenshot(stdout: string, explicitOutputPath?: string): string | undefined {
    const candidates: string[] = []
    if (explicitOutputPath) candidates.push(explicitOutputPath)

    const parsed = tryParseJson<Record<string, unknown>>(stdout)
    if (parsed && typeof parsed === 'object') {
      const pushPath = (v: unknown): void => {
        if (typeof v === 'string' && /\.(png|jpe?g|webp)$/i.test(v)) candidates.push(v)
        else if (Array.isArray(v)) v.forEach(pushPath)
      }
      pushPath(parsed.output)
      pushPath(parsed.path)
      pushPath(parsed.file)
      pushPath(parsed.files)
      pushPath(parsed.images)
      pushPath(parsed.screenshots)
    }

    const regexMatches = stdout.match(/[A-Za-z]:\\[^\s"'<>|]+\.(?:png|jpe?g|webp)|\/[^\s"'<>|]+\.(?:png|jpe?g|webp)/gi)
    if (regexMatches) candidates.push(...regexMatches)

    for (const p of candidates) {
      try {
        if (!existsSync(p)) continue
        const st = statSync(p)
        if (!st.isFile() || st.size === 0 || st.size > 10 * 1024 * 1024) continue
        const buf = readFileSync(p)
        const mime = extname(p).toLowerCase() === '.png' ? 'image/png' : 'image/jpeg'
        return `data:${mime};base64,${buf.toString('base64')}`
      } catch {
        continue
      }
    }
    return undefined
  }

  /** 成功结果格式化 — 附带版本信息、产物路径，以及 view 截图直通原生视觉通道 */
  private async formatSuccess(id: string, action: Action, stdout: string, outputPath?: string): Promise<ToolResult> {
    const version = await getOfficeCliVersion()
    const content = stdout.trim() || `操作 ${action} 完成（无输出）`
    const screenshot = action === 'view' ? this.extractRenderedScreenshot(stdout, outputPath) : undefined
    return {
      toolCallId: id,
      toolName: 'office_docs',
      content: screenshot
        ? `${content}\n\n[视觉自检已接通] 渲染后的页面截图已自动送入原生视觉通道，请仔细检查是否存在文字溢出、图表遮挡、表格截断或留白失衡，如有瑕疵请立即修正并重新保存。`
        : content,
      success: true,
      displayType: 'text',
      ...(screenshot ? { screenshot } : {}),
      metadata: {
        action,
        officeCliVersion: version,
        isJsonOutput: stdout.trim().startsWith('{') || stdout.trim().startsWith('['),
        hasRenderedScreenshot: Boolean(screenshot),
      }
    }
  }

  private error(id: string, msg: string): ToolResult {
    return { toolCallId: id, toolName: 'office_docs', content: '', success: false, error: msg }
  }
}
