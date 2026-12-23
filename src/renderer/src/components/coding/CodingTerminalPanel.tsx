import { useEffect, useRef, useState, useCallback } from 'react'
import { Play, Trash2, Loader2, Terminal as TerminalIcon, Globe, RefreshCw } from 'lucide-react'
import { useStore } from '@renderer/store/useStore'

interface CmdEntry {
  id: number
  command: string
  stdout: string
  stderr: string
  exitCode: number
  detectedUrl?: string
}

const PRIORITY_SCRIPTS = ['typecheck', 'test', 'lint', 'build', 'dev', 'start']

/**
 * CodingTerminalPanel — 编程模式右栏「终端 & 脚本」面板
 *
 * - 自动读取当前项目 `package.json` 的 scripts，提供零 LLM 消耗的一键运行芯片；
 * - 支持任意命令本地即时执行（内置 PowerShell 7 优先）；
 * - 自动从输出中嗅探 `http://localhost:PORT` 链接，点击一键在内置浏览器打开调试。
 */
export function CodingTerminalPanel(): React.ReactElement {
  const projectPath = useStore((s) => s.projectPath)
  const browserOpen = useStore((s) => s.browserOpen)
  const toggleBrowser = useStore((s) => s.toggleBrowser)
  const setBrowserUrl = useStore((s) => s.setBrowserUrl)
  const [command, setCommand] = useState('')
  const [running, setRunning] = useState(false)
  const [entries, setEntries] = useState<CmdEntry[]>([])
  const [scripts, setScripts] = useState<Record<string, string>>({})
  const [pm, setPm] = useState<'npm' | 'pnpm' | 'yarn'>('npm')
  const scrollRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const loadScripts = useCallback(async () => {
    if (!projectPath) {
      setScripts({})
      return
    }
    try {
      const res = await window.api.project.scripts(projectPath)
      if (res.success) {
        setScripts(res.scripts)
        setPm(res.packageManager)
      }
    } catch {
      setScripts({})
    }
  }, [projectPath])

  useEffect(() => {
    void loadScripts()
  }, [loadScripts])

  useEffect(() => {
    const el = scrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [entries, running])

  const executeCmd = useCallback(async (rawCmd: string) => {
    const cmd = rawCmd.trim()
    if (!cmd || running) return
    setRunning(true)
    try {
      const result = await window.api.terminal.execute(cmd, projectPath || undefined)
      const combined = `${result.stdout}\n${result.stderr}`
      const urlMatch = combined.match(/https?:\/\/(?:localhost|127\.0\.0\.1):\d+(?:\/[^\s]*)?/i)
      setEntries((prev) => [
        ...prev,
        { id: Date.now(), command: cmd, ...result, detectedUrl: urlMatch?.[0] },
      ])
    } catch (e) {
      setEntries((prev) => [
        ...prev,
        { id: Date.now(), command: cmd, stdout: '', stderr: (e as Error).message, exitCode: -1 },
      ])
    } finally {
      setRunning(false)
      inputRef.current?.focus()
    }
  }, [projectPath, running])

  // 响应顶栏「一键运行」按钮事件
  useEffect(() => {
    const handler = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ tab?: string; autoRun?: boolean }>).detail
      if (detail?.tab === 'terminal' && detail?.autoRun) {
        const preferred = ['typecheck', 'test', 'build'].find((k) => Boolean(scripts[k]))
        const cmd = preferred ? `${pm} run ${preferred}` : 'git status'
        void executeCmd(cmd)
      }
    }
    window.addEventListener('ximo:coding-open-tab', handler)
    return () => window.removeEventListener('ximo:coding-open-tab', handler)
  }, [scripts, pm, executeCmd])

  const sortedScriptNames = Object.keys(scripts).sort((a, b) => {
    const ia = PRIORITY_SCRIPTS.indexOf(a)
    const ib = PRIORITY_SCRIPTS.indexOf(b)
    if (ia !== -1 && ib !== -1) return ia - ib
    if (ia !== -1) return -1
    if (ib !== -1) return 1
    return a.localeCompare(b)
  })

  return (
    <div className="flex h-full w-full flex-col">
      {/* 顶部目录 + 操作 */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <TerminalIcon size={12.5} className="shrink-0 text-accent" />
          <span className="truncate font-mono text-caption text-text-muted" title={projectPath || '默认目录'}>
            {projectPath ? projectPath.split(/[/\\]/).pop() : '未打开项目'}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button onClick={() => void loadScripts()} className="icon-btn rounded-control p-1" title="刷新脚本">
            <RefreshCw size={12} />
          </button>
          {entries.length > 0 && (
            <button onClick={() => setEntries([])} className="icon-btn rounded-control p-1" title="清空输出">
              <Trash2 size={12} />
            </button>
          )}
        </div>
      </div>

      {/* 一键运行 package.json 脚本条 */}
      {sortedScriptNames.length > 0 && (
        <div className="flex shrink-0 flex-wrap gap-1 border-b border-border-subtle bg-bg-surface-soft px-3 py-2">
          {sortedScriptNames.slice(0, 8).map((name) => (
            <button
              key={name}
              type="button"
              disabled={running}
              onClick={() => void executeCmd(`${pm} run ${name}`)}
              title={scripts[name]}
              className="flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface px-2 py-0.5 font-mono text-[11px] text-text-secondary transition-colors hover:border-accent/40 hover:text-accent disabled:opacity-40"
            >
              <Play size={9.5} />
              {name}
            </button>
          ))}
        </div>
      )}

      {/* 输出日志区 */}
      <div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto px-3 py-2 font-mono text-caption leading-relaxed">
        {entries.length === 0 && !running && (
          <p className="text-text-muted">
            本地直连终端（0 LLM 消耗）。点击上方脚本或输入命令（如 <span className="text-text-secondary">npm run typecheck</span>、<span className="text-text-secondary">git log -5 --oneline</span>）。
          </p>
        )}
        {entries.map((e) => (
          <div key={e.id} className="mb-3 rounded-card border border-border-subtle bg-bg-surface-soft p-2">
            <div className="flex items-center justify-between gap-2 text-accent">
              <span className="truncate"><span className="text-text-muted">$ </span>{e.command}</span>
              <span className={`shrink-0 text-[10px] ${e.exitCode === 0 ? 'text-state-success' : 'text-state-error'}`}>
                exit {e.exitCode}
              </span>
            </div>
            {e.stdout && <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-all text-text-secondary">{e.stdout}</pre>}
            {e.stderr && <pre className="mt-1 max-h-40 overflow-auto whitespace-pre-wrap break-all text-state-error">{e.stderr}</pre>}
            {e.detectedUrl && (
              <button
                type="button"
                onClick={() => {
                  setBrowserUrl(e.detectedUrl!)
                  if (!browserOpen) toggleBrowser()
                }}
                className="mt-1.5 flex items-center gap-1 rounded-control border border-accent/30 bg-accent/10 px-2 py-0.5 text-[11px] text-accent hover:bg-accent/15"
              >
                <Globe size={11} />
                预览 {e.detectedUrl}
              </button>
            )}
          </div>
        ))}
        {running && (
          <div className="flex items-center gap-1.5 text-text-muted">
            <Loader2 size={11.5} className="animate-spin text-accent" />命令执行中…
          </div>
        )}
      </div>

      {/* 命令输入框 */}
      <div className="flex shrink-0 items-center gap-1.5 border-t border-border-subtle px-2.5 py-2">
        <span className="font-mono text-caption text-text-muted">$</span>
        <input
          ref={inputRef}
          value={command}
          onChange={(e) => setCommand(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const cur = command
              setCommand('')
              void executeCmd(cur)
            }
          }}
          placeholder="输入命令后回车执行…"
          spellCheck={false}
          className="flex-1 bg-transparent font-mono text-caption text-text-primary placeholder:text-text-muted focus-ring"
        />
        <button
          type="button"
          onClick={() => {
            const cur = command
            setCommand('')
            void executeCmd(cur)
          }}
          disabled={!command.trim() || running}
          className="chip flex items-center gap-1 px-2 py-0.5 text-caption text-text-secondary hover:text-accent disabled:opacity-40"
          title="执行"
        >
          <Play size={11} />
        </button>
      </div>
    </div>
  )
}
