// One explicit post-render pipeline instead of per-module MutationObservers.
// Renderers that write page content dispatch 'gridiron:render' (full page), 'gridiron:platform-mounted'
// (platform root) or call contentChanged() after a partial update. Registered hooks then run once,
// coalesced in a microtask (before paint). Hooks must be idempotent; if a hook changes content itself
// the pass repeats, at most three times, so later hooks see what earlier ones added.
const hooks=new Set();
let queued=false,running=false,dirty=false;
function run(){
 queued=false;running=true;
 try{for(let pass=0;pass<3;pass++){dirty=false;for(const fn of hooks){try{fn()}catch(error){console.error('Render hook failed',error)}}if(!dirty)break}}
 finally{running=false;dirty=false}
 if(typeof document!=='undefined'&&document.dispatchEvent)document.dispatchEvent(new Event('playbook:after-render'));
}
export function contentChanged(){if(running){dirty=true;return}if(queued)return;queued=true;queueMicrotask(run)}
export function afterRender(fn){hooks.add(fn);contentChanged();return()=>hooks.delete(fn)}
if(typeof document!=='undefined'&&document.addEventListener){
for(const type of ['gridiron:render','gridiron:platform-mounted','gridiron:content'])document.addEventListener(type,contentChanged);
globalThis.addEventListener?.('hashchange',contentChanged);
// In-place updates made by synchronous UI handlers (filters, sort, selects, forms) settle before the next task.
for(const type of ['click','change','submit'])document.addEventListener(type,()=>setTimeout(contentChanged),true);
}
