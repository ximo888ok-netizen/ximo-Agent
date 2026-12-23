/**
 * 冲突安全的并行工具调度器 — 面向 DeepSeek-V4.1-Flash-1214 原生并行工具调用
 *
 * 将单轮内 LLM 并发下发的 ToolCall[] 划分到无冲突执行泳道：
 * - 只读/独立工具（file_read / file_search / web_search / knowledge 等）：完全并行（默认并发上限 8）
 * - GUI / Computer Use / Desktop / Browser 操控类：统一进入 `gui` 串行泳道，
 *   确保模型同轮下发「点击 → 输入 → 回车 → 截屏」按因果顺序执行，同时与只读工具并行
 * - 文件写工具（file_edit / file_write / multi_edit / move_file / file_delete）：
 *   按归一化路径分组，同文件串行防竞态丢改，不同文件并发写入
 * - Git 操作：进入 `git` 串行泳道防 `.git/index.lock` 冲突
 * - 终端命令：按工作目录 `cwd` 分组串行，不同目录可并发
 *
 * 返回值与 Promise.allSettled 同构，并严格保持原始 calls 下标顺序。
 */

import { normalize, resolve } from 'path'
import type { ToolCall } from '@shared/types'

/** 默认最大并发泳道数 — 面向 Flash 原生并行工具调用，拉满 16 路并行 */
export const DEFAULT_PARALLEL_CONCURRENCY = 16

const GUI_LANE_TOOLS = new Set([
  'computer_use',
  'wsl_desktop',
  'desktop',
  'virtual_desktop',
  'find_roots',
  'observe_ui',
  'search_ui',
  'act_ui',
  'read_text',
  'wait_for',
])

const FILE_WRITE_TOOLS = new Set([
  'file_edit',
  'file_write',
  'multi_edit',
  'move_file',
  'file_delete',
])

function normalizePathKey(raw: string): string {
  const normalized = normalize(resolve(raw))
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

/**
 * 计算工具调用所属的串行泳道键。
 * 返回 `null` 表示无冲突、可完全自由并行执行。
 */
export function resolveConflictLane(tc: ToolCall): string | null {
  if (GUI_LANE_TOOLS.has(tc.name) || tc.name === 'browser' || tc.name.startsWith('browser_')) {
    return 'gui'
  }

  if (tc.name === 'git_operations') {
    return 'git'
  }

  if (tc.name === 'terminal_exec') {
    const cwd = typeof tc.arguments.cwd === 'string' && tc.arguments.cwd.trim()
      ? normalizePathKey(tc.arguments.cwd.trim())
      : 'default'
    return `term:${cwd}`
  }

  if (FILE_WRITE_TOOLS.has(tc.name)) {
    const rawPath = (tc.arguments.filePath as string)
      || (tc.arguments.sourcePath as string)
      || (tc.arguments.destPath as string)
      || (tc.arguments.targetPath as string)
      || (tc.arguments.path as string)
      || ''
    return rawPath.trim() ? `file:${normalizePathKey(rawPath.trim())}` : 'file:unknown'
  }

  return null
}

/**
 * 按冲突泳道并发执行一批工具调用。
 *
 * - 同一非空泳道内的调用严格按原始先后顺序执行
 * - 不同泳道以及无泳道的只读调用并发执行，受 maxConcurrency 限制
 * - 结果数组严格按输入 calls 下标对齐，单个工具抛错不影响其余调用
 */
export async function runParallelToolBatch<R>(
  calls: ToolCall[],
  executor: (tc: ToolCall, index: number) => Promise<R>,
  maxConcurrency = DEFAULT_PARALLEL_CONCURRENCY
): Promise<PromiseSettledResult<R>[]> {
  if (calls.length === 0) return []

  const results = new Array<PromiseSettledResult<R>>(calls.length)

  // 将调用分组为可执行单元：每个自由调用是一个 1 元素队列；同一冲突泳道共享一个有序队列
  const lanes: Array<Array<{ tc: ToolCall; index: number }>> = []
  const keyedLanes = new Map<string, Array<{ tc: ToolCall; index: number }>>()

  for (let i = 0; i < calls.length; i++) {
    const tc = calls[i]
    const laneKey = resolveConflictLane(tc)
    if (laneKey === null) {
      lanes.push([{ tc, index: i }])
    } else {
      let queue = keyedLanes.get(laneKey)
      if (!queue) {
        queue = []
        keyedLanes.set(laneKey, queue)
        lanes.push(queue)
      }
      queue.push({ tc, index: i })
    }
  }

  // 有限并发工作池：每个 worker 每次领取一条泳道并顺序跑完该泳道内的所有调用
  const limit = Math.max(1, Math.min(maxConcurrency, lanes.length))
  let nextLane = 0

  async function worker(): Promise<void> {
    while (nextLane < lanes.length) {
      const laneIdx = nextLane++
      const queue = lanes[laneIdx]
      for (const item of queue) {
        try {
          const value = await executor(item.tc, item.index)
          results[item.index] = { status: 'fulfilled', value }
        } catch (reason) {
          results[item.index] = { status: 'rejected', reason }
        }
      }
    }
  }

  await Promise.all(Array.from({ length: limit }, () => worker()))
  return results
}
