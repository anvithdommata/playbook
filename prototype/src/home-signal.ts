import { animate } from 'motion';
import { motionOff, onMotionChange } from './motion-prefs';

// Original text-grid football study. Decorative only; never a loading gate.
let current: HTMLCanvasElement | null = null;
let cleanup = () => {};

function mountSignal() {
  const canvas = document.querySelector<HTMLCanvasElement>('#playbook-signal');
  if (canvas === current) return;
  cleanup();
  current = canvas;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  let width = 1, height = 1, last = 0, visible = true, ink = '235,235,235';
  let control: ReturnType<typeof animate> | undefined;
  const state = { phase: 1 }, glyphs = ' .:+*=#';
  function draw() {
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    ctx.font = '12px monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const cols = Math.min(108, Math.ceil(width / 12)), rows = 30, cell = width / cols, cy = height * .48, cx = width * .69, scale = Math.min(width * .3, 360);
    for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) {
      const x = (col + .5) * cell, y = (row + .5) * height / rows, dx = (x - cx) / scale, dy = (y - cy) / scale;
      const rx = dx * .93 - dy * .37, ry = dx * .37 + dy * .93, body = rx * rx + ry * ry * 3.8;
      const wave = Math.sin(col * .21 + row * .3 + state.phase * 4) * .5 + .5;
      const reveal = Math.max(0, Math.min(1, (state.phase * 1.5 - col / cols) * 4));
      const seam = body < .85 && Math.abs(ry) < .045 && Math.abs(rx) < .62;
      const stitch = body < .85 && Math.abs(ry) < .13 && Math.abs(rx) < .55 && Math.abs(Math.sin(rx * 33)) < .2;
      const edge = Math.abs(body - 1) < .12;
      const amount = (body < 1 ? (seam || stitch ? .8 : edge ? .55 : .14 + wave * .14) : .025 + wave * .025) * reveal;
      if (amount < .025) continue;
      const leftFade = .15 + .85 * Math.min(1, col / cols * 1.4);
      ctx.fillStyle = `rgba(${ink},${amount * leftFade})`;
      ctx.fillText(seam ? '=' : stitch ? '+' : glyphs[Math.min(glyphs.length - 1, Math.floor((wave * .5 + (edge ? .45 : 0)) * glyphs.length))], x, y);
    }
  }
  function play() {
    control?.stop();
    last = 0;
    if (motionOff() || !visible || document.hidden) { state.phase = 1; draw(); return; }
    state.phase = 0;
    control = animate(state, { phase: 1 }, { duration: 4.5, ease: 'easeOut', onUpdate: () => { const now = performance.now(); if (now - last < 48 && state.phase < 1) return; last = now; draw(); } });
  }
  function resize() { const r = canvas!.getBoundingClientRect(); width = r.width; height = r.height; const dpr = Math.min(devicePixelRatio, 2); canvas!.width = width * dpr; canvas!.height = height * dpr; ctx!.setTransform(dpr, 0, 0, dpr, 0, 0); draw(); }
  function theme() { ink = document.documentElement.dataset.theme === 'light' ? '30,30,30' : '235,235,235'; draw(); }
  function replay(e: Event) { if ((e.target as Element)?.closest('[data-replay-intro]')) play(); }
  const resizeObserver = new ResizeObserver(resize); resizeObserver.observe(canvas);
  const observer = new IntersectionObserver(entries => { visible = entries[0].isIntersecting; if (!visible) { control?.stop(); state.phase = 1; draw(); } }); observer.observe(canvas);
  function pause() { if (document.hidden) { control?.stop(); state.phase = 1; draw(); } }
  const unsubMotion = onMotionChange(play);
  document.addEventListener('click', replay); document.addEventListener('visibilitychange', pause); document.addEventListener('playbook:theme', theme);
  resize(); theme(); play();
  cleanup = () => { control?.stop(); resizeObserver.disconnect(); observer.disconnect(); unsubMotion(); document.removeEventListener('click', replay); document.removeEventListener('visibilitychange', pause); document.removeEventListener('playbook:theme', theme); };
}
document.addEventListener('gridiron:render', mountSignal);
mountSignal();
