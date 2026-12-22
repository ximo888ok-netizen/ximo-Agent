// ── 工具元数据与摘要 ────────────────────────────────────────────────────
// 工具名标签映射、只读/Shell 工具判断、工具结果摘要提取。
// 从 transcriptAdapter 拆出：纯常量映射 + 无状态函数。

// 工具名 → 中文标签
const TOOL_LABELS: Record<string, string> = {
  web_search: '联网搜索', web_fetch: '网页抓取', web_research: '深度研究', web_cache: '网页缓存',
  file_read: '读取文件', file_write: '写入文件', file_list: '列出文件',
  file_search: '搜索文件', file_edit: '编辑文件', file_delete: '删除文件',
  multi_edit: '批量编辑', move_file: '移动文件', terminal_exec: '执行命令',
  terminal_output: '查看后台输出', terminal_kill: '停止后台进程',
  git_operations: 'Git 操作', code_execute: '运行代码', code_lint: '代码检查',
  code_format: '代码格式化', code_review: '代码审查', dependency_check: '依赖检查',
  project_context: '项目扫描', project_index: '项目索引', ui_generate: 'UI 生成',
  browser_navigate: '浏览器导航', browser_screenshot: '浏览器截图',
  browser_click: '页面点击', browser_type: '页面输入', browser_get_content: '提取内容',
  browser_execute_js: '执行脚本', browser_network_monitor: '网络监控',
  computer_use: '电脑操控', wsl_desktop: '隔离桌面', desktop: '远程桌面',
  virtual_desktop: '虚拟桌面', office_docs: '办公文档', vision_analyze: '视觉分析',
  knowledge: '知识库', memory_update: '长期记忆', mcp_discover: 'MCP 工具发现',
  agent_expert: '专家协作', background_agent: '后台 Agent', plan_spec: '规划方案',
  create_tool: '动态工具',
  screen_capture: '截屏', find_roots: '查找窗口', observe_ui: '观察 UI',
  search_ui: '搜索 UI', act_ui: '操作 UI', read_text: '读取文本',
  wait_for: '等待界面', network_capture: '抓包', network_replay: '请求重放',
  storage_inspect: '存储检查', js_hook: 'JS Hook', api_extract: 'API 提取',
  skill_record: '录制技能', skill_invoke: '调用技能',
  design_preview: '设计预览', design_critique: '设计审查',
  design_audit: '质量审计', design_a11y: '无障碍检查', design_color: '颜色分析',
}

const ACTION_LABELS: Record<string, string> = {
  screenshot: '截屏', observe: '识别界面', find_window: '查找窗口',
  click_element: '点击元素', set_text: '填入文本', read_text: '读取文本',
  mouse_click: '点击', mouse_move: '移动光标', mouse_drag: '拖拽', mouse_scroll: '滚动',
  key_press: '按键', key_type: '输入', wait: '等待', batch: '连招',
  isolated_list: '扫描软件', isolated_attach: '隔离接管', isolated_capture: '后台截屏',
  isolated_click: '后台点击', isolated_type: '后台输入', isolated_key: '后台按键',
  isolated_scroll: '后台滚动', isolated_ui_tree: 'UIA 控件树', isolated_ui_act: 'UIA 静默操作',
  isolated_release: '归还窗口',
  click: '点击', double_click: '双击', drag: '拖拽', scroll: '滚动', paste: '粘贴',
  launch: '启动应用', exec: '执行命令', window_list: '窗口列表', window_op: '窗口操作',
  'window.list': '窗口列表', 'window.op': '窗口操作', 'app.launch': '启动应用',
  'app.available': '可用应用', 'screen.snapshot': '截屏', 'clipboard.read': '读剪贴板',
  'clipboard.write': '写剪贴板', 'mouse.click': '点击', 'mouse.double_click': '双击',
  'mouse.drag': '拖拽', 'mouse.scroll': '滚动', 'mouse.move': '移动',
}

export function toolLabel(name: string): string {
  return TOOL_LABELS[name] || name
}

// 只读工具判断
const READ_ONLY_TOOLS = new Set([
  'file_read', 'file_list', 'file_search', 'web_fetch', 'web_search',
  'web_research', 'web_cache', 'project_context', 'project_index', 'code_index',
  'knowledge', 'mcp_discover', 'vision_analyze', 'screen_capture',
  'browser_screenshot', 'browser_get_content', 'observe_ui', 'search_ui',
  'read_text', 'code_lint', 'dependency_check', 'terminal_output', 'design_preview',
  'design_critique', 'design_audit', 'design_a11y', 'design_color',
])

export function isReadOnlyTool(name: string): boolean {
  return READ_ONLY_TOOLS.has(name)
}

export function isShellTool(name: string): boolean {
  return name === 'terminal_exec' || name === 'terminal_output' || name === 'terminal_kill' || name === 'bash' || name === 'bash_output'
}

const STATIC_TOOL_LABELS: Record<string, string> = {
  project_context: '项目上下文',
  project_index: '项目语义索引',
  file_list: '目录列表',
}

function isLabelLike(line: string): boolean {
  const t = line.trim()
  if (!t || t.length > 40) return false
  if (/^[#>*\-+`|\d]/.test(t)) return false
  if (/[：:]\s*\S{10,}/.test(t)) return false
  return true
}

function summarizeActionTool(parsed: Record<string, unknown>): string {
  const action = typeof parsed.action === 'string' ? parsed.action : ''
  if (!action) return ''
  const label = ACTION_LABELS[action] || action
  if (action === 'batch' && Array.isArray(parsed.steps)) {
    return `${label} · ${parsed.steps.length} 步`
  }
  if (typeof parsed.window === 'string' && parsed.window.trim()) {
    return `${label} · ${parsed.window.trim().slice(0, 24)}`
  }
  if (typeof parsed.app === 'string' && parsed.app.trim()) {
    return `${label} · ${parsed.app.trim()}`
  }
  if (typeof parsed.command === 'string' && parsed.command.trim()) {
    return `$ ${parsed.command.trim().slice(0, 48)}`
  }
  if (typeof parsed.x === 'number' && typeof parsed.y === 'number' && (action.includes('click') || action.includes('move'))) {
    return `${label} (${Math.round(parsed.x)}, ${Math.round(parsed.y)})`
  }
  if (typeof parsed.ref === 'string' && parsed.ref.trim()) {
    return `${label} · ${parsed.ref.trim().slice(0, 24)}`
  }
  return label
}

/** 清理终端命令里的样板包装前缀（PowerShell / cmd 参数壳），只留核心可读意图 */
export function cleanShellSummary(rawCmd: string): string {
  let s = rawCmd.replace(/\s+/g, ' ').trim()
  if (!s) return ''
  // 剥离 powershell -NoProfile -ExecutionPolicy Bypass -Command "..."
  s = s.replace(
    /^(?:pwsh|powershell(?:\.exe)?)\s+(?:(?:-(?:NoProfile|NonInteractive|ExecutionPolicy\s+\S+|WindowStyle\s+\S+|EncodedCommand))\s+)*(?:-Command|-c)\s+/i,
    '',
  )
  // 剥离 cmd /c "..." 与 bash -c "..."
  s = s.replace(/^cmd(?:\.exe)?\s+\/c\s+/i, '')
  s = s.replace(/^(?:git-)?bash(?:\.exe)?\s+(?:--?\S+\s+)*-c\s+/i, '')
  // 剥离外层对称引号
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    s = s.slice(1, -1).trim()
  }
  return s.length > 56 ? `${s.slice(0, 55)}…` : s
}

/** 从 ToolCall 参数 / ToolResult 提取结构化单行摘要 */
export function summarizeToolResult(name: string, args: string, output?: string): string {
  try {
    const parsed = JSON.parse(args) as Record<string, unknown>
    if (typeof parsed.query === 'string' && parsed.query) return `"${parsed.query}"`
    if (typeof parsed.question === 'string' && parsed.question) return `"${parsed.question}"`
    if (typeof parsed.path === 'string' && parsed.path) {
      return parsed.path.split(/[/\\]/).pop() || parsed.path
    }
    if (typeof parsed.filePath === 'string' && parsed.filePath) {
      return parsed.filePath.split(/[/\\]/).pop() || parsed.filePath
    }
    if (typeof parsed.command === 'string' && parsed.command) {
      return cleanShellSummary(parsed.command)
    }
    if (typeof parsed.jobId === 'string' && parsed.jobId) {
      return parsed.jobId
    }
    if (typeof parsed.url === 'string' && parsed.url) return parsed.url
    if (typeof parsed.action === 'string' && parsed.action) {
      const actSum = summarizeActionTool(parsed)
      if (actSum) return actSum
    }
    if (typeof parsed.skillName === 'string' && parsed.skillName) return parsed.skillName
    if (typeof parsed.expert === 'string' && parsed.expert) return parsed.expert
  } catch { /* ignore */ }
  const fixed = STATIC_TOOL_LABELS[name]
  if (fixed) return fixed
  if (output) {
    const firstLine = output.split('\n')[0]?.slice(0, 80) ?? ''
    if (isLabelLike(firstLine)) return firstLine
  }
  return ''
}
