/**
 * desktop 工具 — 主机侧 Agent 的桌面 API 总线入口（阶段 2）
 *
 * 与驾驶舱共用同一个 DesktopBus（headless-first：Agent 和 GUI 是同等地位的客户端）。
 * 全部操作走结构化 JSON（窗口树/应用/键盘），不依赖截图 —— 阶段 2 灵魂指标
 * 「同一办公任务纯 API 零截图完成」靠的就是这个工具。
 *
 * 权限：desktop 全量 allow（Permission.ts，主机隔离桌面语义与 wsl_desktop 一致；
 * 命令执行不在本工具内 — 走 terminal_exec 审批）。
 */
import type { Tool } from '../../main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk, ToolContext } from '../../shared/types'
import { isNativeMultimodalModel } from '../../shared/models'
import type { DesktopBus } from '../desktop/bus'
import type { DesktopAction, DesktopWindow } from '../../shared/types/cockpit'

const ACTIONS: (DesktopAction | 'batch')[] = [
  'window.list', 'window.op', 'app.launch', 'app.list', 'app.available',
  'key', 'key.down', 'key.up', 'type', 'paste', 'active',
  'mouse.move', 'mouse.click', 'mouse.double_click', 'mouse.drag', 'mouse.scroll',
  'screen.size', 'clipboard.read', 'clipboard.write', 'screen.snapshot', 'batch',
]

const BATCH_SUB_ACTIONS = new Set<string>([
  'window.op', 'key', 'key.down', 'key.up', 'type', 'paste',
  'mouse.move', 'mouse.click', 'mouse.double_click', 'mouse.drag', 'mouse.scroll',
  'clipboard.write', 'screen.snapshot', 'wait',
])

const normalizeShotUrl = (raw?: string): string | undefined => {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (trimmed.startsWith('data:image/') || trimmed.startsWith('http://') || trimmed.startsWith('https://')) return trimmed
  return `data:image/png;base64,${trimmed}`
}

function fmtWindow(w: DesktopWindow): string {
  const app = w.app ? ` [${w.app}]` : ''
  return `${w.id}${app}「${w.title}」@(${w.x},${w.y}) ${w.w}x${w.h}`
}

/** 结果转 LLM 可读文本 — 列表类格式化为行，其余紧凑 JSON */
function formatData(data: unknown): string {
  if (Array.isArray(data) && data.length > 0) {
    const first = data[0] as Record<string, unknown>
    // 窗口列表
    if ('id' in first) return (data as DesktopWindow[]).map(fmtWindow).join('\n')
    // 可启动应用清单 — 一应用一行，避免 JSON 噪声
    if ('exec' in first) {
      return (data as { exec: string; name: string; comment?: string }[])
        .map((a) => `- ${a.exec}  (${a.name}${a.comment ? ` — ${a.comment}` : ''})`)
        .join('\n')
    }
  }
  if (Array.isArray(data) && data.length === 0) return '（空）'
  return JSON.stringify(data)
}

export class DesktopBusTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'desktop',
    description:
      '操作本机桌面（API 总线，零截图自动化）。\n' +
      '动作: window.list 列窗口（结构化：id/应用/标题/位置尺寸）| window.op 窗口操作（op: activate/close/move/resize/minimize/maximize/restore，用 window_id 或 title 子串定位）| app.available 列出**可启动的应用**（开始前先查，别猜应用名）| app.launch 启动应用（app 必填，取 app.available 的 exec 字段；args 可选数组）| app.list 运行中应用 | key 按键（keys 如 "ctrl+s"、"Return"）| type 输入文本（type 到当前聚焦窗口）| active 当前聚焦窗口\n' +
      '典型工作流：app.available 看有什么可用 → app.launch 打开应用 → window.list 确认窗口出现 → window.op(activate) 聚焦 → type/key 输入。全程纯 API，无需截图。\n' +
      '鼠标: mouse.move 移动（x,y）| mouse.click 点击（x,y,button: left/middle/right）| mouse.scroll 滚动（direction: up/down/left/right, amount 格数）；screen.size 读屏幕几何（交互坐标换算）。\n' +
      '剪贴板: clipboard.read 读剪贴板（读取当前应用内容的首选方式——比截图快且准，无需视觉模型）| clipboard.write 写剪贴板（text 必填，随后用 key ctrl+v 粘贴到目标应用）。\n' +
      '批量连招: batch 顺序执行最多 10 步桌面动作（steps 数组，支持 window.op/mouse.click/mouse.move/mouse.scroll/type/key/clipboard.write/wait/screen.snapshot），遇错即停，末尾自动附带最新画面（适合 V4.1-Flash 长程桌面操控）。\n' +
      '截图: screen.snapshot 单帧截图（原生多模态模型如 DeepSeek-V4.1-Flash 会直接接收实时画面帧，无需额外调 vision_analyze；非多模态模型可传 file_path 给 vision_analyze）。\n' +
      '路径选择（先 API 后视觉）：① 优先 clipboard.read / window.list / app.list 等结构化 API；' +
      '② 同一目标连续 2 次 API 调用无法确认结果时，升级 screen.snapshot + vision_analyze（每次升级都应有明确理由，不要退化为「先截图再想」）；' +
      '③ 画面本身即数据（图表/扫描件/渲染结果）时直接走截图 + vision。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', description: '操作类型', enum: ACTIONS },
        steps: { type: 'array', description: 'batch 批量动作步骤数组（最多 10 步）', items: { type: 'object' } },
        op: { type: 'string', description: '窗口操作（window.op）', enum: ['activate', 'close', 'move', 'resize', 'minimize', 'maximize', 'restore'] },
        window_id: { type: 'string', description: '目标窗口 id（window_list 取得，形如 0x03c00007）' },
        title: { type: 'string', description: '窗口标题子串（window_id 的备选定位）' },
        x: { type: 'number', description: 'move/resize（-1 缺省保持不变）' },
        y: { type: 'number', description: '同 x' },
        w: { type: 'number', description: '同 x' },
        h: { type: 'number', description: '同 x' },
        app: { type: 'string', description: '应用名（app.launch），如 "xfce4-terminal"、"firefox-esr"' },
        args: { type: 'array', items: { type: 'string' }, description: '启动参数（app.launch 可选）' },
        keys: { type: 'string', description: '按键组合（key），如 "ctrl+s"' },
        text: { type: 'string', description: '输入文本（type）' },
      },
      required: ['action'],
    },
  }

  constructor(private readonly bus: DesktopBus) {}

  async execute(toolCall: ToolCall, onChunk?: (c: StreamChunk) => void, _signal?: AbortSignal, context?: ToolContext): Promise<ToolResult> {
    const action = (toolCall.arguments.action as DesktopAction | 'batch') || ''
    const nativeVision = isNativeMultimodalModel(context?.model)
    onChunk?.({ toolStatus: 'calling', toolName: 'desktop' })
    if (!ACTIONS.includes(action)) {
      return this.error(toolCall.id, `未知操作: ${String(action)}（可选: ${ACTIONS.join('/')}）`)
    }
    try {
      // 批量连招（DeepSeek-V4.1-Flash-1214 长程桌面操控加速路径）
      if (action === 'batch') {
        const rawSteps = toolCall.arguments.steps
        if (!Array.isArray(rawSteps) || rawSteps.length === 0 || rawSteps.length > 10) {
          onChunk?.({ toolStatus: 'done', toolName: 'desktop' })
          return this.error(toolCall.id, 'batch 需要 1~10 步的 steps 数组')
        }
        const logs: string[] = []
        let lastShot: string | undefined
        let savedPath: string | undefined
        let failedErr: string | undefined
        for (let i = 0; i < rawSteps.length; i++) {
          const step = rawSteps[i] as Record<string, unknown>
          const subAction = String(step?.action || '')
          if (!BATCH_SUB_ACTIONS.has(subAction)) {
            failedErr = `第 ${i + 1} 步不支持动作 "${subAction}"`
            logs.push(`${i + 1}. ❌ ${failedErr}`)
            break
          }
          if (subAction === 'wait') {
            const ms = Math.max(50, Math.min(Number(step.ms) || 350, 5000))
            await new Promise((r) => setTimeout(r, ms))
            logs.push(`${i + 1}. ✅ wait(${ms}ms)`)
            continue
          }
          try {
            const res = await this.bus.dispatch(subAction as DesktopAction, step)
            if (subAction === 'screen.snapshot' && res && typeof res === 'object') {
              const s = res as { screenshot?: string; savedPath?: string }
              lastShot = normalizeShotUrl(s.screenshot) ?? lastShot
              savedPath = s.savedPath ?? savedPath
            }
            logs.push(`${i + 1}. ✅ ${subAction}`)
          } catch (e) {
            failedErr = `第 ${i + 1} 步 ${subAction} 失败：${(e as Error).message}`
            logs.push(`${i + 1}. ❌ ${failedErr}`)
            break
          }
        }
        // 原生多模态模型末尾自动补拍一帧，保证每轮连招后闭环可见
        if (nativeVision && !lastShot) {
          try {
            const snap = await this.bus.dispatch('screen.snapshot', {}) as { screenshot?: string; savedPath?: string }
            lastShot = normalizeShotUrl(snap?.screenshot)
            savedPath = snap?.savedPath ?? savedPath
          } catch { /* 补帧失败不影响主结果 */ }
        }
        onChunk?.({ toolStatus: 'done', toolName: 'desktop' })
        return {
          toolCallId: toolCall.id,
          toolName: 'desktop',
          content: `远程桌面批量执行（${logs.length}/${rawSteps.length}）：\n${logs.join('\n')}${nativeVision && lastShot ? '\n📸 终态画面帧已直传。' : ''}`,
          success: !failedErr,
          ...(failedErr ? { error: failedErr } : {}),
          ...(lastShot ? { screenshot: lastShot } : {}),
          metadata: { action: 'batch', stepsExecuted: logs.length, ...(savedPath ? { savedPath } : {}) },
        }
      }

      // 截图动作 — 归一化 data URL 供原生多模态模型直接注入下一轮实时画面帧
      if (action === 'screen.snapshot') {
        const data = await this.bus.dispatch(action, toolCall.arguments) as { screenshot?: string; savedPath?: string }
        const normalizedShot = normalizeShotUrl(data.screenshot)
        onChunk?.({ toolStatus: 'done', toolName: 'desktop' })
        return {
          toolCallId: toolCall.id,
          toolName: 'desktop',
          content: nativeVision && normalizedShot
            ? `📸 远程桌面最新画面帧已随原生多模态直传给你，可直接基于画面坐标操作（支持 batch 连招），无需调 vision_analyze。${data.savedPath ? `（留存：${data.savedPath}）` : ''}`
            : data.savedPath
              ? `📸 桌面截图已获取并留存：${data.savedPath}\n需要理解画面内容时，调用 vision_analyze 并传 file_path="${data.savedPath}"。`
              : '📸 桌面截图已获取（供 UI 展示）。提示：纯 API 动作（window.list / clipboard.read）通常比截图更快更准。',
          success: true,
          ...(normalizedShot ? { screenshot: normalizedShot } : {}),
          metadata: { action, ...(data.savedPath ? { savedPath: data.savedPath } : {}) },
        }
      }

      const data = await this.bus.dispatch(action, toolCall.arguments)
      onChunk?.({ toolStatus: 'done', toolName: 'desktop' })
      return {
        toolCallId: toolCall.id,
        toolName: 'desktop',
        content: formatData(data),
        success: true,
        metadata: { action },
      }
    } catch (e) {
      onChunk?.({ toolStatus: 'done', toolName: 'desktop' })
      return this.error(toolCall.id, (e as Error).message)
    }
  }

  private error(id: string, msg: string): ToolResult {
    return { toolCallId: id, toolName: 'desktop', content: '', success: false, error: msg }
  }
}
