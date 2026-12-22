/**
 * wsl-bus-bridge — WSL 桌面协议收敛桥（统一走 agent-hostd / DesktopBus）
 *
 * 将 WSL AgentWorkspace 从「每次动作 fork 一次 wsl.exe + bash + xdotool」
 * 收敛到与 ximo-OS 主机完全一致的持久化 WebSocket DesktopBus 协议：
 * - 自动探测 WSL 内 ~/ximo-host 或 /opt/ximo-host 的 agent-hostd 与访问令牌
 * - 若已安装但未运行，自动通过 ~/ximo-host/ximo-host start 拉起常驻守护进程
 * - 连接成功后，所有桌面操作经持久化 WS RPC 下发（<15ms 延迟）
 * - 未部署或断连时透明返回 null，由调用方诚实降级回 wsl-cli-fallback
 */
import { HostClient } from '@main/host/HostClient'
import type { DesktopAction } from '@shared/types/cockpit'
import { execWslRaw } from './wsl-exec'

export type WslTransportMode = 'desktop-bus' | 'wsl-cli-fallback'

export interface WslBusBridgeDeps {
  execWsl?: (cmd: string, timeoutMs?: number) => Promise<string>
  createClient?: () => Pick<HostClient, 'connect' | 'disconnect' | 'isConnected' | 'desktopRequest'>
  hostUrl?: string
}

const DEFAULT_WSL_HOST_URL = 'http://127.0.0.1:17890'

export class WslBusBridge {
  private client: Pick<HostClient, 'connect' | 'disconnect' | 'isConnected' | 'desktopRequest'> | null = null
  private connecting: Promise<boolean> | null = null
  private lastProbeAt = 0
  private readonly execWsl: (cmd: string, timeoutMs?: number) => Promise<string>
  private readonly createClientFn: () => Pick<HostClient, 'connect' | 'disconnect' | 'isConnected' | 'desktopRequest'>
  private readonly hostUrl: string

  constructor(deps: WslBusBridgeDeps = {}) {
    this.execWsl = deps.execWsl ?? execWslRaw
    this.createClientFn = deps.createClient ?? (() => new HostClient({
      status: () => {},
      tasks: () => {},
      event: () => {},
    }))
    this.hostUrl = deps.hostUrl ?? DEFAULT_WSL_HOST_URL
  }

  /** 当前传输模式（诚实上报，不伪装） */
  get transport(): WslTransportMode {
    return this.isConnected() ? 'desktop-bus' : 'wsl-cli-fallback'
  }

  isConnected(): boolean {
    return !!this.client?.isConnected()
  }

  /**
   * 尝试连接 WSL 内的 agent-hostd：
   * 1. 若尚未运行且 ~/ximo-host/ximo-host 已部署，自动拉起
   * 2. 读取 token（~/ximo-host/config/token 或 /opt/ximo-host/config/token）
   * 3. 建立持久化 WS 连接并等待就绪（最多 3.5s）
   */
  async ensureConnected(): Promise<boolean> {
    if (this.isConnected()) return true
    const now = Date.now()
    // 探测失败后 15s 内冷却，避免每次点击重复拉 wsl.exe
    if (now - this.lastProbeAt < 15_000 && !this.connecting) return false
    this.connecting ??= this.doConnect().finally(() => {
      this.connecting = null
    })
    return this.connecting
  }

  private async doConnect(): Promise<boolean> {
    this.lastProbeAt = Date.now()
    try {
      const tokenOut = await this.execWsl(
        'if [ -x "$HOME/ximo-host/ximo-host" ]; then ' +
        '  "$HOME/ximo-host/ximo-host" status >/dev/null 2>&1 || "$HOME/ximo-host/ximo-host" start >/dev/null 2>&1 || true; ' +
        'fi; ' +
        'for f in "$HOME/ximo-host/config/token" /root/ximo-host/config/token /opt/ximo-host/config/token; do ' +
        '  if [ -r "$f" ]; then cat "$f"; break; fi; ' +
        'done',
        12_000,
      )
      const token = tokenOut.trim().split(/\r?\n/).pop()?.trim() ?? ''
      if (!token) return false

      this.client?.disconnect()
      const client = this.createClientFn()
      this.client = client
      client.connect(this.hostUrl, token)

      // 轮询等待 WS 握手完成（最多 3.5s）
      const deadline = Date.now() + 3_500
      while (Date.now() < deadline) {
        if (client.isConnected()) return true
        await new Promise((r) => setTimeout(r, 80))
      }
      client.disconnect()
      this.client = null
      return false
    } catch {
      return false
    }
  }

  /**
   * 通过统一 DesktopBus 发送动作。
   * 返回 `{ ok, data }` 表示已由 DesktopBus 处理；返回 `null` 表示未连接，由调用方回退 CLI。
   */
  async tryDispatch<T = unknown>(
    action: DesktopAction,
    params?: Record<string, unknown>,
  ): Promise<{ ok: boolean; data?: T; error?: string } | null> {
    if (!this.isConnected()) return null
    const res = await this.client!.desktopRequest(action, params)
    return { ok: res.ok, data: res.data as T | undefined, error: res.error }
  }

  disconnect(): void {
    this.client?.disconnect()
    this.client = null
    this.lastProbeAt = 0
  }
}

export const wslBusBridge = new WslBusBridge()
