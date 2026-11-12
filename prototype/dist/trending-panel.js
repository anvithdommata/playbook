// "Trending on Sleeper" card for the Players pages.
// Shows Sleeper's league-wide add/drop counts for the last 24 hours, with the provider, fetch
// time and a stale label. It never ranks or recommends players and says nothing about
// availability in your league. A name opens a player card only when that player is in the
// current workspace; otherwise it is plain text.
import {players,esc} from './app.js';
import {machine} from './state-machine.js';

const SLOT='[data-trending-slot]';
// idle ─load─▶ loading ─▶ ready | failed; ready ─load─▶ loading after five minutes; failed ─load─▶ loading on Retry.
const feed=machine('idle',{idle:{load:'loading'},loading:{ok:'ready',fail:'failed'},ready:{load:'loading'},failed:{load:'loading'}},()=>paint());
let data=null,loadedAt=0;

const when=t=>Number.isFinite(Date.parse(t))?new Date(t).toLocaleString([], {weekday:'short',hour:'numeric',minute:'2-digit'}):'time unavailable';
const known=id=>id&&players.some(p=>p.id===id);
function row(p,i,kind){
 const name=known(p.playbookId)?`<button type="button" class="player-name" data-detail="${esc(p.playbookId)}">${esc(p.name)}</button>`:`<span>${esc(p.name)}</span>`;
 return `<li><span class="pb-trend-rank">${i+1}</span>${name}<span class="pb-trend-pos">${esc(p.position||'—')}</span><span class="pb-trend-count">${kind==='add'?'+':'−'}${Number(p.count).toLocaleString()}</span></li>`;
}
function list(title,rows,kind){return `<div class="pb-trend-col"><h3>${title}</h3>${rows.length?`<ol>${rows.slice(0,8).map((p,i)=>row(p,i,kind)).join('')}</ol>`:'<p class="source-note">Sleeper returned no players.</p>'}</div>`}
function html(){
 const head='<div class="pb-trend-head"><span class="eyebrow">Last 24 hours</span><h2>Trending on Sleeper</h2></div>';
 if(feed.is('idle','loading')&&!data)return head+'<div class="op-skel" style="height:120px;border-radius:14px"></div>';
 if(feed.is('failed')&&!data)return head+'<p class="source-note">Sleeper trending data is unavailable right now. Nothing is shown in its place.</p><button type="button" class="button small" data-trending-retry>Retry</button>';
 return head+`<div class="pb-trend-grid">${list('Most added',data.adds,'add')}${list('Most dropped',data.drops,'drop')}</div><p class="source-note">${esc(data.provider||'Sleeper')} add/drop counts across all Sleeper leagues · fetched ${esc(when(data.retrievedAt))}${data.stale||feed.is('failed')?' · <strong>Stale:</strong> the latest refresh failed':''}. ${esc(data.note||'')}</p>`;
}
function paint(){for(const slot of document.querySelectorAll(SLOT)){const next=html();if(slot.dataset.html!==next){slot.innerHTML=next;slot.dataset.html=next}}}
async function load(){
 if(!feed.send('load'))return;
 try{const r=await fetch('/api/trending',{signal:AbortSignal.timeout(15000)});const body=await r.json();if(!r.ok||!Array.isArray(body?.adds)||!Array.isArray(body?.drops))throw Error(body?.error||'Unexpected trending response');data=body;loadedAt=Date.now();feed.send('ok')}
 catch{feed.send('fail')}
}
function ensure(){
 const content=document.getElementById('content');if(!content)return;
 // Main Players page: add a slot under the player table.
 if(document.documentElement.dataset.page==='players'&&!content.querySelector(SLOT)){const table=content.querySelector('.table-panel');if(table)table.insertAdjacentHTML('afterend','<section class="panel pb-trending" data-trending-slot aria-live="polite"></section>')}
 if(!content.querySelector(SLOT))return;
 paint();
 if(feed.is('idle')||(feed.is('ready')&&Date.now()-loadedAt>300000))load();
}
document.addEventListener('click',e=>{if(e.target.closest('[data-trending-retry]'))load()});
let raf=0;new MutationObserver(()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(ensure)}).observe(document.getElementById('content'),{childList:true,subtree:true});
ensure();
