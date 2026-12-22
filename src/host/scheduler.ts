/**
 * scheduler — agent-hostd 双轨任务调度器 + 桌面显示互斥锁
 *
 * 解决单机多任务并发的两个核心矛盾：
 * 1. 非 GUI 任务（代码编写/检索/文档批处理/MCP）完全可按 ximo-t1..t4 4 路并行，
 *    不再被默认串行/2并发上限卡住；
 * 2. GUI 任务（或运行期动态发起桌面变更 RPC 的任务）共享唯一 Xvfb :99 显示，
 *    通过任务级可重入 DisplayLock 自动互斥，避免多任务键鼠互相抢焦点，
 *    同时非 GUI 任务照常在剩余槽位并行推进。
 */
import type { DesktopAction } from '../shared/types/cockpit'

/** 会改变共享 X11 桌面状态（焦点/鼠标/键盘/窗口/剪贴板）的动作集合 */
export const DISPLAY_MUTATING_ACTIONS = new Set<DesktopAction>([
  'window.op',
  'app.launch',
  'key',
  'key.down',
  'key.up',
  'type',
  'paste',
  'mouse.move',
  'mouse.click',
  'mouse.double_click',
  'mouse.drag',
  'mouse.scroll',
  'clipboard.write',
])

export interface SchedulerStats {
  maxConcurrent: number
  activeTotal: number
  activeGui: number
  activeNonGui: number
  queuedTotal: number
  displayOwnerTaskId: string | null
  displayWaitingCount: number
}

interface DisplayWaiter {
  taskId: string
  resolve: () => void
  reject: (err: Error) => void
  cleanup?: () => void
}

/**
 * 任务级可重入桌面显示锁：
 * - 同一 taskId 持有锁后，其后续所有桌面操作零等待放行；
 * - 其他 taskId 发起变更类桌面操作时按 FIFO 排队，支持 AbortSignal 取消；
 * - 任务结束/取消时调用 release(taskId) 自动唤醒队头等待者。
 */
export class DisplayLock {
  private owner: string | null = null
  private waiters: DisplayWaiter[] = []

  get ownerTaskId(): string | null {
    return this.owner
  }

  get waitingCount(): number {
    return this.waiters.length
  }

  async acquire(taskId: string, signal?: AbortSignal): Promise<void> {
    if (this.owner === taskId) return
    if (signal?.aborted) throw new Error('任务已取消，放弃等待桌面显示锁')
    if (this.owner === null) {
      this.owner = taskId
      return
    }
    return new Promise<void>((resolve, reject) => {
      const waiter: DisplayWaiter = { taskId, resolve, reject }
      if (signal) {
        const onAbort = (): void => {
          const idx = this.waiters.indexOf(waiter)
          if (idx >= 0) this.waiters.splice(idx, 1)
          reject(new Error('任务已取消，放弃等待桌面显示锁'))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        waiter.cleanup = () => signal.removeEventListener('abort', onAbort)
      }
      this.waiters.push(waiter)
    })
  }

  release(taskId: string): void {
    // 若任务仍在等待队列中，直接移出
    const pendingIdx = this.waiters.findIndex((w) => w.taskId === taskId)
    if (pendingIdx >= 0) {
      const [removed] = this.waiters.splice(pendingIdx, 1)
      removed.cleanup?.()
    }
    if (this.owner !== taskId) return
    const next = this.waiters.shift()
    if (next) {
      next.cleanup?.()
      this.owner = next.taskId
      next.resolve()
    } else {
      this.owner = null
    }
  }
}

interface QueuedTask {
  id: string
  requiresGui: boolean
  run: () => void
}

/**
 * 双轨并发调度器：
 * - 总并发上限 `maxConcurrent`（默认 4，匹配 ximo-t1..t4 UID 池）
 * - 显式 `requiresGui=true` 的任务在 GUI 车道内严格互斥（activeGui <= 1），
 *   不影响其余非 GUI 任务并发填满剩余槽位。
 */
export class TaskScheduler {
  readonly displayLock = new DisplayLock()
  private readonly queue: QueuedTask[] = []
  private readonly activeTasks = new Map<string, { requiresGui: boolean }>()

  constructor(private readonly maxConcurrent: number) {}

  enqueue(id: string, requiresGui: boolean, run: () => void): void {
    this.queue.push({ id, requiresGui, run })
    this.drain()
  }

  /** 任务结束或取消后释放槽位与桌面显示锁，并尝试调度后续任务 */
  releaseTask(id: string): void {
    this.displayLock.release(id)
    if (this.activeTasks.delete(id)) {
      this.drain()
    } else {
      const idx = this.queue.findIndex((q) => q.id === id)
      if (idx >= 0) this.queue.splice(idx, 1)
    }
  }

  /**
   * 包装桌面 RPC 调用：
   * - 只读查询直接放行，不阻塞其他任务；
   * - 变更类动作先获取任务级 DisplayLock，保证多任务不互抢键鼠焦点。
   */
  async runDesktopAction<T>(
    taskId: string,
    action: DesktopAction,
    exec: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (DISPLAY_MUTATING_ACTIONS.has(action)) {
      await this.displayLock.acquire(taskId, signal)
    }
    return exec()
  }

  getStats(): SchedulerStats {
    let activeGui = 0
    for (const meta of this.activeTasks.values()) {
      if (meta.requiresGui) activeGui++
    }
    return {
      maxConcurrent: this.maxConcurrent,
      activeTotal: this.activeTasks.size,
      activeGui,
      activeNonGui: this.activeTasks.size - activeGui,
      queuedTotal: this.queue.length,
      displayOwnerTaskId: this.displayLock.ownerTaskId,
      displayWaitingCount: this.displayLock.waitingCount,
    }
  }

  private hasActiveGui(): boolean {
    for (const meta of this.activeTasks.values()) {
      if (meta.requiresGui) return true
    }
    return false
  }

  private drain(): void {
    while (this.activeTasks.size < this.maxConcurrent && this.queue.length > 0) {
      const guiBusy = this.hasActiveGui() || this.displayLock.ownerTaskId !== null
      const idx = this.queue.findIndex((item) => !item.requiresGui || !guiBusy)
      if (idx < 0) break
      const [next] = this.queue.splice(idx, 1)
      this.activeTasks.set(next.id, { requiresGui: next.requiresGui })
      if (next.requiresGui) {
        // 显式 GUI 任务在启动瞬间即锁定显示，阻止后续非 GUI 任务动态抢屏
        void this.displayLock.acquire(next.id)
      }
      next.run()
    }
  }
}
