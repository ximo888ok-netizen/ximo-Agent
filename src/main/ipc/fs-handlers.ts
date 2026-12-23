import { ipcMain, shell } from 'electron'
import { join, resolve, normalize, dirname, basename, extname } from 'path'
import { fileURLToPath } from 'url'
import { existsSync, readFileSync, readdirSync, statSync } from 'fs'
import { readdir, stat, readFile, writeFile, mkdir, unlink, rm, rename, copyFile } from 'fs/promises'
import { tmpdir } from 'os'
import type { FileTreeNode } from '@shared/types'

const excludeDirs = new Set([
  'node_modules', '.git', '.svn', 'dist', 'out', 'build', 'release',
  '.next', '.nuxt', 'coverage', '__pycache__', '.cache', '.idea', '.vscode',
  '.reasonix', '.trae', '.meituan-catpaw'
])

export function registerFsHandlers(): void {
  // 文件树列表 — 供渲染进程直接读取项目目录结构
  ipcMain.handle('fs:listDir', async (_event, dirPath: string, maxDepth?: number) => {
    const depth = Math.min(maxDepth ?? 3, 5)

    async function buildTree(dir: string, currentDepth: number): Promise<FileTreeNode[]> {
      if (currentDepth >= depth) return []
      try {
        const entries = await readdir(dir, { withFileTypes: true })
        const visible = entries.filter(
          (entry) => !excludeDirs.has(entry.name) &&
            !(entry.name.startsWith('.') && entry.name !== '.gitignore' && entry.name !== '.env.example')
        )

        // 并行构建子目录（限制并发 8，避免深目录海量文件时 fd 耗尽）
        const results = await Promise.all(
          visible.map(async (entry): Promise<FileTreeNode | null> => {
            const fullPath = join(dir, entry.name)
            const isDir = entry.isDirectory()
            let size: number | undefined
            if (!isDir) {
              try { size = (await stat(fullPath)).size } catch { /* skip */ }
            }
            const children = isDir ? await buildTree(fullPath, currentDepth + 1) : undefined
            return { name: entry.name, path: fullPath, type: isDir ? 'directory' : 'file', size, children }
          })
        )

        const nodes = results.filter((n): n is FileTreeNode => n !== null)
        nodes.sort((a, b) => {
          if (a.type !== b.type) return a.type === 'directory' ? -1 : 1
          return a.name.localeCompare(b.name)
        })
        return nodes
      } catch { /* 无权限或不存在 */ return [] }
    }

    return buildTree(dirPath, 0)
  })

  // 读取文件内容（供渲染进程 @file 引用注入上下文）
  ipcMain.handle('fs:readFileContent', async (_event, filePath: string, maxLines?: number) => {
    const normalized = normalize(resolve(filePath))
    if (!existsSync(normalized)) {
      return { success: false, error: `文件不存在：${normalized}` }
    }

    try {
      const buffer = await readFile(normalized)
      // 限制 2MB
      if (buffer.length > 2 * 1024 * 1024) {
        return { success: false, error: `文件过大 (${(buffer.length / 1024).toFixed(0)}KB)，超过 2MB 限制` }
      }
      let content = buffer.toString('utf-8')
      const totalLines = content.split('\n').length
      const limit = maxLines ?? 500
      if (limit > 0 && totalLines > limit) {
        content = content.split('\n').slice(0, limit).join('\n') + `\n...(仅显示前 ${limit} 行，共 ${totalLines} 行)`
      }
      return { success: true, content, totalLines, filePath: normalized }
    } catch (e) {
      return { success: false, error: `读取失败：${(e as Error).message}` }
    }
  })

  // 恢复文件快照（用于代码变更拒绝/版本回退）
  ipcMain.handle('fs:revertFile', async (_event, snapshotPath: string, targetPath: string) => {
    const snap = normalize(resolve(snapshotPath))
    const target = normalize(resolve(targetPath))

    if (!existsSync(snap)) {
      return { success: false, error: `快照不存在：${snap}` }
    }
    try {
      await copyFile(snap, target)
      return { success: true, message: `已恢复：${target}` }
    } catch (e) {
      return { success: false, error: `恢复失败：${(e as Error).message}` }
    }
  })

  // 列出文件快照（用于版本回退 UI）
  ipcMain.handle('fs:listSnapshots', async (_event, targetFilePath?: string) => {
    const snapDir = join(tmpdir(), 'ximo-agent-snapshots')
    try {
      const files = await readdir(snapDir)
      const snapshots: Array<{ name: string; path: string; size: number; mtime: number }> = []

      for (const name of files) {
        if (!name.endsWith('.bak')) continue
        const fullPath = join(snapDir, name)
        try {
          const s = await stat(fullPath)
          if (targetFilePath) {
            const targetBase = basename(targetFilePath).replace(/[^\w.-]/g, '_')
            if (!name.startsWith(targetBase)) continue
          }
          snapshots.push({ name, path: fullPath, size: s.size, mtime: s.mtime.getTime() })
        } catch { /* skip */ }
      }

      snapshots.sort((a, b) => b.mtime - a.mtime)
      return { success: true, snapshots }
    } catch {
      return { success: true, snapshots: [] }
    }
  })

  // 写入文件内容
  ipcMain.handle('fs:writeFile', async (_event, filePath: string, content: string) => {
    const normalized = normalize(resolve(filePath))
    try {
      const dir = dirname(normalized)
      if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true })
      }
      await writeFile(normalized, content, 'utf-8')
      return { success: true, filePath: normalized }
    } catch (e) {
      return { success: false, error: `写入失败：${(e as Error).message}` }
    }
  })

  // 删除文件
  ipcMain.handle('fs:deleteFile', async (_event, filePath: string) => {
    const normalized = normalize(resolve(filePath))
    if (!existsSync(normalized)) {
      return { success: false, error: `文件不存在：${normalized}` }
    }
    try {
      const st = statSync(normalized)
      if (st.isDirectory()) {
        await rm(normalized, { recursive: true, force: true })
      } else {
        await unlink(normalized)
      }
      return { success: true, filePath: normalized }
    } catch (e) {
      return { success: false, error: `删除失败：${(e as Error).message}` }
    }
  })

  // 重命名/移动文件
  ipcMain.handle('fs:renameFile', async (_event, oldPath: string, newPath: string) => {
    const oldNormalized = normalize(resolve(oldPath))
    const newNormalized = normalize(resolve(newPath))
    if (!existsSync(oldNormalized)) {
      return { success: false, error: `源文件不存在：${oldNormalized}` }
    }
    const isCaseOnlyRename = process.platform === 'win32' && oldNormalized.toLowerCase() === newNormalized.toLowerCase()
    if (!isCaseOnlyRename && existsSync(newNormalized)) {
      return { success: false, error: `目标已存在：${newNormalized}` }
    }
    try {
      const dir = dirname(newNormalized)
      if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true })
      }
      await rename(oldNormalized, newNormalized)
      return { success: true, oldPath: oldNormalized, newPath: newNormalized }
    } catch (e) {
      return { success: false, error: `重命名失败：${(e as Error).message}` }
    }
  })

  // 复制文件
  ipcMain.handle('fs:copyFile', async (_event, srcPath: string, destPath: string) => {
    const srcNormalized = normalize(resolve(srcPath))
    const destNormalized = normalize(resolve(destPath))
    if (!existsSync(srcNormalized)) {
      return { success: false, error: `源文件不存在：${srcNormalized}` }
    }
    if (existsSync(destNormalized)) {
      return { success: false, error: `目标已存在：${destNormalized}` }
    }
    try {
      const dir = dirname(destNormalized)
      if (!existsSync(dir)) {
        await mkdir(dir, { recursive: true })
      }
      await copyFile(srcNormalized, destNormalized)
      return { success: true, srcPath: srcNormalized, destPath: destNormalized }
    } catch (e) {
      return { success: false, error: `复制失败：${(e as Error).message}` }
    }
  })

  // 创建目录
  ipcMain.handle('fs:createDir', async (_event, dirPath: string) => {
    const normalized = normalize(resolve(dirPath))
    if (existsSync(normalized)) {
      return { success: false, error: `目录已存在：${normalized}` }
    }
    try {
      await mkdir(normalized, { recursive: true })
      return { success: true, dirPath: normalized }
    } catch (e) {
      return { success: false, error: `创建目录失败：${(e as Error).message}` }
    }
  })

  // 使用系统默认软件打开文件（WPS / Microsoft Office / PDF 阅读器）
  ipcMain.handle('fs:openExternal', async (_event, filePath: string) => {
    const normalized = normalize(resolve(filePath))
    if (!existsSync(normalized)) return { success: false, error: `文件不存在：${normalized}` }
    const errMsg = await shell.openPath(normalized)
    return errMsg ? { success: false, error: errMsg } : { success: true }
  })

  // 在系统文件管理器中定位高亮该文件
  ipcMain.handle('fs:showInFolder', async (_event, filePath: string) => {
    const normalized = normalize(resolve(filePath))
    if (!existsSync(normalized)) return { success: false, error: `文件不存在：${normalized}` }
    shell.showItemInFolder(normalized)
    return { success: true }
  })

  // 办公产物富格式直览数据读取（支持图片 dataUrl / HTML 看板 / CSV / Markdown / 纯文本）
  ipcMain.handle('fs:readPreviewAsset', async (_event, filePath: string) => {
    const normalized = normalize(resolve(filePath))
    if (!existsSync(normalized)) return { success: false, kind: 'error', error: `文件不存在：${normalized}` }
    try {
      const st = statSync(normalized)
      if (st.size > 8 * 1024 * 1024) {
        return { success: false, kind: 'error', error: '文件大于 8MB，请点击「默认软件打开」查看' }
      }
      const ext = extname(normalized).toLowerCase()
      if (['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) {
        const buf = await readFile(normalized)
        const mime = ext === '.svg' ? 'image/svg+xml' : ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : 'image/jpeg'
        return { success: true, kind: 'image', dataUrl: `data:${mime};base64,${buf.toString('base64')}`, filePath: normalized }
      }
      if (ext === '.html' || ext === '.htm') {
        const html = await readFile(normalized, 'utf-8')
        return { success: true, kind: 'html', content: html, filePath: normalized }
      }
      if (['.md', '.txt', '.csv', '.json', '.xml', '.yaml', '.yml', '.log'].includes(ext)) {
        const text = (await readFile(normalized, 'utf-8')).slice(0, 120_000)
        return { success: true, kind: ext === '.csv' ? 'csv' : 'text', content: text, filePath: normalized }
      }
      return { success: true, kind: 'external', ext, filePath: normalized }
    } catch (e) {
      return { success: false, kind: 'error', error: (e as Error).message }
    }
  })

  // 设计组件库 — 读取 react-bits 组件源码
  ipcMain.handle('design:readComponent', async (_event, category: string, componentId: string) => {
    if (
      !category || !componentId ||
      /[\\/]|\.\./.test(category) || /[\\/]|\.\./.test(componentId)
    ) {
      return { success: false, error: '非法的组件标识', jsx: '', css: '' }
    }
    const mainDir = dirname(fileURLToPath(import.meta.url))
    const candidates = [
      join(mainDir, 'tools/Design/ui-components'),
      join(mainDir, 'ui-components'),
      join(process.cwd(), 'src/main/tools/Design/ui-components'),
    ]

    let baseDir = ''
    for (const p of candidates) {
      if (existsSync(p)) { baseDir = p; break }
    }
    if (!baseDir) return { success: false, error: 'ui-components 目录未找到', jsx: '', css: '' }

    const compDir = join(baseDir, category, componentId)
    if (!existsSync(compDir)) return { success: false, error: `组件不存在: ${category}/${componentId}`, jsx: '', css: '' }

    try {
      const files = readdirSync(compDir)
      const jsxFile = files.find(f => f.endsWith('.jsx'))
      const cssFile = files.find(f => f.endsWith('.css'))

      const jsx = jsxFile ? readFileSync(join(compDir, jsxFile), 'utf8') : ''
      const css = cssFile ? readFileSync(join(compDir, cssFile), 'utf8') : ''

      return { success: true, jsx, css }
    } catch (err) {
      return { success: false, error: String(err), jsx: '', css: '' }
    }
  })
}
