/**
 * 电脑历史记录（Computer History）与屏幕活动上下文共享类型
 */

export type HistoryPermissionMode = 'exclude' | 'include'
export type HistoryClearRange = '1h' | 'today' | 'all'

export interface ComputerHistoryConfig {
  /** 总开关：是否记录屏幕活动以增强聊天上下文 */
  enabled: boolean
  /** 暂停状态（总开关开启时可临时暂停录制） */
  paused: boolean
  /** 是否在顶部菜单栏/标题栏显示录制状态指示器 */
  showIndicator: boolean
  /** 权限过滤模式：exclude=排除下列应用/网站；include=仅记录下列应用/网站 */
  permissionMode: HistoryPermissionMode
  /** 排除的应用名列表（小写模糊匹配，如 1password、wechat） */
  excludedApps: string[]
  /** 仅纳入的应用名列表（permissionMode='include' 时生效） */
  includedApps: string[]
  /** 排除的网站域名或关键词列表 */
  excludedDomains: string[]
  /** 采集周期（秒，默认 60） */
  captureIntervalSec?: number
}

export interface ComputerHistoryEntry {
  id: string
  timestamp: number
  title: string
  summary: string
  appName: string
  windowTitle: string
  domain?: string
}

export interface ObservedAppInfo {
  name: string
  lastWindowTitle: string
  lastSeenAt: number
}

export interface ComputerHistoryState {
  config: ComputerHistoryConfig
  entries: ComputerHistoryEntry[]
  observedApps: ObservedAppInfo[]
  capturing: boolean
  lastCaptureAt: number
}

export interface ComputerUseDiagnosis {
  running: boolean
  helperPath: string
  windowCount: number
  sampleWindows: string[]
  error?: string
}

export const DEFAULT_COMPUTER_HISTORY_CONFIG: ComputerHistoryConfig = {
  enabled: false,
  paused: false,
  showIndicator: true,
  permissionMode: 'exclude',
  excludedApps: ['1password', 'bitwarden', 'keepass', 'keychain'],
  includedApps: [],
  excludedDomains: ['bank', 'alipay.com', 'pay.weixin.qq.com'],
  captureIntervalSec: 60,
}
