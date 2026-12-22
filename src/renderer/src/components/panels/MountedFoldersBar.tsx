import { useEffect, useState, useCallback } from 'react'
import { FolderPlus, RefreshCw, X, FolderOpen } from 'lucide-react'
import type { MountedFolderStat } from '@shared/preload-api/innovations'

/** 本地智能体记忆湖只读目录挂载条（原始文档永不离机，端侧增量语义索引） */
export function MountedFoldersBar(): React.ReactElement {
  const [folders, setFolders] = useState<string[]>([])
  const [stats, setStats] = useState<Record<string, MountedFolderStat>>({})
  const [busy, setBusy] = useState(false)

  const refresh = useCallback(async () => {
    try {
      const res = await window.api.memoryLake.listFolders()
      setFolders(res.folders)
      setStats(res.stats)
    } catch { /* ignore */ }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleMount = async (): Promise<void> => {
    const dir = await window.api.dialog.openFolder()
    if (!dir) return
    setBusy(true)
    try {
      const res = await window.api.memoryLake.addFolder(dir)
      if (res.success) {
        setFolders(res.folders)
        setStats(res.stats)
      }
    } finally {
      setBusy(false)
    }
  }

  const handleRemove = async (folder: string): Promise<void> => {
    setBusy(true)
    try {
      const res = await window.api.memoryLake.removeFolder(folder)
      setFolders(res.folders)
      setStats(res.stats)
    } finally {
      setBusy(false)
    }
  }

  const handleReindex = async (): Promise<void> => {
    setBusy(true)
    try {
      const res = await window.api.memoryLake.reindexFolders()
      setFolders(res.folders)
      setStats(res.stats)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="border-b border-border-subtle bg-bg-surface-soft px-5 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">
          <FolderOpen size={13} className="text-accent" />
          <span>本地记忆湖目录挂载</span>
          <span className="text-caption font-normal text-text-muted">（只读端侧向量索引，原文件永不上传云端）</span>
        </div>
        <div className="flex items-center gap-1.5">
          {folders.length > 0 && (
            <button
              type="button"
              onClick={() => void handleReindex()}
              disabled={busy}
              className="flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface px-2 py-1 text-caption text-text-secondary hover:text-text-primary disabled:opacity-40"
              title="按文件修改时间增量刷新本地索引"
            >
              <RefreshCw size={11} className={busy ? 'animate-spin' : ''} />
              刷新索引
            </button>
          )}
          <button
            type="button"
            onClick={() => void handleMount()}
            disabled={busy}
            className="flex items-center gap-1 rounded-control bg-accent/15 px-2.5 py-1 text-caption font-medium text-accent hover:bg-accent/25 disabled:opacity-40"
          >
            <FolderPlus size={11} />
            挂载本地目录
          </button>
        </div>
      </div>

      {folders.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {folders.map((dir) => {
            const st = stats[dir]
            const name = dir.split(/[/\\]/).filter(Boolean).pop() || dir
            return (
              <span
                key={dir}
                title={dir}
                className="inline-flex items-center gap-1.5 rounded-control border border-border-subtle bg-bg-surface px-2 py-1 text-caption text-text-secondary"
              >
                <span className="max-w-[180px] truncate font-medium text-text-primary">{name}</span>
                {st && (
                  <span className="font-mono text-text-muted">
                    {st.fileCount} 文件 · {st.chunkCount} 块
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => void handleRemove(dir)}
                  className="rounded-control p-0.5 text-text-muted hover:text-state-error"
                  aria-label={`卸载 ${name}`}
                >
                  <X size={11} />
                </button>
              </span>
            )
          })}
        </div>
      )}
    </div>
  )
}
