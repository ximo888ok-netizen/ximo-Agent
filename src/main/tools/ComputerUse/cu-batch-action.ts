/**
 * ComputerUse 批量微序列动作（batch）
 *
 * 面向 DeepSeek-V4.1-Flash-1214 长程 Computer Use：
 * 允许模型在单次工具调用内原子串行执行最多 10 个确定性微步骤
 * （例如 click_element → set_text → key_press → wait → screenshot），
 * 遇错立即中止并返回进度摘要与最后一帧截图，大幅减少长程 GUI 操控的模型往返次数。
 */

import type { ToolCall, ToolResult } from '@shared/types'

/** 单次 batch 允许的最大步骤数，防止模型一次塞入过长盲操序列 */
export const MAX_BATCH_STEPS = 10

export interface BatchStepSpec {
  action: string
  [key: string]: unknown
}

export type SingleActionRunner = (stepCall: ToolCall) => Promise<ToolResult>

export async function doBatchActions(
  toolCall: ToolCall,
  runSingleAction: SingleActionRunner
): Promise<ToolResult> {
  const rawSteps = toolCall.arguments.steps
  if (!Array.isArray(rawSteps) || rawSteps.length === 0) {
    return {
      toolCallId: toolCall.id,
      toolName: 'computer_use',
      content: '',
      success: false,
      error: 'batch 操作需要非空的 steps 数组'
    }
  }

  if (rawSteps.length > MAX_BATCH_STEPS) {
    return {
      toolCallId: toolCall.id,
      toolName: 'computer_use',
      content: '',
      success: false,
      error: `batch 最多支持 ${MAX_BATCH_STEPS} 步，当前收到 ${rawSteps.length} 步，请拆分为更小的验证段`
    }
  }

  const lines: string[] = [`## ⚡ 批量桌面操作 (${rawSteps.length} 步)`]
  let lastScreenshot: string | undefined
  let lastStateId = (toolCall.arguments.stateId as string) || ''
  let completed = 0

  for (let i = 0; i < rawSteps.length; i++) {
    const step = rawSteps[i] as BatchStepSpec | null | undefined
    const stepAction = step && typeof step.action === 'string' ? step.action : ''
    if (!stepAction || stepAction === 'batch') {
      lines.push(`- ❌ 步骤 ${i + 1}: 无效的 action（${stepAction || '空'}，禁止嵌套 batch）`)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: false,
        error: `步骤 ${i + 1} 的 action 无效`,
        ...(lastScreenshot ? { screenshot: lastScreenshot } : {}),
        metadata: { action: 'batch', completed, total: rawSteps.length, stateId: lastStateId }
      }
    }

    // 若上一步产生新的 stateId 且当前步未显式指定，则自动向后传递
    const stepArgs: Record<string, unknown> = { ...step }
    if (!stepArgs.stateId && lastStateId) {
      stepArgs.stateId = lastStateId
    }

    const stepCall: ToolCall = {
      id: `${toolCall.id}_step_${i + 1}`,
      name: 'computer_use',
      arguments: stepArgs
    }

    const res = await runSingleAction(stepCall)
    if (res.screenshot) lastScreenshot = res.screenshot
    if (typeof res.metadata?.stateId === 'string' && res.metadata.stateId) {
      lastStateId = res.metadata.stateId
    }

    if (!res.success) {
      lines.push(`- ❌ 步骤 ${i + 1} [${stepAction}]: 失败 — ${res.error || res.content || '未知错误'}`)
      return {
        toolCallId: toolCall.id,
        toolName: 'computer_use',
        content: lines.join('\n'),
        success: false,
        error: `批量操作在第 ${i + 1}/${rawSteps.length} 步 (${stepAction}) 中止：${res.error || '执行失败'}`,
        ...(lastScreenshot ? { screenshot: lastScreenshot } : {}),
        metadata: { action: 'batch', completed, failedStep: i + 1, total: rawSteps.length, stateId: lastStateId }
      }
    }

    completed++
    const summary = (res.content || '完成').split('\n')[0].slice(0, 120)
    lines.push(`- ✅ 步骤 ${i + 1} [${stepAction}]: ${summary}`)
  }

  return {
    toolCallId: toolCall.id,
    toolName: 'computer_use',
    content: lines.join('\n'),
    success: true,
    displayType: 'text',
    ...(lastScreenshot ? { screenshot: lastScreenshot } : {}),
    metadata: { action: 'batch', completed, total: rawSteps.length, stateId: lastStateId }
  }
}
