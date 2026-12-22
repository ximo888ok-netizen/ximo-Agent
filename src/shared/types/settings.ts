// ====== 应用设置类型 ======

import type { ModelId, ReasoningEffort, FontSize, Mode, AutoModeLevel } from './core'
import type { ComputerHistoryConfig } from './computer-history'

/**
 * 自定义模型服务商配置（OpenAI 兼容协议）。
 * 内置 DeepSeek 服务商 id 固定为 'deepseek'，其数据载体是顶层 apiKey/baseUrl/model 字段，
 * 不出现在 providers 列表中。
 */
export interface ProviderConfig {
  /** 服务商唯一 ID（创建时生成，不可变） */
  id: string
  /** 显示名称 */
  name: string
  /** OpenAI 兼容 Base URL（如 https://api.openai.com/v1） */
  baseUrl: string
  /** API Key */
  apiKey: string
  /** 用户预设的可用模型名列表 */
  models: string[]
  /** 上下文窗口大小（tokens），缺省 131072 */
  contextWindowTokens?: number
  /** 单次最大输出 token，缺省 8192 */
  maxOutputTokens?: number
  /** 是否发送 thinking/reasoning 专属参数（enable_thinking/reasoning_effort），默认 true */
  sendReasoningParams?: boolean
  /** 是否发送 stream_options.include_usage，默认 true */
  sendStreamUsage?: boolean
}

export interface AppSettings {
  apiKey: string
  baseUrl: string
  model: ModelId
  thinkingMode: boolean
  /** 思考强度：off=关闭思考, high=高, max=最高, ultra=终极（工程范式+监督审查） */
  reasoningEffort: ReasoningEffort
  temperature: number
  maxTokens: number
  fontSize: FontSize
  customPrompt: string
  themeColor: string
  /** 明暗主题 */
  theme: 'dark' | 'light'
  /** 活跃的自定义主题包 ID（undefined = 使用默认主题） */
  activeThemePackId?: string
  /** 持续模式（Codex Persistent Mode）— 锁定高自治自主复核闭环 */
  persistentMode?: boolean
  /** YOLO 模式：关闭所有操作确认 */
  yoloMode?: boolean
  /** 最近打开的项目路径列表（coding 模式） */
  recentProjects?: string[]
  /** 上次使用的模式 — 启动时恢复 */
  lastMode?: Mode
  /** 上次活跃的会话 ID — 启动时恢复 */
  lastConversationId?: string

  // ---- 模型服务商 ----
  /** 自定义服务商列表（OpenAI 兼容协议） */
  providers?: ProviderConfig[]
  /** 当前活跃服务商 ID：'deepseek'=内置，其余对应 providers 中的条目 */
  activeProviderId?: string

  // ---- 主子 Agent 设置 ----
  /** 子 Agent 使用的模型（默认与主 Agent 相同） */
  subAgentModel?: ModelId
  /** 子 Agent 最大输出 token */
  subAgentMaxTokens?: number
  /** 子 Agent 温度 */
  subAgentTemperature?: number
  /** 子 Agent 超时秒数 */
  subAgentTimeout?: number
  /** 子 Agent 思考强度 */
  subAgentReasoningEffort?: ReasoningEffort
  /** 狂暴模式（编排模式下强制主 Agent 主动决策、不推诿） */
  orchestratorEnforce?: boolean
  /** 主 Agent 自定义提示词（注入系统提示词，定义主 Agent 的人格与行为） */
  mainAgentCustomPrompt?: string
  /** 主 Agent 注入的专家 ID（从 AI 专家库选择，将专家人格注入主 Agent） */
  mainAgentExpertId?: string

  // ---- Agent 循环与上下文管理 ----
  /** Agent Loop 最多连续调用工具次数，防止死循环 */
  maxToolRounds?: number
  /** 规划轮开关 — 开启后复杂任务先跑一次规划阶段（多一次 API 往返，换取工具选择更精准） */
  planningEnabled?: boolean
  /** 上下文窗口最大字符数估算 */
  maxContextChars?: number
  /** 工具结果最大字符数，超出则截断 */
  maxToolResultChars?: number
  /** 最近保护窗口：最近这么多条消息不会被压缩 */
  contextRecentKeep?: number
  /** snip 后保留的字符数 */
  contextSnippedKeep?: number
  /** prune 后保留的字符数 */
  contextPrunedKeep?: number
  /** 上下文压缩触发比例（0.5~0.95，默认 0.8）— 占上下文窗口的比例达到此值时触发压缩 */
  contextCompactionRatio?: number

  // ---- 终端与代码执行 ----
  /** 终端命令默认超时（秒） */
  terminalTimeout?: number
  /** 代码执行默认超时（秒） */
  codeExecTimeout?: number
  /** 终端输出截断长度（字符数） */
  terminalOutputLimit?: number

  // ---- 浏览器自动化 ----
  /** 浏览器无头模式 */
  browserHeadless?: boolean
  /** 浏览器空闲超时（分钟） */
  browserIdleTimeout?: number
  /** 浏览器视口宽度 */
  browserViewportWidth?: number
  /** 浏览器视口高度 */
  browserViewportHeight?: number

  // ---- 联网搜索与网页抓取 ----
  /** 默认搜索引擎：bing / baidu / duckduckgo */
  defaultSearchEngine?: 'bing' | 'baidu' | 'duckduckgo'
  /** 搜索结果默认数量 */
  searchResultsCount?: number
  /** 网页抓取内容上限（字符数） */
  webFetchMaxLength?: number
  /** 网页缓存开关 */
  webCacheEnabled?: boolean
  /** 网页缓存最大大小（MB） */
  webCacheMaxSizeMB?: number

  // ---- 权限与自动化模式 ----
  /** Auto Mode 默认等级 —— 语义见 AutoModeLevel */
  defaultAutoModeLevel?: AutoModeLevel
  /** 联网搜索默认状态 */
  defaultNetworkSearchOn?: boolean
  /** 检查点自动快照开关 */
  checkpointEnabled?: boolean
  /** 长期记忆开关 — 关闭后 Agent 感知不到 memory_update 工具，记忆也不会注入系统提示词 */
  memoryEnabled?: boolean

  // ---- 桌面操控 ----
  /** pi-computer-use Helper 命令超时（秒） */
  helperCommandTimeout?: number

  // ---- 网络抓包 ----
  /** 抓包最大请求数 */
  maxCapturedRequests?: number

  // ---- MCP 集成 ----
  /** MCP 服务器连接超时（秒） */
  mcpConnectTimeout?: number

  // ---- 开屏动画 ----
  /** 开屏动画总开关 */
  startupAnimationEnabled?: boolean
  /** 开屏文字（默认 ximo-Agent） */
  startupText?: string
  /** 开屏文字大小 */
  startupTextSize?: number
  /** 开屏文字描边时长（ms） */
  startupStrokeDuration?: number
  /** 开屏文字字体（系统字体名或 CSS font-family 值） */
  startupFontFamily?: string
  /** 爆发转场开关 */
  burstTransitionEnabled?: boolean
  /** 转场样式：rose(玫瑰花瓣) / fireworks(烟花) / confetti(彩纸) / fade(淡入) / aura(光环) / lightfall(光瀑) / custom(自定义) */
  burstTransitionStyle?: 'rose' | 'fireworks' | 'confetti' | 'fade' | 'aura' | 'lightfall' | 'custom'
  /** 转场粒子数量 */
  burstParticleCount?: number
  /** 转场时长（ms） */
  burstDuration?: number
  /** 转场配色主题：rose / ocean / gold / aurora */
  burstColorTheme?: 'rose' | 'ocean' | 'gold' | 'aurora'
  /** 自定义转场动画文件（JSON 字符串），当 burstTransitionStyle 为 'custom' 时使用 */
  customTransitionAnimation?: string

  // ---- 视觉模型（Agnes 2.5 Flash）----
  /** 视觉模型 API Key（Agent 的"眼睛"，用于图像理解） */
  visionApiKey?: string
  /** 视觉模型 Base URL */
  visionBaseUrl?: string
  /** 视觉模型名称 */
  visionModel?: string

  // ---- GPU 硬件加速 ----
  /** GPU 硬件加速开关（优先调用独显，无独显则调用核显） */
  gpuAcceleration?: boolean

  // ---- 可视化主题编辑器 ----
  /** 自定义主题变量（浅色模式），键为 CSS 变量名如 --theme-color */
  customThemeVarsLight?: Record<string, string>
  /** 自定义主题变量（深色模式） */
  customThemeVarsDark?: Record<string, string>
  /** 自定义主题编辑器开关（关闭则不注入任何自定义变量） */
  customThemeEnabled?: boolean
  /** 自定义 CSS 注入（追加到全局样式末尾，最高优先级） */
  customCss?: string

  // ---- 背景图 ----
  /** 背景图配置 */
  backgroundImage?: BackgroundImageConfig

  // ---- 布局 ----
  /** 右侧栏收起状态 — 收起后会话区获得完整宽度（Ctrl+B 切换） */
  rightPanelCollapsed?: boolean

  // ---- ximo-OS 主机（cockpit-link 驾驶舱连接）----
  /** 主机地址，如 http://127.0.0.1:17890（ws 协议自动归一化） */
  hostUrl?: string
  /** 主机访问令牌（首次启动时生成）；走 safeStorage 加密落盘 */
  hostToken?: string

  // ---- 语音输入/输出 ----
/** 流式结束后自动朗读助手回复（TTS） */
ttsEnabled?: boolean
/** Edge TTS 音色名称（如 zh-CN-XiaoxiaoNeural），缺省 zh-CN-XiaoxiaoNeural */
edgeTtsVoice?: string
  /** STT API Key（缺省复用 apiKey） */
  sttApiKey?: string
  /** STT Base URL（缺省复用 baseUrl） */
  sttBaseUrl?: string
  /** STT 模型名（缺省 whisper-1） */
  sttModel?: string

  // ---- 语音功能开关 ----
  /** 是否显示悬浮语音球（关闭后语音输入与语音讨论入口一并隐藏） */
  voiceOrbEnabled?: boolean
  /** 是否启用语音讨论功能（关闭后仅保留字幕播报，语音球仍可通过面板使用） */
  voiceDiscussionEnabled?: boolean
  /** 语音讨论的 System Prompt（留空使用内置文案） */
  voiceDiscussionPrompt?: string
  /** AI 回复结束后自动开始下一轮录音（关闭后每轮需手动点麦克风） */
  voiceDiscussionAutoContinue?: boolean
  /** 语音讨论单次回复长度上限（token，缺省 2048） */
  voiceDiscussionMaxTokens?: number

  // ---- 语音讨论自定义UI ----
  /** 语音讨论面板样式：default=默认, minimal=极简, cyberpunk=赛博朋克, glass=毛玻璃, neon=霓虹 */
  voiceDiscussionStyle?: VoiceDiscussionStyle
  /** 粒子圆环颜色（留空=跟随主题色） */
  voiceDiscussionParticleColor?: string
  /** 粒子圆环大小（0.5~2.0，默认1.0） */
  voiceDiscussionParticleScale?: number
  /** 粒子旋转速度（0.5~3.0，默认1.0） */
  voiceDiscussionParticleSpeed?: number
  /** 面板背景透明度（0.3~1.0，默认0.96） */
  voiceDiscussionBgOpacity?: number
  /** 面板圆角大小（0~32，默认24） */
  voiceDiscussionBorderRadius?: number
  /** 面板模糊程度（0~40，默认20） */
  voiceDiscussionBlur?: number
  /** 自定义面板CSS（追加到面板样式末尾） */
  voiceDiscussionCustomCss?: string

  // ---- 鼠标特效（跟随 + 点击）----
  /** 鼠标特效总开关 */
  cursorEffectsEnabled?: boolean
  /** 鼠标跟随特效样式：'none' | 'trail' | 'sparkle' | 'firefly' | 'glow' | 'aurora' | 'comet' | 'rainbow' */
  cursorTrailStyle?: CursorTrailStyle
  /** 鼠标点击特效样式：'none' | 'ripple' | 'ring' | 'burst' | 'heart' | 'star' | 'pixel' | 'flower' */
  cursorClickStyle?: CursorClickStyle
  /** 鼠标特效颜色（留空 = 跟随主题色） */
  cursorEffectColor?: string
  /** 特效尺寸缩放（0.5 ~ 2.0） */
  cursorEffectScale?: number
  /** 特效强度（生成频率，0.2 ~ 3.0） */
  cursorEffectIntensity?: number
  /** 跟随特效尾部数量（6 ~ 40） */
  cursorTrailCount?: number
  /** 点击特效粒子数量（6 ~ 40） */
  cursorClickCount?: number
  /** 特效生存时长（ms，400 ~ 3000） */
  cursorEffectDuration?: number

  // ---- 工作分摊（Agent 感知用户电脑操作） ----
  /** 开启后定期感知用户电脑中的工作内容，发现可分担的工作先弹窗征求同意，再派后台 Agent 执行。
   *  隐私敏感：默认关闭，须用户显式开启；感知数据（窗口标题 + 前台文本大纲）只在内存中流转，不落盘 */
  assistWatchEnabled?: boolean

  // ---- 国产 IM 远程审批与通知桥接（飞书 / 钉钉 / 企业微信） ----
  imBridge?: {
    enabled: boolean
    platform: 'feishu' | 'dingtalk' | 'wecom'
    webhookUrl: string
    secret?: string
  }

  // ---- 智能多模型成本/能力/容灾路由 ----
  smartRouter?: {
    enabled: boolean
    /** 优先成本敏感路由（桌面/巡检自动走 V4.1-Flash，复杂规划升档 V4 Pro） */
    preferFlashForRoutine?: boolean
    /** 429 / 超时自动切备胎服务商 */
    autoFailover?: boolean
    /** 本地端侧模型（Ollama / LM Studio）隐私路由开关 */
    localPrivacyProviderId?: string
  }

  // ---- 本地智能体记忆湖挂载目录（原始文件永不离机） ----
  memoryLakeFolders?: string[]

  // ---- 电脑历史记录（屏幕活动上下文与隐私权限） ----
  computerHistory?: ComputerHistoryConfig

  // ---- 自动检测更新 ----
  /** 启动及后台定时自动检测新版本并弹窗提醒（默认 true） */
  autoCheckUpdate?: boolean
  /** 用户主动忽略的版本号（不再弹窗提醒该版本，发布更新版本时仍提醒） */
  ignoredUpdateVersion?: string

  // ---- 电脑操控视觉反馈与自适应提速 ----
  computerControl?: {
    /** 操控电脑时显示全屏四边环境泛光 */
    overlayEnabled?: boolean
    /** 操控电脑时显示独立虚拟光标与点击波纹 */
    virtualCursorEnabled?: boolean
    /** 按任务难度自动调节思考强度与光标控制速度 */
    adaptiveReasoning?: boolean
    /** 光标移动速度档位：auto=随思考强度自动调节 */
    cursorSpeed?: 'auto' | 'fast' | 'normal' | 'precise'
  }
}

/** 鼠标跟随特效样式 */
export type CursorTrailStyle =
  | 'none'
  // 基础粒子
  | 'trail'      // 经典渐隐尾迹
  | 'sparkle'    // 星光点点
  | 'firefly'    // 萤火虫
  | 'glow'       // 光晕拖尾
  | 'aurora'     // 极光流光
  | 'comet'      // 彗星拖尾
  | 'rainbow'    // 彩虹粒子
  // 自然元素
  | 'snowflake'  // 雪花飘落
  | 'leaf'       // 落叶飘舞
  | 'butterfly'  // 蝴蝶纷飞
  | 'sakura'     // 樱花雨
  | 'bubble'     // 泡泡上升
  | 'droplet'    // 水滴下落
  | 'ember'      // 火星上浮
  | 'clover'     // 四叶草
  // 符号图形
  | 'diamond'    // 菱形闪烁
  | 'star4'      // 四角星
  | 'cross'      // 十字星
  | 'halo'       // 光环波纹
  | 'energy'     // 能量球
  | 'ringdots'   // 环绕圆点
  | 'note'       // 音符跳跃
  | 'moon'       // 月牙

/** 鼠标点击特效样式 */
export type CursorClickStyle =
  | 'none'
  // 波纹环状
  | 'ripple'     // 同心涟漪
  | 'ring'       // 扩散圆环
  | 'shockwave'  // 冲击波
  | 'orbit'      // 环绕轨道
  | 'wormhole'   // 虫洞旋涡
  // 粒子爆发
  | 'burst'      // 放射爆裂
  | 'pixel'      // 像素方块
  | 'flower'     // 花瓣绽放
  | 'firework'   // 烟花绽放
  | 'confetti'   // 彩带喷射
  | 'snow'       // 雪花爆开
  | 'gem'        // 宝石迸发
  | 'spark'      // 电光四溅
  | 'cube'       // 魔方爆散
  | 'laser'      // 激光放射
  | 'golden'     // 金色雨滴
  // 单体元素
  | 'heart'      // 爱心气泡
  | 'star'       // 星芒
  | 'crown'      // 皇冠升起
  | 'lightning'  // 闪电
  | 'splash'     // 水花四溅
  | 'water'      // 水波纹

/** 语音讨论面板样式 */
export type VoiceDiscussionStyle =
  | 'default'    // 默认白色/深色卡片
  | 'minimal'    // 极简透明
  | 'cyberpunk'  // 赛博朋克霓虹
  | 'glass'      // 毛玻璃
  | 'neon'       // 霓虹光效

/** 背景图配置 */
export interface BackgroundImageConfig {
  /** 背景类型：none=无, static=静态图片, dynamic=动态视频/GIF */
  type: 'none' | 'static' | 'dynamic'
  /** 文件路径（本地绝对路径，由主进程导入到 userData） */
  path?: string
  /** 不透明度 0~1 */
  opacity?: number
  /** 模糊半径（px） */
  blur?: number
  /** 缩放模式 */
  fit?: 'cover' | 'contain' | 'center' | 'tile'
}
