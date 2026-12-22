import { useState, useEffect, useRef } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { DEEPSEEK_PROVIDER_ID } from '@renderer/lib/providers'
import { DS_MODEL_FLASH, DS_MODEL_PRO } from '@shared/models'
import { resolveModelLogo } from '@renderer/lib/model-logo'
import { ModelLogo, ProviderLogo } from '@renderer/components/shared/ModelLogo'
import type { ModelId, ProviderConfig } from '@shared/types'

/** 内置 DeepSeek 模型选项 */
const DEEPSEEK_OPTIONS: { id: ModelId; label: string; shortLabel: string; desc: string }[] = [
  { id: DS_MODEL_PRO, label: 'DeepSeek V4 Pro', shortLabel: 'V4 Pro', desc: '旗舰版 · 深度推理 · 1M 上下文' },
  { id: DS_MODEL_FLASH, label: 'DeepSeek Flash', shortLabel: 'Flash', desc: 'V4.1-1214 · 并行工具 · Computer Use' }
]

/** 为第三方模型生成真实副标题（品牌 · 上下文窗口 / 服务商名），与内置模型保持一致的双行信息密度 */
function formatCustomModelMeta(model: string, provider: ProviderConfig): string {
  const brand = resolveModelLogo(model)?.brand
  const parts: string[] = []
  if (brand) parts.push(brand)
  if (provider.contextWindowTokens && provider.contextWindowTokens > 0) {
    const ctx = provider.contextWindowTokens >= 1_000_000
      ? `${(provider.contextWindowTokens / 1_000_000).toFixed(provider.contextWindowTokens % 1_000_000 === 0 ? 0 : 1)}M 上下文`
      : `${Math.round(provider.contextWindowTokens / 1000)}K 上下文`
    parts.push(ctx)
  } else {
    parts.push(provider.name)
  }
  return parts.join(' · ')
}

/**
 * 模型选择器 — 两级结构：内置 DeepSeek + 自定义服务商的预设模型。
 * 选中后同时写入 activeProviderId 与 model，所有模型与服务商均自动显示对应官方品牌 Logo。
 */
export function ModelSelector({ compact = false }: { compact?: boolean }): React.ReactElement {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)

  const activeProviderId = settings?.activeProviderId ?? DEEPSEEK_PROVIDER_ID
  const model = settings?.model ?? DS_MODEL_PRO
  const providers = settings?.providers ?? []
  const activeProvider = activeProviderId === DEEPSEEK_PROVIDER_ID
    ? undefined
    : providers.find((p) => p.id === activeProviderId)

  // 当前展示标签：自定义服务商下用模型名，内置用短标签
  const dsOption = DEEPSEEK_OPTIONS.find((o) => o.id === model)
  const displayLabel = activeProvider ? model : (dsOption?.shortLabel ?? 'V4 Pro')

  const select = (providerId: string, modelId: ModelId): void => {
    void updateSettings({ activeProviderId: providerId, model: modelId })
    setOpen(false)
  }

  // 点击外部关闭
  useEffect(() => {
    if (!open) return
    const handler = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [open])

  return (
    <div className="relative" ref={ref}>
      {/* 触发按钮 */}
      <button
        type="button"
        onClick={() => setOpen(!open)}
        title={displayLabel}
        className={
          compact
            ? `flex h-7 cursor-pointer items-center gap-1.5 rounded-control px-2 text-xs font-medium transition-colors duration-fast active:scale-95 ${
                open ? 'bg-bg-surface text-text-primary shadow-elev-1' : 'text-text-secondary hover:bg-bg-surface hover:text-text-primary'
              }`
            : `chip flex cursor-pointer items-center gap-1.5 px-2 py-1 text-caption transition-[color,background-color,border-color,opacity,transform,box-shadow,filter] duration-fast active:scale-95 ${
                open ? 'border-accent/40 text-accent bg-accent/8' : 'text-text-secondary hover:text-text-primary hover:border-border-hover'
              }`
        }
      >
        <ModelLogo
          model={model}
          providerId={activeProviderId}
          providerName={activeProvider?.name}
          baseUrl={activeProvider?.baseUrl}
          size={14}
          fallback={activeProvider ? 'server' : 'cpu'}
        />
        <span className="max-w-[116px] truncate">{displayLabel}</span>
        <ChevronDown size={11.5} className={`shrink-0 transition-transform duration-fast ${open ? 'rotate-180' : ''}`} />
      </button>

      {/* 下拉面板 — 内置与第三方模型统一圆角卡片与双行比例 */}
      {open && (
        <div className="popover-menu absolute bottom-full right-0 z-40 mb-2 w-[268px] max-h-[360px] overflow-y-auto p-1.5 animate-fade-scale">
          {/* DeepSeek 内置 */}
          <div className="flex items-center gap-1.5 px-2.5 pt-1 pb-1 text-caption font-medium text-text-muted">
            <ProviderLogo id={DEEPSEEK_PROVIDER_ID} name="DeepSeek" size={12} />
            <span>DeepSeek（内置）</span>
          </div>
          <div className="space-y-0.5">
            {DEEPSEEK_OPTIONS.map((opt) => {
              const isActive = activeProviderId === DEEPSEEK_PROVIDER_ID && opt.id === model
              return (
                <button
                  type="button"
                  key={opt.id}
                  onClick={() => select(DEEPSEEK_PROVIDER_ID, opt.id)}
                  className={`flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left transition-colors ${
                    isActive ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                  }`}
                >
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-control border border-border-subtle bg-bg-surface">
                    <ModelLogo model={opt.id} providerId={DEEPSEEK_PROVIDER_ID} size={15} />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className={`truncate text-xs font-medium leading-tight ${isActive ? 'text-accent' : 'text-text-primary'}`}>
                      {opt.label}
                    </p>
                    <p className="mt-0.5 truncate text-caption leading-tight text-text-muted">{opt.desc}</p>
                  </div>
                  {isActive && <Check size={13.5} strokeWidth={2.2} className="shrink-0 text-accent" />}
                </button>
              )
            })}
          </div>

          {/* 自定义服务商 */}
          {providers.map((p) => (
            <div key={p.id}>
              <div className="my-1.5 h-px bg-border-subtle" />
              <div className="flex items-center gap-1.5 px-2.5 pt-0.5 pb-1 text-caption font-medium text-text-muted">
                <ProviderLogo id={p.id} name={p.name} baseUrl={p.baseUrl} models={p.models} size={12} />
                <span className="truncate">{p.name}</span>
              </div>
              <div className="space-y-0.5">
                {p.models.map((m) => {
                  const isActive = activeProviderId === p.id && m === model
                  const meta = formatCustomModelMeta(m, p)
                  return (
                    <button
                      type="button"
                      key={`${p.id}:${m}`}
                      onClick={() => select(p.id, m)}
                      className={`flex w-full items-center gap-2.5 rounded-control px-2.5 py-2 text-left transition-colors ${
                        isActive ? 'bg-accent/10 text-accent' : 'text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                      }`}
                    >
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-control border border-border-subtle bg-bg-surface">
                        <ModelLogo
                          model={m}
                          providerId={p.id}
                          providerName={p.name}
                          baseUrl={p.baseUrl}
                          size={15}
                          fallback="server"
                        />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className={`truncate text-xs font-medium leading-tight ${isActive ? 'text-accent' : 'text-text-primary'}`}>
                          {m}
                        </p>
                        <p className="mt-0.5 truncate text-caption leading-tight text-text-muted">{meta}</p>
                      </div>
                      {isActive && <Check size={13.5} strokeWidth={2.2} className="shrink-0 text-accent" />}
                    </button>
                  )
                })}
              </div>
            </div>
          ))}

          {providers.length === 0 && (
            <p className="mt-1 border-t border-border-subtle px-2.5 pt-2 pb-1 text-caption text-text-muted">
              可在 设置 → API 中添加自定义服务商
            </p>
          )}
        </div>
      )}
    </div>
  )
}
