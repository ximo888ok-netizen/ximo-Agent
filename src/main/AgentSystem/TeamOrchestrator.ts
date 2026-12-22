/**
 * TeamOrchestrator — 多 Agent 协作编排引擎（流水线接力 + 并行汇聚 + 共享工件黑板）
 *
 * 突破原先“各跑各的互不相通”的局限：
 * - pipeline（流水线）：步骤依次执行，前一步的完整产出自动写入共享黑板并注入下一步提示词
 * - parallel（并行汇聚）：所有步骤并发执行，收集全部结果到黑板后生成结构化汇聚摘要
 */

import { BrowserWindow } from 'electron'
import { agentSystemStore } from '../AgentSystemStore'
import { genId } from './gen-id'
import type { AgentTeamRun, AgentTeamStep } from '@shared/agent-definition'

export interface TeamRunDraft {
  title: string
  strategy: 'pipeline' | 'parallel'
  steps: Array<{
    agentId: string
    task: string
    outputKey?: string
  }>
}

const MAX_TEAM_RUNS = 20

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

  /** 启动多 Agent 协作运行（支持立即返回或等待全部步骤完成） */
  async startTeamRun(
    draft: TeamRunDraft,
    waitForCompletion = false,
  ): Promise<{ success: boolean; run?: AgentTeamRun; message?: string }> {
    const validSteps = (draft.steps ?? []).filter((s) => s.task?.trim())
    if (validSteps.length === 0) {
      return { success: false, message: '至少需要 1 个协作步骤' }
    }
    if (validSteps.length > 6) {
      return { success: false, message: '单次协作编排最多支持 6 个步骤' }
    }

    const defs = await agentSystemStore.listDefinitions()
    const runId = genId('team')
    const steps: AgentTeamStep[] = validSteps.map((s, idx) => {
      const matched = defs.find((d) => d.id === s.agentId || d.name === s.agentId) ?? defs[0]
      return {
        id: `step_${idx + 1}`,
        agentId: matched?.id ?? s.agentId,
        agentName: matched?.name ?? s.agentId,
        task: s.task.trim(),
        outputKey: s.outputKey?.trim() || `step_${idx + 1}_output`,
        status: 'pending',
      }
    })

    const run: AgentTeamRun = {
      id: runId,
      title: draft.title?.trim() || `协作编排（${steps.length} 步）`,
      strategy: draft.strategy === 'parallel' ? 'parallel' : 'pipeline',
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
      } else {
        await this.executeParallel(run)
      }

      const failed = run.steps.filter((s) => s.status === 'error')
      run.status = failed.length > 0 ? 'error' : 'completed'
      if (failed.length > 0) {
        run.error = `${failed.length}/${run.steps.length} 个步骤执行失败`
      }
      run.summary = run.steps
        .map((s, i) => `### 步骤 ${i + 1} · ${s.agentName || s.agentId}（${s.status === 'completed' ? '完成' : '失败'}）\n${s.resultPreview || s.error || '(无输出)'}`)
        .join('\n\n')
    } catch (e) {
      run.status = 'error'
      run.error = (e as Error).message.slice(0, 300)
    } finally {
      run.finishedAt = Date.now()
      this.pushUpdate()
    }
  }

  private async executePipeline(run: AgentTeamRun): Promise<void> {
    for (let i = 0; i < run.steps.length; i++) {
      const step = run.steps[i]
      step.status = 'running'
      this.pushUpdate()

      const blackboardBlock = Object.keys(run.blackboard).length > 0
        ? '\n\n## 前序步骤共享黑板（可直接继承使用）\n' + Object.entries(run.blackboard)
            .map(([k, v]) => `### [${k}]\n${v.slice(0, 3000)}`)
            .join('\n\n')
        : ''

      const dispatched = await agentSystemStore.startInstance({
        agentId: step.agentId,
        task: `${step.task}${blackboardBlock}`,
        teamRunId: run.id,
        source: { scheduleId: run.id, scheduleName: `协作 · ${run.title}` },
      })

      if (!dispatched.success || !dispatched.instance) {
        step.status = 'error'
        step.error = dispatched.message || '步骤启动失败'
        this.pushUpdate()
        break
      }

      step.instanceId = dispatched.instance.id
      this.pushUpdate()
      const finished = await agentSystemStore.waitForInstance(dispatched.instance.id)
      if (!finished || finished.status !== 'completed') {
        step.status = 'error'
        step.error = finished?.error || '步骤未完成'
        this.pushUpdate()
        break
      }

      step.status = 'completed'
      step.resultPreview = finished.resultPreview || ''
      if (step.outputKey) {
        run.blackboard[step.outputKey] = finished.resultPreview || '(无输出)'
      }
      this.pushUpdate()
    }
  }

  private async executeParallel(run: AgentTeamRun): Promise<void> {
    await Promise.all(run.steps.map(async (step) => {
      step.status = 'running'
      this.pushUpdate()

      const dispatched = await agentSystemStore.startInstance({
        agentId: step.agentId,
        task: step.task,
        teamRunId: run.id,
        source: { scheduleId: run.id, scheduleName: `并行团队 · ${run.title}` },
      })

      if (!dispatched.success || !dispatched.instance) {
        step.status = 'error'
        step.error = dispatched.message || '启动失败'
        this.pushUpdate()
        return
      }

      step.instanceId = dispatched.instance.id
      this.pushUpdate()
      const finished = await agentSystemStore.waitForInstance(dispatched.instance.id)
      if (!finished || finished.status !== 'completed') {
        step.status = 'error'
        step.error = finished?.error || '执行失败'
      } else {
        step.status = 'completed'
        step.resultPreview = finished.resultPreview || ''
        if (step.outputKey) {
          run.blackboard[step.outputKey] = finished.resultPreview || '(无输出)'
        }
      }
      this.pushUpdate()
    }))
  }
}

export const teamOrchestrator = new TeamOrchestratorImpl()
