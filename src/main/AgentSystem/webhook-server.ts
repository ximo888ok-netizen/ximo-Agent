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
    if (req.method !== 'POST' || (pathname !== '/fire' && pathname !== '/im/approve')) {
      res.writeHead(404).end(JSON.stringify({ success: false, message: '仅支持 POST /fire 与 POST /im/approve' }))
      return
    }

    const token = await ensureWebhookToken()
    const auth = verifyWebhookRequest(req.headers, token)
    if (!auth.ok) {
      res.writeHead(auth.status).end(JSON.stringify({ success: false, message: auth.message }))
      return
    }

    let body = ''
    req.on('data', (c: Buffer) => {
      body += c.toString('utf8')
      if (body.length > 1_000_000) req.destroy()
    })
    req.on('end', () => {
      void (async () => {
        try {
          if (pathname === '/im/approve') {
            const p = JSON.parse(body || '{}') as { instanceId?: string; reqId?: string; allow?: boolean }
            if (!p.instanceId || !p.reqId || typeof p.allow !== 'boolean') {
              res.writeHead(400).end(JSON.stringify({ success: false, message: 'instanceId、reqId、allow 必填' }))
              return
            }
            const r = this.onApprove?.(p.instanceId, p.reqId, p.allow) ?? { success: false }
            res.writeHead(r.success ? 200 : 404).end(JSON.stringify(r))
            return
          }

          const payload = JSON.parse(body || '{}') as Partial<WebhookDispatchDraft>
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
