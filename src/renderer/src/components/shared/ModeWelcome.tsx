import { FolderOpen } from 'lucide-react'
import { Icon } from '@renderer/components/Icon'
import { useStore } from '@renderer/store/useStore'
import { getModelLabel, DS_MODEL_FLASH, DS_FLASH_BUILD } from '@shared/models'
import { DEEPSEEK_PROVIDER_ID } from '@renderer/lib/providers'
import { ModelLogo } from './ModelLogo'

interface ModeWelcomeProps {
  /** 模式图标名（ICON_MAP 里的键） */
  icon: string
  /** 模式名称 */
  title: string
  /** 一句话描述 */
  description: string
  /** 已绑定的项目路径 — 有则显示一行只读提示 */
  projectPath?: string
}

/**
 * ModeWelcome — Arc / Linear Studio 空态工作台导语
 *
 * 居中克制排版：顶部微型引擎状态胶囊 + 26px 紧字距标题 + 一行安静副标题，
 * 让视觉重心自然落到下方浮起的 `.composer-dock` 输入台。
 */
export function ModeWelcome({ icon, title, description, projectPath }: ModeWelcomeProps): React.ReactElement {
  const activeModel = useStore((s) => s.settings?.model)
  const activeProviderId = useStore((s) => s.settings?.activeProviderId ?? DEEPSEEK_PROVIDER_ID)
  const activeProvider = useStore((s) => {
    const pid = s.settings?.activeProviderId ?? DEEPSEEK_PROVIDER_ID
    return pid === DEEPSEEK_PROVIDER_ID ? undefined : s.settings?.providers?.find((p) => p.id === pid)
  })
  const modelText = activeModel === DS_MODEL_FLASH
    ? `DeepSeek ${DS_FLASH_BUILD}`
    : getModelLabel(activeModel) || 'DeepSeek'

  return (
    <div className="mx-auto w-full max-w-2xl px-4">
      <div className="wallpaper-scrim flex flex-col items-center gap-3 text-center">
        <span className="inline-flex items-center gap-1.5 rounded-full border border-border-subtle bg-bg-surface-soft px-3 py-1 font-mono text-[11.5px] tabular-nums text-text-secondary">
          <ModelLogo
            model={activeModel}
            providerId={activeProviderId}
            providerName={activeProvider?.name}
            baseUrl={activeProvider?.baseUrl}
            size={13}
          />
          <span>{modelText}</span>
        </span>

        <div className="mt-0.5 flex items-center justify-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-panel border border-border-subtle bg-bg-surface-soft text-accent">
            <Icon name={icon} size={19} />
          </div>
          <h1
            className="text-2xl font-semibold leading-tight text-text-primary"
            style={{ letterSpacing: 'var(--tracking-tight)' }}
          >
            {title}
          </h1>
        </div>

        <p className="max-w-lg text-sm leading-relaxed text-text-secondary">
          {description}
        </p>

        {projectPath && (
          <div className="mt-0.5 inline-flex items-center gap-1.5 rounded-control border border-border-subtle bg-bg-surface-soft px-3 py-1 font-mono text-xs text-text-secondary">
            <FolderOpen size={12.5} className="shrink-0 text-text-muted" />
            <span className="max-w-[320px] truncate">{projectPath.split(/[/\\]/).pop()}</span>
          </div>
        )}
      </div>
    </div>
  )
}
