import { useState, useEffect, useMemo, useRef } from 'react'
import {
  ChevronDown,
  AlertCircle,
  Terminal,
  Globe,
  FileCode2,
  Image as ImageIcon,
  Cog,
  Sparkles,
  Loader2,
  Users,
} from 'lucide-react'
import type {
  TranscriptItem, ToolItem, AssistantItem, CommentaryItem,
  CompactionItem, SubAgentItem, LiveStream,
} from '@renderer/lib/transcriptTypes'
import { isReadOnlyTool } from '@renderer/lib/transcriptTypes'
import { toolLabel } from '@renderer/lib/transcriptAdapter'
import { ToolCard, ToolGroup } from './ToolCard'
import { PhaseCard, NoticeCard } from './Cards'
import { CompactReasoningStep, summarizeReasoningTitle } from './ReasoningText'
import { EventCardRouter, isSystemMetaTool, isWebSearchTool } from './events/EventCardRouter'
import { DesktopFilmstripCard, isDesktopFilmstripTool } from './events/DesktopFilmstripCard'
import { TaskPlanCard } from './events/TaskPlanCard'
import { SubAgentCard } from './events/SubAgentCard'
import { CompactionDivider } from './events/SystemMetaCards'

export interface TurnCollapseProps {
  items: TranscriptItem[]
  durationMs: number
  turnActive?: boolean
  turnStartAt?: number
  hasOutsideContent?: boolean
  live?: LiveStream
}

const TERMINAL_TOOL_NAMES = new Set(['terminal_exec', 'terminal_output', 'terminal_kill', 'code_execute', 'git_operations', 'bash'])
const FILE_WRITE_TOOL_NAMES = new Set(['file_edit', 'multi_edit', 'file_write', 'file_delete', 'move_file'])

function formatTotalDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return ''
  if (ms < 1000) return `${Math.round(ms)}ms`
  const sec = ms / 1000
  return sec < 10 ? `${sec.toFixed(1)}s` : `${Math.round(sec)}s`
}

function extractFileNameFromArgs(args?: string): string {
  if (!args) return ''
  try {
    const parsed = JSON.parse(args) as Record<string, unknown>
    const raw = String(parsed.path || parsed.filePath || parsed.file || '').trim()
    if (!raw) return ''
    return raw.replace(/\\/g, '/').split('/').pop() || raw
  } catch {
    return ''
  }
}

type SegmentIconKind = 'terminal' | 'web' | 'file' | 'image' | 'subagent' | 'reasoning' | 'cog'

/**
 * 将一段交错事件聚合为图 1 风格的自然语言单行摘要：
 * 例：`执行了 1 条命令 · 搜索网页 2 次`、`已查看 2 张图像`、`修改了 1 个文件`、`已使用 MCP 集成 · 3 次调用`
 */
function buildInlineEventSummary(
  toolItems: readonly ToolItem[],
  subagentCount: number,
  thoughtItems: readonly AssistantItem[],
): { label: string; iconKind: SegmentIconKind } {
  const counts = {
    terminal: 0,
    web: 0,
    write: 0,
    read: 0,
    desktop: 0,
    screenshots: 0,
    other: 0,
  }
  const order: Array<keyof typeof counts | 'subagent'> = []
  const markOrder = (k: keyof typeof counts | 'subagent'): void => {
    if (!order.includes(k)) order.push(k)
  }

  let singleWriteFile = ''
  let singleReadFile = ''
  let singleOtherLabel = ''
  let firstDesktopTitle = ''

  for (const t of toolItems) {
    if (t.screenshot) counts.screenshots += 1
    if (TERMINAL_TOOL_NAMES.has(t.name)) {
      counts.terminal += 1
      markOrder('terminal')
    } else if (isWebSearchTool(t.name)) {
      counts.web += 1
      markOrder('web')
    } else if (FILE_WRITE_TOOL_NAMES.has(t.name)) {
      counts.write += 1
      if (!singleWriteFile) singleWriteFile = extractFileNameFromArgs(t.args)
      markOrder('write')
    } else if (isDesktopFilmstripTool(t.name)) {
      counts.desktop += 1
      if (!firstDesktopTitle) {
        firstDesktopTitle = t.name.startsWith('browser_') ? '浏览器' : '桌面'
      }
      markOrder('desktop')
    } else if (isReadOnlyTool(t.name)) {
      counts.read += 1
      if (!singleReadFile) singleReadFile = extractFileNameFromArgs(t.args)
      markOrder('read')
    } else {
      counts.other += 1
      if (!singleOtherLabel) singleOtherLabel = toolLabel(t.name)
      markOrder('other')
    }
  }

  if (subagentCount > 0) markOrder('subagent')

  const clauses: string[] = []
  for (const key of order) {
    if (clauses.length >= 2) break
    switch (key) {
      case 'terminal':
        clauses.push(counts.terminal === 1 ? '执行了一条命令' : `执行了 ${counts.terminal} 条命令`)
        break
      case 'web':
        clauses.push(counts.web === 1 ? '已搜索网页' : `已搜索网页 ${counts.web} 次`)
        break
      case 'write':
        clauses.push(
          counts.write === 1 && singleWriteFile
            ? `已更新 ${singleWriteFile}`
            : `已更新 ${counts.write} 个文件`,
        )
        break
      case 'desktop':
        if (counts.screenshots > 0 && counts.desktop === counts.screenshots) {
          clauses.push(`已查看 ${counts.screenshots} 张图像`)
        } else if (counts.screenshots > 0) {
          clauses.push(`操作${firstDesktopTitle} ${counts.desktop} 步 · ${counts.screenshots} 张画面`)
        } else {
          clauses.push(`操作${firstDesktopTitle} ${counts.desktop} 步`)
        }
        break
      case 'read':
        clauses.push(
          counts.read === 1 && singleReadFile
            ? `已查看 ${singleReadFile}`
            : `已查看 ${counts.read} 项资料`,
        )
        break
      case 'subagent':
        clauses.push(`已协作 ${subagentCount} 项专家任务`)
        break
      case 'other':
        clauses.push(
          counts.other === 1 && singleOtherLabel
            ? `已使用 ${singleOtherLabel}`
            : `已使用 ${singleOtherLabel || '工具'} · ${counts.other} 次调用`,
        )
        break
    }
  }

  if (clauses.length > 0) {
    const first = order[0]
    const iconKind: SegmentIconKind =
      first === 'terminal' ? 'terminal'
        : first === 'web' ? 'web'
          : first === 'desktop' ? 'image'
            : first === 'write' || first === 'read' ? 'file'
              : first === 'subagent' ? 'subagent'
                : 'cog'
    return { label: clauses.join(' · '), iconKind }
  }

  if (thoughtItems.length > 0) {
    const lastThought = thoughtItems[thoughtItems.length - 1]
    const brief = lastThought?.reasoning ? summarizeReasoningTitle(lastThought.reasoning) : ''
    return {
      label: brief ? `思考过程 · ${brief}` : '思考过程',
      iconKind: 'reasoning',
    }
  }

  return { label: '已处理步骤', iconKind: 'cog' }
}

function SegmentIcon({ kind }: { kind: SegmentIconKind }): React.ReactElement {
  switch (kind) {
    case 'terminal': return <Terminal size={13.5} className="turn-collapse__kind-icon" aria-hidden />
    case 'web': return <Globe size={13.5} className="turn-collapse__kind-icon" aria-hidden />
    case 'file': return <FileCode2 size={13.5} className="turn-collapse__kind-icon" aria-hidden />
    case 'image': return <ImageIcon size={13.5} className="turn-collapse__kind-icon" aria-hidden />
    case 'subagent': return <Users size={13.5} className="turn-collapse__kind-icon" aria-hidden />
    case 'reasoning': return <Sparkles size={13} className="turn-collapse__kind-icon" aria-hidden />
    default: return <Cog size={13.5} className="turn-collapse__kind-icon" aria-hidden />
  }
}

/**
 * 图 1 风格极简无框左轨交错事件段：
 * - 正文与事件段按真实时间顺序自然交错，彻底取消“上方大过程盒子 + 下方正文”的割裂布局；
 * - 默认克制收起为一行无边框语义摘要（如 `>_ 执行了一条命令 · 已搜索网页 2 次 ⌄`），
 *   展开后仅以一条 1.5px 轻左竖轨 `|` 承接专用卡片（Diff / 终端 / 胶片条 / 来源胶囊 / 思考链）；
 * - 末尾纯思考态呈现图 1 同款极简静默的「正在思考」微光行，点击可展开实时思考视窗；
 * - 报错步骤与纯图像截屏组默认破壳展开，兼顾清爽阅读与第一眼可见性。
 */
export function TurnCollapse({
  items,
  durationMs,
  turnActive = false,
  turnStartAt,
  live,
}: TurnCollapseProps): React.ReactElement | null {
  const userOverridden = useRef(false)
  const capturedDurationRef = useRef(0)

  // 提取本段最新一份 todo_write，作为单实例内联任务计划看板置顶展示
  const latestTodoTool = useMemo<ToolItem | null>(() => {
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if (it.kind === 'tool' && it.name === 'todo_write') return it
    }
    return null
  }, [items])

  const displayItems = useMemo(() => {
    const seenToolIds = new Set<string>()
    return items.filter((it) => {
      if (it.kind === 'assistant') {
        return Boolean(it.reasoning || (!it.liveTextOnly && live?.id === it.id && live.reasoning))
      }
      if (it.kind === 'commentary') return Boolean(it.text.trim())
      if (it.kind === 'phase' || it.kind === 'notice' || it.kind === 'compaction') return true
      if (it.kind === 'subagent') return it.events.length > 0
      if (it.kind !== 'tool') return false
      if (it.name === 'todo_write' || it.name === 'exit_plan_mode') return false
      if (it.id && seenToolIds.has(it.id)) return false
      if (it.id) seenToolIds.add(it.id)
      return true
    })
  }, [items, live?.id, live?.reasoning])

  const toolItems = useMemo(
    () => displayItems.filter((it): it is ToolItem => it.kind === 'tool' && !isSystemMetaTool(it.name)),
    [displayItems],
  )
  const thoughtItems = useMemo(
    () => displayItems.filter((it): it is AssistantItem => it.kind === 'assistant'),
    [displayItems],
  )
  const subagentCount = useMemo(
    () => displayItems.reduce((n, it) => n + (it.kind === 'subagent' ? 1 : 0), 0),
    [displayItems],
  )

  const errorCount = toolItems.filter((t) => t.status === 'error').length
  const hasScreenshotsOnly =
    toolItems.length > 0 &&
    toolItems.every((t) => isDesktopFilmstripTool(t.name)) &&
    toolItems.some((t) => Boolean(t.screenshot))

  const hasRunningProcess = displayItems.some((it) => {
    if (it.kind === 'tool') return it.status === 'running'
    if (it.kind === 'subagent') return it.events.some((e) => e.stage !== 'finished')
    if (it.kind !== 'assistant') return false
    if (live?.id === it.id) return !live.reasoningComplete
    return it.streaming && !it.reasoningComplete
  })
  const hasLiveAssistant = displayItems.some((it) => it.kind === 'assistant' && live?.id === it.id)
  const hasRunningWork = turnActive || hasRunningProcess || hasLiveAssistant

  // 初始展开策略：仅报错 / 活跃任务计划 / 纯画面截图组默认展开；其余保持图 1 极简单行
  const shouldAutoOpen = errorCount > 0 || Boolean(latestTodoTool && hasRunningWork) || hasScreenshotsOnly
  const [open, setOpen] = useState(shouldAutoOpen)

  useEffect(() => {
    if (errorCount > 0 && !userOverridden.current) {
      setOpen(true)
    } else if (latestTodoTool && hasRunningWork && !userOverridden.current) {
      setOpen(true)
    } else if (hasScreenshotsOnly && !userOverridden.current) {
      setOpen(true)
    }
  }, [errorCount, latestTodoTool, hasRunningWork, hasScreenshotsOnly])

  const [, setTick] = useState(0)
  useEffect(() => {
    if (!hasRunningWork) return
    const id = window.setInterval(() => setTick((n) => n + 1), 1000)
    return () => window.clearInterval(id)
  }, [hasRunningWork])

  const runningDurationMs = hasRunningWork && turnStartAt ? Math.max(0, Date.now() - turnStartAt) : 0
  if (hasRunningWork && runningDurationMs > capturedDurationRef.current) {
    capturedDurationRef.current = runningDurationMs
  }
  const effectiveDurationMs = hasRunningWork
    ? Math.max(durationMs, runningDurationMs)
    : Math.max(durationMs, capturedDurationRef.current)

  if (displayItems.length === 0 && !latestTodoTool) return null

  const toolCount = toolItems.length
  const thoughtCount = thoughtItems.length
  const activeTool = [...toolItems].reverse().find((t) => t.status === 'running')

  // 图 1 底部静默态：当前段只有活跃思考（无工具、无任务计划），收起时只显示柔和的「正在思考」
  const isQuietThinkingTail =
    hasRunningWork && toolCount === 0 && subagentCount === 0 && !latestTodoTool && thoughtCount > 0

  const collapseKind = toolCount > 0 ? 'tool' : thoughtCount > 0 ? 'reasoning' : 'process'
  const durLabel = formatTotalDuration(effectiveDurationMs)

  const summaryInfo = buildInlineEventSummary(toolItems, subagentCount, thoughtItems)

  let primaryLabel: string
  if (isQuietThinkingTail) {
    primaryLabel = '正在思考'
  } else if (hasRunningWork) {
    if (activeTool) {
      const target = activeTool.summary ? ` · ${activeTool.summary}` : ''
      primaryLabel = `正在${toolLabel(activeTool.name)}${target}`
    } else {
      primaryLabel = summaryInfo.label
    }
  } else {
    primaryLabel = summaryInfo.label
  }

  const metaParts: string[] = []
  if (!hasRunningWork && errorCount > 0) metaParts.push(`${errorCount} 失败`)
  if (!isQuietThinkingTail && durLabel) metaParts.push(durLabel)
  const metaText = metaParts.join(' · ')

  // ── 左竖轨内部步骤列表（展开态） ──
  const body: React.ReactNode[] = []
  const exploreBatch: ToolItem[] = []
  const desktopBatch: ToolItem[] = []
  let thoughtStep = 0

  const flushExplore = (): void => {
    if (exploreBatch.length === 0) return
    if (exploreBatch.length === 1) {
      body.push(<ToolCard key={exploreBatch[0].id} item={exploreBatch[0]} compact />)
    } else {
      body.push(<ToolGroup key={`exp-${exploreBatch[0].id}`} kind="explore" items={[...exploreBatch]} compact />)
    }
    exploreBatch.length = 0
  }

  const flushDesktop = (): void => {
    if (desktopBatch.length === 0) return
    body.push(<DesktopFilmstripCard key={`desk-${desktopBatch[0].id}`} items={[...desktopBatch]} compact />)
    desktopBatch.length = 0
  }

  if (latestTodoTool) {
    body.push(<TaskPlanCard key="turn-task-plan" item={latestTodoTool} turnActive={hasRunningWork} />)
  }

  for (const it of displayItems) {
    if (it.kind === 'tool' && isDesktopFilmstripTool(it.name)) {
      flushExplore()
      desktopBatch.push(it)
      continue
    }
    flushDesktop()

    if (
      it.kind === 'tool' &&
      it.status !== 'running' &&
      it.status !== 'error' &&
      isReadOnlyTool(it.name) &&
      !isWebSearchTool(it.name) &&
      !isSystemMetaTool(it.name)
    ) {
      exploreBatch.push(it)
      continue
    }
    flushExplore()

    switch (it.kind) {
      case 'tool':
        body.push(<EventCardRouter key={it.id} item={it} compact />)
        break
      case 'commentary':
        body.push(<ProcessCommentary key={it.id} item={it as CommentaryItem} />)
        break
      case 'subagent':
        body.push(<SubAgentCard key={it.id} events={(it as SubAgentItem).events} />)
        break
      case 'compaction':
        body.push(<CompactionDivider key={it.id} item={it as CompactionItem} />)
        break
      case 'phase':
        body.push(<PhaseCard key={it.id} text={it.text} />)
        break
      case 'notice':
        body.push(<NoticeCard key={it.id} item={it} />)
        break
      case 'assistant': {
        thoughtStep += 1
        body.push(<InlineReasoning key={`${it.id}-r`} item={it as AssistantItem} live={live} stepIndex={thoughtStep} />)
        break
      }
    }
  }
  flushDesktop()
  flushExplore()

  return (
    <div
      className={`turn-collapse${open ? ' turn-collapse--open' : ''}${hasRunningWork ? ' turn-collapse--running' : ''}${errorCount > 0 && !hasRunningWork ? ' turn-collapse--has-error' : ''}${isQuietThinkingTail ? ' turn-collapse--thinking-tail' : ''}`}
      data-kind={collapseKind}
    >
      <button
        type="button"
        className="turn-collapse__head"
        onClick={() => { userOverridden.current = true; setOpen((v) => !v) }}
        aria-expanded={open}
      >
        {isQuietThinkingTail ? null : hasRunningWork ? (
          <Loader2 size={13} className="turn-collapse__spinner animate-spin" aria-hidden />
        ) : errorCount > 0 ? (
          <AlertCircle size={13} className="turn-collapse__error-icon" aria-hidden />
        ) : (
          <SegmentIcon kind={summaryInfo.iconKind} />
        )}
        <span className="turn-collapse__label">{primaryLabel}</span>
        {metaText && <span className="turn-collapse__meta">{metaText}</span>}
        {!isQuietThinkingTail && (
          <ChevronDown size={13} className={`turn-collapse__chevron${open ? ' turn-collapse__chevron--open' : ''}`} />
        )}
      </button>
      {open && (
        <div className="turn-collapse__body">{body}</div>
      )}
    </div>
  )
}

/** 过程旁白行 — 兼容旧历史数据中的 commentary 节点 */
function ProcessCommentary({ item }: { item: CommentaryItem }): React.ReactElement | null {
  const text = item.text.trim()
  if (!text) return null
  return (
    <div className="process-commentary">
      <span className="process-commentary__bar" aria-hidden />
      <span className="process-commentary__text">{text}</span>
    </div>
  )
}

/** 内联推理 — 统一交由 CompactReasoningStep 呈现聚焦视窗（进行中）或单行摘要（已完成） */
export function InlineReasoning({
  item,
  live,
  stepIndex,
}: {
  item: AssistantItem
  live?: LiveStream
  stepIndex?: number
}): React.ReactElement | null {
  const reasoning = (!item.liveTextOnly && live && live.id === item.id ? live.reasoning : item.reasoning)?.trim()
  if (!reasoning) return null
  const running = !item.liveTextOnly && live?.id === item.id
    ? !live.reasoningComplete
    : Boolean(item.streaming && !item.reasoningComplete)

  return <CompactReasoningStep text={reasoning} running={running} stepIndex={stepIndex} />
}
