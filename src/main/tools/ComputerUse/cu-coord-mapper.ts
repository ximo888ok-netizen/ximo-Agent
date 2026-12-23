/**
 * cu-coord-mapper — 截图坐标空间 ↔ 物理屏幕坐标空间精准映射器
 *
 * 解决高分屏（1080p / 2K / 4K 及 125%–200% DPI）下「截图按 maxDim=1440 等比缩放，
 * 模型按截图坐标下发 mouse_click，却被原样当作物理像素投递导致大面积点偏」的核心问题。
 */

export interface CaptureGeometry {
  imageW: number
  imageH: number
  screenW: number
  screenH: number
  updatedAt: number
}

let lastGeometry: CaptureGeometry | null = null

/** 探测主显示器真实物理像素分辨率（Electron 环境动态读取；纯 Node 测试环境返回 0 表示不强行缩放） */
async function probePhysicalScreenSize(): Promise<{ width: number; height: number }> {
  try {
    const electron = await import('electron')
    const primary = electron.screen?.getPrimaryDisplay?.()
    if (primary?.size?.width && primary?.size?.height) {
      const sf = primary.scaleFactor || 1
      return {
        width: Math.round(primary.size.width * sf),
        height: Math.round(primary.size.height * sf),
      }
    }
  } catch { /* 非 Electron 进程（如单元测试）忽略 */ }
  return { width: 0, height: 0 }
}

/** 记录最近一次全屏截图的尺寸与物理屏幕尺寸，用于后续坐标还原 */
export async function recordFullScreenCapture(
  imageW: number,
  imageH: number,
  sourceW?: number,
  sourceH?: number,
): Promise<CaptureGeometry | null> {
  if (!Number.isFinite(imageW) || !Number.isFinite(imageH) || imageW <= 0 || imageH <= 0) {
    return null
  }
  let screenW = typeof sourceW === 'number' && sourceW > 0 ? Math.round(sourceW) : 0
  let screenH = typeof sourceH === 'number' && sourceH > 0 ? Math.round(sourceH) : 0
  if (screenW === 0 || screenH === 0) {
    const probed = await probePhysicalScreenSize()
    screenW = probed.width
    screenH = probed.height
  }
  if (screenW <= 0 || screenH <= 0) {
    lastGeometry = null
    return null
  }
  lastGeometry = {
    imageW: Math.round(imageW),
    imageH: Math.round(imageH),
    screenW,
    screenH,
    updatedAt: Date.now(),
  }
  return lastGeometry
}

export function getLastCaptureGeometry(): CaptureGeometry | null {
  return lastGeometry
}

export function resetCoordMapper(): void {
  lastGeometry = null
}

/**
 * 将模型基于最新截图给出的 (x, y) 精准映射回物理屏幕像素坐标：
 * - 若物理屏与截图存在等比缩放（如 1920×1080 → 1440×810），且传入坐标落在截图范围内，自动等比还原；
 * - 若传入坐标本身已超出截图尺寸（说明调用方直接传了物理像素），保持原值并限幅在屏幕内。
 */
export function mapCapturePointToScreen(x: number, y: number): { x: number; y: number; scaled: boolean } {
  const rx = Math.round(Number(x) || 0)
  const ry = Math.round(Number(y) || 0)
  const g = lastGeometry
  if (!g || g.imageW <= 0 || g.imageH <= 0 || g.screenW <= 0 || g.screenH <= 0) {
    return { x: rx, y: ry, scaled: false }
  }
  const needScale = Math.abs(g.screenW - g.imageW) > 2 || Math.abs(g.screenH - g.imageH) > 2
  if (!needScale) {
    return { x: rx, y: ry, scaled: false }
  }
  if (rx >= 0 && ry >= 0 && rx <= g.imageW + 4 && ry <= g.imageH + 4) {
    return {
      x: Math.max(0, Math.min(g.screenW - 1, Math.round((rx * g.screenW) / g.imageW))),
      y: Math.max(0, Math.min(g.screenH - 1, Math.round((ry * g.screenH) / g.imageH))),
      scaled: true,
    }
  }
  return {
    x: Math.max(0, Math.min(g.screenW - 1, rx)),
    y: Math.max(0, Math.min(g.screenH - 1, ry)),
    scaled: false,
  }
}

/** 将物理屏幕坐标（如全屏 UIA 控件中心）换算回截图坐标空间，确保视觉坐标与 UIA 坐标 1:1 统一 */
export function mapScreenPointToCapture(screenX: number, screenY: number): { x: number; y: number } {
  const g = lastGeometry
  if (!g || g.imageW <= 0 || g.imageH <= 0 || g.screenW <= 0 || g.screenH <= 0) {
    return { x: Math.round(screenX), y: Math.round(screenY) }
  }
  const needScale = Math.abs(g.screenW - g.imageW) > 2 || Math.abs(g.screenH - g.imageH) > 2
  if (!needScale) {
    return { x: Math.round(screenX), y: Math.round(screenY) }
  }
  return {
    x: Math.round((screenX * g.imageW) / g.screenW),
    y: Math.round((screenY * g.imageH) / g.screenH),
  }
}
