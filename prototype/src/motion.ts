// Eager entry: home visuals and workspace motion (small). The React/Bklit chart bundle is loaded
// on demand, the first time a rendered page actually contains a [data-bklit-chart] slot.
import './home-signal';
import './home-particles';
import './workspace-motion';

// A failed load goes back to 'unloaded', so the next render with a chart slot tries again.
let charts: 'unloaded' | 'loading' | 'loaded' = 'unloaded';
function loadChartsWhenNeeded() {
  if (charts !== 'unloaded' || !document.querySelector('[data-bklit-chart]')) return;
  charts = 'loading';
  import('./charts').then(
    () => { charts = 'loaded'; },
    error => { charts = 'unloaded'; console.warn('Chart bundle failed to load', error); }
  );
}
document.addEventListener('gridiron:render', loadChartsWhenNeeded);
document.addEventListener('gridiron:platform-mounted', loadChartsWhenNeeded);
document.addEventListener('playbook:after-render', loadChartsWhenNeeded);
document.addEventListener('gridiron:overlay', loadChartsWhenNeeded);
loadChartsWhenNeeded();
