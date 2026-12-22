import { describe, it, expect } from 'vitest'
import {
  PersistentSessionTracker,
  PERSISTENT_VERIFIED_TOKEN,
  MAX_PERSISTENT_HOOK_RETRIES,
} from '@main/deepseek/persistent-loop'
import { isTransientRetryableError } from '@main/deepseek/api'

describe('Codex 极致版持续模式：确定性防假绿门控与证据账本', () => {
  it('防假绿门控：修改代码后未跑真实校验，即使附带 PERSISTENT_VERIFIED 也强制拦截', () => {
    const tracker = new PersistentSessionTracker(1000)

    tracker.recordToolRound(
      [{ id: 'tc1', name: 'file_edit', arguments: { filePath: 'src/app.ts' } }],
      [{ toolCallId: 'tc1', toolName: 'file_edit', content: 'ok', success: true }],
    )

    expect(tracker.editedFiles.size).toBe(1)
    expect(tracker.dirtySinceLastVerify).toBe(true)

    const blocked = tracker.evaluateStopGate(`已完成修改。\n${PERSISTENT_VERIFIED_TOKEN}`, '修复登录 Bug', 2)
    expect(blocked.allowStop).toBe(false)
    expect(blocked.reason).toBe('unverified_edits')
    expect(blocked.nextPhase).toBe('verifying')
    expect(blocked.prompt).toContain('尚未运行任何真实校验')
  })

  it('校验闭环：运行 npm test 通过后洗白脏改动，随后输出 PERSISTENT_VERIFIED 放行休眠', () => {
    const tracker = new PersistentSessionTracker(1000)

    tracker.recordToolRound(
      [{ id: 'tc1', name: 'file_edit', arguments: { filePath: 'src/app.ts' } }],
      [{ toolCallId: 'tc1', toolName: 'file_edit', content: 'ok', success: true }],
    )
    tracker.recordToolRound(
      [{ id: 'tc2', name: 'terminal_exec', arguments: { command: 'npm run typecheck && npm test' } }],
      [{ toolCallId: 'tc2', toolName: 'terminal_exec', content: 'All passed', success: true }],
    )

    expect(tracker.dirtySinceLastVerify).toBe(false)
    expect(tracker.verificationsPassed.length).toBe(1)

    const allowed = tracker.evaluateStopGate(`全部通过！\n${PERSISTENT_VERIFIED_TOKEN}`, '修复登录 Bug', 4)
    expect(allowed.allowStop).toBe(true)
    expect(allowed.reason).toBe('verified_clean')
    expect(allowed.nextPhase).toBe('resting')
  })

  it('改后复脏：校验通过后又修改了文件，再次企图收尾时仍被精准拦截', () => {
    const tracker = new PersistentSessionTracker(1000)

    tracker.recordToolRound(
      [{ id: 'tc1', name: 'terminal_exec', arguments: { command: 'vitest run' } }],
      [{ toolCallId: 'tc1', toolName: 'terminal_exec', content: 'ok', success: true }],
    )
    expect(tracker.dirtySinceLastVerify).toBe(false)

    tracker.recordToolRound(
      [{ id: 'tc2', name: 'file_write', arguments: { filePath: 'src/new.ts' } }],
      [{ toolCallId: 'tc2', toolName: 'file_write', content: 'ok', success: true }],
    )
    expect(tracker.dirtySinceLastVerify).toBe(true)

    const blocked = tracker.evaluateStopGate(`完成 ${PERSISTENT_VERIFIED_TOKEN}`, '新增模块', 5)
    expect(blocked.allowStop).toBe(false)
    expect(blocked.reason).toBe('unverified_edits')
  })

  it('待办强约束与报错自愈：存在未完成 TODO 或工具报错时拦截交稿', () => {
    const tracker = new PersistentSessionTracker(1000)

    tracker.recordToolRound(
      [{ id: 't1', name: 'todo_write', arguments: {} }],
      [{ toolCallId: 't1', toolName: 'todo_write', content: 'ok', success: true, metadata: { done: 2, total: 4, active: 1, pending: 1 } }],
    )
    const d1 = tracker.evaluateStopGate(`写好了 ${PERSISTENT_VERIFIED_TOKEN}`, '完成四项任务', 3)
    expect(d1.allowStop).toBe(false)
    expect(d1.reason).toBe('incomplete_todos')

    // 标完 TODO 但工具报错
    tracker.recordToolRound(
      [
        { id: 't2', name: 'todo_write', arguments: {} },
        { id: 't3', name: 'terminal_exec', arguments: { command: 'npm test' } },
      ],
      [
        { toolCallId: 't2', toolName: 'todo_write', content: 'ok', success: true, metadata: { done: 4, total: 4, active: 0, pending: 0 } },
        { toolCallId: 't3', toolName: 'terminal_exec', content: '', success: false, error: 'Test failed' },
      ],
    )
    const d2 = tracker.evaluateStopGate(`完成 ${PERSISTENT_VERIFIED_TOKEN}`, '完成四项任务', 4)
    expect(d2.allowStop).toBe(false)
    expect(d2.reason).toBe('recent_tool_failure')
  })

  it('纯只读短问答自动快速完成，不空耗复核 Token', () => {
    const tracker = new PersistentSessionTracker(1000)
    const decision = tracker.evaluateStopGate('这段代码的复杂度是 O(n log n)。', '解释下复杂度', 1)
    expect(decision.allowStop).toBe(true)
    expect(decision.reason).toBe('read_only_complete')
  })

  it('停滞保护与 Stop Hook 重试安全阀防止无限死循环', () => {
    const tracker = new PersistentSessionTracker(1000)
    tracker.recordToolRound(
      [{ id: 'tc1', name: 'file_edit', arguments: { filePath: 'src/a.ts' } }],
      [{ toolCallId: 'tc1', toolName: 'file_edit', content: 'ok', success: true }],
    )

    // 连续 2 次拦截后模型均未调用新工具 → 第 3 次触发 stall_guard 优雅休眠
    expect(tracker.evaluateStopGate('done', '修 bug', 3).allowStop).toBe(false)
    expect(tracker.evaluateStopGate('done', '修 bug', 4).allowStop).toBe(false)
    const stalled = tracker.evaluateStopGate('done', '修 bug', 5)
    expect(stalled.allowStop).toBe(true)
    expect(stalled.reason).toBe('stall_guard')

    // Stop Hook 重试不超过 MAX_PERSISTENT_HOOK_RETRIES
    const hookTracker = new PersistentSessionTracker(1000)
    for (let i = 0; i < MAX_PERSISTENT_HOOK_RETRIES; i++) {
      expect(hookTracker.buildStopHookFailureDecision('npm test', 1, 'err').allowStop).toBe(false)
    }
    expect(hookTracker.buildStopHookFailureDecision('npm test', 1, 'err').allowStop).toBe(true)
  })

  it('活体检查点续跑提示完整汇总改动文件、待办进度与校验状态', () => {
    const tracker = new PersistentSessionTracker(Date.now() - 120_000)
    tracker.recordToolRound(
      [
        { id: 'f1', name: 'file_edit', arguments: { filePath: 'src/core.ts' } },
        { id: 't1', name: 'todo_write', arguments: {} },
      ],
      [
        { toolCallId: 'f1', toolName: 'file_edit', content: 'ok', success: true },
        { toolCallId: 't1', toolName: 'todo_write', content: 'ok', success: true, metadata: { done: 3, total: 5, active: 1, pending: 1 } },
      ],
    )
    const prompt = tracker.buildLivingCheckpointContinuationPrompt(1, 16, 80)
    expect(prompt).toContain('活体检查点自动续跑 1/16')
    expect(prompt).toContain('src/core.ts')
    expect(prompt).toContain('3/5 已完成')
    expect(prompt).toContain('尚未重新校验')
  })

  it('长程多里程碑任务：有效工具推进后自动刷新 auditPass，不会被第 4 次停顿误杀；空正文停止会被拦截', () => {
    const tracker = new PersistentSessionTracker(1000)

    // 连续模拟 5 个里程碑（每个里程碑先改文件 → 被门控拦截 → 跑 2 个工具实质推进）
    for (let m = 0; m < 5; m++) {
      tracker.recordToolRound(
        [{ id: `e-${m}`, name: 'file_edit', arguments: { filePath: `src/m${m}.rs` } }],
        [{ toolCallId: `e-${m}`, toolName: 'file_edit', content: 'ok', success: true }],
      )
      const gate = tracker.evaluateStopGate(`完成里程碑 ${m}`, '大型 Rust 重构', m * 3 + 2)
      expect(gate.allowStop).toBe(false)
      expect(gate.reason).toBe('unverified_edits')

      // 模型积极响应：执行 cargo check + file_read（≥2 个工具）→ 刷新 auditPass
      tracker.recordToolRound(
        [
          { id: `r-${m}`, name: 'file_read', arguments: { path: `src/m${m}.rs` } },
          { id: `v-${m}`, name: 'terminal_exec', arguments: { command: 'cargo test' } },
        ],
        [
          { toolCallId: `r-${m}`, toolName: 'file_read', content: 'ok', success: true },
          { toolCallId: `v-${m}`, toolName: 'terminal_exec', content: 'ok', success: true },
        ],
      )
      expect(tracker.auditPass).toBe(0)
    }

    // 校验已通过但模型输出空正文 → 拒绝静默无字收尾
    const emptyStop = tracker.evaluateStopGate('', '大型 Rust 重构', 20)
    expect(emptyStop.allowStop).toBe(false)
    expect(emptyStop.reason).toBe('self_audit')
  })

  it('isTransientRetryableError 精准放行 429/5xx/超时/EOF 断流，拒绝认证错误与用户取消', () => {
    expect(isTransientRetryableError('API 请求失败 (429)：Too Many Requests')).toBe(true)
    expect(isTransientRetryableError('API 请求失败 (502)：Bad Gateway')).toBe(true)
    expect(isTransientRetryableError('流式响应空闲超时（120s 无数据）')).toBe(true)
    expect(isTransientRetryableError('流式连接异常中断（上游未发送结束标记即断开 EOF）')).toBe(true)

    expect(isTransientRetryableError('API 请求失败 (401)：Invalid API key')).toBe(false)
    expect(isTransientRetryableError('API 请求失败 (400)：Bad Request')).toBe(false)
    expect(isTransientRetryableError('用户已取消任务')).toBe(false)
  })
})
