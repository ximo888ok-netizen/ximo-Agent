/**
 * screen-observer — Windows 屏幕活动轻量采集与隐私过滤器
 *
 * 隐私优先原则：
 * - 不保存任何原始截图到磁盘，仅读取窗口标题与（在 PiBridge 就绪时的）精简文本大纲
 * - 默认过滤密码管理器、无痕窗口、网银支付页面，并严格遵循用户的排除/纳入权限规则
 */

import { execFile } from 'child_process'
import { existsSync } from 'fs'
import { join } from 'path'
import type { ComputerHistoryConfig } from '@shared/types'

function getWindowsPowerShellExe(): string {
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
  const full = join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return existsSync(full) ? full : 'powershell.exe'
}

export interface ScreenObservation {
  appName: string
  windowTitle: string
  domain?: string
  outline: string
  openApps: Array<{ name: string; title: string }>
}

const BUILTIN_PRIVATE_RE = /(1password|bitwarden|keepass|lastpass|inprivate|incognito|无痕浏览|隐私窗口|密码管理|keychain)/i
const SELF_APP_RE = /(ximo-?agent)/i
const BROWSER_APP_RE = /(chrome|msedge|edge|firefox|brave|arc|opera|safari|360chrome|360se|qqbrowser|quark|vivaldi|browser)/i

const DOMAIN_HINTS: Array<{ re: RegExp; domain: string }> = [
  { re: /github\.com|github/i, domain: 'github.com' },
  { re: /feishu\.cn|飞书/i, domain: 'feishu.cn' },
  { re: /dingtalk\.com|钉钉/i, domain: 'dingtalk.com' },
  { re: /weixin\.qq\.com|微信/i, domain: 'weixin.qq.com' },
  { re: /deepseek\.com|deepseek/i, domain: 'deepseek.com' },
  { re: /alipay\.com|支付宝/i, domain: 'alipay.com' },
  { re: /taobao\.com|千牛|淘宝/i, domain: 'taobao.com' },
  { re: /pinduoduo\.com|拼多多/i, domain: 'pinduoduo.com' },
  { re: /notion\.so|notion/i, domain: 'notion.so' },
  { re: /localhost:\d+|127\.0\.0\.1:\d+/i, domain: 'localhost' },
]

function isSelfWindow(appName: string, windowTitle: string): boolean {
  const a = appName.toLowerCase()
  const t = windowTitle.toLowerCase()
  return SELF_APP_RE.test(a) || SELF_APP_RE.test(t)
}

/** 从窗口标题推断常见域名（仅限显式域名或浏览器窗口，避免普通桌面软件误判） */
export function extractDomainFromTitle(title: string, appName?: string): string | undefined {
  const urlMatch = title.match(/\b([a-z0-9-]+(?:\.[a-z0-9-]+)+)\b/i)
  if (urlMatch && /\.(com|cn|io|dev|org|net|ai|app)$/i.test(urlMatch[1])) {
    return urlMatch[1].toLowerCase()
  }
  if (appName && !BROWSER_APP_RE.test(appName)) return undefined
  for (const hint of DOMAIN_HINTS) {
    if (hint.re.test(title)) return hint.domain
  }
  return undefined
}

/** 校验当前前台活动是否允许被记录（遵循内置隐私红线 + 用户排除/纳入策略） */
export function isObservationAllowed(
  obs: Pick<ScreenObservation, 'appName' | 'windowTitle' | 'domain'>,
  config: ComputerHistoryConfig
): boolean {
  const appLower = obs.appName.toLowerCase()
  const titleLower = obs.windowTitle.toLowerCase()
  const domainLower = (obs.domain ?? '').toLowerCase()

  // 不记录自身应用窗口（含 dev 模式下的 electron 进程），避免无限自循环
  if (isSelfWindow(obs.appName, obs.windowTitle)) return false
  // 内置隐私红线（密码库 / 无痕模式）永远不记录
  if (BUILTIN_PRIVATE_RE.test(appLower) || BUILTIN_PRIVATE_RE.test(titleLower)) return false

  // 网站域名排除规则
  for (const rawDomain of config.excludedDomains ?? []) {
    const d = rawDomain.trim().toLowerCase()
    if (!d) continue
    if (domainLower.includes(d) || titleLower.includes(d)) return false
  }

  if (config.permissionMode === 'include') {
    const allowed = (config.includedApps ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean)
    if (allowed.length === 0) return false
    return allowed.some((a) => appLower.includes(a) || titleLower.includes(a))
  }

  // exclude 模式
  const excluded = (config.excludedApps ?? []).map((a) => a.trim().toLowerCase()).filter(Boolean)
  if (excluded.some((a) => appLower.includes(a) || titleLower.includes(a))) return false
  return true
}

/** Windows 零依赖轻量前台窗口探测（强制 UTF-8 输出防中文乱码，并跳过自身窗口） */
function queryWindowsForeground(): Promise<ScreenObservation | null> {
  if (process.platform !== 'win32') return Promise.resolve(null)
  const psScript = [
    '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
    '$OutputEncoding = [System.Text.Encoding]::UTF8',
    'Add-Type @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'using System.Text;',
    'public class WinFG {',
    '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
    '}',
    '"@',
    '$hwnd = [WinFG]::GetForegroundWindow()',
    '$sb = New-Object System.Text.StringBuilder 512',
    '[void][WinFG]::GetWindowText($hwnd, $sb, $sb.Capacity)',
    '$pidOut = 0; [void][WinFG]::GetWindowThreadProcessId($hwnd, [ref]$pidOut)',
    '$fgProc = Get-Process -Id $pidOut -ErrorAction SilentlyContinue',
    '$wins = @(Get-Process | Where-Object { $_.MainWindowTitle -ne "" } | Select-Object -First 20 @{N="name";E={$_.ProcessName}}, @{N="title";E={$_.MainWindowTitle}})',
    '@{ app = if($fgProc){$fgProc.ProcessName}else{""}; title = $sb.ToString(); wins = $wins } | ConvertTo-Json -Compress -Depth 3',
  ].join('\n')

  return new Promise((resolve) => {
    execFile(
      getWindowsPowerShellExe(),
      ['-NoProfile', '-NonInteractive', '-Command', psScript],
      { timeout: 6000, windowsHide: true, maxBuffer: 512 * 1024, encoding: 'utf8' },
      (err, stdout) => {
        if (err || !stdout.trim()) {
          resolve(null)
          return
        }
        try {
          const parsed = JSON.parse(stdout.trim()) as {
            app?: string
            title?: string
            wins?: Array<{ name?: string; title?: string }> | { name?: string; title?: string }
          }
          const rawWins = Array.isArray(parsed.wins) ? parsed.wins : parsed.wins ? [parsed.wins] : []
          const openApps = rawWins
            .filter((w) => w?.name && w?.title && !isSelfWindow(String(w.name), String(w.title)))
            .map((w) => ({ name: String(w.name), title: String(w.title) }))

          let appName = String(parsed.app || '').trim()
          let windowTitle = String(parsed.title || '').trim()

          // 若当前焦点在 XimoAgent 自身（例如用户手动点击「立即采集」），取最近一个非自身桌面窗口
          if ((!appName && !windowTitle) || isSelfWindow(appName, windowTitle)) {
            const fallback = openApps[0]
            if (!fallback) {
              resolve(null)
              return
            }
            appName = fallback.name
            windowTitle = fallback.title
          }

          resolve({
            appName: appName || 'Desktop',
            windowTitle: windowTitle || appName,
            domain: extractDomainFromTitle(windowTitle, appName),
            outline: '',
            openApps,
          })
        } catch {
          resolve(null)
        }
      }
    )
  })
}

/** 采集一次当前屏幕活动（优先 PiBridge，未就绪时自动回退轻量 Win32 探测） */
export async function observeScreenActivity(): Promise<ScreenObservation | null> {
  try {
    const { piBridge } = await import('@main/tools/ComputerUse/PiBridge')
    if (piBridge.ready) {
      const roots = await piBridge.command<{ roots?: Array<{ title?: string; processName?: string; appName?: string }> }>('listRoots', {}, 6_000)
      const list = roots?.roots ?? []
      const openApps = list
        .filter((r) => r?.title && !isSelfWindow(String(r.processName || r.appName || ''), String(r.title)))
        .slice(0, 15)
        .map((r) => ({ name: String(r.processName || r.appName || 'Window'), title: String(r.title) }))
      const look = await piBridge.command<{ outline?: unknown }>('look', { readText: 'auto', includeImage: false }, 12_000).catch(() => null)
      const { formatOutlineCompact } = await import('@main/tools/ComputerUse/outline-formatters')
      const outline = look?.outline ? formatOutlineCompact(look.outline as Record<string, unknown>).slice(0, 1800) : ''
      const primary = openApps[0]
      if (primary) {
        return {
          appName: primary.name,
          windowTitle: primary.title,
          domain: extractDomainFromTitle(primary.title, primary.name),
          outline,
          openApps,
        }
      }
    }
  } catch { /* 回退到轻量 Win32 探测 */ }

  return queryWindowsForeground()
}
