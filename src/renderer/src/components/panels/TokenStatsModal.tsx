import { useEffect, useMemo, useState } from 'react'
import { BarChart3, X, TrendingUp, Coins, Route, Gauge } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import type { Mode } from '@shared/types'
import type { RouterTelemetryStats } from '@shared/preload-api/innovations'

const MODE_LABELS: Record<Mode, string> = {
  office: '办公',
  coding: '编程',
  design: '设计'
}

const MODE_COLORS: Record<Mode, string> = {
  office: 'text-state-info',
  coding: 'text-state-success',
  design: 'text-accent'
}

/** Token 统计面板 — 汇总全量对话的 token 用量 */
export function TokenStatsModal(): React.ReactElement | null {
  const show = useStore((s) => s.showTokenStats)
  const setShow = useStore((s) => s.setShowTokenStats)
  const conversations = useStore((s) => s.conversations)
  const [routerStats, setRouterStats] = useState<RouterTelemetryStats | null>(null)

  useEffect(() => {
    if (!show) return
    void window.api.router.getStats().then(setRouterStats).catch(() => setRouterStats(null))
  }, [show])

  const stats = useMemo(() => {
    let totalTokens = 0
    let totalPrompt = 0
    let totalCompletion = 0
    let totalMessages = 0
    let totalAssistant = 0
    let speedSum = 0
    let speedCount = 0
    const byMode: Record<string, number> = { office: 0, coding: 0, design: 0 }
    const byDay: Record<string, number> = {}

    for (const conv of conversations) {
      totalPrompt += conv.promptTokens ?? 0
      const convComp = conv.completionTokens ?? (
        (conv.totalTokens ?? 0) > (conv.promptTokens ?? 0)
          ? (conv.totalTokens ?? 0) - (conv.promptTokens ?? 0)
          : 0
      )
      totalCompletion += convComp
      if (conv.lastTokensPerSec && conv.lastTokensPerSec > 0) {
        speedSum += conv.lastTokensPerSec
        speedCount++
      }
      for (const msg of conv.messages) {
        totalMessages++
        if (msg.role === 'assistant') totalAssistant++
        if (msg.tokens) {
          totalTokens += msg.tokens
          byMode[conv.mode] = (byMode[conv.mode] ?? 0) + msg.tokens
          const day = new Date(msg.timestamp).toLocaleDateString('zh-CN')
          byDay[day] = (byDay[day] ?? 0) + msg.tokens
        }
      }
    }

    const avgTokensPerSec = speedCount > 0 ? Number((speedSum / speedCount).toFixed(1)) : 0
    const sortedDays = Object.entries(byDay).sort((a, b) => b[1] - a[1]).slice(0, 7)
    const maxDayTokens = sortedDays.length > 0 ? sortedDays[0][1] : 1

    return {
      totalTokens, totalPrompt, totalCompletion, avgTokensPerSec,
      totalMessages, totalAssistant, byMode, sortedDays, maxDayTokens,
    }
  }, [conversations])

  if (!show) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[6px] animate-fade-in"
      onClick={() => setShow(false)}
    >
      <div
        className="glass-panel mx-4 w-full max-w-xl p-6 animate-fade-scale"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 标题栏 */}
        <div className="mb-5 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-card border border-border-subtle bg-bg-surface-soft text-accent">
              <BarChart3 size={16} />
            </div>
            <div>
              <h3 className="text-[15px] font-semibold text-text-primary">Token 用量统计</h3>
              <p className="text-xs text-text-muted">会话累计消耗、生成速率与智能路由遥测</p>
            </div>
          </div>
          <button type="button" onClick={() => setShow(false)} className="icon-btn rounded-control p-1.5" aria-label="关闭">
            <X size={16} />
          </button>
        </div>

        {/* 汇总卡片 */}
        <div className="mb-5 grid grid-cols-3 gap-2.5">
          <div className="rounded-card border border-border-subtle bg-bg-surface-soft p-3.5 text-center">
            <Coins size={15} className="mx-auto mb-1.5 text-accent" />
            <div className="font-mono text-lg font-semibold tabular-nums text-text-primary">{stats.totalTokens.toLocaleString()}</div>
            <div className="mt-0.5 text-caption text-text-muted">总 Tokens</div>
          </div>
          <div className="rounded-card border border-border-subtle bg-bg-surface-soft p-3.5 text-center">
            <TrendingUp size={15} className="mx-auto mb-1.5 text-state-info" />
            <div className="font-mono text-xs font-semibold tabular-nums leading-7 text-text-primary">
              {stats.totalPrompt.toLocaleString()} / {stats.totalCompletion.toLocaleString()}
            </div>
            <div className="mt-0.5 text-caption text-text-muted">输入 / 输出</div>
          </div>
          <div className="rounded-card border border-border-subtle bg-bg-surface-soft p-3.5 text-center">
            <Gauge size={15} className="mx-auto mb-1.5 text-state-success" />
            <div className="font-mono text-lg font-semibold tabular-nums text-text-primary">
              {stats.avgTokensPerSec > 0 ? `${stats.avgTokensPerSec}` : '—'}
            </div>
            <div className="mt-0.5 text-caption text-text-muted">均速 tok/s</div>
          </div>
        </div>

        {/* 国产智能路由真实省钱与容灾遥测 */}
        {routerStats && (
          <div className="mb-5 rounded-card border border-border-subtle bg-bg-surface-soft p-3">
            <div className="mb-2 flex items-center justify-between">
              <div className="flex items-center gap-1.5 text-caption font-semibold uppercase tracking-wider text-text-secondary">
                <Route size={12} className="text-accent" />
                <span>智能路由与容灾遥测</span>
              </div>
              <span className="font-mono text-xs font-semibold tabular-nums text-state-success">
                已省约 ¥{routerStats.estimatedSavedCny.toFixed(2)}
              </span>
            </div>
            <div className="grid grid-cols-4 gap-2 text-center">
              <div className="rounded-control bg-bg-surface px-2 py-1.5">
                <div className="font-mono text-sm font-semibold tabular-nums text-text-primary">{routerStats.totalRouted}</div>
                <div className="text-caption text-text-muted">智能路由</div>
              </div>
              <div className="rounded-control bg-bg-surface px-2 py-1.5">
                <div className="font-mono text-sm font-semibold tabular-nums text-accent">{routerStats.flashOffloaded}</div>
                <div className="text-caption text-text-muted">Flash 降本</div>
              </div>
              <div className="rounded-control bg-bg-surface px-2 py-1.5">
                <div className="font-mono text-sm font-semibold tabular-nums text-state-info">{routerStats.privacyLocal}</div>
                <div className="text-caption text-text-muted">端侧隐私</div>
              </div>
              <div className="rounded-control bg-bg-surface px-2 py-1.5">
                <div className="font-mono text-sm font-semibold tabular-nums text-state-warning">{routerStats.failoverCount}</div>
                <div className="text-caption text-text-muted">容灾切备</div>
              </div>
            </div>
          </div>
        )}

        {/* 按模式分布 */}
        <div className="mb-5">
          <h4 className="mb-2 text-caption font-semibold uppercase tracking-wider text-text-muted">按模式分布</h4>
          <div className="space-y-2">
            {(['office', 'coding', 'design'] as Mode[]).map((mode) => {
              const tokens = stats.byMode[mode] ?? 0
              const percent = stats.totalTokens > 0 ? (tokens / stats.totalTokens) * 100 : 0
              return (
                <div key={mode} className="flex items-center gap-2">
                  <span className={`w-10 text-xs font-medium ${MODE_COLORS[mode]}`}>{MODE_LABELS[mode]}</span>
                  <div className="relative h-6 flex-1 overflow-hidden rounded-card bg-bg-surface border border-border-subtle">
                    <div
                      className="absolute inset-y-0 left-0 rounded-card bg-accent/20 transition-[width] duration-slow"
                      style={{ width: `${percent}%` }}
                    />
                    <span className="absolute inset-y-0 left-2 flex items-center text-caption text-text-secondary">
                      {tokens.toLocaleString()} ({percent.toFixed(1)}%)
                    </span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>

        {/* 按天分布 */}
        {stats.sortedDays.length > 0 && (
          <div>
            <h4 className="mb-2 text-caption font-semibold uppercase tracking-wider text-text-muted">近 7 天用量</h4>
            <div className="space-y-1.5">
              {stats.sortedDays.map(([day, tokens]) => (
                <div key={day} className="flex items-center gap-2">
                  <span className="w-20 text-caption text-text-muted">{day}</span>
                  <div className="relative h-4 flex-1 overflow-hidden rounded-control bg-bg-surface border border-border-subtle">
                    <div
                      className="absolute inset-y-0 left-0 rounded-control bg-accent/15 transition-[width] duration-slow"
                      style={{ width: `${(tokens / stats.maxDayTokens) * 100}%` }}
                    />
                  </div>
                  <span className="w-16 text-right text-caption text-text-secondary">{tokens.toLocaleString()}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {stats.totalTokens === 0 && (
          <div className="py-6 text-center text-xs text-text-muted">
            暂无 Token 使用记录
          </div>
        )}
      </div>
    </div>
  )
}
