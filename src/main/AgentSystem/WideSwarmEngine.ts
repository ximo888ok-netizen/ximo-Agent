/**
 * WideSwarmEngine — 百路宽域 Map-Reduce 轻量子 Agent 扇出引擎（对标 Kimi Swarm / Manus Wide Research）
 *
 * 专治「高并发、宽视野、纯信息/批处理」任务（如调研 50 家竞品、批审 80 份合同/文件、分析 100 个网页）：
 * - 单次支持最高 **100 个独立子任务**（滑窗并发默认 20，最高 30，充分吃满 DeepSeek-V4.1-Flash 2500 并发上限而不卡死本机网络/CPU）；
 * - 支持官方 DeepSeek-V4.1-Flash 原生服务端深度搜索 (`deepseek_web_search` + `deepseek_read_url`)；
 * - 实时通过 `wide-swarm:updated` IPC 推送每个子格状态（queued / running / completed / error），驱动主对话与右栏热力矩阵格 + 实时生长结果表；
 * - 支持单点失败精准重试（`retryFailed`），绝不重跑已成功条目。
 */

import { BrowserWindow } from 'electron'
import { loadSettings } from '../store'
import { resolveActiveProvider } from '../deepseek/provider'
import { DS_MODEL_FLASH } from '@shared/models'
import { genId } from './gen-id'

export interface WideSwarmItemState {
  index: number
  label: string
  status: 'queued' | 'running' | 'completed' | 'error'
  startedAt?: number
  finishedAt?: number
  tokens?: number
  output?: string
  error?: string
}

export interface WideSwarmRun {
  id: string
  title: string
  promptTemplate: string
  outputSchemaHint?: string
  model: string
  enableWebSearch: boolean
  concurrency: number
  status: 'running' | 'completed' | 'error' | 'stopped'
  startedAt: number
  finishedAt?: number
  totalTokens: number
  items: WideSwarmItemState[]
  summaryMarkdown?: string
}

export interface WideSwarmDraft {
  title: string
  promptTemplate: string
  items: string[]
  outputSchemaHint?: string
  enableWebSearch?: boolean
  concurrency?: number
  model?: string
}

const MAX_WIDE_ITEMS = 100
const MAX_WIDE_RUNS = 15

class WideSwarmEngineImpl {
  private runs: WideSwarmRun[] = []
  private controllers = new Map<string, AbortController>()
  private runPromises = new Map<string, Promise<void>>()

  private pushUpdate(run?: WideSwarmRun): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('wide-swarm:updated', run ? { runId: run.id } : {})
      }
    }
  }

  listRuns(): WideSwarmRun[] {
    return [...this.runs]
  }

  getRun(id: string): WideSwarmRun | undefined {
    return this.runs.find((r) => r.id === id)
  }

  stopRun(id: string): { success: boolean } {
    const ctrl = this.controllers.get(id)
    if (!ctrl) return { success: false }
    ctrl.abort()
    const run = this.getRun(id)
    if (run) {
      run.status = 'stopped'
      run.finishedAt = Date.now()
      this.pushUpdate(run)
    }
    return { success: true }
  }

  /** 等待已启动的宽域任务完成（供 background_agent wait 动作使用） */
  async waitForRun(id: string, signal?: AbortSignal): Promise<WideSwarmRun | undefined> {
    const p = this.runPromises.get(id)
    if (!p) return this.getRun(id)
    if (!signal) {
      await p
      return this.getRun(id)
    }
    if (signal.aborted) return this.getRun(id)
    await new Promise<void>((resolve) => {
      const onAbort = (): void => resolve()
      signal.addEventListener('abort', onAbort, { once: true })
      void p.finally(() => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      })
    })
    return this.getRun(id)
  }

  /** 启动一次百路宽域扇出任务（支持 waitForCompletion 同步汇总、signal 联动中止） */
  async startRun(
    draft: WideSwarmDraft,
    waitForCompletion = true,
    signal?: AbortSignal,
  ): Promise<{ success: boolean; run?: WideSwarmRun; message?: string }> {
    const cleanItems = (draft.items ?? []).map((x) => String(x || '').trim()).filter(Boolean)
    if (cleanItems.length === 0) {
      return { success: false, message: 'items 列表不能为空' }
    }
    if (cleanItems.length > MAX_WIDE_ITEMS) {
      return { success: false, message: `单次宽域扇出最多支持 ${MAX_WIDE_ITEMS} 个并行子任务（当前 ${cleanItems.length}）` }
    }
    const template = String(draft.promptTemplate || '').trim()
    if (!template) {
      return { success: false, message: 'promptTemplate 不能为空' }
    }

    const settings = await loadSettings()
    const provider = resolveActiveProvider(settings)
    if (!provider.apiKey && !/^https?:\/\/(127\.0\.0\.1|localhost)/i.test(provider.baseUrl)) {
      return { success: false, message: '未配置模型 API Key' }
    }

    const model = draft.model?.trim() || (provider.isDeepSeek ? DS_MODEL_FLASH : settings.model) || DS_MODEL_FLASH
    const concurrency = Math.max(1, Math.min(30, Number(draft.concurrency) || 20))
    const run: WideSwarmRun = {
      id: genId('wide'),
      title: draft.title?.trim() || `宽域并发任务（${cleanItems.length} 路）`,
      promptTemplate: template,
      outputSchemaHint: draft.outputSchemaHint?.trim() || undefined,
      model,
      enableWebSearch: Boolean(draft.enableWebSearch && provider.isDeepSeek && model === DS_MODEL_FLASH),
      concurrency,
      status: 'running',
      startedAt: Date.now(),
      totalTokens: 0,
      items: cleanItems.map((label, index) => ({
        index,
        label,
        status: 'queued',
      })),
    }

    this.runs.unshift(run)
    if (this.runs.length > MAX_WIDE_RUNS) this.runs = this.runs.slice(0, MAX_WIDE_RUNS)
    this.pushUpdate(run)

    const exec = this.executeIndices(run, run.items.map((i) => i.index))
    this.runPromises.set(run.id, exec)
    const onParentAbort = (): void => { this.stopRun(run.id) }
    if (waitForCompletion && signal) {
      if (signal.aborted) onParentAbort()
      else signal.addEventListener('abort', onParentAbort, { once: true })
    }
    if (waitForCompletion) {
      try {
        await exec
      } finally {
        signal?.removeEventListener('abort', onParentAbort)
      }
    } else {
      void exec
    }
    return { success: true, run }
  }

  /** 精准重试失败项与中断残留项（绝不重跑已成功条目） */
  async retryFailed(runId: string, waitForCompletion = false, signal?: AbortSignal): Promise<{ success: boolean; retried: number; message?: string }> {
    const run = this.getRun(runId)
    if (!run) return { success: false, retried: 0, message: `未找到宽域任务 ${runId}` }
    if (this.controllers.has(runId)) return { success: false, retried: 0, message: '该宽域任务仍在运行中' }

    const failedIndices = run.items
      .filter((i) => i.status === 'error' || i.status === 'queued')
      .map((i) => i.index)
    if (failedIndices.length === 0) return { success: true, retried: 0, message: '无失败或未完成条目需要重试' }

    for (const idx of failedIndices) {
      run.items[idx].status = 'queued'
      run.items[idx].error = undefined
    }
    run.status = 'running'
    run.finishedAt = undefined
    this.pushUpdate(run)

    const exec = this.executeIndices(run, failedIndices)
    this.runPromises.set(run.id, exec)
    const onParentAbort = (): void => { this.stopRun(run.id) }
    if (waitForCompletion && signal) {
      if (signal.aborted) onParentAbort()
      else signal.addEventListener('abort', onParentAbort, { once: true })
    }
    if (waitForCompletion) {
      try {
        await exec
      } finally {
        signal?.removeEventListener('abort', onParentAbort)
      }
    } else {
      void exec
    }
    return { success: true, retried: failedIndices.length }
  }

  private async executeIndices(run: WideSwarmRun, indices: number[]): Promise<void> {
    const settings = await loadSettings()
    const provider = resolveActiveProvider(settings)
    const controller = new AbortController()
    this.controllers.set(run.id, controller)

    const url = `${provider.baseUrl.replace(/\/+$/, '')}/chat/completions`
    let cursor = 0
    let lastPushAt = 0

    const throttledPush = (force = false): void => {
      const now = Date.now()
      if (force || now - lastPushAt >= 220) {
        lastPushAt = now
        this.pushUpdate(run)
      }
    }

    const systemPrompt = [
      '你是 Ximo WideSwarm 百路并行子任务执行节点。',
      '请专注针对当前单个目标给出高密度、准确、简洁、结构化的结果，不要废话寒暄。',
      run.outputSchemaHint ? `输出格式要求：${run.outputSchemaHint}` : '',
    ].filter(Boolean).join('\n')

    const worker = async (): Promise<void> => {
      while (cursor < indices.length && !controller.signal.aborted) {
        const idx = indices[cursor++]
        const item = run.items[idx]
        if (!item) continue

        item.status = 'running'
        item.startedAt = Date.now()
        item.error = undefined
        throttledPush()

        const prompt = run.promptTemplate.includes('{{item}}')
          ? run.promptTemplate.replace(/\{\{item\}\}/g, item.label)
          : `${run.promptTemplate}\n\n当前处理对象：${item.label}`

        const baseBody: Record<string, unknown> = {
          model: run.model,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: prompt },
          ],
          stream: false,
          max_tokens: 4096,
        }
        if (provider.capabilities.sendReasoningParams) {
          if (provider.isDeepSeek) {
            baseBody.thinking = { type: 'enabled' }
            baseBody.reasoning_effort = 'high'
            if (run.model === DS_MODEL_FLASH) baseBody.top_p = 0.95
          } else {
            baseBody.reasoning_effort = 'high'
          }
        }
        if (run.enableWebSearch) {
          baseBody.tools = [{ type: 'deepseek_web_search' }, { type: 'deepseek_read_url' }]
        }

        const itemCtrl = new AbortController()
        const timer = setTimeout(() => itemCtrl.abort(), 120_000)
        const onRunAbort = (): void => itemCtrl.abort()
        controller.signal.addEventListener('abort', onRunAbort, { once: true })

        try {
          let reqBody = { ...baseBody }
          let lastErr: Error | null = null
          let respData: {
            choices?: Array<{ message?: { content?: string } }>
            usage?: { total_tokens?: number }
          } | null = null

          // 对 429 / 5xx 限流与瞬时波动自动退避重试（最多 2 次）；对第三方不支持 thinking/reasoning_effort 的 400 自动剥离降级重试
          for (let attempt = 0; attempt <= 2; attempt++) {
            const resp = await fetch(url, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                ...(provider.apiKey ? { Authorization: `Bearer ${provider.apiKey}` } : {}),
              },
              body: JSON.stringify(reqBody),
              signal: itemCtrl.signal,
            })

            if (resp.ok) {
              respData = (await resp.json()) as {
                choices?: Array<{ message?: { content?: string } }>
                usage?: { total_tokens?: number }
              }
              lastErr = null
              break
            }

            const errTxt = await resp.text().catch(() => '')
            lastErr = new Error(`HTTP ${resp.status}: ${errTxt.slice(0, 180)}`)

            if (resp.status === 400 && /thinking|reasoning_effort|top_p/i.test(errTxt) && ('thinking' in reqBody || 'reasoning_effort' in reqBody)) {
              const stripped = { ...reqBody }
              delete stripped.thinking
              delete stripped.reasoning_effort
              reqBody = stripped
              continue
            }

            if ((resp.status === 429 || resp.status >= 500) && attempt < 2 && !itemCtrl.signal.aborted) {
              const retryAfter = Number(resp.headers.get('retry-after'))
              const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
                ? Math.min(15_000, retryAfter * 1000)
                : Math.min(8000, 1000 * (attempt + 1) * (attempt + 1) + Math.random() * 500)
              await new Promise<void>((r) => {
                const t = setTimeout(r, delayMs)
                itemCtrl.signal.addEventListener('abort', () => { clearTimeout(t); r() }, { once: true })
              })
              continue
            }
            break
          }

          if (!respData) throw lastErr || new Error('请求失败')
          const content = (respData.choices?.[0]?.message?.content || '').trim()
          const toks = Number(respData.usage?.total_tokens) || 0
          item.output = content || '(空输出)'
          item.tokens = toks
          item.status = 'completed'
          item.finishedAt = Date.now()
          run.totalTokens += toks
        } catch (e) {
          item.status = 'error'
          item.error = controller.signal.aborted ? '已手动中止' : (e as Error).message.slice(0, 220)
          item.finishedAt = Date.now()
        } finally {
          clearTimeout(timer)
          controller.signal.removeEventListener('abort', onRunAbort)
          throttledPush()
        }
      }
    }

    try {
      const poolSize = Math.min(run.concurrency, indices.length)
      await Promise.all(Array.from({ length: poolSize }, () => worker()))

      const completed = run.items.filter((i) => i.status === 'completed')
      const failed = run.items.filter((i) => i.status === 'error')
      run.status = controller.signal.aborted
        ? 'stopped'
        : completed.length === 0 && failed.length > 0
          ? 'error'
          : 'completed'
      run.finishedAt = Date.now()
      run.summaryMarkdown = this.buildSummaryMarkdown(run)
    } finally {
      this.controllers.delete(run.id)
      this.runPromises.delete(run.id)
      throttledPush(true)
    }
  }

  private buildSummaryMarkdown(run: WideSwarmRun): string {
    const ok = run.items.filter((i) => i.status === 'completed').length
    const fail = run.items.filter((i) => i.status === 'error').length
    const sec = run.finishedAt ? ((run.finishedAt - run.startedAt) / 1000).toFixed(1) : '-'
    const header = [
      `## 🌐 宽域并发汇总：${run.title}`,
      `- 完成：**${ok}/${run.items.length}**（失败 ${fail}） · 并发窗口 ${run.concurrency} · 耗时 ${sec}s · 总消耗 ${run.totalTokens.toLocaleString()} tokens`,
      '',
    ]
    const rows = run.items.map((it) => {
      const statusIcon = it.status === 'completed' ? '✅' : it.status === 'error' ? '❌' : '⏳'
      const snippet = (it.output || it.error || '').replace(/\r?\n/g, ' ').slice(0, 260)
      return `| ${it.index + 1} | ${statusIcon} ${it.label.replace(/\|/g, '\\|')} | ${snippet.replace(/\|/g, '\\|')} |`
    })
    return [
      ...header,
      '| # | 目标对象 | 结构化结果摘要 |',
      '|---|---|---|',
      ...rows,
    ].join('\n')
  }
}

export const wideSwarmEngine = new WideSwarmEngineImpl()
