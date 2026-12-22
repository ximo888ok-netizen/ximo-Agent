import { useEffect, useRef, useState } from 'react'
import { useStore } from '@renderer/store/useStore'

// mermaid 延迟加载 — 首次渲染 mermaid 图表时才动态导入
let mermaidPromise: Promise<typeof import('mermaid')['default']> | null = null
let lastMermaidTheme: 'dark' | 'neutral' | null = null

function loadMermaid(isDark: boolean): Promise<typeof import('mermaid')['default']> {
  const targetTheme = isDark ? 'dark' : 'neutral'
  if (!mermaidPromise) {
    mermaidPromise = import('mermaid').then(({ default: mermaid }) => {
      mermaid.initialize({
        startOnLoad: false,
        theme: targetTheme,
        securityLevel: 'loose',
        fontFamily: 'system-ui, sans-serif'
      })
      lastMermaidTheme = targetTheme
      return mermaid
    })
  } else if (lastMermaidTheme !== targetTheme) {
    return mermaidPromise.then((mermaid) => {
      mermaid.initialize({
        startOnLoad: false,
        theme: targetTheme,
        securityLevel: 'loose',
        fontFamily: 'system-ui, sans-serif'
      })
      lastMermaidTheme = targetTheme
      return mermaid
    })
  }
  return mermaidPromise
}

let renderIndex = 0

interface MermaidBlockProps {
  chart: string
}

export function MermaidBlock({ chart }: MermaidBlockProps): React.ReactElement {
  const containerRef = useRef<HTMLDivElement>(null)
  const [svg, setSvg] = useState<string>('')
  const [error, setError] = useState<string>('')
  const isDark = useStore((s) => s.settings?.theme !== 'light')

  useEffect(() => {
    let cancelled = false
    const id = `mermaid-${renderIndex++}`

    loadMermaid(isDark)
      .then((mermaid) => mermaid.render(id, chart))
      .then(({ svg: result }) => {
        if (!cancelled) {
          setSvg(result)
          setError('')
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setError(e instanceof Error ? e.message : String(e))
        }
      })

    return () => {
      cancelled = true
    }
  }, [chart, isDark])

  if (error) {
    return (
      <div className="my-3 rounded-card border border-state-error/30 bg-state-error/10 p-3 text-sm text-state-error animate-fade-scale">
        <p className="font-semibold mb-1">Mermaid 图表渲染失败</p>
        <pre className="text-xs whitespace-pre-wrap text-state-error/80">{error}</pre>
      </div>
    )
  }

  return (
    <div
      ref={containerRef}
      className="ios-card my-3 flex justify-center overflow-x-auto p-4"
      // eslint-disable-next-line react/no-danger
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  )
}
