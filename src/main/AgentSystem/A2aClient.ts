/**
 * A2aClient — 标准 2026 A2A (Agent-to-Agent Protocol) 外部 Agent 联邦发现与任务委派客户端
 *
 * 允许 Ximo-Agent 发现局域网/云端支持 A2A 协议的外部智能体（如另一台机器上的 Ximo、
 * 企业内部专有 Agent、云端研究 Agent），并将 DAG 协作步骤直接委派给它们执行。
 */

export interface A2aAgentCard {
  name: string
  description?: string
  version?: string
  url?: string
  protocols?: string[]
  capabilities?: Record<string, unknown>
  endpoints?: {
    dispatch?: string
    [k: string]: unknown
  }
}

/** 获取外部 Agent 的标准 /.well-known/agent.json 能力清单 */
export async function discoverA2aAgent(baseUrl: string, signal?: AbortSignal): Promise<{
  ok: boolean
  card?: A2aAgentCard
  error?: string
}> {
  const root = baseUrl.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(root)) {
    return { ok: false, error: 'A2A 地址必须以 http:// 或 https:// 开头' }
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true })

  try {
    const resp = await fetch(`${root}/.well-known/agent.json`, { signal: controller.signal })
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` }
    const card = (await resp.json()) as A2aAgentCard
    return { ok: true, card }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 向外部 A2A Agent 派发子任务：
 * - 自动兼容 Ximo `/fire` 协议与标准 A2A JSON-RPC `/tasks/send` 端点
 */
export async function dispatchA2aTask(
  endpoint: string,
  task: string,
  bearerToken?: string,
  signal?: AbortSignal
): Promise<{ ok: boolean; output: string; raw?: unknown; error?: string }> {
  const cleanUrl = endpoint.trim().replace(/\/+$/, '')
  if (!/^https?:\/\//i.test(cleanUrl)) {
    return { ok: false, output: '', error: '无效的 A2A endpoint URL' }
  }

  // 若只传了基础域名，先尝试探测 Agent Card 拿到 dispatch 端点
  let targetUrl = cleanUrl
  if (!/\/(fire|tasks\/send|a2a)$/i.test(cleanUrl)) {
    const discovered = await discoverA2aAgent(cleanUrl, signal)
    if (discovered.ok && discovered.card?.endpoints?.dispatch) {
      targetUrl = discovered.card.endpoints.dispatch
    } else {
      targetUrl = `${cleanUrl}/tasks/send`
    }
  }

  const isXimoFire = /\/fire$/i.test(targetUrl)
  const payload = isXimoFire
    ? { task, source: { scheduleId: 'a2a', scheduleName: 'A2A 联邦委派' } }
    : {
        jsonrpc: '2.0',
        id: `a2a-${Date.now()}`,
        method: 'tasks/send',
        params: {
          id: `task-${Date.now()}`,
          message: { role: 'user', parts: [{ type: 'text', text: task }] },
        },
      }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120_000)
  if (signal) signal.addEventListener('abort', () => controller.abort(), { once: true })

  try {
    const resp = await fetch(targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(bearerToken?.trim() ? { Authorization: `Bearer ${bearerToken.trim()}` } : {}),
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })
    const text = await resp.text()
    if (!resp.ok) {
      return { ok: false, output: '', error: `外部 A2A Agent 返回 HTTP ${resp.status}: ${text.slice(0, 300)}` }
    }
    let parsed: Record<string, unknown> = {}
    try { parsed = JSON.parse(text) as Record<string, unknown> } catch { /* keep raw text */ }

    // 兼容提取标准 A2A result.artifacts/status.message 或 Ximo /fire 响应
    const resultObj = parsed.result as Record<string, unknown> | undefined
    const output =
      (typeof parsed.output === 'string' && parsed.output) ||
      (typeof parsed.message === 'string' && parsed.message) ||
      (typeof resultObj?.output === 'string' && resultObj.output) ||
      (typeof (parsed.instance as { id?: string } | undefined)?.id === 'string'
        ? `已成功派发至远端 Ximo 实例 ${(parsed.instance as { id: string }).id}`
        : text.slice(0, 4000))

    return { ok: true, output, raw: parsed }
  } catch (e) {
    return { ok: false, output: '', error: `A2A 委派失败：${(e as Error).message}` }
  } finally {
    clearTimeout(timer)
  }
}
