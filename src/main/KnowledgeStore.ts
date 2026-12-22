import { join } from 'path'
import { mkdir, readFile, writeFile } from 'fs/promises'
import { create, insert, search, remove, update } from '@orama/orama'
import type { AnyOrama } from '@orama/orama'
import type { Mode } from '@shared/types'
import { knowledgeDir } from './paths'
import { cosineSimilarity, embedLocalText } from './MemoryLake/local-embedder'
import { loadVectorCache, rrfFuse, saveVectorCache } from './MemoryLake/hybrid-search'

/** 知识条目 — 存储在 JSON 文件中的完整数据 */
export interface KnowledgeEntry {
  id: string
  title: string
  content: string
  tags: string[]
  source: string
  createdAt: number
  updatedAt: number
}

/** 搜索结果项 */
export interface KnowledgeSearchResult {
  id: string
  title: string
  content: string
  tags: string[]
  source: string
  score: number
  createdAt: number
  updatedAt: number
}

/** 分页列表结果 */
export interface KnowledgeListResult {
  items: KnowledgeEntry[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

/** 搜索结果（带分页） */
export interface KnowledgeSearchResponse {
  results: KnowledgeSearchResult[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

const dataDir = knowledgeDir

const schema = {
  title: 'string',
  content: 'string',
  tags: 'string[]',
  source: 'string',
  createdAt: 'number',
  updatedAt: 'number'
} as const

/** 每个模式的 Orama 索引 + 条目列表 + 端侧语义向量缓存 */
interface ModeStore {
  db: AnyOrama
  entries: KnowledgeEntry[]
  idMap: Map<string, string> // entry.id → orama doc id
  vectors: Map<string, number[]> // entry.id → 256d 语义向量
}

const stores = new Map<Mode, ModeStore>()
const loadingStores = new Map<Mode, Promise<ModeStore>>()

/** 生成知识条目 ID */
function genId(): string {
  return `kb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

async function getOrLoadStore(mode: Mode): Promise<ModeStore> {
  const existing = stores.get(mode)
  if (existing) return existing
  const pending = loadingStores.get(mode)
  if (pending) return pending

  const loadPromise = (async (): Promise<ModeStore> => {
    const modeDir = join(dataDir, mode)
    await mkdir(modeDir, { recursive: true })
    const file = join(modeDir, 'entries.json')

    let entries: KnowledgeEntry[] = []
    try {
      const raw = await readFile(file, 'utf-8')
      entries = JSON.parse(raw)
      if (!Array.isArray(entries)) entries = []
    } catch { /* 文件不存在，空起始 */ }

    // 构建 Orama 索引与端侧语义向量索引
    const db = await create({ schema })
    const idMap = new Map<string, string>()
    const vectors = await loadVectorCache(join(modeDir, 'vectors.json'))
    let vecDirty = false

    for (const entry of entries) {
      try {
        const oramaId = await insert(db, { ...entry })
        idMap.set(entry.id, oramaId as string)
      } catch (e) {
        console.error(`[KnowledgeStore] 重建索引失败 (${entry.id}):`, e)
      }
      if (!vectors.has(entry.id)) {
        vectors.set(entry.id, await embedLocalText(`${entry.title}\n${entry.tags.join(' ')}\n${entry.content}`))
        vecDirty = true
      }
    }

    const store: ModeStore = { db, entries, idMap, vectors }
    stores.set(mode, store)
    if (vecDirty) await saveVectorCache(join(modeDir, 'vectors.json'), vectors)
    return store
  })().finally(() => {
    loadingStores.delete(mode)
  })

  loadingStores.set(mode, loadPromise)
  return loadPromise
}

async function persist(mode: Mode): Promise<void> {
  const store = stores.get(mode)
  if (!store) return
  const modeDir = join(dataDir, mode)
  await mkdir(modeDir, { recursive: true })
  await Promise.all([
    writeFile(join(modeDir, 'entries.json'), JSON.stringify(store.entries, null, 2), 'utf-8'),
    saveVectorCache(join(modeDir, 'vectors.json'), store.vectors),
  ])
}

// ---------- 公开 API ----------

/** 添加知识条目 */
export async function addKnowledge(
  mode: Mode,
  data: { title: string; content: string; tags?: string[]; source?: string }
): Promise<KnowledgeEntry> {
  const store = await getOrLoadStore(mode)
  const now = Date.now()
  const entry: KnowledgeEntry = {
    id: genId(),
    title: data.title,
    content: data.content,
    tags: data.tags ?? [],
    source: data.source ?? 'agent',
    createdAt: now,
    updatedAt: now
  }
  const oramaId = await insert(store.db, { ...entry })
  store.idMap.set(entry.id, oramaId as string)
  store.vectors.set(entry.id, await embedLocalText(`${entry.title}\n${entry.tags.join(' ')}\n${entry.content}`))
  store.entries.push(entry)
  await persist(mode)
  return entry
}

/** 混合搜索知识（Orama BM25 × 端侧语义向量 RRF 融合，带分页） */
export async function searchKnowledge(
  mode: Mode,
  query: string,
  page = 1,
  pageSize = 10
): Promise<KnowledgeSearchResponse> {
  const safePage = Math.max(1, Math.floor(Number(page) || 1))
  const safePageSize = Math.max(1, Math.min(100, Math.floor(Number(pageSize) || 10)))
  const store = await getOrLoadStore(mode)
  const offset = (safePage - 1) * safePageSize

  const bm25Raw = await search(store.db, {
    term: query,
    limit: Math.max(50, safePage * safePageSize * 2),
    offset: 0,
    properties: ['title', 'content', 'tags']
  })

  const bm25Ranked = bm25Raw.hits
    .map((hit) => ({ id: ((hit.document as Record<string, unknown>).id as string) || hit.id || '', score: hit.score }))
    .filter((item) => Boolean(item.id))

  const qVec = await embedLocalText(query)
  const vectorRanked = store.entries
    .map((entry) => {
      const vec = store.vectors.get(entry.id)
      const sim = vec ? cosineSimilarity(qVec, vec) : 0
      return { id: entry.id, score: sim }
    })
    .filter((item) => item.score >= 0.24)
    .sort((a, b) => b.score - a.score)
    .slice(0, 50)

  const fused = rrfFuse(bm25Ranked, vectorRanked, { k: 60, bm25Weight: 1.0, vectorWeight: 1.15 })
  const entryMap = new Map(store.entries.map((e) => [e.id, e]))
  const allResults: KnowledgeSearchResult[] = []
  for (const item of fused) {
    const entry = entryMap.get(item.id)
    if (!entry) continue
    allResults.push({ ...entry, score: Number((item.score * 60).toFixed(4)) })
  }

  const sliced = allResults.slice(offset, offset + safePageSize)
  return {
    results: sliced,
    total: allResults.length,
    page: safePage,
    pageSize: safePageSize,
    totalPages: Math.ceil(allResults.length / safePageSize) || 1
  }
}

/** 分页浏览全部知识条目 */
export async function listKnowledge(
  mode: Mode,
  page = 1,
  pageSize = 20
): Promise<KnowledgeListResult> {
  const safePage = Math.max(1, Math.floor(Number(page) || 1))
  const safePageSize = Math.max(1, Math.min(100, Math.floor(Number(pageSize) || 20)))
  const store = await getOrLoadStore(mode)
  const total = store.entries.length
  const offset = (safePage - 1) * safePageSize
  const items = store.entries
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(offset, offset + safePageSize)

  return {
    items,
    total,
    page: safePage,
    pageSize: safePageSize,
    totalPages: Math.ceil(total / safePageSize) || 1
  }
}

/** 更新知识条目 */
export async function updateKnowledge(
  mode: Mode,
  id: string,
  updates: Partial<Pick<KnowledgeEntry, 'title' | 'content' | 'tags' | 'source'>>
): Promise<KnowledgeEntry | null> {
  const store = await getOrLoadStore(mode)
  const idx = store.entries.findIndex((e) => e.id === id)
  if (idx === -1) return null

  const entry = store.entries[idx]
  const updated: KnowledgeEntry = {
    ...entry,
    ...updates,
    updatedAt: Date.now()
  }
  store.entries[idx] = updated
  store.vectors.set(id, await embedLocalText(`${updated.title}\n${updated.tags.join(' ')}\n${updated.content}`))

  // 同步 Orama 索引 — Orama update() 会删除旧 doc 并返回新 oramaId，必须回写 idMap 避免后续更新/删除幽灵文档
  const oramaId = store.idMap.get(id)
  if (oramaId) {
    try {
      const nextOramaId = await update(store.db, oramaId, { ...updated })
      store.idMap.set(id, nextOramaId as string)
    } catch (e) {
      console.error(`[KnowledgeStore] 更新索引失败 (${id}):`, e)
    }
  }

  await persist(mode)
  return updated
}

/** 删除知识条目 */
export async function deleteKnowledge(mode: Mode, id: string): Promise<boolean> {
  const store = await getOrLoadStore(mode)
  const idx = store.entries.findIndex((e) => e.id === id)
  if (idx === -1) return false

  store.entries.splice(idx, 1)
  store.vectors.delete(id)

  const oramaId = store.idMap.get(id)
  if (oramaId) {
    try {
      await remove(store.db, oramaId)
    } catch (e) {
      console.error(`[KnowledgeStore] 删除索引失败 (${id}):`, e)
    }
    store.idMap.delete(id)
  }

  await persist(mode)
  return true
}
