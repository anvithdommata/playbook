import {machine} from './state-machine.js';
const displayTime=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString():'Time unavailable';
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
// idle ─load─▶ loading ─▶ ready|failed; ready ─refresh─▶ refreshing ─▶ ready|failed; any ─reset─▶ idle.
const panelState=machine('idle',{
 idle:{load:'loading',reset:'idle'},
 loading:{ok:'ready',fail:'failed',reset:'idle'},
 ready:{refresh:'refreshing',reset:'idle'},
 refreshing:{ok:'ready',fail:'failed',reset:'idle'},
 failed:{load:'loading',reset:'idle'},
});
let timer,version=0;
async function update(panel,generation){
 clearTimeout(timer);
 const event=panelState.is('ready')?'refresh':'load';
 if(!panelState.send(event))return;
 if(panelState.is('loading'))panel.innerHTML='<h2>NFL scoreboard</h2><p>Loading schedule and provider scores…</p>';
 try{
  const r=await fetch('/api/football');const data=await r.json();if(!r.ok)throw Error(data.error||'Feed unavailable');
  if(version!==generation||!panel.isConnected){panelState.send('reset');return}
  panel.innerHTML=`<div class="saved-section-heading"><h2>NFL scoreboard · Week ${esc(data.week)}</h2><button class="button small" data-football-refresh>Refresh NFL feed</button></div><div class="football-games">${data.games.map(g=>`<article><small>${esc(g.detail)}</small><h3>${g.teams.map(t=>esc(t.team)+' '+esc(t.score??'—')).join(' &nbsp; / &nbsp; ')}</h3><p>${esc(displayTime(g.kickoff))}</p></article>`).join('')||'<p>No games returned by the schedule source.</p>'}</div>${(data.articles||[]).length?`<h3 class="football-news-title">Latest NFL news</h3><ul class="football-news">${data.articles.slice(0,5).map(a=>`<li><a href="${esc(a.url)}" target="_blank" rel="noopener noreferrer">${esc(a.headline)}</a><time>${esc(displayTime(a.published))}</time></li>`).join('')}</ul>`:''}<p class="source-note">ESPN NFL scoreboard and news · fetched ${esc(displayTime(data.retrievedAt))}${data.stale?' · STALE: '+esc(data.error):''}. NFL game scores are separate from finalized fantasy scoring. Refreshes every minute during live games while this tab is visible.</p>`;
  panel.querySelector('button').onclick=()=>update(panel,generation);
  panelState.send('ok');
  if(data.games.some(g=>g.state==='in'))timer=setTimeout(()=>{if(!document.hidden&&version===generation&&panel.isConnected)update(panel,generation)},60000);
 }catch(e){
  if(version!==generation||!panel.isConnected){panelState.send('reset');return}
  panel.innerHTML=`<h2>NFL scoreboard unavailable</h2><p>${esc(e.message)}</p><button class="button">Retry</button>`;
  panel.querySelector('button').onclick=()=>update(panel,generation);
  panelState.send('fail');
 }
}
async function mount(){
 clearTimeout(timer);
 const body=document.querySelector('#saved-page-body');if(!body)return;
 let panel=document.querySelector('#football-panel');
 if(!panel){panel=document.createElement('section');panel.id='football-panel';panel.className='panel football-panel';body.append(panel);panelState.send('reset');}
 const generation=panelState.is('idle')?++version:version;
 await update(panel,generation);
}
document.addEventListener('gridiron:platform-mounted',()=>{if(!document.querySelector('#football-panel'))mount()});
document.addEventListener('gridiron:render',()=>{clearTimeout(timer);version++;panelState.send('reset')});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!document.querySelector('#saved-dialog')&&document.querySelector('#saved-page-body'))mount()});
