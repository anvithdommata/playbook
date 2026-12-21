// Shared motion kill-switch helper for bundled TS/React modules (mirrors dist/motion-prefs.js).
const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

export function motionOff(): boolean {
  if (typeof document === 'undefined') return true;
  if (mq?.matches) return true;
  const attr = document.documentElement?.dataset?.motion;
  if (attr === 'off') return true;
  if (attr === 'on') return false;
  try {
    if (localStorage.getItem('pb-motion') === 'off') return true;
  } catch {}
  return false;
}

export function onMotionChange(cb: (off: boolean) => void): () => void {
  let last = motionOff();
  const fire = () => {
    const next = motionOff();
    if (next === last) return;
    last = next;
    cb(next);
  };
  mq?.addEventListener?.('change', fire);
  document.addEventListener('playbook:motion', fire);
  const obs =
    typeof MutationObserver !== 'undefined' && document.documentElement
      ? new MutationObserver(fire)
      : null;
  obs?.observe(document.documentElement, { attributes: true, attributeFilter: ['data-motion'] });
  return () => {
    mq?.removeEventListener?.('change', fire);
    document.removeEventListener('playbook:motion', fire);
    obs?.disconnect();
  };
}
