/**
 * persistent-stop-hook — Codex 风格确定性 Stop Hook 执行器
 *
 * 支持项目根目录配置 `.ximo/hooks.json` 或 `.codex/hooks.json`：
 * 示例 1（简洁格式）：
 *   { "stop": "npm run typecheck && npm test" }
 * 示例 2（Codex 兼容数组格式）：
 *   { "hooks": { "Stop": [{ "command": "npm run typecheck" }] } }
 *
 * 在持续模式准备结束前同步运行确定性校验脚本：
 * - 退出码 0 → 校验通过，允许进入休眠态
 * - 非 0 退出码 → 确定性拦截收尾，将真实编译/测试报错反馈回 Agent Loop 自动修复
 */

import { existsSync, readFileSync } from 'fs'
import { spawn } from 'child_process'
import { join, resolve } from 'path'
import { CommandWhitelist } from '@main/tools/Terminal/CommandWhitelist'
import { buildShellSpawnSpec, chooseShellForCommand, getTaskkillPath } from '@main/tools/Terminal/ShellDetector'

export interface StopHookCommand {
  command: string
  timeoutSec: number
  sourceFile: string
}

export interface StopHookRunResult {
  ran: boolean
  passed: boolean
  command?: string
  sourceFile?: string
  exitCode?: number
  output?: string
}

interface RawHookEntry {
  command?: string
  timeout?: number
}

interface RawHooksJson {
  stop?: string | RawHookEntry | Array<string | RawHookEntry>
  hooks?: {
    Stop?: Array<string | RawHookEntry>
    stop?: Array<string | RawHookEntry>
  }
}

const DEFAULT_HOOK_TIMEOUT_SEC = 90
const MAX_HOOK_OUTPUT_CHARS = 4000

/** 从项目目录读取 `.ximo/hooks.json` 或 `.codex/hooks.json` 中的 Stop 钩子列表 */
export function loadProjectStopHooks(projectDir: string): StopHookCommand[] {
  if (!projectDir) return []
  const candidates = [
    join(projectDir, '.ximo', 'hooks.json'),
    join(projectDir, '.codex', 'hooks.json'),
  ]

  for (const filePath of candidates) {
    if (!existsSync(filePath)) continue
    try {
      const parsed = JSON.parse(readFileSync(filePath, 'utf-8')) as RawHooksJson
      const rawList: Array<string | RawHookEntry> = []
      if (parsed.stop) {
        if (Array.isArray(parsed.stop)) rawList.push(...parsed.stop)
        else rawList.push(parsed.stop)
      }
      const nested = parsed.hooks?.Stop ?? parsed.hooks?.stop
      if (Array.isArray(nested)) rawList.push(...nested)

      const normalized: StopHookCommand[] = []
      for (const entry of rawList) {
        if (typeof entry === 'string' && entry.trim()) {
          normalized.push({ command: entry.trim(), timeoutSec: DEFAULT_HOOK_TIMEOUT_SEC, sourceFile: filePath })
        } else if (entry && typeof entry === 'object' && typeof entry.command === 'string' && entry.command.trim()) {
          const t = typeof entry.timeout === 'number' && entry.timeout > 0 ? Math.min(entry.timeout, 180) : DEFAULT_HOOK_TIMEOUT_SEC
          normalized.push({ command: entry.command.trim(), timeoutSec: t, sourceFile: filePath })
        }
      }
      if (normalized.length > 0) return normalized
    } catch {
      // 配置文件解析失败时静默跳过，避免阻断正常对话
    }
  }
  return []
}

async function execSingleHook(
  hook: StopHookCommand,
  cwd: string,
  signal?: AbortSignal,
): Promise<{ exitCode: number; output: string }> {
  const check = await CommandWhitelist.isAllowed(hook.command)
  if (!check.allowed) {
    return { exitCode: 1, output: `Stop Hook 被安全白名单拦截：${check.reason ?? '不允许的命令'}` }
  }

  const chosen = chooseShellForCommand(hook.command, 'auto')
  const spec = buildShellSpawnSpec(hook.command, chosen)

  return new Promise((resolvePromise) => {
    const child = spawn(spec.executable, spec.args, {
      cwd,
      windowsHide: true,
      env: spec.env,
    })

    let out = ''
    let err = ''
    let settled = false

    const killTree = (): void => {
      try { child.kill('SIGTERM') } catch { /* ignore */ }
      if (process.platform === 'win32' && child.pid) {
        const killer = spawn(getTaskkillPath(), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
        killer.on('error', () => { /* ignore */ })
      }
    }

    const finish = (exitCode: number, output: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (signal) signal.removeEventListener('abort', onAbort)
      resolvePromise({ exitCode, output })
    }

    const onAbort = (): void => {
      killTree()
      finish(1, 'Stop Hook 已随用户取消而中止')
    }
    if (signal) {
      if (signal.aborted) {
        onAbort()
        return
      }
      signal.addEventListener('abort', onAbort, { once: true })
    }

    const timer = setTimeout(() => {
      killTree()
      finish(124, `Stop Hook 超时（>${hook.timeoutSec}s）：${hook.command}`)
    }, hook.timeoutSec * 1000)

    if (spec.stdinPayload !== null && child.stdin) {
      child.stdin.on('error', () => { /* ignore */ })
      child.stdin.end(spec.stdinPayload, 'utf-8')
    }

    child.stdout?.on('data', (buf: Buffer) => {
      out += buf.toString('utf-8')
      if (out.length > MAX_HOOK_OUTPUT_CHARS * 2) out = out.slice(-MAX_HOOK_OUTPUT_CHARS * 2)
    })
    child.stderr?.on('data', (buf: Buffer) => {
      err += buf.toString('utf-8')
      if (err.length > MAX_HOOK_OUTPUT_CHARS * 2) err = err.slice(-MAX_HOOK_OUTPUT_CHARS * 2)
    })

    child.on('error', (e: Error) => finish(1, `Stop Hook 启动失败：${e.message}`))
    child.on('close', (code: number | null) => {
      const combined = [out.trim(), err.trim()].filter(Boolean).join('\n[stderr]\n')
      const trimmed = combined.length > MAX_HOOK_OUTPUT_CHARS
        ? `...(前略)\n${combined.slice(-MAX_HOOK_OUTPUT_CHARS)}`
        : combined
      finish(code ?? 0, trimmed)
    })
  })
}

/** 顺序运行项目配置的所有 Stop Hook，遇到首个失败即刻返回 */
export async function runProjectStopHooks(
  projectDir: string | undefined,
  signal?: AbortSignal,
): Promise<StopHookRunResult> {
  if (!projectDir) return { ran: false, passed: true }
  const resolvedDir = resolve(projectDir)
  if (!existsSync(resolvedDir)) return { ran: false, passed: true }

  const hooks = loadProjectStopHooks(resolvedDir)
  if (hooks.length === 0) return { ran: false, passed: true }

  for (const hook of hooks) {
    if (signal?.aborted) {
      return { ran: true, passed: false, command: hook.command, sourceFile: hook.sourceFile, exitCode: 1, output: '已取消' }
    }
    const { exitCode, output } = await execSingleHook(hook, resolvedDir, signal)
    if (exitCode !== 0) {
      return {
        ran: true,
        passed: false,
        command: hook.command,
        sourceFile: hook.sourceFile,
        exitCode,
        output,
      }
    }
  }

  return {
    ran: true,
    passed: true,
    command: hooks.map((h) => h.command).join(' && '),
    sourceFile: hooks[0].sourceFile,
    exitCode: 0,
  }
}
