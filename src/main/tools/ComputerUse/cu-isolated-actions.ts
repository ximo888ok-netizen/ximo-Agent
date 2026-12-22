/**
 * cu-isolated-actions — computer_use 独立应用隔离舱动作处理器
 *
 * 让 Agent 可以单独截取并后台操控国产 Windows 软件（微信、千牛、WPS、钉钉、飞书等），
 * 全程不抢用户屏幕、不移动物理鼠标、不切走当前前台窗口。
 */
import type { ToolCall, ToolResult } from '@shared/types'
import { appIsolationManager } from './AppIsolation/AppIsolationManager'
import { error } from './cu-helpers'

export const ISOLATED_ACTIONS = new Set([
  'isolated_list',
  'isolated_attach',
  'isolated_capture',
  'isolated_click',
  'isolated_type',
  'isolated_key',
  'isolated_scroll',
  'isolated_ui_tree',
  'isolated_ui_act',
  'isolated_release',
])

export async function handleIsolatedAction(toolCall: ToolCall): Promise<ToolResult> {
  const args = toolCall.arguments
  const action = String(args.action || '')
  const target = typeof args.window === 'string' && args.window.trim() ? args.window.trim() : undefined

  switch (action) {
    case 'isolated_list': {
      const wins = await appIsolationManager.listWindows()
      const active = appIsolationManager.getSessions()
      const lines = ['## 🪟 可隔离接管的本机软件窗口（后台操控·不抢屏幕）', '']
      if (active.length > 0) {
        lines.push(`**已接管隔离舱（${active.length}）：**`)
        for (const s of active) {
          lines.push(`- \`${s.id}\` [${s.appName}] 「${s.title}」 (${s.width}x${s.height}, ${s.mode})`)
        }
        lines.push('')
      }
      if (wins.length === 0) {
        lines.push('当前未检测到可见桌面软件窗口。')
      } else {
        wins.forEach((w, i) => {
          lines.push(`${i + 1}. hwnd=\`${w.hwnd}\` [${w.appName}] 「${w.title}」 ${w.width}x${w.height}${w.isMinimized ? ' (最小化)' : ''}`)
        })
      }
      lines.push('', '提示：使用 `action="isolated_attach" window="微信"`（或 hwnd）将软件单独接管到后台隔离舱。')
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: true,
        metadata: { action, count: wins.length, activeSessions: active.length },
      }
    }

    case 'isolated_attach': {
      if (!target) return error(toolCall.id, 'isolated_attach 需要 window 参数（软件标题关键词、进程名或 hwnd）')
      const mode = args.isolationMode === 'offscreen-park' ? 'offscreen-park' : 'background-zorder'
      const res = await appIsolationManager.attach(target, mode)
      if (!res.ok || !res.session) return error(toolCall.id, res.error || '隔离接管失败')
      const s = res.session
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 已将 [${s.appName}] 「${s.title}」单独接管至后台隔离舱（session=\`${s.id}\`，${s.width}×${s.height}，模式=${s.mode}，不抢前台屏幕）。\n后续坐标请以该软件窗口左上角 (0, 0) 为原点；优先使用 isolated_ui_tree/isolated_ui_act 语义后台操控，或使用 isolated_click/isolated_type/isolated_key 后台投递。`,
        success: true,
        ...(s.lastScreenshot ? { screenshot: s.lastScreenshot } : {}),
        metadata: { action, sessionId: s.id, hwnd: s.hwnd, width: s.width, height: s.height, mode: s.mode },
      }
    }

    case 'isolated_capture': {
      const cap = await appIsolationManager.capture(target)
      if (!cap.ok) return error(toolCall.id, cap.error || '隔离窗口截图失败')
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `📸 已通过 PrintWindow 单独截取隔离软件画面（${cap.width}×${cap.height}，后台静默、未抢屏）。${cap.savedPath ? `\n留存路径：${cap.savedPath}` : ''}`,
        success: true,
        ...(cap.screenshot ? { screenshot: cap.screenshot } : {}),
        metadata: { action, deliveryMode: cap.deliveryMode, width: cap.width, height: cap.height, savedPath: cap.savedPath },
      }
    }

    case 'isolated_click': {
      const x = Number(args.x) || 0
      const y = Number(args.y) || 0
      const button = args.button === 'right' ? 'right' : 'left'
      const dbl = Number(args.clickCount) >= 2
      const res = await appIsolationManager.click(target, x, y, button, dbl)
      if (!res.ok) return error(toolCall.id, res.error || '后台点击失败')
      await new Promise((r) => setTimeout(r, 220))
      const cap = await appIsolationManager.capture(target)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ ${res.detail}（通道: ${res.deliveryMode}，未移动物理鼠标）`,
        success: true,
        ...(cap.screenshot ? { screenshot: cap.screenshot } : {}),
        metadata: { action, x, y, button, doubleClick: dbl, deliveryMode: res.deliveryMode },
      }
    }

    case 'isolated_type': {
      const text = String(args.text || '')
      if (!text) return error(toolCall.id, 'isolated_type 需要 text 参数')
      const x = typeof args.x === 'number' ? args.x : -1
      const y = typeof args.y === 'number' ? args.y : -1
      const res = await appIsolationManager.typeText(target, text, x, y)
      if (!res.ok) return error(toolCall.id, res.error || '后台文本输入失败')
      await new Promise((r) => setTimeout(r, 180))
      const cap = await appIsolationManager.capture(target)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ ${res.detail}（未占用剪贴板、未抢前台焦点）`,
        success: true,
        ...(cap.screenshot ? { screenshot: cap.screenshot } : {}),
        metadata: { action, length: text.length, deliveryMode: res.deliveryMode },
      }
    }

    case 'isolated_key': {
      const rawKey = Array.isArray(args.keys)
        ? (args.keys as string[]).join('+')
        : String(args.keys || 'Enter')
      const res = await appIsolationManager.keyPress(target, rawKey)
      if (!res.ok) return error(toolCall.id, res.error || '后台按键失败')
      await new Promise((r) => setTimeout(r, 180))
      const cap = await appIsolationManager.capture(target)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ ${res.detail}（未抢前台焦点）`,
        success: true,
        ...(cap.screenshot ? { screenshot: cap.screenshot } : {}),
        metadata: { action, key: rawKey, deliveryMode: res.deliveryMode },
      }
    }

    case 'isolated_scroll': {
      const x = Number(args.x) || 200
      const y = Number(args.y) || 200
      const scrollY = Number(args.scrollY) || -3
      const res = await appIsolationManager.scroll(target, x, y, scrollY)
      if (!res.ok) return error(toolCall.id, res.error || '后台滚动失败')
      await new Promise((r) => setTimeout(r, 180))
      const cap = await appIsolationManager.capture(target)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ ${res.detail}（未抢前台焦点）`,
        success: true,
        ...(cap.screenshot ? { screenshot: cap.screenshot } : {}),
        metadata: { action, x, y, scrollY, deliveryMode: res.deliveryMode },
      }
    }

    case 'isolated_ui_tree': {
      const res = await appIsolationManager.inspectUi(target)
      if (!res.ok) return error(toolCall.id, res.error || '读取 UIA 控件树失败')
      const lines = [`## 🧩 隔离软件后台 UIA 控件树（${res.nodes.length} 个交互节点）`, '']
      for (const n of res.nodes) {
        const pats = n.patterns.length ? ` [${n.patterns.join(',')}]` : ''
        lines.push(`- ${n.ref} **${n.controlType}** "${n.name || n.automationId}" @(${n.x},${n.y})${pats}`)
      }
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: true,
        metadata: { action, nodeCount: res.nodes.length },
      }
    }

    case 'isolated_ui_act': {
      const query = String(args.ref || args.control || '').trim()
      if (!query) return error(toolCall.id, 'isolated_ui_act 需要 ref 参数（控件名称或 AutomationId）')
      const uiaAction = (['invoke', 'set_value', 'toggle', 'select'].includes(String(args.uiaAction))
        ? String(args.uiaAction)
        : (args.text ? 'set_value' : 'invoke')) as 'invoke' | 'set_value' | 'toggle' | 'select'
      const res = await appIsolationManager.invokeUi(target, query, uiaAction, String(args.text || ''))
      if (!res.ok) return error(toolCall.id, res.error || '后台 UIA 调用失败')
      await new Promise((r) => setTimeout(r, 200))
      const cap = await appIsolationManager.capture(target)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 后台 UIA 语义操作成功：${res.detail}（完全静默、不抢屏）`,
        success: true,
        ...(cap.screenshot ? { screenshot: cap.screenshot } : {}),
        metadata: { action, query, uiaAction, deliveryMode: res.deliveryMode },
      }
    }

    case 'isolated_release': {
      const res = await appIsolationManager.release(target)
      if (!res.ok) return error(toolCall.id, res.error || '归还窗口失败')
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: `✅ 已归还隔离软件窗口（${res.releasedId}）至原始屏幕位置。`,
        success: true,
        metadata: { action, releasedId: res.releasedId },
      }
    }

    default:
      return error(toolCall.id, `未知隔离操作: ${action}`)
  }
}
