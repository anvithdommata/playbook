import { animate, stagger, hover, inView } from 'motion';

// Motion enhances the existing DOM; data and interactions do not depend on it.
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
const active = new Set<ReturnType<typeof animate>>();
const revealed = new WeakSet<Element>();
const ease = [0.16, 1, 0.3, 1] as const;
let lastContext = '';
let gestureCleanup: (() => void)[] = [];
let visualCleanup: (() => void)[] = [];

function bindGestures() {
  gestureCleanup.forEach(cleanup => cleanup());
  gestureCleanup = [];
  const buttons = document.querySelectorAll<HTMLElement>('.button, .assistant-trigger, .home-cta, .nav-link, .league-button');
  gestureCleanup.push(hover(buttons, element => {
    if (reduced.matches) return;
    track(animate(element, { y: -2 }, { duration: 0.18, ease }));
    return () => track(animate(element, { y: 0 }, { duration: 0.2, ease }));
  }));
}

function track(control: ReturnType<typeof animate>) {
  active.add(control);
  control.then(() => active.delete(control));
}

function revealOverlays() {
  for (const node of document.querySelectorAll<HTMLElement>('#drawer-root .overlay, #drawer-root .drawer, #modal-root .overlay, #modal-root .modal, .compare-bar, #saved-dialog, .taskbar-menu[open] .taskbar-popover')) {
    if (revealed.has(node)) continue;
    revealed.add(node);
    if (reduced.matches) continue;
    if (node.classList.contains('taskbar-popover')) {
      track(animate(node,{opacity:[0,1],y:[-4,0]},{duration:.14,ease}));
    } else if (node.classList.contains('saved-dialog')) {
      track(animate(node, { opacity: [0, 1], y: [8, 0] }, { duration: 0.16, ease }));
    } else if (node.classList.contains('drawer')) {
      track(animate(node, { opacity: [0, 1], x: [28, 0] }, { duration: 0.3, ease }));
    } else if (node.classList.contains('modal')) {
      track(animate(node, { opacity: [0, 1], transform: ['translate(-50%, -48%) scale(0.985)', 'translate(-50%, -50%) scale(1)'] }, { duration: 0.24, ease }));
    } else if (node.classList.contains('compare-bar')) {
      track(animate(node, { opacity: [0, 1], transform: ['translate(-50%, 10px)', 'translate(-50%, 0px)'] }, { duration: 0.22, ease }));
    } else {
      track(animate(node, { opacity: [0, 1] }, { duration: 0.18 }));
    }
  }
}

function revealWorkspace() {
  bindGestures();
  const context = [document.querySelector('#page-label')?.textContent, document.querySelector('#league-label')?.textContent, (document.querySelector('#week-select') as HTMLSelectElement)?.value].join('|');
  if (context !== lastContext) {
    lastContext = context;
    visualCleanup.forEach(cleanup => cleanup());
    visualCleanup = [];
    const feature = document.querySelector<HTMLElement>('.workspace-feature');
    if(feature && !reduced.matches) {
      track(animate(feature.querySelectorAll('.feature-index, .feature-story h2, .feature-story p, .feature-story > button'), { opacity:[0,1], y:[16,0] }, { duration:.55, delay:stagger(.07), ease }));
      track(animate(feature.querySelectorAll('.feature-visual'), {opacity:[0,1], y:[12,0]}, {duration:.8,ease}));
      const arc=feature.querySelector('.dial-arc');
      if(arc) track(animate(arc,{opacity:[0,1]},{duration:1.1,ease}));
      const players=feature.querySelectorAll('.field-player');
      if(players.length) track(animate(players,{opacity:[0,1],y:[12,0]},{duration:.45,delay:stagger(.065),ease}));
      const nodes=feature.querySelectorAll('.pipeline-node');
      if(nodes.length) track(animate(nodes,{opacity:[0,1],x:[12,0]},{duration:.5,delay:stagger(.12),ease}));
    }
    for(const section of document.querySelectorAll<HTMLElement>('.home-feature, .home-close')) {
      visualCleanup.push(inView(section, element => {
        if(!reduced.matches) track(animate(element,{opacity:[.25,1],y:[24,0]},{duration:.7,ease}));
      },{amount:.2}));
    }

    if (!reduced.matches) {
      const homeItems = [...document.querySelectorAll<HTMLElement>('.home-nav, .home-edition, .home-kicker, .home-pitch h1, .home-pitch p, .home-entry, .home-foot, .ghost-intro h1, .ghost-intro p, .ghost-actions .button, .ghost-preview')];
      if (homeItems.length) track(animate(homeItems, { opacity: [0, 1], y: [18, 0] }, { duration: 0.65, delay: stagger(0.07), ease }));
      const heading = document.querySelector<HTMLElement>('.page-heading');
      if (heading) track(animate(heading, { opacity: [0, 1], y: [14, 0] }, { duration: 0.4, ease }));
      const cards = [...document.querySelectorAll<HTMLElement>('#content .stat-card')];
      if (cards.length) track(animate(cards, { opacity: [0, 1], y: [18, 0] }, { duration: 0.45, delay: stagger(0.055), ease }));
      const panels = [...document.querySelectorAll<HTMLElement>('#content .main-grid > .panel, #content .main-grid > div > .panel, #content .overview-chart, #content .table-panel, #content .bottom-grid > .panel')];
      if (panels.length) track(animate(panels, { opacity: [0, 1], y: [16, 0] }, { duration: 0.5, delay: stagger(0.045, { startDelay: 0.1 }), ease }));
      const matchup = document.querySelector('.duel-board');
      if (matchup) track(animate(matchup, { opacity: [0, 1], y: [10, 0] }, { duration: 0.35, ease }));
    }
  }
  // Animate only newly mounted rows; score refreshes never hide or block controls.
  const rows = [...document.querySelectorAll<HTMLElement>('.duel-row, .standings-table tbody tr, .workspace-jump, .saved-roster-row')].filter(node => !revealed.has(node));
  rows.forEach(node => revealed.add(node));
  if (rows.length && !reduced.matches) track(animate(rows, { opacity: [0, 1], y: [5, 0] }, { duration: 0.25, delay: stagger(0.015), ease }));
  revealOverlays();
}


// Filtering, sorting, watchlisting, and typing do not restart workspace entrances.
document.addEventListener('gridiron:render', revealWorkspace);
document.addEventListener('gridiron:platform-mounted', revealWorkspace);
document.addEventListener('gridiron:overlay', revealOverlays);
reduced.addEventListener('change', () => {
  if (reduced.matches) {
    for (const control of active) control.complete();
    active.clear();
  }
});
revealWorkspace();
