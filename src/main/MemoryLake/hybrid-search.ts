/**
 * 混合检索融合模块（BM25 × 端侧语义向量 RRF 融合）
 */

import { mkdir, readFile, writeFile } from 'fs/promises'
import { dirname } from 'path'

export interface RankedScore {
  id: string
  score: number
}

/**
 * Reciprocal Rank Fusion (RRF)
 * score(d) = Σ weight_i / (k + rank_i(d))
 */
export function rrfFuse(
  bm25Ranked: RankedScore[],
  vectorRanked: RankedScore[],
  options?: { k?: number; bm25Weight?: number; vectorWeight?: number }
): RankedScore[] {
  const k = options?.k ?? 60
  const bm25Weight = options?.bm25Weight ?? 1.0
  const vectorWeight = options?.vectorWeight ?? 1.0
  const scores = new Map<string, number>()

  bm25Ranked.forEach((item, idx) => {
    const prev = scores.get(item.id) ?? 0
    scores.set(item.id, prev + bm25Weight / (k + idx + 1))
  })

  vectorRanked.forEach((item, idx) => {
    const prev = scores.get(item.id) ?? 0
    scores.set(item.id, prev + vectorWeight / (k + idx + 1))
  })

  return Array.from(scores.entries())
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score)
}

export async function loadVectorCache(filePath: string): Promise<Map<string, number[]>> {
  try {
    const raw = await readFile(filePath, 'utf-8')
    const parsed = JSON.parse(raw) as Record<string, number[]>
    const map = new Map<string, number[]>()
    for (const [k, v] of Object.entries(parsed)) {
      if (Array.isArray(v)) map.set(k, v)
    }
    return map
  } catch {
    return new Map()
  }
}

export async function saveVectorCache(filePath: string, vectors: Map<string, number[]>): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true })
  const obj: Record<string, number[]> = {}
  for (const [k, v] of vectors.entries()) {
    obj[k] = v
  }
  await writeFile(filePath, JSON.stringify(obj), 'utf-8')
}
