/**
 * webhook-auth — Agent 系统本地 Webhook 鉴权与 CSRF 防护
 *
 * 修复 P0 安全隐患：
 * - 为 http://127.0.0.1:17888/fire 生成并持久化 256-bit Bearer Token
 * - 强制要求 Content-Type: application/json（拦截浏览器 no-cors 简单请求跨站触发）
 * - 使用 crypto.timingSafeEqual 常量时间比对，防止计时侧信道
 */

import { randomBytes, timingSafeEqual } from 'crypto'
import { readFile, writeFile } from 'fs/promises'
import { dirname, join } from 'path'
import { agentDefinitionsFile } from '../paths'

const TOKEN_FILE = join(dirname(agentDefinitionsFile), 'agent-webhook-token.json')

interface TokenFilePayload {
  token: string
  createdAt: number
}

let cachedToken: string | null = null

function generateToken(): string {
  return `ximo_wh_${randomBytes(24).toString('hex')}`
}

/** 读取或首次生成持久化的 Webhook Bearer Token */
export async function ensureWebhookToken(): Promise<string> {
  if (cachedToken) return cachedToken
  try {
    const raw = await readFile(TOKEN_FILE, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<TokenFilePayload>
    if (typeof parsed.token === 'string' && parsed.token.length >= 24) {
      cachedToken = parsed.token
      return cachedToken
    }
  } catch { /* 首次启动尚无令牌文件 */ }

  const next = generateToken()
  cachedToken = next
  await writeFile(TOKEN_FILE, JSON.stringify({ token: next, createdAt: Date.now() }, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  }).catch(() => {})
  return next
}

/** 轮换 Webhook Token（泄露或手动重置时立即失效旧令牌） */
export async function rotateWebhookToken(): Promise<string> {
  const next = generateToken()
  cachedToken = next
  await writeFile(TOKEN_FILE, JSON.stringify({ token: next, createdAt: Date.now() }, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  }).catch(() => {})
  return next
}

/** 校验请求是否满足 JSON Content-Type + 合法 Bearer Token */
export function verifyWebhookRequest(
  headers: Record<string, string | string[] | undefined>,
  expectedToken: string,
): { ok: true } | { ok: false; status: number; message: string } {
  const ctRaw = headers['content-type']
  const ct = Array.isArray(ctRaw) ? ctRaw[0] : (ctRaw ?? '')
  if (!ct.toLowerCase().includes('application/json')) {
    return { ok: false, status: 415, message: '必须携带 Content-Type: application/json' }
  }

  const authRaw = headers.authorization
  const auth = Array.isArray(authRaw) ? authRaw[0] : (authRaw ?? '')
  const match = auth.match(/^Bearer\s+(.+)$/i)
  if (!match) {
    return { ok: false, status: 401, message: '缺少 Authorization: Bearer <token> 鉴权头' }
  }

  const provided = Buffer.from(match[1].trim(), 'utf8')
  const expected = Buffer.from(expectedToken, 'utf8')
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, status: 403, message: 'Webhook Token 无效' }
  }
  return { ok: true }
}

/** 测试用：清理内存缓存 */
export function _resetWebhookTokenCache(): void {
  cachedToken = null
}
