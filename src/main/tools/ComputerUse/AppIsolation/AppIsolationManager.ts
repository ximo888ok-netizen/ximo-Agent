/**
 * AppIsolationManager — Windows 独立应用隔离舱管理器（仿 DeepSeek Harness）
 *
 * 将任意运行中的国产桌面软件（微信、千牛、WPS、钉钉、飞书、剪映等）单独隔离停放，
 * 通过 PrintWindow(PW_RENDERFULLCONTENT) 单独截取该软件画面，通过 UIA Pattern 或
 * PostMessageW 窗口级消息实现「零抢屏、零抢焦点、零物理鼠标位移」后台操控。
 */
import { execFile, spawn } from 'child_process'
import { promisify } from 'util'
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import type {
  AppIsolationMode,
  IsolatedActionResult,
  IsolatedAppSession,
  IsolatedUiNode,
  IsolatedWindowCandidate,
} from '@shared/types'
import { buildHarnessPsCommand, parseWin32KeySpec, type HarnessOp } from './win32-harness-script'

const execFileAsync = promisify(execFile)

const PS_EXE = process.env.SystemRoot
  ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : 'powershell.exe'

export type HarnessRunner = (op: HarnessOp, env?: Record<string, string>, timeoutMs?: number) => Promise<unknown>

async function defaultRunPs(op: HarnessOp, env: Record<string, string> = {}, timeoutMs = 15_000): Promise<unknown> {
  if (process.platform !== 'win32') {
    throw new Error('独立应用隔离舱仅支持 Windows 平台')
  }
  const command = buildHarnessPsCommand(op)
  const { stdout } = await execFileAsync(
    PS_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
    {
      timeout: timeoutMs,
      windowsHide: true,
      maxBuffer: 8 * 1024 * 1024,
      env: { ...process.env, ...env },
      encoding: 'utf-8',
    },
  )
  const trimmed = String(stdout ?? '').trim()
  if (!trimmed) return null
  return JSON.parse(trimmed)
}

export class AppIsolationManager {
  private readonly sessions = new Map<string, IsolatedAppSession>()
  private readonly run: HarnessRunner
  private readonly shotsDir: string

  constructor(deps: { run?: HarnessRunner; shotsDir?: string } = {}) {
    this.run = deps.run ?? defaultRunPs
    this.shotsDir = deps.shotsDir ?? join(tmpdir(), 'ximo-isolated-shots')
  }

  getSessions(): IsolatedAppSession[] {
    return [...this.sessions.values()]
  }

  /** 按会话 ID、HWND 或标题关键词解析活跃隔离会话（缺省取最近接管的会话） */
  resolveSession(target?: string): IsolatedAppSession | undefined {
    if (!target) return [...this.sessions.values()].at(-1)
    const q = target.trim().toLowerCase()
    for (const s of this.sessions.values()) {
      if (s.id === target || s.hwnd === target) return s
    }
    for (const s of this.sessions.values()) {
      if (s.title.toLowerCase().includes(q) || s.appName.toLowerCase().includes(q)) return s
    }
    return undefined
  }

  async listWindows(): Promise<IsolatedWindowCandidate[]> {
    const raw = await this.run('list')
    if (!raw) return []
    const arr = Array.isArray(raw) ? raw : [raw]
    return arr.map((item) => {
      const r = item as Record<string, unknown>
      return {
        hwnd: String(r.hwnd ?? ''),
        pid: Number(r.pid ?? 0),
        appName: String(r.appName ?? ''),
        title: String(r.title ?? ''),
        width: Number(r.width ?? 0),
        height: Number(r.height ?? 0),
        isMinimized: Boolean(r.isMinimized),
        isFocused: Boolean(r.isFocused),
      }
    }).filter((w) => Boolean(w.hwnd))
  }

  /** 将指定软件窗口接管进后台隔离舱（支持传 HWND、进程名或标题关键词） */
  async attach(
    query: string,
    mode: AppIsolationMode = 'background-zorder',
  ): Promise<{ ok: boolean; session?: IsolatedAppSession; error?: string }> {
    const windows = await this.listWindows()
    const q = query.trim().toLowerCase()
    const hit = windows.find((w) => w.hwnd === query.trim())
      ?? windows.find((w) => w.title.toLowerCase().includes(q) || w.appName.toLowerCase().includes(q))
    if (!hit) {
      return { ok: false, error: `未找到可隔离的软件窗口：${query}` }
    }

    const res = (await this.run('attach', { XH_HWND: hit.hwnd, XH_MODE: mode })) as Record<string, unknown> | null
    if (!res?.ok) {
      return { ok: false, error: String(res?.error || '窗口隔离接管失败') }
    }

    const existing = [...this.sessions.values()].find((s) => s.hwnd === hit.hwnd)
    const id = existing?.id ?? `iso_${hit.hwnd}`
    const session: IsolatedAppSession = {
      id,
      hwnd: hit.hwnd,
      pid: hit.pid,
      appName: hit.appName,
      title: hit.title,
      mode,
      originalRect: existing?.originalRect ?? {
        x: Number(res.origX ?? 0),
        y: Number(res.origY ?? 0),
        width: Number(res.origW ?? hit.width),
        height: Number(res.origH ?? hit.height),
      },
      width: Number(res.width ?? hit.width),
      height: Number(res.height ?? hit.height),
      attachedAt: existing?.attachedAt ?? Date.now(),
    }
    this.sessions.set(id, session)

    // 接管后立即通过 PrintWindow 抓取首帧，供 UI 画中画与模型即时预览
    const cap = await this.capture(id)
    if (cap.ok && cap.screenshot) {
      session.lastScreenshot = cap.screenshot
      session.lastCaptureAt = Date.now()
    }
    return { ok: true, session: { ...session } }
  }

  /** 后台静默启动指定 Windows 可执行程序并直接接管进隔离舱 */
  async launchIsolated(
    executable: string,
    args: string[] = [],
    mode: AppIsolationMode = 'background-zorder',
  ): Promise<{ ok: boolean; session?: IsolatedAppSession; error?: string }> {
    if (!executable.trim()) return { ok: false, error: 'executable 不能为空' }
    let spawnError: Error | null = null
    const child = spawn(executable.trim(), args, { detached: true, stdio: 'ignore', windowsHide: false })
    child.on('error', (err) => { spawnError = err })
    child.unref()
    // 给 spawn error 事件一个 tick 机会，避免同步失败后轮询 6 秒或未捕获异常崩溃
    await new Promise((r) => setTimeout(r, 80))
    if (spawnError) {
      return { ok: false, error: `无法启动程序：${(spawnError as Error).message}` }
    }
    const pid = child.pid
    if (!pid) return { ok: false, error: `无法启动程序：${executable}` }

    // 轮询等待顶层窗口就绪（最多 6 秒）
    const deadline = Date.now() + 6_000
    while (Date.now() < deadline) {
      if (spawnError) return { ok: false, error: `无法启动程序：${(spawnError as Error).message}` }
      await new Promise((r) => setTimeout(r, 400))
      const wins = await this.listWindows()
      const hit = wins.find((w) => w.pid === pid)
      if (hit) return this.attach(hit.hwnd, mode)
    }
    return { ok: false, error: `已启动进程 (PID ${pid})，但 6 秒内未检测到可见窗口` }
  }

  /** 通过 PrintWindow 单独截取隔离软件画面（被其他窗口完全遮挡仍清晰可用） */
  async capture(target?: string): Promise<IsolatedActionResult> {
    const session = this.resolveSession(target)
    if (!session) return { ok: false, error: '当前没有已接管的隔离软件，请先调用 isolated_attach' }

    mkdirSync(this.shotsDir, { recursive: true })
    const outPath = join(this.shotsDir, `iso-${session.hwnd}-${Date.now()}.png`)
    const res = (await this.run('capture', { XH_HWND: session.hwnd, XH_OUT: outPath }, 15_000)) as Record<string, unknown> | null
    if (!res?.ok) {
      return { ok: false, deliveryMode: 'print-window', error: String(res?.error || 'PrintWindow 截图失败') }
    }

    let screenshot: string | undefined
    try {
      const b64 = readFileSync(outPath).toString('base64')
      screenshot = `data:image/png;base64,${b64}`
    } catch { /* 测试注入模式可能不落盘 */ }

    session.width = Number(res.width ?? session.width)
    session.height = Number(res.height ?? session.height)
    session.lastCaptureAt = Date.now()
    if (screenshot) session.lastScreenshot = screenshot
    this.pruneOldShots()

    return {
      ok: true,
      deliveryMode: 'print-window',
      screenshot,
      savedPath: outPath,
      width: session.width,
      height: session.height,
    }
  }

  async click(
    target: string | undefined,
    x: number,
    y: number,
    button: 'left' | 'right' = 'left',
    doubleClick = false,
  ): Promise<IsolatedActionResult> {
    const session = this.resolveSession(target)
    if (!session) return { ok: false, error: '未找到目标隔离软件，请先 isolated_attach' }
    const op: HarnessOp = doubleClick ? 'double_click' : 'click'
    const res = (await this.run(op, {
      XH_HWND: session.hwnd,
      XH_X: String(Math.round(x)),
      XH_Y: String(Math.round(y)),
      XH_BTN: button,
    })) as Record<string, unknown> | null
    if (!res?.ok) return { ok: false, deliveryMode: 'post-message', error: String(res?.error || '后台点击失败') }
    return { ok: true, deliveryMode: 'post-message', detail: `后台${doubleClick ? '双击' : '点击'} (${Math.round(x)}, ${Math.round(y)})` }
  }

  async scroll(target: string | undefined, x: number, y: number, delta: number): Promise<IsolatedActionResult> {
    const session = this.resolveSession(target)
    if (!session) return { ok: false, error: '未找到目标隔离软件，请先 isolated_attach' }
    const res = (await this.run('scroll', {
      XH_HWND: session.hwnd,
      XH_X: String(Math.round(x)),
      XH_Y: String(Math.round(y)),
      XH_DELTA: String(Math.round(delta)),
    })) as Record<string, unknown> | null
    if (!res?.ok) return { ok: false, deliveryMode: 'post-message', error: String(res?.error || '后台滚动失败') }
    return { ok: true, deliveryMode: 'post-message', detail: `后台滚动 ${delta}` }
  }

  async typeText(target: string | undefined, text: string, x = -1, y = -1): Promise<IsolatedActionResult> {
    const session = this.resolveSession(target)
    if (!session) return { ok: false, error: '未找到目标隔离软件，请先 isolated_attach' }
    const res = (await this.run('type', {
      XH_HWND: session.hwnd,
      XH_TEXT_B64: Buffer.from(text, 'utf8').toString('base64'),
      XH_X: String(Math.round(x)),
      XH_Y: String(Math.round(y)),
    })) as Record<string, unknown> | null
    if (!res?.ok) return { ok: false, deliveryMode: 'post-message', error: String(res?.error || '后台文本输入失败') }
    return { ok: true, deliveryMode: 'post-message', detail: `已通过 WM_CHAR 静默输入 ${text.length} 字符` }
  }

  async keyPress(target: string | undefined, keySpec: string): Promise<IsolatedActionResult> {
    const session = this.resolveSession(target)
    if (!session) return { ok: false, error: '未找到目标隔离软件，请先 isolated_attach' }
    const parsed = parseWin32KeySpec(keySpec)
    if (!parsed) return { ok: false, error: `不支持的按键组合: ${keySpec}` }
    const res = (await this.run('key', {
      XH_HWND: session.hwnd,
      XH_VK: String(parsed.vk),
      XH_CTRL: parsed.ctrl ? '1' : '0',
      XH_SHIFT: parsed.shift ? '1' : '0',
      XH_ALT: parsed.alt ? '1' : '0',
    })) as Record<string, unknown> | null
    if (!res?.ok) return { ok: false, deliveryMode: 'post-message', error: String(res?.error || '后台按键失败') }
    return { ok: true, deliveryMode: 'post-message', detail: `已后台发送按键 ${keySpec}` }
  }

  async inspectUi(target?: string): Promise<{ ok: boolean; nodes: IsolatedUiNode[]; error?: string }> {
    const session = this.resolveSession(target)
    if (!session) return { ok: false, nodes: [], error: '未找到目标隔离软件，请先 isolated_attach' }
    const res = (await this.run('uia_tree', { XH_HWND: session.hwnd }, 20_000)) as Record<string, unknown> | null
    if (!res?.ok) return { ok: false, nodes: [], error: String(res?.error || 'UIA 控件树读取失败') }
    const nodes = Array.isArray(res.nodes) ? (res.nodes as IsolatedUiNode[]) : []
    return { ok: true, nodes }
  }

  async invokeUi(
    target: string | undefined,
    controlQuery: string,
    uiaAction: 'invoke' | 'set_value' | 'toggle' | 'select' = 'invoke',
    value = '',
  ): Promise<IsolatedActionResult> {
    const session = this.resolveSession(target)
    if (!session) return { ok: false, error: '未找到目标隔离软件，请先 isolated_attach' }
    const res = (await this.run('uia_act', {
      XH_HWND: session.hwnd,
      XH_QUERY_B64: Buffer.from(controlQuery, 'utf8').toString('base64'),
      XH_ACT: uiaAction,
      XH_VAL_B64: Buffer.from(value, 'utf8').toString('base64'),
    }, 15_000)) as Record<string, unknown> | null
    if (!res?.ok) return { ok: false, deliveryMode: 'uia', error: String(res?.error || 'UIA 后台调用失败') }
    return { ok: true, deliveryMode: 'uia', detail: String(res.detail || `UIA ${uiaAction} 成功`) }
  }

  async release(target?: string): Promise<{ ok: boolean; releasedId?: string; error?: string }> {
    const session = this.resolveSession(target)
    if (!session) return { ok: false, error: '未找到要归还的隔离会话' }
    const r = session.originalRect
    await this.run('release', {
      XH_HWND: session.hwnd,
      XH_X: String(r.x),
      XH_Y: String(r.y),
      XH_W: String(r.width),
      XH_H: String(r.height),
    }).catch(() => {})
    this.sessions.delete(session.id)
    return { ok: true, releasedId: session.id }
  }

  async releaseAll(): Promise<{ ok: boolean; count: number }> {
    const ids = [...this.sessions.keys()]
    for (const id of ids) await this.release(id)
    return { ok: true, count: ids.length }
  }

  private pruneOldShots(): void {
    try {
      const cutoff = Date.now() - 2 * 3600 * 1000
      for (const name of readdirSync(this.shotsDir)) {
        if (!name.startsWith('iso-') || !name.endsWith('.png')) continue
        const full = join(this.shotsDir, name)
        if (statSync(full).mtimeMs < cutoff) unlinkSync(full)
      }
    } catch { /* 清理失败不影响主流程 */ }
  }
}

export const appIsolationManager = new AppIsolationManager()
