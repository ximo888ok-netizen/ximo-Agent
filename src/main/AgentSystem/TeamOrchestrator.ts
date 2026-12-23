/**
 * TeamOrchestrator v3 — 多 Agent 集群编排引擎（Pipeline / Parallel / DAG 依赖图 / Best-of-N 异构裁判 / A2A 联邦）
 *
 * 四大编排模式：
 * - `pipeline`：顺序接力流水线，每步自动继承所有前序共享黑板产物
 * - `parallel`：全并发扇出汇聚
 * - `dag`：任意有向无环图调度（`dependsOn: ['step_1', 'step_2']`），前置就绪即并发释放，自动检环防死锁
 * - `best_of_n`：多路候选方案全并行探索后，自动拉起异构 **`DeepSeek-V4-Pro (max)` 红队裁判** 对比裁决并综合最强终稿
 *
 * 任一步骤若指定 `a2aEndpoint`，将自动通过标准 A2A 协议委派给局域网/云端外部 Agent 并将结果写回黑板。
 */

import { BrowserWindow } from 'electron'
import { agentSystemStore } from '../AgentSystemStore'
import { dispatchA2aTask } from './A2aClient'
import { genId } from './gen-id'
import {
  CRITIC_AGENT_ID,
  type AgentRolePreset,
  type AgentTeamRun,
  type AgentTeamStep,
  type AgentTeamStrategy,
} from '@shared/agent-definition'

export interface TeamRunDraft {
  title: string
  strategy: AgentTeamStrategy
  workspacePath?: string
  steps: Array<{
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
  }>
}

const MAX_TEAM_RUNS = 20
const MAX_TEAM_STEPS = 12

class TeamOrchestratorImpl {
  private runs: AgentTeamRun[] = []

  private pushUpdate(): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('agent-instance:updated')
    }
  }

  listRuns(): AgentTeamRun[] {
    return [...this.runs]
  }

  getRun(id: string): AgentTeamRun | undefined {
    return this.runs.find((r) => r.id === id)
  }

  /** 启动多 Agent 协作编排（支持立即返回或等待全部步骤与裁判综合完成） */
  async startTeamRun(
    draft: TeamRunDraft,
    waitForCompletion = false,
  ): Promise<{ success: boolean; run?: AgentTeamRun; message?: string }> {
    const validSteps = (draft.steps ?? []).filter((s) => s.task?.trim())
    if (validSteps.length === 0) {
      return { success: false, message: '至少需要 1 个协作步骤' }
    }
    if (validSteps.length > MAX_TEAM_STEPS) {
      return { success: false, message: `单次协作编排最多支持 ${MAX_TEAM_STEPS} 个步骤` }
    }

    const defs = await agentSystemStore.listDefinitions()
    const runId = genId('team')
    const strategy: AgentTeamStrategy =
      draft.strategy === 'parallel' || draft.strategy === 'dag' || draft.strategy === 'best_of_n'
        ? draft.strategy
        : 'pipeline'

    const steps: AgentTeamStep[] = validSteps.map((s, idx) => {
      const matched = s.agentId
        ? defs.find((d) => d.id === s.agentId || d.name === s.agentId)
        : undefined
      const stepId = s.id?.trim() || `step_${idx + 1}`
      return {
        id: stepId,
        agentId: matched?.id ?? s.agentId ?? defs[0]?.id ?? 'agent_default_assistant',
        agentName: s.a2aEndpoint
          ? `🌐 A2A(${s.a2aEndpoint.replace(/^https?:\/\//i, '').slice(0, 24)})`
          : (matched?.name ?? s.rolePreset ?? s.agentId ?? 'Agent'),
        task: s.task.trim(),
        outputKey: s.outputKey?.trim() || `${stepId}_output`,
        dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map(String).filter(Boolean) : undefined,
        rolePreset: s.rolePreset,
        workspacePath: s.workspacePath || draft.workspacePath,
        model: s.model,
        a2aEndpoint: s.a2aEndpoint,
        a2aToken: s.a2aToken,
        status: 'pending',
      }
    })

    const run: AgentTeamRun = {
      id: runId,
      title: draft.title?.trim() || `协作编排（${steps.length} 步 · ${strategy}）`,
      strategy,
      status: 'running',
      startedAt: Date.now(),
      steps,
      blackboard: {},
    }

    this.runs.unshift(run)
    if (this.runs.length > MAX_TEAM_RUNS) this.runs = this.runs.slice(0, MAX_TEAM_RUNS)
    this.pushUpdate()

    const execPromise = this.executeRun(run)
    if (waitForCompletion) {
      await execPromise
    } else {
      void execPromise
    }
    return { success: true, run }
  }

  private async executeRun(run: AgentTeamRun): Promise<void> {
    try {
      if (run.strategy === 'pipeline') {
        await this.executePipeline(run)
      } else if (run.strategy === 'dag') {
        await this.executeDag(run)
      } else if (run.strategy === 'best_of_n') {
        await this.executeBestOfN(run)
      } else {
        await this.executeParallel(run)
      }

      const failed = run.steps.filter((s) => s.status === 'error')
      run.status = failed.length > 0 && !run.synthesizedVerdict ? 'error' : 'completed'
      if (failed.length > 0) {
        run.error = `${failed.length}/${run.steps.length} 个步骤执行失败`
      }

      const stepSummaries = run.steps
        .map((s, i) => `### 步骤 ${i + 1} · ${s.agentName || s.agentId}（${s.status === 'completed' ? '完成' : '失败'}）\n${s.resultPreview || s.error || '(无输出)'}`)
        .join('\n\n')

      run.summary = run.synthesizedVerdict
        ? `## ⚖️ 异构裁判综合裁决（DeepSeek-V4-Pro max）\n\n${run.synthesizedVerdict}\n\n---\n\n## 各路候选执行明细\n\n${stepSummaries}`
        : stepSummaries
    } catch (e) {
      run.status = 'error'
      run.error = (e as Error).message.slice(0, 300)
    } finally {
      run.finishedAt = Date.now()
      this.pushUpdate()
    }
  }

  /** 执行单个步骤（支持本地 Swarm 实例与外部 A2A 联邦委派） */
  private async runSingleStep(run: AgentTeamRun, step: AgentTeamStep, blackboardKeys?: string[]): Promise<void> {
    step.status = 'running'
    this.pushUpdate()

    const keys = blackboardKeys ?? Object.keys(run.blackboard)
    const relevantEntries = keys
      .filter((k) => run.blackboard[k] !== undefined)
      .map((k) => `### [${k}]\n${run.blackboard[k].slice(0, 4000)}`)

    const fullTask = relevantEntries.length > 0
      ? `${step.task}\n\n## 上游共享黑板产物（请直接继承使用）\n${relevantEntries.join('\n\n')}`
      : step.task

    // 外部 A2A 联邦委派分支
    if (step.a2aEndpoint?.trim()) {
      const a2a = await dispatchA2aTask(step.a2aEndpoint, fullTask, step.a2aToken)
      if (!a2a.ok) {
        step.status = 'error'
        step.error = a2a.error || 'A2A 外部委派失败'
      } else {
        step.status = 'completed'
        step.resultPreview = a2a.output.slice(0, 2000)
        if (step.outputKey) run.blackboard[step.outputKey] = a2a.output
      }
      this.pushUpdate()
      return
    }

    const dispatched = await agentSystemStore.startInstance({
      agentId: step.agentId,
      task: fullTask,
      rolePreset: step.rolePreset,
      workspacePath: step.workspacePath,
      model: step.model,
      teamRunId: run.id,
      source: { scheduleId: run.id, scheduleName: `Swarm · ${run.title}` },
    })

    if (!dispatched.success || !dispatched.instance) {
      step.status = 'error'
      step.error = dispatched.message || '步骤启动失败'
      this.pushUpdate()
      return
    }

    step.instanceId = dispatched.instance.id
    this.pushUpdate()

    const finished = await agentSystemStore.waitForInstance(dispatched.instance.id)
    if (!finished || finished.status !== 'completed') {
      step.status = 'error'
      step.error = finished?.error || '步骤未完成'
    } else {
      step.status = 'completed'
      step.resultPreview = finished.resultPreview || ''
      if (step.outputKey) {
        run.blackboard[step.outputKey] = finished.resultPreview || '(无输出)'
      }
    }
    this.pushUpdate()
  }

  private async executePipeline(run: AgentTeamRun): Promise<void> {
    for (const step of run.steps) {
      await this.runSingleStep(run, step)
      if (step.status === 'error') break
    }
  }

  private async executeParallel(run: AgentTeamRun): Promise<void> {
    await Promise.all(run.steps.map((step) => this.runSingleStep(run, step, [])))
  }

  /**
   * DAG 有向无环图调度器：
   * - 任何 `dependsOn` 全部完成的节点立即并发释放；
   * - 下游节点只注入其显式依赖的上游黑板键（防止无关上下文噪音）；
   * - 自动检测环依赖或上游失败阻断。
   */
  private async executeDag(run: AgentTeamRun): Promise<void> {
    const byId = new Map(run.steps.map((s) => [s.id, s]))

    while (true) {
      const pending = run.steps.filter((s) => s.status === 'pending')
      if (pending.length === 0) break

      // 标记上游已失败的节点为 error（避免死锁空等）
      let blockedMarked = false
      for (const s of pending) {
        const deps = s.dependsOn ?? []
        const failedDep = deps.find((d) => byId.get(d)?.status === 'error')
        if (failedDep) {
          s.status = 'error'
          s.error = `前置依赖 ${failedDep} 失败，已跳过`
          blockedMarked = true
        }
      }
      if (blockedMarked) {
        this.pushUpdate()
        continue
      }

      const ready = pending.filter((s) => {
        const deps = s.dependsOn ?? []
        return deps.every((d) => {
          const upstream = byId.get(d)
          return !upstream || upstream.status === 'completed'
        })
      })

      if (ready.length === 0) {
        for (const s of pending) {
          s.status = 'error'
          s.error = '检测到 DAG 循环依赖，无法继续调度'
        }
        this.pushUpdate()
        break
      }

      await Promise.all(
        ready.map((step) => {
          const depKeys = (step.dependsOn ?? [])
            .map((d) => byId.get(d)?.outputKey)
            .filter((k): k is string => Boolean(k))
          return this.runSingleStep(run, step, depKeys)
        })
      )
    }
  }

  /**
   * Best-of-N 异构裁判综合：
   * 1. 所有候选步骤全并行探索不同思路/实现路径；
   * 2. 自动拉起异构 DeepSeek-V4-Pro (max) 红队裁判节点综合对比所有候选产出并给出最优终稿。
   */
  private async executeBestOfN(run: AgentTeamRun): Promise<void> {
    await Promise.all(run.steps.map((step) => this.runSingleStep(run, step, [])))

    const succeeded = run.steps.filter((s) => s.status === 'completed')
    if (succeeded.length === 0) return

    const judgeStep: AgentTeamStep = {
      id: 'step_synthesizer',
      agentId: CRITIC_AGENT_ID,
      agentName: '⚖️ 异构裁判 (V4-Pro max)',
      rolePreset: 'critic',
      task: [
        `你现在担任「${run.title}」的最终异构裁判（Best-of-N Synthesizer）。`,
        `上方共享黑板包含 ${succeeded.length} 路独立并行子 Agent 的探索结果。`,
        '请严格完成以下任务：',
        '1. 逐一对比各路方案的核心论据、正确性、盲点与潜在风险；',
        '2. 指出相互矛盾之处并给出确定性裁决；',
        '3. 汲取各路精华，输出一份**最终最强、无矛盾、可直接执行的综合终稿**。',
      ].join('\n'),
      outputKey: 'synthesized_verdict',
      status: 'pending',
    }

    run.steps.push(judgeStep)
    this.pushUpdate()
    await this.runSingleStep(run, judgeStep, Object.keys(run.blackboard))
    if (judgeStep.status === 'completed') {
      run.synthesizedVerdict = run.blackboard.synthesized_verdict || judgeStep.resultPreview || ''
    }
  }
}

export const teamOrchestrator = new TeamOrchestratorImpl()
