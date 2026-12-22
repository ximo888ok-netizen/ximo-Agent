import { useCallback, useEffect, useState } from 'react'
import { AppWindow, Camera, Layers, Play, RefreshCw, Undo2 } from 'lucide-react'
import type { AppIsolationMode, IsolatedAppSession, IsolatedWindowCandidate } from '@shared/types'

interface IsolatedAppStageProps {
  onSendPrompt: (prompt: string) => void
}

/** Windows 独立应用隔离舱（DeepSeek Harness 风格：单独截取软件画面、后台操控不抢屏） */
export function IsolatedAppStage({ onSendPrompt }: IsolatedAppStageProps): React.ReactElement {
  const [windows, setWindows] = useState<IsolatedWindowCandidate[]>([])
  const [sessions, setSessions] = useState<IsolatedAppSession[]>([])
  const [mode, setMode] = useState<AppIsolationMode>('background-zorder')
  const [loading, setLoading] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const [winList, activeList] = await Promise.all([
        window.api.appIsolation.listWindows(),
        window.api.appIsolation.getSessions(),
      ])
      setWindows(winList)
      setSessions(activeList)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const handleAttach = async (hwnd: string): Promise<void> => {
    setBusyId(hwnd)
    setError(null)
    try {
      const res = await window.api.appIsolation.attach(hwnd, mode)
      if (!res.ok) setError(res.error || '隔离接管失败')
      await refresh()
    } finally {
      setBusyId(null)
    }
  }

  const handleCapture = async (sessionId: string): Promise<void> => {
    setBusyId(sessionId)
    try {
      const res = await window.api.appIsolation.capture(sessionId)
      if (!res.ok) setError(res.error || '画面刷新失败')
      await refresh()
    } finally {
      setBusyId(null)
    }
  }

  const handleRelease = async (sessionId: string): Promise<void> => {
    setBusyId(sessionId)
    try {
      await window.api.appIsolation.release(sessionId)
      await refresh()
    } finally {
      setBusyId(null)
    }
  }

  const attachedHwnds = new Set(sessions.map((s) => s.hwnd))
  const candidates = windows.filter((w) => !attachedHwnds.has(w.hwnd)).slice(0, 8)

  return (
    <div className="space-y-3 rounded-card border border-border-subtle bg-bg-surface-soft p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-control border border-accent/30 bg-accent/10 text-accent">
            <Layers size={14} />
          </div>
          <div>
            <div className="text-xs font-semibold text-text-primary">独立应用隔离舱（国产软件·不抢屏幕）</div>
            <p className="text-caption text-text-muted">
              通过 PrintWindow 单独截取微信/千牛/WPS/钉钉等软件画面，走 UIA + PostMessage 后台静默操作
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <div className="rail-tray inline-flex items-center gap-0.5 p-0.5">
            {([
              { id: 'background-zorder', label: '后台置底' },
              { id: 'offscreen-park', label: '离屏停放' },
            ] as const).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setMode(item.id)}
                className={`rounded-control px-2 py-0.5 text-caption transition-colors ${
                  mode === item.id ? 'rail-active font-medium text-text-primary' : 'text-text-muted hover:text-text-primary'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void refresh()}
            className="inline-flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface px-2 py-1 text-caption text-text-secondary hover:border-accent/40 hover:text-accent disabled:opacity-40"
          >
            <RefreshCw size={11} className={loading ? 'animate-spin' : ''} />
            刷新窗口
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-control border border-state-error/30 bg-state-error/10 px-2.5 py-1.5 text-caption text-state-error">
          {error}
        </div>
      )}

      {/* 已隔离接管的应用画中画卡片 */}
      {sessions.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {sessions.map((s) => (
            <div key={s.id} className="overflow-hidden rounded-control border border-accent/30 bg-bg-surface">
              <div className="flex items-center justify-between gap-2 border-b border-border-subtle px-2.5 py-1.5">
                <div className="min-w-0">
                  <div className="truncate text-xs font-medium text-text-primary">{s.title}</div>
                  <div className="text-caption text-text-muted">
                    {s.appName} · {s.width}×{s.height} · {s.mode === 'offscreen-park' ? '离屏隔离' : '后台置底'}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    disabled={busyId === s.id}
                    onClick={() => void handleCapture(s.id)}
                    className="rounded-control border border-border-subtle p-1 text-text-secondary hover:border-accent/40 hover:text-accent disabled:opacity-40"
                    title="单独刷新此软件画面（不抢屏）"
                  >
                    <Camera size={12} />
                  </button>
                  <button
                    type="button"
                    disabled={busyId === s.id}
                    onClick={() => void handleRelease(s.id)}
                    className="rounded-control border border-border-subtle p-1 text-text-secondary hover:border-state-error/40 hover:text-state-error disabled:opacity-40"
                    title="归还窗口至原桌面位置"
                  >
                    <Undo2 size={12} />
                  </button>
                </div>
              </div>

              {s.lastScreenshot && (
                <div className="relative flex h-32 items-center justify-center bg-bg-surface-soft p-1.5">
                  <img
                    src={s.lastScreenshot}
                    alt={s.title}
                    className="max-h-full max-w-full rounded-control object-contain"
                  />
                </div>
              )}

              <div className="flex items-center justify-between border-t border-border-subtle px-2.5 py-1.5">
                <span className="text-caption text-state-success">后台隔离运行中</span>
                <button
                  type="button"
                  onClick={() =>
                    onSendPrompt(
                      `请使用 computer_use 的独立应用隔离通道（session="${s.id}"，软件「${s.title}」），先调用 isolated_capture 和 isolated_ui_tree 观察画面，然后在后台静默帮我完成以下操作（全程不要抢占我的前台屏幕）：`,
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2.5 py-0.5 text-caption font-medium text-accent hover:bg-accent/25"
                >
                  <Play size={10} />
                  后台交给 Agent
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 可一键接管的运行中软件列表 */}
      <div className="space-y-1.5">
        <div className="text-caption font-medium text-text-muted">
          选择运行中的软件一键单独接管（{candidates.length} 个可选）
        </div>
        {candidates.length === 0 ? (
          <div className="rounded-control border border-border-subtle bg-bg-surface px-3 py-2 text-caption text-text-muted">
            {loading ? '正在扫描本机软件窗口…' : '暂无可接管的新窗口，请先打开微信 / 千牛 / WPS 等软件后点刷新'}
          </div>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {candidates.map((w) => (
              <button
                key={w.hwnd}
                type="button"
                disabled={busyId === w.hwnd}
                onClick={() => void handleAttach(w.hwnd)}
                className="inline-flex max-w-[230px] items-center gap-1.5 rounded-control border border-border-subtle bg-bg-surface px-2.5 py-1 text-caption text-text-secondary transition-colors hover:border-accent/40 hover:text-accent disabled:opacity-40"
                title={`点击将「${w.title}」(${w.appName}) 单独接管至后台隔离舱`}
              >
                <AppWindow size={11} className="shrink-0 text-text-muted" />
                <span className="truncate">{w.title}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
