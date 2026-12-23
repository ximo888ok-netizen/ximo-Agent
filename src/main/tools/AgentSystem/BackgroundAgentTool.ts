/**
 * BackgroundAgentTool (Swarm v3) — 主对话原生多智能体集群编排工具
 *
 * 全面对标 2026 Claude Code Subagents / Kimi Agent Swarm / Codex Multi-Agent：
 * - `dispatch`：动态捏角色即时派发（支持 `rolePreset: explorer / worker / critic`，Worktree 自动隔离，12 路并行）
 * - `team`：多 Agent 协作编排，支持 `pipeline` / `parallel` / `dag`（`dependsOn` 依赖图）/ `best_of_n`（多路并发 + 异构 V4-Pro max 裁判综合）及外部 A2A 委派
 * - `steer`：向运行中的子 Agent 实时注入纠偏指令（不杀实例、不丢上下文）
 * - `resume`：唤醒已结束的子 Agent 在原会话与原 Worktree 中接着干活
 * - `a2a_discover`：探测外部标准 A2A Agent 能力清单 (`/.well-known/agent.json`)
 * - `list` / `status` / `stop`：全生命周期可观测与控制
 */

import type { Tool } from '../Tool'
import type { ToolCall, ToolContext, ToolDefinition, ToolResult, StreamChunk } from '@shared/types'
import { agentSystemStore } from '@main/AgentSystemStore'
import { teamOrchestrator } from '@main/AgentSystem/TeamOrchestrator'
import { wideSwarmEngine } from '@main/AgentSystem/WideSwarmEngine'
import { discoverA2aAgent } from '@main/AgentSystem/A2aClient'
import type {
  AgentApprovalPolicy,
  AgentComputerUseMode,
  AgentExecutionTarget,
  AgentMode,
  AgentRolePreset,
  AgentTeamStrategy,
} from '@shared/agent-definition'

function mapInheritedApprovalPolicy(level: ToolContext['autoModeLevel']): AgentApprovalPolicy | undefined {
  if (level === 'yolo') return 'yolo'
  if (level === 'safe') return 'safe'
  return undefined
}

export class BackgroundAgentTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'background_agent',
    description:
      '【Agent Swarm v3.5 双池多智能体集群引擎】支持重型 12 路 Worktree 编排 + 百路(100)宽域 Map-Reduce 扇出：\n' +
      '- list: 查看可用角色与活跃实例\n' +
      '- dispatch: 动态派发单个重型子 Agent（rolePreset="explorer"|"worker"|"critic"、Worktree 自动隔离）\n' +
      '- team: 启动多 Agent 协作编排（strategy: "pipeline" | "parallel" | "dag" | "best_of_n"；最多 12 步；支持 dependsOn / a2aEndpoint）\n' +
      '- wide_swarm: 【百路宽域 Map-Reduce】一次扇出最多 100 个轻量只读子任务并行调研/解析/对比（如调研 50 家竞品或批审 80 份条目），20 并发流控并汇总成结构化总表\n' +
      '- wide_retry: 仅精准重试 wide_swarm 中的失败或未完成条目\n' +
      '- wait: 阻塞等待指定 instanceId（支持 ins_* / team_* / wide_*）执行完毕并直接拿到汇总产出（严禁使用 terminal_exec sleep 轮询！）\n' +
      '- steer / resume: 向运行中实例实时纠偏 / 唤醒已完成实例原地续跑\n' +
      '- a2a_discover / status / stop: 探测外部 A2A Agent / 查进度 / 中止',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: '操作类型',
          enum: ['list', 'dispatch', 'team', 'wide_swarm', 'wide_retry', 'wait', 'steer', 'resume', 'a2a_discover', 'status', 'stop'],
        },
        agentId: { type: 'string', description: 'dispatch 时可选：目标角色 ID 或名称（留空则按 rolePreset 自动匹配）' },
        rolePreset: {
          type: 'string',
          enum: ['explorer', 'worker', 'critic', 'general'],
          description: 'dispatch 动态角色分级：explorer=只读极速勘察(Flash)；worker=Worktree隔离工程工人(Flash max)；critic=异构红队裁判(V4-Pro max)'
        },
        roleName: { type: 'string', description: 'dispatch 时可选动态临时角色名，如「安全审计员」「前端架构师」' },
        customSystemPrompt: { type: 'string', description: 'dispatch 时可选追加专属职责说明' },
        model: { type: 'string', description: 'dispatch 时可选显式指定模型 ID（如 deepseek-flash / deepseek-v4-pro）' },
        useWorktree: { type: 'boolean', description: 'dispatch 时是否启用独立 Git Worktree 沙箱（coding 模式 worker 默认自动开启）' },
        task: { type: 'string', description: 'dispatch / steer / resume 时的任务或纠偏/续跑指令' },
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
        workspacePath: { type: 'string', description: 'dispatch / team 时可选指定工作区目录' },
        waitForResult: { type: 'boolean', description: 'dispatch / team 时是否等待完成并直接返回汇总结果（若需根据结果回答用户，请务必设为 true，禁止用 sleep 轮询）' },
        title: { type: 'string', description: 'team 协作编排标题' },
        strategy: {
          type: 'string',
          description: 'team 协作策略：pipeline / parallel / dag / best_of_n（并行探索后自动拉起 V4-Pro max 异构裁判综合）',
          enum: ['pipeline', 'parallel', 'dag', 'best_of_n'],
        },
        steps: {
          type: 'array',
          description: 'team 协作步骤数组（最多 12 步），每项含 { id?, agentId?, rolePreset?, task, outputKey?, dependsOn?, workspacePath?, model?, a2aEndpoint?, a2aToken? }',
          items: { type: 'object' },
        },
        instanceId: { type: 'string', description: 'status / stop / steer / resume / wide_retry 时的目标实例/团队/宽域任务 ID' },
        a2aUrl: { type: 'string', description: 'a2a_discover 时的外部 Agent 根 URL（如 http://192.168.1.10:17888）' },
        items: {
          type: 'array',
          description: 'wide_swarm 时的待并行处理对象列表（最多 100 个字符串，如 50 个竞品名/URL/文件路径）',
          items: { type: 'string' },
        },
        promptTemplate: {
          type: 'string',
          description: 'wide_swarm 时每个子任务执行的统一指令模板（可用 {{item}} 指代当前对象）',
        },
        outputSchemaHint: {
          type: 'string',
          description: 'wide_swarm 时可选统一输出格式约束，如 "JSON: {name, price, pros, cons}"',
        },
        enableWebSearch: {
          type: 'boolean',
          description: 'wide_swarm 时是否为每个子任务开启 DeepSeek 原生深度联网搜索（默认 false）',
          default: false,
        },
        concurrency: {
          type: 'number',
          description: 'wide_swarm 并发滑窗大小（默认 20，最大 30）',
          default: 20,
        },
      },
      required: ['action'],
    },
  }

  async execute(
    toolCall: ToolCall,
    onChunk?: (chunk: StreamChunk) => void,
    signal?: AbortSignal,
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
          const defLines = defs.map((d) => `- ${d.emoji} ${d.name} (id=${d.id}, model=${d.model || '跟随全局'}, desktop=${d.computerUseMode || (d.useDesktop ? 'wsl' : 'none')}): ${d.description}`)
          const active = instances.slice(0, 10).map((i) => `- [${i.status}] ${i.id} · ${i.agentName}${i.rolePreset ? `(${i.rolePreset})` : ''}: ${i.task.slice(0, 60)}`)
          return this.ok(toolCall.id, `可用 Agent 角色（${defs.length}，支持 12 路并行）：\n${defLines.join('\n')}\n\n近期实例：\n${active.length ? active.join('\n') : '（无）'}`)
        }

        case 'dispatch': {
          const task = String(toolCall.arguments.task || '').trim()
          if (!task) return this.err(toolCall.id, 'dispatch 需要非空 task 参数')
          const res = await agentSystemStore.startInstance({
            agentId: typeof toolCall.arguments.agentId === 'string' ? toolCall.arguments.agentId : undefined,
            rolePreset: toolCall.arguments.rolePreset as AgentRolePreset | undefined,
            roleName: typeof toolCall.arguments.roleName === 'string' ? toolCall.arguments.roleName : undefined,
            customSystemPrompt: typeof toolCall.arguments.customSystemPrompt === 'string' ? toolCall.arguments.customSystemPrompt : undefined,
            model: typeof toolCall.arguments.model === 'string' ? toolCall.arguments.model : undefined,
            useWorktree: typeof toolCall.arguments.useWorktree === 'boolean' ? toolCall.arguments.useWorktree : undefined,
            task,
            mode: (context?.mode as AgentMode | undefined) ?? 'coding',
            approvalPolicy: mapInheritedApprovalPolicy(context?.autoModeLevel),
            workspacePath: typeof toolCall.arguments.workspacePath === 'string' ? toolCall.arguments.workspacePath : undefined,
            executionTarget: toolCall.arguments.executionTarget as AgentExecutionTarget | undefined,
            computerUseMode: toolCall.arguments.computerUseMode as AgentComputerUseMode | undefined,
            source: { scheduleId: 'chat-dispatch', scheduleName: 'Swarm 派发' },
          })
          if (!res.success || !res.instance) {
            return this.err(toolCall.id, res.message || '后台实例启动失败')
          }

          const wait = toolCall.arguments.waitForResult === true
          if (!wait) {
            return this.ok(
              toolCall.id,
              `✅ 已派发子 Agent：\`${res.instance.id}\`\n- 角色：${res.instance.agentName}（档位：${res.instance.rolePreset ?? 'general'}）\n- 状态：${res.instance.status}\n- 支持中途 \`steer\` 实时纠偏，完成后支持 \`resume\` 唤醒续跑。`,
            )
          }

          const finished = await agentSystemStore.waitForInstance(res.instance.id, 600_000, signal)
          if (signal?.aborted) {
            agentSystemStore.stopInstance(res.instance.id)
            return this.err(toolCall.id, '用户已中止，已同步停止后台子 Agent')
          }
          if (!finished) return this.err(toolCall.id, '等待实例结果超时')
          if (finished.status !== 'completed') {
            return this.err(toolCall.id, `子 Agent ${finished.id} 失败：${finished.error || finished.status}`)
          }
          const wtLine = finished.worktree
            ? `\n\n> 🌿 Worktree 隔离分支：\`${finished.worktree.branchName}\`（${finished.worktree.changedFiles ?? 0} 个变更文件）`
            : ''
          return this.ok(
            toolCall.id,
            `✅ 子 Agent（${finished.agentName} · ${finished.model || '默认'} · ${finished.tokens?.total ?? 0} tokens）已完成：\n\n${finished.resultPreview || '(无正文)'}${wtLine}`,
          )
        }

        case 'team': {
          const rawSteps = toolCall.arguments.steps
          if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
            return this.err(toolCall.id, 'team 需要非空 steps 数组')
          }
          const rawStrat = String(toolCall.arguments.strategy || 'pipeline')
          const strategy: AgentTeamStrategy =
            rawStrat === 'parallel' || rawStrat === 'dag' || rawStrat === 'best_of_n'
              ? rawStrat
              : 'pipeline'
          const wait = toolCall.arguments.waitForResult === true
          const res = await teamOrchestrator.startTeamRun(
            {
              title: String(toolCall.arguments.title || 'Swarm 协作编排'),
              strategy,
              mode: (context?.mode as AgentMode | undefined) ?? 'coding',
              approvalPolicy: mapInheritedApprovalPolicy(context?.autoModeLevel),
              workspacePath: typeof toolCall.arguments.workspacePath === 'string' ? toolCall.arguments.workspacePath : undefined,
              steps: rawSteps as Array<{
                id?: string
                agentId?: string
                task: string
                outputKey?: string
                dependsOn?: string[]
                rolePreset?: AgentRolePreset
                workspacePath?: string
                model?: string
                a2aEndpoint?: string
                a2aToken?: string
              }>,
            },
            wait,
            signal,
          )
          if (!res.success || !res.run) return this.err(toolCall.id, res.message || '协作编排启动失败')
          if (wait && signal?.aborted) return this.err(toolCall.id, '用户已中止，已同步停止协作编排')
          if (!wait) {
            return this.ok(
              toolCall.id,
              `✅ 已启动 Swarm 协作编排（\`${res.run.id}\` · 策略 \`${res.run.strategy}\`，共 ${res.run.steps.length} 步），可用 \`background_agent(action="status", instanceId="${res.run.id}")\` 追踪进度。`,
            )
          }
          return this.ok(
            toolCall.id,
            `✅ Swarm 协作编排完成（\`${res.run.id}\` · ${res.run.status}）：\n\n${res.run.summary || '(无汇总)'}`,
          )
        }

        case 'wide_swarm': {
          const items = Array.isArray(toolCall.arguments.items) ? toolCall.arguments.items.map(String) : []
          const promptTemplate = String(toolCall.arguments.promptTemplate || toolCall.arguments.task || '').trim()
          if (items.length === 0 || !promptTemplate) {
            return this.err(toolCall.id, 'wide_swarm 需要非空 items 数组和 promptTemplate 指令模板')
          }
          const wait = toolCall.arguments.waitForResult !== false
          const res = await wideSwarmEngine.startRun(
            {
              title: String(toolCall.arguments.title || `宽域并发（${items.length} 路）`),
              promptTemplate,
              items,
              outputSchemaHint: typeof toolCall.arguments.outputSchemaHint === 'string' ? toolCall.arguments.outputSchemaHint : undefined,
              enableWebSearch: toolCall.arguments.enableWebSearch === true,
              concurrency: typeof toolCall.arguments.concurrency === 'number' ? toolCall.arguments.concurrency : 20,
              model: typeof toolCall.arguments.model === 'string' ? toolCall.arguments.model : undefined,
            },
            wait,
            signal,
          )
          if (!res.success || !res.run) return this.err(toolCall.id, res.message || '宽域扇出启动失败')
          if (wait && signal?.aborted) return this.err(toolCall.id, '用户已中止，已同步停止百路宽域集群')
          if (!wait) {
            return {
              toolCallId: toolCall.id,
              toolName: 'background_agent',
              content: `✅ 已启动百路宽域集群 \`${res.run.id}\`（共 ${res.run.items.length} 路，并发窗口 ${res.run.concurrency}），实时热力进度已在界面呈现。`,
              success: true,
              metadata: { wideRunId: res.run.id, kind: 'wide_swarm' },
            }
          }
          return {
            toolCallId: toolCall.id,
            toolName: 'background_agent',
            content: res.run.summaryMarkdown || `✅ 宽域任务 ${res.run.id} 完成`,
            success: true,
            metadata: { wideRunId: res.run.id, kind: 'wide_swarm' },
          }
        }

        case 'wide_retry': {
          const id = String(toolCall.arguments.instanceId || '').trim()
          if (!id) return this.err(toolCall.id, 'wide_retry 需要 instanceId（wideRunId）')
          const res = await wideSwarmEngine.retryFailed(id, toolCall.arguments.waitForResult === true, signal)
          return res.success
            ? this.ok(toolCall.id, `🔁 已针对宽域任务 \`${id}\` 精准重试 ${res.retried} 个失败/未完成条目。`)
            : this.err(toolCall.id, res.message || '重试失败')
        }

        case 'wait': {
          const id = String(toolCall.arguments.instanceId || '').trim()
          if (!id) return this.err(toolCall.id, 'wait 需要 instanceId（支持 ins_* / team_* / wide_*）')
          if (id.startsWith('wide_')) {
            const run = await wideSwarmEngine.waitForRun(id, signal)
            if (!run) return this.err(toolCall.id, `未找到宽域任务：${id}`)
            return this.ok(toolCall.id, run.summaryMarkdown || `宽域任务 \`${run.id}\` 当前状态：${run.status}`)
          }
          if (id.startsWith('team_')) {
            const team = await teamOrchestrator.waitForRun(id, signal)
            if (!team) return this.err(toolCall.id, `未找到团队编排：${id}`)
            return this.ok(toolCall.id, `✅ Swarm 协作编排（\`${team.id}\` · ${team.status}）：\n\n${team.summary || '(无汇总)'}`)
          }
          const finished = await agentSystemStore.waitForInstance(id, 600_000, signal)
          if (!finished) return this.err(toolCall.id, `未找到实例或等待超时：${id}`)
          return finished.status === 'completed'
            ? this.ok(toolCall.id, `✅ 子 Agent（${finished.agentName}）已完成：\n\n${finished.resultPreview || '(无正文)'}`)
            : this.err(toolCall.id, `子 Agent ${finished.id} 未完成：${finished.error || finished.status}`)
        }

        case 'steer': {
          const id = String(toolCall.arguments.instanceId || '').trim()
          const msg = String(toolCall.arguments.task || '').trim()
          if (!id || !msg) return this.err(toolCall.id, 'steer 需要 instanceId 与 task（纠偏内容）')
          const res = agentSystemStore.steerInstance(id, msg)
          return res.success ? this.ok(toolCall.id, `🧭 ${res.message}`) : this.err(toolCall.id, res.message)
        }

        case 'resume': {
          const id = String(toolCall.arguments.instanceId || '').trim()
          const msg = String(toolCall.arguments.task || '').trim()
          if (!id || !msg) return this.err(toolCall.id, 'resume 需要 instanceId 与 task（续跑指令）')
          const res = await agentSystemStore.resumeInstance(id, msg)
          if (!res.success || !res.instance) return this.err(toolCall.id, res.message || '唤醒续跑失败')
          if (toolCall.arguments.waitForResult === true) {
            const finished = await agentSystemStore.waitForInstance(res.instance.id, 600_000, signal)
            if (signal?.aborted) {
              agentSystemStore.stopInstance(res.instance.id)
              return this.err(toolCall.id, '用户已中止续跑')
            }
            if (!finished) return this.err(toolCall.id, '等待续跑结果超时')
            return finished.status === 'completed'
              ? this.ok(toolCall.id, `✅ 续跑完成（${finished.agentName}）：\n\n${finished.resultPreview || '(无正文)'}`)
              : this.err(toolCall.id, `续跑失败：${finished.error || finished.status}`)
          }
          return this.ok(toolCall.id, `🔄 ${res.message || `已唤醒实例 ${id} 继续执行`}`)
        }

        case 'a2a_discover': {
          const url = String(toolCall.arguments.a2aUrl || '').trim()
          if (!url) return this.err(toolCall.id, 'a2a_discover 需要 a2aUrl 参数')
          const res = await discoverA2aAgent(url, signal)
          if (!res.ok || !res.card) return this.err(toolCall.id, `探测外部 A2A Agent 失败：${res.error || '未知错误'}`)
          return this.ok(
            toolCall.id,
            `## 🌐 发现外部 A2A Agent：${res.card.name}\n\n\`\`\`json\n${JSON.stringify(res.card, null, 2)}\n\`\`\``,
          )
        }

        case 'status': {
          const id = String(toolCall.arguments.instanceId || '').trim()
          if (!id) return this.err(toolCall.id, 'status 需要 instanceId 参数')
          const wide = wideSwarmEngine.getRun(id)
          if (wide) {
            const ok = wide.items.filter((i) => i.status === 'completed').length
            const fail = wide.items.filter((i) => i.status === 'error').length
            const runN = wide.items.filter((i) => i.status === 'running').length
            return this.ok(toolCall.id, `宽域任务 \`${wide.id}\`（${wide.status}）：完成 ${ok}/${wide.items.length} · 运行中 ${runN} · 失败 ${fail} · 消耗 ${wide.totalTokens.toLocaleString()} tok`)
          }
          const team = teamOrchestrator.getRun(id)
          if (team) {
            const lines = team.steps.map((s, i) =>
              `${i + 1}. [${s.status}] ${s.id} · ${s.agentName}${s.dependsOn?.length ? ` (依赖: ${s.dependsOn.join(',')})` : ''}: ${s.resultPreview?.slice(0, 120) || s.error || s.task.slice(0, 60)}`
            )
            return this.ok(toolCall.id, `Swarm 编排 \`${team.id}\`（${team.status} · ${team.strategy}）：\n${lines.join('\n')}`)
          }
          const list = await agentSystemStore.listInstances()
          const ins = list.find((i) => i.id === id)
          if (!ins) return this.err(toolCall.id, `未找到实例或团队：${id}`)
          return this.ok(
            toolCall.id,
            `实例 \`${ins.id}\`（${ins.agentName} · ${ins.rolePreset ?? 'general'}）\n- 状态：${ins.status}\n- 模型：${ins.model || '默认'}\n- 消耗：${ins.tokens?.total ?? 0} tokens\n- 纠偏/续跑：${ins.steeredCount ?? 0} / ${ins.resumedCount ?? 0}\n- 当前活动：${ins.activity || '无'}\n- 结果预览：${ins.resultPreview || ins.error || '进行中'}`,
          )
        }

        case 'stop': {
          const id = String(toolCall.arguments.instanceId || '').trim()
          if (!id) return this.err(toolCall.id, 'stop 需要 instanceId 参数')
          if (id.startsWith('wide_')) {
            const wRes = wideSwarmEngine.stopRun(id)
            return wRes.success
              ? this.ok(toolCall.id, `已中止百路宽域任务：${id}`)
              : this.err(toolCall.id, `未找到运行中的宽域任务：${id}`)
          }
          if (id.startsWith('team_')) {
            const tRes = teamOrchestrator.stopRun(id)
            return tRes.success
              ? this.ok(toolCall.id, `已中止协作编排及其子实例：${id}`)
              : this.err(toolCall.id, `未找到运行中的协作编排：${id}`)
          }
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
