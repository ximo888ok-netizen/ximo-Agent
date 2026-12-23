/**
 * UpdateModal — 自动检测新版本弹窗（Studio Precision 轻量白瓷/暗色自适应）
 *
 * 行为策略：
 * - 应用加载完成且开屏动画结束后 3.5s 静默检测一次，此后每 6 小时静默巡检一次
 * - 严格按 SemVer 比较：仅当远端版本 > 本地版本且未被用户忽略时弹出提示
 * - 网络异常在静默巡检期间不打扰用户
 * - 支持弹窗内一键下载（GitHub 失败自动切 Gitee）、实时进度条、忽略此版本、稍后提醒与一键安装
 */

import type React from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  Sparkles,
  AlertCircle,
  X,
} from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { MarkdownRenderer } from '@renderer/components/markdown/MarkdownRenderer'
import { formatBytes } from '@shared/utils'

export interface AvailableUpdateInfo {
  currentVersion: string
  latestVersion: string
  releaseName?: string
  releaseNotes?: string
  publishedAt?: string
  downloadUrl: string
  giteeDownloadUrl: string
  fileName: string
  fileSize: number
  releaseUrl: string
}

type ModalPhase = 'prompt' | 'downloading' | 'downloaded' | 'error'

const INITIAL_CHECK_DELAY_MS = 3_500
const PERIODIC_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000

function formatPublishDate(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

export function shouldPromptUpdate(
  latestVersion: string | undefined,
  autoCheckUpdate: boolean | undefined,
  ignoredUpdateVersion: string | undefined,
): boolean {
  if (autoCheckUpdate === false) return false
  if (!latestVersion?.trim()) return false
  if (ignoredUpdateVersion && ignoredUpdateVersion.trim() === latestVersion.trim()) return false
  return true
}

export function UpdateModal({ ready }: { ready: boolean }): React.ReactElement | null {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)

  const [updateInfo, setUpdateInfo] = useState<AvailableUpdateInfo | null>(null)
  const [open, setOpen] = useState(false)
  const [phase, setPhase] = useState<ModalPhase>('prompt')
  const [progress, setProgress] = useState({ downloaded: 0, total: 0 })
  const [switchMessage, setSwitchMessage] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [downloadedPath, setDownloadedPath] = useState('')

  const checkingRef = useRef(false)
  const dismissedThisSessionRef = useRef<string | null>(null)
  const autoCheckEnabled = settings?.autoCheckUpdate !== false
  const ignoredVersion = settings?.ignoredUpdateVersion

  const runSilentCheck = useCallback(async () => {
    if (checkingRef.current) return
    if (!autoCheckEnabled) return
    checkingRef.current = true
    try {
      const result = await window.api.update.check()
      if (!result.success || !result.hasUpdate || !result.latestVersion) return
      if (!shouldPromptUpdate(result.latestVersion, autoCheckEnabled, ignoredVersion)) return
      if (dismissedThisSessionRef.current === result.latestVersion) return

      setUpdateInfo({
        currentVersion: result.currentVersion ?? '',
        latestVersion: result.latestVersion,
        releaseName: result.releaseName,
        releaseNotes: result.releaseNotes,
        publishedAt: result.publishedAt,
        downloadUrl: result.downloadUrl ?? '',
        giteeDownloadUrl: result.giteeDownloadUrl ?? '',
        fileName: result.fileName ?? '',
        fileSize: result.fileSize ?? 0,
        releaseUrl: result.releaseUrl ?? '',
      })
      setPhase((cur) => (cur === 'downloading' || cur === 'downloaded' ? cur : 'prompt'))
      setOpen(true)
    } catch {
      // 自动后台巡检静默忽略网络异常，不打扰用户
    } finally {
      checkingRef.current = false
    }
  }, [autoCheckEnabled, ignoredVersion])

  const settingsLoaded = Boolean(settings)

  // 启动完成后延迟 3.5s 自动检测，此后每 6 小时后台检测一次（只依赖布尔开关，避免改其他设置反复重置定时器请求接口）
  useEffect(() => {
    if (!ready || !settingsLoaded || !autoCheckEnabled) return
    const initTimer = window.setTimeout(() => {
      void runSilentCheck()
    }, INITIAL_CHECK_DELAY_MS)
    const periodicTimer = window.setInterval(() => {
      void runSilentCheck()
    }, PERIODIC_CHECK_INTERVAL_MS)

    return () => {
      window.clearTimeout(initTimer)
      window.clearInterval(periodicTimer)
    }
  }, [ready, settingsLoaded, autoCheckEnabled, runSilentCheck])

  // 订阅下载进度 / 镜像切换 / 完成事件（弹窗打开或后台下载期间保持监听，下完自动弹回提示安装）
  useEffect(() => {
    if (!open && phase !== 'downloading') return
    const unsubProgress = window.api.update.onProgress((data) => {
      setProgress(data)
    })
    const unsubSwitch = window.api.update.onDownloadSwitch((data) => {
      setSwitchMessage(data.message)
    })
    const unsubComplete = window.api.update.onDownloadComplete((data) => {
      setDownloadedPath(data.filePath)
      setPhase('downloaded')
      setOpen(true)
    })
    return () => {
      unsubProgress()
      unsubSwitch()
      unsubComplete()
    }
  }, [open, phase])

  if (!open || !updateInfo) return null

  const handleCloseLater = (): void => {
    dismissedThisSessionRef.current = updateInfo.latestVersion
    setOpen(false)
  }

  const handleIgnoreVersion = async (): Promise<void> => {
    dismissedThisSessionRef.current = updateInfo.latestVersion
    setOpen(false)
    await updateSettings({ ignoredUpdateVersion: updateInfo.latestVersion })
  }

  const handleStartDownload = async (): Promise<void> => {
    const primaryUrl = updateInfo.downloadUrl || updateInfo.giteeDownloadUrl
    if (!primaryUrl) {
      setErrorMessage('未找到可用的安装包下载链接，可点击左下角前往发布页手动下载')
      setPhase('error')
      return
    }
    setPhase('downloading')
    setSwitchMessage('')
    setErrorMessage('')
    setProgress({ downloaded: 0, total: updateInfo.fileSize })

    try {
      const res = await window.api.update.download(primaryUrl, updateInfo.giteeDownloadUrl || undefined)
      if (!res.success) {
        setErrorMessage(res.error ?? '下载失败，请检查网络连接后重试')
        setPhase('error')
      } else if (res.filePath) {
        setDownloadedPath(res.filePath)
        setPhase('downloaded')
      }
    } catch {
      setErrorMessage('下载失败，请检查网络连接后重试')
      setPhase('error')
    }
  }

  const handleInstall = async (): Promise<void> => {
    if (!downloadedPath) return
    try {
      await window.api.update.install(downloadedPath)
    } catch {
      setErrorMessage('无法自动启动安装程序，请前往系统临时目录手动运行 XimoAgent-Setup.exe')
      setPhase('error')
    }
  }

  const progressPercent = progress.total > 0
    ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
    : 0
  const publishDate = formatPublishDate(updateInfo.publishedAt)

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[6px] animate-fade-in"
      onClick={phase === 'downloading' ? undefined : handleCloseLater}
    >
      <div
        className="glass-panel mx-4 flex w-full max-w-[468px] flex-col overflow-hidden animate-fade-scale"
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby="update-modal-title"
      >
        {/* 顶部标题区 */}
        <div className="flex items-start justify-between gap-3 border-b border-border-subtle px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-card border border-accent/25 bg-accent/10 text-accent">
              <Sparkles size={17} />
            </div>
            <div>
              <h3 id="update-modal-title" className="text-[14.5px] font-semibold text-text-primary">
                发现新版本可用
              </h3>
              <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-text-muted">
                <span className="rounded-control border border-border-subtle bg-bg-surface-soft px-1.5 py-0.5">
                  v{updateInfo.currentVersion}
                </span>
                <ArrowRight size={11} className="text-text-muted" />
                <span className="rounded-control border border-accent/30 bg-accent/10 px-1.5 py-0.5 font-semibold text-accent">
                  v{updateInfo.latestVersion}
                </span>
                {updateInfo.fileSize > 0 && (
                  <span className="ml-1 text-text-muted">· {formatBytes(updateInfo.fileSize)}</span>
                )}
                {publishDate && <span className="text-text-muted">· {publishDate}</span>}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={handleCloseLater}
            className="icon-btn rounded-control p-1.5"
            aria-label="关闭更新弹窗"
          >
            <X size={15} />
          </button>
        </div>

        {/* 更新日志 / 下载进度主体 */}
        <div className="space-y-3.5 px-5 py-4">
          {updateInfo.releaseNotes ? (
            <div className="rounded-card border border-border-subtle bg-bg-surface-soft px-4 py-3">
              <div className="mb-2 text-[11.5px] font-semibold text-text-secondary">
                更新内容
              </div>
              <div className="max-h-[210px] overflow-y-auto pr-1 text-[12.5px] leading-relaxed text-text-secondary">
                <MarkdownRenderer content={updateInfo.releaseNotes} />
              </div>
            </div>
          ) : (
            <div className="rounded-card border border-border-subtle bg-bg-surface-soft px-4 py-3 text-xs leading-relaxed text-text-secondary">
              新版本 <span className="font-mono font-medium text-text-primary">v{updateInfo.latestVersion}</span> 已发布，包含功能升级与体验优化，建议及时更新。
            </div>
          )}

          {phase === 'downloading' && (
            <div className="rounded-card border border-accent/25 bg-accent/5 px-4 py-3">
              <div className="mb-1.5 flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-medium text-accent">
                  <RefreshCw size={12.5} className="animate-spin" />
                  正在下载安装包...
                </span>
                <span className="font-mono tabular-nums text-text-secondary">{progressPercent}%</span>
              </div>
              {switchMessage && (
                <p className="mb-1.5 text-[11px] text-state-warning">{switchMessage}</p>
              )}
              <div className="mb-1.5 h-1.5 w-full overflow-hidden rounded-full bg-bg-surface">
                <div
                  className="h-full rounded-full bg-accent transition-[width] duration-150 ease-out"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
              <div className="flex justify-between font-mono text-[11px] tabular-nums text-text-muted">
                <span className="truncate">{updateInfo.fileName || 'XimoAgent-Setup.exe'}</span>
                <span className="shrink-0">
                  {formatBytes(progress.downloaded)}
                  {progress.total > 0 ? ` / ${formatBytes(progress.total)}` : ''}
                </span>
              </div>
            </div>
          )}

          {phase === 'downloaded' && (
            <div className="flex items-center gap-2 rounded-card border border-state-success/30 bg-state-success/10 px-3.5 py-2.5 text-xs font-medium text-state-success">
              <CheckCircle2 size={15} className="shrink-0" />
              <span>安装包已下载就绪，点击「立即安装」启动更新程序</span>
            </div>
          )}

          {phase === 'error' && (
            <div className="flex items-start gap-2 rounded-card border border-state-error/30 bg-state-error/10 px-3.5 py-2.5 text-xs text-state-error">
              <AlertCircle size={15} className="mt-0.5 shrink-0" />
              <span className="leading-relaxed">{errorMessage || '更新失败，请稍后重试'}</span>
            </div>
          )}
        </div>

        {/* 底部操作栏 */}
        <div className="flex items-center justify-between gap-2 border-t border-border-subtle bg-bg-surface-soft/70 px-5 py-3">
          <div className="flex items-center gap-3">
            {phase !== 'downloading' && phase !== 'downloaded' && (
              <button
                type="button"
                onClick={() => void handleIgnoreVersion()}
                className="text-xs text-text-muted transition-colors hover:text-text-primary"
              >
                忽略此版本
              </button>
            )}
            {updateInfo.releaseUrl && (
              <a
                href={updateInfo.releaseUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs text-text-muted transition-colors hover:text-accent"
              >
                <span>发布页</span>
                <ExternalLink size={11} />
              </a>
            )}
          </div>

          <div className="flex items-center gap-2">
            {phase === 'prompt' && (
              <>
                <button
                  type="button"
                  onClick={handleCloseLater}
                  className="btn-ghost rounded-card px-3.5 py-1.5 text-xs font-medium"
                >
                  稍后提醒
                </button>
                <button
                  type="button"
                  onClick={() => void handleStartDownload()}
                  className="btn-liquid inline-flex items-center gap-1.5 rounded-card px-4 py-1.5 text-xs font-medium"
                >
                  <Download size={13} />
                  <span>立即更新</span>
                </button>
              </>
            )}

            {phase === 'downloading' && (
              <button
                type="button"
                onClick={handleCloseLater}
                className="btn-ghost rounded-card px-3.5 py-1.5 text-xs font-medium"
              >
                后台隐藏
              </button>
            )}

            {phase === 'downloaded' && (
              <>
                <button
                  type="button"
                  onClick={handleCloseLater}
                  className="btn-ghost rounded-card px-3.5 py-1.5 text-xs font-medium"
                >
                  稍后安装
                </button>
                <button
                  type="button"
                  onClick={() => void handleInstall()}
                  className="btn-liquid inline-flex items-center gap-1.5 rounded-card px-4 py-1.5 text-xs font-medium"
                >
                  <CheckCircle2 size={13} />
                  <span>立即安装</span>
                </button>
              </>
            )}

            {phase === 'error' && (
              <>
                <button
                  type="button"
                  onClick={handleCloseLater}
                  className="btn-ghost rounded-card px-3.5 py-1.5 text-xs font-medium"
                >
                  关闭
                </button>
                <button
                  type="button"
                  onClick={() => void handleStartDownload()}
                  className="btn-liquid inline-flex items-center gap-1.5 rounded-card px-4 py-1.5 text-xs font-medium"
                >
                  <RefreshCw size={12.5} />
                  <span>重试下载</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
