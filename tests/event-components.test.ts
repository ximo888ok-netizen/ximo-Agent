import { describe, it, expect } from 'vitest'
import type { ToolItem, TranscriptItem } from '@renderer/lib/transcriptTypes'
import type { StreamingSegment } from '@shared/types'
import { computeLineDiff, parseFileDiffFromTool } from '@renderer/components/transcript/events/FileDiffCard'
import { parseTerminalFromTool } from '@renderer/components/transcript/events/TerminalCard'
import { parseTodosFromTool } from '@renderer/components/transcript/events/TaskPlanCard'
import { extractWebSources } from '@renderer/components/transcript/events/WebSearchCard'
import { extractTurnArtifacts } from '@renderer/components/transcript/events/ArtifactCard'
import { parseIntentFromTool } from '@renderer/components/transcript/events/SystemMetaCards'
import { isDesktopFilmstripTool } from '@renderer/components/transcript/events/DesktopFilmstripCard'
import { processItemsFromSegments } from '@renderer/lib/transcriptAdapter/orderedProcess'

function makeTool(partial: Partial<ToolItem>): ToolItem {
  return {
    kind: 'tool',
    id: 't1',
    name: 'file_edit',
    args: '{}',
    readOnly: false,
    status: 'done',
    ...partial,
  }
}

describe('专用事件组件解析器与数据提取全量验证', () => {
  it('FileDiffCard：精准计算行级增删并解析 file_edit / multi_edit / file_write', () => {
    const diff = computeLineDiff('a\nb\nc', 'a\nb2\nb3\nc')
    expect(diff.added).toBe(2)
    expect(diff.removed).toBe(1)
    expect(diff.lines.some((l) => l.kind === 'del' && l.text === 'b')).toBe(true)
    expect(diff.lines.some((l) => l.kind === 'add' && l.text === 'b2')).toBe(true)

    const editParsed = parseFileDiffFromTool(
      makeTool({
        name: 'file_edit',
        args: JSON.stringify({
          path: 'D:/ximo1/ximo-Agent/src/App.tsx',
          old_str: 'const x = 1',
          new_str: 'const x = 2\nconst y = 3',
        }),
      }),
    )
    expect(editParsed.fileName).toBe('App.tsx')
    expect(editParsed.added).toBe(2)
    expect(editParsed.removed).toBe(1)

    const multiParsed = parseFileDiffFromTool(
      makeTool({
        name: 'multi_edit',
        args: JSON.stringify({
          path: 'src/index.ts',
          edits: [
            { old_str: 'foo', new_str: 'bar' },
            { old_str: 'baz', new_str: 'qux\nquux' },
          ],
        }),
      }),
    )
    expect(multiParsed.added).toBe(3)
    expect(multiParsed.removed).toBe(2)
  })

  it('TerminalCard：清洗 PowerShell 样板壳并识别退出码与错误态', () => {
    const info = parseTerminalFromTool(
      makeTool({
        name: 'terminal_exec',
        status: 'error',
        args: JSON.stringify({
          command: 'powershell -NoProfile -ExecutionPolicy Bypass -Command "npm run build"',
        }),
        output: 'Building...\nError: TS2322\nExit code: 2',
      }),
    )
    expect(info.displayCommand).toBe('npm run build')
    expect(info.exitCode).toBe(2)
  })

  it('TaskPlanCard：解析 todo_write 进度列表', () => {
    const todos = parseTodosFromTool(
      makeTool({
        name: 'todo_write',
        args: JSON.stringify({
          todos: [
            { content: '分析项目结构', status: 'completed' },
            { content: '编写测试', status: 'in_progress', activeForm: '正在编写单测' },
            { content: '构建发布', status: 'pending' },
          ],
        }),
      }),
    )
    expect(todos).toHaveLength(3)
    expect(todos[0].status).toBe('completed')
    expect(todos[1].activeForm).toBe('正在编写单测')
  })

  it('WebSearchCard：提取去重的 Markdown 与裸链接来源胶囊', () => {
    const { query, sources } = extractWebSources(
      makeTool({
        name: 'web_search',
        args: JSON.stringify({ query: 'DeepSeek V4.1' }),
        output:
          '参考 [官方文档](https://api-docs.deepseek.com/news) 以及 https://github.com/deepseek-ai/DeepSeek-V4 和重复链接 https://api-docs.deepseek.com/news',
      }),
    )
    expect(query).toBe('DeepSeek V4.1')
    expect(sources).toHaveLength(2)
    expect(sources[0].host).toBe('api-docs.deepseek.com')
    expect(sources[1].host).toBe('github.com')
  })

  it('ArtifactCard：提取已完成交付产物并自动分类 Word/Excel/PPT/HTML', () => {
    const turnItems: TranscriptItem[] = [
      makeTool({ id: 'a1', name: 'office_docs', status: 'done', args: JSON.stringify({ path: 'D:/reports/季度复盘.pptx' }) }),
      makeTool({ id: 'a2', name: 'file_write', status: 'done', args: JSON.stringify({ path: 'D:/reports/数据表.xlsx' }) }),
      makeTool({ id: 'a3', name: 'file_write', status: 'error', args: JSON.stringify({ path: 'D:/reports/失败文件.docx' }) }),
    ]
    const arts = extractTurnArtifacts(turnItems)
    expect(arts).toHaveLength(2)
    expect(arts[0]).toMatchObject({ fileName: '季度复盘.pptx', kind: 'slide', badge: 'PPT' })
    expect(arts[1]).toMatchObject({ fileName: '数据表.xlsx', kind: 'sheet', badge: 'EXCEL' })
  })

  it('SystemMetaCards & DesktopFilmstripCard & SubAgentCard：正确解析意图、桌面工具与子代理事件', () => {
    const intent = parseIntentFromTool(
      makeTool({
        name: '任务意图分析',
        args: JSON.stringify({ intent: '重构事件流' }),
        output: '**真实意图**：重构事件流\n**验收标准**：\n  1. 零跳变\n  2. 报错标红\n**建议阶段**：\n  1. 数据层\n  2. 组件层',
      }),
    )
    expect(intent.goal).toBe('重构事件流')
    expect(intent.criteria).toEqual(['零跳变', '报错标红'])
    expect(intent.phases).toEqual(['数据层', '组件层'])

    expect(isDesktopFilmstripTool('computer_use')).toBe(true)
    expect(isDesktopFilmstripTool('wsl_desktop')).toBe(true)
    expect(isDesktopFilmstripTool('file_read')).toBe(false)

    const segs: StreamingSegment[] = [
      {
        reasoning: '',
        content: '',
        toolCalls: [],
        expertEvents: [
          { expertId: 'exp-1', expertName: '前端专家', stage: 'started', taskSummary: '排查样式' },
          { expertId: 'exp-1', expertName: '前端专家', stage: 'finished', detail: '完成' },
        ],
      },
    ]
    const proc = processItemsFromSegments(segs, 'msg-sa')
    expect(proc.some((it) => it.kind === 'subagent')).toBe(true)
  })
})
