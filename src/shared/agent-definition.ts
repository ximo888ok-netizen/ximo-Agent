// ====== Agent 定义、实例与团队编排 — 主进程与渲染进程共用 ======

import { DS_MODEL_FLASH } from './models'
import type { ReasoningEffort } from './types/core'

export type AgentExecutionTarget = 'local' | 'remote-host'
export type AgentComputerUseMode = 'none' | 'wsl' | 'local' | 'remote'
export type AgentApprovalPolicy = 'ask' | 'safe' | 'yolo'
export type AgentMode = 'office' | 'coding' | 'design'
export type AgentReasoningEffort = ReasoningEffort

/** Agent 定义 = 一个可复用的专业后台执行角色 */
export interface AgentDefinition {
  id: string
  name: string
  /** 头像 emoji */
  emoji: string
  /** 一句话定位 */
  description: string
  /** 附加职责指令（拼进实例系统提示词） */
  systemPrompt: string
  /** 兼容旧字段：在 WSL 隔离桌面中执行（新代码优先读 computerUseMode） */
  useDesktop: boolean
  /** 兼容旧字段：后台免审批（新代码优先读 approvalPolicy） */
  autoApprove: boolean
  /** 角色专属模型（缺省跟随全局；Computer Use 角色默认自动路由至 deepseek-flash） */
  model?: string
  /** 角色专属思考强度 */
  reasoningEffort?: AgentReasoningEffort
  /** 所属模式与工具域（默认 office） */
  mode?: AgentMode
  /** 执行端点：本地主进程 agentLoop 或 24×7 远程 ximo-OS 主机 */
  executionTarget?: AgentExecutionTarget
  /** 桌面操控模式：无 / WSL 隔离桌面 / 本机 Windows 桌面 / 远程 ximo-OS 桌面 */
  computerUseMode?: AgentComputerUseMode
  /** 审批策略：ask（弹窗挂起等审批）/ safe（只读与常规自动，高危挂起审批）/ yolo（全自动） */
  approvalPolicy?: AgentApprovalPolicy
  /** 可选专属工作区目录（文件读写/终端默认工作目录） */
  workspacePath?: string
  /** 单次任务 Token 预算软上限（超限自动收尾汇报） */
  maxTokensBudget?: number
}

/** 后台实例等待审批的请求 */
export interface PendingInstanceApproval {
  reqId: string
  tool: string
  summary: string
  createdAt: number
}

/** 实例 = 一次后台执行（持久化，保留最近 50 条） */
export interface AgentInstance {
  id: string
  agentId: string
  agentName: string
  task: string
  /** 结果写入的会话 */
  conversationId: string
  /** 会话所属模式（用于跨模式准确跳转） */
  mode?: AgentMode
  /** queued = 桌面互斥队列中等待；awaiting_approval = 挂起等待用户审批 */
  status: 'queued' | 'running' | 'awaiting_approval' | 'completed' | 'error'
  startedAt: number
  finishedAt?: number
  /** 最终回复预览 */
  resultPreview?: string
  error?: string
  /** 本次执行的真实 token 用量 */
  tokens?: { prompt: number; completion: number; total: number }
  /** 当前正在执行的动作（实时活动流） */
  activity?: string
  /** 最近若干条执行轨迹摘要（用于面板实时预览） */
  liveLog?: string[]
  /** 当前等待审批的详情 */
  pendingApproval?: PendingInstanceApproval
  /** 实际执行端点与模型 */
  executionTarget?: AgentExecutionTarget
  computerUseMode?: AgentComputerUseMode
  remoteTaskId?: string
  model?: string
  /** 若属于某次多 Agent 协作编排，记录所属团队运行 ID */
  teamRunId?: string
  /** 若启用 Git Worktree 代码沙箱，记录隔离分支与变更统计 */
  worktree?: {
    repoRoot: string
    worktreePath: string
    branchName: string
    changedFiles?: number
    diffStat?: string
    merged?: boolean
  }
  source?: { scheduleId: string; scheduleName: string }
}

/** 多 Agent 协作编排步骤 */
export interface AgentTeamStep {
  id: string
  agentId: string
  agentName?: string
  task: string
  /** 步骤产出写入共享黑板的键名（后续步骤自动继承） */
  outputKey?: string
  status: 'pending' | 'running' | 'completed' | 'error'
  instanceId?: string
  resultPreview?: string
  error?: string
}

/** 多 Agent 团队编排运行记录（支持流水线接力 / 并行汇聚） */
export interface AgentTeamRun {
  id: string
  title: string
  strategy: 'pipeline' | 'parallel'
  status: 'running' | 'completed' | 'error'
  startedAt: number
  finishedAt?: number
  steps: AgentTeamStep[]
  /** 共享工件黑板：各步骤关键结果交接区 */
  blackboard: Record<string, string>
  summary?: string
  error?: string
}

/** 解析角色有效审批策略（向后兼容旧 autoApprove 布尔字段） */
export function resolveApprovalPolicy(def: Pick<AgentDefinition, 'approvalPolicy' | 'autoApprove'>): AgentApprovalPolicy {
  if (def.approvalPolicy) return def.approvalPolicy
  return def.autoApprove ? 'yolo' : 'ask'
}

/** 解析角色有效桌面操控模式（向后兼容旧 useDesktop 布尔字段） */
export function resolveComputerUseMode(def: Pick<AgentDefinition, 'computerUseMode' | 'useDesktop' | 'executionTarget'>): AgentComputerUseMode {
  if (def.computerUseMode) return def.computerUseMode
  if (def.executionTarget === 'remote-host' && def.useDesktop) return 'remote'
  return def.useDesktop ? 'wsl' : 'none'
}

/** 解析角色有效执行端点 */
export function resolveExecutionTarget(def: Pick<AgentDefinition, 'executionTarget' | 'computerUseMode'>): AgentExecutionTarget {
  if (def.executionTarget) return def.executionTarget
  if (def.computerUseMode === 'remote') return 'remote-host'
  return 'local'
}

/** 内置默认 Agent 定义 id */
export const DEFAULT_AGENT_ID = 'agent_default_assistant'
/** 内置 DeepSeek-V4.1-Flash-1214 桌面操控专家 id */
export const COMPUTER_USE_AGENT_ID = 'agent_computer_use_flash'

/** 种子定义 — 首次加载且定义库为空时自动补齐 */
export function seedDefinitions(): AgentDefinition[] {
  return [
    {
      id: DEFAULT_AGENT_ID,
      name: '通用助手',
      emoji: '🤖',
      description: '通用后台执行 Agent，处理文档、调研与日常自动化任务',
      systemPrompt: '认真完成任务，合理并行调用只读工具，结果汇报结构清晰、重点突出。',
      useDesktop: false,
      autoApprove: false,
      mode: 'office',
      executionTarget: 'local',
      computerUseMode: 'none',
      approvalPolicy: 'safe',
    },
    {
      id: COMPUTER_USE_AGENT_ID,
      name: '桌面操控专家',
      emoji: '🖥️',
      description: '基于 DeepSeek-V4.1-Flash-1214 原生视觉与批量连招的长程桌面执行 Agent',
      systemPrompt: '优先使用结构化窗口/控件定位与 batch 批量连招完成桌面操作，结合原生实时画面帧持续校验结果，卡住时自动重新截屏并切换快捷键或剪贴板方案。',
      useDesktop: false,
      autoApprove: false,
      model: DS_MODEL_FLASH,
      reasoningEffort: 'high',
      mode: 'office',
      executionTarget: 'local',
      computerUseMode: 'local',
      approvalPolicy: 'safe',
    },
  ]
}
