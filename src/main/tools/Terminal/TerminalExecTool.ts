import { spawn, type ChildProcess } from 'child_process'
import { existsSync, statSync } from 'fs'
import { resolve as resolvePath } from 'path'
import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk, ToolContext } from '@shared/types'
import { CommandWhitelist } from './CommandWhitelist'
import {
  buildShellSpawnSpec,
  chooseShellForCommand,
  describeShellEnvironment,
  getTaskkillPath,
  type RequestedShell,
} from './ShellDetector'
import { backgroundProcessManager } from './BackgroundProcessManager'
import { inspectCommandSandboxSafety, sanitizeChildEnv } from '@main/security/WindowsSandboxGuard'

export { CommandWhitelist } from './CommandWhitelist'

/**
 * TerminalExecTool — 升级版跨平台双轨终端工具
 *
 * 核心能力：
 * - Windows 自动双轨路由：POSIX 命令走 sill / Git Bash / BusyBox（含 MSYS_NO_PATHCONV=1），
 *   PowerShell cmdlet / 系统管理命令走 PowerShell 7 (pwsh) → PS 5.1 兜底
 * - 全链路 stdin / Base64 免转义执行，彻底杜绝内联 python -c / node -e / 正则引号被吞
 * - 支持 `background: true` 后台运行开发服务器，配合 `terminal_output` / `terminal_kill` 零阻塞
 * - 引号感知分段安全白名单，支持 `&&` / `||` / `;` / `|` 与多行脚本
 */
export class TerminalExecTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'terminal_exec',
    description:
      `执行系统终端命令。当前环境：${describeShellEnvironment()}。` +
      '命令经 stdin / Base64 直传，无需手动转义外层引号，支持 && / 管道 / 多行内联脚本（如 python -c / node -e）。' +
      '默认超时 60s（最大 300s）。启动开发服务器或监听进程请设 background=true，随后用 terminal_output 查看日志、terminal_kill 停止。',
    parameters: {
      type: 'object',
      properties: {
        command: {
          type: 'string',
          description: '要执行的终端命令（支持 && / 管道 / 多行命令，无需套一层 powershell -Command）',
        },
        cwd: {
          type: 'string',
          description: '工作目录，默认为当前项目目录',
          default: '.',
        },
        timeout: {
          type: 'number',
          description: '超时秒数，默认 60s，最大 300s（仅前台模式生效）',
          default: 60,
        },
        shell: {
          type: 'string',
          enum: ['auto', 'bash', 'pwsh', 'cmd'],
          description: '可选执行壳：auto（默认智能双轨路由）、bash（强制 POSIX）、pwsh（强制 PowerShell 7/5.1）、cmd',
          default: 'auto',
        },
        background: {
          type: 'boolean',
          description: '是否后台运行（适合 npm run dev / uvicorn 等常驻服务，立即返回 jobId 而不阻塞），默认 false',
          default: false,
        },
      },
      required: ['command'],
    },
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    signal?: AbortSignal,
    context?: ToolContext,
  ): Promise<ToolResult> {
    const command = (toolCall.arguments.command as string) || ''
    const cwd = (toolCall.arguments.cwd as string) || '.'
    const timeout = Math.min((toolCall.arguments.timeout as number) || (context?.terminalTimeout ?? 60), 300)
    const outputLimit = context?.terminalOutputLimit ?? 50000
    const requestedShell = ((toolCall.arguments.shell as string) || 'auto') as RequestedShell
    const background = Boolean(toolCall.arguments.background)

    if (!command.trim()) {
      return this.error(toolCall.id, '缺少 command 参数')
    }

    // 分段安全白名单检查 + Windows 进程沙箱高危/凭据防越界预检
    const sandboxCheck = inspectCommandSandboxSafety(command)
    if (!sandboxCheck.safe) {
      return this.error(toolCall.id, `${sandboxCheck.reason}\n\n命令已被进程沙箱拦截。`)
    }
    const check = await CommandWhitelist.isAllowed(command)
    if (!check.allowed) {
      return this.error(toolCall.id, `${check.reason}\n\n命令已拦截。如需执行此命令，请联系管理员或手动在终端执行。`)
    }

    // 启动前校验 cwd 是否存在，避免 Windows spawn 抛出误导性的 ENOENT
    const resolvedCwd = resolvePath(cwd)
    try {
      if (!existsSync(resolvedCwd) || !statSync(resolvedCwd).isDirectory()) {
        return this.error(toolCall.id, `工作目录不存在或不是目录：${resolvedCwd}`)
      }
    } catch {
      return this.error(toolCall.id, `无法访问工作目录：${resolvedCwd}`)
    }

    const chosenShell = chooseShellForCommand(command, requestedShell)
    const rawSpawnSpec = buildShellSpawnSpec(command, chosenShell)
    const spawnSpec = { ...rawSpawnSpec, env: sanitizeChildEnv(rawSpawnSpec.env) }

    onChunk?.({ toolStatus: 'calling', toolName: 'terminal_exec' })

    // 后台常驻模式：交由 BackgroundProcessManager 托管并立即返回 jobId + 首屏日志
    if (background) {
      const { snapshot, initialStdout, initialStderr } = await backgroundProcessManager.startJob({
        command,
        cwd: resolvedCwd,
        spec: spawnSpec,
      })

      let content = `🚀 已在后台启动进程（\`${snapshot.jobId}\`）\n`
      content += `- **Shell**: ${snapshot.shellLabel} | **PID**: ${snapshot.pid ?? '-'} | **状态**: ${snapshot.status}`
      if (snapshot.exitCode !== null) content += ` (exit ${snapshot.exitCode})`
      content += `\n- **目录**: \`${resolvedCwd}\`\n`
      content += `- 后续可用 \`terminal_output(jobId="${snapshot.jobId}")\` 查看日志，\`terminal_kill(jobId="${snapshot.jobId}")\` 停止进程。\n`
      if (initialStdout || initialStderr) {
        content += `\n\`\`\`\n> ${command}\n`
        if (initialStdout) content += `${initialStdout}\n`
        if (initialStderr) content += `[stderr]\n${initialStderr}\n`
        content += '```'
      }

      return {
        toolCallId: toolCall.id,
        toolName: 'terminal_exec',
        content,
        success: snapshot.status === 'running' || snapshot.exitCode === 0,
        displayType: 'code',
        metadata: {
          command,
          cwd: resolvedCwd,
          shell: chosenShell.flavor,
          shellLabel: chosenShell.label,
          background: true,
          jobId: snapshot.jobId,
          pid: snapshot.pid,
          exitCode: snapshot.exitCode,
        },
        requiresConfirmation: true,
        confirmationMessage: `即将在后台执行命令：${command}`,
      }
    }

    // 前台同步等待模式
    return new Promise<ToolResult>((resolve) => {
      const startTime = Date.now()
      const child: ChildProcess = spawn(spawnSpec.executable, spawnSpec.args, {
        cwd: resolvedCwd,
        windowsHide: true,
        env: spawnSpec.env,
      })

      let stdout = ''
      let stderr = ''
      let finished = false
      let streamDirty = false
      let abortGraceTimer: ReturnType<typeof setTimeout> | null = null
      let timeoutGraceTimer: ReturnType<typeof setTimeout> | null = null

      const killTree = (): void => {
        try {
          child.kill('SIGTERM')
        } catch { /* ignore */ }
        if (process.platform === 'win32' && child.pid) {
          const killer = spawn(getTaskkillPath(), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
          killer.on('error', () => { /* 忽略 taskkill 异常防止未捕获崩溃 */ })
        }
      }

      const finish = (result: ToolResult): void => {
        if (finished) return
        finished = true
        clearInterval(streamInterval)
        clearTimeout(timeoutHandle)
        if (abortGraceTimer) clearTimeout(abortGraceTimer)
        if (timeoutGraceTimer) clearTimeout(timeoutGraceTimer)
        if (signal) signal.removeEventListener('abort', onAbort)
        resolve(result)
      }

      // 通过 stdin 原样喂入命令，彻底免除引号转义损耗
      if (spawnSpec.stdinPayload !== null && child.stdin) {
        child.stdin.on('error', () => { /* 忽略子进程提前退出导致的 EPIPE */ })
        child.stdin.end(spawnSpec.stdinPayload, 'utf-8')
      }

      // 实时流式输出 — 500ms 节流 + dirty flag
      const streamInterval = setInterval(() => {
        if (streamDirty && (stdout || stderr)) {
          streamDirty = false
          onChunk?.({
            toolStatus: 'calling',
            toolName: 'terminal_exec',
            content: `[实时输出 · ${chosenShell.label}]\n${stdout.slice(-2000)}${stderr ? '\n[stderr]\n' + stderr.slice(-1000) : ''}`,
          })
        }
      }, 500)

      child.stdout?.on('data', (data: Buffer) => {
        stdout += data.toString('utf-8')
        streamDirty = true
      })

      child.stderr?.on('data', (data: Buffer) => {
        stderr += data.toString('utf-8')
        streamDirty = true
      })

      const onAbort = (): void => {
        if (finished) return
        killTree()
        abortGraceTimer = setTimeout(() => {
          if (!finished) finish(this.error(toolCall.id, '命令已被取消'))
        }, 5_000)
      }

      child.on('close', (exitCode: number | null) => {
        const duration = ((Date.now() - startTime) / 1000).toFixed(1)
        const code = exitCode ?? 0
        const killed = signal?.aborted === true || exitCode === null

        let output = stdout
        let errOutput = stderr
        if (output.length > outputLimit) {
          output = output.slice(0, outputLimit) + `\n...(输出被截断，共 ${output.length} 字符)`
        }
        if (errOutput.length > outputLimit) {
          errOutput = errOutput.slice(0, outputLimit) + `\n...(输出被截断，共 ${errOutput.length} 字符)`
        }

        let content = `\`\`\`\n> ${command}\n`
        if (output) content += `${output}\n`
        if (errOutput) content += `[stderr]\n${errOutput}\n`
        content += `\`\`\`\n\n**退出码**: ${code} | **耗时**: ${duration}s | **Shell**: ${chosenShell.label}`
        if (killed) content += ` | **状态**: 超时或被取消`

        if (code !== 0 && !killed && errOutput) {
          content += `\n\n⚠️ **命令执行失败，请分析上方错误输出并修复：**\n`
          content += `- 如果是编译或语法错误，请用 file_read 定位相关行并用 file_edit 修复\n`
          content += `- 如果是依赖缺失，请用 dependency_check 安装缺失的包\n`
          content += `- 如果命令需要 PowerShell 或 Bash 专有语法，可通过 shell="pwsh" 或 shell="bash" 显式指定\n`
          content += `- 修复后请重新执行命令验证`
        }

        finish({
          toolCallId: toolCall.id,
          toolName: 'terminal_exec',
          content,
          success: code === 0 && !killed,
          displayType: 'code',
          metadata: {
            command,
            cwd: resolvedCwd,
            shell: chosenShell.flavor,
            shellLabel: chosenShell.label,
            exitCode: code,
            duration,
            killed,
          },
          requiresConfirmation: true,
          confirmationMessage: `即将执行命令：${command}`,
        })
      })

      child.on('error', (err: Error) => {
        finish(this.error(toolCall.id, `命令执行失败（${chosenShell.label}）：${err.message}`))
      })

      const timeoutHandle = setTimeout(() => {
        if (!finished) {
          killTree()
          timeoutGraceTimer = setTimeout(() => {
            if (!finished) {
              finish({
                toolCallId: toolCall.id,
                toolName: 'terminal_exec',
                content: `\`\`\`\n> ${command}\n\n**状态**: 执行超时（${timeout}s），进程未正常退出，已强制终止（若为开发服务器，请使用 background=true 启动）`,
                success: false,
                displayType: 'code',
                metadata: {
                  command,
                  cwd: resolvedCwd,
                  shell: chosenShell.flavor,
                  shellLabel: chosenShell.label,
                  exitCode: null,
                  duration: ((Date.now() - startTime) / 1000).toFixed(1),
                  killed: true,
                },
                requiresConfirmation: true,
                confirmationMessage: `即将执行命令：${command}`,
              })
            }
          }, 5_000)
        }
      }, timeout * 1000)

      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true })
      }
    })
  }

  private error(id: string, msg: string): ToolResult {
    return { toolCallId: id, toolName: 'terminal_exec', content: '', success: false, error: msg }
  }
}
