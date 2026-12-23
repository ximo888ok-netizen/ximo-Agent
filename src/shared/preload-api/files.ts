/**
 * preload API 分部 — 终端 / 文件系统 / 检查点 / pi-helper
 * 从 preload/index.ts 提取；由 index.ts 按原始键顺序展开合并
 */

import { ipcRenderer } from 'electron'
import type { FileTreeNode } from '@shared/types'

export const filesApi = {
  terminal: {
    execute: (command: string, cwd?: string): Promise<{ stdout: string; stderr: string; exitCode: number }> =>
      ipcRenderer.invoke('terminal:execute', command, cwd)
  },
  fs: {
    listDir: (dirPath: string, maxDepth?: number): Promise<FileTreeNode[]> =>
      ipcRenderer.invoke('fs:listDir', dirPath, maxDepth),
    readFileContent: (filePath: string, maxLines?: number): Promise<{ success: boolean; content?: string; totalLines?: number; filePath?: string; error?: string }> =>
      ipcRenderer.invoke('fs:readFileContent', filePath, maxLines),
    writeFile: (filePath: string, content: string): Promise<{ success: boolean; filePath?: string; error?: string }> =>
      ipcRenderer.invoke('fs:writeFile', filePath, content),
    deleteFile: (filePath: string): Promise<{ success: boolean; filePath?: string; error?: string }> =>
      ipcRenderer.invoke('fs:deleteFile', filePath),
    renameFile: (oldPath: string, newPath: string): Promise<{ success: boolean; oldPath?: string; newPath?: string; error?: string }> =>
      ipcRenderer.invoke('fs:renameFile', oldPath, newPath),
    copyFile: (srcPath: string, destPath: string): Promise<{ success: boolean; srcPath?: string; destPath?: string; error?: string }> =>
      ipcRenderer.invoke('fs:copyFile', srcPath, destPath),
    createDir: (dirPath: string): Promise<{ success: boolean; dirPath?: string; error?: string }> =>
      ipcRenderer.invoke('fs:createDir', dirPath),
    revertFile: (snapshotPath: string, targetPath: string): Promise<{ success: boolean; message?: string; error?: string }> =>
      ipcRenderer.invoke('fs:revertFile', snapshotPath, targetPath),
    listSnapshots: (targetFilePath?: string): Promise<{ success: boolean; snapshots: Array<{ name: string; path: string; size: number; mtime: number }> }> =>
      ipcRenderer.invoke('fs:listSnapshots', targetFilePath),
    openExternal: (filePath: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('fs:openExternal', filePath),
    showInFolder: (filePath: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('fs:showInFolder', filePath),
    readPreviewAsset: (filePath: string): Promise<{
      success: boolean
      kind: 'image' | 'html' | 'csv' | 'text' | 'external' | 'error'
      dataUrl?: string
      content?: string
      ext?: string
      filePath?: string
      error?: string
    }> => ipcRenderer.invoke('fs:readPreviewAsset', filePath),
  },
  checkpoint: {
    list: (sessionId: string): Promise<{ success: boolean; checkpoints: Array<{ turn: number; time: number; prompt: string; paths: string[] }> }> =>
      ipcRenderer.invoke('checkpoint:list', sessionId),
    restore: (sessionId: string, fromTurn: number): Promise<{ success: boolean; written: string[]; deleted: string[]; errors: string[] }> =>
      ipcRenderer.invoke('checkpoint:restore', sessionId, fromTurn),
    bounds: (sessionId: string): Promise<{ success: boolean; bounds: Record<number, number> }> =>
      ipcRenderer.invoke('checkpoint:bounds', sessionId),
    clear: (sessionId: string): Promise<{ success: boolean }> =>
      ipcRenderer.invoke('checkpoint:clear', sessionId)
  },
  piHelper: {
    status: (): Promise<{ ready: boolean; error?: string; path: string }> =>
      ipcRenderer.invoke('pi-helper:status')
  },
  git: {
    status: (repoPath: string): Promise<{
      isRepo: boolean
      branch: string
      files: Array<{
        path: string
        status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked'
        staged: boolean
        additions: number
        deletions: number
      }>
      worktrees: Array<{ path: string; head: string; branch: string; isMain: boolean }>
      error?: string
    }> => ipcRenderer.invoke('git:status', repoPath),
    diff: (repoPath: string, filePath?: string): Promise<{ success: boolean; diff: string; error?: string }> =>
      ipcRenderer.invoke('git:diff', repoPath, filePath),
    revertFile: (repoPath: string, filePath: string, isUntracked?: boolean): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('git:revertFile', repoPath, filePath, isUntracked),
    commit: (repoPath: string, message: string, files?: string[]): Promise<{ success: boolean; commit?: string; error?: string }> =>
      ipcRenderer.invoke('git:commit', repoPath, message, files),
    worktreeList: (repoPath: string): Promise<{ success: boolean; worktrees: Array<{ path: string; head: string; branch: string; isMain: boolean }>; error?: string }> =>
      ipcRenderer.invoke('git:worktreeList', repoPath),
    worktreeCreate: (repoPath: string, slug: string, baseRef?: string): Promise<{ success: boolean; worktreePath?: string; branch?: string; error?: string }> =>
      ipcRenderer.invoke('git:worktreeCreate', repoPath, slug, baseRef),
    worktreeRemove: (repoPath: string, worktreePath: string, force?: boolean): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('git:worktreeRemove', repoPath, worktreePath, force),
    worktreeMerge: (repoPath: string, branch: string): Promise<{ success: boolean; error?: string }> =>
      ipcRenderer.invoke('git:worktreeMerge', repoPath, branch),
  },
  project: {
    scripts: (projectPath: string): Promise<{ success: boolean; scripts: Record<string, string>; packageManager: 'npm' | 'pnpm' | 'yarn'; error?: string }> =>
      ipcRenderer.invoke('project:scripts', projectPath),
  },
}
