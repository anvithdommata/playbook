import { animate } from 'motion';
import { motionOff, onMotionChange } from './motion-prefs';

// Independent Canvas football study based on the public Motion homepage behavior.
let cleanup = () => {};
let current: HTMLCanvasElement | null = null;

function mountParticles() {
  const canvas = document.querySelector<HTMLCanvasElement>('#playbook-particles');
  if (canvas === current) return;
  cleanup();
  current = canvas;
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const points = Array.from({ length: 6600 }, (_, i) => {
    const axis = 1 - 2 * (i + .5) / 6600, a = i * 2.39996323, r = Math.pow(1 - axis * axis, .72) * .64;
    return { x: axis * 1.23, y: Math.cos(a) * r, z: Math.sin(a) * r, seed: (i * 73 % 101) / 101, dx: 0, dy: 0, vx: 0, vy: 0, halo: i % 11 === 0 };
  });
  let width = 1, height = 1, visible = true, lastTime = 0, rgb = '245,245,240';
  let control: ReturnType<typeof animate> | undefined;
  const phase = { angle: 0 }, pointer = { x: 0, y: 0, active: false }, tilt = { x: 0, y: 0 };
  let startX = 0, startY = 0, dragged = false;
  function theme() { rgb = document.documentElement.dataset.theme === 'light' ? '18,18,18' : '245,245,240'; draw(); }
  function draw() {
    if (!ctx || !canvas) return;
    const now = performance.now(), dt = Math.min((now - lastTime) / 16.667 || 1, 2); lastTime = now;
    ctx.clearRect(0, 0, width, height);
    const motion = !motionOff(), radius = Math.min(width * .36, height * .39), cx = width * .5, cy = height * .49;
    const targetX = pointer.active ? (pointer.x - cx) / width : 0, targetY = pointer.active ? (pointer.y - cy) / height : 0;
    tilt.x += (targetX - tilt.x) * .065 * dt; tilt.y += (targetY - tilt.y) * .065 * dt;
    const roll = motion ? tilt.y * .28 : 0, angle = -.27 + (motion ? tilt.x * .12 : 0);
    const cr = Math.cos(roll), sr = Math.sin(roll), ca = Math.cos(angle), sa = Math.sin(angle);
    const px = cx + (motion ? tilt.x * 22 : 0), py = cy + (motion ? tilt.y * 18 : 0);
    for (const p of points) {
      const y = p.y * cr - p.z * sr, z = p.y * sr + p.z * cr;
      const x = px + (p.x * ca - y * sa) * radius, sy = py + (p.x * sa + y * ca) * radius;
      if (motion) {
        const dx = x + p.dx - pointer.x, dy = sy + p.dy - pointer.y, d2 = dx * dx + dy * dy;
        if (pointer.active && d2 < 110 * 110) { const distance = Math.sqrt(d2) || 1, force = (1 - distance / 110) * 1.9 * (z > .0 ? 1 : .35); p.vx += dx / distance * force * dt; p.vy += dy / distance * force * dt; }
        p.vx = (p.vx - p.dx * .028 * dt) * Math.pow(.84, dt); p.vy = (p.vy - p.dy * .028 * dt) * Math.pow(.84, dt); p.dx += p.vx * dt; p.dy += p.vy * dt;
      } else { p.dx = p.dy = p.vx = p.vy = 0; }
      const front = (z / .64 + 1) * .5, rim = Math.pow(1 - Math.min(1, Math.abs(z) / .64), 4);
      const alpha = Math.min(.9, .09 + front * .31 + rim * .52);
      ctx.fillStyle = `rgba(${rgb},${alpha})`; const dot = .55 + p.seed * .65 + (rim > .6 ? .25 : 0);
      ctx.fillRect(x + p.dx, sy + p.dy, dot, dot);
    }
    function project(x: number, y: number, z: number) { const yy = y * cr - z * sr; return [px + (x * ca - yy * sa) * radius, py + (x * sa + yy * ca) * radius]; }
    ctx.strokeStyle = `rgba(${rgb},.88)`; ctx.lineWidth = 1.4; ctx.beginPath();
    for (let i = 0; i <= 60; i++) { const x = -.45 + i * .015, q = project(x, -.07, Math.pow(1 - (x / 1.23) ** 2, .72) * .64); i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]); } ctx.stroke();
    for (let i = 0; i < 8; i++) { const x = -.36 + i * .103, z = Math.pow(1 - (x / 1.23) ** 2, .72) * .64, p = project(x, -.15, z), q = project(x, .035, z); ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke(); }
  }
  function resize() { const box = canvas!.getBoundingClientRect(); width = box.width; height = box.height; const dpr = Math.min(devicePixelRatio, 2); canvas!.width = width * dpr; canvas!.height = height * dpr; ctx!.setTransform(dpr, 0, 0, dpr, 0, 0); draw(); }
  function sync() { control?.stop(); control = undefined; lastTime = 0; if (!motionOff() && !document.hidden && visible) control = animate(phase, { angle: [phase.angle, phase.angle + Math.PI * 2] }, { duration: 50, ease: 'linear', repeat: Infinity, onUpdate: draw }); else draw(); }
  function move(e: PointerEvent) { pointer.x = e.offsetX; pointer.y = e.offsetY; pointer.active = true; if (Math.hypot(e.clientX - startX, e.clientY - startY) > 8) dragged = true; }
  function leave() { pointer.active = false; }
  function down(e: PointerEvent) { startX = e.clientX; startY = e.clientY; dragged = false; }
  function click(e: MouseEvent) { if (dragged && e.detail > 0) e.preventDefault(); dragged = false; }
  canvas.addEventListener('pointermove', move); canvas.addEventListener('pointerleave', leave); canvas.addEventListener('pointerdown', down); canvas.parentElement?.addEventListener('click', click);
  const observer = new ResizeObserver(resize); observer.observe(canvas);
  const visibility = new IntersectionObserver(entries => { visible = entries[0].isIntersecting; sync(); }); visibility.observe(canvas);
  const unsubMotion = onMotionChange(sync);
  document.addEventListener('visibilitychange', sync); document.addEventListener('playbook:theme', theme);
  resize(); theme(); sync();
  cleanup = () => { control?.stop(); observer.disconnect(); visibility.disconnect(); unsubMotion(); canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerleave', leave); canvas.removeEventListener('pointerdown', down); canvas.parentElement?.removeEventListener('click', click); document.removeEventListener('visibilitychange', sync); document.removeEventListener('playbook:theme', theme); };
}
document.addEventListener('gridiron:render', mountParticles);
mountParticles();
