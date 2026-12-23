import { useState, useRef, useEffect } from 'react'
import { X, Key, Cpu, Users, Wrench, Gauge, Info, History } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import { getActiveCustomProvider } from '@renderer/lib/providers'
import type { AppSettings, TestResult, TransitionAnimationFile } from '@shared/types'
import { FALLBACK_SETTINGS, type TabId, type TestState } from './shared-components'
import { ApiTab } from './ApiTab'
import { ModelTab } from './ModelTab'
import { AgentTab } from './AgentTab'
import { ToolsTab } from './ToolsTab'
import { AppearanceTab } from './AppearanceTab'
import { AboutTab } from './AboutTab'
import { ComputerHistoryView } from '../panels/ComputerCenter/ComputerHistoryView'
import { ComputerControlView } from '../panels/ComputerCenter/ComputerControlView'

const TABS: { id: TabId; label: string; icon: typeof Key }[] = [
  { id: 'api', label: 'API 配置', icon: Key },
  { id: 'model', label: '模型与推理', icon: Cpu },
  { id: 'agent', label: 'Agent 编排', icon: Users },
  { id: 'computer', label: '电脑与历史', icon: History },
  { id: 'tools', label: '工具设置', icon: Wrench },
  { id: 'appearance', label: '外观与数据', icon: Gauge },
  { id: 'about', label: '关于', icon: Info }
]

export function SettingsModal(): React.ReactElement | null {
  const settings = useStore((s) => s.settings)
  const showSettings = useStore((s) => s.showSettings)
  const setShowSettings = useStore((s) => s.setShowSettings)
  const updateSettings = useStore((s) => s.updateSettings)
  const clearAllConversations = useStore((s) => s.clearAllConversations)
  const convoCount = useStore((s) => s.conversations.length)
  const [activeTab, setActiveTab] = useState<TabId>('api')
  const [local, setLocal] = useState<AppSettings>(settings ?? FALLBACK_SETTINGS)
  // localRef 始终指向最新 local — 供事件回调（handleSave）读取，避免闭包捕获旧值
  const localRef = useRef(local)
  localRef.current = local
  const [showKey, setShowKey] = useState(false)

  // 连接测试状态
  const [testState, setTestState] = useState<TestState>('idle')
  const [testResult, setTestResult] = useState<TestResult | null>(null)

  // 导入状态
  const [importMsg, setImportMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  // 转场样式导入/导出
  const [transitionMsg, setTransitionMsg] = useState<{ ok: boolean; text: string } | null>(null)
  const transitionFileRef = useRef<HTMLInputElement>(null)
  const [saveError, setSaveError] = useState<string | null>(null)
  const wasOpenRef = useRef(false)

  // 仅在弹窗从关闭变为打开的瞬间同步一次最新设置，防止打开期间后台 settingsPatch/切审批把正在编辑的表单整份重置
  useEffect(() => {
    if (showSettings && !wasOpenRef.current && settings) {
      setLocal(settings)
      setTestState('idle')
      setTestResult(null)
      setImportMsg(null)
      setTransitionMsg(null)
      setSaveError(null)
    }
    wasOpenRef.current = showSettings
  }, [showSettings, settings])

  // 主题色实时预览：选色时即时生效，关闭弹窗时恢复已保存的颜色
  useEffect(() => {
    if (showSettings) {
      document.documentElement.style.setProperty('--theme-color', local.themeColor)
    } else if (settings?.themeColor) {
      document.documentElement.style.setProperty('--theme-color', settings.themeColor)
    }
  }, [showSettings, local.themeColor, settings?.themeColor])

  if (!showSettings || !settings) return null

  const update = (patch: Partial<AppSettings>): void => {
    setSaveError(null)
    setLocal({ ...local, ...patch })
  }

  const hasChanges = JSON.stringify(local) !== JSON.stringify(settings)

  const requestClose = (): void => {
    if (hasChanges && !window.confirm('当前有未保存的设置更改，确定放弃并关闭吗？')) {
      return
    }
    setShowSettings(false)
  }

  const handleSave = async (): Promise<void> => {
    setSaveError(null)
    // 走 updateSettings 串行保存队列（避免与其他并发保存互相覆盖），并拿到真实落盘结果
    const ok = await updateSettings(localRef.current)
    if (!ok) {
      setSaveError('保存设置失败，请检查磁盘空间或文件权限后重试。')
      return
    }
    setShowSettings(false)
  }

  const handleReset = (): void => {
    if (!window.confirm('确定将通用与外观设置恢复为默认值吗？\n（已保留您的 API Key 与自定义服务商列表，防止误删密钥）')) {
      return
    }
    setLocal({
      ...FALLBACK_SETTINGS,
      apiKey: local.apiKey,
      baseUrl: local.baseUrl,
      providers: local.providers,
      activeProviderId: local.activeProviderId,
      visionApiKey: local.visionApiKey,
      sttApiKey: local.sttApiKey,
    })
    setTestState('idle')
    setTestResult(null)
  }

  // 连接测试 — 按当前选中的活跃服务商（内置 DeepSeek 或自定义第三方服务商）精准路由
  const handleTest = async (): Promise<void> => {
    setTestState('testing')
    setTestResult(null)
    const activeProvider = getActiveCustomProvider(local)
    const apiKey = activeProvider ? activeProvider.apiKey : local.apiKey
    const baseUrl = activeProvider ? activeProvider.baseUrl : local.baseUrl
    const providerId = activeProvider ? activeProvider.id : 'deepseek'
    const result = await window.api.chat.test(apiKey, baseUrl, local.model, providerId)
    setTestResult(result)
    setTestState(result.success ? 'success' : 'error')
  }

  // 导出会话
  const handleExport = (): void => {
    const convos = useStore.getState().conversations
    const data = JSON.stringify(convos, null, 2)
    const blob = new Blob([data], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `ximo-agent-conversations-${new Date().toISOString().slice(0, 10)}.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  // 导入会话（覆写前强制二次确认，防止误选文件覆盖全部历史会话）
  const handleImport = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0]
    if (!file) return
    const reader = new FileReader()
    reader.onload = (): void => {
      try {
        const parsed = JSON.parse(reader.result as string)
        if (!Array.isArray(parsed)) {
          setImportMsg({ ok: false, text: '文件格式错误：不是有效的会话数组' })
          return
        }
        const existingCount = useStore.getState().conversations.length
        if (existingCount > 0) {
          const ok = window.confirm(
            `即将导入 ${parsed.length} 个会话，这会覆盖当前已有的 ${existingCount} 个会话。\n确定继续覆盖导入吗？`
          )
          if (!ok) {
            setImportMsg({ ok: false, text: '已取消导入' })
            return
          }
        }
        // 重建 currentConversationIds — 为每个模式找到最近的会话
        // 否则导入后切换模式时 setMode 会用过期的 ID 查找，导致 UI 空白
        const currentConversationIds: Record<string, string | null> = { office: null, coding: null, design: null }
        for (const mode of ['office', 'coding', 'design']) {
          const latest = parsed
            .filter((c: { mode?: string }) => c.mode === mode)
            .sort((a: { updatedAt?: number }, b: { updatedAt?: number }) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))[0]
          if (latest) currentConversationIds[mode] = latest.id
        }
        useStore.setState({
          conversations: parsed,
          currentConversationId: null,
          currentConversationIds: currentConversationIds as Record<'office' | 'coding' | 'design', string | null>,
        })
        void useStore.getState()._persist()
        setImportMsg({ ok: true, text: `成功导入 ${parsed.length} 个会话` })
      } catch {
        setImportMsg({ ok: false, text: '文件解析失败：不是有效的 JSON' })
      }
    }
    reader.readAsText(file)
    e.target.value = '' // 重置以允许重复导入同一文件
  }

  // 导入转场动画文件（含体积与结构严格校验，防止畸形动画破坏开屏页）
  const handleImportTransition = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0]
    if (!file) return
    if (file.size > 512 * 1024) {
      setTransitionMsg({ ok: false, text: '动画文件过大（超过 512 KB），请检查文件是否正确' })
      e.target.value = ''
      return
    }
    const reader = new FileReader()
    reader.onload = (): void => {
      try {
        const parsed = JSON.parse(reader.result as string) as TransitionAnimationFile
        const validClass = typeof parsed?.particleClass === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(parsed.particleClass)
        const validCss = typeof parsed?.css === 'string' && parsed.css.trim().length > 0 && parsed.css.length <= 200_000
        const validVars = Boolean(parsed?.vars) && typeof parsed.vars === 'object' && !Array.isArray(parsed.vars)
        if (!parsed || typeof parsed !== 'object' || !validClass || !validCss || !validVars) {
          setTransitionMsg({ ok: false, text: '文件格式错误：缺少合法的 particleClass / css / vars 定义' })
          return
        }
        update({
          burstTransitionStyle: 'custom',
          customTransitionAnimation: JSON.stringify(parsed),
        })
        setTransitionMsg({ ok: true, text: `已导入动画"${parsed.name ?? '未命名'}"，样式已切换为自定义` })
      } catch {
        setTransitionMsg({ ok: false, text: '文件解析失败：不是有效的 JSON' })
      }
    }
    reader.readAsText(file)
    e.target.value = ''
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-[6px] animate-fade-in"
      onClick={requestClose}
    >
      <div
        className="glass-panel flex h-[620px] max-h-[85vh] w-[900px] max-w-[94vw] flex-col overflow-hidden animate-fade-scale"
        onClick={(e) => e.stopPropagation()}
      >
        {/* 标题栏 */}
        <div className="flex items-center justify-between border-b border-border-subtle px-6 py-4">
          <div className="flex items-center gap-2.5">
            <h2 className="text-[15px] font-semibold text-text-primary" style={{ letterSpacing: 'var(--tracking-tight)' }}>
              设置
            </h2>
            <span className="rounded-control border border-border-subtle bg-bg-surface-soft px-1.5 py-0.5 font-mono text-[10px] text-text-muted">
              Ctrl+,
            </span>
          </div>
          <button
            type="button"
            onClick={requestClose}
            className="icon-btn rounded-control p-1.5"
            aria-label="关闭设置"
          >
            <X size={16} />
          </button>
        </div>

        <div className="flex min-h-0 flex-1">
          {/* 左侧标签栏 — 与主侧栏一致的纯净平光侧导 */}
          <nav className="w-52 flex-shrink-0 border-r border-border-subtle bg-bg-surface-soft p-3">
            <div className="space-y-0.5">
              {TABS.map((tab) => {
                const Icon = tab.icon
                const isActive = activeTab === tab.id
                return (
                  <button
                    type="button"
                    key={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={`flex w-full items-center gap-2.5 rounded-card px-3 py-2 text-[13px] transition-colors duration-fast ${
                      isActive
                        ? 'border border-border-subtle bg-bg-surface font-semibold text-text-primary'
                        : 'border border-transparent font-medium text-text-secondary hover:bg-bg-hover hover:text-text-primary'
                    }`}
                  >
                    <Icon size={14} strokeWidth={isActive ? 2 : 1.75} className={isActive ? 'text-accent' : 'text-text-muted'} />
                    <span>{tab.label}</span>
                  </button>
                )
              })}
            </div>
          </nav>

          {/* 右侧内容区 */}
          <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
            {activeTab === 'api' && (
              <ApiTab
                local={local}
                update={update}
                showKey={showKey}
                setShowKey={setShowKey}
                testState={testState}
                testResult={testResult}
                onTest={handleTest}
              />
            )}
            {activeTab === 'model' && <ModelTab local={local} update={update} />}
            {activeTab === 'agent' && <AgentTab local={local} update={update} />}
            {activeTab === 'computer' && (
              <div className="space-y-6">
                <ComputerHistoryView onAskDone={() => setShowSettings(false)} />
                <div className="border-t border-border-subtle pt-4">
                  <ComputerControlView onActionStarted={() => setShowSettings(false)} />
                </div>
              </div>
            )}
            {activeTab === 'tools' && <ToolsTab local={local} update={update} />}
            {activeTab === 'appearance' && (
              <AppearanceTab
                local={local}
                update={update}
                onExport={handleExport}
                onImport={handleImport}
                onClearAll={clearAllConversations}
                importMsg={importMsg}
                fileInputRef={fileInputRef}
                convoCount={convoCount}
                transitionFileRef={transitionFileRef}
                transitionMsg={transitionMsg}
                onImportTransition={handleImportTransition}
              />
            )}
            {activeTab === 'about' && <AboutTab />}
          </div>
        </div>

        {/* 底部按钮 */}
        <div className="flex items-center justify-between border-t border-border-subtle bg-bg-surface px-6 py-3.5">
          <button
            type="button"
            onClick={handleReset}
            className="text-xs text-text-muted transition-colors hover:text-text-primary"
          >
            恢复默认
          </button>
          <div className="flex items-center gap-2.5">
            {saveError && (
              <span className="text-xs text-state-error">{saveError}</span>
            )}
            {!saveError && hasChanges && (
              <span className="inline-flex items-center gap-1.5 text-xs text-state-warning">
                <span className="h-1.5 w-1.5 rounded-full bg-state-warning" />
                有未保存的更改
              </span>
            )}
            <button
              type="button"
              onClick={requestClose}
              className="btn-ghost rounded-card px-4 py-2 text-xs font-medium"
            >
              取消
            </button>
            <button
              type="button"
              onClick={handleSave}
              className="btn-liquid rounded-card px-4 py-2 text-xs font-medium"
            >
              保存设置
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
