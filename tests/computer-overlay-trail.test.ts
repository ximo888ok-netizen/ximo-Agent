import { describe, it, expect } from 'vitest'
import { buildComputerOverlayHtml } from '@main/ComputerOverlay/overlay-html'

describe('ComputerOverlay 类人贝塞尔弧线轨迹与渐隐尾迹', () => {
  it('生成的全屏透明 Overlay 模板包含 Canvas 尾迹层、三次贝塞尔弧线与 Fitts 律缓动逻辑', () => {
    const html = buildComputerOverlayHtml()
    expect(html).toContain('id="trail-canvas"')
    expect(html).toContain('function buildHumanBezier(')
    expect(html).toContain('function easeHuman(')
    expect(html).toContain('function renderTrail(')
    expect(html).toContain('clickOnArrive')
    expect(html).toContain('requestAnimationFrame(tick)')
  })
})
