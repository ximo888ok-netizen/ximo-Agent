/**
 * im-bridge — 国产 IM（飞书 / 钉钉 / 企业微信）远程审批与任务回报桥接
 *
 * 解决用户离开电脑时无法响应后台 Agent 高危审批与获知结果的问题：
 * - 飞书：支持自定义机器人 Webhook + HMAC-SHA256 签名 + 富交互卡片
 * - 钉钉：支持自定义机器人 Webhook + 加签（timestamp & sign）+ Markdown 消息
 * - 企业微信：支持群机器人 Webhook + Markdown 消息
 * - 配合本地 /im/approve 回调端点，实现手机端远程审批放行或拒绝
 */

import { createHmac } from 'crypto'
import { loadSettings } from '../store'
import type { AgentInstance, PendingInstanceApproval } from '@shared/agent-definition'

export type ImPlatform = 'feishu' | 'dingtalk' | 'wecom'

export interface ImBridgeConfig {
  enabled: boolean
  platform: ImPlatform
  webhookUrl: string
  /** 可选加签密钥（飞书 / 钉钉机器人安全设置） */
  secret?: string
}

/** 生成飞书自定义机器人签名 */
export function buildFeishuSign(timestampSec: string, secret: string): string {
  const stringToSign = `${timestampSec}\n${secret}`
  return createHmac('sha256', stringToSign).digest('base64')
}

/** 生成钉钉自定义机器人加签 URL */
export function buildDingtalkSignedUrl(webhookUrl: string, timestampMs: number, secret: string): string {
  const stringToSign = `${timestampMs}\n${secret}`
  const sign = encodeURIComponent(createHmac('sha256', secret).update(stringToSign).digest('base64'))
  const sep = webhookUrl.includes('?') ? '&' : '?'
  return `${webhookUrl}${sep}timestamp=${timestampMs}&sign=${sign}`
}

/** 构造各平台消息体 */
export function buildImPayload(
  cfg: ImBridgeConfig,
  title: string,
  markdownLines: string[],
  level: 'info' | 'warn' | 'success' | 'error' = 'info',
): { url: string; body: Record<string, unknown> } {
  const mdText = markdownLines.join('\n')

  if (cfg.platform === 'feishu') {
    const template = level === 'warn' ? 'orange' : level === 'error' ? 'red' : level === 'success' ? 'green' : 'blue'
    const ts = String(Math.floor(Date.now() / 1000))
    const body: Record<string, unknown> = {
      msg_type: 'interactive',
      card: {
        header: { title: { tag: 'plain_text', content: title }, template },
        elements: [{ tag: 'markdown', content: mdText }],
      },
      ...(cfg.secret ? { timestamp: ts, sign: buildFeishuSign(ts, cfg.secret) } : {}),
    }
    return { url: cfg.webhookUrl, body }
  }

  if (cfg.platform === 'dingtalk') {
    const url = cfg.secret
      ? buildDingtalkSignedUrl(cfg.webhookUrl, Date.now(), cfg.secret)
      : cfg.webhookUrl
    return {
      url,
      body: {
        msgtype: 'markdown',
        markdown: { title, text: `### ${title}\n\n${mdText}` },
      },
    }
  }

  // wecom (企业微信)
  return {
    url: cfg.webhookUrl,
    body: {
      msgtype: 'markdown',
      markdown: { content: `### ${title}\n${mdText}` },
    },
  }
}

async function sendImMessage(
  cfg: ImBridgeConfig,
  title: string,
  lines: string[],
  level: 'info' | 'warn' | 'success' | 'error' = 'info',
): Promise<{ ok: boolean; error?: string }> {
  if (!cfg.webhookUrl?.trim()) return { ok: false, error: 'Webhook URL 为空' }
  const { url, body } = buildImPayload(cfg, title, lines, level)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 10_000)
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}` }
    const data = (await resp.json().catch(() => ({}))) as { errcode?: number; code?: number; errmsg?: string; msg?: string }
    const code = data.errcode ?? data.code ?? 0
    if (code !== 0) return { ok: false, error: data.errmsg || data.msg || `平台返回错误码 ${code}` }
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  } finally {
    clearTimeout(timer)
  }
}

async function loadImConfig(): Promise<ImBridgeConfig | null> {
  try {
    const s = await loadSettings()
    const cfg = s.imBridge
    if (!cfg || !cfg.enabled || !cfg.webhookUrl?.trim()) return null
    return cfg
  } catch {
    return null
  }
}

/** 推送后台 Agent 高危审批请求至用户手机 IM */
export async function pushImApprovalNotice(
  instance: AgentInstance,
  approval: PendingInstanceApproval,
): Promise<void> {
  const cfg = await loadImConfig()
  if (!cfg) return
  await sendImMessage(
    cfg,
    `🔐 Ximo Agent 请求审批 · ${instance.agentName}`,
    [
      `- **实例 ID**: \`${instance.id}\``,
      `- **任务**: ${instance.task.slice(0, 80)}`,
      `- **敏感工具**: \`${approval.tool}\``,
      `- **操作摘要**: ${approval.summary.slice(0, 200)}`,
      `- **远程放行端点**: \`POST http://127.0.0.1:17888/im/approve\` (\`{"instanceId":"${instance.id}","reqId":"${approval.reqId}","allow":true}\`)`,
      '> 若 120 秒内未响应，系统将出于安全自动拒绝。',
    ],
    'warn',
  ).catch(() => {})
}

/** 推送后台 Agent 任务完成/异常摘要至用户手机 IM */
export async function pushImCompletionNotice(instance: AgentInstance): Promise<void> {
  const cfg = await loadImConfig()
  if (!cfg) return
  const ok = instance.status === 'completed'
  const lines = [
    `- **执行角色**: ${instance.agentName}`,
    `- **任务**: ${instance.task.slice(0, 80)}`,
    `- **状态**: ${ok ? '已完成' : '执行失败'}`,
    ...(instance.tokens?.total ? [`- **Token 消耗**: ${instance.tokens.total.toLocaleString()}`] : []),
    ...(instance.worktree ? [`- **代码沙箱分支**: \`${instance.worktree.branchName}\`（变更 ${instance.worktree.changedFiles ?? 0} 个文件）`] : []),
    `- **结果摘要**: ${(ok ? instance.resultPreview : instance.error || '未知错误')?.slice(0, 260) ?? '—'}`,
  ]
  await sendImMessage(
    cfg,
    `${ok ? '✅' : '⚠️'} Ximo Agent ${ok ? '任务完成' : '任务异常'} · ${instance.agentName}`,
    lines,
    ok ? 'success' : 'error',
  ).catch(() => {})
}

/** 测试 IM 机器人连通性 */
export async function testImBridge(cfg: ImBridgeConfig): Promise<{ ok: boolean; error?: string }> {
  return sendImMessage(
    cfg,
    '🤖 Ximo-Agent IM 桥接连通测试',
    [
      '已成功连接到你的 Ximo-Agent 桌面工作台。',
      '后台 Agent 高危审批请求与长任务完成汇报将实时推送至此频道。',
    ],
    'info',
  )
}
