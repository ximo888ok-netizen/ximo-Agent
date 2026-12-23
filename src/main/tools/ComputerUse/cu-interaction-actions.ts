/** ComputerUse 交互类动作 — 语义操作、鼠标、键盘、智能变化等待（优先原生 Rust 引擎 + 虚拟光标坐标精准同步） */

import type { ToolCall, ToolResult } from '@shared/types'
import { piBridge } from './PiBridge'
import { desktopEngineBridge } from './DesktopEngineBridge'
import { computerOverlay } from '@main/ComputerOverlay/overlay-manager'
import { error, isSafetyInterruptError } from './cu-helpers'
import { mapCapturePointToScreen, recordFullScreenCapture } from './cu-coord-mapper'

function safetyAbortResult(toolCallId: string, action: string, e: unknown): ToolResult {
  const msg = e instanceof Error ? e.message : String(e ?? '检测到用户接管或紧急停止')
  return {
    toolCallId,
    toolName: 'computer_use',
    content: `🛑 ${msg}`,
    success: false,
    error: msg,
    metadata: { action, engine: 'ximo-desktop-engine', interrupted: true },
  }
}

async function canUseDesktopEngine(): Promise<boolean> {
  if (desktopEngineBridge.ready) return true
  if (desktopEngineBridge.hasBinary()) {
    return desktopEngineBridge.ensureReady()
  }
  return false
}

// ── 语义操作类 ──

export async function doClickElement(toolCall: ToolCall): Promise<ToolResult> {
  const ref = (toolCall.arguments.ref as string) || ''
  if (!ref) return error(toolCall.id, 'click_element 需要 ref 参数（@uN / @eN 引用或控件名）')

  if (await canUseDesktopEngine()) {
    try {
      const act = await desktopEngineBridge.command<{
        ok: boolean
        detail: string
        screenX?: number
        screenY?: number
        via?: string
        elapsedMs?: number
      }>('uia_act', { query: ref, uiaAction: 'invoke' }, 10_000)

      // 同步元素真实中心坐标到全屏独立虚拟光标（显式标注 physical 物理像素空间）
      if (typeof act.screenX === 'number' && typeof act.screenY === 'number' && (act.screenX > 0 || act.screenY > 0)) {
        void computerOverlay.emitAction({
          actionLabel: `点击元素 ${ref}`,
          cursorTag: '精准点击',
          mode: 'acting',
          x: act.screenX,
          y: act.screenY,
          coordSpace: 'physical',
          click: true,
        })
      }

      // 事件驱动智能等待画面变化并回传低体积 JPEG
      let screenshot: string | undefined
      try {
        const changed = await desktopEngineBridge.command<{ width?: number; height?: number; screenshot?: string }>(
          'wait_change',
          { timeoutMs: 700, maxDim: 1440, quality: 0.88 },
          3_000,
        )
        screenshot = changed.screenshot
        if (changed.width && changed.height) {
          await recordFullScreenCapture(changed.width, changed.height)
        }
      } catch { /* 忽略截图异常 */ }

      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 已点击 ${ref}（${act.detail} · ${act.via ?? 'uia'} · ${act.elapsedMs ?? 0}ms）`,
        success: true,
        displayType: 'text',
        ...(screenshot ? { screenshot } : {}),
        metadata: {
          action: 'click_element',
          engine: 'ximo-desktop-engine',
          ref,
          via: act.via,
          screenX: act.screenX,
          screenY: act.screenY,
          elapsedMs: act.elapsedMs,
        },
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'click_element', e)
      console.warn('[ComputerUse] 原生引擎 click_element 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  const lookId = (toolCall.arguments.stateId as string) || 'look'
  const actResult = await piBridge.command<Record<string, unknown>>('act', {
    lookId, action: 'press', target: { ref }, policy: 'default', params: {}
  }, 15_000)

  const outcome = (actResult?.performed as Record<string, unknown> | undefined)?.outcome || 'unknown'
  const newLookId = actResult?.lookId || lookId

  let screenshot: string | undefined
  try {
    const rootsRes = await piBridge.command<{ roots?: Array<Record<string, unknown>> }>('listRoots', {}, 5_000)
    const roots = Array.isArray(rootsRes?.roots) ? rootsRes.roots : []
    const focused = roots.find((r) => r.isFocused === true) ?? roots[0]
    const rootRef = (focused?.rootRef as string) || ''
    if (rootRef) {
      const lookResult = await piBridge.command<Record<string, unknown>>('look', {
        rootRef, windowRef: rootRef, readText: 'auto', includeImage: true, maxDimension: 800
      }, 8_000)
      const img = lookResult?.image
      if (img && typeof img === 'string') {
        screenshot = img.startsWith('data:') ? img : `data:image/png;base64,${img}`
      }
    }
  } catch { /* 忽略截图失败 */ }

  const success = outcome === 'worked'
  const result: ToolResult = {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: success
      ? `✅ 已点击 ${ref}`
      : outcome === 'didnt' ? `❌ 点击 ${ref} 未生效` : `⚠️ 点击 ${ref} 结果不确定`,
    success, displayType: 'text',
    metadata: { action: 'click_element', ref, outcome, lookId: newLookId }
  }
  if (screenshot) result.screenshot = screenshot
  return result
}

export async function doSetText(toolCall: ToolCall): Promise<ToolResult> {
  const ref = (toolCall.arguments.ref as string) || ''
  const text = (toolCall.arguments.text as string) || ''
  if (!ref) return error(toolCall.id, 'set_text 需要 ref 参数')

  if (await canUseDesktopEngine()) {
    try {
      const act = await desktopEngineBridge.command<{
        ok: boolean
        detail: string
        screenX?: number
        screenY?: number
        via?: string
        elapsedMs?: number
      }>('uia_act', { query: ref, uiaAction: 'set_value', value: text }, 10_000)

      if (typeof act.screenX === 'number' && typeof act.screenY === 'number' && (act.screenX > 0 || act.screenY > 0)) {
        void computerOverlay.emitAction({
          actionLabel: `写入文本 → ${ref}`,
          cursorTag: '秒速写入',
          mode: 'turbo',
          x: act.screenX,
          y: act.screenY,
          coordSpace: 'physical',
        })
      }

      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 已通过 UIA ValuePattern 秒速写入 ${ref}（${text.length} 字符 · ${act.elapsedMs ?? 0}ms）`,
        success: true,
        displayType: 'text',
        metadata: { action: 'set_text', engine: 'ximo-desktop-engine', ref, textLength: text.length, elapsedMs: act.elapsedMs },
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'set_text', e)
      console.warn('[ComputerUse] 原生引擎 set_text 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  const lookId = (toolCall.arguments.stateId as string) || 'look'
  const actResult = await piBridge.command<Record<string, unknown>>('act', {
    lookId, action: 'setText', target: { ref }, policy: 'default', params: { text }
  }, 15_000)

  const outcome = (actResult?.performed as Record<string, unknown> | undefined)?.outcome || 'unknown'
  const success = outcome === 'worked'

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: success
      ? `✅ 已设置 ${ref} 的文本为 "${text.slice(0, 50)}"`
      : `❌ 设置 ${ref} 文本未生效`,
    success, displayType: 'text',
    metadata: { action: 'set_text', ref, outcome, textLength: text.length }
  }
}

export async function doReadText(toolCall: ToolCall): Promise<ToolResult> {
  const ref = (toolCall.arguments.ref as string) || ''
  if (!ref) return error(toolCall.id, 'read_text 需要 ref 参数')

  // 原生引擎优先：支持 @uN 引用及控件名称直接从当前 UIA 树读取文本，避免发往不认识 @uN 的 PiBridge 报错
  if (!/^@e\d+$/i.test(ref) && (await canUseDesktopEngine())) {
    try {
      const tree = await desktopEngineBridge.command<{
        nodes?: Array<{ ref?: string; name?: string; automationId?: string; controlType?: string }>
      }>('uia_tree', {}, 8_000)
      const q = ref.trim().toLowerCase()
      const hit = (tree.nodes ?? []).find(
        (n) => (n.ref && n.ref.toLowerCase() === q)
          || (n.automationId && n.automationId.toLowerCase() === q)
          || (n.name && n.name.toLowerCase().includes(q)),
      )
      if (hit) {
        const text = hit.name || hit.automationId || ''
        return {
          toolCallId: toolCall.id,
          toolName: 'computer_use',
          content: `## 📄 ${ref} 文本内容\n\n${text || '(无文本内容)'}`,
          success: true,
          displayType: 'text',
          metadata: { action: 'read_text', engine: 'ximo-desktop-engine', ref, length: text.length },
        }
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'read_text', e)
      console.warn('[ComputerUse] 原生引擎 read_text 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  const result = await piBridge.command<string>('uiaReadText', { ref, offset: 0 }, 10_000)
  const text = typeof result === 'string' ? result : JSON.stringify(result)

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: `## 📄 ${ref} 文本内容\n\n${text || '(无文本内容)'}`,
    success: true, displayType: 'text',
    metadata: { action: 'read_text', ref, length: text?.length ?? 0 }
  }
}

// ── 直接鼠标控制 ──

export async function doMouseClick(toolCall: ToolCall): Promise<ToolResult> {
  const rawX = Number(toolCall.arguments.x) || 0
  const rawY = Number(toolCall.arguments.y) || 0
  const { x, y } = mapCapturePointToScreen(rawX, rawY)
  const button = (toolCall.arguments.button as string) || 'left'
  const clickCount = Number(toolCall.arguments.clickCount) || 1

  if (await canUseDesktopEngine()) {
    try {
      const res = await desktopEngineBridge.command<{ elapsedMs?: number }>(
        'mouse_click',
        { x, y, button, clickCount },
        6_000,
      )
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 已点击 (${x}, ${y}) [${button}${clickCount > 1 ? `×${clickCount}` : ''}] · ${res.elapsedMs ?? 0}ms`,
        success: true,
        displayType: 'text',
        metadata: { action: 'mouse_click', engine: 'ximo-desktop-engine', x, y, button, clickCount, elapsedMs: res.elapsedMs },
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'mouse_click', e)
      console.warn('[ComputerUse] 原生引擎 mouse_click 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  const lookId = (toolCall.arguments.stateId as string) || 'look'
  const actResult = await piBridge.command<Record<string, unknown>>('act', {
    lookId, action: 'click', target: { x, y }, policy: 'default', params: { button, clickCount }
  }, 10_000)

  const outcome = (actResult?.performed as Record<string, unknown> | undefined)?.outcome || 'unknown'
  const success = outcome === 'worked' || outcome === 'unknown'

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: success ? `✅ 已点击 (${x}, ${y}) [${button}]` : `❌ 点击 (${x}, ${y}) 未生效`,
    success, displayType: 'text',
    metadata: { action: 'mouse_click', x, y, button, clickCount, outcome }
  }
}

export async function doMouseMove(toolCall: ToolCall): Promise<ToolResult> {
  const { x, y } = mapCapturePointToScreen(Number(toolCall.arguments.x) || 0, Number(toolCall.arguments.y) || 0)

  if (await canUseDesktopEngine()) {
    try {
      await desktopEngineBridge.command('mouse_move', { x, y }, 5_000)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 鼠标已移动到 (${x}, ${y})`,
        success: true,
        displayType: 'text',
        metadata: { action: 'mouse_move', engine: 'ximo-desktop-engine', x, y },
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'mouse_move', e)
      console.warn('[ComputerUse] 原生引擎 mouse_move 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  const lookId = (toolCall.arguments.stateId as string) || 'look'
  await piBridge.command<Record<string, unknown>>('act', {
    lookId, action: 'moveMouse', target: { x, y }, policy: 'default', params: {}
  }, 10_000)

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: `✅ 鼠标已移动到 (${x}, ${y})`,
    success: true, displayType: 'text',
    metadata: { action: 'mouse_move', x, y }
  }
}

export async function doMouseDrag(toolCall: ToolCall): Promise<ToolResult> {
  const rawPath = (toolCall.arguments.path as Array<{ x: number; y: number }>) || []
  if (rawPath.length < 2) return error(toolCall.id, 'mouse_drag 需要 path 参数（至少 2 个坐标点）')
  const path = rawPath.map((p) => {
    const mapped = mapCapturePointToScreen(p.x, p.y)
    return { x: mapped.x, y: mapped.y }
  })

  if (await canUseDesktopEngine()) {
    try {
      await desktopEngineBridge.command('mouse_drag', { path }, 10_000)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 已拖拽 ${path.length} 个路径点`,
        success: true,
        displayType: 'text',
        metadata: { action: 'mouse_drag', engine: 'ximo-desktop-engine', pathLength: path.length },
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'mouse_drag', e)
      console.warn('[ComputerUse] 原生引擎 mouse_drag 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  const lookId = (toolCall.arguments.stateId as string) || 'look'
  const actResult = await piBridge.command<Record<string, unknown>>('act', {
    lookId, action: 'drag', target: {}, policy: 'default', params: { path }
  }, 15_000)

  const outcome = (actResult?.performed as Record<string, unknown> | undefined)?.outcome || 'unknown'
  const success = outcome === 'worked' || outcome === 'unknown'

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: success ? `✅ 已拖拽 ${path.length} 个路径点` : `❌ 拖拽未生效`,
    success, displayType: 'text',
    metadata: { action: 'mouse_drag', pathLength: path.length, outcome }
  }
}

export async function doMouseScroll(toolCall: ToolCall): Promise<ToolResult> {
  const rawX = Number(toolCall.arguments.x) || 0
  const rawY = Number(toolCall.arguments.y) || 0
  const { x, y } = (rawX > 0 || rawY > 0) ? mapCapturePointToScreen(rawX, rawY) : { x: 0, y: 0 }
  const scrollX = Number(toolCall.arguments.scrollX) || 0
  const scrollY = Number(toolCall.arguments.scrollY) || 0

  if (await canUseDesktopEngine()) {
    try {
      await desktopEngineBridge.command('mouse_scroll', { x, y, scrollX, scrollY }, 6_000)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 已滚动 (${scrollX}, ${scrollY}) at (${x}, ${y})`,
        success: true,
        displayType: 'text',
        metadata: { action: 'mouse_scroll', engine: 'ximo-desktop-engine', x, y, scrollX, scrollY },
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'mouse_scroll', e)
      console.warn('[ComputerUse] 原生引擎 mouse_scroll 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  const lookId = (toolCall.arguments.stateId as string) || 'look'
  const actResult = await piBridge.command<Record<string, unknown>>('act', {
    lookId, action: 'scroll', target: { x, y }, policy: 'default', params: { scrollX, scrollY }
  }, 10_000)

  const outcome = (actResult?.performed as Record<string, unknown> | undefined)?.outcome || 'unknown'

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: `✅ 已滚动 (${scrollX}, ${scrollY}) at (${x}, ${y})`,
    success: true, displayType: 'text',
    metadata: { action: 'mouse_scroll', x, y, scrollX, scrollY, outcome }
  }
}

// ── 直接键盘控制 ──

export async function doKeyPress(toolCall: ToolCall): Promise<ToolResult> {
  const keys = Array.isArray(toolCall.arguments.keys)
    ? (toolCall.arguments.keys as string[])
    : [String(toolCall.arguments.keys || 'Enter')]

  if (await canUseDesktopEngine()) {
    try {
      const res = await desktopEngineBridge.command<{ elapsedMs?: number }>('key_press', { keys }, 6_000)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 已按键 [${keys.join('+')}] · ${res.elapsedMs ?? 0}ms`,
        success: true,
        displayType: 'text',
        metadata: { action: 'key_press', engine: 'ximo-desktop-engine', keys, elapsedMs: res.elapsedMs },
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'key_press', e)
      console.warn('[ComputerUse] 原生引擎 key_press 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  const lookId = (toolCall.arguments.stateId as string) || 'look'
  const actResult = await piBridge.command<Record<string, unknown>>('act', {
    lookId, action: 'keypress', target: {}, policy: 'default', params: { keys }
  }, 10_000)

  const outcome = (actResult?.performed as Record<string, unknown> | undefined)?.outcome || 'unknown'

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: `✅ 已按键 [${keys.join('+')}]`,
    success: true, displayType: 'text',
    metadata: { action: 'key_press', keys, outcome }
  }
}

export async function doKeyType(toolCall: ToolCall): Promise<ToolResult> {
  const text = (toolCall.arguments.text as string) || ''
  if (!text) return error(toolCall.id, 'key_type 需要 text 参数')

  if (await canUseDesktopEngine()) {
    try {
      const res = await desktopEngineBridge.command<{ via?: string; elapsedMs?: number }>('key_type', { text }, 10_000)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 已输入 ${text.length} 字符（${res.via ?? 'sendinput'} · ${res.elapsedMs ?? 0}ms）`,
        success: true,
        displayType: 'text',
        metadata: { action: 'key_type', engine: 'ximo-desktop-engine', textLength: text.length, via: res.via, elapsedMs: res.elapsedMs },
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'key_type', e)
      console.warn('[ComputerUse] 原生引擎 key_type 失败，降级 PiBridge:', (e as Error).message)
    }
  }

  const lookId = (toolCall.arguments.stateId as string) || 'look'
  const actResult = await piBridge.command<Record<string, unknown>>('act', {
    lookId, action: 'typeText', target: {}, policy: 'default', params: { text }
  }, 10_000)

  const outcome = (actResult?.performed as Record<string, unknown> | undefined)?.outcome || 'unknown'

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: `✅ 已输入文本 "${text.slice(0, 50)}"`,
    success: true, displayType: 'text',
    metadata: { action: 'key_type', textLength: text.length, outcome }
  }
}

// ── 验证与智能画面变化等待类 ──

export async function doWait(toolCall: ToolCall): Promise<ToolResult> {
  const text = (toolCall.arguments.text as string) || ''
  const until = (toolCall.arguments.until as string) || 'present'
  const timeoutMs = Math.min(Number(toolCall.arguments.timeoutMs) || 10_000, 60_000)

  // 事件驱动画面变化等待（无需传入 text）：一旦检测到屏幕更新并稳定 120ms 立即返回最新 JPEG
  if ((!text || until === 'change') && (await canUseDesktopEngine())) {
    try {
      const res = await desktopEngineBridge.command<{
        changed?: boolean
        width?: number
        height?: number
        screenshot?: string
        elapsedMs?: number
      }>('wait_change', { timeoutMs: Math.min(timeoutMs, 8_000), maxDim: 1440, quality: 0.88 }, timeoutMs + 2_000)
      if (res.width && res.height) {
        await recordFullScreenCapture(res.width, res.height)
      }
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: res.changed
          ? `✅ 画面已更新并稳定（耗时 ${res.elapsedMs ?? 0}ms）`
          : `⏰ 在 ${Math.min(timeoutMs, 8_000)}ms 内画面未发生明显变化`,
        success: true,
        displayType: 'text',
        ...(res.screenshot ? { screenshot: res.screenshot } : {}),
        metadata: { action: 'wait', engine: 'ximo-desktop-engine', changed: Boolean(res.changed), elapsedMs: res.elapsedMs },
      }
    } catch (e) {
      if (isSafetyInterruptError(e)) return safetyAbortResult(toolCall.id, 'wait', e)
      console.warn('[ComputerUse] 原生引擎 wait_change 失败，降级定时等待:', (e as Error).message)
    }
  }

  // 无 text 时（例如单纯等待界面动画/加载完成），平滑执行安全定时等待而非直接报错
  if (!text) {
    const waitMs = Math.max(100, Math.min(timeoutMs, 5_000))
    await new Promise((r) => setTimeout(r, waitMs))
    return {
      toolCallId: toolCall.id,
      toolName: 'computer_use',
      content: `✅ 已等待 ${waitMs}ms，可继续截屏或观察确认界面状态。`,
      success: true,
      displayType: 'text',
      metadata: { action: 'wait', waitedMs: waitMs },
    }
  }

  const result = await piBridge.command<Record<string, unknown>>('uiaWaitFor', { text, until, timeoutMs }, timeoutMs + 5_000)
  const satisfied = result?.satisfied !== false
  const condition = until === 'present' ? '出现' : '消失'

  return {
    toolCallId: toolCall.id, toolName: 'computer_use',
    content: satisfied
      ? `✅ 条件已满足："${text}" 已${condition}`
      : `⏰ 等待超时：在 ${timeoutMs}ms 内 "${text}" 未${condition}`,
    success: true, displayType: 'text',
    metadata: { action: 'wait', satisfied, text, until }
  }
}
