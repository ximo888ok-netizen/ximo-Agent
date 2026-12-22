/**
 * instant-commands — 本地确定性桌面操控极速旁路（纯文字指令，0 LLM、0 Token、~25ms 响应）
 *
 * 借鉴 Freefall `instant.py` 零延迟匹配思想，但完全去除语音/音频依赖，并针对中文+英文桌面操控重写：
 * - 严格正则文法：仅匹配无歧义的单步原子操控指令（滚屏/翻页/标签切换/缩放/撤销/复制粘贴/组合键/继续滚）
 * - 任何含多步意图或长句（如“打开微信给张三发报表”“撤销刚才的代码改动并重构”）一律返回 null，无缝交回 DeepSeek 模型
 * - 命中后直接下发给常驻原生引擎（DesktopEngineBridge / PiBridge），同步驱动全屏泛光虚拟光标并记录耗时
 */

import { desktopEngineBridge } from './DesktopEngineBridge'
import { piBridge } from './PiBridge'
import { computerOverlay } from '@main/ComputerOverlay/overlay-manager'

export interface InstantCommandIntent {
  kind: 'scroll' | 'key_press' | 'repeat_scroll'
  label: string
  keys?: string[]
  scrollY?: number
  /** 仅当目标窗口为浏览器时才允许本地放行（避免在 IDE/编辑器里误触发 Ctrl+R/Ctrl+F） */
  browserOnly?: boolean
}

export interface InstantMatchContext {
  lastScroll?: { at: number; scrollY: number } | null
  now?: number
  isBrowser?: boolean
}

export interface InstantExecutionResult {
  matched: boolean
  ok?: boolean
  label?: string
  summary?: string
  elapsedMs?: number
  via?: string
}

const REPEAT_WINDOW_MS = 15_000
const DEFAULT_SCROLL_NOTCHES = 3
const PAGE_SCROLL_NOTCHES = 12

/** 包含多步骤连词、复杂目标或标点分句的请求一律交由大模型处理，杜绝误拦截 */
const COMPLEX_GUARD_RE =
  /(然后|并且|接着|再去|之后|同时|帮我查|帮我找|分析|解释|写一个|修改|重构|发送给|回复|文件|代码|\b(and|then|into|onto|with|for|from|about|after|before|until|because|please explain)\b|[，,；;？?])/i

const POLITE_PREFIX_RE = /^(?:请|帮我|麻烦|把屏幕|把页面|please\s+|can you\s+|could you\s+)+/i
const POLITE_SUFFIX_RE = /(?:一下|吧|哦|呀|\s+please|[。.!！]+)$/gi

const KEY_ALIASES: Record<string, string> = {
  ctrl: 'Ctrl',
  control: 'Ctrl',
  shift: 'Shift',
  alt: 'Alt',
  option: 'Alt',
  win: 'Win',
  cmd: 'Ctrl',
  enter: 'Enter',
  return: 'Enter',
  回车: 'Enter',
  esc: 'Escape',
  escape: 'Escape',
  tab: 'Tab',
  space: 'Space',
  空格: 'Space',
  backspace: 'Backspace',
  退格: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
}

const BROWSER_APP_RE =
  /(chrome|msedge|edge|firefox|brave|arc|opera|vivaldi|chromium|360chrome|qqbrowser|quark|safari)/i

export function isKnownBrowserName(appName?: string | null): boolean {
  if (!appName) return false
  return BROWSER_APP_RE.test(appName.trim())
}

function normalizeInput(raw: string): string {
  let s = raw.trim()
  s = s.replace(POLITE_PREFIX_RE, '').trim()
  s = s.replace(POLITE_SUFFIX_RE, '').trim()
  return s
}

function parseKeyCombo(raw: string): string[] | null {
  const cleaned = raw
    .replace(/^(?:按下?|敲一下?|press\s+)/i, '')
    .replace(/(?:键|按键|快捷键|\s+key|\s+keys)$/i, '')
    .trim()
  if (!cleaned) return null
  const parts = cleaned
    .split(/[\s+＋]+/)
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length === 0 || parts.length > 4) return null

  const out: string[] = []
  for (const part of parts) {
    const low = part.toLowerCase()
    if (KEY_ALIASES[low]) {
      out.push(KEY_ALIASES[low])
    } else if (/^f([1-9]|1[0-2])$/i.test(low)) {
      out.push(low.toUpperCase())
    } else if (/^[a-z0-9]$/i.test(part)) {
      out.push(part.toUpperCase())
    } else {
      return null
    }
  }
  return out
}

/** 纯函数匹配：将短操控指令解析为确定性原子意图；不匹配返回 null（< 0.5ms） */
export function matchInstantCommand(
  text: string,
  ctx: InstantMatchContext = {},
): InstantCommandIntent | null {
  if (!text || text.includes('\n') || text.length > 64) return null
  if (COMPLEX_GUARD_RE.test(text)) return null

  const s = normalizeInput(text)
  if (!s || s.length > 48) return null
  const low = s.toLowerCase()

  // 1. 重复上次滚动（15 秒时间窗内）
  if (/^(?:继续滚|再滚一点|再来一点|再往下一点|再滚一次|again|keep scrolling|a little more|scroll more)$/i.test(s)) {
    const now = ctx.now ?? Date.now()
    if (ctx.lastScroll && now - ctx.lastScroll.at <= REPEAT_WINDOW_MS && ctx.lastScroll.scrollY !== 0) {
      const half = /一点|little/i.test(s)
      const dy = half
        ? Math.sign(ctx.lastScroll.scrollY) * Math.max(1, Math.round(Math.abs(ctx.lastScroll.scrollY) * 0.5))
        : ctx.lastScroll.scrollY
      return {
        kind: 'repeat_scroll',
        label: dy < 0 ? `继续向下滚动 ${Math.abs(dy)} 格` : `继续向上滚动 ${Math.abs(dy)} 格`,
        scrollY: dy,
      }
    }
    return null
  }

  // 2. 翻页 / 半页滚动（Windows 滚轮约定：负值向下，正值向上）
  const cnPage = s.match(/^(?:向|往)?(下|上)(?:翻|滚(?:动)?)(半|一|1|两|二|2|三|3)?(?:个)?(?:页|屏)$/)
  if (cnPage) {
    const dir = cnPage[1] === '下' ? -1 : 1
    const qtyWord = cnPage[2] || '一'
    const mult = qtyWord === '半' ? 0.5 : qtyWord === '两' || qtyWord === '二' || qtyWord === '2' ? 2 : qtyWord === '三' || qtyWord === '3' ? 3 : 1
    const notches = Math.round(PAGE_SCROLL_NOTCHES * mult) * dir
    return {
      kind: 'scroll',
      label: `${dir < 0 ? '向下' : '向上'}翻 ${mult} 页`,
      scrollY: notches,
    }
  }
  if (/^(?:下一页|翻页|page\s*down|scroll\s+down\s+(?:a\s+)?page)$/i.test(s)) {
    return { kind: 'scroll', label: '向下翻 1 页', scrollY: -PAGE_SCROLL_NOTCHES }
  }
  if (/^(?:上一页|page\s*up|scroll\s+up\s+(?:a\s+)?page)$/i.test(s)) {
    return { kind: 'scroll', label: '向上翻 1 页', scrollY: PAGE_SCROLL_NOTCHES }
  }

  // 3. 普通滚轮滚动
  const cnScroll = s.match(/^(?:向|往)(下|上)滚(?:动)?(?:\s*(\d{1,2})\s*(?:行|格|次)?)?$/)
  if (cnScroll) {
    const dir = cnScroll[1] === '下' ? -1 : 1
    const n = cnScroll[2] ? Math.min(30, Math.max(1, Number(cnScroll[2]))) : DEFAULT_SCROLL_NOTCHES
    return {
      kind: 'scroll',
      label: `${dir < 0 ? '向下' : '向上'}滚动 ${n} 格`,
      scrollY: dir * n,
    }
  }
  const enScroll = low.match(/^scroll\s+(up|down)(?:\s+(\d{1,2}))?$/)
  if (enScroll) {
    const dir = enScroll[1] === 'down' ? -1 : 1
    const n = enScroll[2] ? Math.min(30, Math.max(1, Number(enScroll[2]))) : DEFAULT_SCROLL_NOTCHES
    return {
      kind: 'scroll',
      label: `${dir < 0 ? '向下' : '向上'}滚动 ${n} 格`,
      scrollY: dir * n,
    }
  }

  // 4. 标签页与浏览器快捷操作
  if (/^(?:下一个标签(?:页)?|切换(?:到)?下一个标签(?:页)?|next\s+tab)$/i.test(s)) {
    return { kind: 'key_press', label: '切换下一个标签页 (Ctrl+Tab)', keys: ['Ctrl', 'Tab'], browserOnly: true }
  }
  if (/^(?:上一个标签(?:页)?|切换(?:到)?上一个标签(?:页)?|(?:previous|prev)\s+tab)$/i.test(s)) {
    return { kind: 'key_press', label: '切换上一个标签页 (Ctrl+Shift+Tab)', keys: ['Ctrl', 'Shift', 'Tab'], browserOnly: true }
  }
  if (/^(?:新建标签(?:页)?|打开新标签(?:页)?|new\s+tab)$/i.test(s)) {
    return { kind: 'key_press', label: '新建标签页 (Ctrl+T)', keys: ['Ctrl', 'T'], browserOnly: true }
  }
  if (/^(?:关闭(?:当前)?标签(?:页)?|close\s+tab)$/i.test(s)) {
    return { kind: 'key_press', label: '关闭标签页 (Ctrl+W)', keys: ['Ctrl', 'W'], browserOnly: true }
  }
  if (/^(?:刷新(?:页面|当前页)?|reload(?:\s+page)?|refresh(?:\s+page)?)$/i.test(s)) {
    return { kind: 'key_press', label: '刷新页面 (Ctrl+R)', keys: ['Ctrl', 'R'], browserOnly: true }
  }
  if (/^(?:后退|返回上一页|go\s+back)$/i.test(s)) {
    return { kind: 'key_press', label: '后退 (Alt+Left)', keys: ['Alt', 'Left'], browserOnly: true }
  }
  if (/^(?:前进|go\s+forward)$/i.test(s)) {
    return { kind: 'key_press', label: '前进 (Alt+Right)', keys: ['Alt', 'Right'], browserOnly: true }
  }
  if (/^(?:页内查找|打开查找栏|find\s+on\s+page)$/i.test(s)) {
    return { kind: 'key_press', label: '页内查找 (Ctrl+F)', keys: ['Ctrl', 'F'], browserOnly: true }
  }

  // 5. 通用全局原子快捷键
  if (/^(?:放大(?:页面)?|zoom\s+in)$/i.test(s)) {
    return { kind: 'key_press', label: '放大 (Ctrl+=)', keys: ['Ctrl', '='] }
  }
  if (/^(?:缩小(?:页面)?|zoom\s+out)$/i.test(s)) {
    return { kind: 'key_press', label: '缩小 (Ctrl+-)', keys: ['Ctrl', '-'] }
  }
  if (/^(?:撤销|撤回|undo)$/i.test(s)) {
    return { kind: 'key_press', label: '撤销 (Ctrl+Z)', keys: ['Ctrl', 'Z'] }
  }
  if (/^(?:重做|恢复撤销|redo)$/i.test(s)) {
    return { kind: 'key_press', label: '重做 (Ctrl+Y)', keys: ['Ctrl', 'Y'] }
  }
  if (/^(?:保存|保存当前|save)$/i.test(s)) {
    return { kind: 'key_press', label: '保存 (Ctrl+S)', keys: ['Ctrl', 'S'] }
  }
  if (/^(?:全选|select\s+all)$/i.test(s)) {
    return { kind: 'key_press', label: '全选 (Ctrl+A)', keys: ['Ctrl', 'A'] }
  }
  if (/^(?:复制|copy)$/i.test(s)) {
    return { kind: 'key_press', label: '复制 (Ctrl+C)', keys: ['Ctrl', 'C'] }
  }
  if (/^(?:粘贴|paste)$/i.test(s)) {
    return { kind: 'key_press', label: '粘贴 (Ctrl+V)', keys: ['Ctrl', 'V'] }
  }

  // 6. 显式按键指令：按 Ctrl+Shift+T / 按下 Enter / press ctrl+l
  if (/^(?:按下?|敲一下?|press\s+)/i.test(s)) {
    const keys = parseKeyCombo(s)
    if (keys) {
      return {
        kind: 'key_press',
        label: `按键 ${keys.join('+')}`,
        keys,
      }
    }
  }

  return null
}

let lastScrollState: { at: number; scrollY: number } | null = null

export function resetInstantCommandState(): void {
  lastScrollState = null
}

/**
 * 尝试将用户消息走本地 Instant Command 极速通道直接执行。
 * 未命中或无可用桌面引擎时立刻返回 `{ matched: false }`，对普通聊天 0 干扰。
 */
export async function tryExecuteInstantCommand(text: string): Promise<InstantExecutionResult> {
  if (process.platform !== 'win32') return { matched: false }

  const canUseRust = desktopEngineBridge.ready || desktopEngineBridge.hasBinary()
  const canUsePi = piBridge.ready
  if (!canUseRust && !canUsePi) return { matched: false }

  // 初步匹配（先按 isBrowser=true 探查，若命中 browserOnly 则再核验前台窗口进程名）
  const intent = matchInstantCommand(text, { lastScroll: lastScrollState, isBrowser: true })
  if (!intent) return { matched: false }

  // 安全护栏：若当前前台窗口就是 XimoAgent 自身（用户刚在聊天框里打完“保存/撤销/复制/刷新”并按回车），
  // 绝不能把快捷键发回给 Ximo 自己并吞掉用户对话！必须交回给大模型正常理解处理。
  try {
    const { BrowserWindow } = await import('electron')
    const focusedSelf = BrowserWindow.getFocusedWindow()
    if (focusedSelf && !focusedSelf.isDestroyed()) {
      return { matched: false }
    }
  } catch { /* 测试环境无 electron 时放行 */ }

  if (intent.browserOnly && canUseRust) {
    try {
      const wins = await desktopEngineBridge.command<{ windows?: Array<{ appName?: string; isFocused?: boolean }> }>(
        'list_windows',
        {},
        2_000,
      )
      const focused = (wins.windows ?? []).find((w) => w.isFocused)
      if (focused?.appName && !isKnownBrowserName(focused.appName)) {
        // 前台不是浏览器（例如 VS Code / 邮件客户端），放行给模型决策，不误发浏览器热键
        return { matched: false }
      }
    } catch {
      // 探测失败则保守交由模型
      return { matched: false }
    }
  }

  const startedAt = performance.now()
  try {
    let via = 'desktop-engine'
    void computerOverlay.emitAction({
      actionLabel: `⚡ ${intent.label}`,
      cursorTag: '极速指令',
      mode: 'turbo',
    })

    if (intent.kind === 'scroll' || intent.kind === 'repeat_scroll') {
      const sy = intent.scrollY ?? -DEFAULT_SCROLL_NOTCHES
      if (canUseRust) {
        await desktopEngineBridge.command('mouse_scroll', { x: 0, y: 0, scrollX: 0, scrollY: sy }, 5_000)
      } else {
        via = 'pi-bridge'
        await piBridge.command('act', {
          lookId: 'instant',
          action: 'scroll',
          target: { x: 0, y: 0 },
          policy: 'default',
          params: { scrollX: 0, scrollY: sy },
        }, 5_000)
      }
      lastScrollState = { at: Date.now(), scrollY: sy }
    } else if (intent.kind === 'key_press' && intent.keys?.length) {
      if (canUseRust) {
        await desktopEngineBridge.command('key_press', { keys: intent.keys }, 5_000)
      } else {
        via = 'pi-bridge'
        await piBridge.command('act', {
          lookId: 'instant',
          action: 'keypress',
          target: {},
          policy: 'default',
          params: { keys: intent.keys },
        }, 5_000)
      }
    }

    const elapsedMs = Math.max(1, Math.round(performance.now() - startedAt))
    computerOverlay.scheduleIdleHide(1000)
    return {
      matched: true,
      ok: true,
      label: intent.label,
      elapsedMs,
      via,
      summary: `⚡ 已本地极速执行：**${intent.label}**（耗时 \`${elapsedMs}ms\` · 0 Token · ${via}）`,
    }
  } catch (e) {
    computerOverlay.scheduleIdleHide(800)
    return {
      matched: true,
      ok: false,
      label: intent.label,
      elapsedMs: Math.round(performance.now() - startedAt),
      summary: `⚠️ 本地极速执行「${intent.label}」失败：${(e as Error).message}`,
    }
  }
}
