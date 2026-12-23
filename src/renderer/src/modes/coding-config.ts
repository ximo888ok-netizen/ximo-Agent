import type { ModeConfig } from '@shared/types'

/** 编程模式配置 — 自治工程研发 · 架构规划 · 语义导航 · 全栈实测自愈 · 红队代码审查 */
export const CODING_CONFIG: ModeConfig = {
  id: 'coding',
  name: '编程模式',
  icon: 'Code2',
  description: '代码研发 · 架构与数据库设计 · 语义重构 · 自动化测试 · 运行态自愈',
  systemPrompt: '',
  actionGroups: [
    {
      category: '项目勘察与架构',
      icon: 'FolderOpen',
      actions: [
        { id: 'code-project', label: '仓库全景地图', icon: 'FolderSearch', prompt: '请使用 `project_context` 与 `repo_map` 快速测绘当前项目的目录骨架、核心模块依赖与技术栈，给出精炼架构导览。', description: 'AST 骨架图 + 模块依赖分析' },
        { id: 'code-arch', label: '架构与方案规划 (/plan)', icon: 'Network', prompt: '/plan 请为以下需求设计完整工程架构（模块划分、数据模型/ER、接口契约、风险与分步实施清单）：[描述需求]', description: '系统架构 / DB / API 规范' },
        { id: 'code-review', label: '深度红队代码审查', icon: 'ShieldCheck', prompt: '请读取当前项目的未提交变更（`git diff`）和最新类型诊断（`code_lsp`），从正确性、竞态条件、安全漏洞、边界遗漏和性能五个维度做严格红队审查，并给出可直接落地的修复方案。', description: 'Git Diff + 语义诊断 + 漏洞审查' },
      ]
    },
    {
      category: '研发与自愈闭环',
      icon: 'Code2',
      actions: [
        { id: 'code-bug', label: '定位并根治 Bug', icon: 'Bug', prompt: '请排查并根治以下问题：[异常现象 / 报错日志]。\n要求：先通过语义搜索与日志复现确认根因，再精准修改、补充回归测试并验证全绿。', description: '复现→根因→修复→回归验证' },
        { id: 'code-refactor', label: '编译安全重构', icon: 'RefreshCw', prompt: '请重构以下模块：[文件路径/符号名]，目标：[重构目标]。\n要求：先用 `code_lsp` 查清全部引用点，分步改动并每步验证类型检查与测试通过。', description: '全引用追踪 + 零破坏重构' },
        { id: 'code-test', label: '补齐测试与验证', icon: 'FlaskConical', prompt: '请为当前改动或指定模块补齐覆盖正常、边界与异常路径的自动化测试，并实际运行测试套确认 100% 通过。', description: '三路径覆盖 + 实跑验证' },
        { id: 'code-runtime', label: '启动并实测 Web 页面', icon: 'Terminal', prompt: '请启动当前项目开发服务，使用 `browser_navigate` 与 `browser_screenshot` 实测页面渲染、控制台报错与接口请求，发现问题直接自愈修复。', description: 'Dev Server + 浏览器视觉/日志自检' },
      ]
    },
  ]
}
