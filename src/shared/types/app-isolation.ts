/**
 * Windows 独立应用隔离舱（App Isolation Harness）共享类型
 *
 * 仿 DeepSeek Harness 单独截取与后台操作思路，专为国产 Windows 桌面软件
 * （微信、千牛、WPS、钉钉、飞书、剪映等）提供不抢前台屏幕、不移动物理鼠标的隔离操控能力。
 */

/** 窗口隔离停放模式：background-zorder=后台置底保活渲染；offscreen-park=移至屏幕外离屏停放 */
export type AppIsolationMode = 'background-zorder' | 'offscreen-park'

export interface WindowRect {
  x: number
  y: number
  width: number
  height: number
}

/** 可被隔离接管的本机 Windows 窗口候选 */
export interface IsolatedWindowCandidate {
  hwnd: string
  pid: number
  appName: string
  title: string
  width: number
  height: number
  isMinimized: boolean
  isFocused: boolean
}

/** 已接管的独立应用隔离会话 */
export interface IsolatedAppSession {
  id: string
  hwnd: string
  pid: number
  appName: string
  title: string
  mode: AppIsolationMode
  originalRect: WindowRect
  width: number
  height: number
  attachedAt: number
  lastCaptureAt?: number
  lastScreenshot?: string
}

/** UI Automation 后台控件节点（窗口内相对坐标） */
export interface IsolatedUiNode {
  ref: string
  name: string
  controlType: string
  automationId: string
  x: number
  y: number
  width: number
  height: number
  patterns: string[]
}

/** 单次后台隔离动作结果（诚实标注投递通道，绝不静默抢屏） */
export interface IsolatedActionResult {
  ok: boolean
  deliveryMode?: 'uia' | 'post-message' | 'print-window'
  screenshot?: string
  savedPath?: string
  width?: number
  height?: number
  detail?: string
  error?: string
}
