import { useState, useEffect, useRef, useMemo } from 'react'
import { X, HelpCircle, FileCheck, Check, XCircle, Circle, CheckCircle2, MessageSquareText } from 'lucide-react'
import { parseQuestion, type ParsedQuestion } from '@renderer/components/planSpec/parseQuestion'

interface UserInputRequest {
  requestId?: string
  type: 'ask' | 'review'
  title: string
  content: string
}

/**
 * PlanSpecDialog — Plan 提问 / Spec 审核弹窗
 *
 * 由 Agent 通过 plan_ask / spec_review 工具触发：
 * - type='ask'：向用户提问，自动检测问题类型并渲染对应 UI
 *   - 选择题（A/B/C 选项）→ 可点击的单选卡片
 *   - 确认题（请确认...？）→ 接受/拒绝按钮
 *   - 开放题 → 文本输入框
 *   所有类型均附带自定义输入框，方便用户补充
 * - type='review'：展示规范文档，用户审核后确认或打回
 */
export function PlanSpecDialog(): React.ReactElement | null {
  const [queue, setQueue] = useState<UserInputRequest[]>([])
  const request = queue[0] ?? null
  const [response, setResponse] = useState('')
  const [selectedOption, setSelectedOption] = useState<number | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    const cleanup = window.api.userInput.onRequest((data) => {
      setQueue((prev) => [...prev, data])
    })
    return cleanup
  }, [])

  // 每次切换到队首新请求时清空上次草稿并自动聚焦输入框
  useEffect(() => {
    if (request) {
      setResponse('')
      setSelectedOption(null)
      const t = setTimeout(() => textareaRef.current?.focus(), 100)
      return () => clearTimeout(t)
    }
    return undefined
  }, [request])

  // 解析 ask 类型的问题
  const parsed: ParsedQuestion | null = useMemo(() => {
    if (!request || request.type !== 'ask') return null
    return parseQuestion(request.content)
  }, [request])

  const popAndRespond = (payload: { confirmed: boolean; response?: string }): void => {
    const current = queue[0]
    if (!current) return
    window.api.userInput.respond({ ...payload, requestId: current.requestId })
    setQueue((prev) => prev.slice(1))
  }

  const handleConfirm = (): void => {
    popAndRespond({ confirmed: true, response: response.trim() || undefined })
  }

  const handleReject = (): void => {
    popAndRespond({ confirmed: false, response: response.trim() || undefined })
  }

  const handleClose = (): void => {
    popAndRespond({ confirmed: false })
  }

  // 选择题提交
  const handleChoiceSubmit = (): void => {
    if (selectedOption === null) return
    const opt = parsed?.kind === 'choice' ? parsed.options[selectedOption] : null
    if (!opt) return
    let text = `${opt.label}. ${opt.text}`
    if (response.trim()) {
      text += `\n\n补充：${response.trim()}`
    }
    popAndRespond({ confirmed: true, response: text })
  }

  // 确认题 — 接受
  const handleAccept = (): void => {
    popAndRespond({ confirmed: true, response: response.trim() || undefined })
  }

  // 确认题 — 拒绝
  const handleDecline = (): void => {
    const text = response.trim() || '用户拒绝了方案'
    popAndRespond({ confirmed: false, response: text })
  }

  if (!request) return null

  const isAsk = request.type === 'ask'
  const isChoice = parsed?.kind === 'choice'
  const isConfirm = parsed?.kind === 'confirm'

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 backdrop-blur-[6px] animate-fade-in"
      onClick={handleClose}
    >
      <div
        className="glass-panel flex h-[76vh] w-[760px] max-w-[94vw] flex-col overflow-hidden animate-fade-scale"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 标题栏 */}
        <div className="flex items-center justify-between border-b border-border-subtle px-6 py-4">
          <div className="flex items-center gap-3">
            <div className={`flex h-9 w-9 items-center justify-center rounded-card border ${
              isAsk
                ? 'border-accent/25 bg-accent/10 text-accent'
                : 'border-state-success/25 bg-state-success/10 text-state-success'
            }`}>
              {isAsk ? <HelpCircle size={17} /> : <FileCheck size={17} />}
            </div>
            <div>
              <h2 className="text-[15px] font-semibold text-text-primary">
                {request.title}
                {queue.length > 1 && (
                  <span className="ml-2 rounded-full bg-accent/15 px-2 py-0.5 font-mono text-[11px] font-medium text-accent">
                    1/{queue.length}
                  </span>
                )}
              </h2>
              <p className="mt-0.5 text-xs text-text-muted">
                {isAsk ? 'Agent 需要你的回答才能继续' : '请审核以下规范文档，确认后 Agent 将严格执行'}
              </p>
            </div>
          </div>
          <button type="button" onClick={handleClose} aria-label="关闭" className="icon-btn rounded-control p-1.5">
            <X size={16} />
          </button>
        </div>

        {/* 内容区 */}
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-4">
          {/* ── 问题正文 / 规范文档 ── */}
          <div className="max-h-[40vh] overflow-y-auto rounded-card border border-border-subtle bg-bg-surface-soft px-4 py-3.5">
            <pre className="whitespace-pre-wrap break-words text-sm leading-relaxed text-text-primary" style={{ fontFamily: 'inherit' }}>
              {isChoice ? parsed!.body || request.content : request.content}
            </pre>
          </div>

          {/* ── 选择题选项卡片 ── */}
          {isChoice && parsed!.kind === 'choice' && (
            <div className="mt-3.5 space-y-2">
              {parsed!.options.map((opt, i) => (
                <button
                  type="button"
                  key={i}
                  onClick={() => setSelectedOption(i)}
                  className={`flex w-full items-start gap-3 rounded-card border px-4 py-2.5 text-left text-sm transition-colors duration-fast ${
                    selectedOption === i
                      ? 'border-accent/45 bg-accent/10 text-text-primary'
                      : 'border-border-subtle bg-bg-surface-soft text-text-secondary hover:border-border-DEFAULT hover:bg-bg-surface'
                  }`}
                >
                  <div className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors ${
                    selectedOption === i ? 'border-accent bg-accent' : 'border-border-DEFAULT bg-bg-surface'
                  }`}>
                    {selectedOption === i && <Check size={11} className="text-white" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <span className="mr-1.5 font-mono font-medium text-accent">{opt.label}.</span>
                    <span>{opt.text}</span>
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* ── 确认题：接受/拒绝按钮 ── */}
          {isConfirm && (
            <div className="mt-3.5 grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={handleAccept}
                className="flex items-center justify-center gap-2 rounded-card border border-state-success/30 bg-state-success/10 px-4 py-3 text-sm font-medium text-state-success transition-colors duration-fast hover:border-state-success/45 hover:bg-state-success/15 active:scale-[0.98]"
              >
                <CheckCircle2 size={16} />
                接受方案
              </button>
              <button
                type="button"
                onClick={handleDecline}
                className="flex items-center justify-center gap-2 rounded-card border border-state-error/30 bg-state-error/10 px-4 py-3 text-sm font-medium text-state-error transition-colors duration-fast hover:border-state-error/45 hover:bg-state-error/15 active:scale-[0.98]"
              >
                <XCircle size={16} />
                拒绝方案
              </button>
            </div>
          )}

          {/* ── 自定义输入框 — 所有类型都显示 ── */}
          <div className="mt-3">
            <div className="mb-1.5 flex items-center gap-1.5 text-caption text-text-muted">
              <MessageSquareText size={11} />
              <span>{isChoice ? '补充说明（可选）— 选择选项后可追加其他想法' : isConfirm ? '修改意见（可选）— 拒绝时填写具体原因' : '在此输入你的回答...（Ctrl+Enter 发送）'}</span>
            </div>
            <textarea
              ref={textareaRef}
              value={response}
              onChange={(e) => setResponse(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault()
                  if (isChoice) {
                    if (selectedOption !== null) handleChoiceSubmit()
                  } else if (isConfirm) {
                    handleAccept()
                  } else {
                    handleConfirm()
                  }
                }
              }}
              placeholder={
                isChoice
                  ? '选了选项后还想说点别的？在此输入...'
                  : isConfirm
                    ? '有修改意见？在此输入...'
                    : '输入你的回答...（Ctrl+Enter 发送）'
              }
              rows={isChoice || isConfirm ? 2 : 3}
              className="w-full resize-none rounded-panel border border-border bg-bg-input px-4 py-3 text-sm text-text-primary placeholder:text-text-tertiary focus:border-accent/40 focus-ring focus:ring-1 focus:ring-accent/20"
              style={{ fontFamily: 'inherit', lineHeight: 1.6 }}
            />
          </div>
        </div>

        {/* 底部操作栏 */}
        <div className="flex items-center justify-end gap-2 border-t border-border-subtle px-6 py-3.5">
          {isChoice ? (
            <>
              <button
                type="button"
                onClick={handleClose}
                className="btn-ghost flex items-center gap-1.5 rounded-card px-4 py-2 text-xs font-medium"
              >
                <XCircle size={13} />
                跳过
              </button>
              <button
                type="button"
                onClick={handleChoiceSubmit}
                disabled={selectedOption === null}
                className="btn-liquid flex items-center gap-1.5 rounded-card px-5 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Check size={13} />
                确认选择
              </button>
            </>
          ) : isConfirm ? (
            <button
              type="button"
              onClick={handleClose}
              className="btn-ghost flex items-center gap-1.5 rounded-card px-4 py-2 text-xs font-medium"
            >
              <X size={13} />
              关闭
            </button>
          ) : isAsk ? (
            <>
              <button
                type="button"
                onClick={handleReject}
                className="btn-ghost flex items-center gap-1.5 rounded-card px-4 py-2 text-xs font-medium"
              >
                <XCircle size={13} />
                跳过此问题
              </button>
              <button
                type="button"
                onClick={handleConfirm}
                disabled={!response.trim()}
                className="btn-liquid flex items-center gap-1.5 rounded-card px-5 py-2 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Check size={13} />
                发送回答
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                onClick={handleReject}
                className="btn-ghost flex items-center gap-1.5 rounded-card px-4 py-2 text-xs font-medium"
              >
                <XCircle size={13} />
                打回修改
              </button>
              <button
                type="button"
                onClick={handleConfirm}
                className="btn-liquid flex items-center gap-1.5 rounded-card px-5 py-2 text-xs font-semibold"
              >
                <Check size={13} />
                确认执行
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default PlanSpecDialog
