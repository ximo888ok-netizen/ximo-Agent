import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'

/**
 * DesignColorTool — 颜色系统分析与优化
 * 使用 chroma.js 进行颜色计算
 */
export class DesignColorTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'design_color',
    description: '分析和优化 UI 颜色系统。生成调色板、语义色映射、暗色模式变体、对比度验证。基于 chroma.js 进行科学颜色计算。',
    parameters: {
      type: 'object',
      properties: {
        primaryColor: { type: 'string', description: '主色调 hex，如 "#6366f1"' },
        style: { type: 'string', description: '风格：professional（专业）、playful（活泼）、minimal（极简）', enum: ['professional', 'playful', 'minimal'], default: 'professional' }
      },
      required: ['primaryColor']
    }
  }

  async execute(toolCall: ToolCall, onChunk?: (chunk: StreamChunk) => void, _signal?: AbortSignal): Promise<ToolResult> {
    const primary = (toolCall.arguments.primaryColor as string) || '#6366f1'
    const style = (toolCall.arguments.style as string) || 'professional'
    onChunk?.({ toolStatus: 'calling', toolName: 'design_color' })

    try {
      // chroma-js 动态导入，类型不完善
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      // chroma-js 无内置类型声明（@types/chroma-js 亦未安装），故使用 any 并保留动态 import 语义
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const chroma: any = await import('chroma-js')
      const c = chroma(primary)
      // 升级为 OKLCH 感知均匀色空间（更自然的亮暗阶梯，避免 LCH 蓝色偏紫）
      const scale = chroma.scale([c.brighten(2.2), c, c.darken(2.2)]).mode('oklch')
      const colors = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950].map((step) => {
        const t = (step - 50) / 900
        const col = scale(t)
        return { step, color: col.hex(), oklch: typeof col.css === 'function' ? col.css('oklch') : col.hex() }
      })

      const lines = [
        `## 🎨 OKLCH 感知均匀色彩与 Design Tokens 系统`,
        '',
        `**主色**：\`${primary}\` · 风格：\`${style}\` · 亮度：${c.luminance().toFixed(3)}`,
        '',
        '### 11 级 OKLCH 色阶 & WCAG 2.1 对比度',
        '| Step | Hex | OKLCH | 对比度(白) | 对比度(黑) |',
        '|------|-----|-------|-----------|-----------|'
      ]

      colors.forEach(({ step, color, oklch }) => {
        const cw = chroma.contrast(color, '#ffffff')
        const cb = chroma.contrast(color, '#000000')
        lines.push(`| ${step} | \`${color}\` | \`${oklch}\` | ${cw.toFixed(2)}:1 ${cw >= 4.5 ? '✅AA' : ''} | ${cb.toFixed(2)}:1 ${cb >= 4.5 ? '✅AA' : ''} |`)
      })

      const textOnPrimary = chroma.contrast(colors[5].color, '#ffffff') >= 4.5 ? '#ffffff' : '#09090b'
      lines.push(
        '',
        '### 明暗双主题 CSS Design Tokens（直接粘贴使用）',
        '```css',
        ':root {',
        `  --brand-primary: ${colors[5].color};`,
        `  --brand-hover: ${colors[6].color};`,
        `  --brand-soft: ${colors[0].color};`,
        `  --brand-on-primary: ${textOnPrimary};`,
        `  --surface-bg: #ffffff;`,
        `  --surface-card: #f8fafc;`,
        `  --text-primary: #0f172a;`,
        `  --text-muted: #64748b;`,
        '}',
        '.dark {',
        `  --brand-primary: ${colors[4].color};`,
        `  --brand-hover: ${colors[3].color};`,
        `  --brand-soft: color-mix(in oklch, ${colors[4].color} 16%, transparent);`,
        `  --brand-on-primary: ${textOnPrimary};`,
        `  --surface-bg: #09090b;`,
        `  --surface-card: #111114;`,
        `  --text-primary: #fafafa;`,
        `  --text-muted: #a1a1aa;`,
        '}',
        '```'
      )

      return {
        toolCallId: toolCall.id, toolName: 'design_color',
        content: lines.join('\n'), success: true, displayType: 'text',
        metadata: {
          primary,
          hsl: c.hsl(),
          palette: colors,
          semanticColors: {
            primary: colors[5].color,
            hover: colors[6].color,
            active: colors[7].color,
            textOnPrimary
          },
          darkMode: {
            background: '#09090b',
            foreground: '#fafafa'
          }
        }
      }
    } catch (e) {
      return this.error(toolCall.id, `颜色分析失败：${(e as Error).message}`)
    }
  }

  private error(id: string, msg: string): ToolResult {
    return { toolCallId: id, toolName: 'design_color', content: '', success: false, error: msg }
  }
}
