import { useState } from 'react'
import { Plus, Trash2, Pencil, Loader2, Monitor, Zap, Server, Cpu, ShieldCheck } from 'lucide-react'
import {
  resolveApprovalPolicy,
  resolveComputerUseMode,
  resolveExecutionTarget,
  type AgentApprovalPolicy,
  type AgentComputerUseMode,
  type AgentDefinition,
  type AgentExecutionTarget,
  type AgentMode,
  type AgentReasoningEffort,
} from '@shared/agent-definition'
import { DS_MODEL_FLASH, DS_MODEL_PRO, getModelShortLabel } from '@shared/models'

interface DefinitionsTabProps {
  definitions: AgentDefinition[]
  saving: boolean
  onCreate: (draft: Omit<AgentDefinition, 'id'>) => void
  onUpdate: (id: string, patch: Omit<AgentDefinition, 'id'>) => void
  onDelete: (id: string) => void
}

interface FormState {
  emoji: string
  name: string
  description: string
  systemPrompt: string
  model: string
  reasoningEffort: AgentReasoningEffort
  mode: AgentMode
  executionTarget: AgentExecutionTarget
  computerUseMode: AgentComputerUseMode
  approvalPolicy: AgentApprovalPolicy
  workspacePath: string
}

const EMPTY_FORM: FormState = {
  emoji: '🤖',
  name: '',
  description: '',
  systemPrompt: '',
  model: '',
  reasoningEffort: 'high',
  mode: 'office',
  executionTarget: 'local',
  computerUseMode: 'none',
  approvalPolicy: 'safe',
  workspacePath: '',
}

const CU_LABELS: Record<AgentComputerUseMode, string> = {
  none: '不启用桌面',
  local: '本机 Windows 桌面 (V4.1-Flash)',
  wsl: 'WSL 隔离桌面 (Xvfb)',
  remote: '远程 ximo-OS 桌面',
}

const APPROVAL_LABELS: Record<AgentApprovalPolicy, string> = {
  ask: '弹窗审批',
  safe: '安全自动',
  yolo: '完全免审批',
}

/** Agent 定义 — 专业化可复用角色（支持专属模型、桌面操控、远程主机、审批策略与工作目录） */
export function DefinitionsTab({ definitions, saving, onCreate, onUpdate, onDelete }: DefinitionsTabProps): React.ReactElement {
  const [editingId, setEditingId] = useState<string | null>(null)
  const [showForm, setShowForm] = useState(false)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)

  const openCreate = (): void => {
    setEditingId(null)
    setForm(EMPTY_FORM)
    setShowForm((v) => !v)
  }

  const openEdit = (def: AgentDefinition): void => {
    setEditingId(def.id)
    setForm({
      emoji: def.emoji,
      name: def.name,
      description: def.description,
      systemPrompt: def.systemPrompt,
      model: def.model ?? '',
      reasoningEffort: def.reasoningEffort ?? 'high',
      mode: def.mode ?? 'office',
      executionTarget: resolveExecutionTarget(def),
      computerUseMode: resolveComputerUseMode(def),
      approvalPolicy: resolveApprovalPolicy(def),
      workspacePath: def.workspacePath ?? '',
    })
    setShowForm(true)
  }

  const submit = (): void => {
    if (!form.name.trim()) return
    const payload: Omit<AgentDefinition, 'id'> = {
      emoji: form.emoji || '🤖',
      name: form.name.trim(),
      description: form.description.trim(),
      systemPrompt: form.systemPrompt.trim(),
      model: form.model || undefined,
      reasoningEffort: form.reasoningEffort,
      mode: form.mode,
      executionTarget: form.computerUseMode === 'remote' ? 'remote-host' : form.executionTarget,
      computerUseMode: form.computerUseMode,
      approvalPolicy: form.approvalPolicy,
      workspacePath: form.workspacePath.trim() || undefined,
      // 同步兼容旧布尔字段
      useDesktop: form.computerUseMode === 'wsl',
      autoApprove: form.approvalPolicy === 'yolo',
    }
    if (editingId) onUpdate(editingId, payload)
    else onCreate(payload)
    setShowForm(false)
    setEditingId(null)
  }

  return (
    <div className="flex flex-col gap-2.5 p-3">
      <div className="flex items-center justify-between px-1">
        <p className="text-caption text-text-muted">配置专属模型、桌面操控模式、远程主机与审批策略 — 供实例、定时任务与多 Agent 协作复用</p>
        <button
          type="button"
          onClick={openCreate}
          className="flex shrink-0 items-center gap-1 rounded-control bg-accent/15 px-2 py-1 text-xs font-medium text-accent hover:bg-accent/25"
        >
          {showForm && !editingId ? '收起' : <><Plus size={11} />新建角色</>}
        </button>
      </div>

      {showForm && (
        <div className="flex flex-col gap-2 rounded-card border border-border-subtle bg-bg-surface-soft p-3">
          <div className="flex items-center gap-2">
            <input
              value={form.emoji}
              onChange={(e) => setForm((f) => ({ ...f, emoji: e.target.value.slice(0, 2) }))}
              className="w-12 rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-center text-sm outline-none focus:border-accent/40"
            />
            <input
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              placeholder="Agent 名称，如：桌面巡检专家 / 代码重构工程师"
              className="min-w-0 flex-1 rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
            />
          </div>
          <input
            value={form.description}
            onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
            placeholder="一句话定位，如：负责浏览器巡检与桌面自动化操作"
            className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
          />
          <textarea
            value={form.systemPrompt}
            onChange={(e) => setForm((f) => ({ ...f, systemPrompt: e.target.value }))}
            placeholder="职责指令（可选）：工作方式、输出要求、注意事项…"
            rows={2}
            className="resize-none rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
          />

          <div className="grid grid-cols-2 gap-2">
            <label className="flex flex-col gap-1 text-caption text-text-muted">
              专属模型
              <select
                value={form.model}
                onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
                className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent/40"
              >
                <option value="">跟随全局（桌面模式自动 Flash）</option>
                <option value={DS_MODEL_FLASH}>DeepSeek Flash (V4.1-1214 · Computer Use)</option>
                <option value={DS_MODEL_PRO}>DeepSeek V4 Pro（深度推理）</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-caption text-text-muted">
              桌面操控（Computer Use）
              <select
                value={form.computerUseMode}
                onChange={(e) => {
                  const nextCu = e.target.value as AgentComputerUseMode
                  setForm((f) => ({
                    ...f,
                    computerUseMode: nextCu,
                    executionTarget: nextCu === 'remote' ? 'remote-host' : f.executionTarget,
                  }))
                }}
                className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent/40"
              >
                {(Object.keys(CU_LABELS) as AgentComputerUseMode[]).map((k) => (
                  <option key={k} value={k}>{CU_LABELS[k]}</option>
                ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-caption text-text-muted">
              执行端点
              <select
                value={form.executionTarget}
                onChange={(e) => setForm((f) => ({ ...f, executionTarget: e.target.value as AgentExecutionTarget }))}
                className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent/40"
              >
                <option value="local">本地流式引擎（agentLoop）</option>
                <option value="remote-host">远程 ximo-OS 主机（24×7）</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-caption text-text-muted">
              审批策略
              <select
                value={form.approvalPolicy}
                onChange={(e) => setForm((f) => ({ ...f, approvalPolicy: e.target.value as AgentApprovalPolicy }))}
                className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent/40"
              >
                <option value="safe">安全自动（推荐 · 仅高危挂起审批）</option>
                <option value="ask">严格弹窗审批（挂起等待允许）</option>
                <option value="yolo">完全免审批（全自动执行）</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-caption text-text-muted">
              所属工具域
              <select
                value={form.mode}
                onChange={(e) => setForm((f) => ({ ...f, mode: e.target.value as AgentMode }))}
                className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent/40"
              >
                <option value="office">办公 / 通用全能</option>
                <option value="coding">编程开发</option>
                <option value="design">界面设计</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-caption text-text-muted">
              思考强度
              <select
                value={form.reasoningEffort}
                onChange={(e) => setForm((f) => ({ ...f, reasoningEffort: e.target.value as AgentReasoningEffort }))}
                className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none focus:border-accent/40"
              >
                <option value="off">关闭（最快）</option>
                <option value="low">低</option>
                <option value="high">高（推荐）</option>
                <option value="max">更高</option>
                <option value="ultra">极高</option>
              </select>
            </label>
          </div>

          <input
            value={form.workspacePath}
            onChange={(e) => setForm((f) => ({ ...f, workspacePath: e.target.value }))}
            placeholder="专属工作区路径（可选），如：D:\projects\my-app"
            className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 font-mono text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
          />

          <button
            type="button"
            onClick={submit}
            disabled={saving || !form.name.trim()}
            className="btn-liquid flex items-center justify-center gap-1.5 rounded-control px-2 py-1.5 text-xs font-medium disabled:opacity-40"
          >
            {saving ? <Loader2 size={11} className="animate-spin" /> : null}
            {editingId ? '保存修改' : '创建 Agent 角色'}
          </button>
        </div>
      )}

      {definitions.map((def) => {
        const cu = resolveComputerUseMode(def)
        const target = resolveExecutionTarget(def)
        const approval = resolveApprovalPolicy(def)
        return (
          <div key={def.id} className="flex items-center gap-2.5 rounded-card border border-border-subtle bg-bg-surface-soft px-3 py-2.5">
            <span className="shrink-0 text-base">{def.emoji}</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="truncate text-xs font-semibold text-text-primary">{def.name}</span>
                {def.model && (
                  <span className="inline-flex items-center gap-0.5 rounded-control border border-border-subtle bg-bg-surface px-1.5 py-0.5 font-mono text-[10px] text-text-secondary">
                    <Cpu size={9} />{getModelShortLabel(def.model)}
                  </span>
                )}
                {cu !== 'none' && (
                  <span className="inline-flex items-center gap-0.5 rounded-control bg-accent/10 px-1.5 py-0.5 text-[10px] text-accent">
                    <Monitor size={9} />{cu === 'local' ? '本机桌面' : cu === 'wsl' ? 'WSL 桌面' : '远程桌面'}
                  </span>
                )}
                {target === 'remote-host' && (
                  <span className="inline-flex items-center gap-0.5 rounded-control bg-state-info/10 px-1.5 py-0.5 text-[10px] text-state-info">
                    <Server size={9} />远程主机
                  </span>
                )}
                <span className={`inline-flex items-center gap-0.5 rounded-control px-1.5 py-0.5 text-[10px] ${
                  approval === 'yolo'
                    ? 'bg-state-warning/12 text-state-warning'
                    : 'bg-bg-surface text-text-muted'
                }`}>
                  {approval === 'yolo' ? <Zap size={9} /> : <ShieldCheck size={9} />}
                  {APPROVAL_LABELS[approval]}
                </span>
              </div>
              <p className="mt-0.5 truncate text-caption text-text-muted">{def.description || def.systemPrompt || '—'}</p>
            </div>
            <button
              type="button"
              onClick={() => openEdit(def)}
              className="icon-btn shrink-0 rounded-control p-1 text-text-muted hover:text-accent"
              title="编辑"
              aria-label="编辑角色"
            >
              <Pencil size={12} />
            </button>
            <button
              type="button"
              onClick={() => onDelete(def.id)}
              className="icon-btn shrink-0 rounded-control p-1 text-text-muted hover:text-state-error"
              title="删除"
              aria-label="删除角色"
            >
              <Trash2 size={12} />
            </button>
          </div>
        )
      })}
    </div>
  )
}
