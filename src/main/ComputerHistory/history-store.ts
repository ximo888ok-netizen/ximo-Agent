/**
 * history-store — 电脑历史记录核心引擎（持久化 + 定时采集 + 智能摘要 + 上下文注入）
 */

import { join } from 'path'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { BrowserWindow } from 'electron'
import { DATA_DIR } from '@main/paths'
import { loadSettings, saveSettings } from '@main/store'
import { resolveActiveProvider } from '@main/deepseek/provider'
import { DS_MODEL_FLASH } from '@shared/models'
import {
  DEFAULT_COMPUTER_HISTORY_CONFIG,
  type ComputerHistoryConfig,
  type ComputerHistoryEntry,
  type ComputerHistoryState,
  type HistoryClearRange,
  type ObservedAppInfo,
} from '@shared/types'
import { isObservationAllowed, observeScreenActivity, type ScreenObservation } from './screen-observer'

const HISTORY_FILE = join(DATA_DIR, 'computer-history.json')
const MAX_ENTRIES = 240
const MAX_OBSERVED_APPS = 60

interface PersistedHistoryData {
  entries: ComputerHistoryEntry[]
  observedApps: ObservedAppInfo[]
}

function genEntryId(): string {
  return `ch_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

/** 根据前台窗口与大纲生成精简中文摘要（有 API Key 用 V4.1-Flash，离线/无 Key 自动确定性降级） */
async function summarizeObservation(obs: ScreenObservation): Promise<{ title: string; summary: string }> {
  const fallbackTitle = obs.windowTitle.slice(0, 36) || obs.appName
  const fallbackSummary = obs.outline
    ? `你在 ${obs.appName} 中查看或处理「${obs.windowTitle.slice(0, 60)}」。画面要点：${obs.outline.replace(/\s+/g, ' ').slice(0, 120)}`
    : `你在 ${obs.appName} 中操作「${obs.windowTitle.slice(0, 80)}」${obs.domain ? `（${obs.domain}）` : ''}。`

  try {
    const settings = await loadSettings()
    const provider = resolveActiveProvider(settings)
    if (!provider.apiKey?.trim()) return { title: fallbackTitle, summary: fallbackSummary }

    const customCfg = !provider.isDeepSeek ? (settings.providers ?? []).find((p) => p.id === provider.id) : undefined
    const model = provider.isDeepSeek
      ? DS_MODEL_FLASH
      : (customCfg?.models?.includes(settings.model) ? settings.model : customCfg?.models?.[0] || settings.model)
    const resp = await fetch(`${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${provider.apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 180,
        messages: [
          {
            role: 'system',
            content:
              '你是桌面活动记录摘要助手。根据窗口信息输出严格 JSON：{"title":"简短活动标题(<=22字)","summary":"第二人称中文活动总结(1-2句,<=95字)"}，只输出 JSON，不要解释。',
          },
          {
            role: 'user',
            content: `应用：${obs.appName}\n窗口标题：${obs.windowTitle}${obs.domain ? `\n域名：${obs.domain}` : ''}${obs.outline ? `\n画面文本大纲：\n${obs.outline.slice(0, 900)}` : ''}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(12_000),
    })
    if (!resp.ok) return { title: fallbackTitle, summary: fallbackSummary }
    const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> }
    const raw = json.choices?.[0]?.message?.content ?? ''
    const match = raw.match(/\{[\s\S]*\}/)
    if (!match) return { title: fallbackTitle, summary: fallbackSummary }
    const parsed = JSON.parse(match[0]) as { title?: string; summary?: string }
    return {
      title: (parsed.title || fallbackTitle).trim().slice(0, 48),
      summary: (parsed.summary || fallbackSummary).trim().slice(0, 220),
    }
  } catch {
    return { title: fallbackTitle, summary: fallbackSummary }
  }
}

class ComputerHistoryStoreImpl {
  private config: ComputerHistoryConfig = { ...DEFAULT_COMPUTER_HISTORY_CONFIG }
  private entries: ComputerHistoryEntry[] = []
  private observedApps: ObservedAppInfo[] = []
  private loaded = false
  private capturing = false
  private lastCaptureAt = 0
  private lastSignature = ''
  private timer: NodeJS.Timeout | null = null

  private broadcast(): void {
    const snapshot = this.getSnapshot()
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('computer-history:updated', snapshot)
      }
    }
  }

  dispose(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return
    this.loaded = true
    try {
      const settings = await loadSettings()
      if (settings.computerHistory) {
        this.config = { ...DEFAULT_COMPUTER_HISTORY_CONFIG, ...settings.computerHistory }
      }
    } catch { /* 使用默认配置 */ }

    try {
      const raw = await readFile(HISTORY_FILE, 'utf-8')
      const parsed = JSON.parse(raw) as Partial<PersistedHistoryData>
      this.entries = Array.isArray(parsed.entries) ? parsed.entries : []
      this.observedApps = Array.isArray(parsed.observedApps) ? parsed.observedApps : []
    } catch {
      this.entries = []
      this.observedApps = []
    }
  }

  private async persistData(): Promise<void> {
    await mkdir(DATA_DIR, { recursive: true })
    const payload: PersistedHistoryData = {
      entries: this.entries.slice(0, MAX_ENTRIES),
      observedApps: this.observedApps.slice(0, MAX_OBSERVED_APPS),
    }
    await writeFile(HISTORY_FILE, JSON.stringify(payload, null, 2), 'utf-8')
  }

  private syncTimer(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
    if (this.config.enabled && !this.config.paused) {
      const intervalMs = Math.max(20, this.config.captureIntervalSec ?? 60) * 1000
      this.timer = setInterval(() => {
        void this.captureOnce(false)
      }, intervalMs)
    }
  }

  async init(): Promise<void> {
    await this.ensureLoaded()
    this.syncTimer()
  }

  getSnapshot(): ComputerHistoryState {
    return {
      config: { ...this.config },
      entries: [...this.entries],
      observedApps: [...this.observedApps],
      capturing: this.capturing,
      lastCaptureAt: this.lastCaptureAt,
    }
  }

  async getState(): Promise<ComputerHistoryState> {
    await this.ensureLoaded()
    return this.getSnapshot()
  }

  async updateConfig(patch: Partial<ComputerHistoryConfig>): Promise<ComputerHistoryState> {
    await this.ensureLoaded()
    this.config = { ...this.config, ...patch }
    const settings = await loadSettings()
    await saveSettings({ ...settings, computerHistory: this.config })
    this.syncTimer()
    this.broadcast()
    // 刚打开录制时立即轻量采一条（非阻塞），让用户马上看到效果
    if (patch.enabled === true && !this.config.paused) {
      void this.captureOnce(true)
    }
    return this.getSnapshot()
  }

  async togglePause(): Promise<ComputerHistoryState> {
    await this.ensureLoaded()
    return this.updateConfig({ paused: !this.config.paused })
  }

  /** 记录一次真实观测（供测试或手工触发直通注入） */
  async recordObservation(obs: ScreenObservation, force = false): Promise<ComputerHistoryEntry | null> {
    await this.ensureLoaded()
    const now = Date.now()
    // 始终更新真实出现过的应用列表（便于权限面板勾选）
    for (const w of [{ name: obs.appName, title: obs.windowTitle }, ...obs.openApps]) {
      if (!w.name) continue
      const idx = this.observedApps.findIndex((a) => a.name.toLowerCase() === w.name.toLowerCase())
      const info: ObservedAppInfo = { name: w.name, lastWindowTitle: w.title.slice(0, 80), lastSeenAt: now }
      if (idx >= 0) this.observedApps[idx] = info
      else this.observedApps.unshift(info)
    }
    this.observedApps = this.observedApps.slice(0, MAX_OBSERVED_APPS)

    if (!isObservationAllowed(obs, this.config)) {
      await this.persistData()
      this.broadcast()
      return null
    }

    const sig = `${obs.appName.toLowerCase()}::${obs.windowTitle.slice(0, 60).toLowerCase()}`
    if (!force && sig === this.lastSignature && this.entries[0] && now - this.entries[0].timestamp < 10 * 60_000) {
      return null
    }

    const { title, summary } = await summarizeObservation(obs)
    const entry: ComputerHistoryEntry = {
      id: genEntryId(),
      timestamp: now,
      title,
      summary,
      appName: obs.appName,
      windowTitle: obs.windowTitle,
      domain: obs.domain,
    }
    this.entries.unshift(entry)
    this.entries = this.entries.slice(0, MAX_ENTRIES)
    this.lastSignature = sig
    this.lastCaptureAt = now
    await this.persistData()
    this.broadcast()
    return entry
  }

  async captureOnce(force = true): Promise<{ entry: ComputerHistoryEntry | null; state: ComputerHistoryState }> {
    await this.ensureLoaded()
    if (this.capturing) return { entry: null, state: this.getSnapshot() }
    this.capturing = true
    this.broadcast()
    try {
      const obs = await observeScreenActivity()
      if (!obs) return { entry: null, state: this.getSnapshot() }
      const entry = await this.recordObservation(obs, force)
      return { entry, state: this.getSnapshot() }
    } finally {
      this.capturing = false
      this.broadcast()
    }
  }

  async clearHistory(range: HistoryClearRange): Promise<ComputerHistoryState> {
    await this.ensureLoaded()
    const now = Date.now()
    if (range === 'all') {
      this.entries = []
    } else if (range === '1h') {
      const cutoff = now - 3_600_000
      this.entries = this.entries.filter((e) => e.timestamp < cutoff)
    } else if (range === 'today') {
      const startOfDay = new Date()
      startOfDay.setHours(0, 0, 0, 0)
      const cutoff = startOfDay.getTime()
      this.entries = this.entries.filter((e) => e.timestamp < cutoff)
    }
    this.lastSignature = ''
    await this.persistData()
    this.broadcast()
    return this.getSnapshot()
  }

  async deleteEntry(id: string): Promise<ComputerHistoryState> {
    await this.ensureLoaded()
    this.entries = this.entries.filter((e) => e.id !== id)
    await this.persistData()
    this.broadcast()
    return this.getSnapshot()
  }

  /** 为对话系统提示词生成最近电脑活动上下文（仅在开启且未暂停时注入） */
  async buildChatContext(limit = 5): Promise<string> {
    await this.ensureLoaded()
    if (!this.config.enabled || this.config.paused || this.entries.length === 0) return ''
    const twoHoursAgo = Date.now() - 2 * 3_600_000
    const recent = this.entries.filter((e) => e.timestamp >= twoHoursAgo).slice(0, limit)
    if (recent.length === 0) return ''

    const lines = recent.map((e) => {
      const t = new Date(e.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
      return `- [${t}] ${e.title}（${e.appName}）：${e.summary}`
    })
    return `## 电脑历史记录（用户近期屏幕活动上下文）\n以下为用户最近 2 小时的屏幕活动摘要，仅在相关时用于理解上下文：\n${lines.join('\n')}`
  }

  /** 为「询问计算机历史」生成预填提问词 */
  async buildAskPrompt(entryId?: string): Promise<string> {
    await this.ensureLoaded()
    if (entryId) {
      const target = this.entries.find((e) => e.id === entryId)
      if (target) {
        return `结合我刚才的电脑历史记录「${target.title}」（${target.appName}：${target.summary}），帮我继续推进或给出下一步建议。`
      }
    }
    const recent = this.entries.slice(0, 5)
    if (recent.length === 0) {
      return '帮我查看并总结一下我当前电脑正在处理的任务。'
    }
    const bullets = recent.map((e) => `- ${e.title}（${e.appName}）：${e.summary}`).join('\n')
    return `结合我最近的电脑历史记录，帮我梳理一下刚才正在做什么、有哪些未完成事项，并给出下一步建议：\n${bullets}`
  }
}

export const computerHistoryStore = new ComputerHistoryStoreImpl()
