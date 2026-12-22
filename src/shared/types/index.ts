// 主进程与渲染进程共享的类型定义
// 按域拆分子文件，此文件作为统一入口 barrel re-export

export type { Mode, ModelId, ReasoningEffort, FontSize, AutoModeLevel } from './core'

export type {
  ToolParamProperty, ToolDefinition, ToolCall, ToolResult,
  PermissionLevel, ToolContext
} from './tools'

export type {
  ChatMessage, Conversation, ApiMessage, ChatRequest, StreamChunk, StreamingSegment, SegmentEvent
} from './messaging'

export type {
  AppSettings, BackgroundImageConfig, ProviderConfig,
  CursorTrailStyle, CursorClickStyle, VoiceDiscussionStyle
} from './settings'

export type {
  SkillStep, Skill, RecordingSession, ImportedSkill,
  HybridSkillParam, HybridApiStep, HybridSkillSpec
} from './skills'

export type { AgentDivision, AgentExpert } from './experts'

export type { CapturedRequest, RecordedEvent } from './network'

export type {
  ModeConfig, QuickAction, ActionGroup, ConversationTemplate,
  TestResult, FileTreeNode, ComponentMeta, StyleEntry
} from './ui'

export type { ParticleVarRange, TransitionAnimationFile } from './transition'

export type { McpTransport, McpServerConfig } from './mcp'

export type { VirtualDesktopInfo, DesktopWindowInfo, DesktopActionResult } from './desktop'
export { DEFAULT_COMPUTER_HISTORY_CONFIG } from './computer-history'
export type {
  HistoryPermissionMode, HistoryClearRange, ComputerHistoryConfig,
  ComputerHistoryEntry, ObservedAppInfo, ComputerHistoryState, ComputerUseDiagnosis
} from './computer-history'
export type {
  AppIsolationMode, WindowRect, IsolatedWindowCandidate,
  IsolatedAppSession, IsolatedUiNode, IsolatedActionResult
} from './app-isolation'

export { HOST_VERSION, DESKTOP_ACTIONS } from './cockpit'
export type {
  ClientMsg, HostMsg, TaskDispatchMsg, TaskCancelMsg, ApprovalRespondMsg, PingMsg,
  HelloMsg, TaskAcceptedMsg, TaskStatusMsg, TaskChunkMsg, ApprovalRequestMsg,
  TaskDoneMsg, ErrorMsg, PongMsg, RunnerEvent, TaskChunkDelta,
  HostTaskRecord, HostHealth, HostScreenSnapshot, HostStatus, HostStatusInfo,
  DesktopAction, DesktopRequestMsg, DesktopReplyMsg, DesktopEventMsg, DesktopWindow,
  DesktopScreenSize, DesktopAppEntry
} from './cockpit'
