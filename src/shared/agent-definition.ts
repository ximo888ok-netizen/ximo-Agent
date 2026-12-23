// ====== Agent 定义、实例与团队编排 — 主进程与渲染进程共用 ======

import { DS_MODEL_FLASH, DS_MODEL_PRO } from './models'
import type { ReasoningEffort } from './types/core'

export type AgentExecutionTarget = 'local' | 'remote-host'
export type AgentComputerUseMode = 'none' | 'wsl' | 'local' | 'remote'
export type AgentApprovalPolicy = 'ask' | 'safe' | 'yolo'
export type AgentMode = 'office' | 'coding' | 'design'
export type AgentReasoningEffort = ReasoningEffort
/** Swarm v3 动态角色分级：只读极速探索 / Worktree 隔离工人 / 异构 V4-Pro 红队裁判 / 通用 */
export type AgentRolePreset = 'explorer' | 'worker' | 'critic' | 'general'
/** Swarm v3 多 Agent 协作策略：流水线 / 全并行 / DAG 依赖图 / Best-of-N 异构裁判择优 */
export type AgentTeamStrategy = 'pipeline' | 'parallel' | 'dag' | 'best_of_n'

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
  /** Swarm v3 动态角色档位 */
  rolePreset?: AgentRolePreset
  /** 中途纠偏与唤醒续跑计数 */
  steeredCount?: number
  resumedCount?: number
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
  /** DAG 模式依赖的前置步骤 ID 列表（如 ["step_1", "step_2"]） */
  dependsOn?: string[]
  /** 可选动态角色分级覆盖（explorer / worker / critic） */
  rolePreset?: AgentRolePreset
  /** 可选覆盖工作目录 */
  workspacePath?: string
  /** 可选覆盖模型 */
  model?: string
  /** 可选外部 A2A Agent 端点 URL（设置后通过标准 A2A 协议远程委派） */
  a2aEndpoint?: string
  a2aToken?: string
  status: 'pending' | 'running' | 'completed' | 'error'
  instanceId?: string
  resultPreview?: string
  error?: string
}

/** 多 Agent 团队编排运行记录（支持流水线 / 并行 / DAG 依赖图 / Best-of-N 异构裁判择优） */
export interface AgentTeamRun {
  id: string
  title: string
  strategy: AgentTeamStrategy
  status: 'running' | 'completed' | 'error'
  startedAt: number
  finishedAt?: number
  steps: AgentTeamStep[]
  /** 共享工件黑板：各步骤关键结果交接区 */
  blackboard: Record<string, string>
  /** best_of_n 模式下由异构 V4-Pro (max) 裁判综合出的最终裁决 */
  synthesizedVerdict?: string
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
/** 内置 Swarm v3 三大专家角色 ID */
export const EXPLORER_AGENT_ID = 'agent_swarm_explorer'
export const WORKER_AGENT_ID = 'agent_swarm_worker'
export const CRITIC_AGENT_ID = 'agent_swarm_critic'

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
      description: '基于 DeepSeek-V4.1-Flash 原生视觉与批量连招的长程桌面执行 Agent',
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
    {
      id: EXPLORER_AGENT_ID,
      name: '只读探索员',
      emoji: '🔭',
      description: '零副作用只读极速勘察 Agent（V4.1-Flash + 16 路并行 + PTC），专司代码测绘与深度资料检索',
      systemPrompt: '你是高并发只读探索员。严禁修改任何文件，优先用 repo_map / code_lsp / ptc_exec / 联网搜索在 1~3 轮内精准收集一手事实，输出带精确文件路径、行号与出处引用的高密度简报。',
      useDesktop: false,
      autoApprove: true,
      model: DS_MODEL_FLASH,
      reasoningEffort: 'high',
      mode: 'coding',
      executionTarget: 'local',
      computerUseMode: 'none',
      approvalPolicy: 'safe',
    },
    {
      id: WORKER_AGENT_ID,
      name: 'Worktree 工程工人',
      emoji: '🛠️',
      description: '自动在独立 Git Worktree 沙箱中并行编码、自测、验收的自治工程师',
      systemPrompt: '你在独立 Git Worktree 沙箱分支中工作。改代码前先用 code_lsp 查清引用，改完必须跑真实编译诊断与单元测试，确认全绿后再汇报改动文件与验证证据。',
      useDesktop: false,
      autoApprove: false,
      model: DS_MODEL_FLASH,
      reasoningEffort: 'max',
      mode: 'coding',
      executionTarget: 'local',
      computerUseMode: 'none',
      approvalPolicy: 'safe',
    },
    {
      id: CRITIC_AGENT_ID,
      name: '异构红队裁判',
      emoji: '⚖️',
      description: '由 DeepSeek-V4-Pro (max) 驱动的独立红队审计与 Best-of-N 方案裁决官',
      systemPrompt: '你是独立异构红队审查官与方案裁决官。用最苛刻的视角审查代码 Diff、架构方案与多路候选题解，专找逻辑漏洞、竞态条件、边界遗漏、安全风险与静默吞错，给出明确裁决与可执行改进清单。',
      useDesktop: false,
      autoApprove: true,
      model: DS_MODEL_PRO,
      reasoningEffort: 'max',
      mode: 'coding',
      executionTarget: 'local',
      computerUseMode: 'none',
      approvalPolicy: 'safe',
    },
  ]
}
