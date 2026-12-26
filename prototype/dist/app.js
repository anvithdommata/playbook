import {SAMPLE_KEY} from './sample-workspace.js';
import {machine} from './state-machine.js';
import {initAssistantUI,chartSlot as assistantChart,actionCards,usageLine,renderDrawerSwitcher,statusFromProviders,assistantStatusText,messageMeta,cliHintText,captureFocusSelector,restoreFocusSelector,providerMutationSeq,providerAuthEpoch,noteProviderAuthChange,afterProviderQueue,enqueueProviderMutation,emitProviderChange,isProviderUnavailableError,isNoAiConnectedError,unavailableProviderReason,CONNECT_AI_LOCAL_BODY,CONNECT_AI_HOSTED_BODY} from './assistant-ui.js';
import {apiRequest,currentUser,errorCode} from './api-client.js';
import {sampleLeagues,teamSeason,sampleLeagueMembers,samplePlayerOwner} from './sample-team-fixture.js';
import {importedSampleCatalog} from './sample-catalog.js';
import './logo-reveal.js';
import {taskbarNavigation,syncNavOwners} from './taskbar.js';
import {decisionCard} from './assistant-cards.js';
import {matchupBoard} from './matchup-view.js';
import {makeSeason} from './sample-season.js';
import {teamPalette,openPlayerCard,localPortraitUrl} from './player-card.js';
const icons = {
  overview:'<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  team:'<circle cx="9" cy="8" r="3"/><path d="M3 21v-3a6 6 0 0 1 12 0v3M16 5a3 3 0 0 1 0 6m2 4a5 5 0 0 1 3 4v2"/>',
  players:'<circle cx="10" cy="8" r="3"/><path d="M4 21v-3a6 6 0 0 1 10-4M18 13v8m-4-4h8"/>',
  lab:'<path d="M9 3h6m-5 0v7L4 20a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1l-6-10V3M8 15h8"/>',
  trend:'<path d="m3 17 6-6 4 4 8-10m-6 0h6v6"/>',
  target:'<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/><path d="m12 12 8-8"/>',
  search:'<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>',
  download:'<path d="M12 3v12m-4-4 4 4 4-4M4 16v5h16v-5"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>',
  arrow:'<path d="M4 12h16m-6-6 6 6-6 6"/>',
  chart:'<path d="M4 3v18h18M8 16v-5m5 5V7m5 9V4"/>',
  shield:'<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6zM8 12l3 3 5-6"/>'
};
const icon=(name)=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]||icons.trend}</svg>`;
const esc=(s)=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const readStore=(key,fallback)=>{try{return JSON.parse(localStorage.getItem(key))??fallback}catch{return fallback}};
const writeStore=(key,value)=>{try{localStorage.setItem(key,JSON.stringify(value))}catch{/* Browser storage may be unavailable; session state still works. */}};
const players=[
 ['allen','Josh Allen','BUF','QB',24.6,22.9,'SEA','4:25 PM',false],
 ['jackson','Lamar Jackson','BAL','QB',23.1,22.3,'CLE','1:00 PM',false],
 ['bijan','Bijan Robinson','ATL','RB',21.8,19.4,'TB','1:00 PM',false],
 ['gibbs','Jahmyr Gibbs','DET','RB',20.6,19.8,'TEN','1:00 PM',false],
 ['jefferson','Justin Jefferson','MIN','WR',22.4,19.6,'LAR','8:15 PM',false],
 ['chase','Ja’Marr Chase','CIN','WR',21.2,20.1,'PHI','1:00 PM',false],
 ['wilson','Garrett Wilson','NYJ','WR',18.3,16.2,'NE','1:00 PM',false],
 ['bowers','Brock Bowers','LV','TE',16.4,14.8,'KC','4:25 PM',false],
 ['cook','James Cook','BUF','RB',16.7,15.1,'SEA','4:25 PM',false],
 ['reed','Jayden Reed','GB','WR',15.6,16.1,'JAX','1:00 PM',true],
 ['mcbride','Trey McBride','ARI','TE',15.9,15.1,'MIA','1:00 PM',false],
 ['mooney','Darnell Mooney','ATL','WR',14.8,11.9,'TB','1:00 PM',false],
 ['downs','Josh Downs','IND','WR',14.1,11.8,'HOU','1:00 PM',false],
 ['bigsby','Tank Bigsby','JAX','RB',13.2,11.6,'GB','1:00 PM',false],
 ['otton','Cade Otton','TB','TE',12.9,10.5,'ATL','1:00 PM',false],
 ['darnold','Sam Darnold','MIN','QB',17.8,16.8,'LAR','8:15 PM',false],
 ['shakir','Khalil Shakir','BUF','WR',12.8,11.9,'SEA','4:25 PM',false],
 ['dell','Tank Dell','HOU','WR',11.9,12.4,'IND','1:00 PM',false]
].map(([id,name,team,pos,projection,host,opp,time,questionable])=>({id,name,team,pos,projection,host,opp,time,questionable}));
const byId=id=>importedSampleCatalog.find(p=>p.id===id)||players.find(p=>p.id===id);
const samplePlayer=id=>players.find(p=>p.id===id)||byId(id);
const leagues=sampleLeagues;
const seasons=Object.fromEntries(Object.entries(leagues).map(([key,l])=>[key,teamSeason(l)]));
const season=()=>seasons[state.league];
const completed=()=>state.week<=7;
const weekResult=()=>season().weeks[state.week-1];
const slots=['QB','RB','RB','WR','WR','TE','FLEX','D/ST','K'];
const slotMatches=(pos,slot)=>slot==='FLEX'?['RB','WR','TE'].includes(pos):(slot==='D/ST'||slot==='DEF'||slot==='DST')?['DEF','DST','D/ST'].includes(pos):pos===slot;
const validLineup=(list,league)=>Array.isArray(list)&&list.length===slots.length&&new Set(list).size===list.length&&list.every((id,i)=>leagues[league].roster.includes(id)&&slotMatches(byId(id)?.pos,slots[i]));
const savedLineups=readStore('gl-lineups',{});
const state={dataMode:new URLSearchParams(location.search||'').get('demo')==='live'?'sample':readStore('pb-data-mode','saved'),savedLeagueName:'Saved leagues',page:['home','overview','team','players','lab','account','leagues','draft','admin','matchup','transactions','standings','commish'].includes(location.hash.slice(1))?location.hash.slice(1):'home',league:'syndicate',week:8,transactionType:'all',position:'ALL',query:'',availability:'all',nflTeam:'ALL',health:'all',minPoints:'',maxPoints:'',sort:'projection',sortDesc:true,watch:new Set(readStore('gl-watch',[])),selected:new Set(),lineups:{syndicate:validLineup(savedLineups.syndicate,'syndicate')?savedLineups.syndicate:leagues.syndicate.starters.slice(),dynasty:validLineup(savedLineups.dynasty,'dynasty')?savedLineups.dynasty:leagues.dynasty.starters.slice()},imported:{},drawer:null,messages:[],returnFocus:null};
const league=()=>leagues[state.league];
const practiceState=()=>readStore(SAMPLE_KEY,{})?.[state.league]||null;
const projection=p=>{if(!Number.isFinite(p?.projection))return NaN;const saved=state.imported[state.week]?.[p.id];const idx=players.findIndex(x=>x.id===p.id);return typeof saved==='number'?saved:Number((p.projection+(state.week-8)*(((idx<0?0:idx)%5-2)*.45)).toFixed(1))};
const host=p=>Number(((p?.host??NaN)+(state.week-8)*.2).toFixed(1));
const total=()=>state.lineups[state.league].reduce((s,id)=>s+projection(byId(id)),0);
const playerOwner=p=>samplePlayerOwner(p.id,league(),practiceState());
const rostered=p=>Boolean(playerOwner(p)?.isUser);
const available=p=>!playerOwner(p);
const modelLabel=()=>state.imported[state.week]?'Imported predictions':'Sample model · v0.1';
let toastTimer,compareBarObserver=null;
function syncCompareBarOffset(){
 const rootStyle=document.documentElement?.style;
 const bar=document.querySelector?.('#compare-root .compare-bar');
 if(!bar){rootStyle?.removeProperty('--compare-bar-h');return;}
 const h=Math.ceil(bar.getBoundingClientRect?.().height||bar.offsetHeight||0);
 if(h>0)rootStyle?.setProperty('--compare-bar-h',`${h}px`);
}
if(typeof addEventListener==='function')addEventListener('resize',syncCompareBarOffset);
function toast(message){syncCompareBarOffset();const el=document.querySelector('#toast');el.textContent=message;el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),3300)}
function navigate(page){state.page=page;state.position='ALL';state.query='';state.availability='all';location.hash=page;document.querySelector('#sidebar')?.classList.remove('open');render();window.scrollTo({top:0,behavior:'instant'})}
function playerCell(p){const [primary,sec,txt]=teamPalette(p.team),src=localPortraitUrl(p.id);return `<div class="player-cell" style="--player-team:${primary}"><span class="player-avatar" style="--team-edge:${primary}">${esc(p.name.split(' ').map(x=>x[0]).slice(0,2).join(''))}${src?`<img src="${src}" alt="" loading="lazy" onerror="this.remove()">`:''}</span><div><button class="player-name" data-detail="${p.id}">${esc(p.name)}</button><div class="player-meta"><span class="pos-tag mobile-pos" data-position="${p.pos}">${p.pos}</span><span class="team-badge" style="--team:${primary};--team-ink:${txt}">${esc(p.team)}</span><span class="desk-pos"> · ${p.pos}</span>${p.questionable?' <span class="tag q" title="Questionable · sample designation, not a live injury report">Q</span><span class="op-badge-src">sample</span>':''}</div></div></div>`}
function stat(label,value,unit,sub,kind='trend',emphasis=false){return `<div class="stat-card${emphasis?' emphasis':''}"><div class="stat-top">${label}${icon(kind)}</div><div class="stat-value">${value}<span>${unit}</span></div><div class="stat-bottom">${sub}</div></div>`}
function heading(title,subtitle,actions=''){return `<div class="page-heading"><div><div class="eyebrow" style="margin-bottom:9px">PLAYBOOK / NFL</div><h1>${title}</h1><p>${subtitle}</p></div><div class="heading-actions">${actions}</div></div>${workspaceFeature()}`}
function workspaceFeature(){
 if(['team','players'].includes(state.page))return '';
 const starterPlayers=state.lineups[state.league].map(byId), t=total();
 const label=`WEEK ${state.week} / PPR / ${state.imported[state.week]?'IMPORTED + SAMPLE':'ILLUSTRATIVE DATA'}`;
 let title,copy,graphic,link;
 if(state.page==='overview'){
  title='Weekly Forecast';copy='Starting lineup totals and the sample opponent projection.';link='<button data-nav="team">REVIEW YOUR LINEUP ↗</button>';
  const opp=league().opponentProjection+(state.week-8)*1.3;
  graphic=`<div class="forecast-dial"><svg viewBox="0 0 300 300" aria-hidden="true"><circle cx="150" cy="150" r="118" class="dial-track"/>${Array.from({length:80},(_,i)=>{const angle=i*Math.PI/40,x=Math.sin(angle),y=-Math.cos(angle);return `<line x1="${150+x*130}" y1="${150+y*130}" x2="${150+x*(i%5===0?140:135)}" y2="${150+y*(i%5===0?140:135)}" stroke="${i%5===0?'#888888':'#454545'}"/>`}).join('')}<circle cx="150" cy="150" r="118" class="dial-arc" stroke-dasharray="${t/(t+opp)*741} 741"/></svg><div class="dial-number"><span>YOUR STARTERS</span><strong>${t.toFixed(1)}</strong><small>PROJECTED PPR POINTS</small></div></div><div class="feature-legend"><span><i></i>Your lineup ${t.toFixed(1)}</span><span>Sample opponent ${opp.toFixed(1)}</span></div><p class="graphic-caption">Share of combined projected points · not win probability</p>`;
 } else if(state.page==='team'){
  title='Starting Lineup';copy='See the shape of your roster. Select a player to inspect the forecast, then try a swap in the planner below.';link='<button data-ask="Give me my roster outlook">READ MY ROSTER ↗</button>';
  graphic=`<div class="lineup-field"><div class="field-yardlines" aria-hidden="true"></div><span class="field-label">YOUR STARTING SEVEN / LOCAL LINEUP</span><div class="field-players">${starterPlayers.map((p,i)=>`<button class="field-player field-player-${i}" data-detail="${p.id}"><span>${slots[i]}</span><strong>${esc(p.name.split(' ').slice(1).join(' '))}</strong><b>${projection(p).toFixed(1)}</b></button>`).join('')}</div><div class="field-total">PROJECTED TOTAL <strong>${t.toFixed(1)}</strong> PPR</div></div>`;
 } else if(state.page==='players'){
  title='Projection Comparison';copy='Find where your forecast departs from the Sleeper sample. Every point is a player; select one to see the numbers.';link='<button data-nav="lab">CHOOSE YOUR PROJECTIONS ↗</button>';
  graphic=`<div class="research-map"><div class="map-axis-top">MODEL − SAMPLE HOST / PPR POINTS</div><div class="map-plot"><div class="map-zero"></div>${players.map((p,i)=>{const d=projection(p)-host(p),x=Math.max(4,Math.min(96,50+d*10));return `<button class="map-dot ${d<0?'map-negative':''}" style="left:${x}%;top:${12+(i%6)*14}%" data-detail="${p.id}" aria-label="${esc(p.name)}: model ${projection(p).toFixed(1)}, Sleeper sample ${host(p).toFixed(1)}, difference ${d.toFixed(1)} PPR points"><span>${esc(p.name)}</span></button>`}).join('')}</div><div class="map-scale"><span>−5</span><span>0</span><span>+5</span></div><div class="map-footer"><span>${players.length} PLAYERS / SELECT TO INSPECT</span><span>Above +5 or below −5 shown at edge</span></div></div>`;
 } else {
  const count=Object.keys(state.imported[state.week]||{}).length;
  title='Projection Sources';copy='Choose Playbook or Sleeper projections alongside your roster. Keep the source and scoring visible.';link='<button data-nav="players">INSPECT PLAYER FORECASTS ↗</button>';
  graphic=`<div class="model-pipeline"><div class="pipeline-node"><span>01 / INPUT</span><strong>${count?'Your CSV':'Sample forecasts'}</strong><small>${count?count+' imported predictions':'18 illustrative players'}</small></div><div class="pipeline-connector" aria-hidden="true"><i></i><i></i><i></i></div><div class="pipeline-node"><span>02 / CONTEXT</span><strong>Week ${state.week} · PPR</strong><small>Individual player points</small></div><div class="pipeline-connector" aria-hidden="true"><i></i><i></i><i></i></div><div class="pipeline-node pipeline-output"><span>03 / WORKSPACE</span><strong>${t.toFixed(1)} points</strong><small>Your saved starters · ${count?'custom + sample':'illustrative forecasts'}</small></div></div><p class="graphic-caption">Browser-local data flow · no live model service connected</p>`;
 }
 return `<section class="workspace-feature feature-${state.page}" aria-label="${state.page==='players'?'Projection difference explorer':state.page==='team'?'Starting lineup map':state.page==='lab'?'Prediction data flow':'Weekly forecast summary'}"><div class="feature-story"><span class="feature-index">${label}</span><h2>${title}</h2><p>${copy}</p>${link}</div><div class="feature-visual">${graphic}</div></section>`;
}
function tableControls(){return `${state.page==='players'?`<div class="interactive-toolbar"><label>NFL team<select id="nfl-team"><option value="ALL">All teams</option>${[...new Set(players.map(p=>p.team))].sort().map(t=>`<option ${state.nflTeam===t?'selected':''}>${t}</option>`).join('')}</select></label><label>Status<select id="player-health"><option value="all">All statuses</option><option value="healthy" ${state.health==='healthy'?'selected':''}>No sample designation</option><option value="questionable" ${state.health==='questionable'?'selected':''}>Questionable · sample</option></select></label><label>Min projected PPR<input id="min-points" type="number" min="0" max="200" step="0.1" value="${state.minPoints}"></label><label>Max projected PPR<input id="max-points" type="number" min="0" max="200" step="0.1" value="${state.maxPoints}"></label><button id="reset-player-filters">Reset player filters</button></div>`:''}<div class="table-toolbar"><div class="tabs" role="group" aria-label="Filter by position">${['ALL','QB','RB','WR','TE','FLEX'].map(pos=>`<button class="tab ${state.position===pos?'active':''}" data-position="${pos}" aria-pressed="${state.position===pos}">${pos==='ALL'?'All':pos}</button>`).join('')}</div><div class="filter-controls">${state.page==='players'?`<label class="sr-only" for="availability">Player availability</label><select class="filter-select" id="availability"><option value="all" ${state.availability==='all'?'selected':''}>All availability</option><option value="available" ${state.availability==='available'?'selected':''}>Available</option><option value="roster" ${state.availability==='roster'?'selected':''}>My roster</option><option value="watch" ${state.availability==='watch'?'selected':''}>Watchlist</option></select>`:''}<label class="search-box">${icon('search')}<span class="sr-only">Search players</span><input id="player-search" placeholder="Search players…" value="${esc(state.query)}" type="search" autocomplete="off"></label></div></div>`}
function filtered(){return players.filter(p=>(state.nflTeam==='ALL'||p.team===state.nflTeam)&&(state.health==='all'||(state.health==='questionable'?p.questionable:!p.questionable))&&(state.minPoints===''||projection(p)>=Number(state.minPoints))&&(state.maxPoints===''||projection(p)<=Number(state.maxPoints))&&(state.position==='ALL'||(state.position==='FLEX'?['RB','WR','TE'].includes(p.pos):p.pos===state.position))&&`${p.name} ${p.team}`.toLowerCase().includes(state.query.toLowerCase())&&(state.availability==='all'||state.availability==='available'&&available(p)||state.availability==='roster'&&rostered(p)||state.availability==='watch'&&state.watch.has(p.id))).sort((a,b)=>{const value=p=>state.sort==='projection'?projection(p):state.sort==='delta'?projection(p)-host(p):p.name;const av=value(a),bv=value(b);return (typeof av==='string'?av.localeCompare(bv):av-bv)*(state.sortDesc?-1:1)})}
function playerRows(rows){return rows.map(p=>{const d=projection(p)-host(p);return `<tr><td>${playerCell(p)}</td><td><span class="position ${p.pos}">${p.pos}</span></td><td><span>${p.opp}</span><small class="player-meta">${p.time} ET · sample</small></td><td class="number model-points">${projection(p).toFixed(1)}</td><td class="number muted">${host(p).toFixed(1)}</td><td class="number"><span class="delta ${d>0?'up':d<0?'down':''}">${d>0?'+':''}${d.toFixed(1)}</span></td><td><span class="availability ${rostered(p)?'rostered':available(p)?'available':''}">${rostered(p)?'My roster':available(p)?'Available':'Rostered'}</span></td><td><div class="row-actions"><button class="watch-button ${state.watch.has(p.id)?'on':''}" data-watch="${p.id}" aria-label="${state.watch.has(p.id)?'Unwatch':'Watch'} ${esc(p.name)}" aria-pressed="${state.watch.has(p.id)}">${state.watch.has(p.id)?'★':'☆'}</button><input type="checkbox" data-compare="${p.id}" aria-label="Compare ${esc(p.name)}" ${state.selected.has(p.id)?'checked':''}></div></td></tr>`}).join('')}
function playerTable(limit){const rows=filtered(),shown=limit?rows.slice(0,limit):rows,arrow=col=>state.sort===col?(state.sortDesc?'↓':'↑'):'↕';return `<section class="panel table-panel"><div class="panel-header"><div class="table-title"><h2>${state.page==='overview'?'Player Projections':'Player research'}</h2><span class="count-badge">${state.page==='overview'?'MODEL − HOST':`${rows.length} PLAYERS`}</span></div>${state.page==='overview'?'<button class="text-button" data-nav="players">View all players ↗</button>':''}</div>${tableControls()}<div class="table-scroll"><table><thead><tr><th aria-sort="${state.sort==='name'?(state.sortDesc?'descending':'ascending'):'none'}"><button data-sort="name">Player ${arrow('name')}</button></th><th>Pos</th><th>Matchup</th><th class="number" aria-sort="${state.sort==='projection'?(state.sortDesc?'descending':'ascending'):'none'}"><button data-sort="projection">Playbook model ${arrow('projection')}</button></th><th class="number">Sleeper sample</th><th class="number" aria-sort="${state.sort==='delta'?(state.sortDesc?'descending':'ascending'):'none'}"><button data-sort="delta">Difference ${arrow('delta')}</button></th><th>Availability</th><th><span class="sr-only">Watch and compare</span></th></tr></thead><tbody>${shown.length?playerRows(shown):'<tr><td colspan="8" class="empty">No players match these filters. Try another position or search.</td></tr>'}</tbody></table></div><div class="table-bottom"><span>${state.imported[state.week]?'Includes your locally imported predictions':'Illustrative forecasts and availability. Not live NFL data.'}</span><span>${shown.length} of ${rows.length} players · Week ${state.week}</span></div></section>`}
function homePage(){const w=season().weeks[6],g=w.games.find(g=>g.a===0||g.b===0);
// Landing (overhaul 2026-11-09): hairline-framed column, blueprint textures, two-tone serif headline,
// tiles, one sticky "how it works" sequence. Copy and sample labels are unchanged in meaning; no counters
// or highlights imply live model output.
const play=(cls)=>`<svg class="${cls}" viewBox="0 0 320 200" aria-hidden="true" focusable="false"><g fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path class="ld-scrim" d="M20 128H300" stroke-dasharray="2 6" opacity=".45"/><circle cx="96" cy="140" r="7"/><circle cx="128" cy="140" r="7"/><circle cx="160" cy="140" r="7"/><circle cx="192" cy="140" r="7"/><circle cx="224" cy="140" r="7"/><circle cx="160" cy="168" r="7"/><circle cx="44" cy="140" r="7"/><circle cx="282" cy="140" r="7"/><path d="M106 108l10 10M116 108l-10 10M150 104l10 10M160 104l-10 10M196 104l10 10M206 104l-10 10M264 96l10 10M274 96l-10 10M48 92l10 10M58 92l-10 10"/><path class="ld-draw" pathLength="1" d="M44 132V70q0-18 18-26l52-22"/><path class="ld-draw" pathLength="1" d="M282 132V96l-46-40"/><path class="ld-draw" pathLength="1" d="M160 176c34 0 54 6 78 28" opacity=".7"/><path d="M112 18l6 4-7 3M232 52l4 5-7 1"/></g></svg>`;
const tile=(idx,title,copy,nav,label,visual,cls='')=>`<article class="ld-tile ${cls}"><div class="ld-tile-copy"><span class="ld-kicker">${idx}</span><h3>${title}</h3><p>${copy}</p><button class="ld-text-link" data-nav="${nav}">${label} <span aria-hidden="true">&rarr;</span></button></div>${visual?`<div class="ld-tile-visual">${visual}</div>`:''}</article>`;
return `<section class="ghost-home ld-home"><div class="ld-hero"><div class="ld-hero-bg" aria-hidden="true"><div class="tex-grid"></div><div class="tex-grain"></div>${play('ld-routes tex-routes')}</div><div class="ld-frame ghost-intro"><div class="op-hero-row"><div class="op-hero-copy"><span class="ld-eyebrow"><i aria-hidden="true"></i><span class="pb-rotator" data-lines="${esc(JSON.stringify(['Fantasy football workspace','Sources and dates on every number','Saved leagues, shared drafts, live references','Missing stays missing — dashes, never zeros']))}"><span class="pb-rotator-text">Fantasy football workspace</span></span></span><h1 class="ld-title"><span class="ld-line" style="--n:0"><span>Your lineup,</span></span><span class="ld-line" style="--n:1"><span>your league,</span></span><span class="ld-line ld-dim" style="--n:2"><span>every move in between.</span></span></h1><p class="ld-lede">One calm place to research players, read the matchup and plan your next move. Sources and dates stay on every number.</p><div class="ghost-actions"><a class="button primary" href="#setup">Set up your league <span aria-hidden="true">&rarr;</span></a><button class="button" data-nav="matchup">Open the sample</button></div><button class="ld-text-link ld-proj" data-nav="lab">Explore projection sources <span aria-hidden="true">&rarr;</span></button><p class="ld-meta">Sample data · PPR · Local prototype</p></div>${window===window.top?`<div class="op-phone-wrap ld-phone"><figure class="op-phone" inert aria-label="Live phone preview of the Playbook My Team page"><div class="op-phone-screen"><iframe src="./?frame=1#team" title="Playbook My Team page on a phone" loading="lazy" tabindex="-1"></iframe></div></figure><span class="op-phone-caption">Live view of the sample My Team page</span></div>`:""}</div><ul class="ld-strip" aria-label="What Playbook does"><li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19V5M4 19h16M8 15l3-4 3 2 5-6"/></svg><span>Sources and dates<br>on every number</span></li><li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/></svg><span>Live Sleeper references<br>during NFL games</span></li><li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/></svg><span>Built for your phone<br>bottom tabs, one-hand reach</span></li><li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 12l3 3 5-6"/><circle cx="12" cy="12" r="9"/></svg><span>Lineup check<br>byes, injuries, empty slots</span></li><li><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M12 5l7 7-7 7"/></svg><span>Missing stays missing<br>dashes, never invented zeros</span></li></ul></div></div><div class="ld-frame ld-section"><p class="ld-kicker ld-section-kicker">01 — The weekly picture</p><section class="ghost-preview" aria-labelledby="ghost-preview-title"><aside class="linear-preview-sidebar"><a class="linear-preview-brand" href="#leagues" data-nav="leagues">Playbook <span>&#8964;</span></a><span class="linear-sidebar-label">Your workspace</span><a href="#matchup" data-nav="matchup" class="is-active">&#9673; Matchup</a><a href="#team" data-nav="team">&#9776; My Team</a><a href="#players" data-nav="players">&#9906; Player research</a><a href="#transactions" data-nav="transactions">&#8644; Transactions</a><a href="#standings" data-nav="standings">&#9636; Standings</a><span class="linear-sidebar-label">League</span><a href="#leagues" data-nav="leagues">${esc(league().name)}</a><a href="#lab" data-nav="lab">Projection sources</a><div class="linear-preview-note">12-team PPR sample<br>Week not stated</div></aside><div class="linear-preview-main"><div class="ghost-preview-nav"><h2 id="ghost-preview-title">The weekly picture</h2><nav aria-label="Preview destinations"><a data-nav="matchup" href="#matchup">Matchup</a><a data-nav="team" href="#team">My Team</a><a data-nav="transactions" href="#transactions">Transactions</a></nav></div><div class="ghost-preview-context"><span>${esc(league().name)}</span><span>Week not stated &middot; From your screenshot &middot; 12-team PPR</span></div><div class="ghost-preview-grid"><div class="ghost-preview-score"><span>${esc(season().teams[0].name)}</span><strong>124.2</strong><small>From your screenshot (8/9 played)</small><a href="#matchup" data-nav="matchup">Review every slot &rarr;</a></div><div class="ghost-preview-score"><span>${esc(season().teams[g.a===0?g.b:g.a].name)}</span><strong>Not supplied</strong><small>Fictional opponent</small><a href="#standings" data-nav="standings">See league standings &rarr;</a></div><a class="ghost-football football-link" href="https://pacmanjd.neocities.org/" aria-label="Open PacmanJD" referrerpolicy="no-referrer"><canvas id="playbook-particles" aria-hidden="true"></canvas></a></div><div class="ghost-preview-roster">${w.lineup.slice(0,4).map(id=>{const p=byId(id),snap=league().screenshotPlayers?.[id],init=esc(p.name.split(' ').map(x=>x[0]).slice(0,2).join('')),src=localPortraitUrl(id);return `<button data-detail="${esc(id)}"><span class="player-avatar">${src?`<img src="${src}" alt="">`:init}</span><span>${esc(p.name)}<small>${esc(p.pos)} &middot; ${esc(p.team)}</small></span><b>${Number.isFinite(snap?.actual)?snap.actual.toFixed(1):'Not supplied'}</b></button>`}).join('')}</div></div></section></div><section class="home-details ld-frame ld-section" id="home-details" aria-labelledby="ld-features-title"><p class="ld-kicker ld-section-kicker">02 — Features</p><h2 class="ld-h2" id="ld-features-title">Saved leagues, shared drafts, roster decisions <span class="ld-dim">and player research.</span></h2><div class="ld-tiles">
${tile('Research','Player research','Explore sample forecasts and compare the saved Playbook and Sleeper boards. Search players, build a watchlist, and take two forecasts side by side.','players','Explore players',`<div class="home-score-study ld-crop"><div><span>PLAYER / SAMPLE FORECAST</span><span>PPR</span></div><h4>Justin Jefferson</h4><div class="study-number">22.4 <small>SAMPLE FORECAST</small></div><div class="study-track"><i style="width:80%"></i></div><div class="study-number baseline">19.6 <small>SAMPLE HOST</small></div><div class="study-track"><i style="width:70%"></i></div></div>`,'ld-wide')}
${tile('Lineup','Lineup planner','Swap an eligible player in your local lineup and see how your starting slots line up. Nothing is sent to your league host.','team','Open lineup planner',`<div class="home-roster-study ld-crop"><div><span>QB</span><strong>Jordan Love</strong><b>27.3</b></div><div><span>WR</span><strong>Malik Nabers</strong><b>21.4</b></div><div><span>K</span><strong>Will Reichard</strong><b>0.0</b></div></div>`)}
${tile('Your league','A saved league workspace','Create or join a league, save eligible lineups, manage your roster, and keep a private watchlist. Offer multi-player trades, send league messages, and follow in-app notifications.','leagues','Open your leagues','')}
${tile('Game plan','From draft to championship','Run a shared snake draft with pick clocks and private queues. Build a season schedule, import weekly stats, and follow standings and two- or four-team playoffs. Archive, export, and roll into a fresh season.','leagues','Open season tools','')}
${tile('Research &amp; account','Prepare your next move','Save cheat sheets, tiers, and notes. Ask the fantasy assistant about archived forecasts, comparisons, or Sleeper add/drop trends. Account settings include password changes and optional email recovery and authenticator setup when configured.','account','Open account','')}</div></section><section class="ld-frame ld-section ld-how" aria-labelledby="ld-how-title"><p class="ld-kicker ld-section-kicker">03 — How it works</p><h2 class="ld-h2" id="ld-how-title">Three steps to <span class="ld-dim">a set lineup.</span></h2><div class="ld-how-grid"><ol class="ld-steps">${[['Pick your league','Create a league, join one with an invite code, or open the 12-team PPR sample workspace.'],['See the projections','Read Playbook sample forecasts next to Sleeper references. Missing values stay marked as Not supplied.'],['Set your lineup','Swap eligible players and save the week. Sample moves stay in this browser.']].map(([t,c],i)=>`<li class="ld-step" data-step="${i}"><span class="ld-step-n">0${i+1}</span><h3>${t}</h3><p>${c}</p></li>`).join('')}</ol><div class="ld-stage" aria-hidden="true"><div class="ld-stage-card tex-contour-host">${play('ld-stage-play')}<div class="ld-stage-label"><span data-label="0">League</span><span data-label="1">Projections</span><span data-label="2">Lineup</span></div></div></div></div></section><section class="ld-frame ld-close" aria-labelledby="ld-close-title"><div class="tex-field" aria-hidden="true"></div><div class="ld-close-copy"><p class="ld-kicker">Live data is next</p><p class="ld-note">Saved leagues are available now with manager-imported scoring. Automatic game-day updates and mid-game projections are planned; no live collector is running. Overview, My Team, and Matchup still show sample leagues.</p><h2 class="ld-h2" id="ld-close-title">Projection sources</h2><p>Compare saved Playbook forecasts and Sleeper scoring approximations. Source dates and player coverage are shown on the board.</p><div class="ghost-actions"><button class="button primary" data-nav="lab">Open projections <span aria-hidden="true">&rarr;</span></button><a class="button" href="#leagues" data-nav="leagues">Open your saved league workspace</a></div></div><footer class="home-foot"><span>Playbook / NFL</span><span>Local prototype</span></footer></section></section>`}
function overview(){const t=total(),opp=league().opponentProjection+(state.week-8)*1.3;return `${heading(`Overview`,`Your Week ${state.week} workspace. PPR · ${league().name}`,`<span class="sample-note"><span class="demo-tag">DEMO DATA</span> Sample season</span><button class="button" data-nav="team">Manage lineup ${icon('arrow')}</button>`)}<div class="stats-grid">${stat('Projected lineup',t.toFixed(1),'pts','<span class="positive">↗ PPR</span> · Saved local lineup','chart',true)}${stat('Projection advantage',(t-opp>0?'+':'')+(t-opp).toFixed(1),'pts','Vs. sample opponent · not win odds','trend')}${stat('Players to watch',String(state.watch.size),'saved','Your personal research shortlist','target')}${stat('Model coverage',`${players.length}/${players.length}`,'players',state.imported[state.week]?'Custom + sample forecasts':'Sample pool · skill positions only','shield')}</div><div class="main-grid"><section class="panel"><div class="panel-header"><div><h2>Weekly Matchup</h2><p>Week ${state.week} · Starting lineup forecast</p></div><span class="demo-tag">SIMULATED</span></div><div class="matchup"><div class="team-match"><div><div class="team-emblem">G</div><div class="team-name">Your Team</div><div class="team-caption">${league().name}</div><div class="team-points you">${t.toFixed(1)}</div></div><div class="versus">VS</div><div><div class="team-emblem opponent">F</div><div class="team-name">${league().opponent}</div><div class="team-caption">Sample opponent</div><div class="team-points">${opp.toFixed(1)}</div></div></div><div class="matchup-bar" aria-hidden="true"><span style="width:${t/(t+opp)*100}%"></span><span></span></div><div class="bar-labels"><span>Your projected points</span><span>Opponent projected points</span></div><div class="matchup-insight"><strong>Projected points comparison.</strong> Your lineup projects ${Math.abs(t-opp).toFixed(1)} points ${t>=opp?'above':'below'} the sample opponent. Point estimates do not provide win probabilities.</div></div></section><section class="panel"><div class="panel-header"><div><h2>Team Tasks</h2><p>Lineup and projection tools</p></div><span class="count-badge">03</span></div><div class="attention-list"><div class="attention-item"><span class="attention-icon">↗</span><div class="attention-content"><h3>FLEX Comparison</h3><p>Compare eligible bench players with your current starter.</p><button data-swap="6">Review your options →</button></div><span class="attention-pill">LINEUP</span></div><div class="attention-item"><span class="attention-icon green">✧</span><div class="attention-content"><h3>Projection Differences</h3><p>See which players differ most from the Sleeper sample.</p><button id="view-edges">Explore differences →</button></div></div><div class="attention-item"><span class="attention-icon purple">◎</span><div class="attention-content"><h3>Projection Sources</h3><p>Compare Playbook and Sleeper on the saved projection board.</p><button data-nav="lab">Open Projections →</button></div></div></div></section></div>${overviewChart()}${playerTable(5)}<div class="bottom-grid"><section class="panel model-teaser"><span class="teaser-icon">⌁</span><div><h3>Projections</h3><p>Choose between Playbook and Sleeper, with source dates and coverage visible.</p><button class="text-button" data-nav="lab">Explore Projections ↗</button></div></section><section class="panel note-card"><span class="teaser-icon">✧</span><div><h3>Fantasy Assistant</h3><p>Ask about the saved projection board or compare two players.<br>Gemini uses archived forecasts; sample rosters remain separate.</p><button class="text-button" data-ask="Give me my roster outlook" style="color:var(--orange);margin-top:8px">Ask about your team ↗</button></div></section></div>`}
function teamPage(){const lineup=state.lineups[state.league],bench=league().roster.filter(id=>!lineup.includes(id));const row=(id,i,benchRow=false)=>{const p=byId(id);return `<div class="roster-slot"><span class="slot-label">${benchRow?'BN':slots[i]}</span>${playerCell(p)}<span class="roster-game"><strong>vs ${p.opp}</strong><small>${p.time} / sample</small></span><span class="position ${p.pos}">${p.pos}</span><span class="model-points">${projection(p).toFixed(1)}</span>${!benchRow?`<button class="button small" data-swap="${i}">Swap ↔</button>`:`<button class="icon-button" data-detail="${id}" aria-label="View ${esc(p.name)}">↗</button>`}</div>`};return `${heading('My Team',`Week ${state.week} · ${league().name} · PPR`,`<button class="button" data-ask="Give me my roster outlook">✧ Analyze my team</button>`)}<div class="info-banner">ⓘ <span>Lineup changes are saved in this browser only. This prototype is not connected to a league host.</span></div><div class="main-grid"><section class="panel"><div class="panel-header"><h2>Lineup planner</h2><span class="count-badge">${lineup.length} STARTERS</span></div><div class="roster-heading">STARTERS <span style="float:right">OPPONENT / POS / PROJ / ACTION</span></div>${lineup.map((id,i)=>row(id,i)).join('')}<div class="roster-heading">BENCH</div>${bench.map((id,i)=>row(id,i,true)).join('')}</section><div><section class="panel"><div class="panel-header"><h2>Lineup outlook</h2><span class="position RB">PPR</span></div><div class="roster-info"><div class="eyebrow">PROJECTED STARTER TOTAL</div><div class="roster-summary">${total().toFixed(1)} <span style="font:12px 'DM Sans';color:var(--muted)">points</span></div><p>Sum of the selected players’ point predictions. This is an expected-point comparison, not a confidence interval.</p><div class="rule-row"><span>Starting slots</span><span>QB · 2 RB · 2 WR · TE · FLEX</span></div><div class="rule-row"><span>FLEX eligibility</span><span>RB / WR / TE</span></div><div class="rule-row"><span>Reception scoring</span><span>1 point</span></div><div class="rule-row"><span>Source</span><span>${modelLabel()}</span></div><button class="button" id="reset-lineup" style="margin-top:20px">Reset sample lineup</button></div></section><section class="panel note-card" style="margin-top:20px"><span class="teaser-icon">↔</span><div><h3>Lineup Swaps</h3><p>Swap a starter with an eligible bench player and see the projected total change instantly.</p></div></section></div></div>`}
function chartSlot(type,values,label,labels={model:'Your model',baseline:'Sample host',context:'PPR projected points / illustrative context'}){return `<div class="bklit-slot" data-bklit-chart="${type}" data-values="${esc(JSON.stringify(values))}" data-labels="${esc(JSON.stringify(labels))}" role="group" aria-label="${esc(label)}"><div class="chart-loading-note pb-chart-loading"><span class="pb-chart-loading-line" aria-hidden="true"></span><span class="pb-shimmer-text">Loading chart…</span></div></div>`}
function chart(){const model=[18,25,21,29,26,32,28,35],baseline=[17,20,22,24,22,27,26,30];return chartSlot('line',model.map((v,i)=>({label:`Week ${i+1}`,date:new Date(Date.UTC(2025,8,1+i*7)).toISOString(),model:v,baseline:baseline[i]})),'Synthetic weekly forecast illustration; exact values are available below the chart.')}
function overviewChart(){const starters=state.lineups[state.league].map(byId);const data=['QB','RB','WR','TE'].map(pos=>({label:pos,model:Number(starters.filter(p=>p.pos===pos).reduce((sum,p)=>sum+projection(p),0).toFixed(1)),baseline:Number(starters.filter(p=>p.pos===pos).reduce((sum,p)=>sum+host(p),0).toFixed(1))}));return `<section class="panel overview-chart"><div class="panel-header"><div><div class="eyebrow" style="margin-bottom:9px">POSITION TOTALS</div><h2>Points by Position</h2><p>Week ${state.week} · Selected starters by position · PPR</p></div><span class="bklit-credit">POWERED BY BKLIT</span></div><div class="lineup-graphic"><div>${chartSlot('bars',data,'Projected starter points by position, comparing Playbook’s model and the Sleeper sample.')}</div><div class="graphic-context"><span class="eyebrow">MODEL VS. HOST</span><h3>Source Comparison</h3><p>Every bar comes from your sample saved starters. Swap a player or change weeks to see the composition update.</p><div class="legend"><span><i></i>Playbook model</span><span><i class="sage"></i>Sleeper sample</span></div><button class="text-button" data-nav="team">Explore your lineup ↗</button></div></div></section>`}
function matchupPage(){
 const final=completed(),w=final?weekResult():null;
 const ownGame=w?.games.findIndex(g=>g.a===0||g.b===0),selected=final&&Number.isInteger(state.matchGame)&&w.games[state.matchGame]?state.matchGame:ownGame;
 const game=final?w.games[selected]:null,homeId=game?.a??0,awayId=game?.b??1;
 const lineupFor=id=>id===0?(final?w.lineup:state.lineups[state.league]):id===1?(final?w.opponentLineup:season().weeks[6].opponentLineup):[];
 const makeTeam=(id,score)=>{const team=season().teams[id],lineup=lineupFor(id),roster=id===0?league().roster:id===1?players.filter(p=>!league().roster.includes(p.id)).map(p=>p.id):[];
 const decorate=pid=>{const p=byId(pid);return {...p,actual:final?w.points[pid]:null,projection:final?null:projection(p),context:final?'Final / simulated NFL stats':`vs ${p.opp} / ${p.time} / sample schedule`};};
 return {name:id===0?'Your Team':final?team.name:league().opponent,record:final?'SEASON THROUGH WEEK 7':`${team.wins}-${team.losses} / through Week 7`,caption:id===0?'Your starting lineup':'Opponent',score,projection:final?null:id===0?total():lineup.reduce((sum,pid)=>sum+projection(byId(pid)),0),starters:(()=>{const remaining=[...lineup];return slots.map(slot=>{const i=remaining.findIndex(pid=>slot==='FLEX'?['RB','WR','TE'].includes(byId(pid).pos):byId(pid).pos===slot);return i<0?null:decorate(remaining.splice(i,1)[0]);});})(),bench:roster.filter(pid=>!lineup.includes(pid)).map(decorate)};};
 const left=makeTeam(homeId,game?.home??null),right=makeTeam(awayId,game?.away??null),metric=final?'actual':state.matchMetric||'projection';
 const chart=final&&left.starters.every(Boolean)&&right.starters.every(Boolean)?`<section class="panel duel-analysis"><div class="panel-header"><div><h2>Score by position</h2><p>Starting players only / simulated PPR</p></div></div>${chartSlot('bars',slots.map((slot,i)=>({label:slot==='RB'||slot==='WR'?slot+(slots.slice(0,i).filter(s=>s===slot).length+1):slot,model:left.starters[i]?.actual??0,baseline:right.starters[i]?.actual??0})),'Sample final points by lineup slot.',{model:left.name,baseline:right.name,context:'Final sample PPR points'})}</section>`:'';
 return `<div class="page-heading"><div><div class="eyebrow">${esc(league().name)} / PPR</div><h1>Matchup</h1><p>Head to head. Every slot, every point.</p></div><div class="match-week-control"><button class="icon-button" data-match-week="${state.week-1}" ${state.week<=1?'disabled':''} aria-label="Previous week">&larr;</button><strong>Week ${state.week}</strong><button class="icon-button" data-match-week="${state.week+1}" ${state.week>=8?'disabled':''} aria-label="Next week">&rarr;</button></div></div><div class="duel-toolbar"><span class="sample-note"><span class="demo-tag">DEMO DATA</span> ${final?'Final / fictional scores':'Upcoming / sample projections'}</span><div class="segmented" aria-label="Player point display"><button data-match-metric="actual" aria-pressed="${metric==='actual'}">Actual</button><button data-match-metric="projection" aria-pressed="${metric==='projection'}" ${final?'disabled':''}>Projected</button></div></div>${final?`<nav class="matchup-rail" aria-label="League matchups">${w.games.map((g,i)=>`<button data-match-game="${i}" aria-pressed="${i===selected}"><span>${esc(season().teams[g.a].name)}<b>${g.home.toFixed(1)}</b></span><span>${esc(season().teams[g.b].name)}<b>${g.away.toFixed(1)}</b></span><small>FINAL${g.a===0||g.b===0?' / YOUR MATCHUP':''}</small></button>`).join('')}</nav>`:''}<div class="duel-layout"><div>${matchupBoard({left,right,slots,final,metric})}<p class="duel-disclosure">Fictional sample league. ${final?'Opponent player breakdowns are available for the featured sample opponent only.':'Game times and projections are illustrative; live stats are not connected.'} <a href="#leagues" data-nav="leagues">Open saved leagues &rarr;</a></p></div><aside>${chart}<section class="panel duel-notebook"><div class="eyebrow">MATCHUP NOTES</div><h2>${final?'The final whistle':'Before kickoff'}</h2><p>${final?'Review points by slot and open player details to compare forecasts.':'Review your starters and bench. Actual points remain unavailable until a stats source is connected.'}</p><button class="button" data-nav="team">Review lineup &rarr;</button><button class="button" data-nav="players">Research players &rarr;</button></section></aside></div>`;
}
function standingsPage(){const rows=season().standings,leader=rows[0],mine=rows.find(t=>t.id===0),rank=rows.indexOf(mine)+1,max=Math.max(...rows.map(t=>t.pf));
 const trend=season().weeks.map(w=>{const g=w.games.find(g=>g.a===0||g.b===0);return {label:'W'+w.week,date:`2026-09-${String(1+w.week*3).padStart(2,'0')}`,model:g.a===0?g.home:g.away,baseline:g.a===0?g.away:g.home};});
 return `<div class="page-heading"><div><div class="eyebrow">${esc(league().name)} / ${league().teams} TEAMS</div><h1>Standings</h1><p>The season at a glance. Week 7 complete.</p></div><span class="demo-tag">SAMPLE SEASON</span></div><div class="standings-summary">${stat('Your position',String(rank),'of '+rows.length,`${mine.wins}-${mine.losses} / record`,'chart')}${stat('League leader',leader.name,'',`${leader.wins}-${leader.losses} / ${leader.pf.toFixed(1)} PF`,'shield')}${stat('Your scoring average',(mine.pf/7).toFixed(1),'PPR','Across seven fictional matchups','trend')}</div><div class="standings-layout"><section class="panel table-scroll"><div class="panel-header"><div><h2>League table</h2><p>Ranked by wins, then points for</p></div><span class="count-badge">PPR</span></div><table class="standings-table"><thead><tr><th scope="col">Rank</th><th scope="col">Team</th><th scope="col">W-L</th><th scope="col">PF</th><th scope="col">PA</th><th scope="col">Form</th><th scope="col">FAAB</th></tr></thead><tbody>${rows.map((t,i)=>`<tr class="${t.id===0?'is-your-team':''}"><td><span class="rank-number">${String(i+1).padStart(2,'0')}</span></td><td><div class="standing-team"><span class="standing-crest" aria-hidden="true">${esc(t.name.split(' ').map(n=>n[0]).slice(0,2).join(''))}</span><div><strong>${esc(t.name)}</strong><small>${t.id===0?'YOUR TEAM':'LEAGUE MEMBER'}</small></div></div></td><td><strong>${t.wins}-${t.losses}</strong></td><td><b>${t.pf.toFixed(1)}</b><span class="standing-meter" aria-hidden="true"><i style="transform:scaleX(${t.pf/max})"></i></span></td><td>${t.pa.toFixed(1)}</td><td><span class="form-dots" aria-label="Last five results: ${t.results.slice(-5).join(', ')}">${t.results.slice(-5).map(r=>`<span class="${r==='W'?'won':'lost'}">${r}</span>`).join('')}</span></td><td>$${t.faab}</td></tr>`).join('')}</tbody></table></section><aside><section class="panel"><div class="panel-header"><div><h2>Your season</h2><p>Weekly score vs opponent</p></div></div>${chartSlot('line',trend,'Seven weeks of fictional PPR matchup scores.',{model:'Your Team',baseline:'Weekly opponent',context:'Final sample PPR points'})}</section><section class="panel duel-notebook"><div class="eyebrow">LEAGUE NOTES</div><p>PF: points for. PA: points against. Form shows your last five results. These are fictional records from the same sample schedule as Matchup.</p><button class="button" data-nav="matchup">Review matchups &rarr;</button><button class="button" data-nav="leagues">Saved league standings &rarr;</button></section></aside></div>`;
}
function sampleTransactions(){
 const kinds=[['all','All activity'],['add','Adds'],['drop','Drops'],['trade','Trades'],['waiver','Waivers'],['faab','FAAB']];
 const category=t=>/faab/i.test(t.type)?'faab':/waiver/i.test(t.type)?'waiver':/trade/i.test(t.type)?'trade':/drop/i.test(t.type)?'drop':'add';
 const rows=[...season().transactions].reverse().filter(t=>state.transactionType==='all'||category(t)===state.transactionType||state.transactionType==='waiver'&&category(t)==='faab'||state.transactionType==='add'&&['waiver','faab'].includes(category(t)));
 return `<div class="page-heading"><div><h1>Transactions</h1><p>${esc(league().name)} · Through Week 7 · All roster movement</p></div><button class="button" data-nav="leagues">Saved league roster &amp; trades</button></div><div class="info-banner">Adds, drops, trades and waiver acquisitions belong here, including FAAB awards. This fictional sample history currently contains FAAB awards only. Saved account leagues are separate.</div><section class="panel table-scroll"><div class="panel-header"><h2>Roster activity</h2><label>Activity type <select id="transaction-type">${kinds.map(([value,label])=>`<option value="${value}" ${state.transactionType===value?'selected':''}>${label}</option>`).join('')}</select></label></div><table><thead><tr><th>Week</th><th>Team</th><th>Activity</th><th>Player</th><th>FAAB spent</th></tr></thead><tbody>${rows.length?rows.map(t=>`<tr><td>${t.week}</td><td>${esc(t.team)}</td><td>${esc(t.type)}</td><td>${esc(t.player)}</td><td>${category(t)==='faab'&&Number.isFinite(t.bid)?'$'+t.bid:'—'}</td></tr>`).join(''):'<tr><td colspan="5">No recorded moves of this type in the sample history.</td></tr>'}</tbody></table></section>`;
}
function completedTeam(){const w=weekResult(),bench=league().roster.filter(id=>!w.lineup.includes(id)),score=w.lineup.reduce((sum,id)=>sum+w.points[id],0);
 const row=(id,i,isBench=false)=>{const p=byId(id);return `<div class="roster-slot"><span class="slot-label">${isBench?'BN':slots[i]}</span>${playerCell(p)}<span class="roster-game"><strong>Final</strong><small>Simulated stats</small></span><span class="position ${p.pos}">${p.pos}</span><strong class="model-points">${Number.isFinite(w.points[id])?w.points[id].toFixed(1):'Unavailable'}</strong><button class="icon-button" data-detail="${id}" aria-label="View ${esc(p.name)}">&rarr;</button></div>`;};
 return `<div class="page-heading"><div><div class="eyebrow">${esc(league().name)} / SAMPLE PPR</div><h1>My Team</h1><p>Week ${state.week} / Final / Locked lineup</p></div><button class="button" data-nav="matchup">View matchup &rarr;</button></div><div class="info-banner">Fictional sample results. This historical lineup is locked. Select Week 8 to use the sample lineup planner.</div><div class="main-grid"><section class="panel"><div class="panel-header"><div><h2>Your starting lineup</h2><p>Seven starters / final PPR points</p></div><span class="demo-tag">LOCKED</span></div><div class="roster-heading">STARTERS <span style="float:right">STATUS / POS / PTS</span></div>${w.lineup.map((id,i)=>row(id,i)).join('')}<div class="roster-heading">BENCH / EXCLUDED FROM TOTAL</div>${bench.map((id,i)=>row(id,i,true)).join('')}</section><aside><section class="panel duel-notebook"><div class="eyebrow">FINAL STARTER TOTAL</div><div class="roster-summary">${score.toFixed(1)} <span>pts</span></div><p>All points come from the fictional sample week. Bench scores do not count toward this total.</p><button class="button" data-match-week="8">Plan Week 8 &rarr;</button></section><section class="panel"><div class="panel-header"><h2>Starter contributions</h2></div>${chartSlot('bars',['QB','RB','WR','TE'].map(pos=>({label:pos,model:w.lineup.filter(id=>byId(id).pos===pos).reduce((sum,id)=>sum+w.points[id],0),baseline:0})),'Final sample starter points by position.',{model:'Your starters',baseline:'Zero reference',context:'Final sample PPR points'})}</section></aside></div>`;
}
function syncHeaderOffset(){
 const hdr=document.querySelector?.('.dashboard-header');
 const h=Math.round(hdr?.getBoundingClientRect?.().height||0);
 if(h>0)document.documentElement?.style?.setProperty('--header-h',`${h}px`);
}
if(typeof ResizeObserver==='function'&&typeof document!=='undefined'){
 const hdr=document.querySelector('.dashboard-header');
 if(hdr)new ResizeObserver(syncHeaderOffset).observe(hdr);
}
function syncWeekSelect(){
 const sel=document.querySelector('#week-select');
 if(!sel)return;
 const labelEl=sel.closest?.('.menu-week');
 let note=labelEl?.querySelector?.('.menu-week-note');
 sel.dataset??={};
 if(state.dataMode==='saved'){
  const baseWeek=sel.dataset.mode==='sample-fixed'&&state.savedWeek?state.savedWeek:state.week;
  const clamped=Math.max(1,Math.min(18,Number(baseWeek)||1));
  state.week=clamped;
  state.savedWeek=clamped;
  if(sel.dataset.mode!=='saved'){
   sel.innerHTML=Array.from({length:18},(_,i)=>`<option value="${i+1}">Week ${i+1}</option>`).join('');
   sel.dataset.mode='saved';
  }
  sel.disabled=false;
  sel.removeAttribute?.('aria-describedby');
  sel.value=String(clamped);
  if(note)note.remove();
 }else if(league()?.weekNotStated){
  if(sel.dataset.mode==='saved')state.savedWeek=Math.max(1,Math.min(18,Number(state.week)||1));
  state.week=8;
  if(sel.dataset.mode!=='sample-fixed'){
   sel.innerHTML='<option value="8" selected>Week not stated · Screenshot fixture</option>';
   sel.dataset.mode='sample-fixed';
  }
  sel.disabled=true;
  sel.value='8';
  if(labelEl&&typeof document.createElement==='function'){
   if(!note){note=document.createElement('small');note.id='week-select-note';note.className='menu-week-note';labelEl.append(note);}
   note.textContent='Fixed to your screenshot fixture; switch to Saved leagues for Weeks 1–18.';
   sel.setAttribute?.('aria-describedby','week-select-note');
  }
 }else{
  const clamped=Math.max(1,Math.min(8,Number(state.week)||8));
  state.week=clamped;
  if(sel.dataset.mode!=='sample'){
   sel.innerHTML=Array.from({length:8},(_,i)=>`<option value="${i+1}">Week ${i+1} / sample</option>`).join('');
   sel.dataset.mode='sample';
  }
  sel.disabled=false;
  sel.removeAttribute?.('aria-describedby');
  sel.value=String(clamped);
  if(note)note.remove();
 }
}
function render(){document.querySelector('#navigation-toggle')?.setAttribute('aria-expanded','false');document.documentElement.classList.toggle('landing-active',state.page==='home');document.title=`${({home:'Home',overview:'Overview',team:'My Team',players:'Players',lab:'Projections',account:'Account',leagues:'Leagues',draft:'Draft',admin:'Admin',matchup:'Matchup',transactions:'Transactions',standings:'Standings',commish:'Commish Tools'})[state.page]} · Playbook`;document.querySelector('#navigation').innerHTML=taskbarNavigation(state.page,icon);syncNavOwners(state.page);document.querySelector('#page-label').textContent=({home:'Home',overview:'Overview',team:'My Team',players:'Players',lab:'Projections',account:'Account',leagues:'Leagues',draft:'Draft',admin:'Admin',matchup:'Matchup',transactions:'Transactions',standings:'Standings',commish:'Commish Tools'})[state.page];document.querySelector('#league-label').textContent=league().name;document.querySelectorAll('[data-league]').forEach(el=>{if(leagues[el.dataset.league]){for(const n of el.childNodes)if(n.nodeType===3)n.textContent=leagues[el.dataset.league].name+' ';}});syncWeekSelect();syncHeaderOffset();document.querySelector('#league-current').textContent=state.dataMode==='saved'?state.savedLeagueName:league().name;document.documentElement.dataset.workspace=state.dataMode;document.documentElement.dataset.page=state.page;const scope=document.querySelector('#workspace-source');if(scope)scope.value=state.dataMode;const isSampleMode=state.dataMode==='sample';document.querySelectorAll('[data-league-check]').forEach(el=>el.hidden=!isSampleMode||el.dataset.leagueCheck!==state.league);document.querySelectorAll('[data-league]').forEach(el=>el.classList.toggle('active',isSampleMode&&el.dataset.league===state.league));document.querySelector('#content').innerHTML=`<div class="content-reveal">${(['account','leagues','draft','admin','lab','commish'].includes(state.page)||(state.dataMode==='sample'&&['overview','matchup','standings','team','transactions'].includes(state.page))||(state.dataMode==='saved'&&['overview','team','players','matchup','standings','transactions'].includes(state.page)))?`<section id="platform-page" aria-live="polite"><p class="pb-shimmer-wrap"><span class="pb-shimmer-text">Loading Playbook…</span></p></section>`:state.page==='home'?homePage():state.page==='overview'?(completed()?matchupPage():overview()):state.page==='team'?(completed()?completedTeam():teamPage()):state.page==='transactions'?sampleTransactions():state.page==='matchup'?matchupPage():state.page==='standings'?standingsPage():heading('Players',`Compare PPR forecasts, inspect the differences, and build your shortlist.`,`<span class="demo-tag">SAMPLE PLAYER POOL</span>`)+playerTable()}</div>`;document.querySelector('#source-footer').textContent=state.imported[state.week]?`Week ${state.week}: imported + illustrative PPR projections`:'Randomized sample season · Week 7 complete · Not actual NFL results';renderCompareBar();document.dispatchEvent(new Event('gridiron:render'))}
function renderCompareBar(){const ids=[...state.selected];document.documentElement.classList?.toggle?.('has-compare-bar',ids.length>0);document.querySelector('#compare-root').innerHTML=ids.length?`<div class="compare-bar"><span>${ids.length}/2 selected${ids.length===1?' · Choose another player':''}</span><button class="button primary small" id="compare-now" ${ids.length!==2?'disabled':''}>Compare players ↗</button><button class="icon-button" id="clear-compare" aria-label="Clear comparison">✕</button></div>`:'';compareBarObserver?.disconnect?.();compareBarObserver=null;const bar=document.querySelector?.('#compare-root .compare-bar');if(bar&&typeof ResizeObserver==='function'){compareBarObserver=new ResizeObserver(syncCompareBarOffset);compareBarObserver.observe(bar);}syncCompareBarOffset();if(typeof requestAnimationFrame==='function')requestAnimationFrame(syncCompareBarOffset);document.dispatchEvent(new Event('gridiron:overlay'))}
function showModal(title,body){closeModal(false);state.returnFocus=document.activeElement;document.querySelector('#modal-root').innerHTML=`<div class="overlay modal-overlay" data-close-modal></div><section class="modal" role="dialog" aria-modal="true" aria-labelledby="modal-title"><div class="modal-header"><h2 id="modal-title">${title}</h2><button class="icon-button" data-close-modal aria-label="Close dialog">✕</button></div>${body}</section>`;document.querySelector('.modal [data-close-modal]').focus();document.dispatchEvent(new Event('gridiron:render'))}
function closeModal(restore=true){const root=document.querySelector('#modal-root');const panel=root?.querySelector?.('.modal');const reduced=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches||document.documentElement?.dataset?.motion==='off';if(panel&&!reduced&&typeof panel.animate==='function'){const scrim=root.querySelector('.overlay');panel.animate([{opacity:1,transform:'translate(-50%, -50%) scale(1)'},{opacity:0,transform:'translate(-50%, -48%) scale(0.975)'}],{duration:150,easing:'cubic-bezier(.22,1,.36,1)',fill:'forwards'});scrim?.animate([{opacity:1},{opacity:0}],{duration:150,fill:'forwards'});setTimeout(()=>{if(root.contains(panel))root.innerHTML='';},155);}else if(root){root.innerHTML='';}if(restore&&state.returnFocus?.isConnected)state.returnFocus.focus()}
function openSwap(index){const current=byId(state.lineups[state.league][index]),candidates=league().roster.filter(id=>!state.lineups[state.league].includes(id)).map(byId).filter(p=>slots[index]==='FLEX'?['RB','WR','TE'].includes(p.pos):p.pos===slots[index]);showModal(`Plan a ${slots[index]} swap`, `<p>Replace ${esc(current.name)} (${projection(current).toFixed(1)} pts). This edits your local plan only.</p>${candidates.length?candidates.sort((a,b)=>projection(b)-projection(a)).map(p=>`<div class="swap-option">${playerCell(p)}<span class="model-points">${projection(p).toFixed(1)}</span><button class="button small" data-replace="${index}:${p.id}">Select</button></div>`).join(''):'<div class="empty">No eligible bench replacement in this sample roster.</div>'}`)}
function openComparison(){const ps=[...state.selected].map(samplePlayer).filter(Boolean);if(ps.length!==2)return;const fmt=v=>Number.isFinite(v)?v.toFixed(1):'Not supplied';const vals=ps.map(p=>{const m=projection(p),h=host(p);return {p,m:Number.isFinite(m)?m:null,h:Number.isFinite(h)?h:null};});const [a,b]=vals;const diffNote=Number.isFinite(a.m)&&Number.isFinite(b.m)?`${esc(a.p.name)} projects ${Math.abs(a.m-b.m).toFixed(1)} points ${a.m>=b.m?'above':'below'} ${esc(b.p.name)}. No uncertainty range is available.`:'Projection comparison is not supplied for one or both selected players.';showModal('Side by side. Context included.',`<p>Week ${state.week} · PPR · ${modelLabel()}. These players may fill different positions; a higher projection alone does not establish lineup eligibility.</p>${chartSlot('bars',vals.map(({p,m,h})=>({label:p.name.split(' ').at(-1),model:m,baseline:h})),'Selected player forecasts compared with Sleeper sample values.')}<div class="comparison">${vals.map(({p,m,h})=>`<div><span class="position ${p.pos}">${p.pos}</span><h3 style="margin-top:12px">${esc(p.name)}</h3><strong>${fmt(m)}</strong><small>model projected points</small><p class="muted" style="font-size:10px;margin-top:15px">Sleeper sample: ${fmt(h)}</p></div>`).join('')}</div><p class="detail-note">${diffNote}</p><button class="button" data-ask="Compare ${esc(a.p.name)} and ${esc(b.p.name)}">✧ Explain this comparison</button>`)}
function closeDrawer(){helperRequest?.abort();const root=document.querySelector('#drawer-root');const panel=root?.querySelector?.('.drawer');state.drawer=null;const reduced=typeof matchMedia==='function'&&matchMedia('(prefers-reduced-motion: reduce)').matches||document.documentElement?.dataset?.motion==='off';if(panel&&!reduced&&typeof panel.animate==='function'){const scrim=root.querySelector('.overlay');panel.animate([{opacity:1,transform:'translate3d(0px,0px,0)'},{opacity:0,transform:'translate3d(20px,0px,0)'}],{duration:160,easing:'cubic-bezier(.22,1,.36,1)',fill:'forwards'});scrim?.animate([{opacity:1},{opacity:0}],{duration:160,fill:'forwards'});setTimeout(()=>{if(root.contains(panel))root.innerHTML='';},165);}else if(root){root.innerHTML='';}if(state.returnFocus?.isConnected)state.returnFocus.focus()}
function drawerFrame(title,subtitle,body,bottom=''){closeModal(false);state.returnFocus=document.activeElement;document.querySelector('#drawer-root').innerHTML=`<div class="overlay" data-close-drawer></div><section class="drawer" role="dialog" aria-modal="true" aria-labelledby="drawer-title"><div class="drawer-header"><div><h2 id="drawer-title">${title}</h2><small>${subtitle}</small></div><button class="icon-button" data-close-drawer aria-label="Close panel">✕</button></div><div class="drawer-body">${body}</div>${bottom}</section>`;document.querySelector('.drawer [data-close-drawer]').focus();document.dispatchEvent(new Event('gridiron:overlay'))}
function openDetail(id){
 const detailPlayers=[...importedSampleCatalog,...players.filter(p=>!importedSampleCatalog.some(c=>c.id===p.id))];
 const stored=readStore(SAMPLE_KEY,{}),practice=stored[state.league],active=practice?.weeks?.[state.week]||practice?.lineup||league().starters;
 const members=sampleLeagueMembers(league(),practice);
 const demo={sample:true,players:detailPlayers,samples:detailPlayers,user:{id:'sample'},league:{name:league().name},d:{catalog:Object.fromEntries(detailPlayers.map(p=>[p.id,p.pos])),lineup:active.map((player,i)=>({player,slot:slots[i]})),members},season:{year:2026},week:state.week,locked:false};
 const modal=(title,html)=>{document.querySelector('#saved-dialog')?.remove();const d=document.createElement('dialog');d.id='saved-dialog';d.className='saved-dialog';d.innerHTML=`<header><h2>${esc(title)}</h2><button class="icon-button" aria-label="Close" data-player-demo-close>×</button></header><p class="saved-dialog-error" role="alert"></p>${html}`;document.body.append(d);const focus=document.activeElement;d.addEventListener('close',()=>{d.remove();if(focus?.isConnected)focus.focus()},{once:true});d.querySelector('[data-player-demo-close]').onclick=()=>d.close();d.showModal();document.dispatchEvent(new Event('gridiron:overlay'))};
 const api=async(path,data)=>{if(path==='/watchlist'){if(data){if(data.saved)state.watch.add(data.player);else state.watch.delete(data.player);writeStore('gl-watch',[...state.watch]);return {ok:true}}return [...state.watch]}const r=await fetch('/api'+(path==='/football'?'/football/public':path));if(!r.ok)throw Error('Sign in for current provider data');return r.json()};
 openPlayerCard(demo,id,modal,api);
}
function assistantAnswer(question){const lower=question.toLowerCase(),mentioned=players.filter(p=>lower.includes(p.name.toLowerCase())||lower.includes(p.name.split(' ').at(-1).toLowerCase()));const context=`\n\nWeek ${state.week} · PPR · ${league().name}\nSource: ${modelLabel()}; roster and host values are sample data. No host changes made.`;
 if(/half|standard|non.?ppr/.test(lower))return 'This workspace supports PPR forecasts only. I cannot accurately convert a point total to another format without projected stat components or format-specific forecasts.'+context;
 if(mentioned.length>=2){const [a,b]=mentioned,delta=projection(a)-projection(b);return `${a.name}: ${projection(a).toFixed(1)} projected points.\n${b.name}: ${projection(b).toFixed(1)} projected points.\n\n${delta>=0?a.name:b.name} projects ${Math.abs(delta).toFixed(1)} points higher.${a.pos!==b.pos?' These players have different positions; check your open slot before treating this as a start/sit choice.':''}\n\nThis compares point estimates only. I do not have calibrated probabilities or a causal explanation for the difference.`+context}
 if(mentioned.length===1){const p=mentioned[0],d=projection(p)-host(p);return `${p.name} projects for ${projection(p).toFixed(1)} PPR points, ${Math.abs(d).toFixed(1)} ${d>=0?'above':'below'} the Sleeper sample value of ${host(p).toFixed(1)}.\n\n${rostered(p)?'This player is on your sample roster.':available(p)?'This player is available in this sample league.':'This player is rostered by another sample team.'}\n\nThe forecast does not include a causal explanation or uncertainty range. I cannot infer either from the point total.`+context}
 if(/waiver|available|pickup|pick up/.test(lower)){const candidates=players.filter(available).sort((a,b)=>projection(b)-projection(a)).slice(0,3);return `Highest-projected available sample players:\n${candidates.map((p,i)=>`${i+1}. ${p.name} (${p.pos}): ${projection(p).toFixed(1)} pts`).join('\n')}\n\nRaw points are a starting point, not a pickup recommendation. An upgrade also depends on your eligible lineup slots, drop candidate, and league rules. Availability here is illustrative.`+context}
 if(/lineup|roster|team|start|outlook/.test(lower)&&state.lineups[state.league].some(id=>!Number.isFinite(projection(byId(id)))))return 'Roster forecasts are unavailable for this team fixture. No live score or model prediction is substituted.'+context;
 if(/lineup|roster|team|start|outlook/.test(lower)){const ids=state.lineups[state.league],best=ids.map(byId).sort((a,b)=>projection(b)-projection(a))[0];const flex=byId(ids[6]);const bench=league().roster.filter(id=>!ids.includes(id)).map(byId).filter(p=>['RB','WR','TE'].includes(p.pos)).sort((a,b)=>projection(b)-projection(a));const change=bench[0]&&projection(bench[0])-projection(flex);return `Your saved starting lineup projects for ${total().toFixed(1)} PPR points.\n\nHighest projected starter: ${best.name}, ${projection(best).toFixed(1)} pts.\n\n${change>0?`One eligible FLEX comparison: ${bench[0].name} (${projection(bench[0]).toFixed(1)}) over ${flex.name} (${projection(flex).toFixed(1)}), a ${change.toFixed(1)}-point increase.`:'Your current FLEX projects at least as high as the eligible sample bench options.'}\n\nUse My Team → Swap to edit your local plan. This does not submit a lineup to a host.`+context}
 if(/chang|last run|yesterday|history/.test(lower))return 'No prior published forecast snapshot is connected. I can compare current player predictions, but cannot claim what changed since an earlier model run.'+context;
 return 'I’m a grounded prototype demo, not a live LLM yet. Try asking about your roster, naming two players to compare, or asking for available players. I use this workspace’s PPR numbers and can flag missing information.\n\nThe planned LangChain backend will connect a live LLM to these same roster and projection tools.'+context;
}
// Assistant request: idle ─ask─▶ waiting ─done─▶ idle. A second question is refused while waiting.
const assistantRequest=machine('idle',{idle:{ask:'waiting'},waiting:{done:'idle'}});
// Assistant drawer provider lifecycle: matches assistant-connect.js so phase and busy cannot diverge.
const assistantProviderState=machine('idle',{
 idle:{load:'loading',sync:'ready',reset:'idle'},
 loading:{load:'loading',ok:'ready',out:'signed-out',fail:'error',sync:'ready',reset:'idle'},
 ready:{save:'saving',refresh:'refreshing',load:'loading',sync:'ready',reset:'idle'},
 saving:{ok:'ready',out:'signed-out',sync:'ready',reset:'idle'},
 refreshing:{ok:'ready',out:'signed-out',sync:'ready',reset:'idle'},
 'signed-out':{load:'loading',sync:'ready',reset:'idle'},
 error:{load:'loading',refresh:'refreshing',sync:'ready',reset:'idle'},
},()=>paintAssistantProvider());
const assistantProvider={data:null,status:null,error:'',notice:''};
const drawerProviderView=()=>({
 phase:assistantProviderState.is('saving','refreshing')?'ready':assistantProviderState.state,
 busy:assistantProviderState.is('saving','refreshing')?assistantProviderState.state:'',
 data:assistantProvider.data,
 status:assistantProvider.status,
 error:assistantProvider.error,
 notice:assistantProvider.notice,
});
let assistantLoadSeq=0;
let assistantAppliedSeq=0;
let assistantActiveMutation=0;
let assistantPendingSync=null;
let assistantAskSeq=0,helperRequest=null;
let pendingSwitcherFocus='';
function setDrawerSignedOut(){
 assistantProvider.data=null;
 assistantProvider.status=null;
 assistantProvider.error='';
 assistantProvider.notice='';
 assistantProviderState.send('out');
}
function paintAssistantProvider(){
 if(state.drawer!=='assistant')return;
 const view=drawerProviderView();
 const sw=document.querySelector('#assistant-switcher');
 if(sw){
  const next=renderDrawerSwitcher(view);
  if(sw.dataset.html!==next){
   const curFocus=captureFocusSelector(sw);
   if(curFocus)pendingSwitcherFocus=curFocus;
   const focusHereOrLost=Boolean(curFocus)||!document.activeElement||document.activeElement===document.body||document.activeElement===document.documentElement;
   sw.innerHTML=next;sw.dataset.html=next;document.dispatchEvent(new Event('gridiron:content'));
   if(pendingSwitcherFocus&&focusHereOrLost){
    if(restoreFocusSelector(sw,pendingSwitcherFocus)||!view.busy)pendingSwitcherFocus='';
   }else if(!view.busy){
    pendingSwitcherFocus='';
   }
  }
  const active=assistantProvider.data?.active;
  const provSel=sw.querySelector('#asw-provider');
  if(provSel&&active&&!view.busy){
   const key=active.mode==='cli'?`cli:${active.provider||''}`:active.mode==='langchain'?'langchain':'none';
   if(provSel.value!==key&&[...provSel.options].some(o=>o.value===key))provSel.value=key;
  }
 }
 const introSetup=document.querySelector('#assistant-intro-setup');
 if(introSetup){
  const isHostedNone=view.phase==='ready'&&assistantProvider.status?.mode==='none'&&!assistantProvider.status?.localCliEnabled;
  introSetup.textContent=isHostedNone
   ?"Free local answers work here; using your own Claude, Codex or Antigravity plan isn't available on the hosted site yet."
   :'Use Claude Code, Codex, or Antigravity on your computer, or manage your AI setup in Account.';
 }
 const el=document.querySelector('#assistant-status');
 if(el){
  el.textContent=view.phase==='loading'?'Checking connection…'
   :view.phase==='signed-out'?'Sign in to use the assistant.'
   :view.phase==='error'?(assistantProvider.error||'Could not reach the assistant server.')
   :assistantStatusText(assistantProvider.status);
 }
 const limits=document.querySelector('#assistant-limits');
 if(limits){
  if(view.phase==='signed-out')limits.textContent='Fantasy football only · sign in to ask the assistant';
  else if(assistantProvider.status)limits.textContent=usageLine(assistantProvider.status);
 }
}
function populateAssistantLeagues(rows){
 if(!Array.isArray(rows)||state.drawer!=='assistant')return;
 const select=document.querySelector('#assistant-league');
 if(select)select.innerHTML='<option value="">No connected league</option>'+rows.map(l=>`<option value="${esc(l.id)}" ${l.id===state.assistantContext?.leagueId?'selected':''}>${esc(l.name)}</option>`).join('');
}
async function loadAssistantSession(knownUser){
 if(assistantActiveMutation||!assistantProviderState.send('load')){
  if(assistantActiveMutation){
   paintAssistantProvider();
   apiRequest('/leagues').then(populateAssistantLeagues).catch(()=>{});
  }
  return;
 }
 const loadSeq=++assistantLoadSeq;
 const mutSeq=providerMutationSeq();
 const authSeq=providerAuthEpoch();
 assistantProvider.error='';assistantProvider.notice='';
 paintAssistantProvider();
 try{
  const user=knownUser!==undefined?knownUser:await currentUser();
  if(loadSeq!==assistantLoadSeq||mutSeq!==providerMutationSeq()||authSeq!==providerAuthEpoch()||assistantActiveMutation||state.drawer!=='assistant')return;
  if(!user){
   setDrawerSignedOut();
   return;
  }
  const [providers,status,rows]=await Promise.all([
   apiRequest('/assistant/providers'),
   apiRequest('/assistant/status').catch(()=>null),
   apiRequest('/leagues').catch(()=>null),
  ]);
  if(loadSeq!==assistantLoadSeq||mutSeq!==providerMutationSeq()||authSeq!==providerAuthEpoch()||assistantActiveMutation||state.drawer!=='assistant')return;
  assistantProvider.data=providers;
  assistantProvider.status=statusFromProviders(providers,status);
  assistantProviderState.send('ok');
  populateAssistantLeagues(rows);
 }catch(error){
  if(loadSeq!==assistantLoadSeq||mutSeq!==providerMutationSeq()||authSeq!==providerAuthEpoch()||assistantActiveMutation||state.drawer!=='assistant')return;
  if(errorCode(error)==='AUTH_REQUIRED'){
   setDrawerSignedOut();
  }else{
   assistantProvider.error=error?.message||'Could not reach the assistant server.';
   assistantProviderState.send('fail');
  }
 }
}
async function runDrawerMutation(event,requestFn,okNotice,failFallback){
 if(assistantActiveMutation||!assistantProviderState.can(event))return;
 ++assistantLoadSeq;
 const startAuth=providerAuthEpoch();
 assistantProvider.error='';assistantProvider.notice='';
 assistantProviderState.send(event);
 const {seq,promise}=enqueueProviderMutation(async mySeq=>{
  if(startAuth!==providerAuthEpoch()){
   if(assistantActiveMutation===mySeq)assistantActiveMutation=0;
   return;
  }
  try{
   const updated=await requestFn();
   if(startAuth!==providerAuthEpoch()){
    if(assistantActiveMutation===mySeq)assistantActiveMutation=0;
    return;
   }
   if(mySeq<assistantAppliedSeq){
    if(assistantActiveMutation===mySeq){assistantActiveMutation=0;assistantProviderState.send('ok')}
    return;
   }
   let nextStatus=statusFromProviders(updated,assistantProvider.status);
   if(nextStatus?.mode==='langchain'&&!nextStatus.tokens){
    const freshSt=await apiRequest('/assistant/status').catch(()=>null);
    if(startAuth!==providerAuthEpoch()){
     if(assistantActiveMutation===mySeq)assistantActiveMutation=0;
     return;
    }
    if(freshSt)nextStatus=statusFromProviders(updated,freshSt);
   }
   assistantAppliedSeq=mySeq;
   assistantPendingSync=null;
   assistantProvider.data=updated;
   assistantProvider.status=nextStatus;
   assistantProvider.notice=okNotice;
   if(assistantActiveMutation===mySeq)assistantActiveMutation=0;
   assistantProviderState.send('ok');
   emitProviderChange(updated,'drawer',mySeq,assistantProvider.status);
  }catch(error){
   if(startAuth!==providerAuthEpoch()){
    if(assistantActiveMutation===mySeq)assistantActiveMutation=0;
    return;
   }
   if(errorCode(error)==='AUTH_REQUIRED'){
    assistantPendingSync=null;
    if(assistantActiveMutation===mySeq)assistantActiveMutation=0;
    setDrawerSignedOut();
    return;
   }
   let syncedFresh=false;
   if(isProviderUnavailableError(error)){
    try{
     const [freshProviders,freshStatus]=await Promise.all([
      apiRequest('/assistant/providers'),
      apiRequest('/assistant/status').catch(()=>null),
     ]);
     if(startAuth!==providerAuthEpoch()){
      if(assistantActiveMutation===mySeq)assistantActiveMutation=0;
      return;
     }
     if(freshProviders&&mySeq>=assistantAppliedSeq){
      assistantAppliedSeq=mySeq;
      assistantPendingSync=null;
      assistantProvider.data=freshProviders;
      assistantProvider.status=statusFromProviders(freshProviders,freshStatus||assistantProvider.status);
      syncedFresh=true;
      emitProviderChange(freshProviders,'drawer',mySeq,assistantProvider.status);
     }
    }catch(reloadErr){
     if(startAuth!==providerAuthEpoch()){
      if(assistantActiveMutation===mySeq)assistantActiveMutation=0;
      return;
     }
     if(errorCode(reloadErr)==='AUTH_REQUIRED'){
      assistantPendingSync=null;
      if(assistantActiveMutation===mySeq)assistantActiveMutation=0;
      setDrawerSignedOut();
      return;
     }
    }
   }
   if(assistantActiveMutation===mySeq){
    if(!syncedFresh&&assistantPendingSync&&assistantPendingSync.seq>=assistantAppliedSeq){
     assistantAppliedSeq=assistantPendingSync.seq;
     assistantProvider.data=assistantPendingSync.providers;
     assistantProvider.status=statusFromProviders(assistantPendingSync.providers,assistantProvider.status);
     assistantPendingSync=null;
    }
    assistantProvider.error=error?.message||failFallback;
    assistantProvider.notice='';
    assistantActiveMutation=0;
    assistantProviderState.send('ok');
   }
  }
 });
 assistantActiveMutation=seq;
 return promise;
}
async function selectDrawerProvider(payload){
 if(assistantActiveMutation)return;
 const reason=unavailableProviderReason(assistantProvider.data,payload);
 if(reason){
  assistantProvider.error=reason;
  assistantProvider.notice='';
  paintAssistantProvider();
  return;
 }
 return runDrawerMutation('save',()=>apiRequest('/assistant/providers/select',payload),'Provider updated.','Could not update provider.');
}
async function refreshDrawerProviders(){
 if(assistantActiveMutation)return;
 if(assistantProviderState.is('error')&&!assistantProvider.data){loadAssistantSession();return}
 return runDrawerMutation('refresh',()=>apiRequest('/assistant/providers/refresh',{}),'CLI providers re-checked.','Could not refresh CLI providers.');
}
async function openAssistant(question){if(state.drawer!=='assistant'){state.assistantContext={leagueId:document.querySelector('#saved-fantasy-page')?.dataset.league||document.querySelector('#league-workspace')?.dataset.league||'',week:Number(document.querySelector('#saved-week')?.value||document.querySelector('#native-week')?.value||state.week)};state.drawer='assistant';drawerFrame('✧ Playbook Assistant','Analyst and secretary',`<h3 class="assistant-greeting">Fantasy Assistant</h3><div class="assistant-intro"><strong>Your fantasy analyst and secretary</strong><br>Ask in your own words, typos welcome. I compare players, review your lineup, research waivers and trades, and can prepare lineup moves, waiver claims with FAAB bids and trade offers. Nothing changes until you tap Confirm. Pick a saved league below so I can see your roster. Forecasts are dated saved snapshots. <span id="assistant-intro-setup">Use Claude Code, Codex, or Antigravity on your computer, or manage your AI setup in Account.</span><div class="assistant-intro-foot"><span id="assistant-status">Checking connection…</span><a href="#account" data-nav="account">Manage account / sign in ↗</a></div></div><div id="assistant-switcher"></div><div class="assistant-context"><label>Fantasy task<select id="assistant-task"><option value="auto">Auto-detect fantasy task</option><option value="compare">Player comparison</option><option value="trade_calculator">Trade calculator</option><option value="trade_ideas">Trade ideas</option><option value="waivers">Waivers / FAAB</option><option value="roster">Improve my lineup</option><option value="predraft">Draft preparation</option><option value="trending">Trending players</option><option value="help">Playbook help</option></select></label><label>Projection source<select id="assistant-source"><option value="playbook">Playbook model</option><option value="sleeper">Sleeper approximation</option></select></label><label>League context<select id="assistant-league"><option value="">No connected league</option>${state.assistantContext.leagueId?`<option value="${esc(state.assistantContext.leagueId)}" selected>Selected saved league</option>`:''}</select></label><label>Week<input id="assistant-week" type="number" min="1" max="18" value="${state.assistantContext.week}"></label></div><div class="assistant-trade-fields" id="assistant-trade-fields" hidden><label>Give · exact names, separated by commas<input id="assistant-trade-give" maxlength="250" placeholder="Justin Jefferson"></label><label>Receive · exact names, separated by commas<input id="assistant-trade-receive" maxlength="250" placeholder="Garrett Wilson"></label><small>Saved weekly point comparison, not season-long trade value.</small></div><div class="suggestions">${['jefferson or wilson this week?','Who should I start at flex?','Which NFL players are trending?','Bid $5 on the best available RB'].map(q=>`<button class="suggestion" data-prompt="${esc(q)}">${q} ↗</button>`).join('')}</div><div id="messages" aria-live="polite"></div>`,`<div class="assistant-input"><form id="assistant-form"><label class="sr-only" for="assistant-question">Ask about players or your roster</label><input id="assistant-question" placeholder="Ask anything fantasy, e.g. shud i start bijan or gibbs" maxlength="500" autocomplete="off"><button class="button primary" aria-label="Send question">↑</button></form><small id="assistant-limits">Fantasy football only</small></div>`);renderMessages();loadAssistantSession()}
 if(question&&assistantRequest.send('ask')){const myAsk=++assistantAskSeq;helperRequest=assistantProvider.data?.devices?new AbortController():null;state.messages.push({role:'user',text:question});renderMessages();const btn=document.querySelector('#assistant-form button');if(btn)btn.disabled=true;const reqActive=assistantProvider.data?.active?{...assistantProvider.data.active}:assistantProvider.status?{mode:assistantProvider.status.mode,provider:assistantProvider.status.activeProvider||assistantProvider.status.provider,model:assistantProvider.status.activeModel??assistantProvider.status.model,effort:assistantProvider.status.activeEffort||assistantProvider.status.thinking}:null;try{const response=await fetch('/api/assistant',{signal:helperRequest?.signal,method:'POST',headers:{'Content-Type':'application/json'},credentials:'same-origin',body:JSON.stringify({question,week:Number(document.querySelector('#assistant-week')?.value||state.week),task:document.querySelector('#assistant-task')?.value||'auto',tradeGive:document.querySelector('#assistant-trade-give')?.value.split(',').map(s=>s.trim()).filter(Boolean),tradeReceive:document.querySelector('#assistant-trade-receive')?.value.split(',').map(s=>s.trim()).filter(Boolean),source:document.querySelector('#assistant-source')?.value||'playbook',leagueId:document.querySelector('#assistant-league')?.value||undefined})});const result=await response.json();if(myAsk!==assistantAskSeq)return;if(isNoAiConnectedError(result,response.status)){const inp=document.querySelector('#assistant-question');if(inp&&!inp.value)inp.value=question;state.messages.push({role:'assistant',connectNotice:true,text:result.error||'Connect your AI to use the assistant.',localCliEnabled:Boolean(assistantProvider.data?.localCliEnabled)});if(assistantProvider.data&&assistantProvider.data.active?.mode!=='none')loadAssistantSession();return;}if(!response.ok)throw new Error(result.error||'Assistant unavailable');state.messages.push({role:'assistant',decision:result.decision,chart:result.charts?.length?result.charts:result.chart,actions:result.actions,text:result.answer,meta:messageMeta(result,reqActive)});if(result.tokens&&assistantProvider.status?.mode==='langchain'){assistantProvider.status={...(assistantProvider.status||{}),tokens:result.tokens};const limits=document.querySelector('#assistant-limits');if(limits&&!assistantProviderState.is('signed-out'))limits.textContent=usageLine(assistantProvider.status)}}catch(error){if(myAsk!==assistantAskSeq||error.name==='AbortError')return;state.messages.push({role:'assistant',text:error.message,retryQuestion:question})}finally{if(myAsk===assistantAskSeq){helperRequest=null;assistantRequest.send('done');if(document.querySelector('#messages'))renderMessages();const current=document.querySelector('#assistant-form button');if(current)current.disabled=false}}}
 document.querySelector('#assistant-question')?.focus();}
function renderMessages(){const el=document.querySelector('#messages');if(!el)return;el.innerHTML=state.messages.map(m=>m.connectNotice?`<div class="chat-message is-connect" data-assistant-connect-notice><strong>Connect your AI</strong><p>${esc(m.localCliEnabled?CONNECT_AI_LOCAL_BODY:CONNECT_AI_HOSTED_BODY)}</p><p class="assistant-meta">Free local answers (comparisons, trending, lineup checks) still work from the box below.</p>${m.localCliEnabled?'<div class="asw-connect-actions"><a class="button small" href="#account" data-nav="account">Open Account</a><button type="button" class="button small" data-asw-refresh>Re-check CLIs</button></div>':''}</div>`:`<div class="chat-message ${m.role==='user'?'user':''}">${decisionCard(m.decision)}${esc(m.text)}${assistantChart(m.chart)}${actionCards(m.actions)}${m.meta?`<small class="assistant-meta">${esc(m.meta)}</small>`:''}${m.retryQuestion?`<br><button class="button small" data-prompt="${esc(m.retryQuestion)}">Retry question</button>`:''}</div>`).join('')+(assistantRequest.is('waiting')?'<p role="status" class="assistant-waiting"><span class="pb-shimmer-text">Thinking… (up to 45 seconds)</span></p>':'');if(el.querySelector('[data-bklit-chart]'))document.dispatchEvent(new Event('gridiron:platform-mounted'));const body=document.querySelector('.drawer-body');if(body&&(state.messages.length||assistantRequest.is('waiting')))body.scrollTop=body.scrollHeight}
initAssistantUI(()=>renderMessages());
function csvParse(text){const rows=[];let row=[],cell='',quoted=false;for(let i=0;i<text.length;i++){const ch=text[i];if(ch==='"'){if(quoted&&text[i+1]==='"'){cell+='"';i++}else if(!quoted&&cell.length||quoted&&text[i+1]&&!['\r','\n',','].includes(text[i+1]))throw new Error('Malformed quoted field.');else quoted=!quoted}else if(!quoted&&ch===','){row.push(cell);cell=''}else if(!quoted&&(ch==='\n'||ch==='\r')){if(ch==='\r'&&text[i+1]==='\n')i++;row.push(cell);if(row.some(x=>x.trim()))rows.push(row);row=[];cell=''}else cell+=ch}if(quoted)throw new Error('Unclosed quoted field.');row.push(cell);if(row.some(x=>x.trim()))rows.push(row);return rows}
function parsePredictions(text){const rows=csvParse(text.replace(/^\uFEFF/,'')),header=rows.shift()?.map(x=>x.trim().toLowerCase())||[];const idIndex=header.indexOf('player_id'),pIndex=header.indexOf('projection');if(idIndex<0||pIndex<0)throw new Error('CSV needs player_id and projection columns.');if(!rows.length)throw new Error('CSV has no prediction rows.');const result={};rows.forEach((r,i)=>{const id=r[idIndex]?.trim(),raw=r[pIndex]?.trim(),v=Number(raw);if(!byId(id))throw new Error(`Row ${i+2}: unknown player_id. Use the template IDs.`);if(!raw||!Number.isFinite(v)||v< -100||v>200)throw new Error(`Row ${i+2}: projection must be a number from -100 to 200.`);if(Object.hasOwn(result,id))throw new Error(`Row ${i+2}: duplicate player_id ${id}.`);result[id]=v});return result}
function download(name,text,type='text/csv'){const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
document.addEventListener('click',e=>{const el=e.target.closest('button,a,[data-close-drawer],[data-close-modal]');if(!el)return;const d=el.dataset;
 if(d.nav){e.preventDefault();if(el.closest('.drawer'))closeDrawer();navigate(d.nav)}
 else if(d.league){state.dataMode='sample';writeStore('pb-data-mode','sample');state.league=d.league;state.messages=[];state.selected.clear();closeDrawer();render();toast(`Switched to ${league().name}`)}
 else if(d.position){const pos=d.position;state.position=pos;render();if(!document.querySelector('dialog[open]'))document.querySelector(`button[data-position="${CSS.escape(pos)}"]`)?.focus({preventScroll:true})}
 else if(d.sort){const sortKey=d.sort;if(state.sort===sortKey)state.sortDesc=!state.sortDesc;else{state.sort=sortKey;state.sortDesc=sortKey!=='name'}render();if(!document.querySelector('dialog[open]'))document.querySelector(`[data-sort="${CSS.escape(sortKey)}"]`)?.focus()}
 else if(d.watch){const p=samplePlayer(d.watch);if(!p)return;state.watch.has(p.id)?state.watch.delete(p.id):state.watch.add(p.id);writeStore('gl-watch',[...state.watch]);const detail=state.drawer==='detail';render();if(detail)openDetail(p.id);else{const target=document.querySelector(`[data-watch="${CSS.escape(p.id)}"]`)||document.querySelector('[data-watch]')||document.querySelector('#player-search');target?.focus()}toast(state.watch.has(p.id)?`${p.name} added to watchlist`:`${p.name} removed from watchlist`)}
 else if(d.detail)openDetail(d.detail);
 else if(d.swap!==undefined&&!completed())openSwap(Number(d.swap));
 else if(d.replace){const [index,id]=d.replace.split(':');const next=state.lineups[state.league].slice();next[Number(index)]=id;if(!validLineup(next,state.league)){toast('This player is not eligible for that slot.');return}state.lineups[state.league]=next;writeStore('gl-lineups',state.lineups);closeModal(false);render();document.querySelector(`[data-swap="${CSS.escape(index)}"]`)?.focus();toast('Local lineup plan updated')}
 else if(d.ask)openAssistant(d.ask);
 else if(d.prompt){const task=document.querySelector('#assistant-task');if(task)task.value='auto';const fields=document.querySelector('#assistant-trade-fields');if(fields)fields.hidden=true;openAssistant(d.prompt);}
 else if('closeDrawer'in d)closeDrawer();
 else if('closeModal'in d)closeModal();
 else if(el.id==='assistant-trigger')openAssistant();
 else if('aswRefresh'in d)refreshDrawerProviders();
 else if(el.id==='navigation-toggle'){el.setAttribute('aria-expanded',el.getAttribute('aria-expanded')!=='true')}
  else if(el.id==='connect-button')navigate('leagues');
 else if(el.id==='about-button')navigate('account');
 else if(el.id==='reset-player-filters'){state.position='ALL';state.query='';state.availability='all';state.nflTeam='ALL';state.health='all';state.minPoints=state.maxPoints='';render()}
 else if(el.id==='view-edges'){navigate('players');state.sort='delta';state.sortDesc=true;render()}
 else if(el.id==='compare-now')openComparison();
 else if(el.id==='clear-compare'){state.selected.clear();render()}
 else if(el.id==='reset-lineup'){state.lineups[state.league]=league().starters.slice();writeStore('gl-lineups',state.lineups);render();toast('Sample lineup restored')}
 else if(el.id==='export-players')download(`playbook-week-${state.week}-ppr.csv`,'player_id,player,position,model_projection,sample_host_projection\n'+filtered().map(p=>`${p.id},"${p.name.replaceAll('"','""')}",${p.pos},${projection(p).toFixed(1)},${host(p).toFixed(1)}`).join('\n'));
});
document.addEventListener('input',e=>{if(['min-points','max-points'].includes(e.target.id)){const id=e.target.id;state[id==='min-points'?'minPoints':'maxPoints']=e.target.value;render();document.getElementById(id)?.focus()}if(e.target.id==='player-search'){state.query=e.target.value;const start=e.target.selectionStart;render();const input=document.querySelector('#player-search');input.focus();try{input.setSelectionRange(start,start)}catch{}}});
document.addEventListener('change',e=>{const el=e.target;if(el.id==='workspace-source'){state.dataMode=el.value;writeStore('pb-data-mode',state.dataMode);render()}if(el.id==='transaction-type'){state.transactionType=el.value;render();document.querySelector('#transaction-type')?.focus()}if(['nfl-team','player-health','min-points','max-points'].includes(el.id)){const key=({'nfl-team':'nflTeam','player-health':'health','min-points':'minPoints','max-points':'maxPoints'})[el.id];state[key]=el.value;render()}if(el.id==='league-select'){state.league=el.value;state.matchGame=null;state.selected.clear();closeDrawer();render()}if(el.id==='assistant-task'){const fields=document.querySelector('#assistant-trade-fields');if(fields)fields.hidden=el.value!=='trade_calculator';if(el.value==='trade_calculator')document.querySelector('#assistant-question').value='Calculate this fantasy football trade';}if(el.id==='asw-provider'){const v=el.value;if(v.startsWith('cli:')){const id=v.slice(4),cli=(assistantProvider.data?.cliProviders||[]).find(p=>p.id===id),active=assistantProvider.data?.active;const model=active?.mode==='cli'&&active.provider===id?(active.model??cli?.models?.[0]?.id??''):(cli?.models?.[0]?.id??'');const efforts=cli?.efforts||['low','medium','high'];const effort=efforts.includes(active?.effort)?active.effort:(efforts[0]||'low');selectDrawerProvider({mode:'cli',provider:id,model,effort})}else if(v==='langchain')selectDrawerProvider({mode:'langchain'})}if(el.id==='asw-model'){const active=assistantProvider.data?.active;if(active?.mode==='cli')selectDrawerProvider({mode:'cli',provider:active.provider,model:el.value,effort:active.effort||'low'})}if(el.id==='asw-effort'){const active=assistantProvider.data?.active;if(active?.mode==='cli')selectDrawerProvider({mode:'cli',provider:active.provider,model:active.model??'',effort:el.value})}if(el.id==='week-select'){state.week=Number(el.value);state.matchGame=null;state.messages=[];closeDrawer();render()};if(el.id==='availability'){state.availability=el.value;render()};if(el.dataset.compare){const id=el.dataset.compare;if(el.checked&&state.selected.size>=2){el.checked=false;toast('Choose up to two players to compare.');return}el.checked?state.selected.add(id):state.selected.delete(id);renderCompareBar()}});
document.addEventListener('submit',e=>{if(e.target.id==='assistant-form'){e.preventDefault();const input=document.querySelector('#assistant-question'),q=input.value.trim();if(!q)return;input.value='';openAssistant(q)}});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){if(document.querySelector('.modal'))closeModal();else if(state.drawer)closeDrawer();else document.querySelector('#sidebar')?.classList.remove('open')};if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();document.dispatchEvent(new Event('playbook:search'))};if(e.key==='Tab'){const dialog=document.querySelector('.modal')||document.querySelector('.drawer');if(!dialog)return;const focusable=[...dialog.querySelectorAll('a,button,input,select,[tabindex="0"]')].filter(el=>!el.disabled),first=focusable[0],last=focusable.at(-1);if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus()}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus()}}});
window.addEventListener('hashchange',()=>{const page=location.hash.slice(1);if(['home','overview','team','players','lab','account','leagues','draft','admin','matchup','transactions','standings','commish'].includes(page)&&state.page!==page){state.page=page;render()}});
render();
export {leagues,navigate,players,projection,validLineup,parsePredictions,assistantAnswer,seasons,openDetail,showModal,state,esc,filtered,matchupPage,standingsPage,teamPage,completedTeam,toast};

// Native disclosure gives the league picker keyboard activation without a menu library.
document.addEventListener('click',e=>{const dropdown=document.querySelector('.league-dropdown');if(!dropdown)return;if(!dropdown.contains(e.target)||e.target.closest('[data-league],[data-nav]'))dropdown.open=false});
window.addEventListener('hashchange',()=>{const dropdown=document.querySelector('.league-dropdown');if(dropdown?.open)dropdown.open=false});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){const dropdown=document.querySelector('.league-dropdown');if(dropdown?.open){dropdown.open=false;dropdown.querySelector('summary').focus()}}});

document.addEventListener('click',e=>{const weekButton=e.target.closest('[data-match-week]'),gameButton=e.target.closest('[data-match-game]'),metricButton=e.target.closest('[data-match-metric]');if(weekButton){state.week=Math.max(1,Math.min(8,Number(weekButton.dataset.matchWeek)));state.matchGame=null;render();}else if(gameButton){state.matchGame=Number(gameButton.dataset.matchGame);render();}else if(metricButton){state.matchMetric=metricButton.dataset.matchMetric;render();}});

// Close compact navigation after a selection, an outside click or Escape.
document.addEventListener('click',e=>{const toggle=document.querySelector('#navigation-toggle');if(!e.target.closest('.dashboard-header')||e.target.closest('[data-nav],[data-league],.taskbar-actions button,.dashboard-brand'))toggle?.setAttribute('aria-expanded','false')});
document.addEventListener('keydown',e=>{const toggle=document.querySelector('#navigation-toggle');if(e.key==='Escape'&&toggle?.getAttribute('aria-expanded')==='true'){toggle.setAttribute('aria-expanded','false');toggle.focus()}});

document.addEventListener('playbook:data-mode',e=>{state.dataMode=e.detail;writeStore('pb-data-mode',state.dataMode);render()});
document.addEventListener('playbook:native-week',e=>{state.week=Number(e.detail);render()});
document.addEventListener('playbook:auth-change',e=>{const authSeq=noteProviderAuthChange(e);helperRequest?.abort();helperRequest=null;++assistantAskSeq;++assistantLoadSeq;state.messages=[];state.assistantContext=null;assistantRequest.send('done');assistantPendingSync=null;assistantProvider.data=null;assistantProvider.status=null;assistantProvider.error='';assistantProvider.notice='';assistantActiveMutation=0;assistantProviderState.send('reset');if(document.querySelector('#messages'))renderMessages();const sendBtn=document.querySelector('#assistant-form button');if(sendBtn)sendBtn.disabled=false;const nextUser=e.detail?.session?e.detail.session.user:undefined;if(state.drawer==='assistant'){afterProviderQueue(()=>{if(authSeq===providerAuthEpoch()&&state.drawer==='assistant')loadAssistantSession(nextUser)})}});
document.addEventListener('playbook:assistant-provider-change',e=>{if(e.detail?.source==='drawer'||!e.detail?.providers)return;const evSeq=typeof e.detail.seq==='number'?e.detail.seq:providerMutationSeq();if(evSeq<assistantAppliedSeq)return;if(evSeq<assistantActiveMutation){if(!assistantPendingSync||evSeq>=assistantPendingSync.seq)assistantPendingSync={providers:e.detail.providers,seq:evSeq};return}++assistantLoadSeq;assistantAppliedSeq=evSeq;assistantPendingSync=null;assistantProvider.data=e.detail.providers;assistantProvider.status=statusFromProviders(e.detail.providers,e.detail.status||assistantProvider.status);assistantProvider.error='';assistantProvider.notice='';assistantProviderState.send('sync')});
