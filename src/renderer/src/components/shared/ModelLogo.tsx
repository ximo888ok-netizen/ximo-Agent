import { Cpu, Server } from 'lucide-react'
import { resolveModelLogo, resolveProviderLogo } from '@renderer/lib/model-logo'

interface ModelLogoProps {
  model?: string | null
  providerId?: string
  providerName?: string
  baseUrl?: string
  size?: number
  className?: string
  /** 无匹配时的兜底图标风格 */
  fallback?: 'cpu' | 'server'
}

/**
 * ModelLogo — 统一模型品牌矢量 Logo 组件
 *
 * 自动按模型 ID（支持 OpenRouter / 硅基流动 / OneAPI 等任意命名格式）识别市面主流模型品牌，
 * 未知自定义模型则自动回退到所属服务商品牌 Logo；单色 SVG 自动适配亮/暗色主题。
 */
export function ModelLogo({
  model,
  providerId,
  providerName,
  baseUrl,
  size = 14,
  className = '',
  fallback = 'cpu',
}: ModelLogoProps): React.ReactElement {
  const logo = resolveModelLogo(model, { providerId, providerName, baseUrl })

  if (logo) {
    return (
      <img
        src={logo.src}
        alt={logo.brand}
        title={logo.brand}
        width={size}
        height={size}
        draggable={false}
        style={{ width: size, height: size }}
        className={`inline-block shrink-0 select-none object-contain ${
          logo.monochrome ? 'opacity-85 dark:invert dark:opacity-90' : ''
        } ${className}`}
      />
    )
  }

  const FallbackIcon = fallback === 'server' ? Server : Cpu
  return <FallbackIcon size={size} className={`shrink-0 text-text-muted ${className}`} />
}

interface ProviderLogoProps {
  id?: string
  name?: string
  baseUrl?: string
  models?: string[]
  size?: number
  className?: string
}

/** ProviderLogo — 服务商分组头 / 设置页服务商卡片品牌 Logo */
export function ProviderLogo({
  id,
  name,
  baseUrl,
  models,
  size = 15,
  className = '',
}: ProviderLogoProps): React.ReactElement {
  const logo = resolveProviderLogo({ id, name, baseUrl, models })

  if (logo) {
    return (
      <img
        src={logo.src}
        alt={logo.brand}
        title={logo.brand}
        width={size}
        height={size}
        draggable={false}
        style={{ width: size, height: size }}
        className={`inline-block shrink-0 select-none object-contain ${
          logo.monochrome ? 'opacity-85 dark:invert dark:opacity-90' : ''
        } ${className}`}
      />
    )
  }

  return <Server size={size} className={`shrink-0 text-text-muted ${className}`} />
}
