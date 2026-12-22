/**
 * 本地文件夹只读挂载索引器（Memory Lake Folder Mount）
 *
 * 允许用户把任意本地目录（Obsidian Vault / 技术文档 / 规范目录）只读挂载到记忆湖：
 * - 按文件 mtime 增量索引，不上传云端
 * - 自动切块并计算端侧语义向量，支持混合搜索直接命中本地原文件与片段
 */

import { join, extname, relative } from 'path'
import { mkdir, readdir, readFile, stat, writeFile } from 'fs/promises'
import { DATA_DIR } from '@main/paths'
import { cosineSimilarity, embedLocalText } from './local-embedder'

export interface MountedFolderChunk {
  id: string
  folderPath: string
  filePath: string
  relPath: string
  mtimeMs: number
  chunkIndex: number
  content: string
  vector: number[]
}

export interface MountedFolderIndex {
  folders: Record<string, { indexedAt: number; fileCount: number; chunkCount: number }>
  chunks: MountedFolderChunk[]
}

export interface MountedFolderHit {
  folderPath: string
  filePath: string
  relPath: string
  content: string
  score: number
}

const INDEX_FILE = join(DATA_DIR, 'memory-lake-folders.json')
const ALLOWED_EXTS = new Set(['.md', '.txt', '.ts', '.tsx', '.js', '.jsx', '.py', '.json', '.yml', '.yaml'])
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'out', 'build', '.next', '.vite', '__pycache__'])
const MAX_FILE_BYTES = 200 * 1024
const CHUNK_SIZE = 700
const CHUNK_OVERLAP = 100
const MAX_CHUNKS_PER_FOLDER = 600

async function loadIndex(): Promise<MountedFolderIndex> {
  try {
    const raw = await readFile(INDEX_FILE, 'utf-8')
    const parsed = JSON.parse(raw) as MountedFolderIndex
    if (parsed && typeof parsed === 'object' && Array.isArray(parsed.chunks)) {
      return parsed
    }
  } catch { /* 首次为空 */ }
  return { folders: {}, chunks: [] }
}

async function saveIndex(index: MountedFolderIndex): Promise<void> {
  await mkdir(DATA_DIR, { recursive: true })
  await writeFile(INDEX_FILE, JSON.stringify(index), 'utf-8')
}

async function collectFiles(root: string, dir: string, out: string[], limit = 300): Promise<void> {
  if (out.length >= limit) return
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const ent of entries) {
    if (out.length >= limit) break
    if (ent.name.startsWith('.') && ent.name !== '.env.example') continue
    const full = join(dir, ent.name)
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue
      await collectFiles(root, full, out, limit)
    } else if (ent.isFile() && ALLOWED_EXTS.has(extname(ent.name).toLowerCase())) {
      out.push(full)
    }
  }
}

function splitTextChunks(text: string): string[] {
  const clean = text.trim()
  if (!clean) return []
  if (clean.length <= CHUNK_SIZE) return [clean]
  const chunks: string[] = []
  let start = 0
  while (start < clean.length && chunks.length < 20) {
    const end = Math.min(clean.length, start + CHUNK_SIZE)
    chunks.push(clean.slice(start, end))
    if (end >= clean.length) break
    start = end - CHUNK_OVERLAP
  }
  return chunks
}

/** 增量索引单个本地挂载目录 */
export async function indexMountedFolder(folderPath: string): Promise<{ fileCount: number; chunkCount: number }> {
  const dirStat = await stat(folderPath).catch(() => null)
  if (!dirStat || !dirStat.isDirectory()) {
    throw new Error(`挂载目录不存在或无法访问：${folderPath}`)
  }

  const index = await loadIndex()
  const existingByFile = new Map<string, MountedFolderChunk[]>()
  for (const chunk of index.chunks) {
    if (chunk.folderPath === folderPath) {
      const list = existingByFile.get(chunk.filePath) ?? []
      list.push(chunk)
      existingByFile.set(chunk.filePath, list)
    }
  }

  const files: string[] = []
  await collectFiles(folderPath, folderPath, files)

  const folderChunks: MountedFolderChunk[] = []
  let indexedFiles = 0

  for (const filePath of files) {
    if (folderChunks.length >= MAX_CHUNKS_PER_FOLDER) break
    try {
      const st = await stat(filePath)
      if (st.size === 0 || st.size > MAX_FILE_BYTES) continue
      const cached = existingByFile.get(filePath)
      if (cached && cached.length > 0 && cached[0].mtimeMs === st.mtimeMs) {
        folderChunks.push(...cached)
        indexedFiles++
        continue
      }

      const raw = await readFile(filePath, 'utf-8')
      const relPath = relative(folderPath, filePath).replace(/\\/g, '/')
      const parts = splitTextChunks(raw)
      for (let i = 0; i < parts.length; i++) {
        if (folderChunks.length >= MAX_CHUNKS_PER_FOLDER) break
        const vector = await embedLocalText(`${relPath}\n${parts[i]}`)
        folderChunks.push({
          id: `${filePath}#${i}`,
          folderPath,
          filePath,
          relPath,
          mtimeMs: st.mtimeMs,
          chunkIndex: i,
          content: parts[i],
          vector,
        })
      }
      indexedFiles++
    } catch { /* 跳过不可读文件 */ }
  }

  const otherChunks = index.chunks.filter((c) => c.folderPath !== folderPath)
  index.chunks = [...otherChunks, ...folderChunks]
  index.folders[folderPath] = {
    indexedAt: Date.now(),
    fileCount: indexedFiles,
    chunkCount: folderChunks.length,
  }
  await saveIndex(index)
  return { fileCount: indexedFiles, chunkCount: folderChunks.length }
}

/** 取消挂载并清理该目录的本地索引 */
export async function removeMountedFolderIndex(folderPath: string): Promise<void> {
  const index = await loadIndex()
  delete index.folders[folderPath]
  index.chunks = index.chunks.filter((c) => c.folderPath !== folderPath)
  await saveIndex(index)
}

/** 重新索引所有挂载目录 */
export async function reindexAllMountedFolders(folders: string[]): Promise<Record<string, { fileCount: number; chunkCount: number }>> {
  const summary: Record<string, { fileCount: number; chunkCount: number }> = {}
  for (const folder of folders) {
    summary[folder] = await indexMountedFolder(folder)
  }
  return summary
}

/** 获取所有已挂载目录的真实索引统计 */
export async function getMountedFolderStats(): Promise<MountedFolderIndex['folders']> {
  const index = await loadIndex()
  return index.folders
}

/** 混合检索本地挂载目录内容（关键词命中加权 + 端侧语义余弦相似度） */
export async function searchMountedFolders(query: string, limit = 6): Promise<MountedFolderHit[]> {
  const clean = query.trim()
  if (!clean) return []
  const index = await loadIndex()
  if (index.chunks.length === 0) return []

  const qVec = await embedLocalText(clean)
  const baseTerms = clean.toLowerCase().split(/\s+/).filter((t) => t.length >= 2)
  // 补充连续中文 2-gram，避免无空格中文长句无法触发词法加权
  const cjkBigrams: string[] = []
  for (const seg of clean.match(/[\u4e00-\u9fff]{3,}/g) ?? []) {
    for (let i = 0; i + 1 < seg.length && cjkBigrams.length < 10; i += 2) {
      cjkBigrams.push(seg.slice(i, i + 2))
    }
  }
  const terms = Array.from(new Set([...baseTerms, ...cjkBigrams]))

  const hits: MountedFolderHit[] = []
  for (const chunk of index.chunks) {
    const sem = cosineSimilarity(qVec, chunk.vector)
    const lower = `${chunk.relPath}\n${chunk.content}`.toLowerCase()
    let lexBonus = 0
    for (const t of terms) {
      if (lower.includes(t)) lexBonus += 0.25
    }
    const score = sem + Math.min(0.6, lexBonus)
    if (score >= 0.22) {
      hits.push({
        folderPath: chunk.folderPath,
        filePath: chunk.filePath,
        relPath: chunk.relPath,
        content: chunk.content,
        score,
      })
    }
  }

  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
}
