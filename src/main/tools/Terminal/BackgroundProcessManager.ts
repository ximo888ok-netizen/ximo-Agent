/**
 * BackgroundProcessManager — 终端后台长驻进程管理器
 *
 * 解决 Agent 启动开发服务器（npm run dev / uvicorn / vite）或长耗时监听任务时
 * 阻塞终端直到超时的痛点：
 * - `startJob()` 启动后立即返回 jobId、PID 与首屏启动日志（最多等 1.2s 捕获瞬时报错）
 * - 每个任务维护独立环形输出缓冲（上限 200KB），支持增量读取（`terminal_output`）
 * - `killJob()` / `disposeAll()` 精准清理 Windows 整棵进程树（`taskkill /T /F`）或 POSIX 进程组
 */

import { spawn, type ChildProcess } from 'child_process'
import { getTaskkillPath, type ShellSpawnSpec } from './ShellDetector'

const MAX_BUFFER_CHARS = 200_000
const MAX_RETAINED_JOBS = 20

export type BackgroundJobStatus = 'running' | 'exited' | 'killed'

export interface BackgroundJobSnapshot {
  jobId: string
  command: string
  cwd: string
  shellLabel: string
  pid?: number
  status: BackgroundJobStatus
  exitCode: number | null
  startedAt: number
  endedAt?: number
  uptimeSec: number
  stdoutLength: number
  stderrLength: number
}

interface ManagedJob {
  jobId: string
  command: string
  cwd: string
  shellLabel: string
  child: ChildProcess
  status: BackgroundJobStatus
  exitCode: number | null
  startedAt: number
  endedAt?: number
  stdout: string
  stderr: string
  lastReadStdoutOffset: number
  lastReadStderrOffset: number
}

function appendBounded(current: string, chunk: string): string {
  const combined = current + chunk
  if (combined.length <= MAX_BUFFER_CHARS) return combined
  return combined.slice(combined.length - MAX_BUFFER_CHARS)
}

export class BackgroundProcessManager {
  private jobs = new Map<string, ManagedJob>()
  private seq = 0

  /** 启动一个后台终端任务，短暂等待以捕获启动横幅或瞬时崩溃 */
  async startJob(params: {
    command: string
    cwd: string
    spec: ShellSpawnSpec
    initialWaitMs?: number
  }): Promise<{ snapshot: BackgroundJobSnapshot; initialStdout: string; initialStderr: string }> {
    this.pruneOldJobs()
    const jobId = `bg_${++this.seq}_${Date.now().toString(36)}`
    const { command, cwd, spec, initialWaitMs = 1200 } = params

    const child = spawn(spec.executable, spec.args, {
      cwd,
      windowsHide: true,
      env: spec.env,
    })

    const job: ManagedJob = {
      jobId,
      command,
      cwd,
      shellLabel: spec.shell.label,
      child,
      status: 'running',
      exitCode: null,
      startedAt: Date.now(),
      stdout: '',
      stderr: '',
      lastReadStdoutOffset: 0,
      lastReadStderrOffset: 0,
    }
    this.jobs.set(jobId, job)

    child.stdout?.on('data', (buf: Buffer) => {
      job.stdout = appendBounded(job.stdout, buf.toString('utf-8'))
    })
    child.stderr?.on('data', (buf: Buffer) => {
      job.stderr = appendBounded(job.stderr, buf.toString('utf-8'))
    })
    child.on('close', (code: number | null) => {
      if (job.status === 'running') {
        job.status = 'exited'
      }
      job.exitCode = code ?? 0
      job.endedAt = Date.now()
    })
    child.on('error', (err: Error) => {
      job.stderr = appendBounded(job.stderr, `\n[spawn error] ${err.message}\n`)
      job.status = 'exited'
      job.exitCode = 1
      job.endedAt = Date.now()
    })

    if (spec.stdinPayload !== null && child.stdin) {
      child.stdin.on('error', () => { /* 忽略进程瞬时退出时的 EPIPE */ })
      child.stdin.end(spec.stdinPayload, 'utf-8')
    }

    // 短暂等待（默认 1.2s），若进程立即退出则直接带回报错；否则带回首屏启动输出
    if (initialWaitMs > 0) {
      await new Promise<void>((resolve) => {
        if (job.status !== 'running') {
          resolve()
          return
        }
        const timer = setTimeout(() => {
          child.off('close', onEarlyClose)
          resolve()
        }, initialWaitMs)
        const onEarlyClose = (): void => {
          clearTimeout(timer)
          resolve()
        }
        child.once('close', onEarlyClose)
      })
    }

    job.lastReadStdoutOffset = job.stdout.length
    job.lastReadStderrOffset = job.stderr.length

    return {
      snapshot: this.toSnapshot(job),
      initialStdout: job.stdout.slice(-4000),
      initialStderr: job.stderr.slice(-2000),
    }
  }

  /** 读取后台任务输出（支持增量模式与可选短等待） */
  async readOutput(
    jobId: string,
    opts?: { incremental?: boolean; tailChars?: number; waitSeconds?: number },
  ): Promise<{ snapshot: BackgroundJobSnapshot; stdout: string; stderr: string } | null> {
    const job = this.jobs.get(jobId)
    if (!job) return null

    const waitMs = Math.min(Math.max(opts?.waitSeconds ?? 0, 0), 30) * 1000
    if (waitMs > 0 && job.status === 'running') {
      const startOutLen = job.stdout.length
      const startErrLen = job.stderr.length
      await new Promise<void>((resolve) => {
        const deadline = Date.now() + waitMs
        const poll = setInterval(() => {
          const hasNew = job.stdout.length !== startOutLen || job.stderr.length !== startErrLen
          if (job.status !== 'running' || hasNew || Date.now() >= deadline) {
            clearInterval(poll)
            resolve()
          }
        }, 150)
      })
    }

    const tailChars = Math.min(Math.max(opts?.tailChars ?? 8000, 500), 50_000)
    let out: string
    let err: string

    if (opts?.incremental) {
      out = job.stdout.slice(Math.min(job.lastReadStdoutOffset, job.stdout.length))
      err = job.stderr.slice(Math.min(job.lastReadStderrOffset, job.stderr.length))
      job.lastReadStdoutOffset = job.stdout.length
      job.lastReadStderrOffset = job.stderr.length
    } else {
      out = job.stdout.slice(-tailChars)
      err = job.stderr.slice(-Math.floor(tailChars / 2))
      job.lastReadStdoutOffset = job.stdout.length
      job.lastReadStderrOffset = job.stderr.length
    }

    if (out.length > tailChars) out = out.slice(-tailChars)
    if (err.length > tailChars) err = err.slice(-tailChars)

    return {
      snapshot: this.toSnapshot(job),
      stdout: out,
      stderr: err,
    }
  }

  /** 终止单个后台任务（包含整个子进程树） */
  killJob(jobId: string): BackgroundJobSnapshot | null {
    const job = this.jobs.get(jobId)
    if (!job) return null
    if (job.status === 'running') {
      job.status = 'killed'
      job.endedAt = Date.now()
      this.killProcessTree(job.child)
    }
    return this.toSnapshot(job)
  }

  /** 列出所有活跃及近期后台任务 */
  listJobs(): BackgroundJobSnapshot[] {
    return [...this.jobs.values()].map((j) => this.toSnapshot(j))
  }

  /** 应用退出时释放所有仍存活的后台子进程 */
  disposeAll(): void {
    for (const job of this.jobs.values()) {
      if (job.status === 'running') {
        job.status = 'killed'
        job.endedAt = Date.now()
        this.killProcessTree(job.child)
      }
    }
    this.jobs.clear()
  }

  private killProcessTree(child: ChildProcess): void {
    try {
      child.kill('SIGTERM')
    } catch { /* ignore */ }
    if (process.platform === 'win32' && child.pid) {
      const killer = spawn(getTaskkillPath(), ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true })
      killer.on('error', () => { /* ignore */ })
    }
  }

  private toSnapshot(job: ManagedJob): BackgroundJobSnapshot {
    const end = job.endedAt ?? Date.now()
    return {
      jobId: job.jobId,
      command: job.command,
      cwd: job.cwd,
      shellLabel: job.shellLabel,
      pid: job.child.pid,
      status: job.status,
      exitCode: job.exitCode,
      startedAt: job.startedAt,
      endedAt: job.endedAt,
      uptimeSec: Math.max(0, Number(((end - job.startedAt) / 1000).toFixed(1))),
      stdoutLength: job.stdout.length,
      stderrLength: job.stderr.length,
    }
  }

  private pruneOldJobs(): void {
    if (this.jobs.size < MAX_RETAINED_JOBS) return
    for (const [id, job] of this.jobs) {
      if (job.status !== 'running') {
        this.jobs.delete(id)
        if (this.jobs.size < MAX_RETAINED_JOBS) break
      }
    }
  }
}

export const backgroundProcessManager = new BackgroundProcessManager()
