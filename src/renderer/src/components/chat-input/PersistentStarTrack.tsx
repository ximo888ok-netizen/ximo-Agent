import { useEffect, useRef } from 'react'
import { Infinity as InfinityIcon } from 'lucide-react'

interface PersistentStarTrackProps {
  active: boolean
  themeColor: string
  height?: number
  knobDiameter?: number
  onExit: () => void
  onPickRatio?: (ratio: number) => void
}

interface StarParticle {
  x: number
  y: number
  speed: number
  size: number
  phase: number
  twinkleRate: number
  isFlare: boolean
}

function parseHex(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return [99, 102, 241]
  const n = parseInt(m[1], 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

/**
 * 持续模式专属「动态星光点阵轨道」
 *
 * 与原有 ReasoningMosaicTrack 共享同一套视觉语言：
 * - 外壳沿用 .mosaic-track 内凹槽 + .mosaic-sheen 顶光玻璃罩 + 3D 径向渐变白色圆钮
 * - 底层保留 4.5px 整数设备像素微浮雕点阵（深空靛紫 → 主题紫蓝渐变）
 * - 中层叠加持续右移的极光流动亮带（肉眼清晰可见的动态流光）
 * - 顶层叠加高速缓漂的星光粒子与 4 角星芒（✦），流式运行时自动加速
 */
export function PersistentStarTrack({
  active,
  themeColor,
  height = 30,
  knobDiameter = 24,
  onExit,
  onPickRatio,
}: PersistentStarTrackProps): React.ReactElement {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const activeRef = useRef(active)
  activeRef.current = active
  const colorRef = useRef(parseHex(themeColor))
  colorRef.current = parseHex(themeColor)

  useEffect(() => {
    const cv = canvasRef.current
    if (!cv) return
    const ctx = cv.getContext('2d')
    if (!ctx) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    let w = cv.clientWidth || 260
    let h = cv.clientHeight || height
    let cellDev = Math.max(4, Math.round(4.5 * dpr))
    let gx = 1
    let gy = 1
    let tileSeed = new Float32Array(0)

    const rebuildGrid = (): void => {
      w = cv.clientWidth || 260
      h = cv.clientHeight || height
      cv.width = Math.round(w * dpr)
      cv.height = Math.round(h * dpr)
      cellDev = Math.max(4, Math.round(4.5 * dpr))
      gx = Math.ceil(cv.width / cellDev)
      gy = Math.ceil(cv.height / cellDev)
      tileSeed = new Float32Array(gx * gy)
      for (let i = 0; i < tileSeed.length; i++) {
        tileSeed[i] = 0.65 + 0.35 * ((Math.sin(i * 12.9898) * 43758.5453) % 1 + 1) * 0.5
      }
    }
    rebuildGrid()

    const ro = new ResizeObserver(rebuildGrid)
    ro.observe(cv)

    const stars: StarParticle[] = Array.from({ length: 34 }, (_, idx) => ({
      x: Math.random() * w,
      y: 3 + Math.random() * Math.max(4, h - 6),
      speed: 18 + Math.random() * 34, // 18~52 px/s 清晰可见的流动星尘
      size: idx < 8 ? 2.6 + Math.random() * 1.4 : 0.9 + Math.random() * 1.2,
      phase: Math.random() * Math.PI * 2,
      twinkleRate: 2.2 + Math.random() * 3.2,
      isFlare: idx < 8,
    }))

    let raf = 0
    let lastTime = performance.now()

    const render = (now: number): void => {
      raf = requestAnimationFrame(render)
      if (document.hidden) {
        lastTime = now
        return
      }

      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000))
      lastTime = now
      const isAct = activeRef.current
      const speedMult = isAct ? 1.85 : 1.0
      const [tr, tg, tb] = colorRef.current

      // 1. 像素点阵微浮雕底纹（与原有思考强度条同一材质语言，但配色更深邃星空感）
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.clearRect(0, 0, cv.width, cv.height)
      ctx.imageSmoothingEnabled = false

      const sweepPeriod = isAct ? 950 : 1900
      const band1 = (((now / sweepPeriod) % 1) * (w + 90) - 45) * dpr
      const band2 = ((((now / (sweepPeriod * 1.45)) + 0.5) % 1) * (w + 90) - 45) * dpr
      const bandW = 28 * dpr

      // 深空起点色（暗紫蓝）→ 主题高光色
      const sr = Math.round(tr * 0.28 + 16)
      const sg = Math.round(tg * 0.22 + 12)
      const sb = Math.round(tb * 0.42 + 38)

      const er = Math.min(255, Math.round(tr * 0.95 + 32))
      const eg = Math.min(255, Math.round(tg * 0.78 + 20))
      const eb = Math.min(255, Math.round(tb * 1.05 + 30))

      for (let iy = 0; iy < gy; iy++) {
        const py = iy * cellDev
        const rowLit = 1.08 - 0.18 * (iy / Math.max(1, gy - 1))
        for (let ix = 0; ix < gx; ix++) {
          const px = ix * cellDev
          const rw = Math.min(cellDev, cv.width - px)
          const rh = Math.min(cellDev, cv.height - py)
          const ratio = px / Math.max(1, cv.width)
          const seed = tileSeed[iy * gx + ix] ?? 0.85

          // 两道流动极光亮带叠加
          const d1 = (px - band1) / bandW
          const d2 = (px - band2) / (bandW * 1.3)
          let glow = 0
          if (d1 > -2.5 && d1 < 2.5) glow += 0.34 * Math.exp(-d1 * d1)
          if (d2 > -2.5 && d2 < 2.5) glow += 0.22 * Math.exp(-d2 * d2)

          const r = Math.min(255, Math.round((sr + (er - sr) * ratio) * seed * rowLit + glow * 135))
          const g = Math.min(255, Math.round((sg + (eg - sg) * ratio) * seed * rowLit + glow * 115))
          const b = Math.min(255, Math.round((sb + (eb - sb) * ratio) * seed * rowLit + glow * 185))

          ctx.fillStyle = `rgb(${r},${g},${b})`
          ctx.fillRect(px, py, rw, rh)

          // 微浮雕顶边高光
          if (cellDev >= 4) {
            ctx.fillStyle = `rgba(255,255,255,${(0.08 + glow * 0.22).toFixed(3)})`
            ctx.fillRect(px, py, rw, 1)
          }
        }
      }

      // 2. 持续漂移 + 脉冲闪烁的星光与四角星芒（✦）
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const usableW = Math.max(20, w - knobDiameter - 8)
      const tSec = now / 1000

      for (const s of stars) {
        s.x += s.speed * speedMult * dt
        if (s.x > usableW + 6) {
          s.x = -4
          s.y = 3 + Math.random() * Math.max(4, h - 6)
        }

        const pulse = 0.22 + 0.78 * Math.pow(0.5 + 0.5 * Math.sin(tSec * s.twinkleRate + s.phase), 1.6)
        if (s.isFlare) {
          const rad = s.size * (0.7 + 0.45 * pulse)
          ctx.save()
          ctx.translate(s.x, s.y)
          ctx.fillStyle = `rgba(248, 245, 255, ${(0.35 + 0.65 * pulse).toFixed(3)})`
          ctx.beginPath()
          ctx.moveTo(0, -rad)
          ctx.quadraticCurveTo(0, 0, rad, 0)
          ctx.quadraticCurveTo(0, 0, 0, rad)
          ctx.quadraticCurveTo(0, 0, -rad, 0)
          ctx.quadraticCurveTo(0, 0, 0, -rad)
          ctx.fill()
          ctx.restore()
        } else {
          ctx.beginPath()
          ctx.arc(s.x, s.y, s.size, 0, Math.PI * 2)
          ctx.fillStyle = `rgba(243, 236, 255, ${(0.25 + 0.72 * pulse).toFixed(3)})`
          ctx.fill()
        }
      }
    }

    raf = requestAnimationFrame(render)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [height, knobDiameter])

  const handleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    const rect = e.currentTarget.getBoundingClientRect()
    const relX = e.clientX - rect.left
    // 点击右侧 ∞ 圆钮区 → 退出持续模式并恢复原手动档位
    if (relX >= rect.width - knobDiameter - 8 || !onPickRatio) {
      onExit()
      return
    }
    // 点击左侧点阵轨道区 → 直接退出持续模式并跳至对应手动档位
    const ratio = Math.max(0, Math.min(1, relX / Math.max(1, rect.width - knobDiameter - 8)))
    onPickRatio(ratio)
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={handleClick}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ' || e.key === 'ArrowLeft') {
          e.preventDefault()
          onExit()
        }
      }}
      title="点击 ∞ 退出持续模式，或点击轨道左侧切换回手动思考档位"
      aria-label="持续模式运行中，点击退出或切回手动档位"
      className="mosaic-track focus-ring relative flex w-full cursor-pointer items-center overflow-hidden rounded-full"
      style={{ height: `${height}px` }}
    >
      <canvas ref={canvasRef} aria-hidden className="pointer-events-none absolute inset-0 h-full w-full" />
      <span aria-hidden className="mosaic-sheen pointer-events-none absolute inset-0 rounded-full" />

      {/* 与手动滑块完全同源的 3D 凸起白色圆钮，内嵌 ∞ 符号 */}
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 flex items-center justify-center rounded-full"
        style={{
          right: `${(height - knobDiameter) / 2}px`,
          width: `${knobDiameter}px`,
          height: `${knobDiameter}px`,
          transform: 'translateY(-50%)',
          background: 'radial-gradient(circle at 34% 26%, #ffffff 0%, #f4f6f9 58%, #dce1ea 100%)',
          border: `1px solid color-mix(in srgb, ${themeColor} 35%, transparent)`,
          boxShadow: '0 1px 2px rgba(0,0,0,0.22), 0 3px 8px -1px rgba(0,0,0,0.26)',
        }}
      >
        <InfinityIcon size={13} strokeWidth={2.2} className="text-accent" />
      </span>
    </div>
  )
}
