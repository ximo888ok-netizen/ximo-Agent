import type { Tool } from '@main/tools/Tool'
import type { ToolDefinition, ToolCall, ToolResult, StreamChunk } from '@shared/types'

export interface ArtboardPayload {
  id: string
  title: string
  framework: 'html' | 'react'
  viewport: 'desktop' | 'tablet' | 'mobile'
  theme: 'light' | 'dark'
  code: string
  compiledHtml: string
  tokensCss?: string
  updatedAt: number
}

/** 将 HTML 或 React(TSX/JSX) 编译组装为可在右栏活体画布零延迟渲染的自包含文档 */
export async function buildLiveArtboardHtml(opts: {
  code: string
  framework: 'html' | 'react'
  theme: 'light' | 'dark'
  tokensCss?: string
}): Promise<string> {
  const { code, framework, theme, tokensCss } = opts
  const trimmed = code.trim()
  const isFullHtml = /^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)

  const themeClass = theme === 'dark' ? 'dark' : ''
  const baseBg = theme === 'dark' ? '#09090b' : '#ffffff'
  const baseFg = theme === 'dark' ? '#fafafa' : '#09090b'
  const tokenBlock = tokensCss ? `<style id="ximo-design-tokens">${tokensCss}</style>` : ''

  // 注入轻量 Click-to-Edit DOM 拾取脚本（默认休眠，仅当父窗口 postMessage 激活 selectMode 时响应）
  const inspectorScript = `<script>
(function(){
  let selecting = false;
  let hoverBox = null;
  function ensureBox(){
    if (hoverBox) return hoverBox;
    hoverBox = document.createElement('div');
    hoverBox.id = '__ximo_hover_box__';
    hoverBox.style.cssText = 'position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #6366f1;background:rgba(99,102,241,0.12);border-radius:4px;transition:all 60ms ease;display:none;';
    document.body.appendChild(hoverBox);
    return hoverBox;
  }
  function cssPath(el){
    const parts = [];
    let cur = el;
    while (cur && cur.nodeType === 1 && parts.length < 5) {
      let s = cur.tagName.toLowerCase();
      if (cur.id) { s += '#' + cur.id; parts.unshift(s); break; }
      const cls = typeof cur.className === 'string' ? cur.className.trim().split(/\\s+/).filter(Boolean).slice(0, 2) : [];
      if (cls.length) s += '.' + cls.join('.');
      parts.unshift(s);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  }
  window.addEventListener('message', function(ev){
    if (!ev.data || typeof ev.data !== 'object') return;
    if (ev.data.type === 'ximo:select-mode') {
      selecting = Boolean(ev.data.enabled);
      document.documentElement.style.cursor = selecting ? 'crosshair' : '';
      if (!selecting && hoverBox) hoverBox.style.display = 'none';
    }
    if (ev.data.type === 'ximo:set-theme') {
      document.documentElement.classList.toggle('dark', ev.data.theme === 'dark');
    }
    if (ev.data.type === 'ximo:set-tokens' && typeof ev.data.css === 'string') {
      let el = document.getElementById('ximo-live-tokens');
      if (!el) { el = document.createElement('style'); el.id = 'ximo-live-tokens'; document.head.appendChild(el); }
      el.textContent = ev.data.css;
    }
  });
  document.addEventListener('mousemove', function(e){
    if (!selecting) return;
    const t = e.target;
    if (!t || t === document.body || t === document.documentElement || t.id === '__ximo_hover_box__') return;
    const rect = t.getBoundingClientRect();
    const box = ensureBox();
    box.style.display = 'block';
    box.style.left = rect.left + 'px';
    box.style.top = rect.top + 'px';
    box.style.width = rect.width + 'px';
    box.style.height = rect.height + 'px';
  }, true);
  document.addEventListener('click', function(e){
    if (!selecting) return;
    const t = e.target;
    if (!t || t.id === '__ximo_hover_box__') return;
    e.preventDefault();
    e.stopPropagation();
    const cs = window.getComputedStyle(t);
    window.parent.postMessage({
      type: 'ximo:element-selected',
      selector: cssPath(t),
      tag: t.tagName.toLowerCase(),
      className: typeof t.className === 'string' ? t.className : '',
      text: (t.innerText || '').trim().slice(0, 120),
      outerHTML: (t.outerHTML || '').slice(0, 800),
      styles: {
        color: cs.color,
        backgroundColor: cs.backgroundColor,
        fontSize: cs.fontSize,
        borderRadius: cs.borderRadius,
        padding: cs.padding,
      }
    }, '*');
  }, true);
})();
<\/script>`

  if (framework === 'html') {
    if (isFullHtml) {
      // 在 </body> 前注入 Click-to-Edit 脚本和 Tokens
      const withTokens = tokenBlock && trimmed.includes('</head>')
        ? trimmed.replace('</head>', `${tokenBlock}\n</head>`)
        : trimmed
      return withTokens.includes('</body>')
        ? withTokens.replace('</body>', `${inspectorScript}\n</body>`)
        : `${withTokens}\n${inspectorScript}`
    }
    return `<!DOCTYPE html>
<html lang="zh-CN" class="${themeClass}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <script src="https://cdn.tailwindcss.com"><\/script>
  <script>tailwind.config = { darkMode: 'class' };<\/script>
  ${tokenBlock}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: ${baseBg}; color: ${baseFg}; }
  </style>
</head>
<body class="min-h-screen antialiased">
  ${trimmed}
  ${inspectorScript}
</body>
</html>`
  }

  // React / TSX 模式：使用项目内置 esbuild 将 TSX 瞬时编译为可执行 JS（<20ms）
  let compiledJs = ''
  try {
    const esbuild = await import('esbuild')
    // 将常见的 import 改写为沙箱全局 React / Lucide 挂载，保证组件脱离 bundler 也能稳定运行
    const normalizedSrc = trimmed
      .replace(/^\s*import\s+React\s*(?:,\s*\{([^}]+)\})?\s+from\s+['"]react['"];?\s*$/gm, (_m, hooks) => {
        return hooks ? `const { ${hooks} } = React;` : ''
      })
      .replace(/^\s*import\s+\{([^}]+)\}\s+from\s+['"]react['"];?\s*$/gm, 'const { $1 } = React;')
      .replace(/^\s*import\s+\{([^}]+)\}\s+from\s+['"]lucide-react['"];?\s*$/gm, 'const { $1 } = window.__XIMO_ICONS__;')
      .replace(/^\s*import\s+.*?;?\s*$/gm, '')
      .replace(/export\s+default\s+function\s+(\w+)/g, 'window.__XIMO_APP__ = function $1')
      .replace(/export\s+default\s+/g, 'window.__XIMO_APP__ = ')
      .replace(/^\s*export\s+(?=(?:const|let|var|function|class)\b)/gm, '')

    const res = await esbuild.transform(normalizedSrc, {
      loader: 'tsx',
      jsx: 'transform',
      jsxFactory: 'React.createElement',
      jsxFragment: 'React.Fragment',
      target: 'es2020',
    })
    compiledJs = res.code
  } catch (e) {
    const errMsg = (e as Error).message.replace(/</g, '&lt;')
    return `<!DOCTYPE html><html><body style="padding:24px;font-family:monospace;color:#f43f5e;background:#09090b;"><h3>TSX 编译失败</h3><pre>${errMsg}</pre></body></html>`
  }

  return `<!DOCTYPE html>
<html lang="zh-CN" class="${themeClass}">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <script src="https://cdn.tailwindcss.com"><\/script>
  <script>tailwind.config = { darkMode: 'class' };<\/script>
  <script crossorigin src="https://unpkg.com/react@18/umd/react.production.min.js"><\/script>
  <script crossorigin src="https://unpkg.com/react-dom@18/umd/react-dom.production.min.js"><\/script>
  ${tokenBlock}
  <style>
    *, *::before, *::after { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: ${baseBg}; color: ${baseFg}; }
  </style>
</head>
<body class="min-h-screen antialiased">
  <div id="root"></div>
  <script>
    // 兜底轻量 Icon Proxy — 防止未加载 icon 导致组件崩溃
    window.__XIMO_ICONS__ = new Proxy({}, {
      get: function(_t, name){
        return function IconStub(props){
          const sz = (props && props.size) || 16;
          return React.createElement('svg', {
            width: sz, height: sz, viewBox: '0 0 24 24', fill: 'none',
            stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round',
            className: (props && props.className) || '', 'aria-label': String(name)
          }, React.createElement('circle', { cx: 12, cy: 12, r: 9 }));
        };
      }
    });
    try {
      ${compiledJs}
      const AppComp = window.__XIMO_APP__;
      if (typeof AppComp === 'function') {
        ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(AppComp));
      } else {
        document.getElementById('root').innerHTML = '<div style="padding:24px;color:#94a3b8;">未检测到 export default 组件，请确保默认导出根组件。</div>';
      }
    } catch (err) {
      document.getElementById('root').innerHTML = '<pre style="padding:24px;color:#f43f5e;white-space:pre-wrap;">' + String(err && err.stack || err) + '</pre>';
    }
  <\/script>
  ${inspectorScript}
</body>
</html>`
}

/**
 * CanvasArtboardTool — Code-Native 活体多画板渲染工具（取代旧弹窗 design_preview 与空壳 ui_generate）
 *
 * 直接将 HTML 或 React(TSX) 实时编译并推送到设计模式右栏的活体多画板画布，
 * 支持单画板热更新、多方案并排横评（compare）与 Click-to-Edit 元素定点微调。
 */
export class CanvasArtboardTool implements Tool {
  readonly definition: ToolDefinition = {
    name: 'canvas_artboard',
    description:
      '将 HTML 或 React(TSX)+Tailwind 界面实时渲染到右侧「活体画布」（支持多画板并排横评、Desktop/Tablet/Mobile 断点切换、明暗主题切换与 Click-to-Edit 点选元素精准微调）。\n' +
      '- action="render"：创建或更新一块活体画板\n' +
      '- action="compare"：一次推送 2~4 套不同风格的画板并排展示供对比\n' +
      '生成界面后请务必调用本工具上屏，再配合 design_visual_verify 做双视口真 DOM 视觉自愈。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['render', 'compare'],
          default: 'render',
          description: 'render=渲染单块画板；compare=并排渲染多套对比方案'
        },
        id: {
          type: 'string',
          description: '画板唯一 ID（如 hero-v1、dashboard），重复 ID 会原地热更新并保存版本快照'
        },
        title: {
          type: 'string',
          description: '画板标题，如「极简瑞士风 · 仪表盘」'
        },
        framework: {
          type: 'string',
          enum: ['html', 'react'],
          default: 'html',
          description: '代码类型：html（推荐完整自包含 HTML+Tailwind）或 react（TSX 默认导出组件）'
        },
        code: {
          type: 'string',
          description: '完整的 HTML 或 React(TSX) 源码（action=render 时必填）'
        },
        viewport: {
          type: 'string',
          enum: ['desktop', 'tablet', 'mobile'],
          default: 'desktop'
        },
        theme: {
          type: 'string',
          enum: ['light', 'dark'],
          default: 'light'
        },
        tokensCss: {
          type: 'string',
          description: '可选 CSS Design Tokens（:root { --accent: ... }）'
        },
        variants: {
          type: 'array',
          description: 'action=compare 时的多套方案数组，每项含 { id, title, framework?, viewport?, theme?, code, tokensCss? }',
          items: { type: 'object' }
        }
      },
      required: ['action']
    }
  }

  async execute(toolCall: ToolCall, onChunk?: (chunk: StreamChunk) => void): Promise<ToolResult> {
    const action = (toolCall.arguments.action as string) || 'render'
    onChunk?.({ toolStatus: 'calling', toolName: 'canvas_artboard' })

    try {
      if (action === 'compare') {
        const rawVariants = Array.isArray(toolCall.arguments.variants)
          ? (toolCall.arguments.variants as Array<Record<string, unknown>>)
          : []
        if (rawVariants.length === 0) {
          return this.error(toolCall.id, 'compare 操作需要 variants 数组（至少 2 套方案）')
        }
        const artboards: ArtboardPayload[] = []
        for (let i = 0; i < Math.min(rawVariants.length, 4); i++) {
          const v = rawVariants[i]
          const code = String(v.code || '')
          if (!code.trim()) continue
          const fw = (v.framework === 'react' ? 'react' : 'html') as 'html' | 'react'
          const th = (v.theme === 'dark' ? 'dark' : 'light') as 'light' | 'dark'
          const vp = (['desktop', 'tablet', 'mobile'].includes(String(v.viewport)) ? String(v.viewport) : 'desktop') as 'desktop' | 'tablet' | 'mobile'
          const compiledHtml = await buildLiveArtboardHtml({
            code,
            framework: fw,
            theme: th,
            tokensCss: typeof v.tokensCss === 'string' ? v.tokensCss : undefined,
          })
          artboards.push({
            id: String(v.id || `variant-${i + 1}`),
            title: String(v.title || `方案 ${i + 1}`),
            framework: fw,
            viewport: vp,
            theme: th,
            code,
            compiledHtml,
            tokensCss: typeof v.tokensCss === 'string' ? v.tokensCss : undefined,
            updatedAt: Date.now(),
          })
        }
        if (artboards.length === 0) {
          return this.error(toolCall.id, 'variants 中未包含有效 code')
        }
        return {
          toolCallId: toolCall.id,
          toolName: 'canvas_artboard',
          content: `✅ 已将 ${artboards.length} 套方案并行推送至右侧「活体画布」：${artboards.map((a) => `「${a.title}」`).join('、')}。\n用户可在右栏并排对比、切换断点/明暗主题，或开启「点选修改」精修任意元素。`,
          success: true,
          displayType: 'text',
          metadata: { artboards, compareMode: true },
        }
      }

      // action === 'render'
      const code = String(toolCall.arguments.code || '')
      if (!code.trim()) {
        return this.error(toolCall.id, 'render 操作需要 code 参数')
      }
      const id = String(toolCall.arguments.id || 'main-artboard')
      const title = String(toolCall.arguments.title || '主画板')
      const framework = (toolCall.arguments.framework === 'react' ? 'react' : 'html') as 'html' | 'react'
      const theme = (toolCall.arguments.theme === 'dark' ? 'dark' : 'light') as 'light' | 'dark'
      const viewport = (['desktop', 'tablet', 'mobile'].includes(String(toolCall.arguments.viewport))
        ? String(toolCall.arguments.viewport)
        : 'desktop') as 'desktop' | 'tablet' | 'mobile'
      const tokensCss = typeof toolCall.arguments.tokensCss === 'string' ? toolCall.arguments.tokensCss : undefined

      const compiledHtml = await buildLiveArtboardHtml({ code, framework, theme, tokensCss })
      const artboard: ArtboardPayload = {
        id,
        title,
        framework,
        viewport,
        theme,
        code,
        compiledHtml,
        tokensCss,
        updatedAt: Date.now(),
      }

      return {
        toolCallId: toolCall.id,
        toolName: 'canvas_artboard',
        content: `✅ 画板「${title}」(id: \`${id}\`, ${framework}, ${viewport}/${theme}) 已热更新至右侧「活体画布」。\n如需确保零视觉缺陷，请紧接着调用 \`design_visual_verify\` 做双视口真 DOM 实测与原生视觉复核。`,
        success: true,
        displayType: 'text',
        metadata: { artboards: [artboard], compareMode: false },
      }
    } catch (e) {
      return this.error(toolCall.id, `画板编译失败: ${(e as Error).message}`)
    }
  }

  private error(toolCallId: string, msg: string): ToolResult {
    return { toolCallId, toolName: 'canvas_artboard', content: '', success: false, error: msg }
  }
}
