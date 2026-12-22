/**
 * MCP 2.0 Streamable HTTP 传输层（2025-03-26 / 2026 协议兼容）
 *
 * 特性：
 * - 单端点 POST 发送 JSON-RPC 请求/通知
 * - 自动维护 `Mcp-Session-Id` 会话头，断开时发送 DELETE 优雅释放会话
 * - 统一兼容 `application/json` 与 `text/event-stream` (SSE) 两种响应格式
 */

export interface JsonRpcMessage {
  jsonrpc: '2.0'
  id?: number
  method?: string
  params?: Record<string, unknown>
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

/** 从 SSE 文本流中提取 JSON-RPC 响应对象 */
export function parseSseJsonRpc(sseText: string, expectedId?: number): JsonRpcMessage | null {
  const events = sseText.split(/\r?\n\r?\n/)
  let fallback: JsonRpcMessage | null = null

  for (const block of events) {
    const dataLines = block
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
    if (dataLines.length === 0) continue

    const payload = dataLines.join('\n').trim()
    if (!payload || payload === '[DONE]') continue
    try {
      const parsed = JSON.parse(payload) as JsonRpcMessage
      if (expectedId !== undefined && parsed.id === expectedId) return parsed
      if (!fallback && (parsed.result !== undefined || parsed.error !== undefined)) {
        fallback = parsed
      }
    } catch { /* 忽略非 JSON 事件 */ }
  }
  return fallback
}

export class McpStreamableHttpTransport {
  private url: string
  private customHeaders: Record<string, string>
  private timeoutMs: number
  private sessionId: string | null = null

  constructor(url: string, headers?: Record<string, string>, timeoutMs = 30000) {
    this.url = url
    this.customHeaders = headers ?? {}
    this.timeoutMs = timeoutMs
  }

  get currentSessionId(): string | null {
    return this.sessionId
  }

  async send(msg: JsonRpcMessage): Promise<unknown> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.timeoutMs)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...this.customHeaders,
    }
    if (this.sessionId) {
      headers['Mcp-Session-Id'] = this.sessionId
    }

    try {
      const resp = await fetch(this.url, {
        method: 'POST',
        headers,
        body: JSON.stringify(msg),
        signal: controller.signal,
      })

      const newSessionId = resp.headers.get('mcp-session-id') ?? resp.headers.get('Mcp-Session-Id')
      if (newSessionId) this.sessionId = newSessionId

      if (!resp.ok) {
        throw new Error(`MCP Streamable HTTP 请求失败: ${resp.status} ${resp.statusText}`)
      }

      // 通知类消息（无 id）或 202 Accepted 无需解析正文
      if (msg.id === undefined || resp.status === 202 || resp.status === 204) {
        return null
      }

      const contentType = (resp.headers.get('content-type') || '').toLowerCase()
      let rpc: JsonRpcMessage | null = null

      if (contentType.includes('text/event-stream')) {
        const text = await resp.text()
        rpc = parseSseJsonRpc(text, msg.id)
      } else {
        const text = await resp.text()
        if (!text.trim()) return null
        rpc = JSON.parse(text) as JsonRpcMessage
      }

      if (!rpc) {
        throw new Error('MCP Streamable HTTP 响应为空或未包含有效 JSON-RPC 消息')
      }
      if (rpc.error) {
        throw new Error(rpc.error.message || `MCP 错误 (code=${rpc.error.code})`)
      }
      return rpc.result
    } finally {
      clearTimeout(timer)
    }
  }

  async close(): Promise<void> {
    if (!this.sessionId) return
    const sid = this.sessionId
    this.sessionId = null
    try {
      await fetch(this.url, {
        method: 'DELETE',
        headers: {
          'Mcp-Session-Id': sid,
          ...this.customHeaders,
        },
      })
    } catch { /* 服务端可能不支持显式 DELETE 会话关闭，忽略 */ }
  }
}
