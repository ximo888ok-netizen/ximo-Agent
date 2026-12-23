/**
 * ComputerUse 感知类动作 — 截图、观察、查找窗口
 *
 * 四级高可用容错链路（彻底杜绝单点 1ms 失败 & 兼容 windows-bridge.exe @wN/@rN 协议）：
 * 1. 常驻原生 Rust 引擎（ximo-desktop-engine.exe，WIC 内存 JPEG + 缓存 UIA）
 * 2. Electron 内置 desktopCapturer（全屏截屏零外部二进制依赖，远程桌面下稳定可用）
 * 3. 常驻 .NET Win32 Worker（PrintWindow / CopyFromScreen / UIA，单窗口定向 + 全屏兜底）
 * 4. PiBridge Windows Helper（windows-bridge.exe — 严格兼容 @wN/@rN 引用且必传 rootRef/windowRef）
 */

import type { ToolCall, ToolResult } from '@shared/types'
import { piBridge } from './PiBridge'
import { desktopEngineBridge } from './DesktopEngineBridge'
import { appIsolationManager } from './AppIsolation/AppIsolationManager'
import { persistentWin32Worker } from './AppIsolation/PersistentWin32Worker'
import { formatOutlineFull, formatOutlineCompact } from './outline-formatters'
import { recordFullScreenCapture, mapScreenPointToCapture } from './cu-coord-mapper'

interface EngineUiNode {
  ref: string
  name: string
  controlType: string
  automationId?: string
  x: number
  y: number
  screenX: number
  screenY: number
  width: number
  height: number
  patterns?: string[]
}

/** 可注入的 Electron 截屏钩子（便于单测 mock，生产态动态加载 electron.desktopCapturer） */
export type ElectronScreenCaptureFn = () => Promise<{ screenshot: string; width: number; height: number } | null>

let customElectronCapture: ElectronScreenCaptureFn | null = null

/** 仅用于单元测试注入自定义截屏兜底 */
export function setElectronScreenCaptureOverride(fn: ElectronScreenCaptureFn | null): void {
  customElectronCapture = fn
}

/**
 * 判断是否为 PiBridge Windows Helper 的窗口根引用：
 * - 新/旧版 windows-bridge.exe 的 listRoots 返回 `@w1`..`@wN`（文档早期也写过 `@r1`..`@rN`）
 * - 两者都必须视为直接根引用透传给 `look`，绝不能拿去当窗口标题搜索！
 */
export function isHelperRootRef(windowArg: string): boolean {
  return /^@[wr]\d+$/i.test(windowArg.trim())
}

/** 从 listRoots 结果中挑选最合适的 rootRef（优先精确匹配标题，其次前台焦点窗口，最后首个有效根） */
async function resolvePiBridgeRootRef(titleQuery?: string): Promise<string | null> {
  const args: Record<string, unknown> = {}
  if (titleQuery && titleQuery.trim()) {
    args.title = titleQuery.trim()
  }
  const res = await piBridge.command<{ roots?: Array<Record<string, unknown>> }>('listRoots', args, 10_000)
  const roots = Array.isArray(res?.roots) ? res.roots : []
  if (roots.length === 0) return null

  const picked = titleQuery
    ? roots[0]
    : (roots.find((r) => r.isFocused === true) ?? roots[0])
  const ref = (picked?.rootRef as string) || (picked?.ref as string) || ''
  return ref || null
}

/** 构造 PiBridge `look` 命令参数（同时携带 rootRef 与 windowRef，兼容所有版本的 windows-bridge.exe） */
function buildPiLookArgs(rootRef: string, opts: { readText?: 'auto' | 'never'; includeImage?: boolean; maxDimension?: number } = {}): Record<string, unknown> {
  return {
    rootRef,
    windowRef: rootRef,
    readText: opts.readText ?? 'auto',
    includeImage: opts.includeImage ?? true,
    maxDimension: opts.maxDimension ?? 1440,
  }
}

function formatEngineNodes(nodes: EngineUiNode[], maxCount: number, mapToCapture = false): string {
  const slice = nodes.slice(0, maxCount)
  if (slice.length === 0) return '(未检测到可交互 UIA 控件)'
  return slice
    .map((n) => {
      const pats = n.patterns?.length ? ` [${n.patterns.join(',')}]` : ''
      const label = n.name || n.automationId || '(无标题)'
      const pt = mapToCapture ? mapScreenPointToCapture(n.screenX, n.screenY) : { x: n.screenX, y: n.screenY }
      return `- ${n.ref} **${n.controlType}** "${label}" @(${pt.x},${pt.y})${pats}`
    })
    .join('\n')
}

async function canUseDesktopEngine(): Promise<boolean> {
  if (desktopEngineBridge.ready) return true
  if (desktopEngineBridge.hasBinary()) {
    return desktopEngineBridge.ensureReady()
  }
  return false
}

/** Electron 主进程内置 desktopCapturer 真·全屏截图（零外部二进制依赖，远程桌面下同样可用） */
async function captureViaElectronDesktopCapturer(highDetail = false): Promise<{ screenshot: string; width: number; height: number } | null> {
  if (customElectronCapture) {
    return customElectronCapture()
  }
  try {
    const electron = await import('electron')
    const capturer = electron.desktopCapturer
    if (!capturer || typeof capturer.getSources !== 'function') return null

    let targetW = 1440
    let targetH = 810
    try {
      const primary = electron.screen?.getPrimaryDisplay?.()
      if (primary?.size?.width && primary?.size?.height) {
        const scale = Math.min(1, 1440 / Math.max(primary.size.width, primary.size.height))
        targetW = Math.max(320, Math.round(primary.size.width * scale))
        targetH = Math.max(240, Math.round(primary.size.height * scale))
      }
    } catch { /* ignore display probe errors */ }

    const sources = await capturer.getSources({
      types: ['screen'],
      thumbnailSize: { width: targetW, height: targetH },
    })
    const primarySource = sources[0]
    if (!primarySource || primarySource.thumbnail.isEmpty()) return null

    const size = primarySource.thumbnail.getSize()
    const imageBuf = highDetail ? primarySource.thumbnail.toPNG() : primarySource.thumbnail.toJPEG(88)
    if (!imageBuf || imageBuf.length === 0) return null

    return {
      screenshot: `data:image/${highDetail ? 'png' : 'jpeg'};base64,${imageBuf.toString('base64')}`,
      width: size.width,
      height: size.height,
    }
  } catch {
    return null
  }
}

/** 按标题/进程名/hwnd 匹配本机 Windows 窗口的 HWND（用于定向窗口截屏与观察，避免误截前台无关窗口） */
async function resolveNativeHwnd(windowQuery: string): Promise<{ hwnd: string; title: string; appName: string } | null> {
  const q = windowQuery.trim()
  if (!q || isHelperRootRef(q)) return null
  const qLower = q.toLowerCase()

  // 1. 优先匹配已接管的隔离舱会话
  const session = appIsolationManager.resolveSession(q)
  if (session) {
    return { hwnd: session.hwnd, title: session.title, appName: session.appName }
  }

  // 2. 匹配本机可见窗口列表
  try {
    const wins = await appIsolationManager.listWindows()
    const hit =
      wins.find((w) => w.hwnd === q) ??
      wins.find((w) => w.title.toLowerCase().includes(qLower) || w.appName.toLowerCase().includes(qLower))
    if (hit) {
      return { hwnd: hit.hwnd, title: hit.title, appName: hit.appName }
    }
  } catch { /* ignore */ }

  return null
}

export async function doScreenshot(toolCall: ToolCall): Promise<ToolResult> {
  const windowArg = typeof toolCall.arguments.window === 'string' ? toolCall.arguments.window.trim() : ''
  const highDetail = toolCall.arguments.highDetail === true
  const errors: string[] = []

  // ── 分支 A：指定了 PiBridge 根引用（@wN / @rN）→ 直接携带 rootRef + windowRef 调用 PiBridge look ──
  if (windowArg && isHelperRootRef(windowArg)) {
    try {
      const result = await piBridge.command<Record<string, unknown>>(
        'look',
        buildPiLookArgs(windowArg, { readText: 'auto', includeImage: true, maxDimension: 1440 }),
        15_000,
      )
      const image = result?.image
      const stateId = result?.stateId || result?.lookId || ''
      const outline = result?.outline
      if (image && typeof image === 'string') {
        const lines = [`## 📸 窗口截图 — ${windowArg}`]
        if (stateId) lines.push(`stateId: \`${stateId}\``)
        if (outline) {
          lines.push('', '**可交互元素摘要：**', '', formatOutlineCompact(outline as Record<string, unknown>))
        }
        return {
          toolCallId: toolCall.id,
          toolName: 'computer_use',
          content: lines.join('\n'),
          success: true,
          displayType: 'text',
          screenshot: image.startsWith('data:') ? image : `data:image/png;base64,${image}`,
          metadata: { action: 'screenshot', engine: 'pi-bridge', window: windowArg, stateId },
        }
      }
      errors.push(`piBridge(${windowArg}): look 未返回图像`)
    } catch (e) {
      errors.push(`piBridge(${windowArg}): ${(e as Error).message}`)
    }
  }

  // ── 分支 B：指定了窗口标题/进程名/hwnd → 优先走窗口级 PrintWindow 单独截图（被遮挡仍清晰） ──
  if (windowArg && !isHelperRootRef(windowArg)) {
    try {
      const matched = await resolveNativeHwnd(windowArg)
      if (matched) {
        if (await canUseDesktopEngine()) {
          try {
            const cap = await desktopEngineBridge.command<{
              width: number
              height: number
              screenshot: string
              elapsedMs?: number
            }>('iso_capture', { hwnd: matched.hwnd, maxDim: 1440, quality: 0.88 }, 8_000)
            if (cap?.screenshot) {
              return {
                toolCallId: toolCall.id,
                toolName: 'computer_use',
                content: `## 📸 窗口截图 — ${matched.title}（${cap.width}×${cap.height} · 原生引擎 · ${cap.elapsedMs ?? 0}ms）`,
                success: true,
                displayType: 'text',
                screenshot: cap.screenshot,
                metadata: { action: 'screenshot', engine: 'ximo-desktop-engine', hwnd: matched.hwnd, width: cap.width, height: cap.height },
              }
            }
          } catch (e) {
            errors.push(`engine(iso_capture): ${(e as Error).message}`)
          }
        }
        try {
          const cap = (await persistentWin32Worker.call('capture', { hwnd: matched.hwnd, maxDim: 1440, quality: 88 }, 12_000)) as Record<string, unknown> | null
          if (cap?.ok && typeof cap.screenshot === 'string' && cap.screenshot) {
            return {
              toolCallId: toolCall.id,
              toolName: 'computer_use',
              content: `## 📸 窗口截图 — ${matched.title}（${Number(cap.width ?? 0)}×${Number(cap.height ?? 0)} · PrintWindow）`,
              success: true,
              displayType: 'text',
              screenshot: cap.screenshot,
              metadata: { action: 'screenshot', engine: 'resident-win32', hwnd: matched.hwnd, width: cap.width, height: cap.height },
            }
          }
        } catch (e) {
          errors.push(`win32(capture): ${(e as Error).message}`)
        }
      }
    } catch (e) {
      errors.push(`resolveWindow: ${(e as Error).message}`)
    }
  }

  // ── 1. Tier 1：高保真优先（highDetail → Electron 无损 PNG 1440px）；否则常驻原生 Rust 引擎全屏截图 ──
  if (highDetail && !windowArg) {
    const pngCap = await captureViaElectronDesktopCapturer(true)
    if (pngCap?.screenshot) {
      const geom = await recordFullScreenCapture(pngCap.width, pngCap.height)
      const mapHint = geom && (geom.screenW !== geom.imageW) ? ` · 已自动映射物理屏 ${geom.screenW}×${geom.screenH}` : ''
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `## 🖼️ 屏幕截图（${pngCap.width}×${pngCap.height} · 无损 PNG 高清模式${mapHint}）`,
        success: true,
        displayType: 'text',
        screenshot: pngCap.screenshot,
        metadata: { action: 'screenshot', engine: 'electron-desktop-capturer', highDetail: true, width: pngCap.width, height: pngCap.height },
      }
    }
  }
  if (await canUseDesktopEngine()) {
    try {
      const cap = await desktopEngineBridge.command<{
        width: number
        height: number
        sourceWidth?: number
        sourceHeight?: number
        screenshot: string
        diffScore?: number
        unchanged?: boolean
        elapsedMs?: number
      }>('capture', { maxDim: 1440, quality: 0.88 }, 8_000)

      if (cap?.screenshot) {
        const geom = await recordFullScreenCapture(cap.width, cap.height, cap.sourceWidth, cap.sourceHeight)
        const mapHint = geom && (geom.screenW !== geom.imageW) ? ` · 已自动映射物理屏 ${geom.screenW}×${geom.screenH}` : ''
        const lines = [
          `## 📸 屏幕截图（${cap.width}×${cap.height} · JPEG · ${cap.elapsedMs ?? 0}ms${mapHint}）`,
        ]
        if (cap.unchanged) {
          lines.push('> 提示：画面与上一帧几乎一致（变化分 < 1.5），若上步操作未生效请检查目标窗口状态。')
        }

        return {
          toolCallId: toolCall.id,
          toolName: 'computer_use',
          content: lines.join('\n'),
          success: true,
          displayType: 'text',
          screenshot: cap.screenshot,
          metadata: {
            action: 'screenshot',
            engine: 'ximo-desktop-engine',
            width: cap.width,
            height: cap.height,
            unchanged: Boolean(cap.unchanged),
            diffScore: cap.diffScore,
            elapsedMs: cap.elapsedMs,
          },
        }
      }
    } catch (e) {
      errors.push(`desktopEngine: ${(e as Error).message}`)
    }
  }

  // ── 2. Tier 2：Electron 主进程内置 desktopCapturer 真·全屏截图（零外部二进制依赖，不缺 rootRef） ──
  if (!windowArg) {
    const electronCap = await captureViaElectronDesktopCapturer(highDetail)
    if (electronCap?.screenshot) {
      const geom = await recordFullScreenCapture(electronCap.width, electronCap.height)
      const mapHint = geom && (geom.screenW !== geom.imageW) ? ` · 已自动映射物理屏 ${geom.screenW}×${geom.screenH}` : ''
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `## 📸 屏幕截图（${electronCap.width}×${electronCap.height} · Electron 内置全屏捕获${mapHint}）`,
        success: true,
        displayType: 'text',
        screenshot: electronCap.screenshot,
        metadata: {
          action: 'screenshot',
          engine: 'electron-desktop-capturer',
          width: electronCap.width,
          height: electronCap.height,
        },
      }
    }
    errors.push('electronCapturer: 未获取到屏幕图像')
  }

  // ── 3. Tier 3：PiBridge Windows Helper（先 listRoots 解析出有效 rootRef，必传 rootRef+windowRef 彻底根治 `look requires rootRef or windowId`） ──
  try {
    const resolvedRef = windowArg && isHelperRootRef(windowArg)
      ? windowArg
      : await resolvePiBridgeRootRef(windowArg || undefined)
    if (resolvedRef) {
      const result = await piBridge.command<Record<string, unknown>>(
        'look',
        buildPiLookArgs(resolvedRef, { readText: 'auto', includeImage: true, maxDimension: 1440 }),
        15_000,
      )
      const image = result?.image
      const stateId = result?.stateId || result?.lookId || ''
      const outline = result?.outline

      if (image && typeof image === 'string') {
        const lines = [`## 📸 屏幕截图（${resolvedRef}）`]
        if (stateId) lines.push(`stateId: \`${stateId}\``)
        if (outline) {
          lines.push('', '**可交互元素摘要：**', '', formatOutlineCompact(outline as Record<string, unknown>))
        }

        return {
          toolCallId: toolCall.id,
          toolName: 'computer_use',
          content: lines.join('\n'),
          success: true,
          displayType: 'text',
          screenshot: image.startsWith('data:') ? image : `data:image/png;base64,${image}`,
          metadata: { action: 'screenshot', engine: 'pi-bridge', rootRef: resolvedRef, stateId },
        }
      }
      errors.push(`piBridge(${resolvedRef}): look 返回成功但未附带图像数据`)
    } else {
      errors.push('piBridge: listRoots 未返回可用窗口引用')
    }
  } catch (e) {
    errors.push(`piBridge: ${(e as Error).message}`)
  }

  // ── 4. Tier 4：兜底 Electron 全屏（针对带 window 参数但前序均失败） + 常驻 .NET Win32 全屏 CopyFromScreen ──
  if (windowArg) {
    const electronCap = await captureViaElectronDesktopCapturer(highDetail)
    if (electronCap?.screenshot) {
      await recordFullScreenCapture(electronCap.width, electronCap.height)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `## 📸 屏幕截图（未定向捕获到 \`${windowArg}\`，已回退全屏 ${electronCap.width}×${electronCap.height}）`,
        success: true,
        displayType: 'text',
        screenshot: electronCap.screenshot,
        metadata: { action: 'screenshot', engine: 'electron-desktop-capturer', width: electronCap.width, height: electronCap.height },
      }
    }
  }

  if (process.platform === 'win32') {
    try {
      const cap = (await persistentWin32Worker.call('screen_capture', { maxDim: 1440, quality: 88 }, 15_000)) as Record<string, unknown> | null
      if (cap?.ok && typeof cap.screenshot === 'string' && cap.screenshot) {
        await recordFullScreenCapture(Number(cap.width ?? 0), Number(cap.height ?? 0))
        return {
          toolCallId: toolCall.id,
          toolName: 'computer_use',
          content: `## 📸 屏幕截图（${Number(cap.width ?? 0)}×${Number(cap.height ?? 0)} · Win32 兜底捕获）`,
          success: true,
          displayType: 'text',
          screenshot: cap.screenshot,
          metadata: {
            action: 'screenshot',
            engine: 'resident-win32-screen',
            width: cap.width,
            height: cap.height,
          },
        }
      }
      errors.push(`win32Screen: ${String(cap?.error || '无返回')}`)
    } catch (e) {
      errors.push(`win32Screen: ${(e as Error).message}`)
    }
  }

  return {
    toolCallId: toolCall.id,
    toolName: 'computer_use',
    content: '',
    success: false,
    error: `所有截屏通道均失败（${errors.join('；')}）`,
  }
}

export async function doObserve(toolCall: ToolCall): Promise<ToolResult> {
  const window = typeof toolCall.arguments.window === 'string' ? toolCall.arguments.window.trim() : ''

  // Tier 1：原生 Rust 引擎（仅当不是 PiBridge 专属 @wN/@rN 引用时走原生引擎，避免 @wN 在 Rust list_windows 中匹配不到）
  if (!isHelperRootRef(window) && (await canUseDesktopEngine())) {
    try {
      let hwnd: string | undefined
      if (window) {
        const wins = await desktopEngineBridge.command<{
          windows?: Array<{ hwnd: string; title: string; appName: string }>
        }>('list_windows', {}, 5_000)
        const q = window.toLowerCase()
        const hit = (wins.windows ?? []).find(
          (w) => w.hwnd === window || w.title.toLowerCase().includes(q) || w.appName.toLowerCase().includes(q),
        )
        if (hit) hwnd = hit.hwnd
      }

      const [cap, tree] = await Promise.all([
        hwnd
          ? desktopEngineBridge.command<{ width: number; height: number; screenshot: string; elapsedMs?: number }>(
              'iso_capture',
              { hwnd, maxDim: 1440, quality: 0.88 },
              8_000,
            )
          : desktopEngineBridge.command<{ width: number; height: number; screenshot: string; elapsedMs?: number }>(
              'capture',
              { maxDim: 1440, quality: 0.88 },
              8_000,
            ),
        desktopEngineBridge.command<{
          stateId: string
          unchanged?: boolean
          nodes?: EngineUiNode[]
          elapsedMs?: number
        }>('uia_tree', hwnd ? { hwnd } : {}, 10_000),
      ])

      if (!hwnd) {
        await recordFullScreenCapture(cap.width, cap.height)
      }
      const nodes = tree.nodes ?? []
      const lines = [
        `## 🔍 UI 观察${window ? ` — ${window}` : ''}（原生引擎 · 截图 ${cap.elapsedMs ?? 0}ms + UIA ${tree.elapsedMs ?? 0}ms）`,
        '',
        `**stateId:** \`${tree.stateId}\`（共 ${nodes.length} 个交互控件${tree.unchanged ? ' · 控件树未变' : ''}）`,
        '',
        formatEngineNodes(nodes, 80, !hwnd),
      ]

      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: true,
        displayType: 'text',
        screenshot: cap.screenshot,
        metadata: {
          action: 'observe',
          engine: 'ximo-desktop-engine',
          stateId: tree.stateId,
          window,
          nodeCount: nodes.length,
          unchanged: Boolean(tree.unchanged),
        },
      }
    } catch (e) {
      console.warn('[ComputerUse] 原生引擎 observe 失败，平滑降级:', (e as Error).message)
    }
  }

  // Tier 2：PiBridge Windows Helper（兼容 @wN 与 @rN 双前缀，且必传 rootRef + windowRef）
  try {
    let targetRootRef: string | null = null
    if (window) {
      if (isHelperRootRef(window)) {
        // 直接透传 @wN / @rN（绝不当标题搜索，根治误返任务栏 @w1 或 ToDesk 窗口的问题！）
        targetRootRef = window
      } else {
        targetRootRef = await resolvePiBridgeRootRef(window)
      }
    } else {
      targetRootRef = await resolvePiBridgeRootRef()
    }

    // 如果按标题/hwnd 在 PiBridge 未匹配到窗口，尝试本机 Win32 Worker 精准匹配目标窗口
    if (window && !targetRootRef && !isHelperRootRef(window) && process.platform === 'win32') {
      const matched = await resolveNativeHwnd(window)
      if (matched) {
        const [cap, tree] = await Promise.all([
          persistentWin32Worker.call('capture', { hwnd: matched.hwnd, maxDim: 1440, quality: 88 }, 12_000).catch(() => null) as Promise<Record<string, unknown> | null>,
          persistentWin32Worker.call('uia_tree', { hwnd: matched.hwnd }, 15_000).catch(() => null) as Promise<Record<string, unknown> | null>,
        ])
        const nodes = Array.isArray(tree?.nodes) ? (tree.nodes as EngineUiNode[]) : []
        const lines = [
          `## 🔍 UI 观察 — ${matched.title}（Win32 定向 · hwnd=\`${matched.hwnd}\`）`,
          '',
          `共 ${nodes.length} 个交互控件：`,
          '',
          formatEngineNodes(nodes, 80),
        ]
        return {
          toolCallId: toolCall.id,
          toolName: 'computer_use',
          content: lines.join('\n'),
          success: true,
          displayType: 'text',
          ...(cap?.ok && typeof cap.screenshot === 'string' ? { screenshot: cap.screenshot } : {}),
          metadata: { action: 'observe', engine: 'resident-win32', hwnd: matched.hwnd, window, nodeCount: nodes.length },
        }
      }
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: '',
        success: false,
        error: `未找到匹配 "${window}" 的本机窗口。请先调用 action="find_window" 或 action="isolated_list" 获取准确窗口引用（@wN / hwnd）。`,
      }
    }

    const lookArgs = targetRootRef
      ? buildPiLookArgs(targetRootRef, { readText: 'auto', includeImage: true, maxDimension: 1440 })
      : { readText: 'auto', includeImage: true, maxDimension: 1440 }

    const result = await piBridge.command<Record<string, unknown>>('look', lookArgs, 20_000)
    const outline = result?.outline
    const stateId = result?.stateId || result?.lookId || ''
    const image = result?.image

    if (!outline) {
      return {
        toolCallId: toolCall.id, toolName: 'computer_use',
        content: '观察完成但未获取到 UI 大纲。请确认目标窗口是否存在。',
        success: true, displayType: 'text',
        ...(image && typeof image === 'string'
          ? { screenshot: image.startsWith('data:') ? image : `data:image/png;base64,${image}` }
          : {}),
        metadata: { action: 'observe', rootRef: targetRootRef ?? undefined, stateId }
      }
    }

    const lines = [
      `## 🔍 UI 观察${window ? ` — ${window}` : (targetRootRef ? ` — ${targetRootRef}` : '')}`,
      '', `**stateId:** \`${stateId}\``, '',
      formatOutlineFull(outline as Record<string, unknown>)
    ]

    const toolResult: ToolResult = {
      toolCallId: toolCall.id, toolName: 'computer_use',
      content: lines.join('\n'),
      success: true, displayType: 'text',
      metadata: { action: 'observe', stateId, window, rootRef: targetRootRef ?? undefined }
    }
    if (image && typeof image === 'string') {
      toolResult.screenshot = image.startsWith('data:') ? image : `data:image/png;base64,${image}`
    }
    return toolResult
  } catch (piErr) {
    // Tier 3 降级：PiBridge 不可用时，使用常驻 Win32 Worker + Electron 截屏保底返回可用视觉与控件树
    if (process.platform === 'win32') {
      try {
        const wins = await appIsolationManager.listWindows()
        const q = window.toLowerCase()
        const targetWin = window && !isHelperRootRef(window)
          ? wins.find((w) => w.hwnd === window || w.title.toLowerCase().includes(q) || w.appName.toLowerCase().includes(q))
          : (wins.find((w) => w.isFocused) ?? wins[0])
        if (targetWin) {
          const [cap, tree] = await Promise.all([
            persistentWin32Worker.call('capture', { hwnd: targetWin.hwnd, maxDim: 1440, quality: 88 }, 12_000).catch(() => null) as Promise<Record<string, unknown> | null>,
            persistentWin32Worker.call('uia_tree', { hwnd: targetWin.hwnd }, 15_000).catch(() => null) as Promise<Record<string, unknown> | null>,
          ])
          const nodes = Array.isArray(tree?.nodes) ? (tree.nodes as EngineUiNode[]) : []
          const fallbackCap = !cap?.screenshot ? await captureViaElectronDesktopCapturer() : null
          const screenshot = (typeof cap?.screenshot === 'string' && cap.screenshot) || fallbackCap?.screenshot
          return {
            toolCallId: toolCall.id,
            toolName: 'computer_use',
            content: [
              `## 🔍 UI 观察 — ${targetWin.title}（Win32 降级 · hwnd=\`${targetWin.hwnd}\`）`,
              '',
              `共 ${nodes.length} 个交互控件：`,
              '',
              formatEngineNodes(nodes, 80),
            ].join('\n'),
            success: true,
            displayType: 'text',
            ...(screenshot ? { screenshot } : {}),
            metadata: { action: 'observe', engine: 'resident-win32-fallback', hwnd: targetWin.hwnd, nodeCount: nodes.length },
          }
        }
      } catch { /* ignore and throw original error */ }
    }
    throw piErr
  }
}

export async function doFindWindow(toolCall: ToolCall): Promise<ToolResult> {
  const window = typeof toolCall.arguments.window === 'string' ? toolCall.arguments.window.trim() : ''

  if (await canUseDesktopEngine()) {
    try {
      const res = await desktopEngineBridge.command<{
        windows?: Array<{ hwnd: string; title: string; appName: string; isFocused?: boolean; width: number; height: number }>
      }>('list_windows', {}, 5_000)
      const q = window.toLowerCase()
      const wins = (res.windows ?? []).filter(
        (w) => !q || w.title.toLowerCase().includes(q) || w.appName.toLowerCase().includes(q),
      )
      if (wins.length === 0) {
        return {
          toolCallId: toolCall.id,
          toolName: 'computer_use',
          content: window ? `未找到匹配 "${window}" 的窗口。` : '当前没有打开的窗口。',
          success: true,
        }
      }
      const lines = ['## 🖥️ 桌面窗口列表（原生引擎）', '']
      wins.forEach((w, i) => {
        lines.push(`**${i + 1}.** hwnd=\`${w.hwnd}\` — ${w.title}${w.isFocused ? ' 🔥' : ''} (${w.width}×${w.height})`)
        if (w.appName) lines.push(`   应用：${w.appName}`)
        lines.push('')
      })
      lines.push(`共 ${wins.length} 个窗口。可使用 action=observe window="<关键词或hwnd>" 查看控件树。`)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: true,
        displayType: 'text',
        metadata: { action: 'find_window', engine: 'ximo-desktop-engine', rootCount: wins.length },
      }
    } catch (e) {
      console.warn('[ComputerUse] 原生引擎 list_windows 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  try {
    const args: Record<string, unknown> = {}
    if (window) args.title = window

    const result = await piBridge.command<{ roots?: unknown[] }>('listRoots', args, 10_000)
    const roots = Array.isArray(result?.roots) ? result.roots : []

    if (roots.length === 0) {
      return {
        toolCallId: toolCall.id, toolName: 'computer_use',
        content: window ? `未找到匹配 "${window}" 的窗口。` : '当前没有打开的窗口。',
        success: true
      }
    }

    const lines = ['## 🖥️ 桌面窗口列表', '']
    for (let i = 0; i < roots.length; i++) {
      const r = roots[i] as Record<string, unknown>
      const rootRef = (r.rootRef as string) || `@w${i + 1}`
      const title = (r.title as string) || '(无标题)'
      const appName = (r.appName as string) || ''
      const isFocused = r.isFocused ? ' 🔥' : ''
      lines.push(`**${i + 1}.** \`${rootRef}\` — ${title}${isFocused}`)
      if (appName) lines.push(`   应用：${appName}`)
      lines.push('')
    }
    lines.push(`共 ${roots.length} 个窗口。使用 action=observe window="<上述引用如 @w1>" 查看元素。`)

    return {
      toolCallId: toolCall.id, toolName: 'computer_use',
      content: lines.join('\n'),
      success: true, displayType: 'text',
      metadata: { action: 'find_window', rootCount: roots.length }
    }
  } catch (piErr) {
    // 兜底：PiBridge 不可用时使用常驻 Win32 Worker 枚举本机窗口
    if (process.platform === 'win32') {
      const wins = await appIsolationManager.listWindows()
      const q = window.toLowerCase()
      const filtered = wins.filter(
        (w) => !q || w.title.toLowerCase().includes(q) || w.appName.toLowerCase().includes(q),
      )
      if (filtered.length === 0) {
        return {
          toolCallId: toolCall.id,
          toolName: 'computer_use',
          content: window ? `未找到匹配 "${window}" 的窗口。` : '当前没有打开的窗口。',
          success: true,
        }
      }
      const lines = ['## 🖥️ 桌面窗口列表（Win32 降级）', '']
      filtered.forEach((w, i) => {
        lines.push(`**${i + 1}.** hwnd=\`${w.hwnd}\` — ${w.title}${w.isFocused ? ' 🔥' : ''} (${w.width}×${w.height})`)
        if (w.appName) lines.push(`   应用：${w.appName}`)
        lines.push('')
      })
      lines.push(`共 ${filtered.length} 个窗口。可使用 action=isolated_attach 或 action=observe window="<关键词或hwnd>" 操作。`)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: true,
        displayType: 'text',
        metadata: { action: 'find_window', engine: 'resident-win32-fallback', rootCount: filtered.length },
      }
    }
    throw piErr
  }
}
