import { useEffect, useState, useCallback } from 'react'
import { FolderOpen, Loader2, GitBranch, ChevronDown, Play } from 'lucide-react'

interface SessionBarProps {
  projectPath: string
  model: string
  tokenCount: number | null
  /** 仅在流式运行中传入本次开始时间戳，避免旧会话显示上千小时的僵尸计时 */
  activeStreamStartedAt?: number
  isStreaming?: boolean
  toolCalls: { name: string; status: string }[]
  onRunProject?: () => void
  onCreateWorktree?: () => void
}

function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return `${hours}h ${minutes}m`
  if (minutes > 0) return `${minutes}m ${seconds}s`
  return `${seconds}s`
}

export function SessionBar({
  projectPath,
  model,
  tokenCount,
  activeStreamStartedAt,
  isStreaming = false,
  toolCalls,
  onRunProject,
  onCreateWorktree
}: SessionBarProps): React.ReactElement {
  const [elapsed, setElapsed] = useState(0)
  const [gitBranch, setGitBranch] = useState<string>('')
  const [branches, setBranches] = useState<string[]>([])
  const [showBranches, setShowBranches] = useState(false)

  useEffect(() => {
    if (!isStreaming || !activeStreamStartedAt) {
      return
    }
    const tick = (): void => setElapsed(Math.max(0, Date.now() - activeStreamStartedAt))
    tick()
    const interval = setInterval(tick, 1000)
    return () => clearInterval(interval)
  }, [isStreaming, activeStreamStartedAt])

  // 获取当前 Git 分支
  const fetchGitBranch = useCallback(async () => {
    if (!projectPath) {
      setGitBranch('')
      return
    }
    try {
      const result = await window.api.terminal.execute('git branch --format=%(refname:short)', projectPath)
      const allBranches = result.stdout.split('\n').map(b => b.trim()).filter(Boolean)
      setBranches(allBranches)

      // 获取当前分支
      const currentResult = await window.api.terminal.execute('git rev-parse --abbrev-ref HEAD', projectPath)
      setGitBranch(currentResult.stdout.trim())
    } catch {
      setGitBranch('')
    }
  }, [projectPath])

  useEffect(() => {
    void fetchGitBranch()
  }, [fetchGitBranch])

  const handleSwitchBranch = async (branch: string): Promise<void> => {
    if (!projectPath) return
    try {
      // 转义分支名中的特殊字符，防止命令注入
      const safeBranch = branch.replace(/[^a-zA-Z0-9._\-/]/g, '')
      await window.api.terminal.execute(`git checkout ${safeBranch}`, projectPath)
      setGitBranch(branch)
      setShowBranches(false)
    } catch {
      // 切换失败时重新获取当前分支，保持 UI 与实际状态一致
      void fetchGitBranch()
      setShowBranches(false)
    }
  }

  const activeCalls = toolCalls.filter((tc) => tc.status === 'calling')

  return (
    <div className="flex h-11 shrink-0 items-center justify-between border-b border-border-subtle bg-bg-surface px-5">
      {/* 左侧：项目路径 + Git 分支 */}
      <div className="flex min-w-0 items-center gap-2">
        <FolderOpen size={14} className="shrink-0 text-text-muted" />
        <span className="truncate font-mono text-xs text-text-secondary">
          {projectPath || '未打开项目'}
        </span>
        {gitBranch && (
          <div className="relative flex items-center">
            <button
              onClick={() => setShowBranches(!showBranches)}
              className="flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface-soft px-2 py-0.5 text-caption font-medium text-accent transition-colors hover:border-accent/40 hover:bg-bg-surface"
            >
              <GitBranch size={11.5} />
              {gitBranch}
              <ChevronDown size={11} className="text-text-muted" />
            </button>
            {showBranches && branches.length > 0 && (
              <div className="popover-menu absolute left-0 top-full z-50 mt-1.5 max-h-48 min-w-[140px] overflow-y-auto p-1 animate-fade-scale">
                {branches.map((b) => (
                  <button
                    key={b}
                    onClick={() => void handleSwitchBranch(b)}
                    className={`flex w-full items-center gap-1.5 rounded-control px-2.5 py-1.5 text-xs transition-colors hover:bg-bg-hover ${
                      b === gitBranch ? 'font-medium text-accent' : 'text-text-secondary'
                    }`}
                  >
                    <GitBranch size={11.5} />
                    <span className="truncate">{b}</span>
                    {b === gitBranch && <span className="ml-auto text-state-success">✓</span>}
                  </button>
                ))}
                {onCreateWorktree && (
                  <div className="mt-1 border-t border-border-subtle pt-1">
                    <button
                      onClick={() => { setShowBranches(false); onCreateWorktree() }}
                      className="flex w-full items-center gap-1.5 rounded-control px-2.5 py-1.5 text-xs font-medium text-accent transition-colors hover:bg-accent/10"
                    >
                      <GitBranch size={11.5} />
                      <span>新建隔离 Worktree…</span>
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 右侧：运行 + 模型 + Token + 计时 */}
      <div className="flex shrink-0 items-center gap-2.5">
        {onRunProject && projectPath && (
          <button
            aria-label="一键运行项目"
            onClick={onRunProject}
            className="flex items-center gap-1 rounded-control border border-state-success/25 bg-state-success/10 px-2.5 py-1 text-xs font-medium text-state-success transition-colors hover:bg-state-success/15"
            title="一键运行项目"
          >
            <Play size={11.5} />
            运行
          </button>
        )}
        {activeCalls.length > 0 && (
          <span className="flex items-center gap-1 text-xs text-accent">
            <Loader2 size={12} className="animate-spin" />
            <span>{activeCalls[0].name}</span>
          </span>
        )}
        <span className="rounded-control border border-border-subtle bg-bg-surface-soft px-2 py-0.5 font-mono text-caption text-text-secondary">{model}</span>
        {tokenCount !== null && (
          <span className="font-mono text-xs tabular-nums text-text-muted">
            {tokenCount.toLocaleString()} tok
          </span>
        )}
        {elapsed > 0 && (
          <span className="font-mono text-xs tabular-nums text-text-muted">
            {isStreaming ? formatDuration(elapsed) : `上轮 ${formatDuration(elapsed)}`}
          </span>
        )}
      </div>
    </div>
  )
}
