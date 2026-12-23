import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Monitor, Tablet, Smartphone, Sun, Moon, MousePointerClick,
  Columns2, ShieldCheck, Code2, Send, X, Sparkles, History, Download,
} from 'lucide-react'
import { useStore } from '@renderer/store/useStore'
import type { ChatMessage } from '@shared/types'

interface ArtboardItem {
  id: string
  title: string
  framework: 'html' | 'react'
  viewport: 'desktop' | 'tablet' | 'mobile'
  theme: 'light' | 'dark'
  code: string
  compiledHtml: string
  tokensCss?: string
  updatedAt: number
  version: number
}

interface SelectedElementInfo {
  selector: string
  tag: string
  className: string
  text: string
  outerHTML: string
  styles?: Record<string, string>
}

const VIEWPORT_WIDTHS: Record<'auto' | 'desktop' | 'tablet' | 'mobile', string> = {
  auto: '100%',
  desktop: '1280px',
  tablet: '768px',
  mobile: '390px',
}

/** 将回退提取的普通 HTML 片段包装成带 Click-to-Edit 拾取器的可渲染文档 */
function wrapFallbackHtml(raw: string, theme: 'light' | 'dark'): string {
  const trimmed = raw.trim()
  const inspector = `<script>(function(){let s=false,b=null;function eb(){if(b)return b;b=document.createElement('div');b.id='__ximo_hover_box__';b.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #6366f1;background:rgba(99,102,241,0.12);border-radius:4px;display:none;';document.body.appendChild(b);return b;}window.addEventListener('message',function(e){if(!e.data)return;if(e.data.type==='ximo:select-mode'){s=!!e.data.enabled;document.documentElement.style.cursor=s?'crosshair':'';if(!s&&b)b.style.display='none';}if(e.data.type==='ximo:set-theme'){document.documentElement.classList.toggle('dark',e.data.theme==='dark');}});document.addEventListener('mousemove',function(e){if(!s)return;const t=e.target;if(!t||t===document.body||t.id==='__ximo_hover_box__')return;const r=t.getBoundingClientRect();const x=eb();x.style.display='block';x.style.left=r.left+'px';x.style.top=r.top+'px';x.style.width=r.width+'px';x.style.height=r.height+'px';},true);document.addEventListener('click',function(e){if(!s)return;const t=e.target;if(!t||t.id==='__ximo_hover_box__')return;e.preventDefault();e.stopPropagation();const cs=getComputedStyle(t);window.parent.postMessage({type:'ximo:element-selected',selector:t.tagName.toLowerCase()+(t.id?'#'+t.id:''),tag:t.tagName.toLowerCase(),className:typeof t.className==='string'?t.className:'',text:(t.innerText||'').trim().slice(0,120),outerHTML:(t.outerHTML||'').slice(0,800),styles:{color:cs.color,backgroundColor:cs.backgroundColor,fontSize:cs.fontSize,borderRadius:cs.borderRadius}},'*');},true);})();<\/script>`
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return trimmed.includes('</body>') ? trimmed.replace('</body>', `${inspector}</body>`) : `${trimmed}${inspector}`
  }
  const bg = theme === 'dark' ? '#09090b' : '#ffffff'
  const fg = theme === 'dark' ? '#fafafa' : '#09090b'
  return `<!DOCTYPE html><html lang="zh-CN" class="${theme === 'dark' ? 'dark' : ''}"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><script src="https://cdn.tailwindcss.com"><\/script><script>tailwind.config={darkMode:'class'};<\/script><style>body{margin:0;background:${bg};color:${fg};font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;}</style></head><body class="min-h-screen antialiased">${trimmed}${inspector}</body></html>`
}

/** 从会话消息流提取所有 canvas_artboard 产物（按 ID 保留版本快照），若无则提取最新 HTML 代码块 */
function collectArtboards(messages: ChatMessage[]): { latest: ArtboardItem[]; historyById: Record<string, ArtboardItem[]> } {
  const historyById: Record<string, ArtboardItem[]> = {}

  for (const msg of messages) {
    if (msg.role !== 'assistant' || !msg.toolResults) continue
    for (const tr of msg.toolResults) {
      if (tr.toolName !== 'canvas_artboard' || !tr.success || !tr.metadata) continue
      const list = (tr.metadata as { artboards?: Array<Omit<ArtboardItem, 'version'>> }).artboards
      if (!Array.isArray(list)) continue
      for (const item of list) {
        if (!item?.id || !item.compiledHtml) continue
        const arr = historyById[item.id] ?? []
        arr.push({ ...item, version: arr.length + 1 })
        historyById[item.id] = arr
      }
    }
  }

  const latest = Object.values(historyById).map((arr) => arr[arr.length - 1])
  if (latest.length > 0) return { latest, historyById }

  // 兜底：若模型直接输出了 ```html 代码块，也能直接在活体画布里实时渲染和点选修改
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]
    if (msg.role !== 'assistant' || !msg.content) continue
    const matches = msg.content.match(/```html\s*\n([\s\S]*?)```/g)
    if (matches && matches.length > 0) {
      const code = matches[matches.length - 1].replace(/^```html\s*\n/, '').replace(/```$/, '')
      const fallback: ArtboardItem = {
        id: 'latest-html',
        title: '最新 HTML 预览',
        framework: 'html',
        viewport: 'desktop',
        theme: 'light',
        code,
        compiledHtml: wrapFallbackHtml(code, 'light'),
        updatedAt: msg.timestamp,
        version: 1,
      }
      return { latest: [fallback], historyById: { 'latest-html': [fallback] } }
    }
  }

  return { latest: [], historyById: {} }
}

/**
 * LiveDesignCanvas — Code-Native 活体多画板设计画布（Phase 3 核心）
 *
 * 特性：
 * - 多画板并排横评（Compare Grid）与单画板精修模式自由切换
 * - Desktop / Tablet / Mobile 断点切换 + Light/Dark 零延迟主题热切换
 * - Click-to-Edit 元素定点选中修改（悬浮高亮 + 精确 DOM/CSS 上下文定向发给 Agent）
 * - 画板版本历史快照回溯
 * - 一键运行 `design_visual_verify` 双视口真 DOM 视觉自检
 * - 一键导出代码并无缝切至编程模式继续工程落地
 */
export function LiveDesignCanvas(): React.ReactElement {
  const conversation = useStore((s) => s.getCurrentConversation())
  const sendMessage = useStore((s) => s.sendMessage)
  const isStreaming = useStore((s) => s.isStreaming)
  const projectPath = useStore((s) => s.projectPath)
  const setMode = useStore((s) => s.setMode)

  const { latest: artboards, historyById } = useMemo(
    () => collectArtboards(conversation?.messages ?? []),
    [conversation?.messages]
  )

  const [activeId, setActiveId] = useState<string>('')
  const [selectedVersion, setSelectedVersion] = useState<number | null>(null)
  const [viewport, setViewport] = useState<'auto' | 'desktop' | 'tablet' | 'mobile'>('auto')
  const [theme, setTheme] = useState<'light' | 'dark'>('light')
  const [compareMode, setCompareMode] = useState(false)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedEl, setSelectedEl] = useState<SelectedElementInfo | null>(null)
  const [editPrompt, setEditPrompt] = useState('')
  const [toast, setToast] = useState<string | null>(null)

  const iframeRefs = useRef<Record<string, HTMLIFrameElement | null>>({})

  const currentBoard = useMemo(() => {
    if (artboards.length === 0) return null
    const base = artboards.find((a) => a.id === activeId) ?? artboards[artboards.length - 1]
    if (selectedVersion !== null) {
      const hist = historyById[base.id]
      const hit = hist?.find((h) => h.version === selectedVersion)
      if (hit) return hit
    }
    return base
  }, [artboards, activeId, selectedVersion, historyById])

  // 当新画板到达时自动切换焦点并重置历史版本
  useEffect(() => {
    if (artboards.length > 0 && !artboards.some((a) => a.id === activeId)) {
      setActiveId(artboards[artboards.length - 1].id)
      setSelectedVersion(null)
    }
  }, [artboards, activeId])

  // 同步 Click-to-Edit 选择模式和主题到所有可见 iframe
  useEffect(() => {
    for (const frame of Object.values(iframeRefs.current)) {
      frame?.contentWindow?.postMessage({ type: 'ximo:select-mode', enabled: selectMode }, '*')
      frame?.contentWindow?.postMessage({ type: 'ximo:set-theme', theme }, '*')
    }
  }, [selectMode, theme, currentBoard?.updatedAt, compareMode])

  // 监听来自 iframe 的元素点选事件
  useEffect(() => {
    const onMessage = (ev: MessageEvent): void => {
      const data = ev.data as { type?: string } & Partial<SelectedElementInfo>
      if (data?.type === 'ximo:element-selected' && data.selector) {
        setSelectedEl({
          selector: data.selector,
          tag: data.tag || 'div',
          className: data.className || '',
          text: data.text || '',
          outerHTML: data.outerHTML || '',
          styles: data.styles,
        })
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  const showToast = (msg: string): void => {
    setToast(msg)
    setTimeout(() => setToast(null), 2500)
  }

  const handleTargetedEdit = async (): Promise<void> => {
    if (!selectedEl || !editPrompt.trim() || !currentBoard || isStreaming) return
    const prompt = [
      `[Click-to-Edit 元素定点微调 · 画板 \`${currentBoard.id}\` (${currentBoard.title})]`,
      `仅修改下方选中的元素，**严禁破坏或重写页面其他区域**，修改后用 \`canvas_artboard(action="render", id="${currentBoard.id}", ...)\` 原地热更新画板：`,
      '',
      `- 元素路径：\`${selectedEl.selector}\` (\`<${selectedEl.tag}>\`)`,
      selectedEl.text ? `- 元素文本：${selectedEl.text}` : '',
      selectedEl.styles ? `- 当前样式：${JSON.stringify(selectedEl.styles)}` : '',
      `- 元素源码片段：\n\`\`\`html\n${selectedEl.outerHTML}\n\`\`\``,
      '',
      `**我的修改要求**：${editPrompt.trim()}`,
    ].filter(Boolean).join('\n')

    setEditPrompt('')
    setSelectedEl(null)
    setSelectMode(false)
    await sendMessage(prompt, { skipNetworkHint: true })
  }

  const handleVisualVerify = async (): Promise<void> => {
    if (!currentBoard || isStreaming) return
    await sendMessage(
      `请对当前画板「${currentBoard.title}」(id: \`${currentBoard.id}\`) 调用 \`design_visual_verify\` 做 Desktop(1440px) + Mobile(390px) 双视口真 DOM 实测与原生视觉复核；若发现溢出、对比度不足或布局瑕疵，请直接修复并用 \`canvas_artboard\` 更新画板。`,
      { skipNetworkHint: true }
    )
  }

  const handleExportToProject = async (): Promise<void> => {
    if (!currentBoard) return
    if (projectPath) {
      const ext = currentBoard.framework === 'react' ? 'tsx' : 'html'
      const safeName = currentBoard.id.replace(/[^a-zA-Z0-9_-]/g, '-') || 'design-export'
      const targetPath = `${projectPath.replace(/[\\/]+$/, '')}/ximo-design/${safeName}.${ext}`
      const res = await window.api.fs.writeFile(targetPath, currentBoard.code)
      if (currentBoard.tokensCss) {
        await window.api.fs.writeFile(`${projectPath.replace(/[\\/]+$/, '')}/ximo-design/tokens.css`, currentBoard.tokensCss)
      }
      if (res.success) {
        showToast(`已写入 ${safeName}.${ext}`)
        if (window.confirm(`已导出到 ${targetPath}。\n是否立即切换到「编程模式」继续接入业务逻辑？`)) {
          setMode('coding')
        }
        return
      }
    }
    // 无绑定项目时直接下载 HTML/TSX 文件
    const blob = new Blob([currentBoard.framework === 'react' ? currentBoard.code : currentBoard.compiledHtml], {
      type: 'text/plain;charset=utf-8',
    })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${currentBoard.id}.${currentBoard.framework === 'react' ? 'tsx' : 'html'}`
    a.click()
    URL.revokeObjectURL(url)
    showToast('已下载设计源码')
  }

  if (artboards.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-panel border border-border-subtle bg-bg-surface text-accent">
          <Sparkles size={20} />
        </div>
        <p className="text-xs font-semibold text-text-primary">Code-Native 活体设计画布</p>
        <p className="mt-1.5 max-w-[230px] text-caption leading-relaxed text-text-muted">
          在左侧描述你想要的页面、组件或 3 套风格方案，Agent 将直接在此实时渲染可交互原型，并支持多画板对比与 Click-to-Edit 点选精修。
        </p>
      </div>
    )
  }

  const versions = currentBoard ? (historyById[currentBoard.id] ?? [currentBoard]) : []

  return (
    <div className="flex h-full w-full flex-col overflow-hidden">
      {/* ── 顶部设计画布控制栏 ── */}
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border-subtle bg-bg-surface px-2 py-1.5">
        {/* 视口断点切换 */}
        <div className="flex items-center rounded-control border border-border-subtle bg-bg-surface-soft p-0.5">
          {([
            { id: 'auto', icon: Monitor, title: '自适应宽度' },
            { id: 'tablet', icon: Tablet, title: '平板 768px' },
            { id: 'mobile', icon: Smartphone, title: '手机 390px' },
          ] as const).map((v) => {
            const IconCmp = v.icon
            return (
              <button
                key={v.id}
                type="button"
                onClick={() => setViewport(v.id)}
                title={v.title}
                className={`rounded p-1 transition-colors ${viewport === v.id ? 'bg-bg-surface text-accent shadow-xs' : 'text-text-muted hover:text-text-primary'}`}
              >
                <IconCmp size={12} />
              </button>
            )
          })}
        </div>

        {/* 明暗主题切换 */}
        <button
          type="button"
          onClick={() => setTheme((t) => (t === 'light' ? 'dark' : 'light'))}
          className="icon-btn rounded-control border border-border-subtle p-1"
          title={`切换画布为${theme === 'light' ? '暗色' : '亮色'}主题`}
        >
          {theme === 'light' ? <Moon size={12} /> : <Sun size={12} />}
        </button>

        {/* Click-to-Edit 点选修改开关 */}
        <button
          type="button"
          onClick={() => { setSelectMode((v) => !v); if (selectMode) setSelectedEl(null) }}
          className={`flex items-center gap-1 rounded-control border px-2 py-1 text-[11px] font-medium transition-colors ${
            selectMode
              ? 'border-accent bg-accent text-white'
              : 'border-border-subtle bg-bg-surface-soft text-text-secondary hover:text-accent'
          }`}
          title="开启后点击画布中任意元素即可定向修改"
        >
          <MousePointerClick size={11.5} />
          点选改
        </button>

        {/* 多画板并排对比开关 */}
        {artboards.length > 1 && (
          <button
            type="button"
            onClick={() => setCompareMode((v) => !v)}
            className={`flex items-center gap-1 rounded-control border px-2 py-1 text-[11px] font-medium transition-colors ${
              compareMode
                ? 'border-accent/40 bg-accent/12 text-accent'
                : 'border-border-subtle bg-bg-surface-soft text-text-secondary hover:text-text-primary'
            }`}
            title="并排对比所有画板"
          >
            <Columns2 size={11.5} />
            对比({artboards.length})
          </button>
        )}

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            disabled={isStreaming}
            onClick={() => void handleVisualVerify()}
            className="flex items-center gap-1 rounded-control border border-border-subtle bg-bg-surface-soft px-2 py-1 text-[11px] text-text-secondary hover:border-accent/40 hover:text-accent disabled:opacity-40"
            title="双视口真 DOM 几何/WCAG 对比度自检 + 原生 ViT 视觉自愈"
          >
            <ShieldCheck size={11.5} />
            自检
          </button>
          <button
            type="button"
            onClick={() => void handleExportToProject()}
            className="flex items-center gap-1 rounded-control border border-accent/30 bg-accent/10 px-2 py-1 text-[11px] font-medium text-accent hover:bg-accent/15"
            title={projectPath ? '导出代码到项目目录并可切至编程模式' : '下载源码文件'}
          >
            {projectPath ? <Code2 size={11.5} /> : <Download size={11.5} />}
            导出
          </button>
        </div>
      </div>

      {/* ── 画板切换条 + 版本快照选择 ── */}
      {!compareMode && (
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto border-b border-border-subtle bg-bg-surface-soft px-2 py-1">
          {artboards.map((b) => (
            <button
              key={b.id}
              type="button"
              onClick={() => { setActiveId(b.id); setSelectedVersion(null) }}
              className={`shrink-0 rounded-control px-2 py-0.5 text-[11px] transition-colors ${
                currentBoard?.id === b.id
                  ? 'bg-accent/15 font-medium text-accent'
                  : 'text-text-muted hover:bg-bg-hover hover:text-text-primary'
              }`}
            >
              {b.title}
            </button>
          ))}
          {versions.length > 1 && (
            <div className="ml-auto flex shrink-0 items-center gap-1 text-[11px] text-text-muted">
              <History size={11} />
              {versions.map((v) => (
                <button
                  key={v.version}
                  type="button"
                  onClick={() => setSelectedVersion(v.version)}
                  className={`rounded px-1.5 py-0.5 font-mono ${
                    currentBoard?.version === v.version ? 'bg-accent/15 text-accent font-semibold' : 'hover:bg-bg-hover'
                  }`}
                >
                  v{v.version}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {toast && (
        <div className="shrink-0 bg-accent/12 px-3 py-1 text-center text-caption font-medium text-accent">{toast}</div>
      )}

      {/* ── 活体画布渲染区 ── */}
      <div
        className="relative min-h-0 flex-1 overflow-auto p-3"
        style={{
          backgroundImage: 'radial-gradient(circle, var(--border-subtle) 1px, transparent 1px)',
          backgroundSize: '18px 18px',
        }}
      >
        {compareMode ? (
          <div className="grid h-full min-h-[420px] grid-cols-1 gap-3 lg:grid-cols-2">
            {artboards.map((board) => (
              <div key={board.id} className="flex flex-col overflow-hidden rounded-panel border border-border bg-bg-surface shadow-sm">
                <div className="flex items-center justify-between border-b border-border-subtle px-2.5 py-1.5">
                  <span className="truncate text-xs font-medium text-text-primary">{board.title}</span>
                  <button
                    type="button"
                    onClick={() => { setActiveId(board.id); setCompareMode(false) }}
                    className="text-caption text-accent hover:underline"
                  >
                    精修此方案
                  </button>
                </div>
                <iframe
                  ref={(el) => { iframeRefs.current[board.id] = el }}
                  title={board.title}
                  sandbox="allow-scripts allow-forms allow-modals"
                  srcDoc={board.compiledHtml}
                  className="min-h-[340px] w-full flex-1 border-0 bg-white"
                />
              </div>
            ))}
          </div>
        ) : currentBoard && (
          <div className="mx-auto flex h-full flex-col items-center">
            <div
              style={{ width: VIEWPORT_WIDTHS[viewport], maxWidth: '100%' }}
              className="flex h-full min-h-[460px] flex-col overflow-hidden rounded-panel border border-border bg-white shadow-sm transition-[width] duration-200"
            >
              <iframe
                ref={(el) => { iframeRefs.current[currentBoard.id] = el }}
                key={`${currentBoard.id}-v${currentBoard.version}-${currentBoard.updatedAt}`}
                title={currentBoard.title}
                sandbox="allow-scripts allow-forms allow-modals"
                srcDoc={currentBoard.compiledHtml}
                onLoad={() => {
                  const frame = iframeRefs.current[currentBoard.id]
                  frame?.contentWindow?.postMessage({ type: 'ximo:select-mode', enabled: selectMode }, '*')
                  frame?.contentWindow?.postMessage({ type: 'ximo:set-theme', theme }, '*')
                }}
                className="h-full w-full flex-1 border-0"
              />
            </div>
          </div>
        )}
      </div>

      {/* ── Click-to-Edit 悬浮定向修改输入条 ── */}
      {selectedEl && (
        <div className="shrink-0 border-t border-accent/30 bg-bg-surface p-2.5 shadow-lg">
          <div className="mb-1.5 flex items-center justify-between gap-2">
            <span className="truncate font-mono text-[11px] font-medium text-accent">
              已选中 &lt;{selectedEl.tag}&gt; {selectedEl.selector}
            </span>
            <button onClick={() => setSelectedEl(null)} className="icon-btn rounded p-0.5"><X size={12} /></button>
          </div>
          <div className="flex items-center gap-1.5">
            <input
              value={editPrompt}
              onChange={(e) => setEditPrompt(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void handleTargetedEdit() }}
              placeholder="输入对这个元素的修改意见（如：加大圆角、换渐变按钮）…"
              className="flex-1 rounded-control border border-border bg-bg-base px-2.5 py-1.5 text-xs text-text-primary placeholder:text-text-muted focus-ring"
              autoFocus
            />
            <button
              type="button"
              disabled={!editPrompt.trim() || isStreaming}
              onClick={() => void handleTargetedEdit()}
              className="flex items-center gap-1 rounded-control bg-accent px-2.5 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-40"
            >
              <Send size={12} />
              微调
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
