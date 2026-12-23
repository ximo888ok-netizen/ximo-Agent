/**
 * worktree-sandbox — 后台编程 Agent 的 Git Worktree 隔离沙箱
 *
 * 解决多后台编程实例并发写同一仓库的文件冲突与污染主分支问题：
 * - 启动前：探测是否 Git 仓库，自动在 <repoRoot>/.ximo-worktrees/<instanceId> 建独立分支
 * - 完成后：汇总 git status / diff --stat，供用户一键合并到主分支或丢弃清理
 */

import { execFile } from 'child_process'
import { mkdirSync } from 'fs'
import { join } from 'path'

export interface WorktreeInfo {
  repoRoot: string
  worktreePath: string
  branchName: string
  changedFiles?: number
  diffStat?: string
  merged?: boolean
}

function runGit(cwd: string, args: string[], timeoutMs = 30_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim()))
      else resolve(stdout.trim())
    })
  })
}

/** 探测目录是否为有效 Git 仓库并返回仓库根目录 */
export async function detectGitRepoRoot(dir: string): Promise<string | null> {
  try {
    const root = await runGit(dir, ['rev-parse', '--show-toplevel'], 8000)
    return root || null
  } catch {
    return null
  }
}

const repoLocks = new Map<string, Promise<unknown>>()

/** 同一 Git 仓库串行执行 worktree/branch 变更，彻底消除 12 路并行触发 .git/index.lock 竞争 */
function withRepoLock<T>(repoRoot: string, task: () => Promise<T>): Promise<T> {
  const key = repoRoot.toLowerCase()
  const prev = repoLocks.get(key) ?? Promise.resolve()
  const next = prev.catch(() => undefined).then(task)
  repoLocks.set(key, next)
  void next.finally(() => {
    if (repoLocks.get(key) === next) repoLocks.delete(key)
  })
  return next
}

/** 为后台编程实例创建独立 Git Worktree 沙箱 */
export async function createWorktreeSandbox(workspacePath: string, instanceId: string): Promise<WorktreeInfo | null> {
  const repoRoot = await detectGitRepoRoot(workspacePath)
  if (!repoRoot) return null

  return withRepoLock(repoRoot, async () => {
    const safeId = instanceId.replace(/[^A-Za-z0-9_-]/g, '')
    const baseDir = join(repoRoot, '.ximo-worktrees')
    mkdirSync(baseDir, { recursive: true })
    const worktreePath = join(baseDir, safeId)
    const branchName = `ximo-agent/${safeId}`

    await runGit(repoRoot, ['worktree', 'add', '-b', branchName, worktreePath, 'HEAD'])
    return { repoRoot, worktreePath, branchName }
  })
}

/** 统计 Worktree 沙箱内的文件变更摘要 */
export async function inspectWorktreeDiff(worktreePath: string): Promise<{ changedFiles: number; diffStat: string }> {
  try {
    const status = await runGit(worktreePath, ['status', '--short'])
    const lines = status ? status.split(/\r?\n/).filter(Boolean) : []
    const stat = await runGit(worktreePath, ['diff', '--stat', 'HEAD']).catch(() => '')
    return {
      changedFiles: lines.length,
      diffStat: stat || (lines.length > 0 ? lines.slice(0, 8).join('\n') : '无文件变更'),
    }
  } catch {
    return { changedFiles: 0, diffStat: '无法读取变更统计' }
  }
}

/** 一键将 Worktree 沙箱变更提交并合并回主分支，然后清理沙箱 */
export async function mergeWorktreeSandbox(info: WorktreeInfo): Promise<{ ok: boolean; message: string }> {
  return withRepoLock(info.repoRoot, async () => {
    try {
      const status = await runGit(info.worktreePath, ['status', '--short'])
      if (status.trim()) {
        await runGit(info.worktreePath, ['add', '-A'])
        await runGit(info.worktreePath, ['commit', '-m', `chore(ximo-agent): ${info.branchName}`])
      }
      await runGit(info.repoRoot, ['merge', '--no-ff', info.branchName, '-m', `merge(ximo-agent): ${info.branchName}`])
      await runGit(info.repoRoot, ['worktree', 'remove', '--force', info.worktreePath]).catch(() => {})
      await runGit(info.repoRoot, ['worktree', 'prune']).catch(() => {})
      await runGit(info.repoRoot, ['branch', '-D', info.branchName]).catch(() => {})
      return { ok: true, message: `已将 ${info.branchName} 合并至当前分支并清理沙箱` }
    } catch (e) {
      return { ok: false, message: `合并失败：${(e as Error).message}` }
    }
  })
}

/** 丢弃并清理 Worktree 沙箱与临时分支 */
export async function discardWorktreeSandbox(info: WorktreeInfo): Promise<{ ok: boolean; message: string }> {
  return withRepoLock(info.repoRoot, async () => {
    try {
      await runGit(info.repoRoot, ['worktree', 'remove', '--force', info.worktreePath]).catch(() => {})
      await runGit(info.repoRoot, ['worktree', 'prune']).catch(() => {})
      await runGit(info.repoRoot, ['branch', '-D', info.branchName]).catch(() => {})
      return { ok: true, message: `已清理沙箱 ${info.branchName}` }
    } catch (e) {
      return { ok: false, message: `清理失败：${(e as Error).message}` }
    }
  })
}
