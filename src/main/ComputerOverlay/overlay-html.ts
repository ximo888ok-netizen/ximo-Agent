/**
 * overlay-html — 电脑操控全屏透明 Overlay 页面模板
 *
 * 包含：
 * - Codex 风格四边环境泛光（多层柔和内发光 + 四边流光扫边 + 状态色切换）
 * - 独立虚拟光标（丝滑缓动轨迹 + 动作标签胶囊 + 点击波纹 + 拖拽轨迹线）
 * - 底部悬浮状态胶囊（当前动作 + 自适应思考强度档位）
 * 所有元素 pointer-events: none，配合 Electron setIgnoreMouseEvents(true) 实现 100% 穿透。
 */

export function buildComputerOverlayHtml(): string {
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; user-select: none; }
  html, body {
    width: 100vw;
    height: 100vh;
    overflow: hidden;
    background: transparent;
    pointer-events: none;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei UI", sans-serif;
  }

  /* ── 四边环境泛光（Codex / Apple Intelligence 风格） ── */
  #edge-glow {
    position: fixed;
    inset: 0;
    opacity: 0;
    transition: opacity 280ms cubic-bezier(0.22, 1, 0.36, 1);
    pointer-events: none;
  }
  #edge-glow.visible { opacity: 1; }

  .glow-frame {
    position: absolute;
    inset: 0;
    border-radius: 6px;
    border: 1.5px solid var(--rim-color, rgba(99, 102, 241, 0.62));
    box-shadow:
      inset 0 0 18px var(--glow-inner, rgba(99, 102, 241, 0.42)),
      inset 0 0 54px var(--glow-outer, rgba(56, 189, 248, 0.24)),
      inset 0 0 110px var(--glow-far, rgba(99, 102, 241, 0.10));
    animation: edgeBreathe 3.2s ease-in-out infinite;
    transition: border-color 240ms ease, box-shadow 240ms ease;
  }

  /* 四边柔和流光渐变带 */
  .glow-edge {
    position: absolute;
    pointer-events: none;
    filter: blur(12px);
    opacity: 0.72;
  }
  .glow-edge.top {
    top: -6px; left: 0; right: 0; height: 14px;
    background: linear-gradient(90deg, transparent, var(--sweep-a, #6366f1), var(--sweep-b, #38bdf8), var(--sweep-a, #6366f1), transparent);
    background-size: 200% 100%;
    animation: sweepX 4.5s linear infinite;
  }
  .glow-edge.bottom {
    bottom: -6px; left: 0; right: 0; height: 14px;
    background: linear-gradient(90deg, transparent, var(--sweep-b, #38bdf8), var(--sweep-a, #6366f1), var(--sweep-b, #38bdf8), transparent);
    background-size: 200% 100%;
    animation: sweepX 4.5s linear infinite reverse;
  }
  .glow-edge.left {
    top: 0; bottom: 0; left: -6px; width: 14px;
    background: linear-gradient(180deg, transparent, var(--sweep-a, #6366f1), var(--sweep-b, #38bdf8), transparent);
    background-size: 100% 200%;
    animation: sweepY 4.5s linear infinite;
  }
  .glow-edge.right {
    top: 0; bottom: 0; right: -6px; width: 14px;
    background: linear-gradient(180deg, transparent, var(--sweep-b, #38bdf8), var(--sweep-a, #6366f1), transparent);
    background-size: 100% 200%;
    animation: sweepY 4.5s linear infinite reverse;
  }

  /* 状态配色：observing(沉静靛蓝) / acting(活跃天青) / turbo(极速流青) */
  body[data-mode="acting"] {
    --rim-color: rgba(56, 189, 248, 0.72);
    --glow-inner: rgba(56, 189, 248, 0.45);
    --glow-outer: rgba(99, 102, 241, 0.28);
    --glow-far: rgba(56, 189, 248, 0.12);
    --sweep-a: #38bdf8;
    --sweep-b: #818cf8;
  }
  body[data-mode="turbo"] {
    --rim-color: rgba(34, 211, 238, 0.78);
    --glow-inner: rgba(34, 211, 238, 0.48);
    --glow-outer: rgba(16, 185, 129, 0.24);
    --glow-far: rgba(34, 211, 238, 0.12);
    --sweep-a: #22d3ee;
    --sweep-b: #34d399;
  }

  @keyframes edgeBreathe {
    0%, 100% { opacity: 0.84; }
    50% { opacity: 1; }
  }
  @keyframes sweepX {
    0% { background-position: 0% 0; }
    100% { background-position: 200% 0; }
  }
  @keyframes sweepY {
    0% { background-position: 0 0%; }
    100% { background-position: 0 200%; }
  }

  /* ── 独立虚拟光标 ── */
  #virtual-cursor {
    position: fixed;
    left: 0;
    top: 0;
    opacity: 0;
    will-change: transform, opacity;
    transition:
      transform var(--cursor-ms, 180ms) cubic-bezier(0.22, 1, 0.36, 1),
      opacity 180ms ease;
    pointer-events: none;
    z-index: 20;
  }
  #virtual-cursor.visible { opacity: 1; }
  #virtual-cursor.clicking .cursor-svg { transform: scale(0.86); }

  .cursor-svg {
    display: block;
    filter: drop-shadow(0 2px 6px rgba(15, 23, 42, 0.45)) drop-shadow(0 0 10px rgba(99, 102, 241, 0.55));
    transition: transform 90ms ease-out;
  }

  .cursor-tag {
    position: absolute;
    left: 18px;
    top: 18px;
    display: inline-flex;
    align-items: center;
    gap: 5px;
    white-space: nowrap;
    padding: 3px 8px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.86);
    border: 1px solid rgba(148, 163, 184, 0.28);
    color: #f8fafc;
    font-size: 11px;
    font-weight: 500;
    letter-spacing: 0.01em;
    box-shadow: 0 4px 14px rgba(15, 23, 42, 0.35);
  }
  .cursor-tag-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #38bdf8;
    box-shadow: 0 0 6px #38bdf8;
  }

  /* ── 点击波纹与拖拽轨迹 ── */
  #fx-layer {
    position: fixed;
    inset: 0;
    pointer-events: none;
    z-index: 15;
  }
  .click-ripple {
    position: fixed;
    width: 14px;
    height: 14px;
    margin-left: -7px;
    margin-top: -7px;
    border-radius: 50%;
    border: 2px solid #38bdf8;
    box-shadow: 0 0 14px rgba(56, 189, 248, 0.65);
    animation: rippleOut 520ms cubic-bezier(0.16, 1, 0.3, 1) forwards;
  }
  @keyframes rippleOut {
    0% { transform: scale(0.45); opacity: 0.95; }
    100% { transform: scale(3.6); opacity: 0; }
  }

  /* ── 底部悬浮状态胶囊 ── */
  #status-pill {
    position: fixed;
    left: 50%;
    bottom: 22px;
    transform: translateX(-50%) translateY(8px);
    opacity: 0;
    display: inline-flex;
    align-items: center;
    gap: 8px;
    padding: 6px 14px;
    border-radius: 999px;
    background: rgba(15, 23, 42, 0.84);
    border: 1px solid rgba(148, 163, 184, 0.25);
    color: #f1f5f9;
    font-size: 12px;
    font-weight: 500;
    box-shadow: 0 8px 28px rgba(15, 23, 42, 0.36);
    transition: opacity 220ms ease, transform 220ms cubic-bezier(0.22, 1, 0.36, 1);
    z-index: 25;
  }
  #status-pill.visible {
    opacity: 1;
    transform: translateX(-50%) translateY(0);
  }
  .pill-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: #38bdf8;
    box-shadow: 0 0 8px #38bdf8;
    animation: pulseDot 1.6s ease-in-out infinite;
  }
  .pill-effort {
    padding: 1px 6px;
    border-radius: 999px;
    background: rgba(56, 189, 248, 0.18);
    color: #7dd3fc;
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Consolas, monospace;
  }
  .pill-sep { opacity: 0.35; }
  @keyframes pulseDot {
    0%, 100% { opacity: 0.65; transform: scale(0.92); }
    50% { opacity: 1; transform: scale(1.15); }
  }
</style>
</head>
<body data-mode="observing">
  <div id="edge-glow">
    <div class="glow-frame"></div>
    <div class="glow-edge top"></div>
    <div class="glow-edge bottom"></div>
    <div class="glow-edge left"></div>
    <div class="glow-edge right"></div>
  </div>

  <svg id="fx-layer" width="100%" height="100%"></svg>

  <div id="virtual-cursor">
    <svg class="cursor-svg" width="24" height="24" viewBox="0 0 24 24" fill="none">
      <path d="M4.5 2.5L19.5 11.4L12.6 13.1L9.7 19.8L4.5 2.5Z" fill="#0f172a" stroke="#f8fafc" stroke-width="1.6" stroke-linejoin="round"/>
      <path d="M6.4 5.4L16.3 11.2L11.6 12.3L9.6 16.9L6.4 5.4Z" fill="#6366f1" fill-opacity="0.35"/>
    </svg>
    <div class="cursor-tag">
      <span class="cursor-tag-dot"></span>
      <span id="cursor-label">Ximo</span>
    </div>
  </div>

  <div id="status-pill">
    <span class="pill-dot"></span>
    <span>Ximo 操控中</span>
    <span class="pill-sep">·</span>
    <span id="pill-effort" class="pill-effort">自适应</span>
    <span class="pill-sep">·</span>
    <span id="pill-action">准备就绪</span>
  </div>

<script>
  const edgeGlow = document.getElementById('edge-glow');
  const cursor = document.getElementById('virtual-cursor');
  const cursorLabel = document.getElementById('cursor-label');
  const statusPill = document.getElementById('status-pill');
  const pillEffort = document.getElementById('pill-effort');
  const pillAction = document.getElementById('pill-action');
  const fxLayer = document.getElementById('fx-layer');

  function spawnRipple(x, y) {
    const el = document.createElement('div');
    el.className = 'click-ripple';
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 560);
  }

  function drawDragPath(points) {
    if (!Array.isArray(points) || points.length < 2) return;
    const ns = 'http://www.w3.org/2000/svg';
    const poly = document.createElementNS(ns, 'polyline');
    poly.setAttribute('points', points.map(p => p.x + ',' + p.y).join(' '));
    poly.setAttribute('fill', 'none');
    poly.setAttribute('stroke', '#38bdf8');
    poly.setAttribute('stroke-width', '2.5');
    poly.setAttribute('stroke-dasharray', '6 5');
    poly.setAttribute('stroke-linecap', 'round');
    poly.style.opacity = '0.9';
    poly.style.transition = 'opacity 500ms ease';
    fxLayer.appendChild(poly);
    setTimeout(() => { poly.style.opacity = '0'; }, 450);
    setTimeout(() => { poly.remove(); }, 1000);
  }

  window.__ximoOverlay = function(payload) {
    if (!payload) return;
    if (payload.type === 'hide') {
      edgeGlow.classList.remove('visible');
      cursor.classList.remove('visible');
      statusPill.classList.remove('visible');
      return;
    }

    if (payload.mode) document.body.setAttribute('data-mode', payload.mode);
    if (typeof payload.cursorMs === 'number') {
      document.documentElement.style.setProperty('--cursor-ms', payload.cursorMs + 'ms');
    }

    if (payload.showGlow !== false) edgeGlow.classList.add('visible');
    else edgeGlow.classList.remove('visible');

    statusPill.classList.add('visible');
    if (payload.effortLabel) pillEffort.textContent = payload.effortLabel;
    if (payload.actionLabel) {
      pillAction.textContent = payload.actionLabel;
      cursorLabel.textContent = payload.cursorTag || payload.actionLabel;
    }

    if (payload.showCursor !== false && typeof payload.x === 'number' && typeof payload.y === 'number') {
      cursor.style.transform = 'translate3d(' + Math.round(payload.x) + 'px, ' + Math.round(payload.y) + 'px, 0)';
      cursor.classList.add('visible');
      if (payload.click) {
        cursor.classList.add('clicking');
        spawnRipple(payload.x, payload.y);
        setTimeout(() => cursor.classList.remove('clicking'), 140);
      }
    } else if (payload.showCursor === false) {
      cursor.classList.remove('visible');
    }

    if (Array.isArray(payload.dragPath) && payload.dragPath.length >= 2) {
      drawDragPath(payload.dragPath);
    }
  };
</script>
</body>
</html>`
}
