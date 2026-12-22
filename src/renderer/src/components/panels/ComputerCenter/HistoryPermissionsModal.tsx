import { useState } from 'react'
import { X, Shield, Plus, Globe, AppWindow } from 'lucide-react'
import type { ComputerHistoryConfig, HistoryPermissionMode, ObservedAppInfo } from '@shared/types'

interface HistoryPermissionsModalProps {
  config: ComputerHistoryConfig
  observedApps: ObservedAppInfo[]
  onSave: (patch: Partial<ComputerHistoryConfig>) => Promise<void>
  onClose: () => void
}

/** 应用与网站排除/纳入权限选择器 */
export function HistoryPermissionsModal({
  config,
  observedApps,
  onSave,
  onClose,
}: HistoryPermissionsModalProps): React.ReactElement {
  const [mode, setMode] = useState<HistoryPermissionMode>(config.permissionMode)
  const [excludedApps, setExcludedApps] = useState<string[]>(config.excludedApps)
  const [includedApps, setIncludedApps] = useState<string[]>(config.includedApps)
  const [excludedDomains, setExcludedDomains] = useState<string[]>(config.excludedDomains)
  const [appInput, setAppInput] = useState('')
  const [domainInput, setDomainInput] = useState('')
  const [saving, setSaving] = useState(false)

  const activeApps = mode === 'exclude' ? excludedApps : includedApps
  const setActiveApps = mode === 'exclude' ? setExcludedApps : setIncludedApps

  const toggleApp = (name: string): void => {
    const clean = name.trim().toLowerCase()
    if (!clean) return
    setActiveApps((prev) =>
      prev.some((a) => a.toLowerCase() === clean)
        ? prev.filter((a) => a.toLowerCase() !== clean)
        : [...prev, clean]
    )
  }

  const addApp = (): void => {
    const clean = appInput.trim().toLowerCase()
    if (!clean) return
    if (!activeApps.some((a) => a.toLowerCase() === clean)) {
      setActiveApps([...activeApps, clean])
    }
    setAppInput('')
  }

  const addDomain = (): void => {
    const clean = domainInput.trim().toLowerCase()
    if (!clean) return
    if (!excludedDomains.includes(clean)) {
      setExcludedDomains([...excludedDomains, clean])
    }
    setDomainInput('')
  }

  const handleConfirm = async (): Promise<void> => {
    setSaving(true)
    try {
      await onSave({
        permissionMode: mode,
        excludedApps,
        includedApps,
        excludedDomains,
      })
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-[6px] animate-fade-in"
      onClick={onClose}
    >
      <div
        className="glass-panel flex max-h-[80vh] w-[520px] max-w-[92vw] flex-col overflow-hidden animate-fade-scale"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-border-subtle px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Shield size={16} className="text-accent" />
            <h3 className="text-[15px] font-semibold text-text-primary">应用与网站记录权限</h3>
          </div>
          <button type="button" onClick={onClose} className="icon-btn rounded-control p-1.5" aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4">
          <div className="flex rounded-card border border-border-subtle bg-bg-surface-soft p-0.5">
            {([
              { id: 'exclude', label: '排除以下应用（黑名单）' },
              { id: 'include', label: '仅记录以下应用（白名单）' },
            ] as const).map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setMode(tab.id)}
                className={`flex-1 rounded-control py-1.5 text-xs font-medium transition-colors ${
                  mode === tab.id ? 'bg-bg-surface font-semibold text-text-primary' : 'text-text-muted hover:text-text-primary'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="space-y-2">
            <div className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">
              <AppWindow size={13} className="text-accent" />
              <span>{mode === 'exclude' ? '排除的应用进程或标题关键词' : '允许记录的应用列表'}</span>
            </div>
            <div className="flex gap-2">
              <input
                value={appInput}
                onChange={(e) => setAppInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') addApp() }}
                placeholder="输入进程或应用名，如 wechat、1password"
                className="flex-1 rounded-control border border-border-subtle bg-bg-input px-2.5 py-1.5 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
              />
              <button
                type="button"
                onClick={addApp}
                className="flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface px-2.5 py-1.5 text-xs text-text-secondary hover:border-accent/40 hover:text-accent"
              >
                <Plus size={12} />添加
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {activeApps.map((app) => (
                <span key={app} className="inline-flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface-soft px-2 py-0.5 text-caption text-text-primary">
                  {app}
                  <button type="button" onClick={() => toggleApp(app)} className="text-text-muted hover:text-state-error" aria-label={`移除 ${app}`}>
                    <X size={11} />
                  </button>
                </span>
              ))}
              {activeApps.length === 0 && (
                <span className="text-caption text-text-muted">暂无条目</span>
              )}
            </div>

            {observedApps.length > 0 && (
              <div className="pt-1">
                <p className="mb-1.5 text-caption text-text-muted">本机最近检测到的应用（点击快速添加/取消）：</p>
                <div className="flex flex-wrap gap-1.5">
                  {observedApps.slice(0, 14).map((app) => {
                    const checked = activeApps.some((a) => a.toLowerCase() === app.name.toLowerCase())
                    return (
                      <button
                        key={app.name}
                        type="button"
                        onClick={() => toggleApp(app.name)}
                        title={app.lastWindowTitle}
                        className={`rounded-control border px-2 py-0.5 text-caption transition-colors ${
                          checked
                            ? 'border-accent/40 bg-accent/15 text-accent font-medium'
                            : 'border-border-subtle bg-bg-surface text-text-secondary hover:border-border-hover'
                        }`}
                      >
                        {app.name}
                      </button>
                    )
                  })}
                </div>
              </div>
            )}
          </div>

          <div className="space-y-2 border-t border-border-subtle pt-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-text-secondary">
              <Globe size={13} className="text-accent" />
              <span>始终排除的网站域名或关键词</span>
            </div>
            <div className="flex gap-2">
              <input
                value={domainInput}
                onChange={(e) => setDomainInput(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') addDomain() }}
                placeholder="如 bank.com、alipay.com"
                className="flex-1 rounded-control border border-border-subtle bg-bg-input px-2.5 py-1.5 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
              />
              <button
                type="button"
                onClick={addDomain}
                className="flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface px-2.5 py-1.5 text-xs text-text-secondary hover:border-accent/40 hover:text-accent"
              >
                <Plus size={12} />添加
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {excludedDomains.map((dom) => (
                <span key={dom} className="inline-flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface-soft px-2 py-0.5 text-caption text-text-primary">
                  {dom}
                  <button
                    type="button"
                    onClick={() => setExcludedDomains((prev) => prev.filter((d) => d !== dom))}
                    className="text-text-muted hover:text-state-error"
                    aria-label={`移除 ${dom}`}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))}
            </div>
          </div>

          <p className="rounded-control bg-bg-surface-soft px-3 py-2 text-caption text-text-muted">
            隐私保护：系统始终内置屏蔽密码管理器（1Password / Bitwarden / KeePass）与浏览器无痕窗口，且绝不落盘原始截图。
          </p>
        </div>

        <div className="flex justify-end gap-2 border-t border-border-subtle bg-bg-surface px-6 py-3.5">
          <button type="button" onClick={onClose} className="btn-ghost rounded-card px-4 py-2 text-xs font-medium">
            取消
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={() => void handleConfirm()}
            className="btn-liquid rounded-card px-4 py-2 text-xs font-medium disabled:opacity-50"
          >
            {saving ? '保存中…' : '应用规则'}
          </button>
        </div>
      </div>
    </div>
  )
}
