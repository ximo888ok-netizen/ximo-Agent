import { useState, lazy, Suspense } from 'react'
import { Eye, LayoutGrid } from 'lucide-react'
import { SpinnerBlock } from '@renderer/components/shared/Spinner'

// 懒加载设计组件/风格面板
const DesignTemplatePanel = lazy(() => import('./DesignTemplatePanel').then(m => ({ default: m.DesignTemplatePanel })))
// 懒加载自由画布面板
const FreeCanvas = lazy(() => import('./free-canvas').then(m => ({ default: m.FreeCanvas })))

/** 设计模式右侧面板 — 自由画布 + 组件库 */
export function DesignRightPanel({ hasConversation: _hasConversation }: { hasConversation: boolean }): React.ReactElement {
  const [rightView, setRightView] = useState<'canvas' | 'templates'>('canvas')

  return (
    <aside className="flex h-full w-full flex-col">
      <div className="flex h-11 shrink-0 items-center border-b border-border-subtle bg-bg-surface px-2.5">
        <div className="rail-tray flex w-full items-center gap-0.5 p-0.5">
          <button
            type="button"
            onClick={() => setRightView('canvas')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-control px-3 py-1 text-xs font-medium transition-colors ${rightView === 'canvas' ? 'rail-active font-semibold text-text-primary' : 'text-text-muted hover:text-text-primary'}`}
          >
            <Eye size={13} className={rightView === 'canvas' ? 'text-accent' : ''} />画布
          </button>
          <button
            type="button"
            onClick={() => setRightView('templates')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-control px-3 py-1 text-xs font-medium transition-colors ${rightView === 'templates' ? 'rail-active font-semibold text-text-primary' : 'text-text-muted hover:text-text-primary'}`}
          >
            <LayoutGrid size={13} className={rightView === 'templates' ? 'text-accent' : ''} />组件
          </button>
        </div>
      </div>

      {rightView === 'templates' && (
        <Suspense fallback={<SpinnerBlock className="h-full" />}><DesignTemplatePanel /></Suspense>
      )}
      {rightView === 'canvas' && (
        <Suspense fallback={<SpinnerBlock className="h-full" />}><FreeCanvas /></Suspense>
      )}
    </aside>
  )
}
