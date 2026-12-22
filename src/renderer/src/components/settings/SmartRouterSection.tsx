import { Route, ShieldCheck, Repeat } from 'lucide-react'
import type { AppSettings } from '@shared/types'
import { SectionTitle, ToggleRow } from './shared-components'

interface SmartRouterSectionProps {
  local: AppSettings
  update: (patch: Partial<AppSettings>) => void
}

/** 国产多模型智能成本 / 能力 / 容灾路由设置区 */
export function SmartRouterSection({ local, update }: SmartRouterSectionProps): React.ReactElement {
  const cfg = local.smartRouter ?? {
    enabled: false,
    preferFlashForRoutine: true,
    autoFailover: true,
    localPrivacyProviderId: '',
  }

  const patchRouter = (patch: Partial<NonNullable<AppSettings['smartRouter']>>): void => {
    update({
      smartRouter: {
        enabled: cfg.enabled,
        preferFlashForRoutine: cfg.preferFlashForRoutine ?? true,
        autoFailover: cfg.autoFailover ?? true,
        localPrivacyProviderId: cfg.localPrivacyProviderId ?? '',
        ...patch,
      },
    })
  }

  const customProviders = local.providers ?? []

  return (
    <div className="space-y-3">
      <SectionTitle
        title="国产多模型智能路由与容灾"
        desc="按意图自动分流降本、429/超时熔断切国产备胎，并支持涉密任务强制走端侧本地模型"
      />

      <ToggleRow
        icon={<Route size={16} />}
        label="启用智能成本与容灾路由"
        desc="开启后自动识别桌面/常规任务下沉 V4.1-Flash，/plan 与深度架构自动升档 V4 Pro"
        active={cfg.enabled}
        onToggle={() => patchRouter({ enabled: !cfg.enabled })}
        activeText="已开启 · 智能调度中"
        inactiveText="已关闭 · 严格使用手动选定模型"
      />

      {cfg.enabled && (
        <div className="space-y-2.5 rounded-card border border-border-subtle bg-bg-surface-soft p-3">
          <label className="flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              checked={cfg.preferFlashForRoutine !== false}
              onChange={(e) => patchRouter({ preferFlashForRoutine: e.target.checked })}
              className="mt-0.5 accent-accent"
            />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-medium text-text-primary">常规与桌面交互自动下沉 V4.1-Flash</div>
              <div className="text-caption text-text-muted">
                截图、桌面操控、摘要翻译优先走 DeepSeek-V4.1-Flash-1214；/plan / 架构重构自动升档 V4 Pro
              </div>
            </div>
          </label>

          <label className="flex cursor-pointer items-start gap-2.5">
            <input
              type="checkbox"
              checked={cfg.autoFailover !== false}
              onChange={(e) => patchRouter({ autoFailover: e.target.checked })}
              className="mt-0.5 accent-accent"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1 text-xs font-medium text-text-primary">
                <Repeat size={12} className="text-accent" />
                429 / 5xx / 超时熔断自动切备胎
              </div>
              <div className="text-caption text-text-muted">
                主通道限流或宕机时自动熔断 60 秒并切换至已配置的国产备用服务商（如通义 / 智谱 / 豆包）
              </div>
            </div>
          </label>

          <div className="flex items-center justify-between gap-3 border-t border-border-subtle pt-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1 text-xs font-medium text-text-primary">
                <ShieldCheck size={12} className="text-state-success" />
                涉密/敏感提示词端侧隐私通道
              </div>
              <div className="text-caption text-text-muted">
                含「涉密 / 私钥 / 仅本地处理」时强制路由至所选本地模型服务商（Ollama / LM Studio）
              </div>
            </div>
            <select
              value={cfg.localPrivacyProviderId ?? ''}
              onChange={(e) => patchRouter({ localPrivacyProviderId: e.target.value || undefined })}
              className="w-40 shrink-0 rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent/40"
            >
              <option value="">不指定（不拦截）</option>
              {customProviders.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>
        </div>
      )}
    </div>
  )
}
