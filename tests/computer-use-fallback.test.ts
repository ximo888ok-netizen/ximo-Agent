import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  doScreenshot,
  doObserve,
  isHelperRootRef,
  setElectronScreenCaptureOverride,
} from '@main/tools/ComputerUse/cu-perception-actions'
import { desktopEngineBridge } from '@main/tools/ComputerUse/DesktopEngineBridge'
import { piBridge } from '@main/tools/ComputerUse/PiBridge'

describe('电脑操控感知链路：PiBridge @w/@r 协议兼容与多级降级', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    setElectronScreenCaptureOverride(null)
  })

  it('isHelperRootRef 同时识别 windows-bridge.exe 返回的 @wN 与 @rN 前缀', () => {
    expect(isHelperRootRef('@w1')).toBe(true)
    expect(isHelperRootRef('@w38')).toBe(true)
    expect(isHelperRootRef('@r2')).toBe(true)
    expect(isHelperRootRef('微信')).toBe(false)
    expect(isHelperRootRef('123456')).toBe(false)
  })

  it('doObserve 收到 @w13 时直接透传 rootRef+windowRef 给 PiBridge look，绝不当标题去查 listRoots 错返任务栏', async () => {
    vi.spyOn(desktopEngineBridge, 'hasBinary').mockReturnValue(false)
    const piSpy = vi.spyOn(piBridge, 'command').mockResolvedValue({
      stateId: 'st_edge',
      outline: { ref: '@e1', role: 'window', label: 'Edge' },
      image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    })

    const res = await doObserve({
      id: 'tc_obs_w13',
      name: 'computer_use',
      arguments: { action: 'observe', window: '@w13' },
    })

    expect(res.success).toBe(true)
    expect(res.content).toContain('Edge')
    expect(piSpy).toHaveBeenCalledTimes(1)
    expect(piSpy).toHaveBeenCalledWith(
      'look',
      expect.objectContaining({ rootRef: '@w13', windowRef: '@w13', readText: 'auto', includeImage: true }),
      20_000,
    )
  })

  it('doScreenshot 收到 @w38 时携带 rootRef+windowRef 调用 PiBridge look 正常出图', async () => {
    vi.spyOn(desktopEngineBridge, 'hasBinary').mockReturnValue(false)
    const piSpy = vi.spyOn(piBridge, 'command').mockResolvedValue({
      image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      stateId: 'st_38',
    })

    const res = await doScreenshot({
      id: 'tc_shot_w38',
      name: 'computer_use',
      arguments: { action: 'screenshot', window: '@w38' },
    })

    expect(res.success).toBe(true)
    expect(res.screenshot).toMatch(/^data:image\/png;base64,/)
    expect(piSpy).toHaveBeenCalledWith(
      'look',
      expect.objectContaining({ rootRef: '@w38', windowRef: '@w38', readText: 'auto', includeImage: true }),
      15_000,
    )
  })

  it('doScreenshot 无 window 参数且原生引擎缺失时，优先用 Electron desktopCapturer 抓真全屏', async () => {
    vi.spyOn(desktopEngineBridge, 'hasBinary').mockReturnValue(false)
    setElectronScreenCaptureOverride(async () => ({
      screenshot: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      width: 1280,
      height: 720,
    }))

    const res = await doScreenshot({ id: 'tc_shot_full', name: 'computer_use', arguments: { action: 'screenshot' } })

    expect(res.success).toBe(true)
    expect(res.screenshot).toBe('data:image/jpeg;base64,/9j/4AAQSkZJRg==')
    expect(res.metadata?.engine).toBe('electron-desktop-capturer')
  })

  it('doScreenshot 在 Electron 捕获为空降级 PiBridge 时，先 listRoots 解析焦点 @wN 再传 rootRef，杜绝 `look requires rootRef or windowId`', async () => {
    vi.spyOn(desktopEngineBridge, 'hasBinary').mockReturnValue(false)
    setElectronScreenCaptureOverride(async () => null)
    const piSpy = vi.spyOn(piBridge, 'command').mockImplementation(async (cmd) => {
      if (cmd === 'listRoots') {
        return {
          roots: [
            { rootRef: '@w1', title: '任务栏', isFocused: false },
            { rootRef: '@w5', title: '汽水音乐', isFocused: true },
          ],
        }
      }
      return {
        image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
        stateId: 'st_5',
      }
    })

    const res = await doScreenshot({ id: 'tc_shot_pi', name: 'computer_use', arguments: { action: 'screenshot' } })

    expect(res.success).toBe(true)
    expect(piSpy).toHaveBeenCalledWith(
      'look',
      expect.objectContaining({ rootRef: '@w5', windowRef: '@w5', includeImage: true }),
      15_000,
    )
  })
})
