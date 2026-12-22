/**
 * 四层结构化智能体记忆湖（Memory Lake）
 *
 * 将非结构化记忆升级为四层治理架构：
 * - identity: 身份与项目背景
 * - preferences: 用户偏好与输出习惯
 * - context: 进行中的上下文与环境约束
 * - lessons: 踩过的坑与工具语法经验
 *
 * 具备：语义冲突检测自动合并、时间衰减 + 命中频次加权按需召回、向下兼容 Markdown 记忆文件。
 */

import { join } from 'path'
import { mkdir, readFile, writeFile } from 'fs/promises'
import type { Mode } from '@shared/types'
import { memoryDir } from '@main/paths'
import { cosineSimilarity, embedLocalText } from './local-embedder'

export type MemoryLayer = 'identity' | 'preferences' | 'context' | 'lessons'

export interface MemoryFact {
  id: string
  layer: MemoryLayer
  content: string
  source: string
  hits: number
  createdAt: number
  updatedAt: number
  vector: number[]
}

const LAYER_LABELS: Record<MemoryLayer, string> = {
  identity: '身份与项目背景',
  preferences: '用户偏好',
  context: '当前上下文与环境',
  lessons: '踩坑与工具经验',
}

const CONFLICT_MERGE_THRESHOLD = 0.78

function lakeFilePath(mode: Mode): string {
  return join(memoryDir, `${mode}-lake.json`)
}

function genFactId(): string {
  return `mf_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
}

export async function loadMemoryFacts(mode: Mode): Promise<MemoryFact[]> {
  try {
    const raw = await readFile(lakeFilePath(mode), 'utf-8')
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as MemoryFact[]) : []
  } catch {
    return []
  }
}

async function saveMemoryFacts(mode: Mode, facts: MemoryFact[]): Promise<void> {
  await mkdir(memoryDir, { recursive: true })
  await writeFile(lakeFilePath(mode), JSON.stringify(facts, null, 2), 'utf-8')
}

/** 写入或智能合并一条记忆事实（同层高相似度自动合并而非重复堆积） */
export async function upsertMemoryFact(
  mode: Mode,
  input: { layer: MemoryLayer; content: string; source?: string }
): Promise<{ fact: MemoryFact; merged: boolean }> {
  const clean = input.content.trim()
  const facts = await loadMemoryFacts(mode)
  const vec = await embedLocalText(clean)
  const now = Date.now()

  // 在同层检测语义近似/冲突条目
  let bestIdx = -1
  let bestSim = 0
  for (let i = 0; i < facts.length; i++) {
    if (facts[i].layer !== input.layer) continue
    const sim = cosineSimilarity(vec, facts[i].vector)
    if (sim > bestSim) {
      bestSim = sim
      bestIdx = i
    }
  }

  if (bestIdx >= 0 && bestSim >= CONFLICT_MERGE_THRESHOLD) {
    const existing = facts[bestIdx]
    const updated: MemoryFact = {
      ...existing,
      content: clean,
      source: input.source ?? existing.source,
      hits: existing.hits + 1,
      updatedAt: now,
      vector: vec,
    }
    facts[bestIdx] = updated
    await saveMemoryFacts(mode, facts)
    return { fact: updated, merged: true }
  }

  const created: MemoryFact = {
    id: genFactId(),
    layer: input.layer,
    content: clean,
    source: input.source ?? 'agent',
    hits: 1,
    createdAt: now,
    updatedAt: now,
    vector: vec,
  }
  facts.unshift(created)
  await saveMemoryFacts(mode, facts.slice(0, 120))
  return { fact: created, merged: false }
}

export async function deleteMemoryFact(mode: Mode, id: string): Promise<boolean> {
  const facts = await loadMemoryFacts(mode)
  const next = facts.filter((f) => f.id !== id)
  if (next.length === facts.length) return false
  await saveMemoryFacts(mode, next)
  return true
}

/** 清空由传统 Markdown 记忆同步写入的条目（当用户清空记忆时避免残留旧事实） */
export async function clearLegacySyncedFacts(mode: Mode): Promise<number> {
  const facts = await loadMemoryFacts(mode)
  const next = facts.filter((f) => f.source !== 'memory_update')
  const removed = facts.length - next.length
  if (removed > 0) await saveMemoryFacts(mode, next)
  return removed
}

/**
 * 按需召回最相关记忆：语义相似度 × 时间衰减 × 命中频次权重
 */
export async function queryRelevantMemories(
  mode: Mode,
  query: string,
  limit = 12
): Promise<Array<MemoryFact & { relevance: number }>> {
  const facts = await loadMemoryFacts(mode)
  if (facts.length === 0) return []
  const qVec = await embedLocalText(query)
  const now = Date.now()

  const scored = facts.map((fact) => {
    const sim = query.trim() ? cosineSimilarity(qVec, fact.vector) : 0.5
    const ageDays = Math.max(0, (now - fact.updatedAt) / (1000 * 60 * 60 * 24))
    // identity / preferences 衰减极慢；context / lessons 按 30 天半衰期衰减
    const halfLife = fact.layer === 'identity' || fact.layer === 'preferences' ? 180 : 30
    const decay = Math.exp((-Math.LN2 * ageDays) / halfLife)
    const hitBoost = 1 + Math.min(0.4, Math.log2(fact.hits + 1) * 0.12)
    const relevance = Math.max(0, sim * 0.72 + 0.28) * decay * hitBoost
    return { ...fact, relevance }
  })

  scored.sort((a, b) => b.relevance - a.relevance)
  const top = scored.slice(0, limit)

  // 回写命中计数（仅在有查询词且召回时）
  if (query.trim() && top.length > 0) {
    const hitIds = new Set(top.map((t) => t.id))
    let changed = false
    for (const f of facts) {
      if (hitIds.has(f.id)) {
        f.hits += 1
        changed = true
      }
    }
    if (changed) await saveMemoryFacts(mode, facts)
  }

  return top
}

/** 将传统 Markdown 记忆同步解析进四层记忆湖（兼容旧版 memory_update 工具） */
export async function syncLegacyMarkdownToLake(mode: Mode, markdown: string): Promise<number> {
  const lines = markdown.split(/\r?\n/)
  let currentLayer: MemoryLayer = 'preferences'
  let synced = 0

  for (const raw of lines) {
    const line = raw.trim()
    if (!line) continue
    if (/^#+\s*/.test(line)) {
      if (/身份|背景|项目/.test(line)) currentLayer = 'identity'
      else if (/习惯|偏好|风格/.test(line)) currentLayer = 'preferences'
      else if (/上下文|环境|当前/.test(line)) currentLayer = 'context'
      else if (/坑|错误|工具|语法|教训/.test(line)) currentLayer = 'lessons'
      continue
    }
    const bullet = line.replace(/^[-*•]\s+/, '').trim()
    if (bullet.length >= 4) {
      await upsertMemoryFact(mode, { layer: currentLayer, content: bullet, source: 'memory_update' })
      synced++
    }
  }
  return synced
}

/** 将四层记忆事实渲染为精简 Markdown，供系统提示词注入 */
export function renderMemoryLakeMarkdown(facts: MemoryFact[]): string {
  const layers: MemoryLayer[] = ['identity', 'preferences', 'context', 'lessons']
  const sections: string[] = []
  for (const layer of layers) {
    const items = facts.filter((f) => f.layer === layer)
    if (items.length === 0) continue
    sections.push(`### ${LAYER_LABELS[layer]}\n${items.map((i) => `- ${i.content}`).join('\n')}`)
  }
  return sections.join('\n\n')
}
