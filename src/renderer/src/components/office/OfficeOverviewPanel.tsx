import { useEffect, useMemo, useState } from 'react'
import type { LucideIcon } from 'lucide-react'
import {
  ChevronDown, Brain, CheckCircle2, Circle, FileText, ListTodo, Loader2,
  Package, ExternalLink, FolderOpen, Eye, X, Sparkles,
} from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { ARTIFACT_TOOL_LABELS, collectArtifacts, countMemoryWrites } from '@renderer/lib/session-artifacts'
import { SwarmMissionInbox } from '@renderer/components/coding/SwarmMissionInbox'

interface AssetPreviewState {
  path: string
  name: string
  kind: 'image' | 'html' | 'csv' | 'text' | 'external' | 'error'
  dataUrl?: string
  content?: string
  error?: string
}

/**
 * OfficeOverviewPanel — 办公模式右栏工作台（Phase 4 富格式直览升级版）
 *
 * 三层：任务待办 / 交互式任务产物直览工作台 / 意识更新（短期 + 长期记忆）。
 * - 点击产物卡片直接内嵌预览（高清图表 PNG / 交互 HTML 看板 / CSV 表格 / Markdown）；
 * - 支持一键「用 WPS/Office 默认软件打开」「在资源管理器定位」「转设计模式做成高颜值大屏」。
 */
export function OfficeOverviewPanel(): React.ReactElement {
  const conversation = useStore((s) => s.conversations.find((c) => c.id === s.currentConversationId) ?? null)
  const todos = useStore((s) => s.agentTodosByConv[s.currentConversationId ?? ''] ?? EMPTY_TODOS)
  const setShowMemoryPanel = useStore((s) => s.setShowMemoryPanel)
  const setMode = useStore((s) => s.setMode)
  const sendMessage = useStore((s) => s.sendMessage)

  const artifacts = useMemo(() => collectArtifacts(conversation?.messages ?? []), [conversation?.messages])
  const memoryWrites = useMemo(() => countMemoryWrites(conversation?.messages ?? []), [conversation?.messages])

  const [preview, setPreview] = useState<AssetPreviewState | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)

  // 长期记忆：读取已落盘的模式记忆全文（真实数据）
  const [longTermLines, setLongTermLines] = useState<number | null>(null)
  useEffect(() => {
    let cancelled = false
    void window.api.memory
      .load('office')
      .then((text) => { if (!cancelled) setLongTermLines(text.trim() ? text.trim().split('\n').length : 0) })
      .catch(() => { if (!cancelled) setLongTermLines(null) })
    return () => { cancelled = true }
  }, [conversation?.id])

  const openInlinePreview = async (filePath: string): Promise<void> => {
    const name = filePath.split(/[/\\]/).pop() || filePath
    setLoadingPreview(true)
    try {
      const res = await window.api.fs.readPreviewAsset(filePath)
      if (!res.success) {
        setPreview({ path: filePath, name, kind: 'error', error: res.error })
      } else {
        setPreview({
          path: filePath,
          name,
          kind: res.kind,
          dataUrl: res.dataUrl,
          content: res.content,
        })
      }
    } catch (e) {
      setPreview({ path: filePath, name, kind: 'error', error: (e as Error).message })
    } finally {
      setLoadingPreview(false)
    }
  }

  const handleHandoffToDesign = (filePath: string): void => {
    setMode('design')
    void sendMessage(
      `请读取办公产物 \`${filePath}\` 的数据与核心结论，在右侧「活体画布」设计一套高颜值可交互可视化数据大屏 / Web 演示页面，并通过 \`canvas_artboard\` 实时呈现。`,
      { skipNetworkHint: true }
    )
  }

  // ── 富格式产物内嵌直览视图 ──
  if (preview) {
    return (
      <div className="flex h-full flex-col">
        <div className="flex shrink-0 items-center gap-1.5 border-b border-border-subtle px-2.5 py-2">
          <button onClick={() => setPreview(null)} className="icon-btn rounded-control p-1" title="返回概览">
            <X size={13} />
          </button>
          <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-primary" title={preview.path}>
            {preview.name}
          </span>
          <button
            onClick={() => void window.api.fs.openExternal(preview.path)}
            className="icon-btn rounded-control p-1 text-accent"
            title="使用 WPS / Office 默认软件打开"
          >
            <ExternalLink size={12.5} />
          </button>
          <button
            onClick={() => void window.api.fs.showInFolder(preview.path)}
            className="icon-btn rounded-control p-1"
            title="在资源管理器中定位"
          >
            <FolderOpen size={12.5} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-auto p-3">
          {preview.kind === 'error' && (
            <p className="text-xs text-state-error">{preview.error || '无法预览此文件'}</p>
          )}
          {preview.kind === 'image' && preview.dataUrl && (
            <img src={preview.dataUrl} alt={preview.name} className="w-full rounded-card border border-border-subtle object-contain" />
          )}
          {preview.kind === 'html' && preview.content && (
            <iframe
              title={preview.name}
              sandbox="allow-scripts allow-forms"
              srcDoc={preview.content}
              className="h-full min-h-[420px] w-full rounded-card border border-border-subtle bg-white"
            />
          )}
          {preview.kind === 'csv' && preview.content && (
            <CsvTablePreview content={preview.content} />
          )}
          {preview.kind === 'text' && preview.content !== undefined && (
            <pre className="whitespace-pre-wrap break-words font-mono text-caption leading-relaxed text-text-secondary">
              {preview.content}
            </pre>
          )}
          {preview.kind === 'external' && (
            <div className="flex flex-col items-center justify-center gap-3 py-10 text-center">
              <FileText size={28} className="text-accent/70" />
              <p className="text-xs text-text-secondary">Office 原生文档（{preview.name}）</p>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => void window.api.fs.openExternal(preview.path)}
                  className="flex items-center gap-1 rounded-control bg-accent px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                >
                  <ExternalLink size={12} /> 用 WPS / Office 打开
                </button>
                <button
                  onClick={() => void window.api.fs.showInFolder(preview.path)}
                  className="btn-ghost rounded-control border border-border px-2.5 py-1.5 text-xs"
                >
                  打开目录
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    )
  }

  const doneCount = todos.filter((t) => t.status === 'completed').length

  return (
    <div className="flex h-full flex-col overflow-y-auto px-3 py-3">
      {/* ── 任务待办 ── */}
      <Section icon={ListTodo} title="任务待办" count={todos.length > 0 ? `${doneCount}/${todos.length}` : undefined}>
        {todos.length === 0 ? (
          <Hint text="本轮还没有待办" />
        ) : (
          <div className="space-y-0.5">
            {todos.map((todo, i) => (
              <div key={`${i}-${todo.content}`} className="flex items-start gap-2 rounded-card px-2 py-1.5">
                <StatusDot status={todo.status} />
                <span
                  className={`flex-1 text-xs leading-relaxed ${
                    todo.status === 'completed' ? 'text-text-muted line-through' : 'text-text-secondary'
                  }`}
                  style={todo.level ? { paddingLeft: `${Math.min(todo.level, 3) * 8}px` } : undefined}
                >
                  {todo.status === 'in_progress' && todo.activeForm ? todo.activeForm : todo.content}
                </span>
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* ── 任务产物（支持一键内嵌直览 / WPS 打开 / 定位 / 转设计大屏） ── */}
      <Section icon={Package} title="任务产物" count={artifacts.length > 0 ? String(artifacts.length) : undefined}>
        {loadingPreview && (
          <div className="flex items-center gap-1.5 px-2 py-1 text-caption text-accent">
            <Loader2 size={11} className="animate-spin" />正在加载预览…
          </div>
        )}
        {artifacts.length === 0 ? (
          <Hint text="本次会话还没有产出文件" />
        ) : (
          <div className="space-y-0.5">
            {artifacts.map((a) => (
              <div key={a.path} className="group flex items-center gap-1.5 rounded-card px-2 py-1.5 transition-colors hover:bg-bg-hover" title={a.path}>
                <FileText size={13} className="shrink-0 text-accent/80" />
                <button
                  type="button"
                  onClick={() => void openInlinePreview(a.path)}
                  className="min-w-0 flex-1 truncate text-left text-xs text-text-secondary hover:text-accent"
                >
                  {a.path.split(/[/\\]/).pop()}
                </button>
                <span className="shrink-0 rounded-control bg-bg-surface px-1 py-0.5 text-[10px] text-text-muted group-hover:hidden">
                  {ARTIFACT_TOOL_LABELS[a.tool] ?? a.tool}
                </span>
                <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                  <button onClick={() => void openInlinePreview(a.path)} className="rounded p-0.5 text-text-muted hover:text-accent" title="内嵌预览">
                    <Eye size={11.5} />
                  </button>
                  <button onClick={() => void window.api.fs.openExternal(a.path)} className="rounded p-0.5 text-text-muted hover:text-accent" title="默认软件打开">
                    <ExternalLink size={11.5} />
                  </button>
                  <button onClick={() => void window.api.fs.showInFolder(a.path)} className="rounded p-0.5 text-text-muted hover:text-text-primary" title="打开目录">
                    <FolderOpen size={11.5} />
                  </button>
                  <button onClick={() => handleHandoffToDesign(a.path)} className="rounded p-0.5 text-text-muted hover:text-accent" title="转到设计模式生成交互大屏">
                    <Sparkles size={11.5} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </Section>

      {/* ── Swarm v3.5 实时收件箱（有子 Agent 或百路宽域任务时自动呈现） ── */}
      <SwarmMissionInbox />

      {/* ── 意识更新 ── */}
      <Section icon={Brain} title="意识更新">
        <div className="space-y-1.5">
          <Row
            label="短期记忆"
            value={memoryWrites > 0 ? `本次会话更新 ${memoryWrites} 次` : '本次会话未更新'}
            dim={memoryWrites === 0}
          />
          <button
            onClick={() => setShowMemoryPanel(true)}
            className="flex w-full items-center gap-2 rounded-card px-2 py-1.5 text-left transition-colors hover:bg-bg-hover active:scale-[0.97]"
            title="打开记忆面板查看与编辑"
          >
            <span className="flex-1 text-xs text-text-secondary">长期记忆</span>
            <span className="text-xs text-text-muted">
              {longTermLines === null ? '读取失败' : longTermLines > 0 ? `${longTermLines} 行` : '为空'}
            </span>
          </button>
        </div>
      </Section>
    </div>
  )
}

function CsvTablePreview({ content }: { content: string }): React.ReactElement {
  const rows = content.trim().split(/\r?\n/).slice(0, 60).map((line) => line.split(','))
  const header = rows[0] ?? []
  const body = rows.slice(1)
  return (
    <div className="overflow-auto rounded-card border border-border-subtle">
      <table className="w-full border-collapse text-left font-mono text-[11px]">
        <thead className="sticky top-0 bg-bg-surface-soft">
          <tr>
            {header.map((h, i) => (
              <th key={i} className="border-b border-border-subtle px-2 py-1.5 font-semibold text-text-primary">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.map((r, ri) => (
            <tr key={ri} className="even:bg-bg-surface-soft/50">
              {r.map((cell, ci) => (
                <td key={ci} className="border-b border-border-subtle-soft px-2 py-1 text-text-secondary">{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const EMPTY_TODOS: never[] = []

function StatusDot({ status }: { status: 'pending' | 'in_progress' | 'completed' }): React.ReactElement {
  if (status === 'completed') return <CheckCircle2 size={13} className="mt-0.5 shrink-0 text-state-success/80" />
  if (status === 'in_progress') return <Loader2 size={13} className="mt-0.5 shrink-0 animate-spin text-accent" />
  return <Circle size={13} className="mt-0.5 shrink-0 text-text-tertiary" />
}

function Hint({ text }: { text: string }): React.ReactElement {
  return <p className="px-2 py-1.5 text-caption text-text-muted">{text}</p>
}

function Row({ label, value, dim }: { label: string; value: string; dim?: boolean }): React.ReactElement {
  return (
    <div className="flex items-center gap-2 px-2 py-1.5">
      <span className="flex-1 text-xs text-text-secondary">{label}</span>
      <span className={`text-xs ${dim ? 'text-text-tertiary' : 'text-text-muted'}`}>{value}</span>
    </div>
  )
}

/** 可折叠分层区块 */
function Section({
  icon: Icon, title, count, children,
}: {
  icon: LucideIcon
  title: string
  count?: string
  children: React.ReactNode
}): React.ReactElement {
  const [open, setOpen] = useState(true)
  return (
    <div className="mb-1.5 rounded-panel border border-border-subtle bg-bg-surface-soft">
      <button
        onClick={() => setOpen(!open)}
        className="flex w-full items-center gap-2 rounded-panel px-3 py-2 text-left transition-colors hover:bg-bg-hover active:scale-[0.97]"
      >
        <Icon size={13} className="shrink-0 text-text-muted" />
        <span className="flex-1 text-xs font-medium text-text-secondary">{title}</span>
        {count && <span className="text-caption text-text-muted">{count}</span>}
        <ChevronDown size={13} className={`shrink-0 text-text-muted transition-transform ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && <div className="px-1.5 pb-2">{children}</div>}
    </div>
  )
}
