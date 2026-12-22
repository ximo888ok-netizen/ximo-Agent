/** ComputerUse 感知类动作 — 截图、观察、查找窗口（优先常驻 Rust 引擎 JPEG 70 + 缓存 UIA，无二进制时自动降级 PiBridge） */

import type { ToolCall, ToolResult } from '@shared/types'
import { piBridge } from './PiBridge'
import { desktopEngineBridge } from './DesktopEngineBridge'
import { formatOutlineFull, formatOutlineCompact } from './outline-formatters'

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

function formatEngineNodes(nodes: EngineUiNode[], maxCount: number): string {
  const slice = nodes.slice(0, maxCount)
  if (slice.length === 0) return '(未检测到可交互 UIA 控件)'
  return slice
    .map((n) => {
      const pats = n.patterns?.length ? ` [${n.patterns.join(',')}]` : ''
      const label = n.name || n.automationId || '(无标题)'
      return `- ${n.ref} **${n.controlType}** "${label}" @(${n.screenX},${n.screenY})${pats}`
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

export async function doScreenshot(toolCall: ToolCall): Promise<ToolResult> {
  if (await canUseDesktopEngine()) {
    const cap = await desktopEngineBridge.command<{
      width: number
      height: number
      screenshot: string
      diffScore?: number
      unchanged?: boolean
      elapsedMs?: number
    }>('capture', { maxDim: 1280, quality: 0.70 }, 8_000)

    const lines = [
      `## 📸 屏幕截图（${cap.width}×${cap.height} · JPEG · ${cap.elapsedMs ?? 0}ms）`,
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

  const result = await piBridge.command<Record<string, unknown>>('look', {
    readText: 'never', includeImage: true, maxDimension: 1280
  }, 15_000)

  const image = result?.image
  const stateId = result?.stateId || result?.lookId || ''
  const outline = result?.outline

  const lines = ['## 📸 屏幕截图']
  if (stateId) lines.push(`stateId: \`${stateId}\``)
  if (outline) {
    lines.push('', '**可交互元素摘要：**', '', formatOutlineCompact(outline as Record<string, unknown>))
  }

  const toolResult: ToolResult = {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: lines.join('\n'),
    success: true, displayType: 'text',
    metadata: { action: 'screenshot', stateId }
  }
  if (image && typeof image === 'string') {
    toolResult.screenshot = image.startsWith('data:') ? image : `data:image/png;base64,${image}`
  }
  return toolResult
}

export async function doObserve(toolCall: ToolCall): Promise<ToolResult> {
  const window = (toolCall.arguments.window as string) || ''

  if (await canUseDesktopEngine()) {
    let hwnd: string | undefined
    if (window) {
      const wins = await desktopEngineBridge.command<{
        windows?: Array<{ hwnd: string; title: string; appName: string }>
      }>('list_windows', {}, 5_000)
      const q = window.trim().toLowerCase()
      const hit = (wins.windows ?? []).find(
        (w) => w.hwnd === window.trim() || w.title.toLowerCase().includes(q) || w.appName.toLowerCase().includes(q),
      )
      if (hit) hwnd = hit.hwnd
    }

    const [cap, tree] = await Promise.all([
      hwnd
        ? desktopEngineBridge.command<{ width: number; height: number; screenshot: string; elapsedMs?: number }>(
            'iso_capture',
            { hwnd, maxDim: 1280, quality: 0.72 },
            8_000,
          )
        : desktopEngineBridge.command<{ width: number; height: number; screenshot: string; elapsedMs?: number }>(
            'capture',
            { maxDim: 1280, quality: 0.70 },
            8_000,
          ),
      desktopEngineBridge.command<{
        stateId: string
        unchanged?: boolean
        nodes?: EngineUiNode[]
        elapsedMs?: number
      }>('uia_tree', hwnd ? { hwnd } : {}, 10_000),
    ])

    const nodes = tree.nodes ?? []
    const lines = [
      `## 🔍 UI 观察${window ? ` — ${window}` : ''}（原生引擎 · 截图 ${cap.elapsedMs ?? 0}ms + UIA ${tree.elapsedMs ?? 0}ms）`,
      '',
      `**stateId:** \`${tree.stateId}\`（共 ${nodes.length} 个交互控件${tree.unchanged ? ' · 控件树未变' : ''}）`,
      '',
      formatEngineNodes(nodes, 80),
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
  }

  const args: Record<string, unknown> = {
    readText: 'auto', includeImage: true, maxDimension: 1280
  }
  if (window) {
    if (window.startsWith('@r')) {
      args.windowRef = window
    } else {
      const findResult = await piBridge.command<{ roots?: unknown[] }>('listRoots', { title: window }, 10_000)
      const roots = Array.isArray(findResult?.roots) ? findResult.roots : []
      if (roots.length > 0) {
        args.windowRef = (roots[0] as Record<string, unknown>)?.rootRef as string || `@r1`
      }
    }
  }

  const result = await piBridge.command<Record<string, unknown>>('look', args, 20_000)
  const outline = result?.outline
  const stateId = result?.stateId || result?.lookId || ''
  const image = result?.image

  if (!outline) {
    return {
      toolCallId: toolCall.id, toolName: 'computer_use',
      content: '观察完成但未获取到 UI 大纲。请确认目标窗口是否存在。',
      success: true, displayType: 'text',
      metadata: { action: 'observe', stateId }
    }
  }

  const lines = [
    `## 🔍 UI 观察${window ? ` — ${window}` : ''}`,
    '', `**stateId:** \`${stateId}\``, '',
    formatOutlineFull(outline as Record<string, unknown>)
  ]

  const toolResult: ToolResult = {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: lines.join('\n'),
    success: true, displayType: 'text',
    metadata: { action: 'observe', stateId, window }
  }
  if (image && typeof image === 'string') {
    toolResult.screenshot = image.startsWith('data:') ? image : `data:image/png;base64,${image}`
  }
  return toolResult
}

export async function doFindWindow(toolCall: ToolCall): Promise<ToolResult> {
  const window = (toolCall.arguments.window as string) || ''

  if (await canUseDesktopEngine()) {
    const res = await desktopEngineBridge.command<{
      windows?: Array<{ hwnd: string; title: string; appName: string; isFocused?: boolean; width: number; height: number }>
    }>('list_windows', {}, 5_000)
    const q = window.trim().toLowerCase()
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
  }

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
    const rootRef = (r.rootRef as string) || `@r${i + 1}`
    const title = (r.title as string) || '(无标题)'
    const appName = (r.appName as string) || ''
    const isFocused = r.isFocused ? ' 🔥' : ''
    lines.push(`**${i + 1}.** \`${rootRef}\` — ${title}${isFocused}`)
    if (appName) lines.push(`   应用：${appName}`)
    lines.push('')
  }
  lines.push(`共 ${roots.length} 个窗口。使用 action=observe window=@rN 查看元素。`)

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: lines.join('\n'),
    success: true, displayType: 'text',
    metadata: { action: 'find_window', rootCount: roots.length }
  }
}
