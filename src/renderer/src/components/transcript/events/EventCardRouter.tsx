/**
 * EventCardRouter — 专用事件组件统一分发路由
 *
 * 按工具语义将 ToolItem 分发至最匹配的可视化组件，避免 TurnCollapse 膨胀：
 * - 系统元事件（意图分析 / 监督审查 / 自动续跑） → SystemMetaCards
 * - 文件变更（file_edit / multi_edit / file_write / file_delete / move_file） → FileDiffCard
 * - 终端与代码执行（terminal_exec / code_execute / git_operations） → TerminalCard
 * - 联网搜索与抓取（web_search / web_fetch / web_research / web_cache） → WebSearchCard
 * - 电脑与浏览器操控（computer_use / wsl_desktop / browser_*） → DesktopFilmstripCard
 * - 其余通用 / MCP / 自定义工具 → ToolCard（带报错自动展开兜底）
 */

import { memo } from 'react'
import type { ToolItem } from '@renderer/lib/transcriptTypes'
import { ToolCard } from '../ToolCard'
import { FileDiffCard } from './FileDiffCard'
import { TerminalCard } from './TerminalCard'
import { WebSearchCard } from './WebSearchCard'
import { DesktopFilmstripCard, isDesktopFilmstripTool } from './DesktopFilmstripCard'
import { IntentChainCard, SupervisionCard, MilestoneDivider } from './SystemMetaCards'
import { SwarmLiveCard } from './SwarmLiveCard'

const FILE_DIFF_TOOLS = new Set([
  'file_edit',
  'multi_edit',
  'file_write',
  'file_delete',
  'move_file',
])

const TERMINAL_TOOLS = new Set([
  'terminal_exec',
  'terminal_output',
  'terminal_kill',
  'code_execute',
  'git_operations',
  'bash',
])

const WEB_TOOLS = new Set([
  'web_search',
  'web_fetch',
  'web_research',
  'web_cache',
])

export function isSystemMetaTool(name: string): boolean {
  return name === '任务意图分析' || name === '监督审查' || name === '自动续跑'
}

export function isWebSearchTool(name: string): boolean {
  return WEB_TOOLS.has(name)
}

export const EventCardRouter = memo(function EventCardRouter({
  item,
  compact = true,
  detailed = false,
}: {
  item: ToolItem
  compact?: boolean
  detailed?: boolean
}): React.ReactElement {
  if (item.name === '任务意图分析') return <IntentChainCard item={item} />
  if (item.name === '监督审查') return <SupervisionCard item={item} />
  if (item.name === '自动续跑') {
    const label = (item.output || '自动续跑').replace(/^🔄\s*/, '')
    return <MilestoneDivider kind="continuation" text={label} />
  }

  if (item.name === 'background_agent') {
    return <SwarmLiveCard item={item} />
  }
  if (FILE_DIFF_TOOLS.has(item.name)) {
    return <FileDiffCard item={item} compact={compact} defaultExpanded={detailed} />
  }
  if (TERMINAL_TOOLS.has(item.name)) {
    return <TerminalCard item={item} compact={compact} defaultExpanded={detailed} />
  }
  if (WEB_TOOLS.has(item.name)) {
    return <WebSearchCard item={item} compact={compact} />
  }
  if (isDesktopFilmstripTool(item.name)) {
    return <DesktopFilmstripCard items={[item]} compact={compact} />
  }

  return <ToolCard item={item} compact={compact} />
})
