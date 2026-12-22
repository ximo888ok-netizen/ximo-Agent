/**
 * BackgroundTools — 后台终端进程观测与终止工具
 * - terminal_output：读取指定 jobId 的增量/尾部日志，或不传 jobId 列出全部后台任务
 * - terminal_kill：干净终止后台任务及其整棵子进程树
 */

import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'
import { backgroundProcessManager } from './BackgroundProcessManager'

export class TerminalOutputTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'terminal_output',
    description:
      '查看通过 terminal_exec(background=true) 启动的后台任务状态与日志输出。不传 jobId 时列出全部后台任务；传入 jobId 时读取该任务的输出（支持增量读取与短暂等待新日志）。',
    parameters: {
      type: 'object',
      properties: {
        jobId: {
          type: 'string',
          description: '后台任务 ID（省略则列出全部后台任务）',
        },
        incremental: {
          type: 'boolean',
          description: '是否仅返回自上次读取以来的新增日志，默认 true',
          default: true,
        },
        waitSeconds: {
          type: 'number',
          description: '若任务仍在运行，最多等待多少秒以采集新输出（0~30s），默认 0',
          default: 0,
        },
        tailChars: {
          type: 'number',
          description: '最多返回尾部字符数，默认 8000',
          default: 8000,
        },
      },
      required: [],
    },
  }

  async execute(toolCall: ToolCall, onChunk?: (chunk: StreamChunk) => void): Promise<ToolResult> {
    const jobId = (toolCall.arguments.jobId as string | undefined)?.trim()
    onChunk?.({ toolStatus: 'calling', toolName: 'terminal_output' })

    if (!jobId) {
      const jobs = backgroundProcessManager.listJobs()
      if (jobs.length === 0) {
        return {
          toolCallId: toolCall.id,
          toolName: 'terminal_output',
          content: '当前没有后台终端任务。',
          success: true,
          metadata: { count: 0 },
        }
      }
      const lines = jobs.map(
        (j) =>
          `- \`${j.jobId}\` [${j.status}] (${j.shellLabel}, PID ${j.pid ?? '-'}, ${j.uptimeSec}s) \`${j.command}\``,
      )
      return {
        toolCallId: toolCall.id,
        toolName: 'terminal_output',
        content: `## 后台终端任务 (${jobs.length})\n\n${lines.join('\n')}`,
        success: true,
        metadata: { count: jobs.length, jobs },
      }
    }

    const res = await backgroundProcessManager.readOutput(jobId, {
      incremental: (toolCall.arguments.incremental as boolean | undefined) ?? true,
      waitSeconds: (toolCall.arguments.waitSeconds as number | undefined) ?? 0,
      tailChars: (toolCall.arguments.tailChars as number | undefined) ?? 8000,
    })

    if (!res) {
      return {
        toolCallId: toolCall.id,
        toolName: 'terminal_output',
        content: '',
        success: false,
        error: `未找到后台任务：${jobId}`,
      }
    }

    const { snapshot, stdout, stderr } = res
    let content = `**任务**: \`${snapshot.jobId}\` | **状态**: ${snapshot.status}`
    if (snapshot.exitCode !== null) content += ` (exit ${snapshot.exitCode})`
    content += ` | **运行时长**: ${snapshot.uptimeSec}s | **Shell**: ${snapshot.shellLabel}\n`
    content += `\`\`\`\n> ${snapshot.command}\n`
    if (stdout) content += `${stdout}\n`
    if (stderr) content += `[stderr]\n${stderr}\n`
    if (!stdout && !stderr) content += '（暂无新输出）\n'
    content += '```'

    return {
      toolCallId: toolCall.id,
      toolName: 'terminal_output',
      content,
      success: true,
      displayType: 'code',
      metadata: { ...snapshot },
    }
  }
}

export class TerminalKillTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'terminal_kill',
    description: '终止通过 terminal_exec(background=true) 启动的后台终端任务及其子进程树。',
    parameters: {
      type: 'object',
      properties: {
        jobId: {
          type: 'string',
          description: '要终止的后台任务 ID',
        },
      },
      required: ['jobId'],
    },
  }

  async execute(toolCall: ToolCall, onChunk?: (chunk: StreamChunk) => void): Promise<ToolResult> {
    const jobId = (toolCall.arguments.jobId as string | undefined)?.trim()
    if (!jobId) {
      return {
        toolCallId: toolCall.id,
        toolName: 'terminal_kill',
        content: '',
        success: false,
        error: '缺少 jobId 参数',
      }
    }

    onChunk?.({ toolStatus: 'calling', toolName: 'terminal_kill' })
    const snapshot = backgroundProcessManager.killJob(jobId)
    if (!snapshot) {
      return {
        toolCallId: toolCall.id,
        toolName: 'terminal_kill',
        content: '',
        success: false,
        error: `未找到后台任务：${jobId}`,
      }
    }

    return {
      toolCallId: toolCall.id,
      toolName: 'terminal_kill',
      content: `已终止后台任务 \`${snapshot.jobId}\`（\`${snapshot.command}\`，运行时长 ${snapshot.uptimeSec}s）。`,
      success: true,
      metadata: { ...snapshot },
    }
  }
}
