/**
 * Agent 系统 v3 三项架构升级测试：
 * 1. 协议收敛：DesktopBus 补齐 double_click / drag / key.down / key.up / paste + WslBusBridge 透明路由与降级
 * 2. 双轨调度：TaskScheduler 4 路非 GUI 并发 + DisplayLock GUI 互斥 + /api/health 遥测 + 极简 mkosi 三档镜像配置校验
 * 3. Windows 独立应用隔离舱：AppIsolationManager 会话/停放/PrintWindow/PostMessage/UIA/归还 + Win32 按键解析
 */
import { describe, it, expect, vi } from 'vitest'
import { readFileSync, existsSync } from 'fs'
import { join } from 'path'
import { DesktopBus } from '../../src/host/desktop/bus'
import type { RunFn } from '../../src/host/desktop/backend'
import { DisplayLock, TaskScheduler } from '../../src/host/scheduler'
import { DEFAULT_CONFIG } from '../../src/host/config'
import { WslBusBridge } from '../../src/main/tools/AgentWorkspace/wsl-bus-bridge'
import { AppIsolationManager } from '../../src/main/tools/ComputerUse/AppIsolation/AppIsolationManager'
import { buildHarnessPsCommand, parseWin32KeySpec } from '../../src/main/tools/ComputerUse/AppIsolation/win32-harness-script'

describe('1. 协议收敛 — DesktopBus 扩展动作与 WslBusBridge', () => {
  it('DesktopBus 支持 mouse.double_click / mouse.drag / key.down / key.up / paste', async () => {
    const calls: Array<{ cmd: string; args: string[]; stdin?: string }> = []
    const run: RunFn = async (cmd, args, _t, stdin) => {
      calls.push({ cmd, args, stdin })
      return ''
    }
    const bus = new DesktopBus({ display: ':99', run })

    await bus.dispatch('mouse.double_click', { x: 100, y: 200 })
    expect(calls.at(-1)).toMatchObject({ cmd: 'xdotool', args: ['mousemove', '100', '200', 'click', '--repeat', '2', '1'] })

    await bus.dispatch('mouse.drag', { x: 10, y: 20, x2: 300, y2: 400 })
    expect(calls.at(-1)).toMatchObject({ cmd: 'xdotool', args: ['mousemove', '10', '20', 'mousedown', '1', 'mousemove', '--sync', '300', '400', 'mouseup', '1'] })

    await bus.dispatch('key.down', { keys: 'shift' })
    expect(calls.at(-1)).toMatchObject({ cmd: 'xdotool', args: ['keydown', 'shift'] })

    await bus.dispatch('key.up', { keys: 'shift' })
    expect(calls.at(-1)).toMatchObject({ cmd: 'xdotool', args: ['keyup', 'shift'] })

    const pasted = await bus.dispatch('paste', { text: '你好世界' })
    expect(pasted).toEqual({ done: true, length: 4 })
    expect(calls.slice(-2)[0]).toMatchObject({ cmd: 'bash', stdin: '你好世界' })
    expect(calls.slice(-1)[0]).toMatchObject({ cmd: 'xdotool', args: ['key', '--clearmodifiers', 'ctrl+v'] })
  })

  it('WslBusBridge 连接后走 DesktopBus 通道，断开时诚实上报 wsl-cli-fallback', async () => {
    let connected = false
    const desktopRequest = vi.fn(async () => ({ ok: true, data: { done: true } }))
    const bridge = new WslBusBridge({
      execWsl: async () => 'fake-token-123\n',
      createClient: () => ({
        connect: () => { connected = true },
        disconnect: () => { connected = false },
        isConnected: () => connected,
        desktopRequest,
      }),
    })

    expect(bridge.transport).toBe('wsl-cli-fallback')
    expect(await bridge.tryDispatch('mouse.click', { x: 1, y: 2 })).toBeNull()

    expect(await bridge.ensureConnected()).toBe(true)
    expect(bridge.transport).toBe('desktop-bus')

    const res = await bridge.tryDispatch('mouse.click', { x: 10, y: 20 })
    expect(res).toEqual({ ok: true, data: { done: true }, error: undefined })
    expect(desktopRequest).toHaveBeenCalledWith('mouse.click', { x: 10, y: 20 })

    bridge.disconnect()
    expect(bridge.transport).toBe('wsl-cli-fallback')
  })
})

describe('2. GUI/非 GUI 双轨并发调度与极简 ximo-OS 镜像配置', () => {
  it('默认并发上限提升至 4，匹配 ximo-t1..t4 用户池', () => {
    expect(DEFAULT_CONFIG.maxConcurrentTasks).toBe(4)
  })

  it('TaskScheduler 允许 4 个非 GUI 任务并行，同时强制 GUI 任务严格互斥', () => {
    const scheduler = new TaskScheduler(4)
    const started: string[] = []

    // 1 个 GUI 任务 + 3 个非 GUI 任务应全部同时启动（总并发 4）
    scheduler.enqueue('gui-1', true, () => started.push('gui-1'))
    scheduler.enqueue('gui-2', true, () => started.push('gui-2')) // GUI 互斥，必须排队
    scheduler.enqueue('cpu-1', false, () => started.push('cpu-1'))
    scheduler.enqueue('cpu-2', false, () => started.push('cpu-2'))
    scheduler.enqueue('cpu-3', false, () => started.push('cpu-3'))
    scheduler.enqueue('cpu-4', false, () => started.push('cpu-4')) // 槽位已满，排队

    expect(started).toEqual(['gui-1', 'cpu-1', 'cpu-2', 'cpu-3'])
    expect(scheduler.getStats()).toMatchObject({
      maxConcurrent: 4,
      activeTotal: 4,
      activeGui: 1,
      activeNonGui: 3,
      queuedTotal: 2,
      displayOwnerTaskId: 'gui-1',
    })

    // 释放 gui-1 后，gui-2 拿到显示锁并启动
    scheduler.releaseTask('gui-1')
    expect(started).toContain('gui-2')
    expect(scheduler.getStats().displayOwnerTaskId).toBe('gui-2')

    // 释放一个非 GUI 槽位后，cpu-4 启动
    scheduler.releaseTask('cpu-1')
    expect(started).toContain('cpu-4')
  })

  it('DisplayLock 对同一任务可重入，对不同任务互斥并在 release 后唤醒', async () => {
    const lock = new DisplayLock()
    await lock.acquire('t1')
    // 可重入，不死锁
    await lock.acquire('t1')
    expect(lock.ownerTaskId).toBe('t1')

    let t2Entered = false
    const p2 = lock.acquire('t2').then(() => { t2Entered = true })
    await Promise.resolve()
    expect(t2Entered).toBe(false)
    expect(lock.waitingCount).toBe(1)

    lock.release('t1')
    await p2
    expect(t2Entered).toBe(true)
    expect(lock.ownerTaskId).toBe('t2')
    lock.release('t2')
    expect(lock.ownerTaskId).toBeNull()
  })

  it('ximo-OS 三档极简 mkosi 配置（core/desktop/office）与双架构内核 drop-in 均完整就绪', () => {
    const root = process.cwd()
    const baseConf = readFileSync(join(root, 'os/mkosi/mkosi.conf'), 'utf-8')
    expect(baseConf).toContain('WithRecommends=no')
    expect(baseConf).toContain('WithDocs=no')
    expect(baseConf).toContain('CleanPackageMetadata=yes')
    expect(baseConf).not.toContain('imagemagick')

    for (const profile of ['core', 'desktop', 'office']) {
      const p = join(root, 'os/mkosi/mkosi.profiles', profile, 'mkosi.conf')
      expect(existsSync(p)).toBe(true)
    }
    const desktopConf = readFileSync(join(root, 'os/mkosi/mkosi.profiles/desktop/mkosi.conf'), 'utf-8')
    expect(desktopConf).toContain('scrot')
    expect(desktopConf).toContain('chromium')
    expect(desktopConf).toContain('fonts-wqy-zenhei')

    const officeConf = readFileSync(join(root, 'os/mkosi/mkosi.profiles/office/mkosi.conf'), 'utf-8')
    expect(officeConf).toContain('libreoffice-writer-nogui')

    expect(existsSync(join(root, 'os/mkosi/mkosi.conf.d/10-kernel-amd64.conf'))).toBe(true)
    expect(existsSync(join(root, 'os/mkosi/mkosi.conf.d/10-kernel-arm64.conf'))).toBe(true)
  })
})

describe('3. Windows 独立应用隔离舱（AppIsolationManager + Win32 脚本）', () => {
  it('Win32 脚本强制 UTF-8 与 PrintWindow(PW_RENDERFULLCONTENT) + PostMessageW', () => {
    const capScript = buildHarnessPsCommand('capture')
    expect(capScript).toContain('[Console]::OutputEncoding = [System.Text.Encoding]::UTF8')
    expect(capScript).toContain('PrintWindow(h, hdc, 2)')
    expect(capScript).toContain('PostMessageW')
    expect(buildHarnessPsCommand('uia_tree')).toContain('UIAutomationClient')
  })

  it('parseWin32KeySpec 正确解析快捷键与修饰键', () => {
    expect(parseWin32KeySpec('Enter')).toEqual({ vk: 0x0d, ctrl: false, shift: false, alt: false })
    expect(parseWin32KeySpec('Ctrl+Shift+S')).toEqual({ vk: 0x53, ctrl: true, shift: true, alt: false })
    expect(parseWin32KeySpec('F5')).toEqual({ vk: 0x74, ctrl: false, shift: false, alt: false })
    expect(parseWin32KeySpec('invalid_key_name')).toBeNull()
  })

  it('AppIsolationManager 完整生命周期：list → attach → capture → click/type/uia → release 还原坐标', async () => {
    const calls: Array<{ op: string; env?: Record<string, string> }> = []
    const mgr = new AppIsolationManager({
      run: async (op, env) => {
        calls.push({ op, env })
        if (op === 'list') {
          return [{ hwnd: '10086', pid: 4242, appName: 'WeChat', title: '微信', width: 960, height: 680, isMinimized: false, isFocused: false }]
        }
        if (op === 'attach') {
          return { ok: true, origX: 120, origY: 80, origW: 960, origH: 680, width: 960, height: 680 }
        }
        if (op === 'capture') {
          return { ok: true, width: 960, height: 680, path: env?.XH_OUT }
        }
        if (op === 'uia_tree') {
          return { ok: true, nodes: [{ ref: '@u1', name: '发送', controlType: 'Button', automationId: 'send_btn', x: 880, y: 630, width: 64, height: 32, patterns: ['Invoke'] }] }
        }
        if (op === 'uia_act') {
          return { ok: true, detail: 'InvokePattern.Invoke(发送)' }
        }
        return { ok: true }
      },
    })

    const wins = await mgr.listWindows()
    expect(wins).toHaveLength(1)
    expect(wins[0].appName).toBe('WeChat')

    const attached = await mgr.attach('微信', 'offscreen-park')
    expect(attached.ok).toBe(true)
    expect(attached.session?.originalRect).toEqual({ x: 120, y: 80, width: 960, height: 680 })
    expect(mgr.getSessions()).toHaveLength(1)

    const clicked = await mgr.click('微信', 420, 310)
    expect(clicked.ok).toBe(true)
    expect(clicked.deliveryMode).toBe('post-message')

    const typed = await mgr.typeText('微信', '你好，不抢屏幕！')
    expect(typed.ok).toBe(true)
    expect(calls.at(-1)?.env?.XH_TEXT_B64).toBe(Buffer.from('你好，不抢屏幕！', 'utf8').toString('base64'))

    const tree = await mgr.inspectUi('微信')
    expect(tree.ok).toBe(true)
    expect(tree.nodes[0].name).toBe('发送')

    const uiaRes = await mgr.invokeUi('微信', '发送', 'invoke')
    expect(uiaRes.ok).toBe(true)
    expect(uiaRes.deliveryMode).toBe('uia')

    const released = await mgr.release('微信')
    expect(released.ok).toBe(true)
    expect(mgr.getSessions()).toHaveLength(0)
    // 验证 release 传回了保存的原始坐标
    const relCall = calls.at(-1)
    expect(relCall?.op).toBe('release')
    expect(relCall?.env).toMatchObject({ XH_HWND: '10086', XH_X: '120', XH_Y: '80', XH_W: '960', XH_H: '680' })
  })
})
