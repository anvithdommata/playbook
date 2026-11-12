// Playbook overhaul behaviours (2026-11-09), spec: research/overhaul-study-2026-11-09.md.
// Presentation and navigation only. Every filter control here drives the app's existing controls
// (same ids, same events), so app.js stays the single source of truth for filtering and data.
// Nothing here creates, estimates or relabels a projection, score or source.
import {state,players,projection,filtered} from './app.js';
import {machine} from './state-machine.js';
const html=document.documentElement;
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
const fine=matchMedia('(hover:hover) and (pointer:fine)');
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const $=(s,r=document)=>r.querySelector(s);
const content=$('#content');
const ICON={
 search:'<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4.5 4.5"/></svg>',
 sliders:'<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>',
 close:'<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
 back:'<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg>'
};

/* ======================= P1.4 Players: search pill, chip row, filter sheet ======================= */
html.dataset.filterSheet='on';
const fire=(el,type)=>el&&el.dispatchEvent(new Event(type,{bubbles:true}));
const press=el=>el&&el.dispatchEvent(new MouseEvent('click',{bubbles:true,cancelable:true}));
const POS=[['ALL','All'],['QB','QB'],['RB','RB'],['WR','WR'],['TE','TE'],['FLEX','FLEX']];
const AVAIL=[['all','All players'],['available','Available'],['roster','My roster'],['watch','Watchlist']];
const HEALTH=[['all','Any status'],['healthy','No designation'],['questionable','Questionable']];
const SORT=[['projection','Projection'],['delta','Difference'],['name','Name']];
const playersPanel=()=>{const p=$('.table-panel',content);return p&&$('#player-search',p)&&$('#nfl-team',p)?p:null};
const finiteProjections=()=>players.map(p=>projection(p)).filter(Number.isFinite);
function activeCount(){let n=0;if(state.position!=='ALL')n++;if(state.availability!=='all')n++;if(state.health!=='all')n++;if(state.nflTeam!=='ALL')n++;if(state.minPoints!==''||state.maxPoints!=='')n++;return n}

function enhancePlayers(){
 const panel=playersPanel();html.classList.toggle('pb-players-sheet',!!panel);if(!panel)return;
 const toolbar=$(':scope>.table-toolbar',panel);if(!toolbar)return;
 toolbar.classList.add('pb-searchbar');
 const box=$('.search-box',toolbar);
 if(box&&!$('.pb-search-meta',box)){
  const n=filtered().length;
  box.insertAdjacentHTML('beforeend',`<span class="pb-search-meta" aria-hidden="true">${n} ${n===1?'player':'players'} · Week ${esc(state.week)} · PPR</span>${fine.matches?'<kbd class="pb-kbd" aria-hidden="true">/</kbd>':''}`);
  const input=$('#player-search',box);if(input&&!input.getAttribute('aria-describedby')){input.setAttribute('aria-keyshortcuts','/')}
 }
 const toggle=$('.op-filter-toggle',toolbar);
 if(toggle){
  if(toggle.getAttribute('aria-haspopup')!=='dialog'){toggle.setAttribute('aria-haspopup','dialog');toggle.removeAttribute('aria-controls')}
  const n=activeCount(),label=`Filters${n?` (${n} active)`:''}`;
  if(toggle.getAttribute('aria-label')!==label)toggle.setAttribute('aria-label',label);
  const want=`${ICON.sliders}${n?`<span class="op-count">${n}</span>`:''}`;
  if(toggle.dataset.pbHtml!==want){toggle.innerHTML=want;toggle.dataset.pbHtml=want;toggle.dataset.html=want}
 }
 if(!$('.pb-sentence',toolbar)){
  const opt=(list,cur)=>list.map(([v,l])=>`<option value="${esc(v)}" ${String(cur)===String(v)?'selected':''}>${esc(l)}</option>`).join('');
  toolbar.insertAdjacentHTML('afterbegin',`<p class="pb-sentence">Show <label><span class="sr-only">Position</span><select data-sentence="position">${opt([['ALL','all positions'],['QB','quarterbacks'],['RB','running backs'],['WR','wide receivers'],['TE','tight ends'],['FLEX','flex players']],state.position)}</select></label> from <label><span class="sr-only">Availability</span><select data-sentence="availability">${opt([['all','all players'],['available','available players'],['roster','my roster'],['watch','my watchlist']],state.availability)}</select></label> sorted by <label><span class="sr-only">Sort</span><select data-sentence="sort">${opt([['projection','projection'],['delta','difference'],['name','name']],state.sort)}</select></label></p>`);
 }
 const tabs=$('.tabs',toolbar);
 if(tabs&&!$('.pb-quick',toolbar)){
  const on=state.availability==='available';
  tabs.insertAdjacentHTML('afterend',`<div class="pb-quick" role="group" aria-label="Quick filters"><button type="button" class="pb-chip" data-pb-quick="available" aria-pressed="${on}">Available only</button><button type="button" class="pb-chip" data-pb-quick="watch" aria-pressed="${state.availability==='watch'}">Watchlist</button></div>`);
 }
}
content.addEventListener('change',e=>{
 const s=e.target.closest?.('[data-sentence]');if(!s)return;const k=s.dataset.sentence,v=s.value;
 if(k==='position')press($(`[data-position="${CSS.escape(v)}"]`,content));
 else if(k==='availability'){const a=$('#availability');if(a){a.value=v;fire(a,'change')}}
 else if(k==='sort'&&state.sort!==v)press($(`[data-sort="${CSS.escape(v)}"]`,content));
 setTimeout(()=>$(`[data-sentence="${k}"]`)?.focus(),60);
});
content.addEventListener('click',e=>{
 const q=e.target.closest('[data-pb-quick]');if(!q)return;
 const sel=$('#availability');if(!sel)return;
 sel.value=state.availability===q.dataset.pbQuick?'all':q.dataset.pbQuick;fire(sel,'change');
 setTimeout(()=>$(`[data-pb-quick="${q.dataset.pbQuick}"]`)?.focus(),60);
});
// "/" focuses player search (desktop convention); Cmd/Ctrl+K stays the existing global palette.
document.addEventListener('keydown',e=>{
 if(e.key!=='/'||e.metaKey||e.ctrlKey||e.altKey||e.target.closest?.('input,textarea,select,[contenteditable]')||$('dialog[open]'))return;
 const input=$('#player-search')||$('#saved-player-search');if(!input||!input.offsetParent)return;
 e.preventDefault();input.focus();input.select?.();
});

let sheet=null,sheetOpener=null;
function seg(name,items,current){return `<div class="pb-seg" role="group" aria-label="${esc(name)}">${items.map(([v,l])=>`<button type="button" data-v="${esc(v)}" aria-pressed="${String(current)===String(v)}">${esc(l)}</button>`).join('')}</div>`}
function histogram(){
 const values=finiteProjections();if(values.length<2)return `<p class="pb-fs-note">Not enough projected values to chart.</p>`;
 const top=Math.ceil(Math.max(...values)/5)*5||5,bins=12,size=top/bins,counts=Array(bins).fill(0);
 for(const v of values)counts[Math.min(bins-1,Math.floor(v/size))]++;
 const peak=Math.max(...counts),lo=state.minPoints===''?0:Number(state.minPoints),hi=state.maxPoints===''?top:Number(state.maxPoints);
 return `<div class="pb-hist" data-top="${top}" aria-hidden="true">${counts.map((c,i)=>`<i style="height:${c?Math.max(8,c/peak*100):2}%" class="${(i+1)*size>lo&&i*size<hi?'in':''}"></i>`).join('')}</div><div class="pb-range"><input type="range" min="0" max="${top}" step="0.5" value="${lo}" data-range="min" aria-label="Minimum projected PPR"><input type="range" min="0" max="${top}" step="0.5" value="${Math.min(hi,top)}" data-range="max" aria-label="Maximum projected PPR"></div><p class="pb-fs-note">${values.length} players with a projected value · ${players.length-values.length} without one are hidden by a point range</p>`;
}
function sheetBody(){
 const teams=[...new Set(players.map(p=>p.team))].sort();
 return `<section><h3 id="pb-fs-pos">Position</h3>${seg('Position',POS,state.position)}</section>
 <section><h3>Availability</h3><div class="pb-tiles" role="group" aria-label="Availability">${AVAIL.map(([v,l])=>`<button type="button" data-v="${v}" aria-pressed="${state.availability===v}">${esc(l)}</button>`).join('')}</div></section>
 <section><h3>Projected PPR <small>Playbook sample forecasts</small></h3>${histogram()}<div class="pb-minmax"><label>Minimum<input type="number" inputmode="decimal" min="0" max="200" step="0.1" data-mm="min-points" value="${esc(state.minPoints)}" placeholder="No minimum"></label><span aria-hidden="true">–</span><label>Maximum<input type="number" inputmode="decimal" min="0" max="200" step="0.1" data-mm="max-points" value="${esc(state.maxPoints)}" placeholder="No maximum"></label></div></section>
 <section><h3>Status</h3>${seg('Status',HEALTH,state.health)}<p class="pb-fs-note">Designations in the sample pool are illustrative.</p></section>
 <section><h3>NFL team</h3><label class="pb-select"><span class="sr-only">NFL team</span><select data-team><option value="ALL">All teams</option>${teams.map(t=>`<option ${state.nflTeam===t?'selected':''}>${esc(t)}</option>`).join('')}</select></label></section>
 <section><h3>Sort by</h3>${seg('Sort by',SORT,state.sort)}</section>`;
}
function syncSheet(){
 if(!sheet?.open)return;
 const n=filtered().length,body=$('.pb-fs-body',sheet),y=body.scrollTop,focusKey=document.activeElement?.closest?.('[data-v],[data-mm],[data-team],[data-range]');
 const key=focusKey?(focusKey.dataset.mm?`[data-mm="${focusKey.dataset.mm}"]`:focusKey.dataset.range?`[data-range="${focusKey.dataset.range}"]`:focusKey.matches('[data-team]')?'[data-team]':null):null;
 const groupIdx=focusKey?.dataset.v!==undefined?[...sheet.querySelectorAll('.pb-seg,.pb-tiles')].indexOf(focusKey.parentElement):-1,val=focusKey?.dataset.v;
 if(!(focusKey?.matches('[data-mm]')))body.innerHTML=sheetBody(); else{
  // keep the field being typed in; refresh everything else
  const tmp=document.createElement('div');tmp.innerHTML=sheetBody();
  for(const sec of [...body.children].keys()){const a=body.children[sec],b=tmp.children[sec];if(!a.contains(focusKey))a.replaceWith(b.cloneNode(true))}
 }
 body.scrollTop=y;
 if(key&&!focusKey.matches('[data-mm]'))$(key,body)?.focus();
 else if(groupIdx>=0)sheet.querySelectorAll('.pb-seg,.pb-tiles')[groupIdx]?.querySelector(`[data-v="${CSS.escape(val)}"]`)?.focus();
 const show=$('[data-fs-show]',sheet);show.innerHTML=`<span>Show <span class="pb-num">${n}</span> ${n===1?"player":"players"}</span>`;
 show.disabled=false;$('[data-fs-clear]',sheet).disabled=!activeCount();
 const live=$('.pb-fs-live',sheet);if(live)live.textContent=`${n} ${n===1?'player matches':'players match'}`;
}
function applyAndSync(fn){fn();requestAnimationFrame(()=>requestAnimationFrame(syncSheet))}
function buildSheet(){
 sheet=document.createElement('dialog');sheet.className='saved-dialog pb-filter-sheet';sheet.setAttribute('aria-labelledby','pb-fs-title');
 sheet.innerHTML=`<header class="pb-fs-head"><span></span><h2 id="pb-fs-title">Filters</h2><button type="button" class="icon-button" data-fs-close aria-label="Close filters">${ICON.close}</button></header><div class="pb-fs-body"></div><p class="pb-fs-live sr-only" role="status" aria-live="polite"></p><footer class="pb-fs-foot"><button type="button" class="pb-btn pb-btn-ghost" data-fs-clear>Clear all</button><button type="button" class="pb-btn pb-btn-primary" data-fs-show>Show players</button></footer>`;
 document.body.append(sheet);
 sheet.addEventListener('click',e=>{
  if(e.target.closest('[data-fs-close],[data-fs-show]')){sheet.close();return}
  if(e.target.closest('[data-fs-clear]')){applyAndSync(()=>{const reset=$('#reset-player-filters');if(reset)press(reset);requestAnimationFrame(()=>{const a=$('#availability');if(a&&a.value!=='all'){a.value='all';fire(a,'change')}if(state.position!=='ALL')press($('[data-position="ALL"]',content))})});setTimeout(syncSheet,120);return}
  const b=e.target.closest('[data-v]');if(!b)return;
  const group=b.parentElement.getAttribute('aria-label'),v=b.dataset.v;
  applyAndSync(()=>{
   if(group==='Position')press($(`[data-position="${CSS.escape(v)}"]`,content));
   else if(group==='Availability'){const s=$('#availability');if(s){s.value=v;fire(s,'change')}}
   else if(group==='Status'){const s=$('#player-health');if(s){s.value=v;fire(s,'change')}}
   else if(group==='Sort by'&&state.sort!==v)press($(`[data-sort="${CSS.escape(v)}"]`,content));
  });
 });
 sheet.addEventListener('change',e=>{
  if(e.target.matches('[data-team]'))applyAndSync(()=>{const s=$('#nfl-team');if(s){s.value=e.target.value;fire(s,'change')}});
  if(e.target.matches('[data-range]')){const which=e.target.dataset.range,top=Number(e.target.max),other=$(`[data-range="${which==='min'?'max':'min'}"]`,sheet);let v=Number(e.target.value);
   if(which==='min'&&v>Number(other.value))v=Number(other.value);if(which==='max'&&v<Number(other.value))v=Number(other.value);
   const id=which==='min'?'min-points':'max-points',val=(which==='min'&&v<=0)||(which==='max'&&v>=top)?'':String(v);
   applyAndSync(()=>{const s=document.getElementById(id);if(s){s.value=val;fire(s,'input')}})}
 });
 let t=0;sheet.addEventListener('input',e=>{
  if(e.target.matches('[data-range]')){const lo=Number($('[data-range="min"]',sheet).value),hi=Number($('[data-range="max"]',sheet).value),top=Number(e.target.max),bars=[...sheet.querySelectorAll('.pb-hist i')],size=top/bars.length;bars.forEach((b,i)=>b.classList.toggle('in',(i+1)*size>Math.min(lo,hi)&&i*size<Math.max(lo,hi)))}
  if(!e.target.matches('[data-mm]'))return;clearTimeout(t);const id=e.target.dataset.mm,val=e.target.value;
  t=setTimeout(()=>applyAndSync(()=>{const s=document.getElementById(id);if(s){s.value=val;fire(s,'input')}}),250);
 });
 sheet.addEventListener('close',()=>{const o=sheetOpener;sheetOpener=null;requestAnimationFrame(()=>($('.op-filter-toggle')||o)?.focus())});
}
document.addEventListener('playbook:open-filters',e=>{
 if(!playersPanel())return;
 if(!sheet)buildSheet();sheetOpener=e.detail?.opener||null;
 $('.pb-fs-body',sheet).innerHTML=sheetBody();sheet.showModal();syncSheet();
 $('.pb-seg button[aria-pressed="true"]',sheet)?.focus();
});

/* ======================= P1.5 Onboarding / league setup (#setup) ======================= */
// A guided front end for the existing account + league APIs: POST /api/auth/login,
// POST /api/auth/register, POST /api/leagues {name,faab}, POST /api/leagues/join {code}.
// Nothing is stored until the final step calls those endpoints; scoring (PPR) and the
// 12-team cap are fixed by the league engine today and are shown, not offered as choices.
const OB_STEPS={create:['intent','name','faab','review','account'],join:['intent','code','account']};
// Two explicit machines drive setup. The step index is only a position on the chosen path and
// only moves while the flow is editing.
//   flow:    editing ─submit─▶ submitting ─ok─▶ done        (fail returns to editing)
//   account: unknown ─check─▶ checking ─▶ signed-in | signed-out
//            signed-out ─auth─▶ authenticating ─▶ signed-in | signed-out;  signed-in ─expire─▶ signed-out
const OB_FLOW={editing:{submit:'submitting'},submitting:{ok:'done',fail:'editing'},done:{}};
const OB_ACCOUNT={unknown:{check:'checking'},checking:{in:'signed-in',out:'signed-out'},'signed-out':{auth:'authenticating'},authenticating:{in:'signed-in',out:'signed-out'},'signed-in':{expire:'signed-out'}};
let ob=null;
const obApi=async(path,data)=>{const r=await fetch('/api'+path,{method:data===undefined?'GET':'POST',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data),credentials:'same-origin'});let b={};try{b=await r.json()}catch{}if(!r.ok)throw Object.assign(new Error(b.error||'Request failed'),{status:r.status});return b};
const obFetchUser=async()=>{try{const r=await fetch('/api/auth/me',{credentials:'same-origin'});return r.ok?(await r.json()).user||null:null}catch{return null}};
const field=(label,name,type='text',attrs='')=>`<label class="ob-field"><span>${label}</span><input name="${name}" type="${type}" ${attrs}></label>`;
function obState(){return ob??={intent:null,name:'',faab:null,code:'',step:0,user:null,result:null,error:'',returnTo:'home',mode:'signin',needCode:false,flow:machine('editing',OB_FLOW),account:machine('unknown',OB_ACCOUNT)}}
const obBusy=s=>s.flow.is('submitting')||s.account.is('authenticating');
function obSteps(){return OB_STEPS[obState().intent||'create']}
function obValid(){
 const s=obState(),k=obSteps()[s.step];
 if(k==='intent')return !!s.intent;
 if(k==='name')return s.name.trim().length>=3&&s.name.trim().length<=80;
 if(k==='faab')return Number.isInteger(s.faab)&&s.faab>=0&&s.faab<=10000;
 if(k==='code')return /^[0-9a-f]{12}$/i.test(s.code.trim());
 if(k==='review')return true;
 return false;
}
const choice=(group,v,title,sub,checked)=>`<button type="button" class="ob-choice" role="radio" aria-checked="${checked}" data-ob="${group}" data-v="${esc(v)}"><span class="ob-choice-mark" aria-hidden="true"></span><span><strong>${esc(title)}</strong>${sub?`<small>${esc(sub)}</small>`:''}</span></button>`;
const DIAGRAM=`<svg class="ob-diagram" viewBox="0 0 120 64" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><circle cx="20" cy="46" r="6"/><circle cx="46" cy="46" r="6"/><circle cx="72" cy="46" r="6"/><path d="M95 40l10 10M105 40 95 50"/><path class="ob-route" d="M46 38C46 22 62 14 82 16s26 4 30 0" stroke-dasharray="3 5"/><path d="M108 12l4 4-5 3"/></g></svg>`;
function obScreen(){
 const s=obState(),k=obSteps()[s.step],r=s.result;
 if(s.flow.is('done'))return `<div class="ob-done" role="status">${DIAGRAM.replace('ob-diagram','ob-diagram ob-diagram-done')}<div class="ob-burst" aria-hidden="true">${'XOXOXOXO'.split('').map((c,i)=>`<i style="--i:${i}">${c}</i>`).join('')}</div><h2 class="ob-q" tabindex="-1">${r.kind==='create'?'Your league is ready.':'You’re in.'}</h2><p class="ob-lede">${r.kind==='create'?`<strong>${esc(r.name)}</strong> was created on your account. Share this invite code with your league mates:`:'You joined the league on your account. Lineups, trades and messages are on the Leagues page.'}</p>${r.code?`<div class="ob-code"><code>${esc(r.code)}</code><button type="button" class="pb-btn" data-ob-copy>Copy code</button></div>`:''}</div>`;
 if(k==='intent')return `<h2 class="ob-q" tabindex="-1">What would you like to do?</h2><p class="ob-lede">Pick one. You can do the others later.</p><div class="ob-choices" role="radiogroup" aria-label="Choose a starting point">${choice('intent','create','Start a new league','You’ll be the league manager',s.intent==='create')}${choice('intent','join','Join a league','Use an invite code from your manager',s.intent==='join')}${choice('intent','sample','Look around first','Open the sample Panthers vs Packers workspace',s.intent==='sample')}</div>`;
 if(k==='name')return `<h2 class="ob-q" tabindex="-1">What’s your league called?</h2><p class="ob-lede">${s.intent==='create'?'Good call. Every league needs a name your friends will recognise.':''}</p>${field('League name','ob-name','text',`value="${esc(s.name)}" maxlength="80" minlength="3" autocomplete="off" placeholder="e.g. Sunday Syndicate" aria-describedby="ob-name-hint"`)}<p class="ob-hint" id="ob-name-hint">3–80 characters.</p>`;
 if(k==='faab')return `<h2 class="ob-q" tabindex="-1">How much FAAB should each team get?</h2><p class="ob-lede">Free-agent budget for blind waiver bids.</p><div class="ob-choices ob-grid" role="radiogroup" aria-label="FAAB budget">${[[100,'$100','The common default'],[200,'$200','More room to bid'],[1000,'$1,000','Finer-grained bids'],[0,'No FAAB','$0 budget']].map(([v,t,sub])=>choice('faab',v,t,sub,s.faab===v)).join('')}</div>`;
 if(k==='code')return `<h2 class="ob-q" tabindex="-1">Enter your invite code</h2><p class="ob-lede">Your league manager can find it on their Leagues page.</p>${field('Invite code','ob-code','text',`value="${esc(s.code)}" maxlength="12" autocomplete="off" autocapitalize="off" spellcheck="false" inputmode="latin" placeholder="12 characters" class="ob-mono" aria-describedby="ob-code-hint"`)}<p class="ob-hint" id="ob-code-hint">Twelve letters and numbers, like 3fa94c0b12de.</p>`;
 if(k==='review')return `<h2 class="ob-q" tabindex="-1">Looks good. Here’s your league.</h2><p class="ob-lede">Nothing is saved yet. Your league is created on the last step.</p><dl class="ob-review"><div><dt>Name</dt><dd>${esc(s.name.trim())}</dd></div><div><dt>FAAB budget</dt><dd>${s.faab===0?'No FAAB ($0)':'$'+s.faab.toLocaleString()}</dd></div><div><dt>Scoring</dt><dd>PPR <small>set by the league engine</small></dd></div><div><dt>Teams</dt><dd>Up to 12 <small>set by the league engine</small></dd></div></dl>`;
 if(k==='account'){
  if(s.account.is('unknown','checking'))return `<h2 class="ob-q" tabindex="-1">Checking your account…</h2><div class="op-skel" style="height:56px;border-radius:12px;margin-top:20px"></div>`;
  const what=s.intent==='join'?'join this league':'create your league';
  if(s.account.is('signed-in'))return `<h2 class="ob-q" tabindex="-1">Last step: ${s.intent==='join'?'join the league':'create the league'}.</h2><p class="ob-lede">Signed in as <strong>${esc(s.user?.email||'your account')}</strong>. We’ll ${what} on this account.</p>`;
  return `<h2 class="ob-q" tabindex="-1">Last step: sign in to ${what}.</h2><p class="ob-lede">Leagues are saved to an account. Nothing has been saved yet.</p><div class="pb-seg ob-authseg" role="group" aria-label="Account">${[['signin','Sign in'],['register','Create account']].map(([v,l])=>`<button type="button" data-ob-mode="${v}" aria-pressed="${s.mode===v}">${l}</button>`).join('')}</div><form class="ob-auth" data-ob-auth novalidate>${field('Email','email','email','autocomplete="email" required')}${field(s.mode==='register'?'Password · at least 8 characters':'Password','password','password',`autocomplete="${s.mode==='register'?'new-password':'current-password'}" minlength="8" maxlength="128" required`)}${s.mode==='signin'&&s.needCode?field('Authenticator code','code','text','inputmode="numeric" autocomplete="one-time-code" maxlength="8"'):''}<button class="pb-btn pb-btn-primary ob-auth-submit">${s.mode==='register'?'Create account':'Sign in'}</button>${s.mode==='register'?'<p class="ob-hint">New accounts must verify their email before signing in. After that, come back to this guide or use the Leagues page.</p>':''}</form>`;
 }
 return '';
}
function obContinueLabel(){const s=obState(),k=obSteps()[s.step];if(s.flow.is('done'))return 'Open your league';if(k==='account')return s.account.is('signed-in')?(s.intent==='join'?'Join league':'Create league'):'Continue';if(k==='intent'&&s.intent==='sample')return 'Open the sample';return 'Continue'}
function obProgress(){const s=obState(),steps=obSteps();return s.flow.is('done')?100:Math.round(10+90*(s.step+(obValid()?.5:0))/steps.length)}
function obRender(focusQ=true){
 const d=$('#pb-onboard');if(!d)return;const s=obState(),steps=obSteps(),k=steps[s.step],done=s.flow.is('done'),busy=obBusy(s);
 const pct=obProgress();
 $('.ob-progress',d).setAttribute('aria-valuenow',String(pct));$('.ob-progress i',d).style.width=pct+'%';
 $('.ob-progress',d).setAttribute('aria-valuetext',done?'Complete':`Step ${s.step+1} of ${steps.length}`);
 const back=$('[data-ob-back]',d);back.hidden=s.step===0||done;back.disabled=busy;
 $('[data-ob-close]',d).disabled=s.flow.is('submitting');
 const stage=$('.ob-stage',d);const key=done?'done':k,enter=stage.dataset.shown!==key;stage.dataset.shown=key;stage.innerHTML=`<div class="ob-screen${enter?' ob-enter':''}" data-step="${esc(k)}">${obScreen()}</div>`;
 const cont=$('[data-ob-next]',d);cont.textContent=busy?'Working…':obContinueLabel();
 cont.disabled=busy||(!done&&!(k==='account'?s.account.is('signed-in'):obValid()));
 cont.hidden=k==='account'&&s.account.is('signed-out','authenticating')&&!done;
 const err=$('.ob-error',d);err.textContent=s.error||'';err.hidden=!s.error;
 if(focusQ)requestAnimationFrame(()=>{const input=$('.ob-stage input',d);(k==='name'||k==='code')&&input?input.focus():$('.ob-q',d)?.focus()});
}
async function obLoadMe(){const s=obState();if(!s.account.send('check'))return;const user=await obFetchUser();if(ob!==s)return;s.user=user;s.account.send(user?'in':'out');obRender(false)}
async function obNext(){
 const s=obState(),k=obSteps()[s.step];if(obBusy(s))return;s.error='';
 if(s.flow.is('done')){closeOnboarding('leagues');return}
 if(k==='intent'&&s.intent==='sample'){const sel=$('#workspace-source');if(sel&&sel.value!=='sample'){sel.value='sample';fire(sel,'change')}closeOnboarding('team');return}
 if(k==='account'){
  if(!s.account.is('signed-in')||!s.flow.send('submit'))return;obRender(false);
  try{if(s.intent==='join'){await obApi('/leagues/join',{code:s.code.trim().toLowerCase()});s.result={kind:'join'}}
   else{const r=await obApi('/leagues',{name:s.name.trim(),faab:s.faab});s.result={kind:'create',name:s.name.trim(),code:r.code}}
   s.flow.send('ok')}
  catch(e){s.flow.send('fail');s.error=e.status===401?'Your session ended. Sign in again to continue.':e.message;if(e.status===401){s.user=null;s.account.send('expire')}}
  if(ob===s)obRender();return;
 }
 if(!obValid())return;s.step++;
 if(obSteps()[s.step]==='account')obLoadMe();
 obRender();
}
function openOnboarding(){
 let d=$('#pb-onboard');
 if(!d){
  d=document.createElement('dialog');d.id='pb-onboard';d.className='pb-onboard';d.setAttribute('aria-label','Set up Playbook');
  d.innerHTML=`<div class="ob-bg tex-grid" aria-hidden="true"></div><div class="ob-shell"><div class="ob-top"><button type="button" class="ob-icon" data-ob-back aria-label="Back">${ICON.back}</button><div class="ob-progress" role="progressbar" aria-label="Setup progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="10"><i></i></div><button type="button" class="ob-icon" data-ob-close aria-label="Close setup">${ICON.close}</button></div><div class="ob-stage" aria-live="polite"></div><p class="ob-error" role="alert" hidden></p></div><footer class="ob-foot"><button type="button" class="pb-btn pb-btn-primary pb-btn-edge" data-ob-next disabled>Continue</button></footer>`;
  document.body.append(d);
  // Closing while the league request is in flight would hide its result, so it waits.
  d.addEventListener('cancel',e=>{e.preventDefault();if(!obState().flow.is('submitting'))closeOnboarding()});
  d.addEventListener('click',async e=>{
   const s=obState();
   if(e.target.closest('[data-ob-close]')){if(!s.flow.is('submitting'))closeOnboarding();return}
   if(e.target.closest('[data-ob-back]')){if(s.step>0&&s.flow.is('editing')&&!obBusy(s)){s.step--;s.error='';obRender()}return}
   if(e.target.closest('[data-ob-next]'))return obNext();
   if(e.target.closest('[data-ob-copy]')){const b=e.target.closest('[data-ob-copy]');try{await navigator.clipboard.writeText(s.result.code);b.textContent='Copied'}catch{b.textContent='Select and copy the code'}return}
   const m=e.target.closest('[data-ob-mode]');if(m){if(obBusy(s))return;s.mode=m.dataset.obMode;s.error='';s.needCode=false;obRender(false);$('.ob-auth input',d)?.focus();return}
   const c=e.target.closest('.ob-choice');if(!c||!s.flow.is('editing'))return;
   const g=c.dataset.ob,v=c.dataset.v;
   if(g==='intent'){if(s.intent!==v){s.intent=v;s.step=0}}
   if(g==='faab')s.faab=Number(v);
   obRender(false);$(`.ob-choice[data-v="${CSS.escape(v)}"]`,d)?.focus();
  });
  d.addEventListener('keydown',e=>{
   const c=e.target.closest?.('.ob-choice');
   if(c&&['ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();const all=[...d.querySelectorAll('.ob-choice')],i=all.indexOf(c),n=all[(i+(['ArrowDown','ArrowRight'].includes(e.key)?1:-1)+all.length)%all.length];n.focus();n.click();return}
   if(e.key==='Enter'&&e.target.matches?.('.ob-stage input')&&!e.target.closest('form')){e.preventDefault();obNext()}
  });
  d.addEventListener('input',e=>{const s=obState();if(e.target.name==='ob-name')s.name=e.target.value;if(e.target.name==='ob-code')s.code=e.target.value;if(['ob-name','ob-code'].includes(e.target.name)){$('[data-ob-next]',d).disabled=!obValid();const pct=obProgress();$('.ob-progress i',d).style.width=pct+'%';$('.ob-progress',d).setAttribute('aria-valuenow',String(pct))}});
  d.addEventListener('submit',async e=>{
   if(!e.target.matches('[data-ob-auth]'))return;e.preventDefault();const s=obState(),b=Object.fromEntries(new FormData(e.target));
   if(!b.email||!b.password){s.error='Enter your email and password.';obRender(false);return}
   if(!s.account.send('auth'))return;
   e.target.querySelector('button').disabled=true;s.error='';$('[data-ob-back]',d).disabled=true;
   try{
    if(s.mode==='register'){const r=await obApi('/auth/register',{email:b.email,password:b.password});s.account.send('out');if(ob!==s)return;s.mode='signin';obRender(false);$('.ob-stage',d).insertAdjacentHTML('beforeend',`<p class="ob-note" role="status">${esc(r.message||'Registration received.')} Your league has not been created yet.</p>`);return}
    const r=await obApi('/auth/login',{email:b.email,password:b.password,...(b.code?{code:b.code}:{})});
    const user=r.user||await obFetchUser();s.user=user;s.account.send(user?'in':'out');
    if(!user)s.error='Signed in, but your account could not be loaded. Try again.';
   }catch(err){s.account.send('out');s.error=err.message;if(/code|factor|mfa/i.test(err.message))s.needCode=true}
   if(ob===s)obRender(false);
  });
 }
 if(!d.open){d.showModal();html.classList.add('pb-onboarding')}
 document.title='Set up · Playbook';obRender();
}
function closeOnboarding(to){
 const d=$('#pb-onboard'),s=obState();if(d?.open)d.close();html.classList.remove('pb-onboarding');
 const dest=to||s.returnTo||'home';ob=null;
 if(location.hash==='#setup'){location.hash=dest}
}
function routeOnboarding(){if(location.hash==='#setup'){const s=obState();if(!$('#pb-onboard')?.open){const prev=html.dataset.page;s.returnTo=prev&&prev!=='setup'?prev:'home'}openOnboarding()}else if($('#pb-onboard')?.open){$('#pb-onboard').close();html.classList.remove('pb-onboarding');ob=null}}
addEventListener('hashchange',routeOnboarding);routeOnboarding();

/* ======================= P1.7 Scroll reveal (once per route visit) ======================= */
// Only items below the fold when a route first renders are revealed (opacity + 12px rise,
// 560ms ease-out, <=6 staggered). Re-renders after that (live refreshes, filters) never hide
// content, and reduced motion skips the effect entirely.
const REVEAL='.op-stat,.platform-card,.panel,.home-feature,.pb-reveal,.op-scoreboard,.ld-tile,.nfl-roster-row,.nfl-duel-row,.nfl-section-title,.nfl-bench';
let revealWindow=0;const revealIO='IntersectionObserver' in window?new IntersectionObserver(entries=>{let i=0;for(const e of entries){if(!e.isIntersecting)continue;const el=e.target;revealIO.unobserve(el);el.style.transitionDelay=Math.min(i++,5)*70+'ms';el.classList.add('pb-rv-in');setTimeout(()=>{el.classList.remove('pb-rv','pb-rv-in');el.style.transitionDelay=''},900)}},{rootMargin:'0px 0px -8% 0px',threshold:.08}):null;
function armReveal(){revealWindow=performance.now()+2500}
function applyReveal(root=document){
 if(!revealIO||reduced.matches||performance.now()>revealWindow||html.classList.contains('in-frame'))return;
 const fold=innerHeight;
 for(const el of root.querySelectorAll(REVEAL)){if(el.dataset.rv)continue;el.dataset.rv='1';const r=el.getBoundingClientRect();if(r.top<fold||r.height===0||el.closest('dialog')||el.parentElement?.closest('.pb-rv'))continue;el.classList.add('pb-rv');revealIO.observe(el)}
}
addEventListener('hashchange',armReveal);armReveal();

/* ======================= P2.8 Landing: sticky how-it-works step swap (landing only) ======================= */
let howIO=null;
function enhanceLanding(){
 const how=content.querySelector('.ld-how');if(!how||how.dataset.pb)return;how.dataset.pb='1';
 const stage=how.querySelector('.ld-stage'),steps=[...how.querySelectorAll('.ld-step')];
 const set=i=>{stage.dataset.active=String(i);steps.forEach((s,k)=>s.classList.toggle('is-active',k===i))};
 set(0);if(reduced.matches||!('IntersectionObserver' in window)){steps.forEach(s=>s.classList.add('is-active'));stage.dataset.active='2';return}
 how.classList.add('ld-js');howIO?.disconnect();
 howIO=new IntersectionObserver(es=>{for(const e of es)if(e.isIntersecting)set(steps.indexOf(e.target))},{rootMargin:'-45% 0px -45% 0px'});
 steps.forEach(s=>howIO.observe(s));
}

/* ======================= P2.10 Odometer score digits (Matchup) ======================= */
// Rolls digits only when a supplied score changes between renders on the same route; the first
// render shows the value as-is (nothing animates up from an invented zero). Non-numeric text
// such as Unavailable is never touched.
const lastScores=new Map();
export function odometer(el,from,to){
 const a=String(from),b=String(to);if(a===b)return;
 const w=Math.max(a.length,b.length),pa=a.padStart(w,' '),pb=b.padStart(w,' ');
 el.setAttribute('aria-label',b);
 el.innerHTML='<span class="pb-odo" aria-hidden="true">'+[...pb].map((c,i)=>{const isD=/\d/.test(c)&&/\d/.test(pa[i]);if(!isD)return '<span class="pb-odo-col"><span>'+(c===' '?'':c)+'</span></span>';const s=+pa[i],e=+c,n=(e-s+10)%10;return '<span class="pb-odo-col" data-n="'+n+'">'+Array.from({length:n+1},(_,k)=>'<span>'+((s+k)%10)+'</span>').join('')+'</span>'}).join('')+'</span>';
 if(reduced.matches){el.textContent=b;return}
 requestAnimationFrame(()=>requestAnimationFrame(()=>{for(const col of el.querySelectorAll('.pb-odo-col[data-n]'))col.style.transform='translateY(-'+col.dataset.n+'em)'}));
 setTimeout(()=>{if(el.isConnected&&el.getAttribute('aria-label')===b){el.textContent=b;el.removeAttribute('aria-label')}},700);
}
function enhanceScores(){
 for(const el of content.querySelectorAll('.op-scoreboard .nfl-match-team strong')){
  const side=el.closest('.nfl-match-team')?.classList.contains('away')?'away':'home',key=location.hash+'|'+side,txt=el.textContent.trim();
  if(!/^\d+(\.\d+)?$/.test(txt)){lastScores.delete(key);continue}
  const prev=lastScores.get(key);lastScores.set(key,txt);
  if(prev&&prev!==txt&&!el.querySelector('.pb-odo'))odometer(el,prev,txt);
 }
}

/* ======================= scheduling ======================= */
let raf=0;
// Entry point to the guided setup from the Leagues page (the plain forms stay available)
function enhanceLeagues(){const form=content.querySelector('form[data-platform-form="create-league"]');if(!form||content.querySelector('.pb-setup-cta'))return;const cols=form.closest('.platform-columns')||form;cols.insertAdjacentHTML('beforebegin','<a class="pb-setup-cta" href="#setup"><span><strong>Guided setup</strong><small>Create or join a league one step at a time</small></span><span aria-hidden="true">&rarr;</span></a>')}
let rvTimer=0;function enhanceAll(){enhancePlayers();enhanceLeagues();enhanceLanding();enhanceScores();clearTimeout(rvTimer);rvTimer=setTimeout(applyReveal,400)}
new MutationObserver(()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(enhanceAll)}).observe(content,{childList:true,subtree:true});
addEventListener('hashchange',()=>requestAnimationFrame(enhanceAll));
enhanceAll();
