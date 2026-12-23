import type { ToolResult } from '@shared/types'

/** 构造错误返回值 */
export function error(id: string, msg: string): ToolResult {
  return { toolCallId: id, toolName: 'computer_use', content: '', success: false, error: msg }
}

/**
 * 判断错误是否源于安全急停或用户物理接管：
 * 命中时严禁降级到 PiBridge 继续执行，必须立刻尊重用户接管并中止。
 */
export function isSafetyInterruptError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err ?? '')
  return /emergency_stop|user_takeover|已被中断|modifier_held|紧急停止/i.test(msg)
}
