import { describe, it, expect, vi } from 'vitest'
import { AppIsolationManager } from '@main/tools/ComputerUse/AppIsolation/AppIsolationManager'

describe('AppIsolationManager 内存 JPEG 零落盘快路径', () => {
  it('直接透传原生引擎/常驻 Worker 返回的内存 JPEG dataUrl，不依赖磁盘 PNG', async () => {
    const mockRun = vi.fn(async (op: string) => {
      if (op === 'list') {
        return [{ hwnd: '12345', pid: 4000, appName: 'WeChat', title: '微信', width: 900, height: 640, isMinimized: false, isFocused: false }]
      }
      if (op === 'attach') {
        return { ok: true, origX: 100, origY: 100, origW: 900, origH: 640, width: 900, height: 640 }
      }
      if (op === 'capture') {
        return { ok: true, width: 900, height: 640, screenshot: 'data:image/jpeg;base64,FAKEJPEGDATA' }
      }
      if (op === 'release') {
        return { ok: true }
      }
      return { ok: true }
    })

    const mgr = new AppIsolationManager({ run: mockRun })
    const attached = await mgr.attach('微信')
    expect(attached.ok).toBe(true)
    expect(attached.session?.lastScreenshot).toBe('data:image/jpeg;base64,FAKEJPEGDATA')

    const cap = await mgr.capture('微信')
    expect(cap.ok).toBe(true)
    expect(cap.screenshot).toBe('data:image/jpeg;base64,FAKEJPEGDATA')
    expect(cap.savedPath).toBeUndefined()

    await mgr.releaseAll()
  })
})
