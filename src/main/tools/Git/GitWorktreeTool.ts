import { resolve, join } from 'path'
import { existsSync, mkdirSync } from 'fs'
import simpleGit from 'simple-git'
import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'

export interface WorktreeEntry {
  path: string
  head: string
  branch: string
  isMain: boolean
}

/** 解析 `git worktree list --porcelain` 输出 */
export function parseWorktreePorcelain(raw: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = []
  const blocks = raw.trim().split(/\r?\n\r?\n/)
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i].trim()
    if (!block) continue
    let wtPath = ''
    let head = ''
    let branch = 'detached'
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('worktree ')) wtPath = line.slice(9).trim()
      else if (line.startsWith('HEAD ')) head = line.slice(5).trim().slice(0, 8)
      else if (line.startsWith('branch ')) branch = line.slice(7).trim().replace(/^refs\/heads\//, '')
    }
    if (wtPath) {
      entries.push({ path: wtPath, head, branch, isMain: i === 0 })
    }
  }
  return entries
}

/** 列出指定仓库的所有 Git Worktree */
export async function listGitWorktrees(repoPath: string): Promise<WorktreeEntry[]> {
  const git = simpleGit(resolve(repoPath))
  const raw = await git.raw(['worktree', 'list', '--porcelain'])
  return parseWorktreePorcelain(raw)
}

/** 创建隔离 Git Worktree（置于 `<repo>/.ximo-worktrees/<slug>`） */
export async function createGitWorktree(
  repoPath: string,
  branchSlug: string,
  baseRef?: string
): Promise<{ worktreePath: string; branch: string }> {
  const root = resolve(repoPath)
  const safeSlug = branchSlug.replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || `task-${Date.now()}`
  const branch = safeSlug.startsWith('ximo/') ? safeSlug : `ximo/${safeSlug}`
  const wtRoot = join(root, '.ximo-worktrees')
  if (!existsSync(wtRoot)) mkdirSync(wtRoot, { recursive: true })
  const worktreePath = join(wtRoot, safeSlug)

  const git = simpleGit(root)
  const args = ['worktree', 'add', '-b', branch, worktreePath]
  if (baseRef?.trim()) args.push(baseRef.trim())
  await git.raw(args)
  return { worktreePath, branch }
}

/** 移除指定 Git Worktree（并清理悬空引用） */
export async function removeGitWorktree(repoPath: string, worktreePath: string, force = false): Promise<void> {
  const git = simpleGit(resolve(repoPath))
  const args = ['worktree', 'remove']
  if (force) args.push('--force')
  args.push(resolve(worktreePath))
  await git.raw(args)
  await git.raw(['worktree', 'prune']).catch(() => {})
}

/**
 * GitWorktreeTool — 多任务并行隔离 Worktree 管理工具（对标 Codex / Claude Code Conductor 工作流）
 */
export class GitWorktreeTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'git_worktree',
    description:
      '管理 Git Worktree 并行隔离工作区：支持 list（列出所有 worktree）、create（创建独立分支与隔离目录，避免多会话并发写同一工作区冲突）、remove（清理 worktree）。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['list', 'create', 'remove'],
          description: '操作类型：list / create / remove'
        },
        repoPath: {
          type: 'string',
          description: 'Git 主仓库路径，默认为当前工作目录',
          default: '.'
        },
        name: {
          type: 'string',
          description: 'Worktree 任务名/分支后缀（create 时必填，如 feat-auth、fix-cache）'
        },
        baseRef: {
          type: 'string',
          description: '可选基线分支或 commit（create 时默认当前 HEAD）'
        },
        worktreePath: {
          type: 'string',
          description: '要移除的 worktree 路径（remove 时必填）'
        },
        force: {
          type: 'boolean',
          description: 'remove 时是否强制删除未提交修改',
          default: false
        }
      },
      required: ['action']
    }
  }

  async execute(toolCall: ToolCall, onChunk?: (chunk: StreamChunk) => void): Promise<ToolResult> {
    const action = (toolCall.arguments.action as string) || 'list'
    const repoPath = resolve((toolCall.arguments.repoPath as string) || '.')
    onChunk?.({ toolStatus: 'calling', toolName: 'git_worktree' })

    try {
      if (action === 'list') {
        const list = await listGitWorktrees(repoPath)
        const lines = list.map((w) => `- ${w.isMain ? '[主仓库]' : '[Worktree]'} \`${w.branch}\` (${w.head}) → \`${w.path}\``)
        return {
          toolCallId: toolCall.id,
          toolName: 'git_worktree',
          content: `## 🌿 Git Worktrees（共 ${list.length} 个）\n\n${lines.join('\n')}`,
          success: true,
          displayType: 'text',
          metadata: { worktrees: list },
        }
      }

      if (action === 'create') {
        const name = String(toolCall.arguments.name || '').trim()
        if (!name) return this.error(toolCall.id, 'create 操作需要 name 参数')
        const created = await createGitWorktree(repoPath, name, toolCall.arguments.baseRef as string | undefined)
        return {
          toolCallId: toolCall.id,
          toolName: 'git_worktree',
          content: `✅ 已创建隔离 Worktree：\n- 分支：\`${created.branch}\`\n- 路径：\`${created.worktreePath}\``,
          success: true,
          displayType: 'text',
          metadata: created,
        }
      }

      if (action === 'remove') {
        const wtPath = String(toolCall.arguments.worktreePath || '').trim()
        if (!wtPath) return this.error(toolCall.id, 'remove 操作需要 worktreePath 参数')
        await removeGitWorktree(repoPath, wtPath, Boolean(toolCall.arguments.force))
        return {
          toolCallId: toolCall.id,
          toolName: 'git_worktree',
          content: `✅ 已清理 Worktree：\`${wtPath}\``,
          success: true,
          displayType: 'text',
        }
      }

      return this.error(toolCall.id, `未知操作: ${action}`)
    } catch (e) {
      return this.error(toolCall.id, `Worktree 操作失败: ${(e as Error).message}`)
    }
  }

  private error(toolCallId: string, msg: string): ToolResult {
    return { toolCallId, toolName: 'git_worktree', content: '', success: false, error: msg }
  }
}
