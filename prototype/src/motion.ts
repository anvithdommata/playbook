// Eager entry: home visuals and workspace motion (small). The React/Bklit chart bundle is loaded
// on demand, the first time a rendered page actually contains a [data-bklit-chart] slot.
import './home-signal';
import './home-particles';
import './workspace-motion';

let charts: Promise<unknown> | null = null;
function loadChartsWhenNeeded() {
  if (charts || !document.querySelector('[data-bklit-chart]')) return;
  charts = import('./charts').catch(error => { charts = null; console.warn('Chart bundle failed to load', error); });
}
document.addEventListener('gridiron:render', loadChartsWhenNeeded);
document.addEventListener('gridiron:platform-mounted', loadChartsWhenNeeded);
document.addEventListener('playbook:after-render', loadChartsWhenNeeded);
document.addEventListener('gridiron:overlay', loadChartsWhenNeeded);
loadChartsWhenNeeded();
