import { useState } from 'react'
import { Plus, Trash2, GitBranch, Layers } from 'lucide-react'
import type { AgentDefinition } from '@shared/agent-definition'

interface TeamRunComposerProps {
  definitions: AgentDefinition[]
  starting: boolean
  onStartTeam: (draft: {
    title: string
    strategy: 'pipeline' | 'parallel'
    steps: Array<{ agentId: string; task: string; outputKey?: string }>
  }) => void
  onClose: () => void
}

interface StepDraft {
  agentId: string
  task: string
  outputKey: string
}

/** 多 Agent 协作编排启动器 — 支持流水线接力（共享黑板）与并行汇聚 */
export function TeamRunComposer({ definitions, starting, onStartTeam, onClose }: TeamRunComposerProps): React.ReactElement {
  const defaultAgent = definitions[0]?.id ?? ''
  const [title, setTitle] = useState('')
  const [strategy, setStrategy] = useState<'pipeline' | 'parallel'>('pipeline')
  const [steps, setSteps] = useState<StepDraft[]>([
    { agentId: defaultAgent, task: '', outputKey: 'step_1' },
    { agentId: definitions[1]?.id ?? defaultAgent, task: '', outputKey: 'step_2' },
  ])

  const updateStep = (idx: number, patch: Partial<StepDraft>): void => {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)))
  }

  const addStep = (): void => {
    if (steps.length >= 6) return
    setSteps((prev) => [...prev, { agentId: defaultAgent, task: '', outputKey: `step_${prev.length + 1}` }])
  }

  const removeStep = (idx: number): void => {
    if (steps.length <= 1) return
    setSteps((prev) => prev.filter((_, i) => i !== idx))
  }

  const validSteps = steps.filter((s) => s.task.trim() && (s.agentId || defaultAgent))
  const canSubmit = !starting && validSteps.length >= 1

  const submit = (): void => {
    if (!canSubmit) return
    onStartTeam({
      title: title.trim() || (strategy === 'pipeline' ? '多 Agent 流水线任务' : '多 Agent 并行汇聚任务'),
      strategy,
      steps: validSteps.map((s) => ({
        agentId: s.agentId || defaultAgent,
        task: s.task.trim(),
        outputKey: s.outputKey.trim() || undefined,
      })),
    })
    onClose()
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-card border border-border-subtle bg-bg-surface-soft p-3">
      <div className="flex items-center gap-2">
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="协作编排名称，如：调研竞品并生成演示稿"
          className="min-w-0 flex-1 rounded-control border border-border-subtle bg-bg-input px-2.5 py-1.5 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
        />
        <div className="inline-flex rounded-control border border-border-subtle bg-bg-surface p-0.5">
          <button
            type="button"
            onClick={() => setStrategy('pipeline')}
            className={`flex items-center gap-1 rounded-control px-2 py-1 text-caption font-medium transition-colors ${
              strategy === 'pipeline' ? 'bg-accent/15 text-accent' : 'text-text-muted hover:text-text-primary'
            }`}
          >
            <GitBranch size={11} />
            流水线
          </button>
          <button
            type="button"
            onClick={() => setStrategy('parallel')}
            className={`flex items-center gap-1 rounded-control px-2 py-1 text-caption font-medium transition-colors ${
              strategy === 'parallel' ? 'bg-accent/15 text-accent' : 'text-text-muted hover:text-text-primary'
            }`}
          >
            <Layers size={11} />
            并行汇聚
          </button>
        </div>
      </div>

      <p className="text-caption text-text-muted">
        {strategy === 'pipeline'
          ? '流水线模式：按顺序依次执行，上一步结果自动写入共享黑板交接给下一步。'
          : '并行汇聚模式：所有步骤同时启动，完成后统一汇总结果到共享黑板。'}
      </p>

      <div className="space-y-1.5">
        {steps.map((step, idx) => (
          <div key={idx} className="flex items-start gap-1.5 rounded-control border border-border-subtle bg-bg-surface p-2">
            <span className="mt-1 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-control bg-bg-surface-soft font-mono text-[10px] text-text-muted">
              {idx + 1}
            </span>
            <div className="flex min-w-0 flex-1 flex-col gap-1.5">
              <div className="flex items-center gap-1.5">
                <select
                  value={step.agentId || defaultAgent}
                  onChange={(e) => updateStep(idx, { agentId: e.target.value })}
                  className="rounded-control border border-border-subtle bg-bg-input px-2 py-1 text-xs text-text-primary outline-none focus:border-accent/40"
                >
                  {definitions.map((d) => (
                    <option key={d.id} value={d.id}>{d.emoji} {d.name}</option>
                  ))}
                </select>
                <input
                  value={step.outputKey}
                  onChange={(e) => updateStep(idx, { outputKey: e.target.value })}
                  placeholder="黑板键名"
                  className="w-28 rounded-control border border-border-subtle bg-bg-input px-2 py-1 font-mono text-caption text-text-secondary outline-none focus:border-accent/40"
                  title="步骤产出写入共享黑板的键名"
                />
              </div>
              <input
                value={step.task}
                onChange={(e) => updateStep(idx, { task: e.target.value })}
                placeholder={`第 ${idx + 1} 步任务指令…`}
                className="rounded-control border border-border-subtle bg-bg-input px-2 py-1 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
              />
            </div>
            {steps.length > 1 && (
              <button
                type="button"
                onClick={() => removeStep(idx)}
                className="icon-btn mt-1 p-1 text-text-muted hover:text-state-error"
                title="移除步骤"
                aria-label="移除步骤"
              >
                <Trash2 size={12} />
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between pt-0.5">
        <button
          type="button"
          onClick={addStep}
          disabled={steps.length >= 6}
          className="flex items-center gap-1 rounded-control px-2 py-1 text-caption text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-40"
        >
          <Plus size={11} />添加步骤（{steps.length}/6）
        </button>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onClose}
            className="btn-ghost rounded-control px-2.5 py-1 text-xs"
          >
            取消
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={!canSubmit}
            className="btn-liquid rounded-control px-3 py-1 text-xs font-medium disabled:opacity-40"
          >
            {starting ? '启动中…' : '启动协作编排'}
          </button>
        </div>
      </div>
    </div>
  )
}
