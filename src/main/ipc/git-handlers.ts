/**
 * 本地直连 Git & Project Scripts IPC 处理器（0 LLM 消耗、毫秒级响应）
 *
 * 彻底替代原先 CodingChangesPanel / SessionBar 点击按钮发聊天消息让 LLM 跑 Git 的低效做法，
 * 同时提供专业 Diff 审阅、单文件撤销、本地提交、package.json 脚本探测以及 Git Worktree 并行隔离管理。
 */

import { ipcMain } from 'electron'
import { resolve, join } from 'path'
import { existsSync, readFileSync } from 'fs'
import { unlink } from 'fs/promises'
import simpleGit from 'simple-git'
import {
  listGitWorktrees,
  createGitWorktree,
  removeGitWorktree,
  type WorktreeEntry,
} from '@main/tools/Git/GitWorktreeTool'

export interface GitChangedFile {
  path: string
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'
  staged: boolean
  additions: number
  deletions: number
}

export interface GitStatusSummary {
  isRepo: boolean
  branch: string
  files: GitChangedFile[]
  worktrees: WorktreeEntry[]
  error?: string
}

export function registerGitHandlers(): void {
  // 1. 实时读取仓库状态 + 变更文件行级增删统计 + Worktree 列表
  ipcMain.handle('git:status', async (_event, repoPath: string): Promise<GitStatusSummary> => {
    const root = resolve(repoPath || '.')
    if (!existsSync(root)) {
      return { isRepo: false, branch: '', files: [], worktrees: [], error: '目录不存在' }
    }
    try {
      const git = simpleGit(root)
      const isRepo = await git.checkIsRepo()
      if (!isRepo) {
        return { isRepo: false, branch: '', files: [], worktrees: [] }
      }

      const [status, numstatRaw, stagedNumstatRaw, worktrees] = await Promise.all([
        git.status(),
        git.raw(['diff', '--numstat']).catch(() => ''),
        git.raw(['diff', '--cached', '--numstat']).catch(() => ''),
        listGitWorktrees(root).catch(() => [] as WorktreeEntry[]),
      ])

      const statsMap = new Map<string, { add: number; del: number }>()
      const parseNumstat = (raw: string): void => {
        for (const line of raw.split(/\r?\n/)) {
          const m = line.match(/^(\d+|-)\t(\d+|-)\t(.+)$/)
          if (!m) continue
          const file = m[3].trim().replace(/\\/g, '/')
          const cur = statsMap.get(file) ?? { add: 0, del: 0 }
          cur.add += m[1] === '-' ? 0 : Number(m[1])
          cur.del += m[2] === '-' ? 0 : Number(m[2])
          statsMap.set(file, cur)
        }
      }
      parseNumstat(numstatRaw)
      parseNumstat(stagedNumstatRaw)

      const files: GitChangedFile[] = status.files.map((f) => {
        const normPath = f.path.replace(/\\/g, '/')
        const st = statsMap.get(normPath) ?? { add: 0, del: 0 }
        let kind: GitChangedFile['status'] = 'modified'
        if (f.working_dir === '?' || f.index === '?') kind = 'untracked'
        else if (f.index === 'A') kind = 'added'
        else if (f.working_dir === 'D' || f.index === 'D') kind = 'deleted'
        else if (f.index === 'R') kind = 'renamed'
        return {
          path: normPath,
          status: kind,
          staged: f.index !== ' ' && f.index !== '?',
          additions: st.add,
          deletions: st.del,
        }
      })

      return {
        isRepo: true,
        branch: status.current || '',
        files,
        worktrees,
      }
    } catch (e) {
      return {
        isRepo: false,
        branch: '',
        files: [],
        worktrees: [],
        error: (e as Error).message,
      }
    }
  })

  // 2. 获取单文件或全仓库精确 Unified Diff（对未跟踪文件自动构造新增 Diff 预览）
  ipcMain.handle('git:diff', async (_event, repoPath: string, filePath?: string) => {
    const root = resolve(repoPath || '.')
    try {
      const git = simpleGit(root)
      if (filePath) {
        const cleanFile = filePath.replace(/\\/g, '/')
        const [unstaged, staged] = await Promise.all([
          git.raw(['diff', '--', cleanFile]).catch(() => ''),
          git.raw(['diff', '--cached', '--', cleanFile]).catch(() => ''),
        ])
        let diff = [staged, unstaged].filter(Boolean).join('\n')
        if (!diff.trim()) {
          // 可能是未跟踪新文件，构造类 diff 预览
          const abs = join(root, cleanFile)
          if (existsSync(abs)) {
            const text = readFileSync(abs, 'utf-8').slice(0, 64_000)
            const lines = text.split(/\r?\n/).map((l) => `+${l}`).join('\n')
            diff = `--- /dev/null\n+++ b/${cleanFile}\n@@ -0,0 +1,${text.split(/\r?\n/).length} @@\n${lines}`
          }
        }
        return { success: true, diff }
      }
      const [unstaged, staged] = await Promise.all([
        git.raw(['diff']).catch(() => ''),
        git.raw(['diff', '--cached']).catch(() => ''),
      ])
      return { success: true, diff: [staged, unstaged].filter(Boolean).join('\n') }
    } catch (e) {
      return { success: false, diff: '', error: (e as Error).message }
    }
  })

  // 3. 单文件一键撤销工作区修改（已跟踪文件 checkout HEAD，未跟踪文件安全删除）
  ipcMain.handle('git:revertFile', async (_event, repoPath: string, filePath: string, isUntracked = false) => {
    const root = resolve(repoPath || '.')
    try {
      const cleanFile = filePath.replace(/\\/g, '/')
      if (isUntracked) {
        const abs = resolve(root, cleanFile)
        if (abs.startsWith(root) && existsSync(abs)) {
          await unlink(abs)
        }
        return { success: true }
      }
      const git = simpleGit(root)
      await git.raw(['checkout', 'HEAD', '--', cleanFile])
      return { success: true }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

  // 4. 一键本地暂存并提交
  ipcMain.handle('git:commit', async (_event, repoPath: string, message: string, files?: string[]) => {
    const root = resolve(repoPath || '.')
    const msg = (message || '').trim()
    if (!msg) return { success: false, error: '提交信息不能为空' }
    try {
      const git = simpleGit(root)
      if (files && files.length > 0) {
        await git.add(files)
      } else {
        await git.add('-A')
      }
      const res = await git.commit(msg)
      return { success: true, commit: res.commit, summary: res.summary }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

  // 5. Git Worktree 并行隔离管理
  ipcMain.handle('git:worktreeList', async (_event, repoPath: string) => {
    try {
      const worktrees = await listGitWorktrees(repoPath)
      return { success: true, worktrees }
    } catch (e) {
      return { success: false, worktrees: [], error: (e as Error).message }
    }
  })

  ipcMain.handle('git:worktreeCreate', async (_event, repoPath: string, slug: string, baseRef?: string) => {
    try {
      const created = await createGitWorktree(repoPath, slug, baseRef)
      return { success: true, ...created }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

  ipcMain.handle('git:worktreeRemove', async (_event, repoPath: string, worktreePath: string, force = false) => {
    try {
      await removeGitWorktree(repoPath, worktreePath, force)
      return { success: true }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

  ipcMain.handle('git:worktreeMerge', async (_event, repoPath: string, branch: string) => {
    const root = resolve(repoPath || '.')
    try {
      const git = simpleGit(root)
      await git.merge([branch])
      return { success: true }
    } catch (e) {
      return { success: false, error: (e as Error).message }
    }
  })

  // 6. 读取项目 package.json scripts（供编程模式顶栏与右栏终端一键启动，0 LLM 消耗）
  ipcMain.handle('project:scripts', async (_event, projectPath: string) => {
    const root = resolve(projectPath || '.')
    const pkgPath = join(root, 'package.json')
    if (!existsSync(pkgPath)) {
      return { success: true, scripts: {} as Record<string, string>, packageManager: 'npm' as const }
    }
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf-8')) as { scripts?: Record<string, string> }
      const pm = existsSync(join(root, 'pnpm-lock.yaml'))
        ? 'pnpm'
        : existsSync(join(root, 'yarn.lock'))
          ? 'yarn'
          : 'npm'
      return { success: true, scripts: pkg.scripts ?? {}, packageManager: pm }
    } catch (e) {
      return { success: false, scripts: {} as Record<string, string>, packageManager: 'npm' as const, error: (e as Error).message }
    }
  })
}
