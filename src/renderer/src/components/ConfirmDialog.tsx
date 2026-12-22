import type React from 'react'
import { useState } from 'react'
import { AlertTriangle } from 'lucide-react'

interface ConfirmDialogProps {
  open: boolean
  title: string
  message: string
  onConfirm: () => void
  onCancel: () => void
  /**
   * 用户勾选「不再提示」并确认时调用 —— 由调用方把自动化等级切到「完全访问」。
   * 以前这个勾选写的是 sessionStorage 的一个私标记，等于开了第二套真相；
   * 现在统一走等级，这样输入框里选了什么，弹窗行为就跟着变什么。
   */
  onRemember?: () => void
}

/**
 * ConfirmDialog — 敏感操作确认弹窗
 * 用于电脑操作、文件写入、终端命令等敏感操作的确认
 */
export function ConfirmDialog({ open, title, message, onConfirm, onCancel, onRemember }: ConfirmDialogProps): React.ReactElement | null {
  const [remember, setRemember] = useState(false)

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[6px] animate-fade-in"
      onClick={onCancel}
    >
      <div
        className="glass-panel mx-4 w-full max-w-md p-6 animate-fade-scale"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-start gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-card border border-state-warning/25 bg-state-warning/10 text-state-warning">
            <AlertTriangle size={17} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 className="text-sm font-semibold text-text-primary">{title}</h3>
            <p className="mt-1 text-xs leading-relaxed text-text-secondary">{message}</p>
          </div>
        </div>

        <label className="mb-5 flex cursor-pointer items-start gap-2.5 rounded-card border border-border-subtle bg-bg-surface-soft px-3.5 py-2.5 text-xs text-text-secondary">
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
            className="mt-0.5 h-3.5 w-3.5 shrink-0 rounded-control border-border text-accent focus:ring-accent"
          />
          <span>
            不再提示
            <span className="mt-0.5 block text-caption text-text-muted">
              会把自动化等级切换为「完全访问」，后续所有操作都不再询问
            </span>
          </span>
        </label>

        <div className="flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="btn-ghost rounded-card px-4 py-2 text-xs font-medium"
          >
            取消
          </button>
          <button
            type="button"
            onClick={() => { if (remember) onRemember?.(); onConfirm() }}
            className="btn-liquid rounded-card px-4 py-2 text-xs font-medium"
          >
            确认执行
          </button>
        </div>
      </div>
    </div>
  )
}
