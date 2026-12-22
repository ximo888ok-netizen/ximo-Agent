import { useState } from 'react'
import { BellRing, Send, CheckCircle2, AlertCircle } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'

type ImPlatform = 'feishu' | 'dingtalk' | 'wecom'

const PLATFORM_OPTIONS: Array<{ id: ImPlatform; label: string; placeholder: string }> = [
  { id: 'feishu', label: '飞书', placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...' },
  { id: 'dingtalk', label: '钉钉', placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...' },
  { id: 'wecom', label: '企业微信', placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...' },
]

/** 国产 IM 远程审批与任务汇报桥接配置卡（飞书 / 钉钉 / 企微） */
export function ImBridgeCard(): React.ReactElement {
  const settings = useStore((s) => s.settings)
  const updateSettings = useStore((s) => s.updateSettings)
  const current = settings?.imBridge

  const [enabled, setEnabled] = useState(current?.enabled ?? false)
  const [platform, setPlatform] = useState<ImPlatform>(current?.platform ?? 'feishu')
  const [webhookUrl, setWebhookUrl] = useState(current?.webhookUrl ?? '')
  const [secret, setSecret] = useState(current?.secret ?? '')
  const [testing, setTesting] = useState(false)
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null)

  const saveConfig = async (nextEnabled = enabled): Promise<void> => {
    await updateSettings({
      imBridge: {
        enabled: nextEnabled,
        platform,
        webhookUrl: webhookUrl.trim(),
        secret: secret.trim() || undefined,
      },
    })
  }

  const handleToggle = (): void => {
    const next = !enabled
    setEnabled(next)
    void saveConfig(next)
  }

  const handleTest = async (): Promise<void> => {
    if (!webhookUrl.trim()) {
      setFeedback({ ok: false, text: '请先填写 Webhook 地址' })
      return
    }
    setTesting(true)
    setFeedback(null)
    try {
      await saveConfig(enabled)
      const res = await window.api.agentSystem.testImBridge({
        enabled: true,
        platform,
        webhookUrl: webhookUrl.trim(),
        secret: secret.trim() || undefined,
      })
      setFeedback({ ok: res.ok, text: res.ok ? '测试推送成功' : (res.error || '测试推送失败') })
    } catch (e) {
      setFeedback({ ok: false, text: (e as Error).message })
    } finally {
      setTesting(false)
    }
  }

  const activeMeta = PLATFORM_OPTIONS.find((p) => p.id === platform) ?? PLATFORM_OPTIONS[0]

  return (
    <div className="flex flex-col gap-2 rounded-card border border-border-subtle bg-bg-surface-soft px-3 py-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 text-caption font-medium text-text-secondary">
          <BellRing size={12} className="text-accent" />
          <span>飞书 / 钉钉 / 企微远程审批与汇报</span>
        </div>
        <button
          type="button"
          onClick={handleToggle}
          className={`relative h-4 w-8 shrink-0 rounded-full transition-colors ${enabled ? 'bg-accent' : 'bg-bg-hover'}`}
          aria-label="开关 IM 远程桥接"
        >
          <span className={`absolute top-0.5 h-3 w-3 rounded-full bg-white transition-all ${enabled ? 'left-4' : 'left-0.5'}`} />
        </button>
      </div>

      <div className="flex items-center gap-1.5">
        {PLATFORM_OPTIONS.map((opt) => (
          <button
            key={opt.id}
            type="button"
            onClick={() => setPlatform(opt.id)}
            className={`rounded-control px-2 py-1 text-caption transition-colors ${
              platform === opt.id ? 'bg-accent/15 font-medium text-accent' : 'bg-bg-surface text-text-muted hover:text-text-primary'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      <input
        value={webhookUrl}
        onChange={(e) => setWebhookUrl(e.target.value)}
        onBlur={() => void saveConfig()}
        placeholder={activeMeta.placeholder}
        className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
      />

      {platform !== 'wecom' && (
        <input
          type="password"
          value={secret}
          onChange={(e) => setSecret(e.target.value)}
          onBlur={() => void saveConfig()}
          placeholder="签名密钥（可选，开启加签校验时填写）"
          className="rounded-control border border-border-subtle bg-bg-input px-2 py-1.5 text-xs text-text-primary outline-none placeholder:text-text-quaternary focus:border-accent/40"
        />
      )}

      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-caption text-text-muted">
          后台触发敏感审批或任务完成时自动推送卡片，支持远程回调审批
        </span>
        <button
          type="button"
          onClick={() => void handleTest()}
          disabled={testing || !webhookUrl.trim()}
          className="flex shrink-0 items-center gap-1 rounded-control border border-border-subtle bg-bg-surface px-2.5 py-1 text-caption font-medium text-text-secondary transition-colors hover:border-accent/40 hover:text-accent disabled:opacity-40"
        >
          <Send size={11} />
          {testing ? '发送中…' : '测试推送'}
        </button>
      </div>

      {feedback && (
        <div className={`flex items-center gap-1.5 text-caption ${feedback.ok ? 'text-state-success' : 'text-state-error'}`}>
          {feedback.ok ? <CheckCircle2 size={12} /> : <AlertCircle size={12} />}
          <span>{feedback.text}</span>
        </div>
      )}
    </div>
  )
}
