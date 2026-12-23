# Ximo-Agent

> **DeepSeek-V4.1 驱动的全能 AI Agent 桌面工作台** · `v1.5.4`  
> 办公 / 编程 / 设计 三模式 · DeepSeek-V4.1-Flash-1214 / V4-Pro 能力分工路由 · Swarm v3 多 Agent 集群 · PTC 代码编排 · WebMCP · 自进化记忆 · 持续模式 · 独立应用隔离舱 · 四层记忆湖 · MCP 2.0  
> 基于 Electron 33 + React 18 + TypeScript

---

## 目录

- [v1.5.0 更新亮点](#v150-更新亮点)
- [界面预览](#界面预览)
- [安装](#安装)
- [快速开始](#快速开始)
- [三模式工作台](#三模式工作台)
- [Agent 系统与定时任务](#agent-系统与定时任务)
- [核心功能](#核心功能)
- [工具系统详解](#工具系统详解)
- [AI 引擎与上下文管理](#ai-引擎与上下文管理)
- [技能系统](#技能系统)
- [AI 专家库](#ai-专家库)
- [知识库与记忆](#知识库与记忆)
- [设计系统](#设计系统)
- [个性化定制](#个性化定制)
- [MCP 协议支持](#mcp-协议支持)
- [Checkpoint 系统](#checkpoint-系统)
- [权限与安全](#权限与安全)
- [GPU 硬件加速](#gpu-硬件加速)
- [更新机制](#更新机制)
- [更新日志](#更新日志)
- [技术栈](#技术栈)
- [目录结构](#目录结构)
- [开发命令](#开发命令)
- [扩展点](#扩展点)
- [配置与约定](#配置与约定)

---

## v1.5.0 更新亮点

> 本版本围绕「更强的模型适配、更安全的电脑操控、更扎实的底层稳定性、更精致的界面」四条主线全面升级（相较 v1.3.2）。

### 模型与 Agent 引擎

- **DeepSeek-V4.1-Flash-1214 深度适配**：原生并行工具调用 + 原生多模态实时画面帧 + 长程 Computer Use；`ComputerUseGuard` 防止长程操控停滞死循环。
- **冲突安全并行调度**：同轮并发工具调用按泳道调度——只读工具完全并行，GUI / 浏览器进入 `gui` 串行泳道，Git 走 `git` 泳道，终端按 `cwd` 分组，文件写入按路径分组，防止竞态丢改。
- **自适应思考强度**：按任务难度与操控阶段逐轮调节推理强度，并同步调节虚拟光标移动速度；设置中可关闭。
- **持续模式（Persistent Mode）**：自治预算拉长至 80 轮 × 16 批续跑；模型准备收尾时自动触发「质疑 → 实测验证 → 修复」自主复核闭环（最多 4 轮），验证通过后才休眠，仍严格遵守当前沙箱与审批策略。
- **智能路由与容灾**：涉密关键词自动路由至本地端侧模型；深度架构/规划任务升档 V4 Pro，桌面/巡检类任务下沉 V4.1-Flash；429/5xx/超时触发 60s 熔断并自动切换已配置的备胎服务商。
- **第三方 API 兼容增强**：兼容 `reasoning` 字段、末尾独立 `usage` 帧；服务商缺失 usage 时本地估算兜底（标注 `estimated`）；不支持 `stream_options` / `reasoning_effort` 的中转站自动降级重试；首字 90s / 流式 60s 空闲看门狗。

### 电脑操控

- **全屏泛光与独立虚拟光标 Overlay**：操控电脑时屏幕四边呈现泛光、独立虚拟光标带点击波纹与动作胶囊，窗口点击穿透且被截屏排除，不干扰模型看图。
- **独立应用隔离舱（App Isolation）**：将微信、千牛、WPS、钉钉、飞书等国产 Windows 软件单独接管到后台（`PrintWindow` 截图 + `PostMessage` / UIA 后台投递），**不抢屏幕、不移动物理鼠标、不切走前台窗口**；`computer_use` 新增 `isolated_*` 系列动作，应用退出时自动归还窗口。
- **电脑历史记录**：可选的屏幕活动时间线（仅窗口标题与文本大纲，不截图），内置密码管理器/无痕窗口隐私红线，支持包含/排除应用与域名规则，近期活动可注入对话上下文。
- **WSL 桌面协议收敛**：WSL 隔离桌面统一走 agent-hostd DesktopBus 持久化 WebSocket 协议，未部署时诚实降级回 CLI。

### 记忆、知识与技能

- **四层记忆湖（Memory Lake）**：identity / preferences / context / lessons 四层治理，语义冲突自动合并、时间衰减 + 命中频次加权召回。
- **混合检索（Hybrid RAG）**：BM25 × 端侧 256 维语义向量 RRF 融合，零外发；支持把本地目录**只读挂载**为知识来源并按 mtime 增量索引。
- **MCP 2.0**：Streamable HTTP 传输（自动维护 `Mcp-Session-Id`、兼容 SSE 响应）、Resources / Prompts、工具超阈值时的渐进式发现（`mcp_discover`）。
- **混合自愈技能**：录制会话可编译为「API 直调 → 参数化 DOM 回放 → V4.1-Flash 视觉自愈」三级降级执行的 `SKILL.md`。

### 界面与体验

- **110+ 模型品牌 Logo**：基于 `@lobehub/icons-static-svg` 本地打包，按模型 ID（兼容 OpenRouter / 硅基流动 / OneAPI 等带组织前缀的命名）智能识别品牌，未知模型回退到服务商 Logo；单色图标自动适配深色主题。覆盖模型选择器、标题栏、欢迎页、对话署名与设置页。
- **统一浮层画布**：左侧栏 / 主对话 / 右侧栏统一为同一套柔和悬浮画布，去除 3D 浮雕渐变；输入框工具栏单行基线对齐，下拉面板内置与第三方模型统一双行卡片。
- **对话事件流修复**：修复推理内容重复渲染、重复 `toolCallId` 双行渲染与工具卡片卡在「执行中」。

### 稳定性与安全（全功能深度审查）

- **终端**：解析 PowerShell / `taskkill` 绝对路径并在启动前校验 `cwd`（修复 `spawn powershell.exe ENOENT`）；放行安全只读 PowerShell cmdlet，并加固破坏性命令拦截。
- **文件工具**：修复 `file_list` glob 返回 `[object Object]`、目录不存在静默成功；兼容 GBK 等多编码读取与 CRLF 编辑；`multi_edit` / `move_file` / `file_delete` 补齐写入白名单校验。
- **网络与安全**：`web_fetch` 重定向后二次 SSRF 校验与 25s 超时；修复 `fd.io` 等合法域名被 IPv6 规则误杀；Windows 路径大小写写保护。
- **持久化**：设置与会话改为原子写入（临时文件 + rename，含 Windows 文件锁重试）；退出前同步落盘并归还隔离窗口、释放 MCP 子进程。
- **知识库**：修复 Orama 更新后丢失文档 ID 导致的幽灵文档，修复并发初始化竞态。
- **Host 守护进程**：修复 worker 退出后 IPC 写入异常、画面流断连泄漏。

---

## 界面预览

### 办公模式 · 浅色主题

![办公模式浅色主题：三模式顶栏、左侧任务与能力入口、悬浮输入框与快捷卡片](docs/images/office-light.png)

顶部 `Work / +Code / Design` 三模式一键切换（`Ctrl+1/2/3`）；左侧栏包含新建任务、能力入口（记忆、知识库、MCP、技能、Agent、电脑操控）与「办公模式·任务」列表；输入框集成附件、@提及、提示词增强、选项、自动审批、模型选择与持续模式开关，下方提供「Agent 隔离桌面 / 深度联网调研 / 技能与操作录制」三个快捷入口。

### 持续模式 · 推理档位

![办公模式浅色主题：持续模式浮层，支持关闭 / 低 / 中 / 高 / 超高 / 持续六档](docs/images/office-light-persistent.png)

点击输入框右侧的「持续」开关打开推理档位浮层，支持 **关闭 / 低 / 中 / 高 / 超高 / 持续** 六档切换；持续模式提供自主验证闭环，适合需要长程自治与多轮自我校验的任务。

### 办公模式 · 深色主题

![办公模式深色主题：暗色界面与统一悬浮画布](docs/images/office-dark.png)

同一套界面在深色模式下自动切换为暗色主题，支持导入任意图片/视频作为全局背景，配合可调的不透明度、模糊半径与缩放模式；主题变量、强调色、圆角、阴影、动效均可在设置面板的主题编辑器中实时调整，无需重启。

### 模型选择器

![办公模式深色主题：模型选择浮层，按服务商分组展示内置 DeepSeek 与自定义服务商模型](docs/images/office-dark-models.png)

模型选择浮层按服务商分组展示：内置 DeepSeek 提供 **DeepSeek V4 Pro**（旗舰版 · 深度推理 · 1M 上下文）与 **DeepSeek Flash**（V4.1-1214 · 并行工具 · Computer Use）；自定义服务商（图中为 `111`）展示其拉取的模型列表，并统一显示品牌 Logo、描述与上下文信息。

---

## 安装

预构建安装包可从以下渠道下载，双击运行后按向导完成安装：

- [GitHub Releases](https://github.com/ximo888ok-netizen/ximo-Agent/releases)
- [Gitee Releases](https://gitee.com/ximo666ge/ximo-Agent/releases)

**系统要求：** Windows x64（macOS / Linux 支持有限）

---

## 快速开始

1. 启动应用后，进入**设置**（`Ctrl+,`）配置 API Key
2. 默认连接 DeepSeek API，内置 `deepseek-v4-pro` 与 `deepseek-flash`（V4.1-1214，原生多模态 / 并行工具 / Computer Use）两种模型；也可在设置 → API 添加任意 OpenAI 兼容第三方服务商（OpenRouter / 硅基流动 / 火山 / 百炼 / Ollama 等），并自动拉取模型列表与品牌 Logo
3. 使用 `Ctrl+1`（办公）、`Ctrl+2`（编程）、`Ctrl+3`（设计）切换模式
4. 在底部输入框输入需求，Agent 自动调用工具完成任务

---

## 三模式工作台

### 办公模式（Office）
面向文档处理、信息搜集、会议纪要等场景。
- **联网搜索**：多引擎搜索（Bing/Baidu/DuckDuckGo）+ 网页抓取 + 缓存 + 官方原生深度搜索
- **浏览器自动化**：Playwright 驱动的完整浏览器操控 + WebBridge/WebMCP 本机登录态接管
- **PTC 代码编排**：`ptc_exec` 在本地沙箱中用一段异步脚本批量编排工具调用
- **桌面操控**：原生 Rust 桌面引擎 + Win32 常驻 Worker + pi-computer-use 桥接
- **Office 文档**：OfficeCLI 驱动的 Word/Excel/PowerPoint 读改（`office_docs`）+ 本地 Python 数据分析图表（`data_analyst`）+ 多文档/PDF 解析（`doc_parse`）
- **虚拟桌面**：`virtual_desktop` 按 Windows 虚拟桌面分组管理窗口，Agent 可在独立桌面空间中工作，不打扰用户当前桌面
- **Agent 桌面**：`wsl_desktop` 在 WSL + Xvfb 的隔离 Linux 桌面中操作，画面实时投射到右侧面板
- **技能录制**：rrweb 录制操作序列，沉淀为可复用技能
- **网络抓包**：API 抽取、JS Hook、Storage 检查

### 编程模式（Coding）
面向代码开发、调试、重构等任务。
- **文件系统**：完整的文件 CRUD + 搜索 + 批量编辑
- **代码质量**：编译级 LSP 诊断（`code_lsp`）、仓库骨架图（`repo_map`）、Lint、格式化、依赖检查、项目索引
- **终端**：双轨智能 Shell（POSIX / PowerShell）、后台进程管理、环境变量净化与高危命令拦截
- **Git 操作**：状态查看、差异对比、提交、分支管理 + `git_worktree` 并行隔离沙箱
- **浏览器 / 网络**：运行态浏览器自动化、WebMCP 原生网页协议、网络抓包与存储检查
- **PTC 代码编排**：`ptc_exec` 单轮批量执行多工具循环与并发扇出
- **Checkpoint 系统**：文件修改自动创建快照，支持按轮次回滚
- **Plan/Spec 工作流**：`/plan` 提问规划，`/spec` 需求规范审核
- **语义索引**：扫描源码导出符号，支持按符号名搜索定位

### 设计模式（Design）
面向 UI 设计、原型生成、设计审查等场景。
- **UI 生成**：AI 驱动的 React + Tailwind CSS 组件生成
- **活体多画板**：`canvas_artboard` 输出 HTML/React 画板并在右栏活体画布中实时渲染
- **真视觉自愈**：`design_visual_verify` 用 Playwright 双视口真实渲染 + DOM/WCAG 审计 + 截图回灌原生视觉模型
- **130+ 设计系统**：Apple、Stripe、Notion、OpenAI 等品牌设计 token
- **4 套设计模板**：网页原型、仪表盘、移动端 App、SaaS 着陆页
- **139 个 UI 动效组件**：交互组件、动画效果、背景特效、文字动画
- **主题设计**：`theme_design` 一键应用品牌主题到应用外观
- **颜色系统分析**：色阶、对比度、语义色映射、暗色适配
- **自由画布**：拖拽式组件布局

---

## Agent 系统与定时任务

除交互式会话外，应用支持**后台自主 Agent**：把可复用的工作定义成「Agent」，由计划或事件自动触发执行。

### Agent 定义与实例

- **定义库**：每个 Agent 是一份可复用的角色配置（名称、系统提示词、可用工具集、模型与推理档位），并带两个独立开关：
  - `useDesktop` — 是否在 Agent 桌面（WSL 隔离环境）中执行
  - `autoApprove` — 是否免逐条确认（仍受权限引擎的 deny 规则约束）
- **实例执行**：复用主链路的工具调用循环（无头模式），并发上限 3；使用桌面的实例进入**互斥队列**，避免争抢同一桌面
- **结果回流**：执行结果写回会话记录并弹出系统通知，侧边栏「Agent 系统」入口以徽标显示 *运行中实例数 / 未读完成数*（15 秒轮询 + 事件推送），打开面板即计为已读
- **Webhook 触发**：内置 HTTP 服务（默认 `17888` 端口）接收外部事件派活，便于与 CI、消息机器人等外部系统串联

### 定时调度

`ScheduleStore` 支持三种计划：**固定间隔**（interval）、**每日**（daily）、**每周**（weekly）。

- 主进程 30 秒 tick 扫描到期任务，到点直接派发对应 Agent 实例
- **错过补跑**：应用关闭期间错过的计划会在启动后补执行一次
- 支持全局暂停/恢复，单条计划可独立启停

### 对话交接（/handoff）

在会话中输入 `/handoff`，可把当前对话上下文打包成任务，交给后台 Agent 实例继续处理——适合「先聊清楚要求，再让它在后台跑完」的场景。

### 主动分担（AssistWatcher）

默认**关闭**的可选感知器。开启后每 10 分钟采集一次窗口标题与画面文本大纲（**不截图、不落盘**），由模型判断是否存在可分担的工作，命中后弹出提案对话框征求同意，用户确认才派发执行。采用 fail-closed 设计（判定异常即不提案），并对相同提案做 30 分钟签名去重，避免重复打扰。

---

## 核心功能

### Agent Loop（工具调用循环）
自实现的 Agent 工具调用循环，参考 Reasonix 设计：
- **思考 → 工具调用 → 观察 → 思考 → ... → 最终回答**
- 支持最多 30 轮连续工具调用（可配置）
- 每轮可并行调用多个工具
- 支持 `off` / `low` / `high` / `max` / `ultra` 五档推理强度（界面标尺显示为 **关闭 / 低 / 中 / 高 / 超高**，可拖动切换）
- `ultra`（超高）模式下启用独立监督 Agent 审查输出质量
- **规划阶段**：复杂任务先跑一次规划（`planning-phase.ts` 分析需求、筛选工具），再进入主循环

### 上下文管理
- **A1 字节稳定前缀**：消息列表只追加不重排，保证 DeepSeek prompt 缓存命中
- **A2 reasoning_content 空 key**：thinking 模式下 tool_calls turn 保持缓存兼容
- **A4 工具 schema 字典序归一化**：保持 tools JSON 字节稳定
- **B1/B2 四档压缩**：50% soft → 60% snip → 80% compact → 90% force
- **Stuck 保护**：连续 2 次压缩后暂停，让前缀增长恢复命中率
- **D1 会话聚合计数器**：压缩不重置累计 token 统计
- **D2 PrefixShape 哈希诊断**：缓存命中检测

### 模式记忆
跨会话学习能力，独立于每个模式：
- 记录用户习惯、踩过的坑、工具语法要点
- 从 system prompt 拆出为独立消息层，避免记忆更新破坏缓存前缀
- 支持定期精简（合并重复、删除过时），保持 30 行以内

### 知识库
基于 Orama（BM25 全文检索）的持久化知识库，按模式隔离：
- 添加 / 搜索 / 分页浏览 / 更新 / 删除知识条目
- 支持标签（tags）分类与来源标记
- 存储于 `userData/ximo-agent/knowledge/<mode>/entries.json`

### Checkpoint 系统
会话级文件编辑检查点：
- 每次用户发消息时开启新轮次（turn）
- 写工具（file_edit/file_write/multi_edit/move_file）修改前自动快照
- 支持回滚到指定轮次的所有文件状态
- 快照存储在系统临时目录，不污染用户项目

### 流式聊天
- 实时流式输出思考和回复内容
- 多轮工作步骤分段展示（thinking → calling → done）
- **专家工作卡片**：专家团编排时，每位子 Agent 的工作过程（工具调用 → 结果 → 最终产出）以卡片形式实时可视化，可展开查看细节
- Token 用量实时统计（total / prompt / cache_hit / cache_miss / context）
- API 连接断开自动重试（最多 3 次）

### 快捷键
| 快捷键 | 功能 |
|--------|------|
| `Ctrl+N` | 新建对话 |
| `Ctrl+1` | 办公模式 |
| `Ctrl+2` | 编程模式 |
| `Ctrl+3` | 设计模式 |
| `Ctrl+,` | 打开设置 |
| `Ctrl+B` | 收起 / 展开右侧栏 |
| `Ctrl+Shift+R` | 重新生成回复 |
| `Escape` | 关闭弹窗 |

---

## 工具系统详解

工具系统采用 **单例注册表**（`ToolRegistry`）统一管理，按模式懒加载。启动时零工具加载，按需动态 import。

### 工具域列表

| 工具域 | 工具列表 | 模式 |
|--------|----------|------|
| **WebIntelligence** | `web_search`、`web_fetch`、`web_cache`、`web_research` | 全部 |
| **Browser** | `browser_navigate`、`browser_click`、`browser_type`、`browser_screenshot`、`browser_get_content`、`browser_execute_js`、`browser_network`、`webmcp_bridge`（CDP 本机登录态接管 + WebMCP 原生协议） | 办公/编程/设计 |
| **PTC** | `ptc_exec`（Programmatic Tool Calling 本地代码编排沙箱，嵌套调用走权限引擎） | 办公/编程/设计 |
| **ComputerUse** | `computer_use`（一体化桌面操控：原生 Rust 引擎 / Win32 常驻 Worker / PiBridge 多级降级） | 办公 |
| **VirtualDesktop** | `virtual_desktop`（Windows 虚拟桌面分组管理） | 办公 |
| **AgentWorkspace** | `wsl_desktop`（WSL + Xvfb 隔离桌面，xdotool 操作 / 截屏 / 画面流） | 办公 |
| **FileSystem** | `file_read`、`file_write`、`file_list`、`file_search`、`file_edit`、`file_delete`、`multi_edit`、`move_file`、`todo_write` | 全部 |
| **CodeQuality** | `code_lsp`（编译级诊断/定义/引用）、`repo_map`（依赖权重骨架图）、`code_lint`、`code_format`、`dependency_check`、`project_context`、`project_index` | 编程 |
| **Terminal** | `terminal_exec`、`terminal_output`、`terminal_kill`（双轨 Shell + 后台进程 + 沙箱净化） | 办公/编程 |
| **Git** | `git_operations`、`git_worktree`（Worktree 并行隔离） | 编程 |
| **Design** | `canvas_artboard`、`design_visual_verify`、`design_color`、`design_template`、`design_style`、`design_component`、`theme_design` | 设计 |
| **Office** | `office_docs`（OfficeCLI 驱动 Word/Excel/PowerPoint）、`data_analyst`（Python/DuckDB 图表）、`doc_parse`（多文档/PDF 解析） | 办公 |
| **UIGenerate** | `ui_generate` | 设计 |
| **Skill** | `skill_record`、`skill_invoke` | 全部 |
| **DynamicTool** | `create_tool`（运行时创建自定义工具） | 全部 |
| **AgentSystem** | `background_agent`（后台实例 / Team 编排 / Wide Swarm / A2A） | 全部 |
| **Vision** | `vision_analyze`（视觉桥接） | 全部 |
| **Memory** | `memory_update`（模式记忆） | 全部 |
| **Knowledge** | `knowledge`（知识库） | 全部 |
| **PlanSpec** | `plan_ask`、`spec_review` | 编程 |
| **Network** | `network_capture`、`network_replay`、`storage_inspect`、`js_hook`、`api_extract` | 编程 |
| **MCP** | 动态注册（外部 MCP 服务器桥接） | 按需 |

> 新增 **WindowsSandboxGuard**：终端子进程剥离 API Key / 云凭据 / Token 环境变量，并拦截 `.ssh` / `.aws` / 浏览器 Cookie 数据库 / `diskpart` / `bcdedit` / 卷影删除等高危命令。

### 工具接口

每个工具实现 `Tool` 接口：

```typescript
interface Tool {
  readonly definition: ToolDefinition  // 名称、描述、参数 schema
  execute(toolCall, onChunk?, signal?, context?): Promise<ToolResult>
}
```

### 权限系统

基于规则的 allow/ask/deny 引擎：
- **YOLO 模式**：所有操作自动允许
- **Safe 模式**：只读操作自动允许，写操作需确认
- **Off 模式**：所有操作逐条确认
- 支持按工具名 + 参数动态匹配规则

---

## AI 引擎与上下文管理

### 多服务商支持
内置 DeepSeek 服务商（能力全开），同时支持**自定义 OpenAI 兼容服务商**：
- 每个服务商独立配置 `baseUrl` / `apiKey` / `models` / `contextWindow` / `maxOutputTokens`
- 能力开关门控：`sendReasoningParams`（thinking 参数）、`sendStreamUsage`（用量统计）
- 自动拉取模型列表（OpenAI 兼容 `GET /models`）
- 上下文窗口感知：根据服务商能力动态调整压缩阈值
- 自定义服务商缺失时自动回退内置 DeepSeek，链路不中断

### DeepSeek 客户端

自实现 DeepSeek API 客户端，位于 `src/main/deepseek/`：

- **流式调用**：支持 tool_calls 的多轮对话
- **本地 BPE 分词器**：精确计 token，不依赖 API 返回
- **连接重试**：最多 3 次自动重连
- **内容净化**：移除不可见字符防止 API JSON 解析失败

### 缓存优化架构

```
消息列表按稳定性递减排列：
[0] system — 稳定系统提示词（模式提示词+自定义指令+专家人格，~25KB+）
[1] system — 运行环境信息（日期级，同一天内不变）
[2] system — 运行时工具状态（浏览器/操控电脑开关，偶尔变化）
[3] system — 模式记忆（Agent 调用 memory_update 时变化）
[4+] 对话历史（每轮追加，天然扩展）
```

关键设计：记忆从 system prompt 中拆出为独立消息层，避免记忆更新导致整个 25KB+ 系统提示词缓存全部失效。

### 监督审查（Ultra 模式）

`ultra` 思考强度下启用独立监督 Agent：
- 审查：偷懒（跳过验证）、跑偏（偏离目标）、违规（违反五锁协议）
- 审查结果通过 `StreamChunk.supervision` 推送前端
- 发现问题时通过纠正消息注入主 Agent 上下文

---

## 技能系统

### 录制技能
通过 rrweb 录制用户操作序列，保存为可复用技能：
- 录制浏览器操作（点击、导航、输入等）
- 录制 API 端点调用
- 录制完成后自动生成技能描述
- 下次相似任务可一键调用

### 导入技能
支持导入 SKILL.md 格式技能文件：
- 兼容 Claude / CatPaw / Open Design 等格式
- 解析 YAML frontmatter + Markdown 正文
- 支持按触发词匹配自动调用

### 动态工具
`create_tool` 工具可在运行时创建自定义工具（JavaScript 沙箱执行），即时注册到工具系统供后续调用。

### 专家技能
AI 专家激活后自动保存为技能：
- 名称格式：`专家：XXX`
- 后续可直接 `skill_invoke(skill_name="专家：XXX", task="任务")` 调用
- 主 Agent 自主召唤专家时也会自动沉淀技能，重复任务可零成本复用

---

## AI 专家库

基于 [agency-agents](https://github.com/msitarzewski/agency-agents) 的 254 位 AI 专家，分属 17 个部门：

| 部门 | 涵盖 |
|------|------|
| 工程部 | 前端开发、后端开发、架构师、DevOps 等 |
| 设计部 | UI/UX 设计师、品牌设计师、动效设计师等 |
| 市场部 | 内容营销、SEO、社交媒体等 |
| 产品部 | 产品经理、数据分析师等 |
| 安全部 | 安全工程师、渗透测试等 |
| 测试部 | QA 工程师、自动化测试等 |
| 财务/销售/学术/医疗... | 各领域专家 |

### 三种使用模式

**① 人格扮演（勾选 1 位专家）**
输入框点击「专家」按钮勾选 1 位专家后发送：
- 该专家的角色描述（人格、能力、工作风格）注入系统提示词
- 主 Agent 以该专家的视角和风格直接回答，无子 Agent 调度

**② 专家团编排（勾选 2+ 位专家）**
多选专家后进入**两阶段编排协议**：
- **阶段一（方案设计）**：禁止调用工具，主 Agent 深度理解需求 → 拆解子任务 → 明确专家分工 → 输出详细实施方案
- **阶段二（有序实施）**：严格按方案**逐一**调用 `agent_expert(action="activate", expert_id=..., task=...)` 调度专家，一个完成后再调下一个，最后综合交付

**③ 自主召唤（未勾选专家）**
主 Agent 默认具备**自主专家调度授权**：
- 任务涉及知识范围外的专业领域、复杂度高需多角色协作、或需要第二意见时，主 Agent 主动 `search` 定位专家 → `activate + task` 派活
- 简单任务不召唤（专家是增强手段，不是必经流程）

### 子 Agent 工作可视化

专家被调度后，其**工作全过程实时可视化**（`ExpertWorkCard` 卡片）：

- 每个阶段事件（开始 / 工具调用 / 工具结果 / 中间思考 / 完成）以结构化 `subAgentEvent` 流式推送
- 卡片头部显示专家名 + 任务摘要 + 状态（工作中/已完成），可展开查看工具调用轨迹与最终产出
- 事件随消息持久化（`StreamingSegment.expertEvents` / `ToolResult.metadata.expertEvents`），会话刷新后仍可回看

### 自定义专家
用户可通过 `experts.json`（`userData/ximo-agent/`）添加自定义专家，与内置 254 位专家合并后供工具读取。

### 工作流程
1. `agent_expert(action="search")` 搜索匹配专家
2. `agent_expert(action="activate")` 激活专家 → 自动分析提示词、配置工具、生成工作流、保存为技能
3. 审阅后带 task 再次 activate 让专家独立处理
4. 后续直接 `skill_invoke` 调用已保存的专家技能

---

## 知识库与记忆

| 能力 | 说明 |
|------|------|
| **模式记忆** | 跨会话学习（`memory_update`），记录用户习惯/踩过的坑/工具语法，按模式隔离，自动注入提示词 |
| **知识库** | Orama BM25 全文检索（`knowledge`），按模式隔离，支持标签分类与分页浏览 |
| **两者关系** | 记忆偏"行为习惯"（自动注入），知识库偏"经验沉淀"（按需搜索） |

---

## 设计系统

### 130+ 品牌设计系统
每个设计系统包含：
- `DESIGN.md` — 设计指南（颜色用法、排版层级、组件规范）
- `manifest.json` — 元数据
- `tokens.css` — CSS 变量（`--accent`、`--bg`、`--fg` 等）

**分类（22 类）：**
- AI & LLM：OpenAI、Claude、Cohere、Perplexity 等
- 品牌风格：Apple、GitHub、Stripe、Spotify、Figma、Vercel 等
- 材质效果：Glassmorphism、Neumorphism、Claymorphism、Neon 等
- 汽车：Ferrari、BMW、Lamborghini、Bugatti、Tesla 等
- 更多：现代极简、大胆表现、复古、企业、游戏等

### 4 套设计模板
- **web-prototype**：通用网页原型（着陆页、营销页、文档页）
- **dashboard**：仪表盘
- **mobile-app**：移动端 App
- **saas-landing**：SaaS 着陆页

每个模板包含种子文件、布局库和自检清单。

### 139 个 UI 动效组件
移植自 [react-bits](https://github.com/DavidHDev/react-bits)：

| 分类 | 数量 | 示例 |
|------|------|------|
| 交互组件 | 40 | Dock、Carousel、MagicBento、SpotlightCard、TiltedCard |
| 动画效果 | 31 | StarBorder、Magnet、Ribbons、MetaBalls、GlareHover |
| 背景特效 | 45 | Aurora、Particles、Iridescence、Waves、Hyperspeed |
| 文字动画 | 23 | GradientText、BlurText、CountUp、DecryptedText |

预览画布自动检测并加载 motion/gsap/ogl/three.js 等 CDN 依赖。

### 自定义设计资产
用户可在 `userData/ximo-agent/` 下管理三类自定义资产（`CustomDesignStore`）：
- `design-styles/<id>/` — 自定义设计风格（manifest.json + DESIGN.md + tokens.css）
- `ui-components/<cat>/<id>/` — 自定义 UI 组件（*.jsx + *.css）+ 目录清单
- `experts.json` — 自定义 AI 专家

内置数据只读，用户数据可增删改，两者合并后提供给工具读取。

---

## 个性化定制

### 可视化主题编辑器
- 自定义主题变量（浅色/深色模式独立），如 `--theme-color`、`--bg-base` 等
- 自定义 CSS 注入（追加到全局样式末尾，最高优先级）
- 变量实时生效，无需重启

### 主题包（ThemePack）
- 用户可通过 JSON 文件导入完整主题包（`themes/` 目录）
- 每个包定义浅色/深色 CSS 变量覆盖
- 支持启用/停用/删除，与内置主题一键切换

### 背景图
支持静态图片与动态视频/GIF 背景：
- 导入后复制到 `userData/ximo-agent/backgrounds/`（不依赖原文件路径）
- 可调不透明度、模糊半径、缩放模式（cover/contain/center/tile）
- 动态背景支持 mp4/webm/gif/mov/avi/mkv

### 开屏动画
- 可配置文字内容、字号、字体、描边时长
- **爆发转场**：rose(玫瑰花瓣) / fireworks(烟花) / confetti(彩纸) / fade(淡入) / aura(光环) / lightfall(光瀑) / custom(自定义 JSON 动画)
- 粒子数量、转场时长、配色主题（rose/ocean/gold/aurora）均可调

### 鼠标特效
- **跟随特效**：trail、sparkle、firefly、glow、aurora、comet、rainbow、snowflake、leaf、butterfly、sakura、bubble、droplet、ember、clover、diamond、star4、cross、halo、energy、ringdots、note、moon
- **点击特效**：ripple、ring、shockwave、orbit、wormhole、burst、pixel、flower、firework、confetti、snow、gem、spark、cube、laser、golden、heart、star、crown、lightning、splash、water
- 颜色、尺寸、强度、粒子数、生存时长均可调

### 视觉模型
Agnes 2.5 Flash 视觉模型（Agent 的"眼睛"）：
- 独立配置 API Key / Base URL / 模型名
- 支持截图分析、设计稿对比、UI 审查、图片内容理解

---

## MCP 协议支持

支持挂载外部 MCP 服务器扩展工具能力：
- **传输方式**：stdio（本地进程）、Streamable HTTP（MCP 2.0，维护 `Mcp-Session-Id`，兼容 SSE 响应）
- **配置格式兼容**：Cursor / Claude Code / Cline / Windsurf 等主流客户端
- **配置持久化**：存储于 `%APPDATA%/ximo-agent/mcp-config.json`
- **按需加载**：MCP 工具动态注册到 toolRegistry

---

## GPU 硬件加速

Windows 上强制启用 GPU 硬件加速（可在设置中关闭）：
- `ignore-gpu-blocklist`：忽略 GPU 黑名单
- `enable-gpu-rasterization`：GPU 光栅化
- `enable-zero-copy`：零拷贝内存
- `disable-software-rasterizer`：禁用软件回退
- `use-angle=d3d11`：Direct3D 11 后端
- `force_high_performance_gpu`：优先使用独显

---

## Checkpoint 系统

会话级文件编辑检查点（`CheckpointStore.ts`）：

- **轮次机制**：每次用户发消息开启新 turn，同轮内多次文件编辑共享一个快照
- **自动快照**：写工具（file_edit / file_write / multi_edit / move_file）修改前自动对目标文件建快照
- **回滚**：可回滚到指定轮次的所有文件状态，支持浏览历史快照（`SnapshotBrowser`）
- **存储**：快照存于系统临时目录，不污染用户项目；`checkpointEnabled` 可整体开关
- **文件删除保护**：file_delete 删除前同样建快照，误删可恢复

---

## 权限与安全

### 权限引擎（Permission.ts）
基于规则的 allow/ask/deny 决策引擎，支持按工具名 + 参数动态匹配：
- **YOLO 模式**：所有操作自动允许（免确认）
- **Safe 模式**：只读操作自动允许，写操作需确认
- **Off 模式**：所有操作逐条确认
- 请求确认时通过弹窗（`ConfirmDialog`）实时询问用户，窗口关闭自动拒绝
- **子 Agent 同源审批**：专家/后台 Agent 调用工具时走与主链路**同一套** `evaluate` 决策 + 弹窗确认 + 拒绝缓存；若调用方未提供确认回调则 **fail-closed 拒绝**执行，且禁止子 Agent 再调用 `agent_expert`（防递归派生）
- **桌面工具细粒度授权**：`wsl_desktop` 按 action 分级——画面读取与交互类（screenshot / click / type / paste / clipboard_read 等）在办公与编程模式默认放行，而 `exec` / `launch` / `set_resolution` 归入需确认档，堵住「绕过 terminal_exec 审批」的通道

### 安全基线
- `contextIsolation: true` + `nodeIntegration: false` + `sandbox: false`（webview 需要）
- 外部链接仅允许 http/https 协议，交由系统浏览器打开
- **敏感文件读取兜底**：阻止 Agent 读取 SSH/GPG 密钥、`.env`、`.npmrc`、`.netrc`、凭据与证书文件、KeePass 库、Kubernetes 与 Docker/AWS 配置等（路径分隔符跨平台匹配）
- **内网与元数据地址防护**：拦截回环、私有网段与云厂商元数据服务地址，IPv6 场景兼容 `new URL()` 返回的带方括号主机名（如 `[fe80::1]`）
- 渲染进程崩溃自动 reload 恢复
- 全局 `uncaughtException` / `unhandledRejection` 捕获，防止静默崩溃
- 背景图/主题包等用户文件校验路径安全（只允许操作 userData 内文件）
- 粘贴图片、录制技能等敏感操作均有权限边界

---

## 窗口与外观

- **透明圆角窗口**：无边框 + 透明 + CSS 圆角（20px），最大化时自动移除圆角
- **背景图层圆角对齐**：背景图与窗口圆角完美贴合，不溢出
- **内阴影立体感**：圆角边缘内阴影，视觉更立体
- **拖拽增强**：标题栏抓手光标、防误选文本
- **开屏动画**：粒子汇聚 + 文字描边 + 爆发转场

### 布局与响应式

- **右侧栏可收起**：`Ctrl+B` 或右上角按钮切换，默认收起只保留「侧边栏 + 会话区」；内嵌浏览器开启期间**自动锁定为展开**，避免收起导致 webview 卸载、丢失录制现场
- **窄窗口自动降级**：窗口宽度低于 1100px 时自动收敛左右栏宽度，保证会话区可用；用户手动拖宽的数值会被记住，窗口恢复后自动还原，不永久改写偏好
- **状态落盘防抖**：栏位折叠状态仅在值真正变化时写入设置，避免拖拽过程中的高频磁盘写入
- **面板懒加载**：MCP / 技能 / Agent 系统等全局面板按需 `lazy` 加载，不拖慢冷启动

---

## 更新机制

双源更新检测（GitHub + Gitee）：
- 启动时并行查询两源的最新 release
- 下载失败自动切换源
- 支持下载进度回调
- 下载完成后调用系统安装

---

## 技术栈

| 层 | 技术 |
|---|---|
| 桌面壳 | Electron 33 · electron-vite |
| 主进程 | TypeScript (Node.js) |
| 渲染层 | React 18 · Zustand · Tailwind CSS 3 |
| AI | 自实现 DeepSeek 客户端 + 本地 BPE tokenizer · 多服务商支持 · 智能路由与容灾 |
| 模型品牌 | @lobehub/icons-static-svg（110+ 官方矢量 Logo，本地打包） |
| 检索 | @orama/orama（知识库 BM25 全文检索） |
| 浏览器自动化 | Playwright |
| 录屏回放 | rrweb · rrweb-player |
| Git | simple-git |
| 图表 | mermaid · react-markdown · react-syntax-highlighter |
| 图标 | lucide-react |
| 构建 | Vite 5 · electron-builder (NSIS) |
| 测试 | Vitest 4 · @vitest/coverage-v8 |

---

## 目录结构

```
ximo-agent/
├── build/                         # 构建资源（图标等）
├── docs/                          # 设计文档
│   ├── CONVERSATION_TYPES_AND_FLOW.md
│   ├── officecli-e2e-notes.md
│   └── custom-animations/
├── examples/                      # 使用示例（上下文窗口计算等）
├── prebuilt/win-x64/              # 预构建二进制（windows-bridge.exe / pi-helper）
├── scripts/                       # 辅助脚本
│   ├── fix-particles.js           # 粒子库修复
│   ├── gen-component-catalog.cjs  # UI 组件目录生成
│   ├── gen-previews.mjs           # 预览图生成
│   ├── make-icon.mjs              # 图标生成
│   ├── parse-agents.cjs           # 专家数据解析
│   ├── precompile-components.mjs  # 组件预编译
│   ├── screenshot-components.mjs  # 组件截图
│   ├── setup-pi-helper.mjs        # pi-helper 安装
│   ├── translate-agents.cjs       # 专家数据翻译
│   ├── audit-verify.cjs           # 资产审计校验
│   └── verify-refs.cjs            # 引用校验
├── src/
│   ├── main/                      主进程
│   │   ├── deepseek/             DeepSeek API 客户端 + Agent 循环
│   │   │   ├── agent-loop.ts     Agent 工具调用循环
│   │   │   ├── api.ts            流式 API 调用
│   │   │   ├── context.ts        配置与工具函数
│   │   │   ├── planning-phase.ts 规划阶段
│   │   │   ├── provider.ts       多服务商解析层
│   │   │   ├── supervisor.ts     监督审查 Agent
│   │   │   ├── tool-execution.ts 工具执行（权限/并行/超时）
│   │   │   ├── tokenizer.ts      BPE 分词器
│   │   │   └── types.ts          类型定义
│   │   ├── tools/                工具系统
│   │   │   ├── Browser/          浏览器自动化
│   │   │   ├── CodeQuality/      代码质量（含 OCR 代码审查）
│   │   │   ├── ComputerUse/      电脑操控
│   │   │   ├── VirtualDesktop/   Windows 虚拟桌面分组管理
│   │   │   ├── AgentWorkspace/   WSL2 + Xvfb 隔离桌面（引导链 / xdotool / 画面流）
│   │   │   ├── Design/           设计系统（130+ 品牌 + 4 模板 + 139 组件 + 主题）
│   │   │   ├── FileSystem/       文件系统
│   │   │   ├── Git/              Git
│   │   │   ├── Mcp/              MCP 客户端
│   │   │   ├── Network/          网络抓包
│   │   │   ├── Office/           Office 文档（OfficeCLI）
│   │   │   ├── Skill/            技能系统 + AI 专家（AgentExpertTool / sub-agent / expert-config）
│   │   │   ├── Terminal/         终端
│   │   │   ├── Vision/           视觉模型
│   │   │   ├── WebIntelligence/  联网搜索
│   │   │   ├── Tool.ts           工具抽象基类
│   │   │   ├── ToolRegistry.ts   工具注册表
│   │   │   ├── lazy-registry.ts  懒加载注册表（模式→模块组）
│   │   │   ├── CodeExecuteTool.ts
│   │   │   ├── DynamicTool.ts    运行时动态工具
│   │   │   ├── KnowledgeTool.ts  知识库工具
│   │   │   ├── MemoryTool.ts     模式记忆工具
│   │   │   ├── PlanSpecTool.ts   Plan/Spec 工作流
│   │   │   ├── UIGenerateTool.ts UI 生成
│   │   │   └── WebSearchTool.ts  联网搜索
│   │   ├── AgentSystem/          后台 Agent（定义库 / 实例注册 / 工作上下文）
│   │   ├── AgentSystemStore.ts   Agent 实例执行引擎（并发控制 + 桌面互斥队列）
│   │   ├── ScheduleStore.ts      定时调度（interval/daily/weekly + 错过补跑）
│   │   ├── AssistWatcher.ts      主动分担感知器（默认关闭，fail-closed）
│   │   ├── ipc/                  IPC 处理器（chat/stream/provider/cancel/computer-use/data/fs/network/skill/system/update/window/workspace/agent-task）
│   │   ├── cache/                缓存模块
│   │   │   └── prefix-shape.ts   PrefixShape 哈希诊断
│   │   ├── BackgroundStore.ts    背景图管理
│   │   ├── CheckpointStore.ts    检查点系统
│   │   ├── CustomDesignStore.ts  自定义设计资产（风格/组件/专家）
│   │   ├── KnowledgeStore.ts     知识库（Orama）
│   │   ├── McpStore.ts           MCP 配置持久化
│   │   ├── Permission.ts         权限系统
│   │   ├── SkillStore.ts         技能持久化 + 录制管理
│   │   ├── ThemePackStore.ts     主题包管理
│   │   ├── store.ts              数据持久化（设置/会话/记忆）
│   │   ├── chat-bridge.ts        聊天 IPC 桥接
│   │   ├── gpu-config.ts         GPU 加速配置
│   │   ├── paths.ts              统一路径管理
│   │   ├── window-manager.ts     窗口管理（透明圆角）
│   │   └── index.ts              主进程入口（IPC 注册）
│   ├── preload/
│   │   ├── index.ts              contextBridge 安全 API（按域合并）
│   │   └── extended-api.ts       扩展 API 面
│   ├── renderer/                 渲染进程
│   │   ├── public/ui-previews/   100+ UI 动效预览（HTML + GIF）
│   │   └── src/
│   │       ├── agents/           AI 专家库（254 位，懒加载）
│   │       ├── components/       UI 组件
│   │       │   ├── chat-input/   输入框组件（专家/风格/技能/模型选择器、推理标尺、模式工具面板）
│   │       │   ├── coding/       编程模式组件
│   │       │   ├── design/       设计模式组件（自由画布/组件预览）
│   │       │   ├── desktop/      Agent 桌面面板（实时画面 / 日志 / 独立派单）
│   │       │   ├── icons/        自绘图标集与 lucide 桥接
│   │       │   ├── layouts/      布局组件（三模式）
│   │       │   ├── message/      消息渲染（ExpertWorkCard 等）
│   │       │   ├── office/       办公模式组件（内嵌浏览器/MCP/技能面板）
│   │       │   ├── panels/       全局面板（Agent 系统/MCP/技能/知识库/记忆）
│   │       │   ├── settings/     设置面板（6 个 Tab + 主题编辑器）
│   │       │   ├── shared/       共享组件（EmptyState/ErrorBanner/Spinner/ModeWelcome）
│   │       │   ├── sidebar/      侧边栏组件
│   │       │   ├── transcript/   对话流组件
│   │       │   └── ...           全局组件
│   │       ├── hooks/            自定义 Hooks（useAppEffects / useVoiceDiscussion 等）
│   │       ├── lib/              工具库（accent / auto-mode / reasoning-levels / handoff / transcriptAdapter）
│   │       ├── modes/            模式定义 + 提示词
│   │       ├── store/            Zustand 状态管理（含 buildApiMessages 消息构建 / runStream 流式处理）
│   │       │   └── slices/       状态切片（agent/browser/conversation/design/desktop/project/skills/stream）
│   │       ├── App.tsx           渲染入口
│   │       └── main.tsx          React 入口
│   └── shared/                   主进程与渲染进程共享
│       ├── types/                类型定义（core/settings/messaging/tools/skills/experts/network/ui/mcp/desktop/transition）
│       ├── cache/                缓存模块（context-manager/normalize-usage/tool-normalize）
│       ├── preload-api/          preload 暴露面按域拆分定义
│       ├── glm-paradigm/         工程范式提示词（按主题拆分）
│       ├── agent-definition.ts   Agent 定义/实例类型
│       ├── agent-schedule.ts     定时计划类型与调度规则
│       ├── models.ts             模型 ID 归一化（历史 ID 兜底映射）
│       ├── utils/                工具函数
│       ├── agents-raw.json       254 位 AI 专家原始数据（156KB）
│       ├── defaults.ts           默认设置
│       └── context-compress.ts   三级压缩算法
├── tests/                        测试
│   ├── main/                     agent-loop/agent-workspace/api-body/checkpoint-store/deepseek/permission/prefix-shape/provider/store/tool-registry
│   ├── renderer/                 accent/build-api-messages/memory-format/transcript-order/skillCommands
│   ├── shared/                   context-compress/context-manager/defaults/normalize-usage/tool-normalize
│   ├── functional/               功能测试
│   ├── integration/              集成测试
│   ├── regression/               回归测试
│   ├── smoke/                    冒烟测试
│   ├── ui/                       UI 测试
│   └── fuzz/                     模糊测试
├── electron.vite.config.ts       构建配置（含静态资源复制插件）
├── tailwind.config.js            Tailwind 配置
├── postcss.config.js             PostCSS 配置
├── tsconfig.json                 类型配置
├── AGENTS.md                     工程行为规范
└── package.json
```

---

## 开发命令

```bash
npm run dev                # 启动开发模式（scripts/dev.mjs 封装 electron-vite dev）
npm run build              # 构建产物到 out/
npm run start              # 预览构建产物
npm run build:win          # 打包 Windows NSIS 安装包
npm run typecheck          # 类型检查（node + web）
npm run typecheck:node     # 主进程类型检查
npm run typecheck:web      # 渲染进程类型检查
npm run test               # 运行测试
npm run test:watch         # 测试监听模式
npm run test:coverage      # 测试覆盖率报告
npm run icons:thin         # 生成细线条自绘图标集
npm run make-icon          # 重新生成图标
npm run gen-previews       # 重新生成 UI 组件预览
npm run download-whisper   # 下载本地语音识别模型
```

---

## 扩展点

### 新增工具
1. 在 `src/main/tools/<域>/` 下新建 `XxxTool.ts`，实现 `Tool` 接口
2. 在该域的 `index.ts` 中导出
3. 在 `lazy-registry.ts` 的 `moduleFactories` 中添加模块组工厂函数
4. 在对应模式的 `modeModules` 和 `modeToolNames` 中添加工具名

### 新增模式
1. 在 `src/shared/types/core.ts` 的 `Mode` 联合类型中追加
2. 在 `src/main/store.ts` 的 memory 逻辑中加入新模式
3. 在 `src/renderer/src/modes/prompts.ts` 中定义模式系统提示词
4. 在 `src/renderer/src/modes/index.ts` 添加模式配置
5. 在 `src/renderer/src/components/layouts/` 下添加布局组件
6. 在 `lazy-registry.ts` 的 `modeModules` 中配置工具组合

### 新增设计系统
在 `src/main/tools/Design/design-systems/` 下新建目录，包含：
- `DESIGN.md` — 设计指南
- `manifest.json` — 元数据
- `tokens.css` — CSS 变量

### 新增自定义服务商
1. 设置面板 → 模型 → 服务商 → 添加
2. 配置 baseUrl / apiKey / 模型列表 / 上下文窗口 / 能力开关
3. `resolveActiveProvider` 自动解析，无需改代码

### 接入 MCP 服务器
通过设置面板的 MCP 配置区添加 `McpServerConfig`，由 `McpClient.ts` 桥接为工具暴露给 LLM。

---

## 配置与约定

- 行为规范：见 [AGENTS.md](AGENTS.md)（编码前必读）
- 数据存储：`%APPDATA%/ximo-agent/`（Windows）
  - `settings.json` — 应用设置
  - `conversations.json` — 会话数据（500ms 防抖写入）
  - `memory/` — 各模式记忆文件
  - `knowledge/` — 各模式知识库（Orama 索引 + entries.json）
  - `backgrounds/` — 用户导入的背景图/视频
  - `themes/` — 主题包
  - `design-styles/`、`ui-components/` — 自定义设计资产
  - `skills.json` — 录制的技能
  - `imported-skills.json` — 导入的技能
  - `mcp-config.json` — MCP 服务器配置
  - `experts.json` — 自定义 AI 专家
  - `agent-definitions.json` / `agent-instances.json` — Agent 定义库与实例记录
  - `schedules.json` — 定时任务计划
  - `pasted-images/` — 粘贴的截图
- 路径别名：渲染层 `@renderer` → `src/renderer/src`，主进程 `@main` → `src/main`，共享 `@shared` → `src/shared`
- 构建：`electron.vite.config.ts` 中 `copyStaticAssets` 负责复制非 JS 资源（Design 资产 + tokenizer 词表）
- 安全：`contextIsolation: true` + `nodeIntegration: false` + 外部链接白名单
- 系统保险：`uncaughtException` / `unhandledRejection` 全局捕获，渲染进程崩溃自动 reload

---

## 更新日志

### v1.5.4（2026-12-23）

- **高分屏 / DPI 坐标映射修复**：新增 `cu-coord-mapper`，实现截图坐标 ↔ 物理屏幕像素双向映射；原生引擎返回 `sourceWidth` / `sourceHeight`；全屏 UIA 节点坐标与视觉截图坐标统一；Overlay 光标标注物理像素空间。
- **Swarm 控制面加固**：`TeamOrchestrator` 支持 `stopRun` 手动中止并联动停止子实例；`WideSwarmEngine` 新增 `waitForRun`、429/5xx 退避重试、400 thinking 参数降级重试、`retryFailed` 同时重跑失败与未完成条目；Worktree 操作按仓库串行化消除 `.git/index.lock` 竞争。
- **Agent 系统增强**：审批支持 `awaiting_approval` 活跃态、`trustSession` 与批量审批；`background_agent` 新增 `wait` 动作支持 `ins_*` / `team_*` / `wide_*` 阻塞等待并取回汇总产出；Swarm UI 仅活跃卡片订阅 IPC。
- **构建加固**：`build:win` 改为严格模式校验原生 Rust 引擎产物；修复 `SwarmLiveCard` 订阅状态类型错误。

### v1.5.3（2026-12-23）

- **DeepSeek V4 官方协议对齐**：新增模型研究报告；修正 `thinking: { type }` 思考开关协议、思考模式参数约束、精确 1,048,576 上下文窗口与 393,216 最大输出；支持 `latest_reminder`、匿名 `user_id`、会话 `title`、原生图片、官方服务端搜索/读链接工具、`server_tool_calls` 与双帧视觉差分。
- **能力分工路由与异构双脑**：视觉 / CUA / 并行探索锁定 Flash（max），仅超长多跳检索 / 极难推理 / 架构安全审计升档 Pro（max）；官方 Flash 主模型自动切换 V4-Pro（max）监督审查与红队收口审计；Pro `leading-only` 中段指令适配；并行并发提升至 16。
- **工具生态扩展**：新增 `code_lsp`、`repo_map`、`git_worktree`、`webmcp_bridge`、`ptc_exec`、`data_analyst`、`doc_parse`、`canvas_artboard`、`design_visual_verify`；模式工具清单按能力收口；新增 `WindowsSandboxGuard` 终端环境净化与高危命令拦截。
- **Swarm v3 多 Agent 集群**：`TeamOrchestrator` 支持 Pipeline / Parallel / DAG / Best-of-N 异构裁判，新增 `WideSwarmEngine`（最高 100 子任务滑窗并发）、`A2aClient`（A2A 外部 Agent 联邦）、explorer / worker / critic 角色分级与只读工具白名单，支持中途纠偏与唤醒续跑。
- **Sleep-Time 自进化**：新增 `SleepTimeEngine`，任务轨迹写入情景记忆，空闲期蒸馏可复用技能与双时态记忆事实，支持手动触发。
- **界面升级**：编程模式变更面板重做与内嵌终端；设计模式活体多画板；办公概览、设置保存/未保存确认、侧栏与文件提及等优化。
- **测试稳定性**：修复全量并行下集成测试超时抖动（host / 后台进程 / Worktree / Team / store 持久化）。

### v1.5.2（2026-12-22）

- **电脑操控降级链路修复**：PiBridge 兼容 `@wN` / `@rN` 根引用并强制传递 `rootRef + windowRef`；全屏截图优先使用 Electron 内置 `desktopCapturer`；`observe` / `screenshot` / `observe_ui` / `act_ui` 全面适配。
- **常驻 Win32 Worker 修复**：长脚本改由 UTF-8 BOM 临时 `.ps1` + `-File` 启动，突破 Windows 命令行 32,767 字符上限。
- **隔离舱修复**：不再误杀最小化应用窗口，过滤系统隐藏壳窗口与 Overlay；修复首次截图 GDI+ 报错，改为内存 JPEG 零落盘。
- **原生桌面引擎内置打包**：`npm run build:win` 自动编译 `ximo-desktop-engine.exe` 并打入 `resources/app.asar.unpacked/prebuilt/win-x64/`。
- **上下文超限防护**：请求前 80% 预算预检、400 `prompt is too long` 自动紧急压缩重试、确定性四阶段压缩、历史巨型工具轮次与思维链折叠、中英混合 token 估算修正。
- **稳定性**：多会话后台错误保留、流式取消与持久化加固、电脑操控 handler 与混合技能/批量动作修复。

### v1.5.1（2026-12-22）

- **持续模式升级**：Codex 极致版确定性门控与证据账本（TODO / 工具报错 / 脏改动未复测 / 项目 Stop Hook）、停滞保护、活体检查点续跑、瞬态网络错误轮次级自愈与 `finish_reason=length` 自动续写。
- **电脑操控升级**：常驻原生 Rust 桌面引擎桥、常驻 Win32/UIA 工作进程（内存 JPEG 零落盘）、本地 Instant Command 极速旁路、类人贝塞尔光标轨迹与 Canvas 尾迹 Overlay。
- **终端与 Shell 重构**：Windows 双轨智能 Shell（POSIX：sill / Git Bash / busybox；PowerShell：便携 pwsh7 / 系统 pwsh / PS 5.1）、免转义 stdin 执行、引号感知复合命令白名单、后台进程管理（`terminal_output` / `terminal_kill`）、ripgrep 极速文件搜索。
- **多会话并发流式**：按会话隔离流式状态与取消，后台会话继续运行，出错时保留 `lastError` 并展示中断原因。
- **对话事件流**：思考 / 正文 / 工具按真实顺序交错渲染；新增文件 Diff、终端、联网搜索、桌面帧、子 Agent、任务计划等事件卡片与工具耗时/错误态。
- **自动更新检测**：严格 SemVer 比较、GitHub + Gitee 双源并行、更新日志展示、忽略此版本与下载进度弹窗。
- **流式容错**：异常 EOF 断流识别、首字 120s / 流中 90s 看门狗（持续模式 180s / 120s）、429/5xx/超时指数退避重试。

### v1.5.0（2026-12）

- **新增**：DeepSeek-V4.1-Flash-1214 原生并行工具 / 多模态画面帧 / 长程 Computer Use；自适应思考强度；持续模式；智能路由与服务商容灾。
- **新增**：全屏泛光 + 独立虚拟光标 Overlay；独立应用隔离舱（国产软件后台操控，不抢屏）；电脑历史记录；WSL DesktopBus 协议收敛。
- **新增**：四层记忆湖与 BM25 × 语义向量混合检索；本地目录只读挂载；MCP 2.0 Streamable HTTP 与渐进式工具发现；混合自愈技能编译与三级降级执行。
- **新增**：110+ 模型 / 服务商品牌 Logo，覆盖模型选择器、标题栏、欢迎页、对话署名与设置页。
- **优化**：全界面统一悬浮画布风格，去 3D 浮雕；输入框工具栏单行对齐；模型选择面板统一双行卡片；第三方 API 的上下文、输入输出与 tok/s 统计修复。
- **修复**：终端 PowerShell ENOENT 与白名单误杀、`file_list` 输出异常、编码/CRLF 兼容、写入保护缺口、SSRF 重定向绕过、知识库幽灵文档、对话事件流重复渲染、配置与会话原子写入、退出落盘等数十项问题。

### v1.3.2

- 三模式工作台、Agent 系统与定时任务、技能录制与导入、AI 专家库、MCP 客户端与 Checkpoint 系统等基础能力。

---

## 致谢

本项目在开发过程中参考或使用了以下开源项目：

- [react-bits](https://github.com/DavidHDev/react-bits) — UI 动效组件库
- [open-design](https://github.com/nicedoc/open-design) — 开放设计系统
- [pi-computer-use](https://github.com/nicedoc/pi-computer-use) — 电脑操控桥接
- [Reasonix](https://github.com/nicedoc/Reasonix) — Agent 编程能力与工具合约
- [agency-agents](https://github.com/msitarzewski/agency-agents) — AI 专家库
- [@orama/orama](https://github.com/oramasearch/orama) — 全文检索引擎
- [阿里 OCR](https://github.com/alibaba/open-code-review) — AI 代码审查
