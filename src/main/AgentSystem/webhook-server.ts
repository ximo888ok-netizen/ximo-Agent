/**
 * webhook-server — 本地 Agent 系统安全 HTTP Webhook 服务
 *
 * 独立于 AgentSystemStore，保持单文件职责纯粹：
 * - 监听 127.0.0.1:17888 POST /fire
 * - 强制 Content-Type: application/json + Bearer Token 常量时间校验（防跨站 CSRF / 本地未授权触发）
 */

import * as http from 'http'
import { ensureWebhookToken, rotateWebhookToken, verifyWebhookRequest } from './webhook-auth'
import type { AgentComputerUseMode, AgentExecutionTarget, AgentMode } from '@shared/agent-definition'

export const WEBHOOK_PORT = 17888

export interface WebhookDispatchDraft {
  agentId?: string
  task: string
  mode?: AgentMode
  workspacePath?: string
  executionTarget?: AgentExecutionTarget
  computerUseMode?: AgentComputerUseMode
  source: { scheduleId: string; scheduleName: string }
}

export class AgentWebhookServer {
  private server: http.Server | null = null

  constructor(
    private readonly onDispatch: (draft: WebhookDispatchDraft) => Promise<{ success: boolean; [k: string]: unknown }>,
    private readonly onApprove?: (instanceId: string, reqId: string, allow: boolean) => { success: boolean },
  ) {}

  start(): void {
    if (this.server) return
    void ensureWebhookToken()
    try {
      const server = http.createServer((req, res) => { void this.handleRequest(req, res) })
      server.on('error', (e) => console.warn('[AgentSystem] Webhook 端口被占用，触发端点未启用:', (e as Error).message))
      server.listen(WEBHOOK_PORT, '127.0.0.1', () => {
        console.log(`[AgentSystem] Webhook 就绪（Bearer 鉴权）: http://127.0.0.1:${WEBHOOK_PORT}/fire`)
      })
      this.server = server
    } catch (e) {
      console.warn('[AgentSystem] Webhook 启动失败:', (e as Error).message)
    }
  }

  async getInfo(): Promise<{ url: string; token: string; running: boolean }> {
    const token = await ensureWebhookToken()
    return {
      url: `http://127.0.0.1:${WEBHOOK_PORT}/fire`,
      token,
      running: this.server !== null,
    }
  }

  async rotate(): Promise<{ url: string; token: string }> {
    const token = await rotateWebhookToken()
    return { url: `http://127.0.0.1:${WEBHOOK_PORT}/fire`, token }
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    res.setHeader('Content-Type', 'application/json')
    const pathname = req.url?.split('?')[0]

    // 1. 标准 A2A (Agent-to-Agent Protocol) Agent Card 清单端点
    if (req.method === 'GET' && pathname === '/.well-known/agent.json') {
      res.writeHead(200).end(JSON.stringify({
        name: 'XimoAgent',
        description: 'DeepSeek-V4.1 驱动的 Windows 全能本地桌面 Agent（办公 / 编程 / 设计三模式 · PTC · WebMCP · Worktree · 持续自治）',
        version: '1.5.2',
        url: `http://127.0.0.1:${WEBHOOK_PORT}`,
        protocols: ['mcp', 'webmcp', 'a2a', 'ptc'],
        capabilities: {
          streaming: true,
          persistentMode: true,
          computerUse: true,
          worktreeIsolation: true,
          modes: ['office', 'coding', 'design'],
        },
        endpoints: {
          dispatch: `http://127.0.0.1:${WEBHOOK_PORT}/fire`,
          approve: `http://127.0.0.1:${WEBHOOK_PORT}/im/approve`,
          imInbound: [
            `http://127.0.0.1:${WEBHOOK_PORT}/im/feishu`,
            `http://127.0.0.1:${WEBHOOK_PORT}/im/dingtalk`,
            `http://127.0.0.1:${WEBHOOK_PORT}/im/wecom`,
          ],
        },
      }))
      return
    }

    const ALLOWED_POST = new Set(['/fire', '/im/approve', '/im/feishu', '/im/dingtalk', '/im/wecom'])
    if (req.method !== 'POST' || !pathname || !ALLOWED_POST.has(pathname)) {
      res.writeHead(404).end(JSON.stringify({
        success: false,
        message: '支持 GET /.well-known/agent.json 以及 POST /fire、/im/approve、/im/feishu、/im/dingtalk、/im/wecom',
      }))
      return
    }

    // 读取请求体（飞书 url_verification 挑战需在读取 JSON 后直接响应，其余端点强制校验 Bearer Token）
    let body = ''
    req.on('data', (c: Buffer) => {
      body += c.toString('utf8')
      if (body.length > 1_000_000) req.destroy()
    })
    req.on('end', () => {
      void (async () => {
        try {
          const parsed = JSON.parse(body || '{}') as Record<string, unknown>

          // 飞书事件订阅首次配置 URL 验证挑战
          if (pathname === '/im/feishu' && parsed.type === 'url_verification' && typeof parsed.challenge === 'string') {
            res.writeHead(200).end(JSON.stringify({ challenge: parsed.challenge }))
            return
          }

          const token = await ensureWebhookToken()
          const auth = verifyWebhookRequest(req.headers, token)
          if (!auth.ok) {
            res.writeHead(auth.status).end(JSON.stringify({ success: false, message: auth.message }))
            return
          }

          if (pathname === '/im/approve') {
            const p = parsed as { instanceId?: string; reqId?: string; allow?: boolean }
            if (!p.instanceId || !p.reqId || typeof p.allow !== 'boolean') {
              res.writeHead(400).end(JSON.stringify({ success: false, message: 'instanceId、reqId、allow 必填' }))
              return
            }
            const r = this.onApprove?.(p.instanceId, p.reqId, p.allow) ?? { success: false }
            res.writeHead(r.success ? 200 : 404).end(JSON.stringify(r))
            return
          }

          // 国产 IM 双向远程指令入口（飞书 / 钉钉 / 企业微信）
          if (pathname === '/im/feishu' || pathname === '/im/dingtalk' || pathname === '/im/wecom') {
            const rawText = extractImInboundText(pathname, parsed)
            if (!rawText) {
              res.writeHead(200).end(JSON.stringify({ success: true, ignored: true, message: '未解析到文本指令' }))
              return
            }
            // 支持手机快捷审批指令：例如 "同意 ins_xxx req_yyy" 或 "拒绝 ins_xxx req_yyy"
            const approveMatch = rawText.match(/^(同意|批准|放行|拒绝|取消)\s+(\S+)\s+(\S+)$/)
            if (approveMatch) {
              const allow = /^(同意|批准|放行)$/.test(approveMatch[1])
              const r = this.onApprove?.(approveMatch[2], approveMatch[3], allow) ?? { success: false }
              res.writeHead(200).end(JSON.stringify({ ...r, action: allow ? 'approved' : 'denied' }))
              return
            }
            const platformLabel = pathname === '/im/feishu' ? '飞书远程' : pathname === '/im/dingtalk' ? '钉钉远程' : '企微远程'
            const result = await this.onDispatch({
              task: rawText.slice(0, 4000),
              source: { scheduleId: `im-${pathname.slice(4)}`, scheduleName: platformLabel },
            })
            res.writeHead(result.success ? 200 : 400).end(JSON.stringify(result))
            return
          }

          const payload = parsed as Partial<WebhookDispatchDraft>
          if (!payload.task?.trim()) {
            res.writeHead(400).end(JSON.stringify({ success: false, message: 'task 必填' }))
            return
          }
          const result = await this.onDispatch({
            agentId: payload.agentId,
            task: String(payload.task).slice(0, 4000),
            mode: payload.mode,
            workspacePath: payload.workspacePath,
            executionTarget: payload.executionTarget,
            computerUseMode: payload.computerUseMode,
            source: { scheduleId: 'webhook', scheduleName: 'Webhook' },
          })
          res.writeHead(result.success ? 200 : 400).end(JSON.stringify(result))
        } catch {
          res.writeHead(400).end(JSON.stringify({ success: false, message: '无效 JSON' }))
        }
      })()
    })
  }
}

/** 解析飞书 / 钉钉 / 企业微信机器人回调中的纯文本指令（自动剥离 @机器人 前缀） */
function extractImInboundText(pathname: string, body: Record<string, unknown>): string {
  let text = ''
  if (pathname === '/im/feishu') {
    const evt = body.event as { message?: { content?: string } } | undefined
    const rawContent = evt?.message?.content
    if (typeof rawContent === 'string') {
      try {
        const inner = JSON.parse(rawContent) as { text?: string }
        text = inner.text || ''
      } catch {
        text = rawContent
      }
    }
  } else if (pathname === '/im/dingtalk') {
    const t = body.text as { content?: string } | undefined
    text = t?.content || (typeof body.content === 'string' ? body.content : '')
  } else if (pathname === '/im/wecom') {
    const t = body.text as { content?: string } | undefined
    text = t?.content || (typeof body.Content === 'string' ? body.Content : '')
  }
  return text.replace(/@_user_\d+\s*/g, '').replace(/^@\S+\s+/, '').trim()
}
