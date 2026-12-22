/**
 * 国产多模型智能路由与容灾遥测（零模拟数据，全部记录真实路由决策）
 */

import { join } from 'path'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { DATA_DIR } from '@main/paths'

export type RouteCategory = 'flash_offload' | 'pro_escalate' | 'privacy_local' | 'failover' | 'passthrough'

export interface RouteDecisionRecord {
  timestamp: number
  category: RouteCategory
  fromModel: string
  toModel: string
  providerName: string
  reason: string
  estimatedSavedCny: number
}

export interface RouterTelemetryStats {
  totalRouted: number
  flashOffloaded: number
  proEscalated: number
  privacyLocal: number
  failoverCount: number
  estimatedSavedCny: number
  recent: RouteDecisionRecord[]
}

const TELEMETRY_FILE = join(DATA_DIR, 'router-telemetry.json')

const EMPTY_STATS: RouterTelemetryStats = {
  totalRouted: 0,
  flashOffloaded: 0,
  proEscalated: 0,
  privacyLocal: 0,
  failoverCount: 0,
  estimatedSavedCny: 0,
  recent: [],
}

let cachedStats: RouterTelemetryStats | null = null

async function loadStats(): Promise<RouterTelemetryStats> {
  if (cachedStats) return cachedStats
  try {
    const raw = await readFile(TELEMETRY_FILE, 'utf-8')
    const parsed = JSON.parse(raw) as Partial<RouterTelemetryStats>
    cachedStats = {
      totalRouted: parsed.totalRouted ?? 0,
      flashOffloaded: parsed.flashOffloaded ?? 0,
      proEscalated: parsed.proEscalated ?? 0,
      privacyLocal: parsed.privacyLocal ?? 0,
      failoverCount: parsed.failoverCount ?? 0,
      estimatedSavedCny: parsed.estimatedSavedCny ?? 0,
      recent: Array.isArray(parsed.recent) ? parsed.recent.slice(0, 30) : [],
    }
    return cachedStats
  } catch {
    cachedStats = { ...EMPTY_STATS, recent: [] }
    return cachedStats
  }
}

async function persistStats(stats: RouterTelemetryStats): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true })
  await writeFile(TELEMETRY_FILE, JSON.stringify(stats, null, 2), 'utf-8')
}

export async function recordRouteDecision(record: Omit<RouteDecisionRecord, 'timestamp'>): Promise<void> {
  const stats = await loadStats()
  const entry: RouteDecisionRecord = { ...record, timestamp: Date.now() }
  stats.totalRouted += 1
  if (entry.category === 'flash_offload') stats.flashOffloaded += 1
  else if (entry.category === 'pro_escalate') stats.proEscalated += 1
  else if (entry.category === 'privacy_local') stats.privacyLocal += 1
  else if (entry.category === 'failover') stats.failoverCount += 1
  stats.estimatedSavedCny = Number((stats.estimatedSavedCny + entry.estimatedSavedCny).toFixed(4))
  stats.recent = [entry, ...stats.recent].slice(0, 30)
  await persistStats(stats)
}

export async function getRouterStats(): Promise<RouterTelemetryStats> {
  return loadStats()
}

export async function resetRouterStats(): Promise<RouterTelemetryStats> {
  cachedStats = { ...EMPTY_STATS, recent: [] }
  await persistStats(cachedStats)
  return cachedStats
}
