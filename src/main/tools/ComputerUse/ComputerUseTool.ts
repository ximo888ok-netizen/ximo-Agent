import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'
import {
  doScreenshot, doObserve, doFindWindow,
  doClickElement, doSetText, doReadText,
  doMouseClick, doMouseMove, doMouseDrag, doMouseScroll,
  doKeyPress, doKeyType, doWait
} from './computer-use-actions'
import { doBatchActions } from './cu-batch-action'
import { ISOLATED_ACTIONS, handleIsolatedAction } from './cu-isolated-actions'
import { computerOverlay } from '@main/ComputerOverlay/overlay-manager'
import { mapCapturePointToScreen } from './cu-coord-mapper'

/** 将 computer_use 单步动作同步映射到全屏四边泛光与独立虚拟光标（使用映射后的物理像素坐标） */
function syncOverlayForAction(toolCall: ToolCall): void {
  const args = toolCall.arguments
  const action = String(args.action || '')
  const rawX = typeof args.x === 'number' ? args.x : undefined
  const rawY = typeof args.y === 'number' ? args.y : undefined
  const mappedPt = rawX !== undefined && rawY !== undefined ? mapCapturePointToScreen(rawX, rawY) : undefined
  const x = mappedPt?.x
  const y = mappedPt?.y

  switch (action) {
    case 'mouse_click':
      void computerOverlay.emitAction({
        actionLabel: `点击 (${x ?? 0}, ${y ?? 0})`,
        cursorTag: '点击',
        mode: 'acting',
        x,
        y,
        coordSpace: 'physical',
        click: true,
      })
      return
    case 'mouse_move':
      void computerOverlay.emitAction({
        actionLabel: `移动光标 (${x ?? 0}, ${y ?? 0})`,
        cursorTag: '移动',
        mode: 'turbo',
        x,
        y,
        coordSpace: 'physical',
      })
      return
    case 'mouse_drag': {
      const rawPath = Array.isArray(args.path) ? (args.path as Array<{ x: number; y: number }>) : []
      const path = rawPath.map((p) => {
        const pt = mapCapturePointToScreen(p.x, p.y)
        return { x: pt.x, y: pt.y }
      })
      const end = path[path.length - 1]
      void computerOverlay.emitAction({
        actionLabel: `拖拽 (${path.length} 点)`,
        cursorTag: '拖拽',
        mode: 'acting',
        x: end?.x,
        y: end?.y,
        coordSpace: 'physical',
        dragPath: path,
      })
      return
    }
    case 'mouse_scroll':
      void computerOverlay.emitAction({
        actionLabel: `滚动画面`,
        cursorTag: '滚动',
        mode: 'turbo',
        x,
        y,
        coordSpace: 'physical',
      })
      return
    case 'click_element':
      void computerOverlay.emitAction({
        actionLabel: `点击元素 ${String(args.ref || '')}`,
        cursorTag: '点击元素',
        mode: 'acting',
        click: true,
      })
      return
    case 'set_text':
    case 'key_type':
      void computerOverlay.emitAction({
        actionLabel: `输入文本`,
        cursorTag: '输入中',
        mode: 'turbo',
      })
      return
    case 'key_press': {
      const keys = Array.isArray(args.keys) ? (args.keys as string[]).join('+') : String(args.keys || 'Enter')
      void computerOverlay.emitAction({
        actionLabel: `快捷键 ${keys}`,
        cursorTag: keys,
        mode: 'turbo',
      })
      return
    }
    case 'screenshot':
    case 'observe':
    case 'find_window':
      void computerOverlay.emitAction({
        actionLabel: action === 'screenshot' ? '读取屏幕画面' : '识别窗口元素',
        cursorTag: '观察中',
        mode: 'observing',
      })
      return
    case 'wait':
      void computerOverlay.emitAction({
        actionLabel: `等待界面响应…`,
        cursorTag: '等待中',
        mode: 'observing',
      })
      return
    default:
      return
  }
}

/**
 * ComputerUseTool — 一体化桌面操控工具
 *
 * 合并了 find_roots / observe_ui / search_ui / act_ui / wait_for 五个工具为一个，
 * Agent 只需一次调用就能完成"观察 → 定位 → 操作 → 验证"全流程。
 *
 * 同时新增直接鼠标键盘控制：
 * - mouse_move / mouse_click / mouse_drag — 直接坐标操控
 * - key_press / key_type — 直接键盘输入
 * - screenshot — 截屏查看
 *
 * action 参数决定执行哪种操作，一步到位，无需多轮工具往返。
 */
export class ComputerUseTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'computer_use',
    description:
      '一体化桌面操控工具，支持【前台全屏操控】与【独立应用隔离舱（不抢屏幕·不抢鼠标）】双通道。\n' +
      '1) 后台隔离通道（操作微信/千牛/WPS/钉钉/飞书等国产 Windows 软件首选，不打扰用户当前办公）：isolated_list 列软件 → isolated_attach 单独接管到后台隔离舱 → isolated_capture(PrintWindow 单独截该软件) / isolated_ui_tree+isolated_ui_act(后台 UIA 静默调用) / isolated_click / isolated_type(WM_CHAR 直通中文) / isolated_key / isolated_scroll → isolated_release 归还。\n' +
      '2) 前台桌面通道：screenshot / observe / find_window / click_element / set_text / read_text / mouse_click / mouse_move / mouse_drag / mouse_scroll / key_press / key_type / wait / batch（最多 10 步连招并自动附带终态截图）。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '操作类型',
          enum: [
            'screenshot', 'observe', 'find_window',
            'click_element', 'set_text', 'read_text',
            'mouse_click', 'mouse_move', 'mouse_drag', 'mouse_scroll',
            'key_press', 'key_type',
            'wait', 'batch',
            'isolated_list', 'isolated_attach', 'isolated_capture',
            'isolated_click', 'isolated_type', 'isolated_key', 'isolated_scroll',
            'isolated_ui_tree', 'isolated_ui_act', 'isolated_release'
          ]
        },
        // 感知类参数
        window: { type: 'string', description: 'screenshot/observe/find_window/isolated_*: 窗口引用(@wN/@rN，来自 find_window)、隔离会话ID、hwnd 或软件标题/进程名关键词（如 "微信" / "Edge" / "汽水音乐"）', default: '' },
        highDetail: { type: 'boolean', description: 'screenshot: 密集文字/代码界面输出无损 PNG（默认 1440px JPEG 88）', default: false },
        isolationMode: { type: 'string', description: 'isolated_attach: 隔离停放模式', enum: ['background-zorder', 'offscreen-park'], default: 'background-zorder' },
        uiaAction: { type: 'string', description: 'isolated_ui_act: 后台 UIA 语义动作', enum: ['invoke', 'set_value', 'toggle', 'select'], default: 'invoke' },
        // 操作类参数
        ref: { type: 'string', description: 'click_element/set_text/read_text: UI 元素引用(@eN)', default: '' },
        text: { type: 'string', description: 'set_text/key_type: 要输入的文本', default: '' },
        // 直接操控参数
        x: { type: 'number', description: 'mouse_click/mouse_move/mouse_scroll: X 坐标', default: 0 },
        y: { type: 'number', description: 'mouse_click/mouse_move/mouse_scroll: Y 坐标', default: 0 },
        button: { type: 'string', description: 'mouse_click: 鼠标按钮', enum: ['left', 'right', 'middle'], default: 'left' },
        clickCount: { type: 'number', description: 'mouse_click: 点击次数', default: 1 },
        path: {
          type: 'array',
          description: 'mouse_drag: 拖拽路径坐标数组',
          items: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } }
        },
        scrollX: { type: 'number', description: 'mouse_scroll: 水平滚动量', default: 0 },
        scrollY: { type: 'number', description: 'mouse_scroll: 垂直滚动量', default: 0 },
        keys: {
          type: 'array',
          description: 'key_press: 按键组合，如 ["Ctrl","S"] 或 ["Enter"]',
          items: { type: 'string' }
        },
        // wait 参数
        until: { type: 'string', description: 'wait: 条件方向 present(出现)/absent(消失)/change(原生引擎事件驱动等待画面变化稳定)', enum: ['present', 'absent', 'change'], default: 'present' },
        timeoutMs: { type: 'number', description: 'wait: 超时毫秒数', default: 10000 },
        // 通用
        stateId: { type: 'string', description: 'UI 状态 ID（observe 返回），用于引用绑定', default: '' },
        // batch 参数
        steps: {
          type: 'array',
          description: 'batch: 按序执行的微步骤数组（最多 10 步），每步为一个含 action 及对应参数的对象，遇错立即中止',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', description: '子步骤动作类型（不可为 batch）' }
            }
          }
        }
      },
      required: ['action']
    }
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    _signal?: AbortSignal
  ): Promise<ToolResult> {
    const action = (toolCall.arguments.action as string) || ''
    onChunk?.({ toolStatus: 'calling', toolName: 'computer_use' })

    try {
      if (action === 'batch') {
        return await doBatchActions(toolCall, (stepCall) => this.executeSingleAction(stepCall))
      }
      return await this.executeSingleAction(toolCall)
    } catch (e) {
      return { toolCallId: toolCall.id, toolName: 'computer_use', content: '', success: false, error: `操控失败 [${action}]：${(e as Error).message}` }
    }
  }

  private async executeSingleAction(toolCall: ToolCall): Promise<ToolResult> {
    const action = (toolCall.arguments.action as string) || ''
    // 独立应用隔离舱动作全程后台静默运行，不弹全屏物理覆盖层、不抢用户屏幕
    if (ISOLATED_ACTIONS.has(action)) {
      return await handleIsolatedAction(toolCall)
    }
    syncOverlayForAction(toolCall)
    switch (action) {
      // ── 感知类 ──
      case 'screenshot': return await doScreenshot(toolCall)
      case 'observe': return await doObserve(toolCall)
      case 'find_window': return await doFindWindow(toolCall)

      // ── 语义操作类 ──
      case 'click_element': return await doClickElement(toolCall)
      case 'set_text': return await doSetText(toolCall)
      case 'read_text': return await doReadText(toolCall)

      // ── 直接鼠标控制 ──
      case 'mouse_click': return await doMouseClick(toolCall)
      case 'mouse_move': return await doMouseMove(toolCall)
      case 'mouse_drag': return await doMouseDrag(toolCall)
      case 'mouse_scroll': return await doMouseScroll(toolCall)

      // ── 直接键盘控制 ──
      case 'key_press': return await doKeyPress(toolCall)
      case 'key_type': return await doKeyType(toolCall)

      // ── 验证类 ──
      case 'wait': return await doWait(toolCall)

      default:
        return { toolCallId: toolCall.id, toolName: 'computer_use', content: '', success: false, error: `未知操作类型: ${action}` }
    }
  }
}
