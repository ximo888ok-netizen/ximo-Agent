import { useState, lazy, Suspense } from 'react'
import { Eye, LayoutGrid, Layers } from 'lucide-react'
import { SpinnerBlock } from '@renderer/components/shared/Spinner'

// 懒加载 Code-Native 活体多画板设计画布
const LiveDesignCanvas = lazy(() => import('./LiveDesignCanvas').then(m => ({ default: m.LiveDesignCanvas })))
// 懒加载设计组件/风格面板
const DesignTemplatePanel = lazy(() => import('./DesignTemplatePanel').then(m => ({ default: m.DesignTemplatePanel })))
// 懒加载自由线框拼图画布
const FreeCanvas = lazy(() => import('./free-canvas').then(m => ({ default: m.FreeCanvas })))

/** 设计模式右侧面板 — 活体画布（默认） / 风格与组件库 / 线框拼图 */
export function DesignRightPanel({ hasConversation: _hasConversation }: { hasConversation: boolean }): React.ReactElement {
  const [rightView, setRightView] = useState<'live' | 'templates' | 'wireframe'>('live')

  return (
    <aside className="flex h-full w-full flex-col">
      <div className="flex h-11 shrink-0 items-center border-b border-border-subtle bg-bg-surface px-2">
        <div className="rail-tray flex w-full items-center gap-0.5 p-0.5">
          <button
            type="button"
            onClick={() => setRightView('live')}
            className={`flex flex-1 items-center justify-center gap-1 rounded-control px-2 py-1 text-xs font-medium transition-colors ${rightView === 'live' ? 'rail-active font-semibold text-text-primary' : 'text-text-muted hover:text-text-primary'}`}
          >
            <Eye size={12.5} className={rightView === 'live' ? 'text-accent' : ''} />活体画布
          </button>
          <button
            type="button"
            onClick={() => setRightView('templates')}
            className={`flex flex-1 items-center justify-center gap-1 rounded-control px-2 py-1 text-xs font-medium transition-colors ${rightView === 'templates' ? 'rail-active font-semibold text-text-primary' : 'text-text-muted hover:text-text-primary'}`}
          >
            <LayoutGrid size={12.5} className={rightView === 'templates' ? 'text-accent' : ''} />风格组件
          </button>
          <button
            type="button"
            onClick={() => setRightView('wireframe')}
            className={`flex flex-1 items-center justify-center gap-1 rounded-control px-2 py-1 text-xs font-medium transition-colors ${rightView === 'wireframe' ? 'rail-active font-semibold text-text-primary' : 'text-text-muted hover:text-text-primary'}`}
          >
            <Layers size={12.5} className={rightView === 'wireframe' ? 'text-accent' : ''} />拼图
          </button>
        </div>
      </div>

      {rightView === 'live' && (
        <Suspense fallback={<SpinnerBlock className="h-full" />}><LiveDesignCanvas /></Suspense>
      )}
      {rightView === 'templates' && (
        <Suspense fallback={<SpinnerBlock className="h-full" />}><DesignTemplatePanel /></Suspense>
      )}
      {rightView === 'wireframe' && (
        <Suspense fallback={<SpinnerBlock className="h-full" />}><FreeCanvas /></Suspense>
      )}
    </aside>
  )
}
