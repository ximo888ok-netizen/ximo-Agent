/**
 * 官方 DeepSeek 原生辅助信息 — latest_reminder 与安装级稳定匿名 user_id。
 *
 * - latest_reminder 格式：<date>,<weekday>,<location>,<platform>,<language>
 *   平台传 Desktop；每轮随历史回传，不破坏前缀缓存。
 * - user_id：稳定、匿名、不可逆（sha256 截断），用于 KV 缓存隔离 / 内容安全隔离 / 调度隔离。
 *   严禁包含可识别个人隐私的原文。
 */

import { createHash } from 'crypto'
import * as os from 'os'
import { readFile } from 'fs/promises'
import { extname } from 'path'

const WEEKDAY_ZH = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六']

/** 生成官方 latest_reminder 内容（默认当前时间，便于测试注入日期） */
export function buildLatestReminder(date: Date = new Date()): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const ymd = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  const weekday = WEEKDAY_ZH[date.getDay()]
  // 格式：YYYY-MM-DD,星期X,,Desktop,中文（location 可空）
  return `${ymd},${weekday},,Desktop,中文`
}

let cachedInstallUserId: string | null = null

/**
 * 生成稳定匿名的安装级 user_id（进程内缓存）。
 * 基于操作系统主机名与用户名做 sha256 截断，不暴露任何明文隐私信息。
 */
export function getInstallUserId(): string {
  if (cachedInstallUserId) return cachedInstallUserId
  let user = ''
  try {
    user = os.userInfo().username
  } catch {
    user = process.env.USERNAME ?? process.env.USER ?? ''
  }
  const seed = `${os.hostname()}|${user}|${process.platform}|ximo-agent`
  cachedInstallUserId = createHash('sha256').update(seed).digest('hex').slice(0, 32)
  return cachedInstallUserId
}

/** 仅用于测试：清空 user_id 缓存 */
export function resetInstallUserIdCacheForTests(): void {
  cachedInstallUserId = null
}

/**
 * 将渲染层传来的本地图片路径/URL 解析为原生多模态 image_url 可用值。
 * - data:image/... 或 http(s) URL 原样透传
 * - 本地路径读取为 base64 data URL（最多 20 张，单张失败静默跳过）
 */
export async function resolveNativeImages(paths: string[]): Promise<string[]> {
  const out: string[] = []
  for (const raw of paths.slice(0, 20)) {
    const p = String(raw || '').trim()
    if (!p) continue
    if (/^data:image\//i.test(p) || /^https?:\/\//i.test(p)) {
      out.push(p)
      continue
    }
    try {
      const buf = await readFile(p)
      const ext = extname(p).toLowerCase()
      const mime = ext === '.png' ? 'image/png'
        : ext === '.gif' ? 'image/gif'
          : ext === '.webp' ? 'image/webp'
            : 'image/jpeg'
      out.push(`data:${mime};base64,${buf.toString('base64')}`)
    } catch {
      // 个别文件读取失败不影响其余图片
    }
  }
  return out
}
