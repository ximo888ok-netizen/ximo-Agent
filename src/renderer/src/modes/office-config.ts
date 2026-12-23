import type { ModeConfig } from '@shared/types'

/** 办公模式配置 — 成品文档生产（含视觉自愈）· Python 数据分析 · PDF/多文档解析 · 深度调研 · 桌面/浏览器自动化 */
export const OFFICE_CONFIG: ModeConfig = {
  id: 'office',
  name: '办公模式',
  icon: 'Briefcase',
  description: '成品 PPT/Word/Excel · 数据分析与图表 · 多文档解析 · 深度调研 · 桌面自动化',
  systemPrompt: '',
  /**
   * 空态快捷操作 — 端到端直接交付真实成品文件，而非只写大纲。
   */
  actionGroups: [
    {
      category: '成品文档交付',
      icon: 'FileText',
      actions: [
        {
          id: 'office-ppt',
          label: '制作成品 PPT',
          icon: 'LayoutDashboard',
          prompt: '请直接为我制作一份高质量 `.pptx` 演示文稿：[主题 / 受众 / 核心素材或文件路径]。\n要求：先规划每页信息层级与视觉节奏，使用 `office_docs` 或 Python `python-pptx` 生成真实 `.pptx` 文件，完成后务必渲染截图自检排版（无文字溢出、无遮挡、无乱码）再交付。',
          description: '真实 .pptx + 渲染排版自检'
        },
        {
          id: 'office-doc',
          label: '撰写正式文档',
          icon: 'FileText',
          prompt: '请为我生成一份可直接交付的 `.docx` 正式文档：[方案 / 商业计划 / 汇报 / 合同审阅]。\n要求：结构严谨、目录与表格清晰、直接落盘 `.docx` 文件并在完成后做版面与内容复核。',
          description: '直接产出 .docx 正式成品'
        },
        {
          id: 'office-pdf',
          label: '多文档/PDF 抽取汇总',
          icon: 'ClipboardCheck',
          prompt: '请解析以下 PDF / 扫描件 / 文件夹内的多份文档：[拖入或填路径]，精准提取关键指标、条款与差异点，整理成带对比表与结论的 `.xlsx` 和摘要报告。',
          description: '批量解析合同/财报→对比表'
        },
      ]
    },
    {
      category: '数据分析与调研',
      icon: 'Search',
      actions: [
        {
          id: 'office-data',
          label: '本地数据分析与图表',
          icon: 'Table',
          prompt: '请分析以下本地数据文件：[Excel / CSV 路径]。\n要求：使用 `data_analyst`（Python pandas/duckdb）执行真实计算（禁止估算或心算），输出带动态 Excel 公式的汇总 `.xlsx`、高分辨率中文可视化图表（PNG/HTML 看板）以及核心商业洞察。',
          description: 'Python 真实计算 + 动态公式表 + 图表'
        },
        {
          id: 'office-research',
          label: '深度联网研报',
          icon: 'Brain',
          prompt: '请针对以下主题进行多源交叉验证的深度调研：[调研主题]。\n要求：检索最新权威一手资料，交叉核验核心数据与出处，输出带完整来源引用的结构化研究报告。',
          description: '多源交叉核验 + 可溯源引用'
        },
        {
          id: 'office-auto',
          label: '跨软件桌面自动化',
          icon: 'Search',
          prompt: '请帮我自动完成以下跨软件办公任务：[描述要操作的网页/桌面软件与目标交付物]。\n要求：优先用浏览器自动化或隔离舱后台操作，关键步骤截图核验后再继续。',
          description: '浏览器 + 桌面隔离舱协同执行'
        },
      ]
    },
  ]
}
