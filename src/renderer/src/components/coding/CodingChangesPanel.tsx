// ── CodingChangesPanel — 右侧「变更」标签页（Phase 2 本地直连 IPC 升级版） ──
// 实时本地 Git Status + 彩色 Unified Diff 内嵌审阅 + 单文件一键撤销 + 本地提交 + Git Worktree 并行隔离管理

import { useState, useEffect, useCallback } from 'react'
import {
  ChevronDown, Undo2, GitBranch, FileDiff, RefreshCw, Plus, Trash2,
  GitMerge, FolderGit2, X, Check, Loader2, ShieldCheck,
} from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { CheckpointViewer } from './CheckpointViewer'

interface GitFile {
  path: string
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'
  staged: boolean
  additions: number
  deletions: number
}

interface WorktreeItem {
  path: string
  head: string
  branch: string
  isMain: boolean
}

const STATUS_BADGE: Record<GitFile['status'], { label: string; cls: string }> = {
  modified: { label: 'M', cls: 'text-amber-500' },
  added: { label: 'A', cls: 'text-state-success' },
  deleted: { label: 'D', cls: 'text-state-error' },
  renamed: { label: 'R', cls: 'text-accent' },
  untracked: { label: 'U', cls: 'text-state-success' },
}

/** 右侧「变更」标签页 — 零 LLM 本地 Git Diff 审阅 / Worktree 并行隔离 / 检查点回溯 */
export function CodingChangesPanel(): React.ReactElement {
  const currentConversationId = useStore((s) => s.currentConversationId)
  const projectPath = useStore((s) => s.projectPath)
  const setProjectPath = useStore((s) => s.setProjectPath)
  const newConversation = useStore((s) => s.newConversation)
  const sendMessage = useStore((s) => s.sendMessage)
  const isStreaming = useStore((s) => s.isStreaming)

  const [isRepo, setIsRepo] = useState(false)
  const [branch, setBranch] = useState('')
  const [files, setFiles] = useState<GitFile[]>([])
  const [worktrees, setWorktrees] = useState<WorktreeItem[]>([])
  const [loading, setLoading] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)

  // Diff 抽屉状态
  const [diffFile, setDiffFile] = useState<string | null>(null)
  const [diffText, setDiffText] = useState<string>('')
  const [loadingDiff, setLoadingDiff] = useState(false)

  // 本地提交表单
  const [commitMsg, setCommitMsg] = useState('')
  const [committing, setCommitting] = useState(false)

  // Worktree 创建表单
  const [showWorktreeBox, setShowWorktreeBox] = useState(false)
  const [worktreeSlug, setWorktreeSlug] = useState('')
  const [wtBusy, setWtBusy] = useState(false)

  const [showDiffList, setShowDiffList] = useState(true)

  const refreshStatus = useCallback(async () => {
    if (!projectPath) {
      setIsRepo(false)
      setFiles([])
      setWorktrees([])
      return
    }
    setLoading(true)
    try {
      const res = await window.api.git.status(projectPath)
      setIsRepo(res.isRepo)
      setBranch(res.branch)
      setFiles(res.files)
      setWorktrees(res.worktrees)
    } catch {
      setIsRepo(false)
    } finally {
      setLoading(false)
    }
  }, [projectPath])

  useEffect(() => {
    void refreshStatus()
  }, [refreshStatus, isStreaming])

  // 响应顶栏「新建隔离 Worktree」快捷入口
  useEffect(() => {
    const handler = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ tab?: string; openWorktreeModal?: boolean }>).detail
      if (detail?.tab === 'changes' && detail?.openWorktreeModal) {
        setShowWorktreeBox(true)
      }
    }
    window.addEventListener('ximo:coding-open-tab', handler)
    return () => window.removeEventListener('ximo:coding-open-tab', handler)
  }, [])

  const openFileDiff = async (filePath?: string): Promise<void> => {
    if (!projectPath) return
    setDiffFile(filePath || '全部变更')
    setLoadingDiff(true)
    try {
      const res = await window.api.git.diff(projectPath, filePath)
      setDiffText(res.diff || '(暂无差异内容)')
    } catch (e) {
      setDiffText(`读取 Diff 失败：${(e as Error).message}`)
    } finally {
      setLoadingDiff(false)
    }
  }

  const handleRevert = async (f: GitFile): Promise<void> => {
    if (!projectPath) return
    if (!window.confirm(`确定撤销 ${f.path} 的工作区更改吗？此操作不可逆。`)) return
    const res = await window.api.git.revertFile(projectPath, f.path, f.status === 'untracked')
    if (res.success) {
      setFeedback(`已撤销 ${f.path}`)
      if (diffFile === f.path) setDiffFile(null)
      void refreshStatus()
    } else {
      setFeedback(`撤销失败：${res.error}`)
    }
  }

  const handleCommit = async (): Promise<void> => {
    if (!projectPath || !commitMsg.trim() || committing) return
    setCommitting(true)
    try {
      const res = await window.api.git.commit(projectPath, commitMsg.trim())
      if (res.success) {
        setCommitMsg('')
        setFeedback(`已提交 ${res.commit || ''}`)
        setDiffFile(null)
        void refreshStatus()
      } else {
        setFeedback(`提交失败：${res.error}`)
      }
    } finally {
      setCommitting(false)
    }
  }

  const handleCreateWorktree = async (): Promise<void> => {
    if (!projectPath || !worktreeSlug.trim() || wtBusy) return
    setWtBusy(true)
    try {
      const res = await window.api.git.worktreeCreate(projectPath, worktreeSlug.trim())
      if (res.success && res.worktreePath) {
        setWorktreeSlug('')
        setShowWorktreeBox(false)
        setFeedback(`已创建隔离 Worktree (${res.branch})`)
        // 自动开一条新会话并绑定到独立 Worktree 目录，实现真并行隔离
        newConversation()
        setProjectPath(res.worktreePath)
      } else {
        setFeedback(`创建 Worktree 失败：${res.error}`)
      }
    } finally {
      setWtBusy(false)
    }
  }

  const handleRemoveWorktree = async (wt: WorktreeItem): Promise<void> => {
    if (!projectPath || wt.isMain) return
    if (!window.confirm(`确定删除 Worktree「${wt.branch}」(${wt.path}) 吗？`)) return
    const res = await window.api.git.worktreeRemove(projectPath, wt.path, false)
    if (res.success) {
      setFeedback(`已清理 Worktree ${wt.branch}`)
      void refreshStatus()
    } else {
      setFeedback(`删除失败（若有未提交改动请先处理）：${res.error}`)
    }
  }

  const handleMergeWorktree = async (wt: WorktreeItem): Promise<void> => {
    if (!projectPath || wt.isMain) return
    if (!window.confirm(`将分支 ${wt.branch} 合并到当前分支 ${branch}？`)) return
    const res = await window.api.git.worktreeMerge(projectPath, wt.branch)
    if (res.success) {
      setFeedback(`已合并 ${wt.branch} → ${branch}`)
      void refreshStatus()
    } else {
      setFeedback(`合并冲突或失败：${res.error}`)
    }
  }

  const totalAdditions = files.reduce((s, f) => s + f.additions, 0)
  const totalDeletions = files.reduce((s, f) => s + f.deletions, 0)

  // ── 内嵌彩色 Diff 查看器视图 ──
  if (diffFile !== null) {
    return (
      <div className="flex h-full w-full flex-col">
        <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FileDiff size={13} className="shrink-0 text-accent" />
            <span className="truncate font-mono text-xs font-medium text-text-primary" title={diffFile}>{diffFile}</span>
          </div>
          <button onClick={() => setDiffFile(null)} className="icon-btn rounded-control p-1" title="返回变更列表">
            <X size={13} />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto bg-bg-base p-2 font-mono text-[11px] leading-relaxed">
          {loadingDiff ? (
            <div className="flex items-center gap-1.5 p-3 text-text-muted"><Loader2 size={12} className="animate-spin" />加载 Diff…</div>
          ) : (
            diffText.split('\n').map((line, i) => {
              const cls = line.startsWith('+') && !line.startsWith('+++')
                ? 'bg-emerald-500/12 text-emerald-400'
                : line.startsWith('-') && !line.startsWith('---')
                  ? 'bg-rose-500/12 text-rose-400'
                  : line.startsWith('@@')
                    ? 'bg-accent/10 text-accent font-medium'
                    : 'text-text-secondary'
              return <div key={i} className={`whitespace-pre px-1.5 ${cls}`}>{line || ' '}</div>
            })
          )}
        </div>
      </div>
    )
  }

  return (
    <div className="flex h-full w-full flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-2">
        {feedback && (
          <div className="flex items-center justify-between gap-2 rounded-card border border-accent/25 bg-accent/8 px-2.5 py-1.5 text-caption text-accent">
            <span className="truncate">{feedback}</span>
            <button onClick={() => setFeedback(null)} className="shrink-0"><X size={11} /></button>
          </div>
        )}

        {/* ── 本地实时 Git 变更（0 LLM 消耗） ── */}
        <section className="overflow-hidden rounded-panel border border-border-subtle bg-bg-surface-soft">
          <div className="flex items-center gap-1.5 px-3 py-2">
            <button
              onClick={() => setShowDiffList(!showDiffList)}
              className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              <FileDiff size={13} className="shrink-0 text-accent" />
              <span className="shrink-0 text-xs font-medium text-text-secondary">工作区变更</span>
              {files.length > 0 && (
                <>
                  <span className="shrink-0 text-caption text-text-muted">{files.length}</span>
                  <span className="shrink-0 font-mono text-caption text-state-success">+{totalAdditions}</span>
                  <span className="shrink-0 font-mono text-caption text-state-error">-{totalDeletions}</span>
                </>
              )}
              <ChevronDown size={12.5} className={`ml-auto shrink-0 text-text-muted transition-transform ${showDiffList ? 'rotate-180' : ''}`} />
            </button>
            <button onClick={() => void refreshStatus()} disabled={loading} className="icon-btn rounded-control p-1" title="刷新 Git 状态">
              <RefreshCw size={11.5} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>

          {showDiffList && (
            <div className="border-t border-border-subtle-soft">
              {!isRepo ? (
                <div className="px-3 py-4 text-center text-caption text-text-muted">
                  {projectPath ? '当前目录不是 Git 仓库' : '打开项目后自动展示真实 Git 变更'}
                </div>
              ) : files.length === 0 ? (
                <div className="px-3 py-4 text-center text-caption text-text-muted">工作区干净，暂无未提交改动</div>
              ) : (
                <>
                  <ul className="max-h-56 overflow-y-auto py-1">
                    {files.map((f) => {
                      const badge = STATUS_BADGE[f.status]
                      return (
                        <li
                          key={f.path}
                          className="group flex items-center gap-1.5 px-2.5 py-1 text-caption transition-colors hover:bg-bg-hover"
                        >
                          <span className={`w-3 shrink-0 font-mono font-semibold ${badge.cls}`}>{badge.label}</span>
                          <button
                            type="button"
                            onClick={() => void openFileDiff(f.path)}
                            className="min-w-0 flex-1 truncate text-left font-mono text-text-primary hover:text-accent"
                            title={`查看 ${f.path} 的 Diff`}
                          >
                            {f.path}
                          </button>
                          {f.additions > 0 && <span className="shrink-0 font-mono text-state-success">+{f.additions}</span>}
                          {f.deletions > 0 && <span className="shrink-0 font-mono text-state-error">-{f.deletions}</span>}
                          <button
                            type="button"
                            onClick={() => void handleRevert(f)}
                            className="shrink-0 rounded p-0.5 text-text-muted opacity-0 transition-opacity hover:bg-rose-500/15 hover:text-state-error group-hover:opacity-100"
                            title="撤销此文件修改"
                          >
                            <Undo2 size={11} />
                          </button>
                        </li>
                      )
                    })}
                  </ul>
                  <div className="flex items-center gap-1.5 border-t border-border-subtle-soft px-2.5 py-1.5">
                    <button
                      type="button"
                      onClick={() => void openFileDiff()}
                      className="flex flex-1 items-center justify-center gap-1 rounded-control py-1 text-caption text-accent hover:bg-accent/10"
                    >
                      <FileDiff size={11} /> 全部 Diff
                    </button>
                    <button
                      type="button"
                      onClick={() => void sendMessage(
                        `请对当前未提交变更（${files.map((f) => f.path).join(', ')}）运行深度红队审查：先跑 code_lsp(action="diagnostics") 和 git diff，逐项检查逻辑漏洞、竞态与边界。`,
                        { skipNetworkHint: true }
                      )}
                      className="flex flex-1 items-center justify-center gap-1 rounded-control py-1 text-caption text-text-secondary hover:bg-bg-hover hover:text-text-primary"
                    >
                      <ShieldCheck size={11} /> 红队审查
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </section>

        {/* ── Git Worktree 并行隔离工作区（Codex / Claude Code Conductor 模式） ── */}
        {isRepo && (
          <section className="overflow-hidden rounded-panel border border-border-subtle bg-bg-surface-soft">
            <div className="flex items-center justify-between px-3 py-2">
              <div className="flex items-center gap-1.5">
                <FolderGit2 size={13} className="text-accent" />
                <span className="text-xs font-medium text-text-secondary">并行 Worktree</span>
                <span className="text-caption text-text-muted">{worktrees.length}</span>
              </div>
              <button
                type="button"
                onClick={() => setShowWorktreeBox((v) => !v)}
                className="flex items-center gap-1 rounded-control px-1.5 py-0.5 text-caption text-accent hover:bg-accent/10"
                title="新建独立 Worktree 并开启并行会话"
              >
                <Plus size={11} /> 新建
              </button>
            </div>

            {showWorktreeBox && (
              <div className="border-t border-border-subtle-soft bg-bg-surface px-2.5 py-2 space-y-1.5">
                <input
                  value={worktreeSlug}
                  onChange={(e) => setWorktreeSlug(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') void handleCreateWorktree() }}
                  placeholder="分支任务名，如 feat-auth"
                  className="w-full rounded-control border border-border bg-bg-base px-2 py-1 text-xs text-text-primary placeholder:text-text-muted focus-ring"
                />
                <button
                  type="button"
                  disabled={!worktreeSlug.trim() || wtBusy}
                  onClick={() => void handleCreateWorktree()}
                  className="flex w-full items-center justify-center gap-1 rounded-control bg-accent/15 py-1 text-caption font-medium text-accent hover:bg-accent/20 disabled:opacity-40"
                >
                  {wtBusy ? <Loader2 size={11} className="animate-spin" /> : <GitBranch size={11} />}
                  创建隔离目录并开新会话
                </button>
              </div>
            )}

            <div className="border-t border-border-subtle-soft py-1">
              {worktrees.map((wt) => (
                <div key={wt.path} className="group flex items-center gap-1.5 px-2.5 py-1 text-caption hover:bg-bg-hover">
                  <button
                    type="button"
                    onClick={() => setProjectPath(wt.path)}
                    className="min-w-0 flex-1 truncate text-left font-mono text-text-secondary hover:text-accent"
                    title={`切换到 ${wt.path}`}
                  >
                    {wt.isMain ? '● ' : '↳ '}{wt.branch}
                  </button>
                  {!wt.isMain && (
                    <div className="flex shrink-0 items-center gap-0.5 opacity-0 group-hover:opacity-100">
                      <button onClick={() => void handleMergeWorktree(wt)} className="rounded p-0.5 text-state-success hover:bg-emerald-500/15" title="合并到当前分支">
                        <GitMerge size={11} />
                      </button>
                      <button onClick={() => void handleRemoveWorktree(wt)} className="rounded p-0.5 text-state-error hover:bg-rose-500/15" title="删除 Worktree">
                        <Trash2 size={11} />
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        )}

        {/* ── 检查点回溯 ── */}
        {currentConversationId && <CheckpointViewer sessionId={currentConversationId} />}
      </div>

      {/* ── 底部本地直连 Commit 区 ── */}
      {isRepo && files.length > 0 && (
        <div className="shrink-0 space-y-1.5 border-t border-border-subtle px-3 py-2">
          <input
            value={commitMsg}
            onChange={(e) => setCommitMsg(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') void handleCommit() }}
            placeholder="输入 Commit 信息，回车本地提交…"
            className="w-full rounded-control border border-border bg-bg-surface-soft px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-muted focus-ring"
          />
          <button
            type="button"
            disabled={!commitMsg.trim() || committing}
            onClick={() => void handleCommit()}
            className="flex w-full items-center justify-center gap-1.5 rounded-card border border-accent/30 bg-accent/10 py-1.5 text-caption font-medium text-accent transition-colors hover:bg-accent/15 disabled:opacity-40"
          >
            {committing ? <Loader2 size={12} className="animate-spin" /> : <Check size={12} />}
            本地提交 ({files.length} 个文件)
          </button>
        </div>
      )}
    </div>
  )
}
