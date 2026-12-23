/**
 * 权限系统 — 参考 Reasonix 的 permission 包
 *
 * 将静态 SENSITIVE_TOOLS 集合替换为基于规则的 allow/ask/deny 引擎。
 * 规则按工具名 + 可选 subject 匹配，决策优先级：deny > ask > allow。
 */

export type Decision = 'allow' | 'ask' | 'deny'

export interface PermissionRule {
  /** 工具名称 */
  tool: string
  /** 可选 subject 模式（如命令文本），空表示匹配该工具的所有调用 */
  subject?: string
  /** 是否按字面匹配 subject（false=glob 通配） */
  literal?: boolean
}

export interface PermissionConfig {
  /** 允许列表（无需确认直接执行） */
  allow: PermissionRule[]
  /** 询问列表（需要用户确认） */
  ask: PermissionRule[]
  /** 拒绝列表（禁止执行） */
  deny: PermissionRule[]
  /** 默认决策：未匹配任何规则时的回退决策（默认 'ask'） */
  defaultDecision?: Decision
}

/** YOLO 模式下所有工具都 allow */
export const YOLO_CONFIG: PermissionConfig = {
  allow: [],
  ask: [],
  deny: [],
  defaultDecision: 'allow'
}

/** 编程模式默认权限配置 */
export const CODING_DEFAULT_CONFIG: PermissionConfig = {
  allow: [
    // 只读工具 — 始终允许
    { tool: 'file_read' },
    { tool: 'file_list' },
    { tool: 'file_search' },
    { tool: 'project_context' },
    { tool: 'project_index' },
    { tool: 'code_lint' },
    { tool: 'code_format' },
    { tool: 'dependency_check' },
    // 代码审查 — 只读分析（与 code_lint 同级）。此前未列入任何清单 → 静默回退
    { tool: 'code_review' },
    { tool: 'web_search' },
    { tool: 'web_fetch' },
    { tool: 'todo_write' },
    { tool: 'terminal_output' },
    { tool: 'terminal_kill' },
    { tool: 'create_tool' },
    { tool: 'knowledge' },
    { tool: 'virtual_desktop' },
    // 视觉分析 — 只读（读图片走视觉模型），与 file_read/web_fetch 同级；
    // 此前未列入任何 allow → 回退保守 ask，导致读图也要审批
    { tool: 'vision_analyze' },
    // Office 文档只读操作放行（set/add/remove/replace 写文件按 ask 处理）
    { tool: 'office_docs', subject: 'read' },
    { tool: 'office_docs', subject: 'get' },
    { tool: 'office_docs', subject: 'query' },
    { tool: 'office_docs', subject: 'view' },
    { tool: 'office_docs', subject: 'validate' },
    { tool: 'office_docs', subject: 'dump' },
    { tool: 'office_docs', subject: 'help' },
    { tool: 'office_docs', subject: 'info' },
    { tool: 'office_docs', subject: 'sheets' },
    { tool: 'office_docs', subject: 'convert' },
    // 语义 LSP / RepoMap / Worktree / PTC 编排（内部二次鉴权）/ WebMCP / 运行态浏览器与网络观测
    { tool: 'code_lsp' },
    { tool: 'repo_map' },
    { tool: 'git_worktree', subject: 'list' },
    { tool: 'ptc_exec' },
    { tool: 'webmcp_bridge' },
    { tool: 'browser_navigate' },
    { tool: 'browser_screenshot' },
    { tool: 'browser_click' },
    { tool: 'browser_type' },
    { tool: 'browser_get_content' },
    { tool: 'browser_network' },
    { tool: 'network_capture' },
    { tool: 'storage_inspect' },
    // 设计活体画布与真视觉验收
    { tool: 'canvas_artboard' },
    { tool: 'design_visual_verify' },
    { tool: 'design_color' },
    { tool: 'design_style' },
    { tool: 'design_template' },
    { tool: 'design_component' },
    // 办公文档解析与数据分析只读剖析
    { tool: 'doc_parse' },
    { tool: 'data_analyst', subject: 'inspect' },
    // 联网缓存/调研、记忆写入、技能调用 — 无外部副作用（写的是自有数据目录）。
    // 此前未列入 allow → 回退 ask；主机侧无人值守（fail-closed）下这些工具
    // 形同虚设，且白占上下文、诱导模型尝试后必然失败
    { tool: 'web_cache' },
    { tool: 'web_research' },
    { tool: 'memory_update' },
    { tool: 'skill_invoke' },
    // 技能录制与专家库 — 写自有数据目录/只读激活，与 skill_invoke 同级；
    // 此前未列入 → 静默回退（主机无人值守下形同虚设）
    { tool: 'skill_record' },
    { tool: 'agent_expert' },
    { tool: 'background_agent' },
    { tool: 'mcp_discover' },
    // Computer Use 只读观测动作自动放行（点击/输入/batch 在默认 ask 下确认，safe/yolo 放行）
    { tool: 'computer_use', subject: 'screenshot' },
    { tool: 'computer_use', subject: 'observe' },
    { tool: 'computer_use', subject: 'find_window' },
    { tool: 'computer_use', subject: 'read_text' },
    { tool: 'computer_use', subject: 'wait_for' },
    { tool: 'computer_use', subject: 'wait' },
    { tool: 'computer_use', subject: 'clipboard_read' },
    { tool: 'computer_use', subject: 'isolated_list' },
    { tool: 'computer_use', subject: 'isolated_capture' },
    { tool: 'computer_use', subject: 'isolated_ui_tree' },
    // 桌面 API 总线（host desktop-bus 专用工具，主应用内不存在）— 隔离桌面上的
    // 窗口/应用/键盘操作全量放行，是阶段 2「纯 API 零截图」自动化的前提；
    // 命令执行不在该工具内（走 terminal_exec 审批）
    { tool: 'desktop' },
    // 浏览器语义化 API（阶段 D1）— 只读/页面内操作放行；任意 JS（eval）在 ask
    { tool: 'browser', subject: 'navigate' },
    { tool: 'browser', subject: 'extract' },
    { tool: 'browser', subject: 'screenshot' },
    { tool: 'browser', subject: 'click' },
    { tool: 'browser', subject: 'type' },
    // WSL 隔离桌面 — 画面/交互类操作自动允许（exec/launch 在 ask 列表）
    { tool: 'wsl_desktop', subject: 'screenshot' },
    { tool: 'wsl_desktop', subject: 'click' },
    { tool: 'wsl_desktop', subject: 'double_click' },
    { tool: 'wsl_desktop', subject: 'mouse_move' },
    { tool: 'wsl_desktop', subject: 'drag' },
    { tool: 'wsl_desktop', subject: 'scroll' },
    { tool: 'wsl_desktop', subject: 'key_press' },
    { tool: 'wsl_desktop', subject: 'key_down' },
    { tool: 'wsl_desktop', subject: 'key_up' },
    { tool: 'wsl_desktop', subject: 'type' },
    { tool: 'wsl_desktop', subject: 'paste' },
    { tool: 'wsl_desktop', subject: 'batch' },
    { tool: 'wsl_desktop', subject: 'clipboard_read' },
    { tool: 'wsl_desktop', subject: 'window_list' },
    { tool: 'wsl_desktop', subject: 'window_op' },
    // 编程基础写操作 — 直接执行（有 checkpoint 回退保障）
    { tool: 'file_write' },
    { tool: 'file_edit' },
    { tool: 'multi_edit' },
    { tool: 'move_file' },
  ],
  ask: [
    // 需要确认的操作
    { tool: 'terminal_exec' },
    { tool: 'git_operations' },
    { tool: 'code_execute' },
    { tool: 'file_delete' },
    // Office 文档替换会原地改写文件 — 与 file_edit 同级审批
    { tool: 'office_docs', subject: 'replace' },
    // 浏览器任意 JS — 等同 code_execute 审批级别（阶段 D1）
    { tool: 'browser', subject: 'eval' },
    // WSL 桌面内执行命令/启动应用 — 等同 terminal_exec 审批级别
    { tool: 'wsl_desktop', subject: 'exec' },
    { tool: 'wsl_desktop', subject: 'launch' },
    // 改分辨率会重启桌面、关闭所有窗口 — 按不可逆操作对待
    { tool: 'wsl_desktop', subject: 'set_resolution' },
  ],
  deny: [
    // 禁止的操作（编程模式不需要）
    { tool: 'act_ui' },
    { tool: 'network_replay' },
    { tool: 'browser_execute_js' },
  ]
}

/**
 * Safe 模式权限配置 — 读操作和常规写操作自动执行，仅拦截系统级危险操作
 * 用于 autoModeLevel === 'safe'：
 *   - allow（defaultDecision）：大部分工具自动执行
 *   - ask：不可逆操作（file_delete）需用户确认
 *   - deny：系统级危险操作禁止执行
 */
export const SAFE_CONFIG: PermissionConfig = {
  allow: [],
  ask: [
    { tool: 'file_delete' },
    // Office 文档替换会原地改写文件 — 与 file_edit 同级审批
    { tool: 'office_docs', subject: 'replace' },
    // WSL 桌面内执行命令/启动应用 — 等同 terminal_exec 审批级别（画面/交互类走默认放行）
    { tool: 'wsl_desktop', subject: 'exec' },
    { tool: 'wsl_desktop', subject: 'launch' },
    // 改分辨率会重启桌面、关闭所有窗口 — 按不可逆操作对待（与 coding/office 同级）
    { tool: 'wsl_desktop', subject: 'set_resolution' },
  ],
  deny: [
    { tool: 'act_ui' },
    { tool: 'network_replay' },
    { tool: 'browser_execute_js' },
  ],
  defaultDecision: 'allow'
}

/** 办公模式默认权限配置 */
export const OFFICE_DEFAULT_CONFIG: PermissionConfig = {
  allow: [
    { tool: 'web_search' },
    { tool: 'web_fetch' },
    { tool: 'web_cache' },
    { tool: 'web_research' },
    // 记忆写入与技能调用 — 无外部副作用（与主机无人值守场景一致的理由）
    { tool: 'memory_update' },
    { tool: 'skill_invoke' },
    // 技能录制与专家库 — 与 skill_invoke 同级（写自有数据目录/只读激活）
    { tool: 'skill_record' },
    { tool: 'agent_expert' },
    { tool: 'background_agent' },
    { tool: 'mcp_discover' },
    // Computer Use 只读观测动作自动放行（点击/输入/batch 在默认 ask 下确认，safe/yolo 放行）
    { tool: 'computer_use', subject: 'screenshot' },
    { tool: 'computer_use', subject: 'observe' },
    { tool: 'computer_use', subject: 'find_window' },
    { tool: 'computer_use', subject: 'read_text' },
    { tool: 'computer_use', subject: 'wait_for' },
    { tool: 'computer_use', subject: 'wait' },
    { tool: 'computer_use', subject: 'clipboard_read' },
    { tool: 'computer_use', subject: 'isolated_list' },
    { tool: 'computer_use', subject: 'isolated_capture' },
    { tool: 'computer_use', subject: 'isolated_ui_tree' },
    // 代码审查 — 只读分析（office 模式清单含此工具，此前静默回退 ask）
    { tool: 'code_review' },
    { tool: 'file_read' },
    { tool: 'file_list' },
    { tool: 'file_search' },
    { tool: 'todo_write' },
    { tool: 'terminal_output' },
    { tool: 'terminal_kill' },
    { tool: 'create_tool' },
    { tool: 'knowledge' },
    { tool: 'virtual_desktop' },
    // 视觉分析 — 只读（读图片走视觉模型），与 file_read/web_fetch 同级；
    // 此前未列入任何 allow → 回退保守 ask，导致读图也要审批
    { tool: 'vision_analyze' },
    // Office 文档只读操作放行（写操作按 ask 处理）
    { tool: 'office_docs', subject: 'read' },
    { tool: 'office_docs', subject: 'get' },
    { tool: 'office_docs', subject: 'query' },
    { tool: 'office_docs', subject: 'view' },
    { tool: 'office_docs', subject: 'validate' },
    { tool: 'office_docs', subject: 'dump' },
    { tool: 'office_docs', subject: 'help' },
    { tool: 'office_docs', subject: 'info' },
    { tool: 'office_docs', subject: 'sheets' },
    { tool: 'office_docs', subject: 'convert' },
    // 浏览器观测与交互 + WebMCP 原生协议 + PTC 编排（内部二次鉴权）
    { tool: 'browser_navigate' },
    { tool: 'browser_screenshot' },
    { tool: 'browser_click' },
    { tool: 'browser_type' },
    { tool: 'browser_get_content' },
    { tool: 'webmcp_bridge' },
    { tool: 'ptc_exec' },
    // 设计活体画布与真视觉验收
    { tool: 'canvas_artboard' },
    { tool: 'design_visual_verify' },
    { tool: 'design_color' },
    { tool: 'design_style' },
    { tool: 'design_template' },
    { tool: 'design_component' },
    // 办公文档解析与数据分析只读剖析
    { tool: 'doc_parse' },
    { tool: 'data_analyst', subject: 'inspect' },
    // 浏览器语义化 API（阶段 D1）— 与 coding 同级
    { tool: 'browser', subject: 'navigate' },
    { tool: 'browser', subject: 'extract' },
    { tool: 'browser', subject: 'screenshot' },
    { tool: 'browser', subject: 'click' },
    { tool: 'browser', subject: 'type' },
    // 桌面 API 总线（host desktop-bus 专用工具，主应用内不存在）— 隔离桌面上的
    // 窗口/应用/键盘操作全量放行，是阶段 2「纯 API 零截图」自动化的前提；
    // 命令执行不在该工具内（走 terminal_exec 审批）
    { tool: 'desktop' },
    // WSL 隔离桌面 — 画面/交互类操作自动允许（exec/launch 在 ask 列表）
    { tool: 'wsl_desktop', subject: 'screenshot' },
    { tool: 'wsl_desktop', subject: 'click' },
    { tool: 'wsl_desktop', subject: 'double_click' },
    { tool: 'wsl_desktop', subject: 'mouse_move' },
    { tool: 'wsl_desktop', subject: 'drag' },
    { tool: 'wsl_desktop', subject: 'scroll' },
    { tool: 'wsl_desktop', subject: 'key_press' },
    { tool: 'wsl_desktop', subject: 'key_down' },
    { tool: 'wsl_desktop', subject: 'key_up' },
    { tool: 'wsl_desktop', subject: 'type' },
    { tool: 'wsl_desktop', subject: 'paste' },
    { tool: 'wsl_desktop', subject: 'batch' },
    { tool: 'wsl_desktop', subject: 'clipboard_read' },
    { tool: 'wsl_desktop', subject: 'window_list' },
    { tool: 'wsl_desktop', subject: 'window_op' },
    { tool: 'theme_design' },
  ],
  ask: [
    { tool: 'terminal_exec' },
    { tool: 'git_operations' },
    { tool: 'file_write' },
    { tool: 'file_edit' },
    { tool: 'multi_edit' },
    { tool: 'file_delete' },
    { tool: 'move_file' },
    { tool: 'code_execute' },
    { tool: 'browser', subject: 'eval' },
    { tool: 'code_format' },
    { tool: 'dependency_check' },
    { tool: 'browser_execute_js' },
    { tool: 'network_replay' },
    // WSL 桌面内执行命令/启动应用 — 等同 terminal_exec 审批级别
    { tool: 'wsl_desktop', subject: 'exec' },
    { tool: 'wsl_desktop', subject: 'launch' },
    // 改分辨率会重启桌面、关闭所有窗口 — 按不可逆操作对待
    { tool: 'wsl_desktop', subject: 'set_resolution' },
  ],
  deny: []
}

/**
 * glob 匹配 — 简化版：支持 * 通配符
 */
function matchGlob(pattern: string, text: string): boolean {
  if (!pattern) return true
  // 将 glob 转为正则
  const regexStr = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.')
  return new RegExp(`^${regexStr}$`, 'i').test(text)
}

/**
 * 匹配单条规则
 */
function matchRule(rule: PermissionRule, toolName: string, subject: string): boolean {
  if (rule.tool !== toolName) return false
  if (!rule.subject) return true
  if (rule.literal) {
    return rule.subject === subject
  }
  return matchGlob(rule.subject, subject)
}

/**
 * 在规则列表中查找匹配
 */
function findMatch(rules: PermissionRule[], toolName: string, subject: string): boolean {
  return rules.some(r => matchRule(r, toolName, subject))
}

/**
 * Evaluate — 评估工具调用的权限决策
 * 优先级：deny > ask > allow > 默认 ask
 */
export function evaluate(
  config: PermissionConfig,
  toolName: string,
  subject: string
): Decision {
  // deny 优先级最高
  if (findMatch(config.deny, toolName, subject)) {
    return 'deny'
  }
  // ask 次之
  if (findMatch(config.ask, toolName, subject)) {
    return 'ask'
  }
  // allow
  if (findMatch(config.allow, toolName, subject)) {
    return 'allow'
  }
  // 默认：根据配置的 defaultDecision 回退（未配置则保守询问）
  return config.defaultDecision ?? 'ask'
}

/**
 * 从工具调用参数中提取 subject（用于更细粒度的权限匹配）
 * 例如 terminal_exec 的 subject 是命令文本
 */
export function extractSubject(toolName: string, args: Record<string, unknown>): string {
  switch (toolName) {
    case 'terminal_exec':
      return (args.command as string) || ''
    case 'terminal_output':
    case 'terminal_kill':
      return (args.jobId as string) || ''
    case 'git_operations':
      return (args.action as string) || ''
    case 'wsl_desktop':
    case 'computer_use':
    case 'desktop':
      return (args.action as string) || ''
    case 'office_docs':
    case 'git_worktree':
    case 'data_analyst':
      // 按 action 分级放行/审批
      return (args.action as string) || ''
    case 'browser':
      // 语义化动作分级：navigate/extract/screenshot/click/type 放行、eval 审批
      return (args.action as string) || ''
    case 'file_delete':
      return (args.filePath as string) || ''
    default:
      return ''
  }
}

/**
 * 根据模式获取默认权限配置
 */
export function getConfigForMode(mode: string): PermissionConfig {
  switch (mode) {
    case 'coding':
      return CODING_DEFAULT_CONFIG
    case 'office':
      return OFFICE_DEFAULT_CONFIG
    case 'design':
      return OFFICE_DEFAULT_CONFIG // 设计模式与办公模式共用
    default:
      return CODING_DEFAULT_CONFIG
  }
}
