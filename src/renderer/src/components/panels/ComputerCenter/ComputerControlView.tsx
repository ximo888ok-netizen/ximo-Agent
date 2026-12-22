import { useEffect, useState } from 'react'
import {
  Cpu,
  ShieldAlert,
  Activity,
  CheckCircle2,
  XCircle,
  Sparkles,
  Square,
  Monitor,
} from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import type { AutoModeLevel, ComputerUseDiagnosis } from '@shared/types'
import { IsolatedAppStage } from './IsolatedAppStage'

interface ComputerControlViewProps {
  onActionStarted?: () => void
}

const SAFETY_MODES: Array<{ id: AutoModeLevel; label: string; desc: string }> = [
  { id: 'off', label: '请求批准', desc: '截屏/观察自动放行，点击与输入逐项确认' },
  { id: 'safe', label: '帮我批准', desc: '常规交互自动执行，删除文件等高危动作询问' },
  { id: 'yolo', label: '完全访问', desc: '桌面自动化全流程自动执行，适合无人值守' },
]

const QUICK_PROMPTS: Array<{ title: string; desc: string; prompt: string }> = [
  {
    title: '观察当前屏幕',
    desc: '识别前台窗口与界面内容，给出要点总结',
    prompt: '请使用 computer_use 观察当前屏幕的前台窗口内容，并帮我总结界面上的核心信息和可执行的下一步。',
  },
  {
    title: '连招桌面自动化',
    desc: '以 DeepSeek-V4.1-Flash batch 10 步连招加速操作',
    prompt: '请开启电脑操控，使用 computer_use 先截屏确认窗口位置，再通过 batch 连招帮我完成接下来的桌面操作：',
  },
  {
    title: '排查当前报错窗口',
    desc: '读取屏幕上显示的错误信息并给出修复建议',
    prompt: '请截屏并读取我当前屏幕上显示的报错窗口内容，分析根因并给出具体解决步骤。',
  },
]

/** 电脑操控中心 — 全模式（Work/+Code/Design）本机 GUI 操控开关、实时诊断与紧急停止 */
export function ComputerControlView({ onActionStarted }: ComputerControlViewProps): React.ReactElement {
  const computerUseRunning = useStore((s) => s.computerUseRunning)
  const toggleComputerUse = useStore((s) => s.toggleComputerUse)
  const refreshComputerUseStatus = useStore((s) => s.refreshComputerUseStatus)
  const autoModeLevel = useStore((s) => s.autoModeLevel)
  const setAutoModeLevel = useStore((s) => s.setAutoModeLevel)
  const setPendingDraft = useStore((s) => s.setPendingDraft)
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)

  const [diagnosing, setDiagnosing] = useState(false)
  const [diag, setDiag] = useState<ComputerUseDiagnosis | null>(null)
  const [stopping, setStopping] = useState(false)
  const [previewing, setPreviewing] = useState(false)

  const cc = settings?.computerControl ?? {}
  const overlayEnabled = cc.overlayEnabled !== false
  const virtualCursorEnabled = cc.virtualCursorEnabled !== false
  const adaptiveReasoning = cc.adaptiveReasoning !== false
  const cursorSpeed = cc.cursorSpeed ?? 'auto'

  const patchControl = (patch: Partial<NonNullable<typeof settings>['computerControl']>): void => {
    void updateSettings({
      computerControl: {
        overlayEnabled,
        virtualCursorEnabled,
        adaptiveReasoning,
        cursorSpeed,
        ...patch,
      },
    })
  }

  const handlePreviewOverlay = async (): Promise<void> => {
    setPreviewing(true)
    try {
      await window.api.computerUse.previewOverlay()
    } finally {
      setPreviewing(false)
    }
  }

  useEffect(() => {
    void refreshComputerUseStatus()
  }, [refreshComputerUseStatus])

  const handleDiagnose = async (): Promise<void> => {
    setDiagnosing(true)
    try {
      const res = await window.api.computerUse.diagnose()
      setDiag(res)
      await refreshComputerUseStatus()
    } finally {
      setDiagnosing(false)
    }
  }

  const handleEmergencyStop = async (): Promise<void> => {
    setStopping(true)
    try {
      await window.api.computerUse.emergencyStop()
      await refreshComputerUseStatus()
      setDiag(null)
    } finally {
      setStopping(false)
    }
  }

  const handleQuickPrompt = async (prompt: string): Promise<void> => {
    if (!computerUseRunning) {
      await toggleComputerUse()
    }
    setPendingDraft(prompt)
    onActionStarted?.()
  }

  return (
    <div className="mx-auto max-w-[680px] space-y-5 px-6 py-5">
      <div>
        <h2 className="text-xl font-semibold tracking-tight text-text-primary">电脑操控</h2>
        <p className="mt-1 text-xs text-text-muted">
          授权 Ximo 通过 DeepSeek-V4.1-Flash-1214 原生视觉与键鼠控制直接操作你的 Windows 桌面（Work / +Code / Design 全模式可用）
        </p>
      </div>

      {/* 主控制开关与紧急停止 */}
      <div className="rounded-card border border-border-subtle bg-bg-surface-soft p-4">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <div className={`flex h-9 w-9 items-center justify-center rounded-card border ${
              computerUseRunning
                ? 'border-state-success/30 bg-state-success/10 text-state-success'
                : 'border-border-subtle bg-bg-surface text-text-muted'
            }`}>
              <Cpu size={16} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-text-primary">本机桌面操控引擎</span>
                <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-caption font-medium ${
                  computerUseRunning
                    ? 'bg-state-success/15 text-state-success'
                    : 'bg-bg-surface text-text-muted'
                }`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${computerUseRunning ? 'bg-state-success animate-pulse' : 'bg-text-quaternary'}`} />
                  {computerUseRunning ? '已就绪' : '未开启'}
                </span>
              </div>
              <p className="mt-0.5 text-xs text-text-muted">
                支持窗口识别、元素定位、键鼠操控与 batch 10 步连招，每步自动直传最新画面帧
              </p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {computerUseRunning && (
              <button
                type="button"
                disabled={stopping}
                onClick={() => void handleEmergencyStop()}
                className="inline-flex items-center gap-1 rounded-full border border-state-error/30 bg-state-error/10 px-3 py-1.5 text-xs font-medium text-state-error transition-colors hover:bg-state-error/20 disabled:opacity-40"
                title="立即中止正在执行的操控任务并断开桌面引擎"
              >
                <Square size={11} />
                紧急停止
              </button>
            )}
            <button
              type="button"
              onClick={() => void toggleComputerUse()}
              className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                computerUseRunning
                  ? 'border border-border-subtle bg-bg-surface text-text-secondary hover:text-text-primary'
                  : 'btn-liquid'
              }`}
            >
              {computerUseRunning ? '停用引擎' : '开启电脑操控'}
            </button>
          </div>
        </div>

        {/* 实时连接诊断 */}
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-3">
          <div className="text-caption text-text-muted">
            {diag ? (
              diag.running ? (
                <span className="inline-flex items-center gap-1.5 text-state-success">
                  <CheckCircle2 size={12} />
                  Helper 通信正常 · 已检测到 {diag.windowCount} 个可操控窗口
                </span>
              ) : (
                <span className="inline-flex items-center gap-1.5 text-state-error">
                  <XCircle size={12} />
                  {diag.error || 'Helper 启动失败'}
                </span>
              )
            ) : (
              <span>点击右侧按钮测试 windows-bridge 连通性与可见窗口列表</span>
            )}
          </div>
          <button
            type="button"
            disabled={diagnosing}
            onClick={() => void handleDiagnose()}
            className="inline-flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface px-2.5 py-1 text-caption font-medium text-text-secondary hover:border-accent/40 hover:text-accent disabled:opacity-40"
          >
            <Activity size={11} />
            {diagnosing ? '检测中…' : '测试连通性'}
          </button>
        </div>

        {diag?.running && diag.sampleWindows.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-1.5">
            {diag.sampleWindows.map((win) => (
              <span key={win} className="inline-flex max-w-[200px] items-center gap-1 truncate rounded-control border border-border-subtle bg-bg-surface px-2 py-0.5 text-caption text-text-secondary">
                <Monitor size={10} className="shrink-0 text-text-muted" />
                <span className="truncate">{win}</span>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* 独立应用隔离舱（国产 Windows 软件不抢屏后台操控） */}
      <IsolatedAppStage onSendPrompt={(prompt) => void handleQuickPrompt(prompt)} />

      {/* 视觉反馈（四边泛光 + 独立虚拟光标）与自适应思考提速 */}
      <div className="space-y-3 rounded-card border border-border-subtle bg-bg-surface-soft p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-text-primary">屏幕泛光、独立虚拟光标与智能提速</div>
            <p className="mt-0.5 text-caption text-text-muted">
              操作桌面时亮起 Codex 风格四边环境泛光与丝滑虚拟光标，并按任务难度自动调节思考强度与光标速度
            </p>
          </div>
          <button
            type="button"
            disabled={previewing || (!overlayEnabled && !virtualCursorEnabled)}
            onClick={() => void handlePreviewOverlay()}
            className="shrink-0 rounded-full border border-border-subtle bg-bg-surface px-3 py-1 text-caption font-medium text-text-secondary transition-colors hover:border-accent/40 hover:text-accent disabled:opacity-40"
          >
            {previewing ? '预览中…' : '预览泛光与光标'}
          </button>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {([
            {
              key: 'overlayEnabled',
              label: '四边环境泛光',
              desc: '屏幕边缘流光呼吸，AI 截屏自动排除',
              on: overlayEnabled,
              toggle: () => patchControl({ overlayEnabled: !overlayEnabled }),
            },
            {
              key: 'virtualCursorEnabled',
              label: '独立虚拟光标',
              desc: '丝滑位移、动作标签与点击波纹',
              on: virtualCursorEnabled,
              toggle: () => patchControl({ virtualCursorEnabled: !virtualCursorEnabled }),
            },
            {
              key: 'adaptiveReasoning',
              label: '自适应思考提速',
              desc: '简单操作自动降档 low，遇错升档自愈',
              on: adaptiveReasoning,
              toggle: () => patchControl({ adaptiveReasoning: !adaptiveReasoning }),
            },
          ] as const).map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={item.toggle}
              className={`rounded-control border p-2.5 text-left transition-colors ${
                item.on
                  ? 'border-accent/40 bg-accent/10'
                  : 'border-border-subtle bg-bg-surface hover:border-border-hover'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className={`text-xs font-medium ${item.on ? 'text-accent' : 'text-text-primary'}`}>
                  {item.label}
                </span>
                <span className={`h-2 w-2 rounded-full ${item.on ? 'bg-accent' : 'bg-border-hover'}`} />
              </div>
              <p className="mt-1 text-caption leading-snug text-text-muted">{item.desc}</p>
            </button>
          ))}
        </div>

        <div className="flex items-center justify-between gap-3 border-t border-border-subtle pt-2.5">
          <span className="text-caption text-text-muted">虚拟光标速度</span>
          <div className="rail-tray inline-flex items-center gap-0.5 p-0.5">
            {([
              { id: 'auto', label: '自动随难度' },
              { id: 'fast', label: '极速' },
              { id: 'normal', label: '标准' },
              { id: 'precise', label: '精准' },
            ] as const).map((sp) => (
              <button
                key={sp.id}
                type="button"
                onClick={() => patchControl({ cursorSpeed: sp.id })}
                className={`rounded-control px-2.5 py-1 text-caption transition-colors ${
                  cursorSpeed === sp.id ? 'rail-active font-medium text-text-primary' : 'text-text-muted hover:text-text-primary'
                }`}
              >
                {sp.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* 操控审批安全档位 */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-text-secondary">
          <ShieldAlert size={13} className="text-accent" />
          <span>操控审批策略</span>
        </div>
        <div className="grid grid-cols-3 gap-2">
          {SAFETY_MODES.map((m) => {
            const active = autoModeLevel === m.id
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setAutoModeLevel(m.id)}
                className={`rounded-card border p-2.5 text-left transition-colors ${
                  active
                    ? 'border-accent bg-accent/10'
                    : 'border-border-subtle bg-bg-surface-soft hover:border-border-hover'
                }`}
              >
                <div className={`text-xs font-semibold ${active ? 'text-accent' : 'text-text-primary'}`}>
                  {m.label}
                </div>
                <p className="mt-1 text-caption leading-relaxed text-text-muted">{m.desc}</p>
              </button>
            )
          })}
        </div>
      </div>

      {/* 快捷操控场景 */}
      <div className="space-y-2">
        <div className="flex items-center gap-1.5 text-xs font-semibold text-text-secondary">
          <Sparkles size={13} className="text-accent" />
          <span>一键发起桌面操控</span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          {QUICK_PROMPTS.map((q) => (
            <button
              key={q.title}
              type="button"
              onClick={() => void handleQuickPrompt(q.prompt)}
              className="rounded-card border border-border-subtle bg-bg-surface p-3 text-left transition-colors hover:border-accent/40 hover:bg-bg-surface-soft"
            >
              <div className="text-xs font-semibold text-text-primary">{q.title}</div>
              <p className="mt-1 text-caption leading-relaxed text-text-muted">{q.desc}</p>
            </button>
          ))}
        </div>
      </div>
    </div>
  )
}
