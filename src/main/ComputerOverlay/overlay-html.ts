/**
 * overlay-html — 电脑操控全屏透明 Overlay 页面模板
 *
 * 包含：
 * - 四边环境泛光（多层柔和内发光 + 四边流光扫边 + 状态色切换）
 * - 独立虚拟光标（rAF 三次贝塞尔类人弧线轨迹 + Fitts 律快出慢落 + Canvas 渐隐流光尾迹 + 落地同步点击波纹）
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

  /* ── 四边环境泛光 ── */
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

  /* ── Canvas 渐隐流光尾迹层 ── */
  #trail-canvas {
    position: fixed;
    inset: 0;
    width: 100vw;
    height: 100vh;
    pointer-events: none;
    z-index: 14;
  }

  /* ── 独立虚拟光标（由 rAF 贝塞尔曲线逐帧驱动，关闭 transform CSS 过渡） ── */
  #virtual-cursor {
    position: fixed;
    left: 0;
    top: 0;
    opacity: 0;
    will-change: transform, opacity;
    transition: opacity 180ms ease;
    pointer-events: none;
    z-index: 20;
  }
  #virtual-cursor.visible { opacity: 1; }
  #virtual-cursor.clicking .cursor-svg { transform: scale(0.84) rotate(-4deg); }

  .cursor-svg {
    display: block;
    filter: drop-shadow(0 2px 6px rgba(15, 23, 42, 0.45)) drop-shadow(0 0 10px rgba(99, 102, 241, 0.55));
    transition: transform 95ms cubic-bezier(0.22, 1, 0.36, 1);
    transform-origin: 4px 3px;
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
    z-index: 18;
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

  <canvas id="trail-canvas"></canvas>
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
  const trailCanvas = document.getElementById('trail-canvas');
  const trailCtx = trailCanvas.getContext('2d');

  // HiDPI Canvas 适配
  function resizeCanvas() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    trailCanvas.width = Math.round(window.innerWidth * dpr);
    trailCanvas.height = Math.round(window.innerHeight * dpr);
    trailCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  resizeCanvas();
  window.addEventListener('resize', resizeCanvas);

  // ── 类人光标状态与轨迹参数 ──
  const TRAIL_LIFETIME_MS = 380;
  let curX = window.innerWidth * 0.5;
  let curY = window.innerHeight * 0.5;
  let hasPlaced = false;
  let activeMode = 'observing';
  let arcFlip = 1;
  let anim = null;          // 当前正在运行的贝塞尔飞行动画
  let trailPoints = [];     // { x, y, t }
  let rafId = 0;

  function modeTrailRgb() {
    if (activeMode === 'turbo') return [34, 211, 238];
    if (activeMode === 'acting') return [56, 189, 248];
    return [129, 140, 248];
  }

  /** Fitts 定律类人加减速曲线：快速起步、自然中段滑行、落点柔和刹停 */
  function easeHuman(t) {
    if (t <= 0) return 0;
    if (t >= 1) return 1;
    const ballistic = 1 - Math.pow(1 - t, 3.15);
    const smooth = t * t * (3 - 2 * t);
    return ballistic * 0.72 + smooth * 0.28;
  }

  /** 构造带自然手腕微弧的三次贝塞尔控制点 */
  function buildHumanBezier(x0, y0, x1, y1, baseMs) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 4) {
      return { x0, y0, c1x: x0, c1y: y0, c2x: x1, c2y: y1, x1, y1, dist, durationMs: 0 };
    }
    const nx = -dy / dist;
    const ny = dx / dist;
    arcFlip = -arcFlip;
    // 弧度随距离柔和增长并做上限钳制，既自然又不夸张绕远
    const arcMag = Math.max(10, Math.min(58, dist * 0.13)) * (0.82 + Math.random() * 0.36) * arcFlip;
    const c1x = x0 + dx * 0.28 + nx * arcMag;
    const c1y = y0 + dy * 0.28 + ny * arcMag;
    const c2x = x0 + dx * 0.76 + nx * (arcMag * 0.38);
    const c2y = y0 + dy * 0.76 + ny * (arcMag * 0.38);
    // 耗时按距离自适应缩放（近距离轻快、跨屏流畅）
    const durationMs = Math.round(Math.max(70, Math.min(baseMs * 1.45, baseMs * (0.55 + dist / 850))));
    return { x0, y0, c1x, c1y, c2x, c2y, x1, y1, dist, durationMs };
  }

  function evalCubic(b, u) {
    const inv = 1 - u;
    const inv2 = inv * inv;
    const inv3 = inv2 * inv;
    const u2 = u * u;
    const u3 = u2 * u;
    const x = inv3 * b.x0 + 3 * inv2 * u * b.c1x + 3 * inv * u2 * b.c2x + u3 * b.x1;
    const y = inv3 * b.y0 + 3 * inv2 * u * b.c1y + 3 * inv * u2 * b.c2y + u3 * b.y1;
    // 极微弱手部微颤（中段 <= 0.65px，落点严格收敛到 0 保证像素级精准）
    const jitterAmp = Math.sin(Math.PI * u) * 0.65;
    const jx = Math.sin(u * 17.3) * jitterAmp;
    const jy = Math.cos(u * 13.7) * jitterAmp;
    return { x: x + jx, y: y + jy };
  }

  function placeCursor(x, y) {
    curX = x;
    curY = y;
    cursor.style.transform = 'translate3d(' + x.toFixed(1) + 'px, ' + y.toFixed(1) + 'px, 0)';
  }

  function spawnRipple(x, y) {
    const el = document.createElement('div');
    el.className = 'click-ripple';
    el.style.left = Math.round(x) + 'px';
    el.style.top = Math.round(y) + 'px';
    document.body.appendChild(el);
    setTimeout(() => el.remove(), 560);
  }

  function triggerClickVisual(x, y) {
    cursor.classList.add('clicking');
    spawnRipple(x, y);
    setTimeout(() => cursor.classList.remove('clicking'), 140);
  }

  function renderTrail(now) {
    trailCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    trailPoints = trailPoints.filter((p) => now - p.t <= TRAIL_LIFETIME_MS);
    if (trailPoints.length < 2) return;

    const [r, g, b] = modeTrailRgb();
    trailCtx.lineCap = 'round';
    trailCtx.lineJoin = 'round';

    for (let i = 1; i < trailPoints.length; i++) {
      const p0 = trailPoints[i - 1];
      const p1 = trailPoints[i];
      const age = (now - p1.t) / TRAIL_LIFETIME_MS;
      const life = Math.max(0, 1 - age);
      const ratio = i / (trailPoints.length - 1);
      const alpha = life * life * (0.12 + 0.55 * ratio);
      const width = 1.2 + 3.4 * ratio * life;

      trailCtx.beginPath();
      trailCtx.moveTo(p0.x + 4, p0.y + 3);
      trailCtx.lineTo(p1.x + 4, p1.y + 3);
      trailCtx.strokeStyle = 'rgba(' + r + ',' + g + ',' + b + ',' + alpha.toFixed(3) + ')';
      trailCtx.lineWidth = width;
      trailCtx.shadowColor = 'rgba(' + r + ',' + g + ',' + b + ',' + (alpha * 0.85).toFixed(3) + ')';
      trailCtx.shadowBlur = 8 * life;
      trailCtx.stroke();
    }
    trailCtx.shadowBlur = 0;
  }

  function tick(now) {
    rafId = 0;
    if (anim) {
      const rawT = anim.bezier.durationMs <= 0 ? 1 : Math.min(1, (now - anim.startAt) / anim.bezier.durationMs);
      const u = easeHuman(rawT);
      const pt = rawT >= 1 ? { x: anim.bezier.x1, y: anim.bezier.y1 } : evalCubic(anim.bezier, u);
      placeCursor(pt.x, pt.y);
      trailPoints.push({ x: pt.x, y: pt.y, t: now });
      if (trailPoints.length > 72) trailPoints.shift();

      if (rawT >= 1) {
        const shouldClick = anim.clickOnArrive;
        const endX = anim.bezier.x1;
        const endY = anim.bezier.y1;
        anim = null;
        if (shouldClick) triggerClickVisual(endX, endY);
      }
    }

    renderTrail(now);
    if (anim || trailPoints.length >= 2) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function ensureLoop() {
    if (!rafId) rafId = requestAnimationFrame(tick);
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
      anim = null;
      trailPoints = [];
      trailCtx.clearRect(0, 0, window.innerWidth, window.innerHeight);
      return;
    }

    if (payload.mode) {
      activeMode = payload.mode;
      document.body.setAttribute('data-mode', payload.mode);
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
      const targetX = payload.x;
      const targetY = payload.y;
      const baseMs = typeof payload.cursorMs === 'number' ? payload.cursorMs : 165;
      cursor.classList.add('visible');

      if (!hasPlaced) {
        hasPlaced = true;
        placeCursor(targetX, targetY);
        if (payload.click) triggerClickVisual(targetX, targetY);
      } else {
        const bezier = buildHumanBezier(curX, curY, targetX, targetY, baseMs);
        if (bezier.durationMs <= 0) {
          placeCursor(targetX, targetY);
          if (payload.click) triggerClickVisual(targetX, targetY);
        } else {
          anim = {
            bezier,
            startAt: performance.now(),
            clickOnArrive: Boolean(payload.click),
          };
          trailPoints.push({ x: curX, y: curY, t: performance.now() });
          ensureLoop();
        }
      }
    } else if (payload.showCursor === false) {
      cursor.classList.remove('visible');
      anim = null;
    }

    if (Array.isArray(payload.dragPath) && payload.dragPath.length >= 2) {
      drawDragPath(payload.dragPath);
    }
  };
</script>
</body>
</html>`
}
