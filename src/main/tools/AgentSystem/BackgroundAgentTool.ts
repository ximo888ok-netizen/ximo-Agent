/**
 * BackgroundAgentTool — 主对话直派 Agent 系统的原生工具
 *
 * 让主聊天 Agent 可以直接：
 * - dispatch：把耗时研究、编码或桌面 Computer Use 任务甩给后台 Agent（可等待结果或异步运行）
 * - team：发起多 Agent 协作编排（pipeline 流水线接力 / parallel 并行汇聚 + 共享黑板）
 * - list / status / stop：查看角色定义、运行中实例、获取结果或中止异常任务
 */

import type { Tool } from '../Tool'
import type { ToolCall, ToolContext, ToolDefinition, ToolResult, StreamChunk } from '@shared/types'
import { agentSystemStore } from '@main/AgentSystemStore'
import { teamOrchestrator } from '@main/AgentSystem/TeamOrchestrator'
import type { AgentComputerUseMode, AgentExecutionTarget, AgentMode } from '@shared/agent-definition'

export class BackgroundAgentTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'background_agent',
    description:
      '调用后台 Agent 系统执行独立或并行多 Agent 任务（支持 DeepSeek-V4.1-Flash-1214 桌面 Computer Use 与远程 ximo-OS 主机）。\n' +
      '动作：\n' +
      '- list: 列出可用的 Agent 角色定义与当前运行中的后台实例\n' +
      '- dispatch: 派发单个后台 Agent 实例（支持指定 agentId/角色名、computerUseMode: none/wsl/local/remote、executionTarget: local/remote-host、waitForResult: true 同步等待结果或 false 后台异步执行）\n' +
      '- team: 发起多 Agent 协作编排（strategy: "pipeline" 接力流水线 或 "parallel" 并行汇聚，steps 数组，自动通过共享黑板传递上下文）\n' +
      '- status: 查询某个实例或协作团队的最新状态与产出预览\n' +
      '- stop: 中止某个正在运行或排队的后台实例',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '操作类型',
          enum: ['list', 'dispatch', 'team', 'status', 'stop'],
        },
        agentId: { type: 'string', description: 'dispatch 时可选：目标 Agent 定义 ID 或名称（如 "桌面操控专家"）' },
        task: { type: 'string', description: 'dispatch 时的完整自包含任务指令' },
        computerUseMode: {
          type: 'string',
          description: 'dispatch 时可选覆盖桌面操控模式',
          enum: ['none', 'wsl', 'local', 'remote'],
        },
        executionTarget: {
          type: 'string',
          description: 'dispatch 时可选覆盖执行端点',
          enum: ['local', 'remote-host'],
        },
        workspacePath: { type: 'string', description: 'dispatch 时可选指定工作区目录' },
        waitForResult: { type: 'boolean', description: 'dispatch / team 时是否等待完成并直接返回结果（默认 false 异步后台执行）' },
        title: { type: 'string', description: 'team 协作编排标题' },
        strategy: { type: 'string', description: 'team 协作策略', enum: ['pipeline', 'parallel'] },
        steps: {
          type: 'array',
          description: 'team 协作步骤数组，每项含 { agentId, task, outputKey? }',
          items: { type: 'object' },
        },
        instanceId: { type: 'string', description: 'status / stop 时的目标实例 ID 或团队 ID' },
      },
      required: ['action'],
    },
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    _signal?: AbortSignal,
    context?: ToolContext,
  ): Promise<ToolResult> {
    const action = String(toolCall.arguments.action || '')
    onChunk?.({ toolStatus: 'calling', toolName: 'background_agent' })

    try {
      switch (action) {
        case 'list': {
          const [defs, instances] = await Promise.all([
            agentSystemStore.listDefinitions(),
            agentSystemStore.listInstances(),
          ])
          const defLines = defs.map((d) => `- ${d.emoji} ${d.name} (id=${d.id}, model=${d.model || '跟随全局'}, desktop=${d.computerUseMode || (d.useDesktop ? 'wsl' : 'none')}, target=${d.executionTarget || 'local'}): ${d.description}`)
          const active = instances.slice(0, 8).map((i) => `- [${i.status}] ${i.id} · ${i.agentName}: ${i.task.slice(0, 60)}`)
          return this.ok(toolCall.id, `可用 Agent 角色（${defs.length}）：\n${defLines.join('\n')}\n\n近期实例：\n${active.length ? active.join('\n') : '（无）'}`)
        }

        case 'dispatch': {
          const task = String(toolCall.arguments.task || '').trim()
          if (!task) return this.err(toolCall.id, 'dispatch 需要非空 task 参数')
          const res = await agentSystemStore.startInstance({
            agentId: typeof toolCall.arguments.agentId === 'string' ? toolCall.arguments.agentId : undefined,
            task,
            mode: (context?.mode as AgentMode | undefined) ?? 'office',
            workspacePath: typeof toolCall.arguments.workspacePath === 'string'
              ? toolCall.arguments.workspacePath
              : undefined,
            executionTarget: toolCall.arguments.executionTarget as AgentExecutionTarget | undefined,
            computerUseMode: toolCall.arguments.computerUseMode as AgentComputerUseMode | undefined,
            source: { scheduleId: 'chat-dispatch', scheduleName: '主对话派发' },
          })
          if (!res.success || !res.instance) {
            return this.err(toolCall.id, res.message || '后台实例启动失败')
          }

          const wait = toolCall.arguments.waitForResult === true
          if (!wait) {
            return this.ok(
              toolCall.id,
              `✅ 已派发后台 Agent 实例：${res.instance.id}\n- 执行角色：${res.instance.agentName}\n- 状态：${res.instance.status}\n- 执行端点：${res.instance.executionTarget ?? 'local'}（桌面：${res.instance.computerUseMode ?? 'none'}）\n可用 background_agent(action="status", instanceId="${res.instance.id}") 查询进展。`,
            )
          }

          const finished = await agentSystemStore.waitForInstance(res.instance.id)
          if (!finished) return this.err(toolCall.id, '等待实例结果超时')
          if (finished.status !== 'completed') {
            return this.err(toolCall.id, `后台实例 ${finished.id} 失败：${finished.error || finished.status}`)
          }
          return this.ok(
            toolCall.id,
            `✅ 后台 Agent（${finished.agentName}，${finished.tokens?.total ?? 0} tokens）已完成：\n\n${finished.resultPreview || '(无正文)'}`,
          )
        }

        case 'team': {
          const rawSteps = toolCall.arguments.steps
          if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
            return this.err(toolCall.id, 'team 需要非空 steps 数组')
          }
          const strategy = toolCall.arguments.strategy === 'parallel' ? 'parallel' : 'pipeline'
          const wait = toolCall.arguments.waitForResult === true
          const res = await teamOrchestrator.startTeamRun(
            {
              title: String(toolCall.arguments.title || '多 Agent 协作任务'),
              strategy,
              steps: rawSteps as Array<{ agentId: string; task: string; outputKey?: string }>,
            },
            wait,
          )
          if (!res.success || !res.run) return this.err(toolCall.id, res.message || '协作编排启动失败')
          if (!wait) {
            return this.ok(
              toolCall.id,
              `✅ 已启动多 Agent 协作编排（${res.run.id} · ${res.run.strategy}，共 ${res.run.steps.length} 步），可通过 background_agent(action="status", instanceId="${res.run.id}") 查询进度。`,
            )
          }
          return this.ok(
            toolCall.id,
            `✅ 多 Agent 协作编排完成（${res.run.id} · ${res.run.status}）：\n\n${res.run.summary || '(无汇总)'}`,
          )
        }

        case 'status': {
          const id = String(toolCall.arguments.instanceId || '').trim()
          if (!id) return this.err(toolCall.id, 'status 需要 instanceId 参数')
          const team = teamOrchestrator.getRun(id)
          if (team) {
            const lines = team.steps.map((s, i) => `${i + 1}. [${s.status}] ${s.agentName}: ${s.resultPreview?.slice(0, 120) || s.error || s.task.slice(0, 60)}`)
            return this.ok(toolCall.id, `协作编排 ${team.id}（${team.status} · ${team.strategy}）：\n${lines.join('\n')}`)
          }
          const list = await agentSystemStore.listInstances()
          const ins = list.find((i) => i.id === id)
          if (!ins) return this.err(toolCall.id, `未找到实例或团队：${id}`)
          return this.ok(
            toolCall.id,
            `实例 ${ins.id}（${ins.agentName}）\n- 状态：${ins.status}\n- 模型：${ins.model || '默认'}\n- 消耗：${ins.tokens?.total ?? 0} tokens\n- 当前活动：${ins.activity || '无'}\n- 结果预览：${ins.resultPreview || ins.error || '进行中'}`,
          )
        }

        case 'stop': {
          const id = String(toolCall.arguments.instanceId || '').trim()
          if (!id) return this.err(toolCall.id, 'stop 需要 instanceId 参数')
          const res = agentSystemStore.stopInstance(id)
          return res.success
            ? this.ok(toolCall.id, `已中止后台实例：${id}`)
            : this.err(toolCall.id, `未找到运行中的实例：${id}`)
        }

        default:
          return this.err(toolCall.id, `未知 action：${action}`)
      }
    } catch (e) {
      return this.err(toolCall.id, (e as Error).message)
    }
  }

  private ok(id: string, content: string): ToolResult {
    return { toolCallId: id, toolName: 'background_agent', content, success: true }
  }

  private err(id: string, error: string): ToolResult {
    return { toolCallId: id, toolName: 'background_agent', content: '', success: false, error }
  }
}
