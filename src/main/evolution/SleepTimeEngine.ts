/**
 * SleepTimeEngine — 2026 自进化记忆与程序性技能自动蒸馏引擎（Sleep-Time Compute）
 *
 * 参考 Letta Sleep-Time Compute + 腾讯云 Agent Memory + Voyager 技能蒸馏：
 * 1. **情景轨迹捕获（Episodic Memory）**：每次多轮复杂任务完成后，将关键轨迹
 *    （目标、模式、工具序列、遇到的错误与自愈方式、验证结果）异步写入 `episodes.jsonl`。
 * 2. **空闲期后台反思与蒸馏（Sleep-Time Consolidation）**：
 *    在用户空闲或手动触发时，调用高阶模型对未整理的轨迹批量反思：
 *    - **程序性技能蒸馏**：将高频成功/排障套路提炼为可复用参数化 `Skill`，写入 `SkillStore`；
 *    - **双时态结构化记忆（Bi-temporal Memory）**：记录事实的 `validFrom` / `supersededAt`，
 *      自动淘汰过期或矛盾事实，并将高置信度当前事实回写对应模式记忆，彻底消除记忆冲突幻觉。
 */

import { appendFile, readFile, writeFile } from 'fs/promises'
import { existsSync } from 'fs'
import { join } from 'path'
import { DATA_DIR } from '@main/paths'
import { ensureDir } from '@main/ensureDir'
import { loadSettings } from '@main/store'
import { loadSkills, saveSkills } from '@main/SkillStore'
import { resolveActiveProvider } from '@main/deepseek/provider'
import { DS_MODEL_PRO } from '@shared/models'
import type { Mode, Skill } from '@shared/types'

export interface EpisodicRecord {
  id: string
  timestamp: number
  mode: Mode
  task: string
  rounds: number
  toolsUsed: string[]
  errorsRecovered: string[]
  outcomeSummary: string
  consolidated?: boolean
}

export interface BiTemporalFact {
  id: string
  mode: Mode
  subject: string
  content: string
  validFrom: number
  supersededAt?: number
  confidence: number
  sourceEpisodeIds: string[]
}

export interface SleepTimeStatus {
  totalEpisodes: number
  pendingEpisodes: number
  activeFacts: number
  distilledSkills: number
  lastRunAt: number | null
  running: boolean
}

const EPISODES_FILE = join(DATA_DIR, 'episodes.jsonl')
const BITEMPORAL_FILE = join(DATA_DIR, 'bitemporal-memory.json')
const IDLE_TRIGGER_MS = 5 * 60 * 1000 // 空闲 5 分钟自动触发后台巩固
const MIN_EPISODES_TO_CONSOLIDATE = 3

const SLEEP_CONSOLIDATION_PROMPT = `你是 Ximo-Agent 的「Sleep-Time Compute 自进化反思大脑」。
请分析下面多条近期执行轨迹，完成两项高价值蒸馏任务：

1. **程序性技能蒸馏（distilledSkills）**：
   只提取「可复用的、经过验证的复杂工作流或排障套路」（例如某仓库的特殊构建/验证步骤、某办公文档/软件的稳定操作路径）。
   琐碎一次性问答不要提炼。每条技能需给出简洁名称、适用场景描述、以及清晰可执行的 SOP 步骤。

2. **双时态结构化记忆（facts）**：
   提取关于用户偏好、环境路径、项目规范、常见坑点的持久事实。
   如果新轨迹推翻了旧记忆（见「已有活跃事实」），在 \`supersedesIds\` 中列出应被淘汰的旧事实 ID。

严格输出如下 JSON（不要输出其他文本）：
\`\`\`json
{
  "distilledSkills": [
    {
      "name": "简短技能名",
      "description": "何时触发与作用",
      "mode": "office | coding | design",
      "steps": ["步骤1", "步骤2"]
    }
  ],
  "facts": [
    {
      "mode": "office | coding | design",
      "subject": "主题标签",
      "content": "清晰简洁的事实陈述",
      "confidence": 0.9,
      "supersedesIds": []
    }
  ]
}
\`\`\``

class SleepTimeEngineImpl {
  private idleTimer: ReturnType<typeof setTimeout> | null = null
  private running = false
  private lastRunAt: number | null = null

  /** 记录一条多轮任务情景轨迹，并重置空闲触发计时器 */
  async recordEpisode(ep: Omit<EpisodicRecord, 'id' | 'timestamp' | 'consolidated'>): Promise<void> {
    if (!ep.task?.trim() || ep.rounds < 3) return
    try {
      await ensureDir()
      const record: EpisodicRecord = {
        id: `ep-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: Date.now(),
        consolidated: false,
        ...ep,
        task: ep.task.slice(0, 600),
        outcomeSummary: ep.outcomeSummary.slice(0, 800),
        errorsRecovered: ep.errorsRecovered.slice(0, 8).map((s) => s.slice(0, 200)),
        toolsUsed: Array.from(new Set(ep.toolsUsed)).slice(0, 25),
      }
      await appendFile(EPISODES_FILE, `${JSON.stringify(record)}\n`, 'utf-8')
      this.scheduleIdleConsolidation()
    } catch {
      // 后台记录静默容错，不干扰主对话
    }
  }

  /** 用户有新交互时推迟空闲蒸馏，确保零打扰前台体验 */
  touchActivity(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.scheduleIdleConsolidation()
    }
  }

  private scheduleIdleConsolidation(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      void this.runConsolidationNow(false).catch(() => {})
    }, IDLE_TRIGGER_MS)
  }

  async loadEpisodes(): Promise<EpisodicRecord[]> {
    if (!existsSync(EPISODES_FILE)) return []
    try {
      const raw = await readFile(EPISODES_FILE, 'utf-8')
      return raw
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => {
          try { return JSON.parse(line) as EpisodicRecord } catch { return null }
        })
        .filter((x): x is EpisodicRecord => x !== null)
    } catch {
      return []
    }
  }

  private async saveEpisodes(episodes: EpisodicRecord[]): Promise<void> {
    await ensureDir()
    // 保留最近 200 条轨迹防文件无限增长
    const trimmed = episodes.slice(-200)
    await writeFile(EPISODES_FILE, trimmed.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf-8')
  }

  async loadBiTemporalFacts(): Promise<BiTemporalFact[]> {
    if (!existsSync(BITEMPORAL_FILE)) return []
    try {
      const raw = await readFile(BITEMPORAL_FILE, 'utf-8')
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? (parsed as BiTemporalFact[]) : []
    } catch {
      return []
    }
  }

  private async saveBiTemporalFacts(facts: BiTemporalFact[]): Promise<void> {
    await ensureDir()
    await writeFile(BITEMPORAL_FILE, JSON.stringify(facts.slice(-400), null, 2), 'utf-8')
  }

  async getStatus(): Promise<SleepTimeStatus> {
    const [episodes, facts, skills] = await Promise.all([
      this.loadEpisodes(),
      this.loadBiTemporalFacts(),
      loadSkills(),
    ])
    return {
      totalEpisodes: episodes.length,
      pendingEpisodes: episodes.filter((e) => !e.consolidated).length,
      activeFacts: facts.filter((f) => !f.supersededAt).length,
      distilledSkills: skills.filter((s) => s.name.startsWith('[自进化]')).length,
      lastRunAt: this.lastRunAt,
      running: this.running,
    }
  }

  /** 执行一次 Sleep-Time 反思巩固：蒸馏技能 + 双时态记忆消歧 */
  async runConsolidationNow(force = true): Promise<{
    ran: boolean
    distilledSkillsAdded: number
    factsAdded: number
    factsSuperseded: number
    reason?: string
  }> {
    if (this.running) {
      return { ran: false, distilledSkillsAdded: 0, factsAdded: 0, factsSuperseded: 0, reason: '巩固任务正在进行中' }
    }

    const episodes = await this.loadEpisodes()
    const pending = episodes.filter((e) => !e.consolidated)
    if (!force && pending.length < MIN_EPISODES_TO_CONSOLIDATE) {
      return { ran: false, distilledSkillsAdded: 0, factsAdded: 0, factsSuperseded: 0, reason: '待巩固轨迹不足' }
    }
    if (pending.length === 0) {
      return { ran: false, distilledSkillsAdded: 0, factsAdded: 0, factsSuperseded: 0, reason: '暂无新轨迹需要巩固' }
    }

    const settings = await loadSettings()
    const provider = resolveActiveProvider(settings)
    if (!provider.apiKey && !/^https?:\/\/(127\.0\.0\.1|localhost)/i.test(provider.baseUrl)) {
      return { ran: false, distilledSkillsAdded: 0, factsAdded: 0, factsSuperseded: 0, reason: '未配置模型 API Key' }
    }

    this.running = true
    try {
      const existingFacts = await this.loadBiTemporalFacts()
      const activeFacts = existingFacts.filter((f) => !f.supersededAt).slice(-40)
      const batch = pending.slice(-12)

      const userPayload = [
        '## 已有活跃事实（若被新轨迹推翻请在 supersedesIds 中标注）',
        activeFacts.length > 0
          ? activeFacts.map((f) => `- [${f.id}] (${f.mode}/${f.subject}) ${f.content}`).join('\n')
          : '(暂无)',
        '',
        '## 近期未巩固执行轨迹',
        ...batch.map((ep, idx) => [
          `### 轨迹 ${idx + 1} (${ep.id} · mode=${ep.mode} · rounds=${ep.rounds})`,
          `- 任务：${ep.task}`,
          `- 工具链：${ep.toolsUsed.join(' → ')}`,
          ep.errorsRecovered.length > 0 ? `- 踩坑与自愈：${ep.errorsRecovered.join(' | ')}` : '',
          `- 交付摘要：${ep.outcomeSummary}`,
        ].filter(Boolean).join('\n')),
      ].join('\n')

      // 官方 DeepSeek 下用 V4-Pro 做高质量深度反思与消歧；自定义服务商用当前主模型
      const model = provider.isDeepSeek ? DS_MODEL_PRO : settings.model
      const url = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`
      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: SLEEP_CONSOLIDATION_PROMPT },
          { role: 'user', content: userPayload },
        ],
        stream: false,
        max_tokens: 4096,
      }
      if (provider.capabilities.sendReasoningParams) {
        body.thinking = { type: 'enabled' }
        body.reasoning_effort = 'high'
      }

      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 90_000)
      let rawText = ''
      try {
        const resp = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        })
        if (!resp.ok) {
          return { ran: false, distilledSkillsAdded: 0, factsAdded: 0, factsSuperseded: 0, reason: `HTTP ${resp.status}` }
        }
        const json = (await resp.json()) as { choices?: Array<{ message?: { content?: string } }> }
        rawText = json.choices?.[0]?.message?.content || ''
      } finally {
        clearTimeout(timer)
      }

      const jsonMatch = rawText.match(/```(?:json)?\s*([\s\S]*?)```/)
      const parsed = JSON.parse((jsonMatch ? jsonMatch[1] : rawText).trim()) as {
        distilledSkills?: Array<{ name: string; description: string; mode?: Mode; steps?: string[] }>
        facts?: Array<{ mode?: Mode; subject?: string; content?: string; confidence?: number; supersedesIds?: string[] }>
      }

      // 1. 写入蒸馏出的程序性技能到 SkillStore
      let distilledSkillsAdded = 0
      if (Array.isArray(parsed.distilledSkills) && parsed.distilledSkills.length > 0) {
        const existingSkills = await loadSkills()
        const existingNames = new Set(existingSkills.map((s) => s.name))
        const now = Date.now()
        for (const ds of parsed.distilledSkills.slice(0, 4)) {
          if (!ds.name?.trim() || !Array.isArray(ds.steps) || ds.steps.length === 0) continue
          const skillName = ds.name.startsWith('[自进化]') ? ds.name.trim() : `[自进化] ${ds.name.trim()}`
          if (existingNames.has(skillName)) continue
          const newSkill: Skill = {
            id: `distilled-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            name: skillName,
            description: ds.description || 'Sleep-Time Compute 自动蒸馏的程序性工作流技能',
            createdAt: now,
            updatedAt: now,
            invokeCount: 0,
            tags: ['自进化', ds.mode || 'coding'],
            source: 'manual',
            steps: ds.steps.map((stepText, idx) => ({
              tool: 'sop_step',
              arguments: { index: idx + 1, instruction: stepText },
              timestamp: now,
              description: stepText,
            })),
          }
          existingSkills.push(newSkill)
          existingNames.add(skillName)
          distilledSkillsAdded++
        }
        if (distilledSkillsAdded > 0) {
          await saveSkills(existingSkills)
        }
      }

      // 2. 更新双时态结构化记忆（标记旧事实失效 + 写入新事实）
      let factsAdded = 0
      let factsSuperseded = 0
      const now = Date.now()
      if (Array.isArray(parsed.facts) && parsed.facts.length > 0) {
        const supersedeSet = new Set<string>()
        for (const f of parsed.facts) {
          if (Array.isArray(f.supersedesIds)) {
            for (const sid of f.supersedesIds) supersedeSet.add(String(sid))
          }
        }
        for (const ef of existingFacts) {
          if (!ef.supersededAt && supersedeSet.has(ef.id)) {
            ef.supersededAt = now
            factsSuperseded++
          }
        }
        for (const f of parsed.facts.slice(0, 10)) {
          if (!f.content?.trim()) continue
          const fMode: Mode = f.mode === 'office' || f.mode === 'design' ? f.mode : 'coding'
          existingFacts.push({
            id: `fact-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            mode: fMode,
            subject: (f.subject || '通用').slice(0, 40),
            content: f.content.trim().slice(0, 400),
            validFrom: now,
            confidence: typeof f.confidence === 'number' ? Math.max(0.1, Math.min(1, f.confidence)) : 0.85,
            sourceEpisodeIds: batch.map((b) => b.id),
          })
          factsAdded++
        }
        await this.saveBiTemporalFacts(existingFacts)
      }

      // 3. 标记本批轨迹已巩固
      const batchIds = new Set(batch.map((b) => b.id))
      for (const ep of episodes) {
        if (batchIds.has(ep.id)) ep.consolidated = true
      }
      await this.saveEpisodes(episodes)
      this.lastRunAt = now

      return { ran: true, distilledSkillsAdded, factsAdded, factsSuperseded }
    } catch (e) {
      return { ran: false, distilledSkillsAdded: 0, factsAdded: 0, factsSuperseded: 0, reason: (e as Error).message }
    } finally {
      this.running = false
    }
  }

  dispose(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
  }
}

export const sleepTimeEngine = new SleepTimeEngineImpl()
