import { animate, stagger, inView, scroll } from 'motion';
import { motionOff, onMotionChange } from './motion-prefs';

// Playbook motion orchestrator: high-density, monochrome, compositor-only (transform & opacity),
// strictly gated by motionOff() (prefers-reduced-motion: reduce OR html[data-motion="off"]).
const PB_EASE = [0.22, 1, 0.36, 1] as const;
const active = new Map<ReturnType<typeof animate>, (() => void) | undefined>();
const activeNumeric = new Map<
  string,
  {
    el: HTMLElement;
    control: ReturnType<typeof animate>;
    lastRendered: string;
    finalize: (writeFinal: boolean) => void;
  }
>();
const revealed = new WeakSet<Element>();
const pillMemory = new Map<string, { x: number; y: number; w: number; h: number }>();
const pillAnims = new Map<string, ReturnType<typeof animate>>();
const valueMemory = new Map<string, number>();

function track(control: ReturnType<typeof animate>, onCancel?: () => void) {
  active.set(control, onCancel);
  control.then(() => active.delete(control)).catch(() => active.delete(control));
  return control;
}

function cancelAllActive() {
  for (const [control, onCancel] of [...active]) {
    active.delete(control);
    try { control.cancel(); } catch {}
    try { onCancel?.(); } catch {}
  }
  active.clear();
  for (const entry of [...activeNumeric.values()]) {
    try { entry.finalize(true); } catch {}
  }
  activeNumeric.clear();
}

/* ============================================================================
   1. Ambient loop pause controller (IntersectionObserver + visibilitychange)
   ============================================================================ */
const loopElements = new Set<HTMLElement>();
const loopVisible = new WeakMap<Element, boolean>();
const loopIO =
  typeof IntersectionObserver !== 'undefined'
    ? new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            loopVisible.set(entry.target, entry.isIntersecting);
            syncLoopElement(entry.target as HTMLElement);
          }
        },
        { threshold: 0.01 }
      )
    : null;

function syncLoopElement(el: HTMLElement) {
  const vis = loopVisible.has(el) ? loopVisible.get(el) : true;
  const paused = motionOff() || document.hidden || !vis;
  el.classList.toggle('pb-paused', paused);
}

function syncAllLoops() {
  for (const el of [...loopElements]) {
    if (!el.isConnected) {
      loopIO?.unobserve(el);
      loopElements.delete(el);
      continue;
    }
    syncLoopElement(el);
  }
}

function registerAmbientLoops() {
  for (const el of [...loopElements]) {
    if (!el.isConnected) {
      loopIO?.unobserve(el);
      loopElements.delete(el);
    }
  }
  for (const el of document.querySelectorAll<HTMLElement>(
    '.pb-banner-drift, .pb-banner-beam, .pb-marquee-track, .nfl-game.is-live .nfl-live'
  )) {
    if (loopElements.has(el)) continue;
    loopElements.add(el);
    loopVisible.set(el, true);
    loopIO?.observe(el);
    syncLoopElement(el);
  }
}

document.addEventListener('visibilitychange', syncAllLoops);

/* ============================================================================
   2. Sliding active indicator (desktop nav, mobile tab bar, segmented controls)
   ============================================================================ */
const SEG_SELECTORS =
  '#navigation, .m-tabbar, .tabs, .pb-seg, .segmented, .position-filter-tabs, .league-view-tabs, .player-card-tabs, .ob-authseg, .ghost-preview-nav > nav';

function activeItemIn(container: HTMLElement): HTMLElement | null {
  if (container.id === 'navigation') {
    return (
      container.querySelector<HTMLElement>(':scope > a[aria-current="page"]') ||
      container.querySelector<HTMLElement>(':scope > .taskbar-menu > summary[aria-current="page"]')
    );
  }
  if (container.classList.contains('m-tabbar')) {
    return (
      container.querySelector<HTMLElement>(':scope > a[aria-current="page"]') ||
      container.querySelector<HTMLElement>(':scope > a.is-current')
    );
  }
  return container.querySelector<HTMLElement>(
    ':scope > .active, :scope > [aria-pressed="true"], :scope > [aria-selected="true"], :scope > [aria-current="page"]'
  );
}

function pillKey(container: HTMLElement): string {
  if (container.id) return '#' + container.id;
  if (container.classList.contains('m-tabbar')) return '.m-tabbar';
  const label = container.getAttribute('aria-label');
  if (label) return label;
  const samplePage = container.closest('[data-sample-page]')?.getAttribute('data-sample-page');
  return samplePage ? `${samplePage}:${container.className}` : container.className;
}

function syncSlidingPills() {
  const off = motionOff();
  for (const container of document.querySelectorAll<HTMLElement>(SEG_SELECTORS)) {
    const cs = getComputedStyle(container);
    if (cs.display === 'none' || cs.visibility === 'hidden' || container.offsetWidth === 0) continue;
    const isNav = container.id === 'navigation' || container.classList.contains('m-tabbar');
    if (!isNav) container.classList.add('pb-seg-host');

    let pill = container.querySelector<HTMLElement>(':scope > .pb-slide-pill');
    if (!pill) {
      pill = document.createElement('span');
      pill.className = 'pb-slide-pill';
      pill.setAttribute('aria-hidden', 'true');
      container.prepend(pill);
    }

    const activeEl = activeItemIn(container);
    if (!activeEl) {
      container.classList.remove('pb-has-pill');
      pill.style.opacity = '0';
      continue;
    }

    const cRect = container.getBoundingClientRect();
    const aRect = activeEl.getBoundingClientRect();
    if (aRect.width === 0 || aRect.height === 0) continue;

    const next = {
      x: aRect.left - cRect.left - container.clientLeft + container.scrollLeft,
      y: aRect.top - cRect.top - container.clientTop + container.scrollTop,
      w: aRect.width,
      h: aRect.height,
    };

    const key = pillKey(container);
    const prev = pillMemory.get(key);
    const sig = `${next.x.toFixed(1)},${next.y.toFixed(1)},${next.w.toFixed(1)},${next.h.toFixed(1)}`;

    container.classList.add('pb-has-pill');
    pill.style.opacity = '1';

    if (pill.dataset.sig === sig) continue;
    pill.dataset.sig = sig;
    pill.style.left = `${next.x}px`;
    pill.style.top = `${next.y}px`;
    pill.style.width = `${next.w}px`;
    pill.style.height = `${next.h}px`;

    if (
      !off &&
      prev &&
      (Math.abs(prev.x - next.x) > 1 || Math.abs(prev.y - next.y) > 1 || Math.abs(prev.w - next.w) > 1)
    ) {
      const running = pillAnims.get(key);
      if (running) {
        try { running.cancel(); } catch {}
        active.delete(running);
        pillAnims.delete(key);
      }
      const dx = prev.x - next.x;
      const dy = prev.y - next.y;
      const sx = Math.max(0.25, prev.w / Math.max(1, next.w));
      const ctrl = track(
        animate(
          pill,
          {
            transform: [
              `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scaleX(${sx.toFixed(4)})`,
              'translate3d(0px, 0px, 0) scaleX(1)',
            ],
          },
          { duration: 0.22, ease: PB_EASE }
        ),
        () => {
          if (pillAnims.get(key) === ctrl) pillAnims.delete(key);
        }
      );
      pillAnims.set(key, ctrl);
      ctrl.then(() => { if (pillAnims.get(key) === ctrl) pillAnims.delete(key); }).catch(() => {});
    }

    pillMemory.set(key, next);
  }
}

/* ============================================================================
   3. FLIP reorder (table sort/filter on Players/Lab/Standings + Team lineup swaps)
   ============================================================================ */
type FlipEntry = { top: number; left: number; slot?: string };
type FlipRows = 'table' | 'lineup';
// Rows are measured just before a change and played from there by the next render that moves them.
type Flip = { kind: 'idle' } | { kind: 'captured'; at: number; rows: FlipRows; map: Map<string, FlipEntry> };
let flip: Flip = { kind: 'idle' };

function rowKey(row: Element): string | null {
  const detail =
    row.querySelector<HTMLElement>('[data-detail]')?.dataset.detail ||
    row.querySelector<HTMLElement>('[data-native-info]')?.dataset.nativeInfo;
  if (detail) return detail;
  const firstCell = row.querySelector('td strong, td button, td, strong');
  const txt = firstCell?.textContent?.trim();
  return txt ? txt.slice(0, 48) : null;
}

function captureFlip(kind: FlipRows) {
  if (motionOff()) {
    flip = { kind: 'idle' };
    return;
  }
  const map = new Map<string, FlipEntry>();
  const selector =
    kind === 'lineup'
      ? '#content .nfl-roster-row, #content .roster-slot, #content .saved-roster-row'
      : '#content table tbody tr';
  for (const row of document.querySelectorAll<HTMLElement>(selector)) {
    const key = rowKey(row);
    if (!key) continue;
    const rect = row.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) continue;
    const slot = row.getAttribute('data-position') || row.querySelector('.slot-label, .saved-slot')?.textContent?.trim() || '';
    map.set(key, { top: rect.top, left: rect.left, slot });
  }
  if (map.size > 0) {
    flip = { kind: 'captured', at: performance.now(), rows: kind, map };
  }
}

function playFlip() {
  if (flip.kind === 'idle') return;
  const snap = flip;
  if (motionOff() || performance.now() - snap.at > 900) {
    flip = { kind: 'idle' };
    return;
  }

  const selector =
    snap.rows === 'lineup'
      ? '#content .nfl-roster-row, #content .roster-slot, #content .saved-roster-row'
      : '#content table tbody tr';
  const rows = [...document.querySelectorAll<HTMLElement>(selector)];
  let animated = 0;
  let changed = false;

  for (const row of rows) {
    const key = rowKey(row);
    if (!key) continue;
    const rect = row.getBoundingClientRect();
    if (rect.height === 0 && rect.width === 0) continue;
    const prev = snap.map.get(key);
    const slot = row.getAttribute('data-position') || row.querySelector('.slot-label, .saved-slot')?.textContent?.trim() || '';

    if (prev) {
      const dx = prev.left - rect.left;
      const dy = prev.top - rect.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
        changed = true;
        animated++;
        track(
          animate(
            row,
            {
              transform: [
                `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`,
                'translate3d(0px, 0px, 0)',
              ],
            },
            { duration: 0.24, ease: PB_EASE }
          )
        );
      }
    } else if (snap.rows === 'lineup' && slot !== 'BN') {
      // Newly landed starter swapped in from bench: flip-in + magnet-land (transform + opacity only)
      changed = true;
      animated++;
      track(
        animate(
          row,
          {
            opacity: [0.45, 1],
            transform: [
              'translate3d(0px, 10px, 0) scale(1.022)',
              'translate3d(0px, 0px, 0) scale(1)',
            ],
          },
          { duration: 0.26, ease: PB_EASE }
        )
      );
    } else if (snap.rows === 'table' && animated < 18) {
      // Newly filtered-in row
      changed = true;
      animated++;
      track(
        animate(
          row,
          {
            opacity: [0.4, 1],
            transform: ['translate3d(0px, 6px, 0)', 'translate3d(0px, 0px, 0)'],
          },
          { duration: 0.22, ease: PB_EASE }
        )
      );
    }
  }

  if (changed || rows.length !== snap.map.size) {
    flip = { kind: 'idle' };
  }
}

// Capture right before user clicks/changes that trigger lineup swaps or table sort/filter.
// Check lineup triggers BEFORE table filter/sort triggers so swap buttons inside [data-position] rows never misclassify.
document.addEventListener(
  'click',
  (e) => {
    const t = e.target as Element | null;
    if (!t) return;
    if (
      t.closest(
        '[data-sample="swap"], [data-swap], [data-replace], [data-native-destination], [data-native-undo], #reset-lineup'
      )
    ) {
      captureFlip('lineup');
    } else if (
      t.closest(
        'button[data-sort], th[data-sort], .column-sort, button[data-position], .pos-seg button, [data-native-position], [data-pb-quick], [data-sample="sort-name"], [data-sample="sort-points"], #reset-player-filters, [data-native-clear], [data-prev], [data-next]'
      )
    ) {
      captureFlip('table');
    }
  },
  true
);
document.addEventListener(
  'change',
  (e) => {
    const t = e.target as Element | null;
    if (!t) return;
    if (t.closest('.nfl-lineup-form select')) {
      captureFlip('lineup');
    } else if (
      t.closest('#nfl-team, #availability, #player-health, #saved-availability, #saved-player-sort, [data-sentence]')
    ) {
      captureFlip('table');
    }
  },
  true
);
document.addEventListener(
  'submit',
  (e) => {
    if ((e.target as Element | null)?.matches?.('[data-sample-form="lineup"]')) {
      captureFlip('lineup');
    }
  },
  true
);
document.addEventListener('playbook:flip-capture', (e) => {
  const kind = (e as CustomEvent)?.detail?.kind === 'lineup' ? 'lineup' : 'table';
  captureFlip(kind);
});
document.addEventListener('playbook:flip-play', () => {
  playFlip();
});

/* ============================================================================
   4. rAF-coalesced cursor spotlight (rect measured on enter/resize/scroll ONLY)
   ============================================================================ */
const SPOT_SELECTOR =
  '.panel, .pb-panel, .platform-card, .stat-card, .op-stat, .ld-tile, .nfl-roster-row, .saved-roster-row, .nfl-duel-row, .duel-row';
const finePointer =
  typeof matchMedia === 'function' ? matchMedia('(hover: hover) and (pointer: fine)') : null;

type Spot =
  | { kind: 'idle' }
  | { kind: 'hovering'; el: HTMLElement; rect: DOMRect }
  | { kind: 'painting'; el: HTMLElement; rect: DOMRect; x: number; y: number; frame: number };
let spot: Spot = { kind: 'idle' };

/** Moves the spotlight to `el`, or measures the same element again. A frame already queued paints there. */
function aimSpot(el: HTMLElement) {
  if (!el.isConnected) return clearSpot();
  const rect = el.getBoundingClientRect();
  spot = spot.kind === 'painting' ? { ...spot, el, rect } : { kind: 'hovering', el, rect };
}

function clearSpot() {
  if (spot.kind === 'painting') cancelAnimationFrame(spot.frame);
  spot = { kind: 'idle' };
}

function measureSpot() {
  if (spot.kind !== 'idle') aimSpot(spot.el);
}

function flushSpot() {
  if (spot.kind !== 'painting') return;
  const { el, rect, x, y } = spot;
  spot = { kind: 'hovering', el, rect };
  if (motionOff()) return;
  el.style.setProperty('--pb-mx', `${(x - rect.left).toFixed(1)}px`);
  el.style.setProperty('--pb-my', `${(y - rect.top).toFixed(1)}px`);
}

function bindSpotlight() {
  document.addEventListener(
    'pointerover',
    (e) => {
      if (motionOff() || !finePointer?.matches) return;
      const target = (e.target as Element | null)?.closest<HTMLElement>(
        `${SPOT_SELECTOR}, table tbody tr.pb-row-spot`
      );
      if (target && (spot.kind === 'idle' || target !== spot.el)) aimSpot(target);
    },
    { passive: true }
  );
  document.addEventListener(
    'pointermove',
    (e) => {
      if (spot.kind === 'idle' || motionOff() || !finePointer?.matches) return;
      const frame = spot.kind === 'painting' ? spot.frame : requestAnimationFrame(flushSpot);
      spot = { kind: 'painting', el: spot.el, rect: spot.rect, x: e.clientX, y: e.clientY, frame };
    },
    { passive: true }
  );
  document.addEventListener(
    'pointerout',
    (e) => {
      if (!e.relatedTarget) clearSpot();
    },
    { passive: true }
  );
  window.addEventListener('resize', measureSpot, { passive: true });
  window.addEventListener('scroll', measureSpot, { passive: true });
}
bindSpotlight();

function tagSpotlightTargets() {
  for (const el of document.querySelectorAll<HTMLElement>(SPOT_SELECTOR)) {
    if (!el.classList.contains('pb-spot')) el.classList.add('pb-spot');
  }
  for (const tr of document.querySelectorAll<HTMLElement>('#content table tbody tr')) {
    if (!tr.classList.contains('pb-row-spot')) tr.classList.add('pb-row-spot');
  }
}

/* ============================================================================
   5. Click ripple (clipped inside its own inset:0 overlay layer; never sets
      overflow:hidden on the host and cleans up completely after completion)
   ============================================================================ */
const RIPPLE_SELECTOR =
  '.button, .pb-btn, .pb-chip, .tab, .tabs > button, .segmented > button, .pb-seg > button, .assistant-trigger, .assistant-caret, .search-trigger, .op-avatar, .league-dropdown > summary, .nfl-row-action, #navigation > a, .taskbar-menu > summary, .m-tabbar > a';

const rippleCounts = new WeakMap<HTMLElement, number>();
const rippleAddedPos = new WeakSet<HTMLElement>();
const activeRippleCleanups = new Set<() => void>();

function clearAllRipples() {
  for (const fn of [...activeRippleCleanups]) {
    try { fn(); } catch {}
  }
  activeRippleCleanups.clear();
}

document.addEventListener('pointerdown', (e) => {
  if (motionOff() || e.button > 0) return;
  const host = (e.target as Element | null)?.closest<HTMLElement>(RIPPLE_SELECTOR);
  if (!host || (host as HTMLButtonElement).disabled) return;

  if (getComputedStyle(host).position === 'static' && !host.classList.contains('pb-ripple-host')) {
    host.classList.add('pb-ripple-host');
    rippleAddedPos.add(host);
  }

  let layer = host.querySelector<HTMLElement>(':scope > .pb-ripple-layer');
  if (!layer) {
    layer = document.createElement('span');
    layer.className = 'pb-ripple-layer';
    layer.setAttribute('aria-hidden', 'true');
    host.append(layer);
  }

  const rect = host.getBoundingClientRect();
  const span = document.createElement('span');
  span.className = 'pb-ripple';
  span.setAttribute('aria-hidden', 'true');
  span.style.setProperty('--rx', `${(e.clientX - rect.left).toFixed(1)}px`);
  span.style.setProperty('--ry', `${(e.clientY - rect.top).toFixed(1)}px`);
  layer.append(span);
  rippleCounts.set(host, (rippleCounts.get(host) || 0) + 1);

  let finished = false;
  let timer = 0;
  const cleanup = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(timer);
    activeRippleCleanups.delete(cleanup);
    span.remove();
    const next = (rippleCounts.get(host) || 1) - 1;
    if (next <= 0) {
      rippleCounts.delete(host);
      const curLayer = host.querySelector<HTMLElement>(':scope > .pb-ripple-layer');
      if (curLayer && curLayer.childElementCount === 0) curLayer.remove();
      if (rippleAddedPos.has(host)) {
        host.classList.remove('pb-ripple-host');
        rippleAddedPos.delete(host);
      }
    } else {
      rippleCounts.set(host, next);
    }
  };
  activeRippleCleanups.add(cleanup);
  span.addEventListener('animationend', cleanup, { once: true });
  span.addEventListener('animationcancel', cleanup, { once: true });
  timer = window.setTimeout(cleanup, 520);
});

/* ============================================================================
   6. Honest change-only number roll-up + green/red flash + underline grow
   ============================================================================ */
const NUMERIC_RE = /^[+-]?\d+(\.\d+)?$/;

function triggerFlash(el: HTMLElement, dir: 'up' | 'down'): number {
  el.classList.add('pb-flash-host');
  el.classList.remove('pb-flash-up', 'pb-flash-down');
  // Force restart only on real value change
  void el.offsetWidth;
  el.classList.add(dir === 'up' ? 'pb-flash-up' : 'pb-flash-down');
  return window.setTimeout(() => el.classList.remove('pb-flash-up', 'pb-flash-down'), 820);
}

function trackNumericValue(key: string, el: HTMLElement, underline?: HTMLElement | null) {
  const raw = el.textContent?.trim() || '';
  const existing = activeNumeric.get(key);
  // Ignore our own in-flight interpolated frame on the same DOM node.
  if (existing && existing.el === el && raw === existing.lastRendered) return;

  if (existing) {
    // Superseding an active roll-up: cancel the old animation without clobbering the new authoritative text.
    existing.finalize(existing.el !== el);
    try { existing.control.cancel(); } catch {}
    active.delete(existing.control);
    activeNumeric.delete(key);
  }

  if (!NUMERIC_RE.test(raw)) {
    valueMemory.delete(key);
    return;
  }
  const next = Number(raw);
  if (!Number.isFinite(next)) return;
  const prev = valueMemory.get(key);
  valueMemory.set(key, next);

  // First mount: NEVER count up from 0! Text stays at final value immediately.
  if (prev === undefined || prev === next || motionOff()) return;

  const dp = raw.includes('.') ? raw.split('.')[1].length : 0;
  const plusPrefix = raw.startsWith('+') && next > 0;
  const dir = next > prev ? 'up' : 'down';
  const flashTimer = triggerFlash(el, dir);
  let settled = false;

  const record = {
    el,
    control: null as unknown as ReturnType<typeof animate>,
    lastRendered: raw,
    finalize(writeFinal: boolean) {
      if (settled) return;
      settled = true;
      window.clearTimeout(flashTimer);
      if (el.isConnected) {
        if (writeFinal) el.textContent = raw;
        el.classList.remove('pb-flash-up', 'pb-flash-down');
      }
      if (activeNumeric.get(key) === record) {
        activeNumeric.delete(key);
      }
    },
  };

  const control = animate(prev, next, {
    duration: 0.42,
    ease: PB_EASE,
    onUpdate: (latest) => {
      if (settled || !el.isConnected) return;
      if (motionOff()) {
        record.finalize(true);
        try { control.cancel(); } catch {}
        return;
      }
      const formatted = (plusPrefix && latest > 0 ? '+' : '') + latest.toFixed(dp);
      record.lastRendered = formatted;
      el.textContent = formatted;
    },
    onComplete: () => {
      record.finalize(true);
    },
  });

  record.control = control;
  activeNumeric.set(key, record);
  track(control, () => record.finalize(true));

  if (underline && underline.isConnected) {
    track(
      animate(
        underline,
        { transform: ['scaleX(0.35)', 'scaleX(1)'] },
        { duration: 0.3, ease: PB_EASE }
      )
    );
  }
}

function syncNumericChanges() {
  const route = location.hash || '#home';
  // Matchup scoreboard scores
  for (const el of document.querySelectorAll<HTMLElement>('#content .nfl-score')) {
    const team = el.closest('.nfl-match-team');
    const side = team?.classList.contains('away') ? 'away' : 'home';
    const ul = team?.querySelector<HTMLElement>('.nfl-underline');
    trackNumericValue(`${route}|score|${side}`, el, ul);
  }
  // Live player points in Team / Matchup rows
  for (const el of document.querySelectorAll<HTMLElement>('#content .nfl-points > strong')) {
    const id = el.closest('.nfl-roster-row, .nfl-duel-player')?.querySelector<HTMLElement>('[data-detail]')?.dataset.detail;
    if (id) trackNumericValue(`${route}|pts|${id}`, el);
  }
  // Stat cards (data-countup)
  for (const el of document.querySelectorAll<HTMLElement>('#content .op-stat strong[data-countup]')) {
    const label = el.closest('.op-stat')?.querySelector('.op-stat-label')?.textContent?.trim() || '';
    if (label) trackNumericValue(`${route}|stat|${label}`, el);
  }
  // Projections & standings cells
  for (const el of document.querySelectorAll<HTMLElement>('#content .model-points')) {
    const id = el.closest('tr, .roster-slot')?.querySelector<HTMLElement>('[data-detail]')?.dataset.detail;
    if (id) trackNumericValue(`${route}|proj|${id}`, el);
  }
}

/* ============================================================================
   7. Home headline rotator (discrete blur in/out, paused when hidden/offscreen)
   ============================================================================ */
type Rotator = { kind: 'showing'; index: number } | { kind: 'swapping'; index: number; timer: number };

/** Starts the headline rotator, if the page has one, and returns what stops it. */
function mountRotator(): (() => void)[] {
  const host = document.querySelector<HTMLElement>('.pb-rotator[data-lines]');
  if (!host) return [];
  let lines: string[] = [];
  try { lines = JSON.parse(host.dataset.lines || '[]'); } catch { return []; }
  if (lines.length < 2) return [];
  const span = host.querySelector<HTMLElement>('.pb-rotator-text');
  if (!span) return [];

  let rotator: Rotator = { kind: 'showing', index: 0 };
  let visible = true;
  const io =
    typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver((entries) => {
          visible = entries[0]?.isIntersecting ?? true;
        })
      : null;
  io?.observe(host);

  const show = (index: number) => {
    rotator = { kind: 'showing', index };
    if (!span.isConnected || motionOff()) {
      span.classList.remove('pb-flip-out', 'pb-flip-in');
      return;
    }
    span.textContent = lines[index];
    span.classList.remove('pb-flip-out');
    span.classList.add('pb-flip-in');
  };
  const interval = window.setInterval(() => {
    if (rotator.kind === 'swapping' || motionOff() || document.hidden || !visible || !host.isConnected) return;
    span.classList.remove('pb-flip-in');
    span.classList.add('pb-flip-out');
    const index = (rotator.index + 1) % lines.length;
    rotator = { kind: 'swapping', index, timer: window.setTimeout(() => show(index), 180) };
  }, 4500);

  return [() => {
    window.clearInterval(interval);
    if (rotator.kind === 'swapping') window.clearTimeout(rotator.timer);
    io?.disconnect();
    if (span.isConnected) {
      span.classList.remove('pb-flip-in', 'pb-flip-out');
      span.textContent = lines[0];
    }
  }];
}

/* ============================================================================
   8. Home hero scroll-scrubbed monochrome motion (motion.dev scroll())
   ============================================================================ */
function mountHeroScroll(): (() => void)[] {
  if (document.documentElement.classList.contains('in-frame')) return [];
  const hero = document.querySelector<HTMLElement>('.ld-hero');
  if (!hero) return [];
  const cleanups: (() => void)[] = [];
  const routesSvg = hero.querySelector<HTMLElement>('.ld-routes');
  const copy = hero.querySelector<HTMLElement>('.op-hero-copy');
  const phone = hero.querySelector<HTMLElement>('.op-phone-wrap');

  if (routesSvg) {
    cleanups.push(
      scroll(
        animate(routesSvg, {
          transform: ['translate3d(0px, 0px, 0) scale(1)', 'translate3d(0px, -44px, 0) scale(1.06)'],
          opacity: [0.35, 0.08],
        }),
        { target: hero, offset: ['start start', 'end start'] }
      )
    );
  }
  if (copy) {
    cleanups.push(
      scroll(
        animate(copy, {
          transform: ['translate3d(0px, 0px, 0)', 'translate3d(0px, -24px, 0)'],
          opacity: [1, 0.55],
        }),
        { target: hero, offset: ['start start', 'end start'] }
      )
    );
  }
  if (phone) {
    cleanups.push(
      scroll(
        animate(phone, {
          transform: ['translate3d(0px, 0px, 0) scale(1)', 'translate3d(0px, -16px, 0) scale(0.97)'],
        }),
        { target: hero, offset: ['start start', 'end start'] }
      )
    );
  }
  return cleanups;
}

/* ============================================================================
   9. Shimmering text enhancer (staggered compositor-only opacity per char)
   ============================================================================ */
function enhanceShimmerText() {
  const off = motionOff();
  for (const el of document.querySelectorAll<HTMLElement>('.pb-shimmer-text')) {
    if (off) {
      if (el.dataset.shimmerRaw) {
        el.textContent = el.dataset.shimmerRaw;
        delete el.dataset.shimmerSplit;
      }
      continue;
    }
    if (el.dataset.shimmerSplit) continue;
    const raw = el.textContent || '';
    if (!raw.trim() || raw.length > 80) continue;
    el.dataset.shimmerRaw = raw;
    el.dataset.shimmerSplit = '1';
    el.innerHTML =
      [...raw]
        .map((ch, i) => `<span class="pb-shimmer-char" aria-hidden="true" style="--sc-d:${i * 38}ms">${ch === ' ' ? '&nbsp;' : ch.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] || c))}</span>`)
        .join('') + `<span class="sr-only">${raw.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c] || c))}</span>`;
  }
}

/* ============================================================================
   10. Overlays & Route-enter staggered rise
   ============================================================================ */
function revealOverlays() {
  if (motionOff()) return;
  for (const node of document.querySelectorAll<HTMLElement>(
    '#drawer-root .overlay, #drawer-root .drawer, #modal-root .overlay, #modal-root .modal, .compare-bar'
  )) {
    if (revealed.has(node)) continue;
    revealed.add(node);
    if (node.classList.contains('drawer')) {
      track(
        animate(
          node,
          { opacity: [0, 1], transform: ['translate3d(24px, 0px, 0)', 'translate3d(0px, 0px, 0)'] },
          { duration: 0.22, ease: PB_EASE }
        )
      );
    } else if (node.classList.contains('modal')) {
      track(
        animate(
          node,
          {
            opacity: [0, 1],
            transform: ['translate(-50%, -48%) scale(0.975)', 'translate(-50%, -50%) scale(1)'],
          },
          { duration: 0.22, ease: PB_EASE }
        )
      );
    } else if (node.classList.contains('compare-bar')) {
      track(
        animate(
          node,
          { opacity: [0, 1], transform: ['translate(-50%, 10px)', 'translate(-50%, 0px)'] },
          { duration: 0.22, ease: PB_EASE }
        )
      );
    } else {
      track(animate(node, { opacity: [0, 1] }, { duration: 0.16, ease: PB_EASE }));
    }
  }
}

// The page being shown, and what stops its motion. 'still' is a page entered or left with motion off.
type RouteMotion =
  | { kind: 'none' }
  | { kind: 'still'; context: string }
  | { kind: 'moving'; context: string; stops: (() => void)[] };
type RouteEvent = { kind: 'rendered'; context: string } | { kind: 'motion-off' } | { kind: 'motion-on' };
let route: RouteMotion = { kind: 'none' };

/** The only place `route` changes. Leaving 'moving' always stops everything that page started. */
function advanceRoute(event: RouteEvent) {
  switch (event.kind) {
    case 'rendered':
      if (route.kind !== 'none' && route.context === event.context) return;
      stopRoute();
      route = motionOff()
        ? { kind: 'still', context: event.context }
        : {
            kind: 'moving',
            context: event.context,
            stops: [...mountRotator(), ...mountHeroScroll(), ...playRouteEnter()],
          };
      return;
    case 'motion-off':
      if (route.kind !== 'moving') return;
      stopRoute();
      route = { kind: 'still', context: route.context };
      return;
    case 'motion-on':
      if (route.kind !== 'still') return;
      route = { kind: 'moving', context: route.context, stops: [...mountRotator(), ...mountHeroScroll()] };
      return;
  }
}

function stopRoute() {
  if (route.kind !== 'moving') return;
  for (const stop of route.stops) {
    try { stop(); } catch {}
  }
}

function revealWorkspace() {
  tagSpotlightTargets();
  registerAmbientLoops();
  enhanceShimmerText();
  syncSlidingPills();
  playFlip();
  syncNumericChanges();
  revealOverlays();
  advanceRoute({
    kind: 'rendered',
    context: [
      location.hash || '#home',
      document.querySelector('#league-label')?.textContent,
      (document.querySelector('#week-select') as HTMLSelectElement)?.value,
      document.documentElement.dataset.workspace,
    ].join('|'),
  });
}

/** Staggered rise of the first panels, then one rise per home section as it scrolls into view. */
function playRouteEnter(): (() => void)[] {
  if (document.documentElement.classList.contains('in-frame')) return [];
  // Starts from visible-ish opacity with a tiny 8px offset, so First Contentful Paint is never
  // delayed and total settle is <= 300ms.
  const enterTargets = [
    ...document.querySelectorAll<HTMLElement>(
      '#content .page-heading, #content .platform-heading, #content .op-stats:not(.is-empty), #content .nfl-match-header, #content .pb-marquee-host, #content .week-strip, #content .stats-grid > .stat-card, #content .pb-panel, #content .panel, #content .platform-card, #content .duel-board'
    ),
  ]
    .filter((el) => !el.closest('dialog') && el.offsetParent !== null)
    .slice(0, 8);

  if (enterTargets.length) {
    track(
      animate(
        enterTargets,
        {
          opacity: [0.45, 1],
          transform: ['translate3d(0px, 8px, 0)', 'translate3d(0px, 0px, 0)'],
        },
        { duration: 0.22, delay: stagger(0.024), ease: PB_EASE }
      )
    );
  }

  const stops: (() => void)[] = [];
  for (const section of document.querySelectorAll<HTMLElement>('.ld-section, .ld-close')) {
    // Avoid dipping already-visible sections to opacity 0.55 on mount; only animate below the fold.
    if (section.getBoundingClientRect().top < window.innerHeight * 0.92) continue;
    stops.push(
      inView(
        section,
        (el) => {
          if (motionOff()) return;
          track(
            animate(
              el,
              {
                opacity: [0.55, 1],
                transform: ['translate3d(0px, 14px, 0)', 'translate3d(0px, 0px, 0)'],
              },
              { duration: 0.28, ease: PB_EASE }
            )
          );
        },
        { amount: 0.12 }
      )
    );
  }
  return stops;
}

let pendingSync: { kind: 'idle' } | { kind: 'scheduled'; frame: number } = { kind: 'idle' };
function scheduleSync() {
  if (pendingSync.kind === 'scheduled') cancelAnimationFrame(pendingSync.frame);
  pendingSync = {
    kind: 'scheduled',
    frame: requestAnimationFrame(() => {
      pendingSync = { kind: 'idle' };
      revealWorkspace();
    }),
  };
}

document.addEventListener('gridiron:render', revealWorkspace);
document.addEventListener('gridiron:platform-mounted', revealWorkspace);
document.addEventListener('playbook:after-render', revealWorkspace);
document.addEventListener('gridiron:content', scheduleSync);
document.addEventListener('gridiron:overlay', revealOverlays);
window.addEventListener('hashchange', scheduleSync);
window.addEventListener('resize', () => {
  pillMemory.clear();
  syncSlidingPills();
});
document.addEventListener('click', (e) => {
  if ((e.target as Element | null)?.closest?.(`${SEG_SELECTORS}, button, a`)) {
    requestAnimationFrame(syncSlidingPills);
  }
});

onMotionChange((off) => {
  if (off) {
    cancelAllActive();
    clearAllRipples();
  }
  advanceRoute({ kind: off ? 'motion-off' : 'motion-on' });
  syncAllLoops();
  enhanceShimmerText();
  syncSlidingPills();
});

revealWorkspace();
