import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'
import { buildLiveArtboardHtml } from './CanvasArtboardTool'

interface DomAuditReport {
  viewport: string
  horizontalOverflowPx: number
  brokenImages: number
  missingAltImages: number
  unlabeledInputs: number
  clickableDivsWithoutKeyHandler: number
  clippedTextCount: number
  lowContrastSamples: Array<{ text: string; ratio: number; selector: string }>
  consoleErrors: string[]
}

/**
 * DesignVisualVerifyTool — 真浏览器双视口渲染 + 真 DOM 几何/WCAG 审计 + 高清截图直通原生 ViT
 *
 * 彻底替代原先仅靠 `code.includes('dark:')` 静态猜分的伪工具 `design_audit` / `design_a11y` / `design_critique`：
 * 1. 使用 Playwright 无头 Chromium 真实渲染页面（Desktop 1440×900 + Mobile 390×844）
 * 2. 在真实 DOM 上测量水平溢出、截断文本、破损图片、未标注控件与真实计算色 WCAG 对比度
 * 3. 输出高清 PNG 截图挂载到 `metadata.screenshot`，自动回灌 `DeepSeek-V4.1-Flash` 32 层原生 ViT 做视觉自愈！
 */
export class DesignVisualVerifyTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'design_visual_verify',
    description:
      '对 UI 代码或本地/线上 URL 执行「真实浏览器双视口（Desktop 1440px + Mobile 390px）渲染、真 DOM 几何与 WCAG 对比度实测、高清截图」并自动将渲染画面送入原生视觉通道，用于发现并自愈布局溢出、文字截断、对比度不足和控制台报错。',
    parameters: {
      type: 'object',
      properties: {
        html: {
          type: 'string',
          description: '要实测的 HTML 或 React(TSX) 代码（与 url 二选一）'
        },
        framework: {
          type: 'string',
          enum: ['html', 'react'],
          default: 'html'
        },
        theme: {
          type: 'string',
          enum: ['light', 'dark'],
          default: 'light'
        },
        url: {
          type: 'string',
          description: '要实测的网页 URL（如 http://localhost:5173，与 html 二选一）'
        },
        checkMobile: {
          type: 'boolean',
          default: true,
          description: '是否同时检测 Mobile (390×844) 移动端视口'
        }
      },
      required: []
    }
  }

  async execute(toolCall: ToolCall, onChunk?: (chunk: StreamChunk) => void): Promise<ToolResult> {
    const rawHtml = typeof toolCall.arguments.html === 'string' ? toolCall.arguments.html : ''
    const url = typeof toolCall.arguments.url === 'string' ? toolCall.arguments.url.trim() : ''
    const framework = toolCall.arguments.framework === 'react' ? 'react' : 'html'
    const theme = toolCall.arguments.theme === 'dark' ? 'dark' : 'light'
    const checkMobile = toolCall.arguments.checkMobile !== false

    if (!rawHtml.trim() && !url) {
      return this.error(toolCall.id, '请提供 html 或 url 参数')
    }

    onChunk?.({ toolStatus: 'calling', toolName: 'design_visual_verify' })

    let browser: import('playwright').Browser | null = null
    try {
      const { chromium } = await import('playwright')
      browser = await chromium.launch({ headless: true })
      const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
      const page = await context.newPage()

      const consoleErrors: string[] = []
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 200))
      })
      page.on('pageerror', (err) => {
        consoleErrors.push(String(err).slice(0, 200))
      })

      if (url) {
        await page.goto(url, { waitUntil: 'networkidle', timeout: 20_000 }).catch(() =>
          page.goto(url, { waitUntil: 'load', timeout: 15_000 })
        )
      } else {
        const compiled = await buildLiveArtboardHtml({ code: rawHtml, framework, theme })
        await page.setContent(compiled, { waitUntil: 'networkidle', timeout: 15_000 }).catch(() => {})
      }
      await page.waitForTimeout(350)

      const desktopReport = await this.inspectPageDom(page, 'Desktop 1440×900', consoleErrors)
      const desktopPng = await page.screenshot({ type: 'png', fullPage: false })
      const desktopDataUrl = `data:image/png;base64,${desktopPng.toString('base64')}`

      let mobileReport: DomAuditReport | null = null
      let mobileDataUrl: string | undefined
      if (checkMobile) {
        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForTimeout(250)
        mobileReport = await this.inspectPageDom(page, 'Mobile 390×844', consoleErrors)
        const mobilePng = await page.screenshot({ type: 'png', fullPage: false })
        mobileDataUrl = `data:image/png;base64,${mobilePng.toString('base64')}`
      }

      const reports = mobileReport ? [desktopReport, mobileReport] : [desktopReport]
      const issues: string[] = []
      for (const r of reports) {
        if (r.horizontalOverflowPx > 2) issues.push(`[${r.viewport}] 存在水平溢出 +${r.horizontalOverflowPx}px（出现横向滚动条）`)
        if (r.brokenImages > 0) issues.push(`[${r.viewport}] ${r.brokenImages} 张图片加载失败 (naturalWidth=0)`)
        if (r.missingAltImages > 0) issues.push(`[${r.viewport}] ${r.missingAltImages} 张图片缺少 alt 描述`)
        if (r.unlabeledInputs > 0) issues.push(`[${r.viewport}] ${r.unlabeledInputs} 个输入控件缺少关联 label / aria-label`)
        if (r.clippedTextCount > 0) issues.push(`[${r.viewport}] ${r.clippedTextCount} 处文本疑似垂直截断溢出`)
        for (const c of r.lowContrastSamples.slice(0, 5)) {
          issues.push(`[${r.viewport}] 对比度偏低 (${c.ratio.toFixed(2)}:1 < 4.5:1) @ \`${c.selector}\` "${c.text}"`)
        }
      }
      if (consoleErrors.length > 0) {
        issues.push(`控制台报错 (${consoleErrors.length} 条)：${consoleErrors.slice(0, 3).join(' | ')}`)
      }

      const passed = issues.length === 0
      const lines = [
        `## 🔬 真 DOM 双视口视觉与无障碍实测报告`,
        `**结论**：${passed ? '✅ 实测通过，无几何溢出/破图/高危对比度问题（请结合回传的高清渲染图做最终审美把关）' : `⚠️ 发现 ${issues.length} 处真实渲染问题，建议立即修复并复检`}`,
        '',
        ...(issues.length > 0 ? ['### 实测问题清单', ...issues.map((it, i) => `${i + 1}. ${it}`)] : []),
      ]

      return {
        toolCallId: toolCall.id,
        toolName: 'design_visual_verify',
        content: lines.join('\n'),
        success: true,
        displayType: 'text',
        // 顶层 screenshot 字段直接被 tool-execution.ts 捕获并送入 DeepSeek-V4.1-Flash 原生 32 层 ViT
        screenshot: desktopDataUrl,
        metadata: {
          passed,
          issuesCount: issues.length,
          reports,
          screenshot: desktopDataUrl,
          mobileScreenshot: mobileDataUrl,
        },
      }
    } catch (e) {
      return this.error(toolCall.id, `真 DOM 视觉实测失败: ${(e as Error).message}`)
    } finally {
      if (browser) await browser.close().catch(() => {})
    }
  }

  private async inspectPageDom(
    page: import('playwright').Page,
    viewport: string,
    consoleErrors: string[]
  ): Promise<DomAuditReport> {
    const raw = await page.evaluate(() => {
      function parseRgb(str: string): [number, number, number, number] | null {
        const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[,/\s]+([\d.]+))?\s*\)/i)
        if (!m) return null
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])]
      }
      function lum(r: number, g: number, b: number): number {
        const toLin = (c: number): number => {
          const s = c / 255
          return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
        }
        return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b)
      }
      function contrast(a: [number, number, number], b: [number, number, number]): number {
        const l1 = lum(a[0], a[1], a[2])
        const l2 = lum(b[0], b[1], b[2])
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
      }
      function effectiveBg(el: Element | null): [number, number, number] {
        let cur: Element | null = el
        while (cur) {
          const bg = parseRgb(getComputedStyle(cur).backgroundColor)
          if (bg && bg[3] > 0.2) return [bg[0], bg[1], bg[2]]
          cur = cur.parentElement
        }
        return [255, 255, 255]
      }

      const overflow = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth))
      const imgs = Array.from(document.querySelectorAll('img'))
      const brokenImages = imgs.filter((i) => i.complete && i.naturalWidth === 0).length
      const missingAltImages = imgs.filter((i) => !i.hasAttribute('alt') && i.getAttribute('aria-hidden') !== 'true').length

      const inputs = Array.from(document.querySelectorAll('input:not([type="hidden"]), textarea, select'))
      const unlabeledInputs = inputs.filter((el) => {
        const id = el.getAttribute('id')
        const hasFor = id ? Boolean(document.querySelector(`label[for="${CSS.escape(id)}"]`)) : false
        const hasWrap = Boolean(el.closest('label'))
        const hasAria = Boolean(el.getAttribute('aria-label') || el.getAttribute('aria-labelledby') || el.getAttribute('placeholder'))
        return !hasFor && !hasWrap && !hasAria
      }).length

      let clippedTextCount = 0
      const lowContrastSamples: Array<{ text: string; ratio: number; selector: string }> = []
      const textEls = Array.from(document.querySelectorAll('h1,h2,h3,h4,p,span,a,button,label,li,td,th')).slice(0, 120)
      for (const el of textEls) {
        const rect = el.getBoundingClientRect()
        if (rect.width < 2 || rect.height < 2) continue
        const cs = getComputedStyle(el)
        if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.1) continue
        const txt = (el.textContent || '').trim()
        if (!txt) continue

        if ((cs.overflowY === 'hidden' || cs.overflow === 'hidden') && el.scrollHeight > el.clientHeight + 6) {
          clippedTextCount++
        }
        const fg = parseRgb(cs.color)
        if (fg && fg[3] > 0.5) {
          const bg = effectiveBg(el)
          const ratio = contrast([fg[0], fg[1], fg[2]], bg)
          const fontSize = parseFloat(cs.fontSize) || 14
          const minRequired = fontSize >= 18 ? 3.0 : 4.5
          if (ratio < minRequired && lowContrastSamples.length < 8) {
            lowContrastSamples.push({
              text: txt.slice(0, 32),
              ratio,
              selector: `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`,
            })
          }
        }
      }

      return {
        horizontalOverflowPx: overflow,
        brokenImages,
        missingAltImages,
        unlabeledInputs,
        clickableDivsWithoutKeyHandler: 0,
        clippedTextCount,
        lowContrastSamples,
      }
    })

    return { viewport, ...raw, consoleErrors: [...consoleErrors] }
  }

  private error(toolCallId: string, msg: string): ToolResult {
    return { toolCallId, toolName: 'design_visual_verify', content: '', success: false, error: msg }
  }
}
