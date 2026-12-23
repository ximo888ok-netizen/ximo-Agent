import type { ModeConfig } from '@shared/types'

/** 设计模式配置 — Code-Native 活体多画板 · Click-to-Edit 定点微调 · Design Tokens · 视觉自愈 */
export const DESIGN_CONFIG: ModeConfig = {
  id: 'design',
  name: '设计模式',
  icon: 'PenTool',
  description: '活体 UI 画布 · 多风格画板对比 · Design Tokens · 真 DOM 视觉自愈 · 直通代码工程',
  systemPrompt: '',
  actionGroups: [
    {
      category: '活体画布与原型',
      icon: 'PenTool',
      actions: [
        { id: 'design-gen', label: '生成活体 UI 原型', icon: 'Wand2', prompt: '请为以下需求在右侧活体画布生成高审美、可直接交互的 UI 原型：[页面/组件描述]。\n要求：先确定清晰的视觉风格与 CSS Tokens，调用 `canvas_artboard` 渲染到活体画布，并用 `design_visual_verify` 在桌面与移动双视口视觉自检无溢出/无对比度缺陷后交付。', description: 'React/HTML 实时画布 + 双视口自检' },
        { id: 'design-multi', label: '3 套风格并排横评', icon: 'LayoutPanelTop', prompt: '请针对以下产品界面：[需求描述]，设计 3 套截然不同的高水准视觉方向（如极简瑞士排版 / 现代玻璃拟态 / 深邃编辑风），通过 `canvas_artboard` 并排渲染到多画板画布供我对比选择。', description: '多画板实时渲染并排对比' },
        { id: 'design-extract', label: '竞品 URL / 截图反推设计系统', icon: 'Eye', prompt: '请分析以下参考网站或截图：[粘贴 URL 或图片]，提取其真实配色阶梯、字体层级、圆角阴影与布局骨架，生成 `DESIGN.md` 与 `tokens.css`，并在画布中复刻一套可编辑原型。', description: '自动提取 Tokens + 复刻可编辑画板' },
      ]
    },
    {
      category: '设计系统与精修',
      icon: 'Palette',
      actions: [
        { id: 'design-color', label: 'OKLCH 色彩与 Tokens 系统', icon: 'Palette', prompt: '请以主色 [Hex 色值] 为基础，使用 `design_color` 生成符合 WCAG/APCA 对比度标准的 OKLCH 色阶、明暗双主题语义 Tokens（CSS 变量 + Tailwind 配置）。', description: 'OKLCH 色阶 + 明暗语义变量' },
        { id: 'design-verify', label: '真 DOM 视觉与无障碍自愈', icon: 'SearchCheck', prompt: '请对当前画板或指定页面运行 `design_visual_verify`（桌面 1440px + 移动 390px 双视口截图、DOM 溢出与无障碍实测），定位所有视觉瑕疵并直接修复。', description: '双视口截图 + 真 DOM/A11y 实测自愈' },
        { id: 'design-theme', label: '定制 Ximo 应用主题', icon: 'ClipboardCheck', prompt: '请使用 `theme_design` 为当前应用设计并应用一套全新视觉主题：[描述氛围、色调与质感]。', description: '自然语言定制应用明暗主题包' },
      ]
    },
  ]
}
