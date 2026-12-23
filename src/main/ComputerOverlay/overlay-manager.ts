/**
 * overlay-manager — 系统级全屏透明点击穿透 Overlay 控制器
 *
 * 特性：
 * - 覆盖主显示器全屏四边，支持四边环境泛光 + 独立虚拟光标 + 底部状态胶囊
 * - `setIgnoreMouseEvents(true)` 保证键鼠事件 100% 透传到底层应用
 * - `setContentProtection(true)`（Windows WDA_EXCLUDEFROMCAPTURE）保证 AI 截屏不受泛光/虚拟光标干扰
 * - 动态跟随自适应思考强度调整光标移动速度与状态配色
 */

import { BrowserWindow, screen } from 'electron'
import type { ReasoningEffort } from '@shared/types'
import { buildComputerOverlayHtml } from './overlay-html'

export type OverlayVisualMode = 'observing' | 'acting' | 'turbo'

export interface OverlayActionPayload {
  actionLabel: string
  cursorTag?: string
  mode?: OverlayVisualMode
  x?: number
  y?: number
  /** 坐标空间：physical=物理像素（需除以 DPI scaleFactor）；dip=逻辑像素（默认按智能探测兼容旧调用） */
  coordSpace?: 'physical' | 'dip'
  click?: boolean
  dragPath?: Array<{ x: number; y: number }>
}

const EFFORT_LABELS: Record<ReasoningEffort, string> = {
  off: '直出 off',
  low: '极速 low',
  high: '标准 high',
  max: '深度 max',
  ultra: '旗舰 ultra',
}

class ComputerOverlayManagerImpl {
  private win: BrowserWindow | null = null
  private ready = false
  private idleTimer: NodeJS.Timeout | null = null
  private activeEffort: ReasoningEffort = 'low'
  private cursorMs = 150
  private visualMode: OverlayVisualMode = 'observing'
  private lastX = 640
  private lastY = 400

  /** 更新当前自适应思考强度与光标移动耗时 */
  setReasoningProfile(effort: ReasoningEffort, cursorMs: number, mode?: OverlayVisualMode): void {
    this.activeEffort = effort
    this.cursorMs = Math.max(60, Math.min(420, Math.round(cursorMs)))
    if (mode) this.visualMode = mode
  }

  getReasoningProfile(): { effort: ReasoningEffort; cursorMs: number; mode: OverlayVisualMode } {
    return { effort: this.activeEffort, cursorMs: this.cursorMs, mode: this.visualMode }
  }

  private async readVisualPrefs(): Promise<{ showGlow: boolean; showCursor: boolean; speedOverrideMs?: number }> {
    try {
      const { loadSettings } = await import('@main/store')
      const s = await loadSettings()
      const cc = s.computerControl
      const speedMap: Record<string, number | undefined> = {
        auto: undefined,
        fast: 95,
        normal: 185,
        precise: 290,
      }
      return {
        showGlow: cc?.overlayEnabled !== false,
        showCursor: cc?.virtualCursorEnabled !== false,
        speedOverrideMs: speedMap[cc?.cursorSpeed ?? 'auto'],
      }
    } catch {
      return { showGlow: true, showCursor: true }
    }
  }

  private async ensureWindow(): Promise<BrowserWindow | null> {
    if (this.win && !this.win.isDestroyed()) {
      return this.win
    }
    try {
      const display = screen.getPrimaryDisplay()
      const { x, y, width, height } = display.bounds
      this.lastX = Math.round(width / 2)
      this.lastY = Math.round(height / 2)

      const win = new BrowserWindow({
        x,
        y,
        width,
        height,
        transparent: true,
        frame: false,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        focusable: false,
        skipTaskbar: true,
        hasShadow: false,
        show: false,
        alwaysOnTop: true,
        enableLargerThanScreen: true,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          backgroundThrottling: false,
        },
      })

      win.setAlwaysOnTop(true, 'screen-saver')
      win.setIgnoreMouseEvents(true, { forward: false })
      // Windows 10/11 截屏排除：用户看得到四边泛光与虚拟光标，但 AI 截图看到的是干净无遮挡桌面
      if (typeof win.setContentProtection === 'function') {
        win.setContentProtection(true)
      }

      const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(buildComputerOverlayHtml())}`
      await win.loadURL(dataUrl)

      win.on('closed', () => {
        if (this.win === win) {
          this.win = null
          this.ready = false
        }
      })

      this.win = win
      this.ready = true
      return win
    } catch (e) {
      console.warn('[ComputerOverlay] 创建全屏 Overlay 失败:', (e as Error).message)
      return null
    }
  }

  private toDipPoint(rawX: number, rawY: number, coordSpace?: 'physical' | 'dip'): { x: number; y: number } {
    try {
      const display = screen.getPrimaryDisplay()
      const sf = display.scaleFactor || 1
      const { width, height } = display.bounds
      let x = rawX
      let y = rawY
      if (coordSpace === 'physical') {
        x = rawX / sf
        y = rawY / sf
      } else if (coordSpace !== 'dip') {
        // 兼容未传 coordSpace 的旧调用：超出 DIP 范围但落在物理像素范围时换算为 DIP
        if (rawX > width && rawX <= width * sf + 20) x = rawX / sf
        if (rawY > height && rawY <= height * sf + 20) y = rawY / sf
      }
      return {
        x: Math.max(4, Math.min(width - 4, Math.round(x))),
        y: Math.max(4, Math.min(height - 4, Math.round(y))),
      }
    } catch {
      return { x: Math.round(rawX), y: Math.round(rawY) }
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }

  /** 向全屏 Overlay 推送实时动作（四边泛光 + 独立虚拟光标位移 + 点击波纹） */
  async emitAction(action: OverlayActionPayload): Promise<void> {
    const prefs = await this.readVisualPrefs()
    if (!prefs.showGlow && !prefs.showCursor) return

    const win = await this.ensureWindow()
    if (!win || !this.ready || win.isDestroyed()) return

    this.clearIdleTimer()
    if (!win.isVisible()) {
      win.showInactive()
    }

    let pt: { x: number; y: number } | undefined
    if (typeof action.x === 'number' && typeof action.y === 'number') {
      pt = this.toDipPoint(action.x, action.y, action.coordSpace)
      this.lastX = pt.x
      this.lastY = pt.y
    }

    const dragPath = action.dragPath?.map((p) => this.toDipPoint(p.x, p.y, action.coordSpace))
    const effectiveMode = action.mode ?? this.visualMode
    const effectiveMs = prefs.speedOverrideMs ?? this.cursorMs

    const payload = {
      type: 'update',
      showGlow: prefs.showGlow,
      showCursor: prefs.showCursor,
      mode: effectiveMode,
      cursorMs: effectiveMs,
      effortLabel: EFFORT_LABELS[this.activeEffort] ?? this.activeEffort,
      actionLabel: action.actionLabel,
      cursorTag: action.cursorTag,
      x: pt?.x ?? this.lastX,
      y: pt?.y ?? this.lastY,
      click: Boolean(action.click),
      dragPath,
    }

    await win.webContents.executeJavaScript(`window.__ximoOverlay && window.__ximoOverlay(${JSON.stringify(payload)})`).catch(() => {})
    this.scheduleIdleHide(6500)
  }

  /** 延迟柔和淡出（任务结束或空闲后自动收起泛光与虚拟光标） */
  scheduleIdleHide(delayMs = 2500): void {
    this.clearIdleTimer()
    this.idleTimer = setTimeout(() => {
      void this.hide()
    }, delayMs)
  }

  async hide(): Promise<void> {
    this.clearIdleTimer()
    if (!this.win || this.win.isDestroyed()) return
    await this.win.webContents.executeJavaScript(`window.__ximoOverlay && window.__ximoOverlay({ type: 'hide' })`).catch(() => {})
    setTimeout(() => {
      if (this.win && !this.win.isDestroyed() && !this.idleTimer) {
        this.win.hide()
      }
    }, 300)
  }

  /** 一键实景预览四边泛光 + 虚拟光标丝滑移动与点击波纹 */
  async previewDemo(): Promise<{ ok: boolean }> {
    const display = screen.getPrimaryDisplay()
    const { width, height } = display.bounds
    const pts = [
      { x: Math.round(width * 0.28), y: Math.round(height * 0.32), label: '观察窗口', mode: 'observing' as const, click: false },
      { x: Math.round(width * 0.62), y: Math.round(height * 0.44), label: '极速点击', mode: 'turbo' as const, click: true },
      { x: Math.round(width * 0.48), y: Math.round(height * 0.62), label: '完成连招', mode: 'acting' as const, click: true },
    ]
    this.setReasoningProfile('low', 120, 'turbo')
    for (const p of pts) {
      await this.emitAction({
        actionLabel: p.label,
        cursorTag: p.label,
        mode: p.mode,
        x: p.x,
        y: p.y,
        coordSpace: 'dip',
        click: p.click,
      })
      await new Promise((r) => setTimeout(r, 850))
    }
    this.scheduleIdleHide(1200)
    return { ok: true }
  }

  dispose(): void {
    this.clearIdleTimer()
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy()
    }
    this.win = null
    this.ready = false
  }
}

export const computerOverlay = new ComputerOverlayManagerImpl()
