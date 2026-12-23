import { spawn } from 'child_process'
import { existsSync, mkdirSync } from 'fs'
import { join } from 'path'
import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'
import { BrowserManager } from './BrowserManager'
import { DATA_DIR } from '@main/paths'

const WINDOWS_BROWSER_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
]

function detectLocalChromiumExe(): string | null {
  if (process.platform === 'win32') {
    const localApp = process.env.LOCALAPPDATA || ''
    const all = [
      ...(localApp ? [join(localApp, 'Google\\Chrome\\Application\\chrome.exe')] : []),
      ...WINDOWS_BROWSER_CANDIDATES,
    ]
    for (const p of all) {
      if (existsSync(p)) return p
    }
  }
  return null
}

/**
 * WebMcpTool — WebBridge 本机已登录浏览器接管 + WebMCP 原生协议桥接工具
 *
 * 两大 2026 前沿能力合体：
 * 1. **WebBridge CDP 接管**：连接本机 Chrome/Edge（默认 9222 端口，或自动拉起持久化登录态桥接窗口），
 *    直接复用用户已登录会话（飞书/微信/淘宝/GitHub/企业后台），告别重复登录与验证码拦截。
 * 2. **WebMCP (`navigator.modelContext` / `window.__WEBMCP__` / 声明式 `<form toolname>`)**：
 *    自动发现网页暴露的结构化工具契约并直接函数级调用，彻底摆脱易碎的 DOM 点击与截图盲猜。
 */
export class WebMcpTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'webmcp_bridge',
    description:
      '【WebBridge + WebMCP 原生网页协议桥】\n' +
      '- action="connect_local"：通过 CDP 接管本机 Chrome/Edge 已登录浏览器会话（支持 launchIfNeeded=true 自动启动持久化登录桥接浏览器）\n' +
      '- action="list_tabs" / "switch_tab"：查看并切换本机浏览器已打开的标签页\n' +
      '- action="discover"：探测当前网页暴露的 W3C WebMCP (`navigator.modelContext`)、OpenTiny `window.__WEBMCP__` 及声明式 `<form toolname>` 工具\n' +
      '- action="call"：直接调用网页暴露的 WebMCP 结构化工具（100% 确定性函数调用，无需盲目点 DOM）',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['connect_local', 'list_tabs', 'switch_tab', 'discover', 'call'],
          description: '操作类型'
        },
        cdpUrl: {
          type: 'string',
          default: 'http://127.0.0.1:9222',
          description: 'connect_local 时的 CDP 端点，默认 http://127.0.0.1:9222'
        },
        launchIfNeeded: {
          type: 'boolean',
          default: false,
          description: '若 9222 端口未监听，是否自动用持久化用户目录启动 Chrome/Edge 桥接窗口（一次登录后永久保活）'
        },
        tabIndex: {
          type: 'number',
          description: 'switch_tab 时的标签页下标'
        },
        toolName: {
          type: 'string',
          description: 'action=call 时要调用的 WebMCP 工具名'
        },
        args: {
          type: 'object',
          description: 'action=call 时传给 WebMCP 工具的参数对象'
        }
      },
      required: ['action']
    }
  }

  async execute(toolCall: ToolCall, onChunk?: (chunk: StreamChunk) => void): Promise<ToolResult> {
    const action = String(toolCall.arguments.action || 'discover')
    const manager = BrowserManager.getInstance()
    onChunk?.({ toolStatus: 'calling', toolName: 'webmcp_bridge' })

    try {
      if (action === 'connect_local') {
        const cdpUrl = String(toolCall.arguments.cdpUrl || 'http://127.0.0.1:9222')
        let res = await manager.connectLocalBrowser(cdpUrl)

        if (!res.connected && toolCall.arguments.launchIfNeeded === true) {
          const exe = detectLocalChromiumExe()
          if (exe) {
            const portMatch = cdpUrl.match(/:(\d+)/)
            const port = portMatch ? portMatch[1] : '9222'
            const profileDir = join(DATA_DIR, 'chrome-bridge-profile')
            if (!existsSync(profileDir)) mkdirSync(profileDir, { recursive: true })
            const child = spawn(exe, [
              `--remote-debugging-port=${port}`,
              `--user-data-dir=${profileDir}`,
              '--no-first-run',
              '--no-default-browser-check',
            ], { detached: true, stdio: 'ignore' })
            child.unref()
            await new Promise((r) => setTimeout(r, 2000))
            res = await manager.connectLocalBrowser(cdpUrl)
          }
        }

        if (!res.connected) {
          return this.error(
            toolCall.id,
            `未能连接到本机浏览器 CDP (${cdpUrl})：${res.error || '端口未监听'}。\n` +
            '提示：可传 `launchIfNeeded: true` 自动启动带持久化登录态的 Chrome/Edge 桥接窗口，或以 `--remote-debugging-port=9222` 启动本机浏览器。'
          )
        }
        const tabLines = res.tabs.map((t) => `- [${t.index}] ${t.title || '(无标题)'} — ${t.url}`).join('\n')
        return {
          toolCallId: toolCall.id,
          toolName: 'webmcp_bridge',
          content: `✅ 已通过 WebBridge 接管本机浏览器（${cdpUrl}），共检测到 ${res.tabs.length} 个标签页：\n\n${tabLines || '(空白页)'}`,
          success: true,
          displayType: 'text',
          metadata: { cdpUrl, tabs: res.tabs },
        }
      }

      if (action === 'list_tabs') {
        const tabs = await manager.listTabs()
        const lines = tabs.map((t) => `- [${t.index}] ${t.title || '(无标题)'} — ${t.url}`).join('\n')
        return {
          toolCallId: toolCall.id,
          toolName: 'webmcp_bridge',
          content: tabs.length > 0 ? `## 🗂️ 已打开标签页（${tabs.length}）\n\n${lines}` : '当前未连接浏览器或无打开标签页。',
          success: true,
          displayType: 'text',
          metadata: { tabs },
        }
      }

      if (action === 'switch_tab') {
        const idx = Number(toolCall.arguments.tabIndex)
        const switched = await manager.selectTab(idx)
        if (!switched.ok) return this.error(toolCall.id, switched.error || '切换标签页失败')
        return {
          toolCallId: toolCall.id,
          toolName: 'webmcp_bridge',
          content: `✅ 已切换至标签页 [${idx}]：${switched.title || '(无标题)'} (${switched.url})`,
          success: true,
          displayType: 'text',
        }
      }

      if (action === 'discover') {
        const page = await manager.getPage()
        const discovered = await page.evaluate(async () => {
          type DiscoveredTool = { source: string; name: string; description: string; inputSchema?: unknown }
          const out: DiscoveredTool[] = []

          // 1. W3C / Chrome 146+ 原生 WebMCP (navigator.modelContext)
          const mc = (navigator as unknown as {
            modelContext?: {
              listTools?: () => Promise<Array<{ name: string; description?: string; inputSchema?: unknown }>> | Array<{ name: string; description?: string; inputSchema?: unknown }>
              tools?: Array<{ name: string; description?: string; inputSchema?: unknown }>
            }
          }).modelContext
          if (mc) {
            try {
              const list = typeof mc.listTools === 'function' ? await mc.listTools() : (mc.tools ?? [])
              for (const t of list) {
                out.push({ source: 'navigator.modelContext', name: t.name, description: t.description || '', inputSchema: t.inputSchema })
              }
            } catch { /* ignore */ }
          }

          // 2. 国产 OpenTiny / 社区 webmcp-sdk 挂载点 (window.__WEBMCP__)
          const winMcp = (window as unknown as {
            __WEBMCP__?: { listTools?: () => Array<{ name: string; description?: string; inputSchema?: unknown }> }
          }).__WEBMCP__
          if (winMcp && typeof winMcp.listTools === 'function') {
            try {
              for (const t of winMcp.listTools()) {
                out.push({ source: 'window.__WEBMCP__', name: t.name, description: t.description || '', inputSchema: t.inputSchema })
              }
            } catch { /* ignore */ }
          }

          // 3. 声明式 WebMCP HTML 表单 (<form toolname="..." tooldescription="...">)
          const forms = Array.from(document.querySelectorAll('form[toolname]'))
          for (const f of forms) {
            const name = f.getAttribute('toolname') || ''
            if (!name) continue
            const desc = f.getAttribute('tooldescription') || f.getAttribute('aria-label') || '声明式网页表单工具'
            const fields: Record<string, { type: string; description: string }> = {}
            for (const el of Array.from(f.querySelectorAll('input[name], select[name], textarea[name]'))) {
              const fn = el.getAttribute('name') || ''
              if (!fn) continue
              fields[fn] = {
                type: el.getAttribute('type') === 'number' ? 'number' : 'string',
                description: el.getAttribute('toolparamdescription') || el.getAttribute('placeholder') || fn,
              }
            }
            out.push({
              source: 'declarative-form',
              name,
              description: desc,
              inputSchema: { type: 'object', properties: fields },
            })
          }

          return { url: location.href, title: document.title, tools: out }
        })

        if (discovered.tools.length === 0) {
          return {
            toolCallId: toolCall.id,
            toolName: 'webmcp_bridge',
            content: `当前页面（${discovered.title || discovered.url}）暂未声明 WebMCP 工具契约，请使用常规 \`browser_get_content\` / \`browser_click\` / \`browser_screenshot\` 交互。`,
            success: true,
            displayType: 'text',
            metadata: discovered,
          }
        }

        const lines = [
          `## 🌐 发现 ${discovered.tools.length} 个 WebMCP 原生网页工具（${discovered.title || discovered.url}）`,
          '',
          ...discovered.tools.map((t) => `- **\`${t.name}\`** [${t.source}] — ${t.description || '(无描述)'}`),
          '',
          '可直接用 `webmcp_bridge(action="call", toolName="...", args={...})` 确定性调用，无需模拟点击。',
        ]
        return {
          toolCallId: toolCall.id,
          toolName: 'webmcp_bridge',
          content: lines.join('\n'),
          success: true,
          displayType: 'text',
          metadata: discovered,
        }
      }

      if (action === 'call') {
        const toolName = String(toolCall.arguments.toolName || '').trim()
        const args = (toolCall.arguments.args as Record<string, unknown>) || {}
        if (!toolName) return this.error(toolCall.id, 'call 操作需要 toolName 参数')

        const page = await manager.getPage()
        const res = await page.evaluate(
          async ({ name, payload }: { name: string; payload: Record<string, unknown> }) => {
            const mc = (navigator as unknown as {
              modelContext?: {
                callTool?: (n: string, a: Record<string, unknown>) => Promise<unknown>
                executeTool?: (n: string, a: Record<string, unknown>) => Promise<unknown>
              }
            }).modelContext
            if (mc && typeof mc.callTool === 'function') {
              return { ok: true, source: 'navigator.modelContext', result: await mc.callTool(name, payload) }
            }
            if (mc && typeof mc.executeTool === 'function') {
              return { ok: true, source: 'navigator.modelContext', result: await mc.executeTool(name, payload) }
            }

            const winMcp = (window as unknown as {
              __WEBMCP__?: { callTool?: (n: string, a: Record<string, unknown>) => Promise<unknown> }
            }).__WEBMCP__
            if (winMcp && typeof winMcp.callTool === 'function') {
              return { ok: true, source: 'window.__WEBMCP__', result: await winMcp.callTool(name, payload) }
            }

            const form = document.querySelector(`form[toolname="${CSS.escape(name)}"]`) as HTMLFormElement | null
            if (form) {
              for (const [k, v] of Object.entries(payload)) {
                const input = form.querySelector(`[name="${CSS.escape(k)}"]`) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null
                if (input) {
                  input.value = String(v ?? '')
                  input.dispatchEvent(new Event('input', { bubbles: true }))
                  input.dispatchEvent(new Event('change', { bubbles: true }))
                }
              }
              form.requestSubmit()
              return { ok: true, source: 'declarative-form', result: `已填充并提交表单 ${name}` }
            }

            return { ok: false, error: `页面未找到名为 ${name} 的 WebMCP 工具` }
          },
          { name: toolName, payload: args }
        )

        if (!res.ok) return this.error(toolCall.id, res.error || 'WebMCP 调用失败')
        return {
          toolCallId: toolCall.id,
          toolName: 'webmcp_bridge',
          content: `## ⚡ WebMCP 工具执行成功：\`${toolName}\` (${res.source})\n\n\`\`\`json\n${JSON.stringify(res.result, null, 2).slice(0, 10_000)}\n\`\`\``,
          success: true,
          displayType: 'code',
          metadata: { toolName, source: res.source },
        }
      }

      return this.error(toolCall.id, `未知操作: ${action}`)
    } catch (e) {
      return this.error(toolCall.id, `WebBridge/WebMCP 执行失败：${(e as Error).message}`)
    }
  }

  private error(toolCallId: string, msg: string): ToolResult {
    return { toolCallId, toolName: 'webmcp_bridge', content: '', success: false, error: msg }
  }
}
