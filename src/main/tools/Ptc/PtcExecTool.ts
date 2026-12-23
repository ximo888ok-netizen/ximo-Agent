import vm from 'vm'
import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk, ToolContext } from '@shared/types'
import { toolRegistry } from '@main/tools/ToolRegistry'
import { evaluate, extractSubject, getConfigForMode, YOLO_CONFIG, SAFE_CONFIG } from '@main/Permission'

const MAX_PTC_TOOL_CALLS = 80
const MAX_PTC_TIMEOUT_SEC = 180

/** 将 camelCase 转为 snake_case（如 fileRead → file_read） */
function toSnakeCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()
}

/**
 * PtcExecTool — Programmatic Tool Calling (CodeAct) 本地代码编排沙箱
 *
 * 对标 DeepSeek Harness (dsh) 的 PTC 范式：
 * - 允许模型在 1 轮工具调用内编写一段 TypeScript/JavaScript 异步脚本，
 *   通过 `await tools.fileRead(...)` / `await tools.call('web_fetch', ...)` / `Promise.all(...)`
 *   在本地一次性完成循环、并发扇出、条件分支、过滤聚合与失败重试。
 * - 只把脚本最终 `console.log` 与返回值送回上下文，彻底消除 20~50 轮往返延迟与海量中间日志污染。
 * - 每次嵌套工具调用严格经过 `Permission.ts` 评估，绝不绕过安全审批边界；禁止递归调用 `ptc_exec`。
 */
export class PtcExecTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'ptc_exec',
    description:
      '【PTC 代码编排沙箱】当需要对多个文件/网页/数据项做循环批处理、条件重试、并发扇出或过滤聚合时，' +
      '写一段 TypeScript/JavaScript 异步脚本一次跑完，只返回精炼结果（1 轮顶 20 轮往返）。\n' +
      '脚本内置全局对象：\n' +
      '- `tools.call(toolName, args)` 或直接属性调用（支持蛇形与驼峰，如 `await tools.file_read({ filePath })` / `await tools.fileRead({ filePath })`），返回 `{ success, content, error, metadata }`\n' +
      '- `console.log(...)` 记录输出；脚本末尾 `return value` 作为结构化结果返回。\n' +
      '安全约束：单次最多调用 80 次子工具，严格遵守当前模式权限策略，禁止递归调用 ptc_exec。',
    parameters: {
      type: 'object',
      properties: {
        code: {
          type: 'string',
          description: '异步 TypeScript/JavaScript 编排脚本主体（可直接写 top-level await 与 return）'
        },
        timeoutSec: {
          type: 'number',
          default: 60,
          description: '脚本总超时秒数（默认 60，最大 180）'
        }
      },
      required: ['code']
    }
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    signal?: AbortSignal,
    context?: ToolContext
  ): Promise<ToolResult> {
    const rawCode = typeof toolCall.arguments.code === 'string' ? toolCall.arguments.code : ''
    const timeoutSec = Math.max(5, Math.min(MAX_PTC_TIMEOUT_SEC, Number(toolCall.arguments.timeoutSec) || 60))

    if (!rawCode.trim()) {
      return this.error(toolCall.id, '缺少 code 参数')
    }

    onChunk?.({ toolStatus: 'calling', toolName: 'ptc_exec' })

    // 1. 使用 esbuild 将 TS/ESM 片段编排脚本编译为纯异步函数体
    let jsBody = ''
    try {
      const esbuild = await import('esbuild')
      const wrappedTs = `async function __ptc_main__(tools, console) {\n${rawCode}\n}`
      const transformed = await esbuild.transform(wrappedTs, {
        loader: 'ts',
        target: 'es2022',
      })
      jsBody = `${transformed.code}\n__ptc_main__(tools, console);`
    } catch (e) {
      return this.error(toolCall.id, `PTC 脚本编译失败：${(e as Error).message}`)
    }

    // 2. 构建受 Permission 引擎实时守卫的子工具调度代理
    const mode = context?.mode ?? 'coding'
    const autoLevel = context?.autoModeLevel ?? 'off'
    const permConfig = autoLevel === 'yolo'
      ? YOLO_CONFIG
      : autoLevel === 'safe'
        ? SAFE_CONFIG
        : getConfigForMode(mode)

    let callCount = 0
    const trace: Array<{ tool: string; ok: boolean; ms: number }> = []
    const logs: string[] = []

    const invokeSubTool = async (rawName: string, args: Record<string, unknown> = {}): Promise<{
      success: boolean
      content: string
      error?: string
      metadata?: Record<string, unknown>
    }> => {
      if (signal?.aborted) {
        return { success: false, content: '', error: '任务已取消' }
      }
      const toolName = toolRegistry.has(rawName) ? rawName : toSnakeCase(rawName)
      if (toolName === 'ptc_exec') {
        return { success: false, content: '', error: '禁止在 ptc_exec 内递归调用 ptc_exec' }
      }
      if (++callCount > MAX_PTC_TOOL_CALLS) {
        return { success: false, content: '', error: `已超过单次 PTC 最大子工具调用上限（${MAX_PTC_TOOL_CALLS}）` }
      }

      const tool = toolRegistry.get(toolName)
      if (!tool) {
        return { success: false, content: '', error: `未知工具：${rawName}` }
      }

      // 严格权限守卫
      const subject = extractSubject(toolName, args)
      const decision = evaluate(permConfig, toolName, subject)
      if (decision === 'deny') {
        return { success: false, content: '', error: `权限拒绝：${toolName} 在当前模式下被禁止` }
      }
      if (decision === 'ask') {
        if (!context?.requestConfirmation) {
          return { success: false, content: '', error: `权限拦截：${toolName} 需要人工审批，请在非 PTC 轮次单独调用` }
        }
        const ok = await context.requestConfirmation(
          toolName,
          `[PTC 编排子调用] ${toolName}\n参数: ${JSON.stringify(args).slice(0, 160)}`
        )
        if (!ok) {
          return { success: false, content: '', error: `用户拒绝执行子工具 ${toolName}` }
        }
      }

      const t0 = Date.now()
      const subCall: ToolCall = {
        id: `ptc-${Date.now()}-${callCount}`,
        name: toolName,
        arguments: args,
      }
      try {
        const res = await tool.execute(subCall, undefined, signal, context)
        trace.push({ tool: toolName, ok: res.success, ms: Date.now() - t0 })
        return {
          success: res.success,
          content: res.content,
          error: res.error,
          metadata: res.metadata,
        }
      } catch (e) {
        trace.push({ tool: toolName, ok: false, ms: Date.now() - t0 })
        return { success: false, content: '', error: (e as Error).message }
      }
    }

    const toolsProxy = new Proxy(
      { call: invokeSubTool, list: () => toolRegistry.getAll().map((t) => t.definition.name) },
      {
        get(target, prop: string | symbol) {
          if (typeof prop === 'symbol') return undefined
          if (prop in target) return (target as Record<string, unknown>)[prop]
          return (args?: Record<string, unknown>) => invokeSubTool(prop, args ?? {})
        },
      }
    )

    const safeConsole = {
      log: (...a: unknown[]) => logs.push(a.map(formatVal).join(' ')),
      info: (...a: unknown[]) => logs.push(a.map(formatVal).join(' ')),
      warn: (...a: unknown[]) => logs.push('[warn] ' + a.map(formatVal).join(' ')),
      error: (...a: unknown[]) => logs.push('[err] ' + a.map(formatVal).join(' ')),
    }

    const sandbox = vm.createContext({
      tools: toolsProxy,
      console: safeConsole,
      JSON, Math, Date, Array, Object, String, Number, Boolean,
      Map, Set, RegExp, URL, URLSearchParams, Promise, Error,
      parseInt, parseFloat, isNaN, isFinite,
      setTimeout, clearTimeout,
    })

    const started = Date.now()
    let timer: ReturnType<typeof setTimeout> | undefined

    try {
      const execPromise = Promise.resolve(
        vm.runInContext(jsBody, sandbox, { timeout: timeoutSec * 1000 })
      )
      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`PTC 脚本执行超时（>${timeoutSec}s）`)), timeoutSec * 1000)
      })
      const returnValue = await Promise.race([execPromise, timeoutPromise])
      const elapsedMs = Date.now() - started

      const sections = [
        `## ⚡ PTC 编排完成（子工具调用 ${callCount} 次 · 耗时 ${(elapsedMs / 1000).toFixed(2)}s）`,
      ]
      if (logs.length > 0) {
        sections.push(`### 输出日志\n\`\`\`\n${logs.join('\n').slice(0, 12_000)}\n\`\`\``)
      }
      if (returnValue !== undefined) {
        sections.push(`### 返回值\n\`\`\`json\n${formatVal(returnValue).slice(0, 12_000)}\n\`\`\``)
      }
      if (trace.length > 0) {
        const okCount = trace.filter((t) => t.ok).length
        sections.push(`> 子工具摘要：成功 ${okCount}/${trace.length}（${Array.from(new Set(trace.map((t) => t.tool))).join(', ')}）`)
      }

      return {
        toolCallId: toolCall.id,
        toolName: 'ptc_exec',
        content: sections.join('\n\n'),
        success: true,
        displayType: 'code',
        metadata: { callCount, elapsedMs, trace },
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      const logPart = logs.length > 0 ? `\n\n执行前日志：\n\`\`\`\n${logs.join('\n').slice(0, 4000)}\n\`\`\`` : ''
      return this.error(toolCall.id, `PTC 运行异常：${msg}${logPart}`)
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  private error(toolCallId: string, msg: string): ToolResult {
    return { toolCallId, toolName: 'ptc_exec', content: '', success: false, error: msg }
  }
}

function formatVal(v: unknown): string {
  if (typeof v === 'string') return v
  try {
    return JSON.stringify(v, null, 2)
  } catch {
    return String(v)
  }
}
