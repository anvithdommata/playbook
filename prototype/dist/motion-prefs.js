// Shared motion preference & kill switch for Playbook.
// Honors OS prefers-reduced-motion: reduce OR user toggle persisted in localStorage('pb-motion') === 'off'.
// Both CSS (html[data-motion="off"] + @media prefers-reduced-motion) and JS / React islands gate on this.
const STORAGE_KEY = 'pb-motion';
const mq = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
const listeners = new Set();
let memoryPref = null;
let storageWriteFailed = false;

export function prefersReducedMotion() {
  return !!mq?.matches;
}

export function storedMotionPref() {
  if (storageWriteFailed && memoryPref !== null) return memoryPref;
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved === 'off' || saved === 'on') return saved;
  } catch {}
  return memoryPref;
}

export function motionOff() {
  if (typeof document === 'undefined') return true;
  if (prefersReducedMotion()) return true;
  const attr = document.documentElement?.dataset?.motion;
  if (attr === 'off') return true;
  if (attr === 'on') return false;
  return storedMotionPref() === 'off';
}

export function syncMotionAttribute() {
  if (typeof document === 'undefined' || !document.documentElement) return;
  const off = prefersReducedMotion() || storedMotionPref() === 'off';
  document.documentElement.dataset.motion = off ? 'off' : 'on';
  syncMotionToggleUI();
}

export function syncMotionToggleUI() {
  if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
  const off = motionOff();
  const osReduced = prefersReducedMotion();
  for (const btn of document.querySelectorAll('[data-motion-toggle]')) {
    const isMenu = btn.getAttribute('role') === 'menuitem';
    btn.textContent = isMenu
      ? (off ? 'Motion: Off' : 'Motion: On')
      : (off ? 'Motion off' : 'Motion');
    btn.setAttribute('aria-pressed', String(!off));
    btn.setAttribute('aria-label', 'Motion');
    if (osReduced) {
      btn.setAttribute('title', 'Motion disabled by system reduced-motion preference');
    } else {
      btn.removeAttribute('title');
    }
    btn.classList.toggle('is-off', off);
  }
}

function notify() {
  const off = motionOff();
  if (off && typeof document !== 'undefined' && typeof document.getAnimations === 'function') {
    for (const anim of document.getAnimations()) {
      try { anim.cancel(); } catch {}
    }
  }
  for (const fn of listeners) {
    try { fn(off); } catch {}
  }
  if (typeof document !== 'undefined') {
    document.dispatchEvent(new CustomEvent('playbook:motion', { detail: { off } }));
  }
}

export function setMotionPreference(mode) {
  const next = mode === 'off' ? 'off' : 'on';
  memoryPref = next;
  try {
    localStorage.setItem(STORAGE_KEY, next);
    storageWriteFailed = false;
  } catch {
    storageWriteFailed = true;
  }
  syncMotionAttribute();
  notify();
}

export function toggleMotion() {
  setMotionPreference(motionOff() ? 'on' : 'off');
}

export function onMotionChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

if (typeof document !== 'undefined') {
  syncMotionAttribute();
  document.addEventListener('click', (event) => {
    const target = event.target?.closest?.('[data-motion-toggle]');
    if (!target) return;
    toggleMotion();
  });
  document.addEventListener('gridiron:render', syncMotionToggleUI);
  document.addEventListener('gridiron:platform-mounted', syncMotionToggleUI);
  mq?.addEventListener?.('change', () => {
    syncMotionAttribute();
    notify();
  });
}
