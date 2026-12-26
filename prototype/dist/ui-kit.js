// Playbook UI kit: small vanilla behaviours layered on existing markup.
// Presentation only: no data is created, replaced or relabelled here.
// Bottom sheet and animated tabs follow the behaviour of EasyUI "Sheet"/"Animated Tabs"
// (MIT, github.com/Surajmaurya1/easyui); filter chips and profile menu follow affectUI
// "Filter Menu"/"Profile Menu" (MIT). All code here is an original vanilla implementation;
// see UI-KIT-LICENSES.txt.
import {runCountUps} from './stat-cards.js';
import {machine} from './state-machine.js';
import {afterRender} from './render-hooks.js';
import {authSession,isDevSwitchBusy,switchDevPreviewRole} from './api-client.js';
import {motionOff,syncMotionToggleUI} from './motion-prefs.js';
const phone=matchMedia('(max-width:900px)');

/* ---------------- 1. Bottom sheet for <dialog class="saved-dialog"> on phones ---------------- */
let lockedScroll=0;
function lockScroll(on){
 const html=document.documentElement;
 if(on&&!html.classList.contains('op-scroll-locked')){lockedScroll=scrollY;html.classList.add('op-scroll-locked');document.body.style.top=`-${lockedScroll}px`}
 else if(!on&&html.classList.contains('op-scroll-locked')){html.classList.remove('op-scroll-locked');document.body.style.top='';scrollTo(0,lockedScroll)}
}
// Per-sheet gesture machine:
//   idle ─press─▶ pressed ─drag─▶ dragging ─release─▶ settling ─settle─▶ idle
//   pressed ─release─▶ idle;  idle | pressed | dragging | settling ─close─▶ closing
//   any ─closed─▶ idle (the native close event, including closes from outside this file)
const SHEET={
 idle:{press:'pressed',close:'closing',closed:'idle'},
 pressed:{drag:'dragging',release:'idle',close:'closing',closed:'idle'},
 dragging:{release:'settling',close:'closing',closed:'idle'},
 settling:{settle:'idle',press:'pressed',close:'closing',closed:'idle'},
 closing:{closed:'idle'}
};
const sheets=new WeakMap();
const sheetState=d=>{let m=sheets.get(d);if(!m){m=machine('idle',SHEET);sheets.set(d,m)}return m};
function closeSheet(d){
 if(!d.open)return;
 if(motionOff()||!phone.matches){d.close();return}
 if(!sheetState(d).send('close'))return;
 d.style.transition='transform .22s cubic-bezier(.4,0,1,1)';d.style.transform='translateY(105%)';
 setTimeout(()=>d.close(),210);
}
function enhanceSheet(d){
 if(d.dataset.sheet)return;d.dataset.sheet='1';
 const sheet=sheetState(d);
 const handle=document.createElement('div');handle.className='op-sheet-handle';handle.setAttribute('aria-hidden','true');handle.innerHTML='<span></span>';
 d.prepend(handle);
 lockScroll(true);
 d.addEventListener('close',()=>{sheet.send('closed');d.style.transition='';d.style.transform='';if(!document.querySelector('dialog[open]'))lockScroll(false)});
 // Escape animates the sheet out instead of snapping (native cancel still closes if JS fails)
 d.addEventListener('cancel',e=>{if(phone.matches&&!motionOff()&&!e.defaultPrevented){e.preventDefault();closeSheet(d)}});
 // Tap on the backdrop (outside the sheet box) closes
 d.addEventListener('click',e=>{if(e.target!==d||!phone.matches)return;const r=d.getBoundingClientRect();if(e.clientY<r.top)closeSheet(d)});
 // Drag to dismiss: from the handle/header anywhere, or from content when scrolled to top
 let start=null,last=0,lastT=0,velocity=0;
 d.addEventListener('pointerdown',e=>{
  if(!phone.matches||e.button>0)return;
  if(e.target.closest('input,select,textarea,button,a,[contenteditable],.table-scroll,canvas'))return;
  const fromHandle=e.target.closest('.op-sheet-handle,header');
  if(!fromHandle&&d.scrollTop>0)return;
  if(!sheet.send('press'))return;
  start={y:e.clientY,id:e.pointerId,fromHandle};last=e.clientY;lastT=e.timeStamp;velocity=0;
 });
 d.addEventListener('pointermove',e=>{
  if(!start||e.pointerId!==start.id||!sheet.is('pressed','dragging'))return;
  const dy=e.clientY-start.y;
  if(sheet.is('pressed')){if(Math.abs(dy)<6)return;if(dy<0&&!start.fromHandle){start=null;sheet.send('release');return}sheet.send('drag');d.setPointerCapture(e.pointerId);d.style.transition='none'}
  const offset=dy>0?dy:-Math.sqrt(-dy)*2; // rubber-band upward
  d.style.transform=`translateY(${offset}px)`;
  velocity=(e.clientY-last)/Math.max(1,e.timeStamp-lastT);last=e.clientY;lastT=e.timeStamp;
  e.preventDefault();
 },{passive:false});
 const end=e=>{
  if(!start||e.pointerId!==start.id)return;
  const dy=e.clientY-start.y;start=null;
  if(!sheet.is('dragging')){sheet.send('release');return}
  if(dy>Math.min(140,d.offsetHeight*.3)||velocity>.6){closeSheet(d);return}
  sheet.send('release');
  d.style.transition='transform .42s cubic-bezier(.2,1.35,.4,1)';d.style.transform='';  // spring back
  setTimeout(()=>{if(sheet.send('settle'))d.style.transition=''},430);
 };
 d.addEventListener('pointerup',end);d.addEventListener('pointercancel',end);
}
// Every saved dialog opens through showModal; enhance it there.
const _showModal=HTMLDialogElement.prototype.showModal;
HTMLDialogElement.prototype.showModal=function(){
 const opener=document.activeElement,key=opener?.closest?.('[data-detail],[data-native-info]');
 const sel=key?(key.dataset.detail?`[data-detail="${CSS.escape(key.dataset.detail)}"]`:`[data-native-info="${CSS.escape(key.dataset.nativeInfo||'')}"]`):null;
 const r=_showModal.apply(this,arguments);
 if(this.classList.contains('saved-dialog')){enhanceSheet(this);
  // the opener may be re-rendered while the sheet is open; return focus to its replacement
  this.addEventListener('close',()=>setTimeout(()=>{if(sel&&(document.activeElement===document.body||!document.activeElement))document.querySelector(sel)?.focus()},0),{once:true})}
 return r};

export {closeSheet};

/* ---------------- 2. Animated segmented tabs (sliding pill driven by workspace-motion.ts) ---------------- */
let segRaf=0;const queueSeg=()=>{cancelAnimationFrame(segRaf);segRaf=requestAnimationFrame(()=>{runCountUps()})};
afterRender(queueSeg);
// Arrow-key roving for role=group segment bars (tablists already handle their own keys)
document.addEventListener('keydown',e=>{
 const g=e.target.closest?.('.tabs[role=group],.op-seg[role=group],.op-role-switch[role=group]');if(!g||!['ArrowLeft','ArrowRight'].includes(e.key))return;
 const items=[...g.querySelectorAll('button:not(:disabled)')];const i=items.indexOf(e.target);if(i<0)return;
 e.preventDefault();items[(i+(e.key==='ArrowRight'?1:-1)+items.length)%items.length].focus();
});

/* ---------------- 5. Undo toast for lineup moves ---------------- */
let toastTimer=0;
document.addEventListener('playbook:undoable',e=>{
 const {message,undo}=e.detail||{};if(!message||typeof undo!=='function')return;
 let t=document.querySelector('.op-toast');
 if(!t){t=document.createElement('div');t.className='op-toast';t.setAttribute('role','status');t.setAttribute('aria-live','polite');document.body.append(t)}
 t.innerHTML='<span></span><button type="button">Undo</button>';
 t.querySelector('span').textContent=message;
 const hide=()=>{t.classList.remove('is-on');clearTimeout(toastTimer)};
 t.querySelector('button').onclick=()=>{const ok=undo();hide();if(ok===false){t.querySelector('span').textContent='Undo no longer available'}};
 requestAnimationFrame(()=>t.classList.add('is-on'));
 clearTimeout(toastTimer);toastTimer=setTimeout(hide,6000);
});

/* ---------------- 5b. Shimmering text loading indicator while a page fetches ---------------- */
function skeletons(){
 const root=document.getElementById('platform-page');if(!root)return;
 const only=root.children.length===1&&root.firstElementChild.tagName==='P'&&/^Loading/i.test(root.textContent.trim());
 if(only&&!root.querySelector('.pb-shimmer-text')){root.firstElementChild.classList.add('op-loading-text','pb-shimmer-wrap');root.firstElementChild.innerHTML=`<span class="pb-shimmer-text">${root.firstElementChild.textContent.trim()}</span>`}
}
afterRender(skeletons);

/* ---------------- 6a. Player filter menu with removable chips (after affectUI "Filter Menu", MIT) ---------------- */
// The existing controls stay the source of truth; this only collapses them behind a Filters
// button and mirrors active values as chips. Removing a chip resets that control and fires
// the same change/input event the app already listens to.
let filtersOpen=false;
const opt=sel=>sel?.selectedOptions?.[0]?.textContent.trim()||sel?.value;
function activeFilters(panel){
 const q=s=>panel.querySelector(s),out=[];
 const team=q('#nfl-team');if(team&&team.value!=='ALL')out.push({label:`Team · ${opt(team)}`,el:team,reset:'ALL'});
 const health=q('#player-health');if(health&&health.value!=='all')out.push({label:opt(health),el:health,reset:'all'});
 const min=q('#min-points');if(min?.value!=='' && min)out.push({label:`≥ ${min.value} PPR`,el:min,reset:''});
 const max=q('#max-points');if(max?.value!=='' && max)out.push({label:`≤ ${max.value} PPR`,el:max,reset:''});
 const avail=q('#availability');if(avail&&avail.value!=='all')out.push({label:opt(avail),el:avail,reset:'all'});
 const search=q('#player-search');if(search?.value)out.push({label:`“${search.value}”`,el:search,reset:''});
 const colVal=q('input[aria-label="Column filter value"]');if(colVal?.value){const col=q('select[aria-label="Filter table column"]');out.push({label:`${col&&col.value!=='-1'?opt(col):'Any column'} · ${colVal.value}`,el:colVal,reset:''})}
 return out;
}
function resetControl(el,value){el.value=value;el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))}
function enhanceFilters(){
 const panel=document.querySelector('.table-panel');if(!panel||!panel.querySelector('#nfl-team,#player-search'))return;
 const bars=[...panel.querySelectorAll(':scope>.interactive-toolbar')];if(!bars.length)return;
 const toolbar=panel.querySelector(':scope>.table-toolbar');if(!toolbar)return;
 if(!panel.classList.contains('op-filterable'))panel.classList.add('op-filterable');if(panel.classList.contains('op-filters-open')!==filtersOpen)panel.classList.toggle('op-filters-open',filtersOpen);
 bars.forEach((b,i)=>{if(!b.classList.contains('op-filter-body'))b.classList.add('op-filter-body');if(!b.id)b.id=`op-filter-body-${i}`});
 const active=activeFilters(panel);
 let btn=toolbar.querySelector('.op-filter-toggle');
 if(!btn){btn=document.createElement('button');btn.type='button';btn.className='op-filter-toggle';toolbar.append(btn);
  btn.addEventListener('click',()=>{if(document.documentElement.dataset.filterSheet==='on'){document.dispatchEvent(new CustomEvent('playbook:open-filters',{detail:{opener:btn}}));return}filtersOpen=!filtersOpen;enhanceFilters();if(filtersOpen)panel.querySelector('.op-filter-body select,.op-filter-body input')?.focus()})}
 const setIf=(el,attr,v)=>{if(el.getAttribute(attr)!==v)el.setAttribute(attr,v)};setIf(btn,'aria-expanded',String(filtersOpen));setIf(btn,'aria-controls',bars.map(b=>b.id).join(' '));
 const btnHtml=`<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M7 12h10M10 18h4"/></svg>Filters${active.length?`<span class="op-count">${active.length}</span>`:''}`;if(btn.dataset.html!==btnHtml&&document.documentElement.dataset.filterSheet!=='on'){btn.innerHTML=btnHtml;btn.dataset.html=btnHtml}
 let chips=panel.querySelector(':scope>.op-chips');
 if(!chips){chips=document.createElement('div');chips.className='op-chips';chips.setAttribute('aria-label','Active filters');chips.setAttribute('role','group');toolbar.after(chips)}
 if(chips.hidden!==!active.length)chips.hidden=!active.length;
 const chipHtml=active.map((f,i)=>`<span class="op-chip">${f.label.replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]))}<button type="button" data-chip="${i}" aria-label="Remove filter ${f.label.replace(/"/g,'')}">×</button></span>`).join('')+(active.length>1?'<button type="button" class="op-chip-clear" data-chip="all">Clear all</button>':'');if(chips.dataset.html!==chipHtml){chips.innerHTML=chipHtml;chips.dataset.html=chipHtml}
 chips.onclick=e=>{const b=e.target.closest('[data-chip]');if(!b)return;const list=b.dataset.chip==='all'?active:[active[+b.dataset.chip]];list.forEach(f=>resetControl(f.el,f.reset));setTimeout(()=>document.querySelector('.op-filter-toggle')?.focus(),0)};
}
afterRender(enhanceFilters);
document.addEventListener('input',e=>{if(e.target.closest?.('.table-panel'))requestAnimationFrame(enhanceFilters)});
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&filtersOpen&&e.target.closest?.('.op-filter-body')){filtersOpen=false;enhanceFilters();document.querySelector('.op-filter-toggle')?.focus()}});
addEventListener('hashchange',()=>{filtersOpen=false});

/* ---------------- 6b. Profile / account menu (after affectUI "Profile Menu", MIT) ---------------- */
const PERSON='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="8.5" r="3.6"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>';
function buildProfile(){
 const bar=document.querySelector('.taskbar-actions');if(!bar||bar.querySelector('.op-profile'))return;
 const wrap=document.createElement('div');wrap.className='op-profile';
 wrap.innerHTML=`<button type="button" class="op-avatar" aria-haspopup="menu" aria-expanded="false" aria-label="Account menu">${PERSON}</button><div class="op-menu" role="menu" aria-label="Account" hidden><div class="op-menu-account"></div><div class="op-menu-group op-menu-prefs"><button role="menuitem" tabindex="-1" class="op-menu-theme" data-theme-toggle></button><button role="menuitem" tabindex="-1" class="op-menu-motion" data-motion-toggle></button></div></div>`;
 bar.append(wrap);
 const btn=wrap.firstElementChild,menu=wrap.lastElementChild,accountSlot=menu.querySelector('.op-menu-account');
 const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const syncAdminLink=user=>{const link=document.querySelector('#admin-link');if(link)link.hidden=user?.role!=='ADMIN'};
 const items=()=>[...menu.querySelectorAll('.op-role-btn:not(:disabled),[role=menuitem]:not(:disabled)')];
 const close=(focus=true)=>{menu.hidden=true;btn.setAttribute('aria-expanded','false');if(focus)btn.focus()};
 const accountState=machine('loading',{
  loading:{ok:'ready',fail:'failed'},
  ready:{ok:'ready',switch:'switching',reload:'loading'},
  switching:{ok:'ready',fail:'ready'},
  failed:{ok:'ready',reload:'loading'},
 });
 let session=null,switchError='',loadSeq=0,lastAccountKey='';

 function syncMenuControls(){
  const light=document.documentElement.dataset.theme==='light';
  const themeBtn=menu.querySelector('[data-theme-toggle]');
  if(themeBtn){themeBtn.textContent=light?'Theme: Light':'Theme: Dark';themeBtn.setAttribute('aria-label',`Switch to ${light?'dark':'light'} mode`)}
  syncMotionToggleUI();
 }

 function captureMenuFocus(){
  const a=document.activeElement;
  if(!a||!menu.contains(a))return null;
  if(a.matches('[data-dev-role]'))return `[data-dev-role="${CSS.escape(a.dataset.devRole)}"]`;
  if(a.matches('[data-op-logout]'))return '[data-op-logout]';
  if(a.matches('[data-theme-toggle]'))return '[data-theme-toggle]';
  if(a.matches('[data-motion-toggle]'))return '[data-motion-toggle]';
  if(a.matches('a[href]'))return `a[href="${CSS.escape(a.getAttribute('href'))}"]`;
  return null;
 }

 function accountRenderKey(){
  if(accountState.is('loading'))return 'loading';
  const me=session?.user||null;
  return JSON.stringify([accountState.state,Boolean(session?.devPreviewAuth),me?.email||'',me?.role||'',me?.verified??null,switchError]);
 }

 function renderMenu({focusRole='',focusFirst=false}={}){
  if(menu.hidden)return;
  syncMenuControls();
  const switching=accountState.is('switching');
  const failed=accountState.is('failed');
  const nextKey=accountRenderKey();
  const accountChanged=nextKey!==lastAccountKey;
  if(accountChanged){
   const activeWasInAccount=Boolean(document.activeElement&&accountSlot.contains(document.activeElement));
   const savedFocus=activeWasInAccount?captureMenuFocus():null;
   const me=session?.user||null,devPreview=Boolean(session?.devPreviewAuth);
   const link=(href,label)=>`<a role="menuitem" tabindex="-1" href="${href}">${label}</a>`;
   if(accountState.is('loading')){
    accountSlot.innerHTML='<div class="op-menu-head"><span class="pb-shimmer-text">Checking account…</span></div>';
   }else if(devPreview&&me){
    const role=me.role==='ADMIN'?'ADMIN':'USER';
    const isAdmin=role==='ADMIN';
    const head=`<div class="op-menu-head"><span class="op-avatar static">${esc((me.email||'?')[0].toUpperCase())}</span><div class="op-menu-identity"><strong>${esc(me.email||'Local preview')}</strong><small class="op-menu-role-meta"><span class="op-role-badge">${esc(role)}</span><span>${isAdmin?'Admin view':'User view'}</span></small></div></div>`;
    const roleSwitch=`<div class="op-menu-role"><span class="op-menu-role-label">Preview role</span><div class="op-role-switch" role="group" aria-label="Preview role"><button type="button" class="op-role-btn" data-dev-role="ADMIN" aria-pressed="${isAdmin?'true':'false'}" ${switching?'disabled':''}>Admin view</button><button type="button" class="op-role-btn" data-dev-role="USER" aria-pressed="${!isAdmin?'true':'false'}" ${switching?'disabled':''}>User view</button></div>${switching?'<p class="op-role-feedback" role="status">Switching view…</p>':switchError?`<p class="op-role-feedback is-error" role="alert">${esc(switchError)}</p>`:''}</div>`;
    accountSlot.innerHTML=head+roleSwitch+'<div class="op-menu-group">'+link('#account','Account')+link('#leagues','Your leagues')+link('#lab','Projection sources')+(isAdmin?link('#admin','Admin console'):'')+'</div>';
   }else{
    const head=me?`<div class="op-menu-head"><span class="op-avatar static">${esc((me.email||'?')[0].toUpperCase())}</span><div class="op-menu-identity"><strong>${esc(me.email||'Signed in')}</strong><small>${esc(me.role||'USER')}${me.verified===false?' · unverified':''}</small></div></div>`:`<div class="op-menu-head"><span class="op-avatar static">${PERSON}</span><div class="op-menu-identity"><strong>${failed?'Account status unavailable':'Not signed in'}</strong><small>${failed?'Could not reach the account service':'Sample demo works without an account'}</small></div></div>`;
    accountSlot.innerHTML=head+'<div class="op-menu-group">'+(me?link('#account','Account &amp; security')+link('#leagues','Your leagues'):link('#account','Sign in or create account'))+link('#lab','Projection sources')+(me?.role==='ADMIN'?link('#admin','Admin console'):'')+(me?`<button role="menuitem" tabindex="-1" data-op-logout>Sign out</button>`:'')+'</div>';
   }
   lastAccountKey=nextKey;
   if(!focusRole&&!focusFirst&&activeWasInAccount){
    const target=(savedFocus&&menu.querySelector(savedFocus))||items()[0];
    if(target&&!target.disabled)target.focus();
   }
  }
  if(focusRole&&!switching){
   const canFocus=!document.activeElement||document.activeElement===document.body||wrap.contains(document.activeElement);
   if(canFocus)menu.querySelector(`[data-dev-role="${CSS.escape(focusRole)}"]`)?.focus();
  }else if(focusFirst){
   items()[0]?.focus();
  }
 }

 async function refreshSession({focusFirst=false,fresh=false}={}){
  const seq=++loadSeq;
  try{
   const next=await authSession({fresh});
   if(seq!==loadSeq)return;
   session=next;accountState.send('ok');
   syncAdminLink(session.user);
  }catch{
   if(seq!==loadSeq)return;
   if(!session)accountState.send('fail');
  }
  if(!menu.hidden)renderMenu({focusFirst});
 }

 async function open(){
  switchError='';
  menu.hidden=false;btn.setAttribute('aria-expanded','true');
  renderMenu({focusFirst:true});
  await refreshSession({focusFirst:false,fresh:true});
 }

 btn.addEventListener('click',()=>menu.hidden?open():close());
 menu.addEventListener('click',async e=>{
  const roleBtn=e.target.closest('[data-dev-role]');
  if(roleBtn){
   const targetRole=roleBtn.dataset.devRole;
   if(accountState.is('switching')||isDevSwitchBusy()||session?.user?.role===targetRole)return;
   if(!accountState.send('switch'))return;
   switchError='';
   renderMenu();
   try{
    const next=await switchDevPreviewRole(targetRole,{source:'profile-menu'});
    if(next){
     ++loadSeq;
     session=next;
     syncAdminLink(session.user);
    }
    accountState.send('ok');
   }catch(err){
    switchError=err?.message||'Could not switch preview role.';
    accountState.send('fail');
   }finally{
    renderMenu({focusRole:targetRole});
   }
   return;
  }
  const t=e.target.closest('[role=menuitem]');if(!t)return;
  if(t.matches('[data-op-logout]')){t.disabled=true;try{await fetch('/api/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})}finally{location.hash='#account';location.reload()}return}
  if(t.matches('a'))close(false);
 });
 wrap.addEventListener('keydown',e=>{
  if(menu.hidden)return;const list=items(),i=list.indexOf(document.activeElement);
  if(e.key==='Escape'){e.preventDefault();close()}
  else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();list[(i+(e.key==='ArrowDown'?1:-1)+list.length)%list.length]?.focus()}
  else if(e.key==='Home'||e.key==='End'){e.preventDefault();list[e.key==='Home'?0:list.length-1]?.focus()}
  else if(e.key==='Tab')close(false);
 });
 document.addEventListener('playbook:auth-change',e=>{
  if(e.detail?.session){
   ++loadSeq;session=e.detail.session;accountState.send('ok');syncAdminLink(session.user);
   if(e.detail.source!=='profile-menu'&&!menu.hidden)renderMenu();
   return;
  }
  refreshSession({fresh:true});
 });
 document.addEventListener('keydown',e=>{if(!menu.hidden&&e.key==='Escape'){e.preventDefault();close()}});
 document.addEventListener('pointerdown',e=>{if(!menu.hidden&&!wrap.contains(e.target))close(false)});
 addEventListener('hashchange',()=>{if(!menu.hidden)close(false)});
 refreshSession();
}
buildProfile();
