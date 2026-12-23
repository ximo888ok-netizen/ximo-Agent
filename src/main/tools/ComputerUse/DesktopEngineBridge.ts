/**
 * DesktopEngineBridge — 常驻原生 Rust 桌面操控引擎（ximo-desktop-engine.exe）通信桥
 *
 * 纯电脑操控（零语音/音频依赖）：
 * - 单例常驻 NDJSON over stdio 长连接（无端口占用、随 Electron 进程同生共死）
 * - 同时支撑【前台桌面操控】与【后台应用隔离舱】双通道
 * - 实时监听原生 Win32 低级钩子推送的 `user_takeover`（人手接管）与 `emergency_stop`（双 Esc 急停），
 *   第一时间熔断在途操控并同步全屏泛光 Overlay 状态反馈
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'child_process'
import { randomUUID } from 'crypto'
import { existsSync, copyFileSync, statSync } from 'fs'
import { access, constants as fsConstants, mkdir } from 'fs/promises'
import { dirname, join } from 'path'
import { app } from 'electron'

const ENGINE_PROTOCOL_VERSION = 1

/**
 * 懒解析助手目录 — 避免模块顶层依赖 electron.app（测试/纯 Node 环境无 app 会直接抛异常）。
 * 生产环境等价于 paths.piHelperDir（userData/pi-computer-use）。
 */
function resolvePiHelperDir(): string {
  try {
    return join(app.getPath('userData'), 'pi-computer-use')
  } catch {
    return join(process.cwd(), 'pi-computer-use')
  }
}

export const DESKTOP_ENGINE_PATH = join(resolvePiHelperDir(), 'ximo-desktop-engine.exe')

export type EngineSafetyEventType = 'user_takeover' | 'emergency_stop'

export interface EngineSafetyEvent {
  event: EngineSafetyEventType
  data: Record<string, unknown>
}

interface PendingRequest<T> {
  resolve(value: T): void
  reject(error: Error): void
  timer: NodeJS.Timeout
}

interface EngineWireMessage {
  protocolVersion?: number
  id?: string
  ok?: boolean
  result?: unknown
  error?: { message?: string; code?: string }
  event?: EngineSafetyEventType
  data?: Record<string, unknown>
}

type SafetyListener = (evt: EngineSafetyEvent) => void

class DesktopEngineBridge {
  private child?: ChildProcessWithoutNullStreams
  private buffer = ''
  private pending = new Map<string, PendingRequest<unknown>>()
  private safetyListeners = new Set<SafetyListener>()
  private _ready = false
  private _startPromise: Promise<boolean> | null = null
  private _lastSafetyStopAt = 0

  get ready(): boolean {
    return this._ready && !!this.child && this.child.exitCode === null && !this.child.killed
  }

  /** 注册安全接管 / 双 Esc 急停监听，返回取消函数 */
  onSafetyEvent(listener: SafetyListener): () => void {
    this.safetyListeners.add(listener)
    return () => {
      this.safetyListeners.delete(listener)
    }
  }

  /** 是否在最近 1.5 秒内刚触发过急停或接管 */
  wasRecentlyInterrupted(windowMs = 1500): boolean {
    return Date.now() - this._lastSafetyStopAt < windowMs
  }

  /** 解析 prebuilt 原生二进制路径（打包态优先读取 asarUnpack，避免从 .asar 内复制失败） */
  private resolvePrebuiltPath(): string | null {
    const candidates: string[] = []
    const resPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
    if (resPath) {
      candidates.push(join(resPath, 'app.asar.unpacked', 'prebuilt', 'win-x64', 'ximo-desktop-engine.exe'))
    }
    try {
      candidates.push(join(app.getAppPath(), 'prebuilt', 'win-x64', 'ximo-desktop-engine.exe'))
    } catch { /* ignore */ }
    candidates.push(join(process.cwd(), 'prebuilt', 'win-x64', 'ximo-desktop-engine.exe'))
    for (const p of candidates) {
      if (existsSync(p)) return p
    }
    return null
  }

  /** 检查原生 Rust 引擎是否已存在（含 prebuilt 自动部署路径） */
  hasBinary(): boolean {
    if (process.platform !== 'win32') return false
    if (existsSync(DESKTOP_ENGINE_PATH)) return true
    return this.resolvePrebuiltPath() !== null
  }

  /** 尝试启动常驻 Rust 引擎；未编译二进制时返回 false（调用方平滑降级） */
  async ensureReady(): Promise<boolean> {
    if (process.platform !== 'win32') return false
    if (this.ready) return true
    if (this._startPromise) return this._startPromise

    this._startPromise = this.doStart().finally(() => {
      this._startPromise = null
    })
    return this._startPromise
  }

  /** 向原生 Rust 引擎发送命令并等待 JSON 回执 */
  async command<T = Record<string, unknown>>(
    cmd: string,
    args: Record<string, unknown> = {},
    timeoutMs = 15_000,
  ): Promise<T> {
    const ok = await this.ensureReady()
    if (!ok) {
      throw new Error('ximo-desktop-engine.exe 尚未编译或不可用')
    }
    return this.sendRaw<T>(cmd, args, timeoutMs)
  }

  /** 清除急停标志（新任务启动前调用） */
  async clearEmergencyStop(): Promise<void> {
    if (!this.ready) return
    await this.sendRaw('clear_stop', {}, 2_000).catch(() => {})
  }

  /** 强制释放引擎可能按住的修饰键/鼠标按键 */
  async releaseAll(): Promise<void> {
    if (!this.ready) return
    await this.sendRaw('release_all', {}, 2_000).catch(() => {})
  }

  dispose(): void {
    const err = new Error('DesktopEngineBridge 已关闭')
    for (const req of this.pending.values()) {
      clearTimeout(req.timer)
      req.reject(err)
    }
    this.pending.clear()
    this.buffer = ''

    const child = this.child
    this.child = undefined
    this._ready = false
    if (!child) return

    child.stdin.destroy()
    child.stdout.destroy()
    child.stderr.destroy()
    child.kill()
    child.unref()
  }

  private rejectAllPending(reason: string): void {
    if (this.pending.size === 0) return
    const err = new Error(reason)
    for (const req of this.pending.values()) {
      clearTimeout(req.timer)
      req.reject(err)
    }
    this.pending.clear()
  }

  private async doStart(): Promise<boolean> {
    const installed = await this.isInstalled()
    if (!installed) {
      const deployed = await this.autoDeploy()
      if (!deployed) return false
    } else {
      // 版本同步：若安装包内置了更新版本或不同体积的 prebuilt 二进制，启动前自动覆盖升级
      this.syncPrebuiltIfNewer()
    }

    await mkdir(dirname(DESKTOP_ENGINE_PATH), { recursive: true })
    const child = spawn(DESKTOP_ENGINE_PATH, [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdin.setDefaultEncoding('utf8')

    child.stdout.on('data', (chunk: string) => this.onStdout(chunk))
    child.stderr.on('data', (chunk: string) => {
      console.warn('[desktop-engine] stderr:', chunk.trim())
    })
    child.on('exit', (code) => {
      console.warn(`[desktop-engine] 进程退出 code=${code}`)
      if (this.child === child) {
        this.child = undefined
        this._ready = false
        this.rejectAllPending(`桌面引擎意外退出 (code=${code})`)
      }
    })
    child.on('error', (err) => {
      console.error('[desktop-engine] 进程错误:', err)
      if (this.child === child) {
        this.child = undefined
        this._ready = false
        this.rejectAllPending(`桌面引擎进程异常: ${err.message}`)
      }
    })

    this.child = child
    this.buffer = ''

    try {
      await this.sendRaw('ping', {}, 4_000)
      this._ready = true
      return true
    } catch (e) {
      console.warn('[desktop-engine] ping 验证失败，将回退兼容后端:', (e as Error).message)
      this.dispose()
      return false
    }
  }

  private async isInstalled(): Promise<boolean> {
    try {
      await access(DESKTOP_ENGINE_PATH, fsConstants.X_OK)
      return true
    } catch {
      return false
    }
  }

  private syncPrebuiltIfNewer(): void {
    try {
      const src = this.resolvePrebuiltPath()
      if (!src || src === DESKTOP_ENGINE_PATH) return
      const srcStat = statSync(src)
      const dstStat = statSync(DESKTOP_ENGINE_PATH)
      if (srcStat.size !== dstStat.size || srcStat.mtimeMs > dstStat.mtimeMs + 1000) {
        copyFileSync(src, DESKTOP_ENGINE_PATH)
        console.log('[desktop-engine] 已自动同步新版原生桌面引擎二进制')
      }
    } catch { /* 旧二进制可能正被其他实例占用，忽略升级不阻断启动 */ }
  }

  private async autoDeploy(): Promise<boolean> {
    try {
      const src = this.resolvePrebuiltPath()
      if (!src) return false
      await mkdir(dirname(DESKTOP_ENGINE_PATH), { recursive: true })
      copyFileSync(src, DESKTOP_ENGINE_PATH)
      return true
    } catch (e) {
      console.warn('[desktop-engine] 自动部署失败:', (e as Error).message)
      return false
    }
  }

  private sendRaw<T>(cmd: string, args: Record<string, unknown>, timeoutMs: number): Promise<T> {
    const child = this.child
    if (!child || child.exitCode !== null || child.killed) {
      return Promise.reject(new Error('DesktopEngineBridge 未连接'))
    }
    const id = randomUUID()
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`桌面引擎命令 '${cmd}' 超时（${timeoutMs}ms）`))
      }, timeoutMs)

      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
      })

      const payload = JSON.stringify({ protocolVersion: ENGINE_PROTOCOL_VERSION, id, cmd, args })
      child.stdin.write(payload + '\n', (err) => {
        if (err) {
          this.pending.delete(id)
          clearTimeout(timer)
          reject(err)
        }
      })
    })
  }

  private onStdout(chunk: string): void {
    this.buffer += chunk
    for (;;) {
      const nl = this.buffer.indexOf('\n')
      if (nl < 0) return
      const line = this.buffer.slice(0, nl).trim()
      this.buffer = this.buffer.slice(nl + 1)
      if (!line) continue

      let msg: EngineWireMessage
      try {
        msg = JSON.parse(line) as EngineWireMessage
      } catch {
        continue
      }

      // 异步安全事件（用户物理接管 / 双 Esc 硬急停）
      if (msg.event === 'user_takeover' || msg.event === 'emergency_stop') {
        this._lastSafetyStopAt = Date.now()
        const evt: EngineSafetyEvent = { event: msg.event, data: msg.data ?? {} }
        for (const fn of this.safetyListeners) {
          try {
            fn(evt)
          } catch { /* 单个监听器异常不影响其余回调 */ }
        }
        continue
      }

      if (!msg.id) continue
      const pending = this.pending.get(msg.id)
      if (!pending) continue
      this.pending.delete(msg.id)
      clearTimeout(pending.timer)

      if (msg.ok === true) {
        pending.resolve(msg.result)
      } else {
        const err = new Error(msg.error?.message ?? '桌面引擎命令执行失败') as Error & { code?: string }
        err.code = msg.error?.code
        pending.reject(err)
      }
    }
  }
}

export const desktopEngineBridge = new DesktopEngineBridge()
