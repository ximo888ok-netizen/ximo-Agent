/**
 * 工具懒加载注册表
 *
 * 启动时零工具加载，按模式（mode）按需唤醒。
 * 同一模块组的工具共享一次动态 import，加载后缓存实例。
 *
 * 设计要点：
 * - 模块组 → 工厂函数：一次动态 import 加载同组所有工具
 * - 工具名 → 模块组：通过工具名反查所属模块组
 * - 模式 → 模块组列表：每个模式只加载所需模块组
 * - 已加载的模块组缓存在 moduleCache 中，不重复实例化
 */

import type { Tool } from './Tool'
import { toolRegistry } from './ToolRegistry'

// ---------------------------------------------------------------------------
// 模块组 → 工厂函数
// 每个工厂函数执行一次动态 import + new，返回该组的所有工具实例
// ---------------------------------------------------------------------------

type ToolFactory = () => Promise<Tool[]>

const moduleFactories: Record<string, ToolFactory> = {
  // WebIntelligence — 联网搜索 / 抓取 / 缓存 / 研究
  web_intelligence: async () => {
    const { WebSearchTool, WebFetchTool, WebResearchTool, WebCacheTool } = await import('./WebIntelligence')
    return [new WebSearchTool(), new WebFetchTool(), new WebCacheTool(), new WebResearchTool()]
  },

  // UIGenerate — UI 组件生成
  ui_generate: async () => {
    const { UIGenerateTool } = await import('./UIGenerateTool')
    return [new UIGenerateTool()]
  },

  // CodeQuality — 代码执行、质量、编译级 LSP 诊断与 RepoMap 语义骨架
  code_quality: async () => {
    const { CodeLintTool, CodeFormatTool, DependencyCheckTool, ProjectIndexTool, CodeLspTool, RepoMapTool } = await import('./CodeQuality')
    const { ProjectContextTool } = await import('./CodeQuality/ProjectContextTool')
    return [
      new CodeLintTool(), new CodeFormatTool(), new DependencyCheckTool(),
      new ProjectContextTool(), new ProjectIndexTool(), new CodeLspTool(), new RepoMapTool()
    ]
  },

  // CodeReview — 阿里 OCR AI 代码审查（独立模块组，coding/design 模式共用）
  code_review: async () => {
    const { CodeReviewTool } = await import('./CodeQuality')
    return [new CodeReviewTool()]
  },

  // FileSystem — 文件系统
  file_system: async () => {
    const { FileReadTool, FileWriteTool, FileListTool, FileSearchTool, FileEditTool, FileDeleteTool, MultiEditTool, MoveFileTool, TodoWriteTool } = await import('./FileSystem')
    return [
      new FileReadTool(), new FileWriteTool(), new FileListTool(), new FileSearchTool(),
      new FileEditTool(), new FileDeleteTool(), new MultiEditTool(), new MoveFileTool(), new TodoWriteTool()
    ]
  },

  // Terminal — 终端命令执行 + 后台进程管理
  terminal: async () => {
    const { TerminalExecTool, TerminalOutputTool, TerminalKillTool } = await import('./Terminal')
    return [new TerminalExecTool(), new TerminalOutputTool(), new TerminalKillTool()]
  },

  // Git — 版本控制与 Worktree 并行隔离
  git: async () => {
    const { GitTool, GitWorktreeTool } = await import('./Git')
    return [new GitTool(), new GitWorktreeTool()]
  },

  // Browser — 浏览器自动化 + WebBridge CDP 本机登录态接管 + WebMCP 原生网页协议
  browser: async () => {
    const { BrowserNavigateTool, BrowserScreenshotTool, BrowserClickTool, BrowserTypeTool, BrowserGetContentTool, BrowserExecuteJSTool, BrowserNetworkTool, WebMcpTool } = await import('./Browser')
    return [
      new BrowserNavigateTool(), new BrowserScreenshotTool(), new BrowserClickTool(),
      new BrowserTypeTool(), new BrowserGetContentTool(), new BrowserExecuteJSTool(),
      new BrowserNetworkTool(), new WebMcpTool()
    ]
  },

  // Ptc — Programmatic Tool Calling (CodeAct) 本地异步代码编排沙箱
  ptc: async () => {
    const { PtcExecTool } = await import('./Ptc/PtcExecTool')
    return [new PtcExecTool()]
  },

  // Design — 活体多画板 + 真视觉自愈 + 风格/模板/组件库/主题设计
  design: async () => {
    const {
      CanvasArtboardTool, DesignVisualVerifyTool, DesignColorTool,
      DesignTemplateTool, DesignStyleTool, DesignComponentTool, ThemeDesignTool
    } = await import('./Design')
    return [
      new CanvasArtboardTool(), new DesignVisualVerifyTool(), new DesignColorTool(),
      new DesignTemplateTool(), new DesignStyleTool(), new DesignComponentTool(), new ThemeDesignTool()
    ]
  },

  // ComputerUse — 一体化桌面操控 + 兼容旧工具
  computer_use: async () => {
    const { ComputerUseTool, FindRootsTool, ObserveUiTool, SearchUiTool, ActUiTool, ReadTextTool, WaitForTool } = await import('./ComputerUse')
    return [new ComputerUseTool(), new FindRootsTool(), new ObserveUiTool(), new SearchUiTool(), new ActUiTool(), new ReadTextTool(), new WaitForTool()]
  },

  // Network — 网络抓包
  network: async () => {
    const { NetworkCaptureTool, NetworkReplayTool, StorageInspectTool, JSHookTool, APIExtractTool } = await import('./Network')
    return [new NetworkCaptureTool(), new NetworkReplayTool(), new StorageInspectTool(), new JSHookTool(), new APIExtractTool()]
  },

  // Skill — 技能系统 + AI 专家库 + 动态工具创建
  skill: async () => {
    const { SkillRecordTool, SkillInvokeTool, AgentExpertTool } = await import('./Skill')
    const { CreateToolTool } = await import('./DynamicTool')
    return [new SkillRecordTool(), new SkillInvokeTool(), new AgentExpertTool(), new CreateToolTool()]
  },

  // Vision — 视觉模型（Agnes 2.5 Flash），Agent 的「眼睛」
  vision: async () => {
    const { VisionTool } = await import('./Vision')
    return [new VisionTool()]
  },

  // Memory — 模式记忆 + 知识库
  memory: async () => {
    const { MemoryTool } = await import('./MemoryTool')
    const { KnowledgeTool } = await import('./KnowledgeTool')
    return [new MemoryTool(), new KnowledgeTool()]
  },

  // PlanSpec — 任务规划提问与规范审核
  plan_spec: async () => {
    const { PlanAskTool, SpecReviewTool } = await import('./PlanSpecTool')
    return [new PlanAskTool(), new SpecReviewTool()]
  },

  // Office — 办公文档（OfficeCLI 驱动）+ 本地 Python 数据分析引擎 + 多文档/PDF 富排版解析
  office: async () => {
    const { OfficeDocsTool, DataAnalystTool, DocParseTool } = await import('./Office')
    return [new OfficeDocsTool(), new DataAnalystTool(), new DocParseTool()]
  },

  // VirtualDesktop — Windows 虚拟桌面管理
  virtual_desktop: async () => {
    const { VirtualDesktopTool } = await import('./VirtualDesktop')
    return [new VirtualDesktopTool()]
  },

  // AgentWorkspace — WSL 隔离桌面环境
  agent_workspace: async () => {
    const { WslDesktopTool } = await import('./AgentWorkspace')
    return [new WslDesktopTool()]
  },

  // AgentSystem — 主对话直派后台 Agent 与多 Agent 协作编排
  agent_system: async () => {
    const { BackgroundAgentTool } = await import('./AgentSystem/BackgroundAgentTool')
    return [new BackgroundAgentTool()]
  }
}

// ---------------------------------------------------------------------------
// 模式 → 所需模块组列表
// ---------------------------------------------------------------------------

const modeModules: Record<string, string[]> = {
  office: [
    'web_intelligence', 'computer_use', 'browser', 'ptc',
    'file_system', 'terminal', 'skill', 'vision', 'memory', 'office', 'virtual_desktop', 'agent_workspace', 'agent_system'
  ],
  coding: [
    'code_quality', 'file_system', 'terminal', 'git', 'browser', 'network', 'ptc', 'web_intelligence', 'skill', 'vision', 'memory', 'plan_spec', 'agent_system'
  ],
  design: [
    'design', 'file_system', 'browser', 'ptc', 'web_intelligence', 'skill', 'vision', 'memory', 'agent_system'
  ]
}

// ---------------------------------------------------------------------------
// 模式 → 工具名列表（Phase 1 提纯：剔除空壳/错位/冗余工具，补齐运行态闭环）
// ---------------------------------------------------------------------------

export const modeToolNames: Record<string, string[]> = {
  office: [
    // 联网与深度研究
    'web_search', 'web_fetch', 'web_cache', 'web_research',
    // 一体化桌面与隔离舱操控（收口掉 6 个冗余旧 UIA 散工具）
    'computer_use',
    // 浏览器自动化 + WebBridge/WebMCP 原生协议 + PTC 代码编排沙箱
    'browser_navigate', 'browser_screenshot', 'browser_click', 'browser_type', 'browser_get_content', 'webmcp_bridge', 'ptc_exec',
    // 文件系统
    'file_read', 'file_write', 'file_list', 'file_search', 'file_edit', 'file_delete',
    'multi_edit', 'move_file', 'todo_write',
    // 终端脚本执行（Python 数据处理/自动化）
    'terminal_exec', 'terminal_output', 'terminal_kill',
    // 办公文档（OfficeCLI 驱动 + 视觉自愈）+ Python 数据分析图表引擎 + 1000 页多文档/PDF 解析
    'office_docs', 'data_analyst', 'doc_parse',
    // 技能录制/复用 + 动态工具
    'skill_record', 'skill_invoke', 'create_tool',
    // Windows 虚拟桌面 & WSL 隔离桌面
    'virtual_desktop', 'wsl_desktop',
    // 视觉桥接（Pro 等非视觉模型回退用）
    'vision_analyze',
    // 模式记忆 + 知识库 + 后台 Agent 系统
    'memory_update', 'knowledge', 'background_agent'
  ],
  coding: [
    // 代码质量、编译级 LSP 诊断与 RepoMap 语义骨架
    'code_lsp', 'repo_map', 'code_lint', 'code_format', 'dependency_check', 'project_context', 'project_index',
    // 文件系统
    'file_read', 'file_write', 'file_list', 'file_search', 'file_edit', 'file_delete',
    'multi_edit', 'move_file', 'todo_write',
    // 终端与 Git（含 Worktree 并行隔离）
    'terminal_exec', 'terminal_output', 'terminal_kill', 'git_operations', 'git_worktree',
    // 运行态浏览器、WebBridge/WebMCP 原生协议、网络自愈与 PTC 代码编排沙箱
    'browser_navigate', 'browser_screenshot', 'browser_click', 'browser_type', 'browser_get_content', 'browser_network', 'webmcp_bridge', 'ptc_exec',
    'network_capture', 'storage_inspect',
    // 联网查文档
    'web_search', 'web_fetch',
    // 动态工具 + 后台 Agent + 视觉桥接
    'create_tool', 'background_agent', 'vision_analyze',
    // 模式记忆 + 知识库
    'memory_update', 'knowledge',
    // 任务规划与规范审核
    'plan_ask', 'spec_review'
  ],
  design: [
    // Code-Native 活体多画板 + 真浏览器双视口视觉自愈 + 151风格/模板/139动效组件/OKLCH色彩/主题包
    'canvas_artboard', 'design_visual_verify', 'design_color', 'design_template', 'design_style', 'design_component', 'theme_design',
    // 真实项目 UI 文件读写编辑（补齐 file_edit / multi_edit）
    'file_read', 'file_write', 'file_edit', 'multi_edit', 'file_list', 'todo_write',
    // 浏览器真渲染、WebBridge/WebMCP 竞品抓取与 PTC 批处理编排
    'browser_navigate', 'browser_screenshot', 'browser_get_content', 'webmcp_bridge', 'ptc_exec',
    // 联网参考
    'web_search', 'web_fetch',
    // 动态工具 + 后台 Agent + 视觉桥接
    'create_tool', 'background_agent', 'vision_analyze',
    // 模式记忆 + 知识库
    'memory_update', 'knowledge'
  ]
}

// ---------------------------------------------------------------------------
// 已加载模块缓存 — 避免重复实例化
// ---------------------------------------------------------------------------

const loadedModules = new Set<string>()

/**
 * 确保指定模块组的所有工具已加载并注册到 toolRegistry。
 * 已加载的模块组不会重复加载。
 * （agent-host 主机运行时复用此函数按需加载可移植工具域）
 */
export async function ensureModuleGroupsLoaded(groups: string[]): Promise<void> {
  const toLoad = groups.filter((m) => !loadedModules.has(m))

  if (toLoad.length === 0) return

  // 并行加载所有未加载的模块组
  const results = await Promise.all(
    toLoad.map(async (mod) => {
      const factory = moduleFactories[mod]
      if (!factory) {
        console.warn(`[lazy-registry] 未知模块组: ${mod}`)
        return null
      }
      try {
        const tools = await factory()
        return { mod, tools }
      } catch (e) {
        console.error(`[lazy-registry] 加载模块组 ${mod} 失败:`, e)
        return null
      }
    })
  )

  // 注册所有成功加载的工具
  for (const result of results) {
    if (!result) continue
    for (const tool of result.tools) {
      // 仅注册尚未注册的工具（避免覆盖警告）
      if (!toolRegistry.has(tool.definition.name)) {
        toolRegistry.register(tool)
      }
    }
    loadedModules.add(result.mod)
  }
}

/**
 * 确保指定模式的所有工具已加载并注册到 toolRegistry。
 * 已加载的模块组不会重复加载。
 */
export async function ensureModeToolsLoaded(mode: string): Promise<void> {
  return ensureModuleGroupsLoaded(modeModules[mode] || [])
}
