/**
 * 电脑历史记录（Computer History）与全模式电脑操控单元测试
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'

const testUserData = vi.hoisted(() => {
  const { mkdtempSync } = require('fs') as typeof import('fs')
  const { join } = require('path') as typeof import('path')
  const { tmpdir } = require('os') as typeof import('os')
  return mkdtempSync(join(tmpdir(), 'ximo-computer-history-test-'))
})

vi.mock('electron', () => ({
  app: {
    getPath: () => testUserData,
    getVersion: () => '1.3.2-test',
  },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: { isSupported: () => false },
}))

import { extractDomainFromTitle, isObservationAllowed } from '@main/ComputerHistory/screen-observer'
import { computerHistoryStore } from '@main/ComputerHistory/history-store'
import { decideRoundReasoningEffort, getCursorSpeedForEffort } from '@main/deepseek/adaptive-effort'
import { buildComputerOverlayHtml } from '@main/ComputerOverlay/overlay-html'
import {
  buildPersistentAuditPrompt,
  buildPersistentProtocolPrompt,
  MAX_PERSISTENT_AUDIT_PASSES,
  PERSISTENT_VERIFIED_TOKEN,
  shouldTriggerPersistentAudit,
  stripPersistentMarker,
} from '@main/deepseek/persistent-loop'
import { DEFAULT_COMPUTER_HISTORY_CONFIG } from '@shared/types'

describe('电脑历史记录 — 隐私红线与权限过滤', () => {
  it('默认屏蔽密码管理器、无痕窗口与自身应用，并支持域名推断', () => {
    expect(extractDomainFromTitle('PR #42 - github.com - Edge', 'msedge')).toBe('github.com')
    expect(extractDomainFromTitle('飞书文档 - 项目周报', 'chrome')).toBe('feishu.cn')
    expect(extractDomainFromTitle('DeepSeek-V4 源码', 'Code')).toBeUndefined()

    expect(isObservationAllowed({ appName: '1Password', windowTitle: '主保险库' }, DEFAULT_COMPUTER_HISTORY_CONFIG)).toBe(false)
    expect(isObservationAllowed({ appName: 'msedge', windowTitle: '银行登录 - InPrivate' }, DEFAULT_COMPUTER_HISTORY_CONFIG)).toBe(false)
    expect(isObservationAllowed({ appName: 'ximo-Agent', windowTitle: 'Ximo-Agent' }, DEFAULT_COMPUTER_HISTORY_CONFIG)).toBe(false)
    expect(isObservationAllowed({ appName: 'electron', windowTitle: 'XimoAgent · DeepSeek-V4 智能助手' }, DEFAULT_COMPUTER_HISTORY_CONFIG)).toBe(false)
    expect(isObservationAllowed({ appName: 'msedge', windowTitle: '支付宝账单', domain: 'alipay.com' }, DEFAULT_COMPUTER_HISTORY_CONFIG)).toBe(false)
    expect(isObservationAllowed({ appName: 'Code', windowTitle: 'Merchant Mac V4.3 - VS Code' }, DEFAULT_COMPUTER_HISTORY_CONFIG)).toBe(true)
  })

  it('白名单模式（include）仅允许指定应用被记录', () => {
    const includeCfg = {
      ...DEFAULT_COMPUTER_HISTORY_CONFIG,
      permissionMode: 'include' as const,
      includedApps: ['code', 'cursor'],
    }
    expect(isObservationAllowed({ appName: 'Code', windowTitle: 'index.ts' }, includeCfg)).toBe(true)
    expect(isObservationAllowed({ appName: 'WeChat', windowTitle: '聊天' }, includeCfg)).toBe(false)
  })
})

describe('电脑历史记录 — 采集、时间线清理与上下文注入', () => {
  beforeEach(async () => {
    await computerHistoryStore.clearHistory('all')
    await computerHistoryStore.updateConfig({
      ...DEFAULT_COMPUTER_HISTORY_CONFIG,
      enabled: true,
      paused: false,
    })
  })

  it('记录真实屏幕活动、自动汇总上下文，并在暂停时停止向聊天注入上下文', async () => {
    const entry = await computerHistoryStore.recordObservation({
      appName: 'Code',
      windowTitle: 'Merchant Mac V4.3 全店巡查测试',
      domain: undefined,
      outline: '正在排查千牛原生接口与巡店脚本',
      openApps: [{ name: 'Code', title: 'Merchant Mac V4.3' }],
    }, true)

    expect(entry).not.toBeNull()
    expect(entry!.appName).toBe('Code')

    const ctxEnabled = await computerHistoryStore.buildChatContext(5)
    expect(ctxEnabled).toContain('电脑历史记录')
    expect(ctxEnabled).toContain('Merchant Mac V4.3')

    const askPrompt = await computerHistoryStore.buildAskPrompt(entry!.id)
    expect(askPrompt).toContain(entry!.title)

    await computerHistoryStore.togglePause()
    const ctxPaused = await computerHistoryStore.buildChatContext(5)
    expect(ctxPaused).toBe('')
  })

  it('支持单条删除与按范围（1h / today / all）清除历史记录', async () => {
    const e1 = await computerHistoryStore.recordObservation({
      appName: 'Code',
      windowTitle: '任务 A',
      outline: '',
      openApps: [],
    }, true)
    const e2 = await computerHistoryStore.recordObservation({
      appName: 'msedge',
      windowTitle: '任务 B - github.com',
      domain: 'github.com',
      outline: '',
      openApps: [],
    }, true)

    expect(e1 && e2).toBeTruthy()
    let st = await computerHistoryStore.deleteEntry(e1!.id)
    expect(st.entries.some((e) => e.id === e1!.id)).toBe(false)
    expect(st.entries.some((e) => e.id === e2!.id)).toBe(true)

    st = await computerHistoryStore.clearHistory('1h')
    expect(st.entries).toHaveLength(0)
  })
})

describe('电脑操控 — 满血自适应思考强度与四边泛光虚拟光标 Overlay', () => {
  it('高阶思考强度永不降档（光标速度与思考深度解耦）；失败自动升档 max', () => {
    // 1. 简短直觉桌面操作：base=ultra → 思考仍为 ultra，仅光标提速
    const quick = decideRoundReasoningEffort({
      baseEffort: 'ultra',
      thinkingMode: true,
      adaptiveEnabled: true,
      taskText: '打开桌面上的计算器并点击 123',
      round: 1,
      hasVisualFrame: false,
      lastRoundHadComputerUse: false,
      recentFailures: 0,
    })
    expect(quick.effort).toBe('ultra')
    expect(quick.overlayMode).toBe('turbo')
    expect(quick.cursorMs).toBeLessThanOrEqual(120)

    // 2. 电脑操控连续成功轮次：base=max → 思考保持 max（降档 low 属于降智被禁止）
    const fluent = decideRoundReasoningEffort({
      baseEffort: 'max',
      thinkingMode: true,
      adaptiveEnabled: true,
      taskText: '完整排查多应用异常日志并整理报告',
      round: 2,
      hasVisualFrame: true,
      lastRoundHadComputerUse: true,
      recentFailures: 0,
    })
    expect(fluent.effort).toBe('max')
    expect(fluent.cursorMs).toBe(95)
    expect(fluent.overlayMode).toBe('turbo')

    // 2b. 高阶 base=high 同样不允许降档到 low，同时光标仍可 80ms 疾速
    const fluentHigh = decideRoundReasoningEffort({
      baseEffort: 'high',
      thinkingMode: true,
      adaptiveEnabled: true,
      taskText: '继续操作界面',
      round: 3,
      hasVisualFrame: true,
      lastRoundHadComputerUse: true,
      recentFailures: 0,
    })
    expect(fluentHigh.effort).toBe('high')
    expect(fluentHigh.cursorMs).toBe(80)

    // 3. 连续失败 → 自动升档 max 深度思考与精准光标
    const recover = decideRoundReasoningEffort({
      baseEffort: 'high',
      thinkingMode: true,
      adaptiveEnabled: true,
      taskText: '点击提交按钮',
      round: 3,
      hasVisualFrame: true,
      lastRoundHadComputerUse: true,
      recentFailures: 2,
    })
    expect(recover.effort).toBe('max')
    expect(recover.cursorMs).toBeGreaterThan(fluent.cursorMs)

    // 3b. 单次失败也自动升档 max（零成本顾虑，不保留低思考）
    const recover1 = decideRoundReasoningEffort({
      baseEffort: 'high',
      thinkingMode: true,
      adaptiveEnabled: true,
      taskText: '点击提交按钮',
      round: 2,
      hasVisualFrame: true,
      lastRoundHadComputerUse: true,
      recentFailures: 1,
    })
    expect(recover1.effort).toBe('max')

    // 4. 复杂架构规划任务 → 保持用户高阶档位
    const arch = decideRoundReasoningEffort({
      baseEffort: 'ultra',
      thinkingMode: true,
      adaptiveEnabled: true,
      taskText: '/plan 全面排查分布式并发死锁根因并设计重构架构',
      round: 1,
      hasVisualFrame: false,
      lastRoundHadComputerUse: false,
      recentFailures: 0,
    })
    expect(arch.effort).toBe('ultra')
    expect(getCursorSpeedForEffort('low')).toBeLessThan(getCursorSpeedForEffort('max'))
  })

  it('Overlay HTML 包含四边环境泛光、独立虚拟光标、点击波纹与状态胶囊', () => {
    const html = buildComputerOverlayHtml()
    expect(html).toContain('id="edge-glow"')
    expect(html).toContain('id="virtual-cursor"')
    expect(html).toContain('id="status-pill"')
    expect(html).toContain('window.__ximoOverlay')
    expect(html).toContain('pointer-events: none')
  })
})

describe('持续模式（Codex Persistent Mode）自主验证闭环', () => {
  it('未输出验证通过标记前自动触发自主复核，输出验证标记或达上限后干净退出并剥离标记', () => {
    expect(buildPersistentProtocolPrompt()).toContain(PERSISTENT_VERIFIED_TOKEN)
    expect(shouldTriggerPersistentAudit('已完成初步修改', 0)).toBe(true)
    expect(shouldTriggerPersistentAudit(`全部测试已通过\n${PERSISTENT_VERIFIED_TOKEN}`, 0)).toBe(false)
    expect(shouldTriggerPersistentAudit('仍有未完成项', MAX_PERSISTENT_AUDIT_PASSES)).toBe(false)

    const auditPrompt = buildPersistentAuditPrompt(1, MAX_PERSISTENT_AUDIT_PASSES, '深度审计全仓超行数文件')
    expect(auditPrompt).toContain('自主复核 1/4')
    expect(auditPrompt).toContain('深度审计全仓超行数文件')

    expect(stripPersistentMarker(`最终总结\n\n${PERSISTENT_VERIFIED_TOKEN}`)).toBe('最终总结')
  })
})
