import { useState } from 'react'
import { Plus, Trash2, GitBranch, Layers, Network, Scale } from 'lucide-react'
import type { AgentDefinition, AgentTeamStrategy } from '@shared/agent-definition'

interface TeamRunComposerProps {
  definitions: AgentDefinition[]
  starting: boolean
  onStartTeam: (draft: {
    title: string
    strategy: AgentTeamStrategy
    steps: Array<{ agentId: string; task: string; outputKey?: string; dependsOn?: string[] }>
  }) => void
  onClose: () => void
}

interface StepDraft {
  agentId: string
  task: string
  outputKey: string
  dependsOn: string
}

/** 多 Agent Swarm v3 协作编排启动器 — 支持流水线 / 并行 / DAG 依赖图 / Best-of-N 异构裁判 */
export function TeamRunComposer({ definitions, starting, onStartTeam, onClose }: TeamRunComposerProps): React.ReactElement {
  const defaultAgent = definitions[0]?.id ?? ''
  const [title, setTitle] = useState('')
  const [strategy, setStrategy] = useState<AgentTeamStrategy>('pipeline')
  const [steps, setSteps] = useState<StepDraft[]>([
    { agentId: defaultAgent, task: '', outputKey: 'step_1', dependsOn: '' },
    { agentId: definitions[1]?.id ?? defaultAgent, task: '', outputKey: 'step_2', dependsOn: '' },
  ])

  const updateStep = (idx: number, patch: Partial<StepDraft>): void => {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)))
  }

  const addStep = (): void => {
    if (steps.length >= 12) return
    setSteps((prev) => [...prev, { agentId: defaultAgent, task: '', outputKey: `step_${prev.length + 1}`, dependsOn: '' }])
  }

  const removeStep = (idx: number): void => {
    if (steps.length <= 1) return
    setSteps((prev) => prev.filter((_, i) => i !== idx))
  }

  const validSteps = steps.filter((s) => s.task.trim() && (s.agentId || defaultAgent))
  const canSubmit = !starting && validSteps.length >= 1

  const submit = (): void => {
    if (!canSubmit) return
    const defaultTitle = strategy === 'dag'
      ? 'Swarm DAG 依赖图编排'
      : strategy === 'best_of_n'
        ? 'Swarm Best-of-N 异构裁判择优'
        : strategy === 'parallel'
          ? '多 Agent 并行汇聚任务'
          : '多 Agent 流水线任务'
    onStartTeam({
      title: title.trim() || defaultTitle,
      strategy,
      steps: validSteps.map((s) => {
        const deps = s.dependsOn.split(/[,，\s]+/).map((x) => x.trim()).filter(Boolean)
        return {
          agentId: s.agentId || defaultAgent,
          task: s.task.trim(),
          outputKey: s.outputKey.trim() || undefined,
          ...(deps.length > 0 ? { dependsOn: deps } : {}),
        }
      }),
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
          {([
            { id: 'pipeline', label: '流水线', icon: GitBranch },
            { id: 'parallel', label: '并行', icon: Layers },
            { id: 'dag', label: 'DAG', icon: Network },
            { id: 'best_of_n', label: '裁判择优', icon: Scale },
          ] as const).map((item) => {
            const IconCmp = item.icon
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStrategy(item.id)}
                className={`flex items-center gap-1 rounded-control px-2 py-1 text-caption font-medium transition-colors ${
                  strategy === item.id ? 'bg-accent/15 text-accent' : 'text-text-muted hover:text-text-primary'
                }`}
              >
                <IconCmp size={11} />
                {item.label}
              </button>
            )
          })}
        </div>
      </div>

      <p className="text-caption text-text-muted">
        {strategy === 'pipeline'
          ? '流水线模式：按顺序依次执行，上一步结果自动写入共享黑板交接给下一步。'
          : strategy === 'dag'
            ? 'DAG 依赖图：为步骤填写前置依赖（如 step_1,step_2），前置就绪即自动并发释放并精确继承黑板。'
            : strategy === 'best_of_n'
              ? 'Best-of-N 裁判择优：多路候选方案全并行探索，完成后自动由异构 DeepSeek-V4-Pro (max) 裁判综合裁决最优终稿。'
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
                  className="w-24 rounded-control border border-border-subtle bg-bg-input px-2 py-1 font-mono text-caption text-text-secondary outline-none focus:border-accent/40"
                  title="步骤产出写入共享黑板的键名"
                />
                {strategy === 'dag' && (
                  <input
                    value={step.dependsOn}
                    onChange={(e) => updateStep(idx, { dependsOn: e.target.value })}
                    placeholder="依赖 step_1"
                    className="w-28 rounded-control border border-border-subtle bg-bg-input px-2 py-1 font-mono text-caption text-text-secondary outline-none focus:border-accent/40"
                    title="DAG 前置依赖步骤 ID（逗号分隔，如 step_1,step_2）"
                  />
                )}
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
          disabled={steps.length >= 12}
          className="flex items-center gap-1 rounded-control px-2 py-1 text-caption text-text-secondary hover:bg-bg-hover hover:text-text-primary disabled:opacity-40"
        >
          <Plus size={11} />添加步骤（{steps.length}/12）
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
