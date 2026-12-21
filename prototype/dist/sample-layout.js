import {teamStatCards} from './stat-cards.js';
import {lineupAlerts,lineupCheckHtml} from './lineup-check.js';
import {teamPalette,localPortraitUrl} from './player-card.js';

const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SLOTS_7=['QB','RB','RB','WR','WR','TE','FLEX'];
const SLOTS_9=['QB','RB','RB','WR','WR','TE','FLEX','D/ST','K'];
const activeSlots=s=>Array.isArray(s?.slots)&&s.slots.length?s.slots:(s?.lineup?.length===9?SLOTS_9:SLOTS_7);
const eligible=(p,slot)=>!!p&&(slot==='FLEX'?['RB','WR','TE'].includes(p.pos):(slot==='D/ST'||slot==='DEF'||slot==='DST')?['DEF','DST','D/ST'].includes(p.pos):p.pos===slot);
const posLabel=pos=>pos==='DEF'||pos==='DST'?'D/ST':pos;
const points2=v=>Number.isFinite(v)?v.toFixed(2):'Not supplied';

const CLUB_BADGE={
 YOU:['#18181b','#f4f4f0','Your Team'],
 F4F:['#3f3f46','#ffffff','Fourth & Forever'],
 RZR:['#3f3f46','#ffffff','Red Zone Regulars'],
 SSC:['#3f3f46','#ffffff','Sunday Scaries'],
 TGL:['#3f3f46','#ffffff','The Goal Line'],
 BWB:['#3f3f46','#ffffff','Bye Week Bandits'],
 PKP:['#3f3f46','#ffffff','Pocket Presence'],
 TWC:['#3f3f46','#ffffff','The Waiver Club'],
 TMD:['#3f3f46','#ffffff','Two Minute Drill'],
 NPI:['#3f3f46','#ffffff','No Punt Intended'],
 EZO:['#3f3f46','#ffffff','End Zone Office'],
 GRU:['#3f3f46','#ffffff','Gridiron Union'],
 CAR:['#0085ca','#ffffff','Carolina Panthers'],
 GB:['#203731','#ffb612','Green Bay Packers']
};

function teamVars(code){
 if(CLUB_BADGE[code]){const [bg,ink]=CLUB_BADGE[code];return `--team:${bg};--team-ink:${ink}`;}
 const [bg,,ink]=teamPalette(code);
 return `--team:${bg};--team-ink:${ink}`;
}
function clubAccent(code){
 if(CLUB_BADGE[code])return CLUB_BADGE[code][0];
 return teamPalette(code)[0];
}
function logo(code,name){
 const label=name||CLUB_BADGE[code]?.[2]||code||'TM';
 const mono=(code||label.split(' ').map(x=>x[0]).slice(0,2).join('')).slice(0,3).toUpperCase();
 return `<span class="nfl-mark team-badge-lg" style="${teamVars(code)}" role="img" aria-label="${esc(label)}">${esc(mono)}</span>`;
}

// Missing values read as explicit text, never a dash, bar or skeleton.
const NS='<strong class="is-missing">Not supplied</strong>';

function lineupCheck(s,players,week,season){
 const slots=activeSlots(s);
 const starters=slots.map((slot,i)=>{
  const id=s.lineup[i],v=season?.live?.players?.[id]||{};
  return {slot,player:players.find(p=>p.id===id)||null,injury:v.injury||null,outForGame:!!v.outForGame};
 });
 const feedNote=season?.weekNotStated
  ?'Injury badges on your starters come from your screenshot. Playbook model is Not supplied.'
  :(season?.live?.retrievedAt?'Injury tags are Sleeper designations matched by exact player identity.':'Injury tags appear once the live Sleeper feed loads.');
 return lineupCheckHtml(lineupAlerts(starters,season?.weekNotStated?null:week),{starters,feedNote});
}

function pointsCell(v,isFictional=false){
 const out=v.outForGame?'<b class="nfl-out-status" aria-label="Out for game; zero percent time remaining">Out</b>':'';
 const hasActual=Number.isFinite(v.actual);
 const actualText=hasActual?(v.liveOverride?v.actual.toFixed(2):v.actual.toFixed(1)):null;
 const actualHtml=actualText!==null?`<strong>${actualText}</strong>`:NS;
 let sub='';
 if(Number.isFinite(v.projection)||out){
  sub=`<small title="${esc(projectionTitle(v))}">${Number.isFinite(v.projection)?v.projection.toFixed(2):''} ${out}<span>live proj</span></small>`;
 } else if(Number.isFinite(v.hostProjection)){
  sub=`<small class="nfl-host-proj" title="Host projection from your screenshot — not Playbook"><b>${v.hostProjection.toFixed(2)}</b> <span>${isFictional?'From your screenshot (practice trade)':'Host proj. (screenshot)'}</span></small>`;
 } else if(isFictional){
  sub=`<small class="nfl-host-proj"><span>Fictional · Not supplied</span></small>`;
 }
 return `<div class="nfl-points">${actualHtml}${sub}</div>`;
}

function portrait(p){
 const isDef=p.pos==='DEF'||p.pos==='DST';
 if(isDef){
  return `<span class="nfl-portrait nfl-portrait-def" style="${teamVars(p.team)}" aria-hidden="true">${esc(p.team||'DEF')}</span>`;
 }
 const initials=esc(p.name.split(' ').map(s=>s[0]).slice(0,2).join(''));
 const src=localPortraitUrl(p.id);
 return `<span class="nfl-portrait">${initials}${src?`<img src="${src}" alt="" loading="lazy" onerror="this.remove()">`:''}</span>`;
}

function gameStateHtml(v){
 if(!v?.gameText)return '';
 if(v.gameState==='in'){
  return `<span class="nfl-state is-live"><i class="nfl-live-pip" aria-hidden="true"></i>${esc(v.gameText)}</span>`;
 }
 if(v.gameState==='scheduled'){
  return `<span class="nfl-state is-scheduled">${esc(v.gameText)}</span>`;
 }
 return `<span class="nfl-state is-final">${esc(v.gameText)}</span>`;
}

function person(p,v={},isFictional=false){
 const injStatus=v?.injury?.status;
 const injBadge=injStatus?`<span class="tag q" title="${esc((v.injury.label||injStatus)+(v.injury.source?' · '+v.injury.source:''))}">${esc(String(injStatus).slice(0,1).toUpperCase())}</span>`:'';
 const stateTag=gameStateHtml(v);
 const statLine=v?.statLine?`<span class="nfl-statline${v.gameState==='scheduled'?' is-scheduled':''}">${esc(v.statLine)}</span>`:'';
 const subRight=stateTag||(isFictional?'<span class="nfl-opponent">Fictional opponent</span>':'');
 return `<button type="button" class="nfl-person" data-detail="${esc(p.id)}">${portrait(p)}<span class="nfl-person-copy"><span class="nfl-name-line"><strong>${esc(p.name)}</strong>${injBadge}</span><small class="nfl-meta-line"><span class="team-chip" style="${teamVars(p.team)}">${esc(p.team)}</span><span>${esc(posLabel(p.pos))}</span>${subRight}</small>${statLine}</span></button>`;
}

function source(season){
 const live=season?.live;
 if(season?.weekNotStated){
  return `<div class="nfl-projection-info"><p>Points, stat lines &amp; game states: <b>From your screenshot</b> <span aria-hidden="true">/</span> Second number: <b>Host proj. (screenshot)</b> (not Playbook) <span aria-hidden="true">/</span> Playbook model: <b>Not supplied</b> <span aria-hidden="true">/</span> Week not stated</p><details class="nfl-projection-details"><summary>About this 12-team PPR fixture</summary><p>Your 9 starters (QB, 2 RB, 2 WR, TE, FLEX, D/ST, K) come directly from your screenshot. Real zero (0.0 for Will Reichard) is preserved as 0.0; unplayed Chiefs D/ST stays Not supplied / Not played. Bench is Not supplied (no bench players were invented).</p><p>The other 11 league teams and your current matchup opponent are fictional teams built from the catalog with zero duplicate players, and their points are Not supplied. Lineup edits stay in this browser.</p></details></div>`;
 }
 const t=live?.retrievedAt,valid=typeof t==='string'&&Number.isFinite(Date.parse(t));
 const stamp=valid?new Date(t).toLocaleTimeString([], {hour:'numeric',minute:'2-digit'}):'Time unavailable';
 const midgame=Object.values(live?.players||{}).some(p=>p.baselineCapturedPregame===false);
 return `${live?.error||live?.stale?`<p class="nfl-feed-warning" role="status">${live.stale?'Source stale. ':''}${esc(live.error||'Refresh to check again.')}</p>`:''}<div class="nfl-projection-info"><p>Sleeper PPR reference <span aria-hidden="true">/</span> Updated ${valid?`<time datetime="${esc(t)}">${esc(stamp)}</time>`:esc(stamp)}${live?.stale?' / Stale':''}</p><details class="nfl-projection-details"><summary>How live projections work</summary><p>Current points + frozen baseline &times; regulation time remaining.</p><p>${midgame?'This baseline was first captured midgame; no pregame snapshot is available.':'The baseline stays fixed as the game clock runs.'} A player marked Out during this game has 0% time remaining, so their estimate equals current points. Final games use actual points.</p><p>“Not supplied” means the source has no value yet. Partial totals include only covered starters. Lineup edits stay in this browser.</p></details></div>`;
}

function displayTotal(season,side){
 const c=season?.live?.[side==='home'?'homeCoverage':'awayCoverage'];
 const v=side==='home'?season?.home:season?.away;
 const dp=season?.weekNotStated&&!Object.values(season?.live?.players||{}).some(p=>p.liveOverride)?1:2;
 return Number.isFinite(v)?v.toFixed(dp):c&&c.covered>0&&Number.isFinite(c.subtotal)?c.subtotal.toFixed(dp):'Not supplied';
}

function coverage(season,side){
 const c=season?.live?.[side==='home'?'homeCoverage':'awayCoverage'];
 if(!c)return 'Starter points';
 if(season?.weekNotStated){
  if(side==='away'){
   return c.covered>0
    ?`${c.covered} of ${c.required} · Partial (practice trade)`
    :`0 of ${c.required} · Not supplied`;
  }
  const scheduled=c.missing?(season.lineup||[]).filter(id=>season.live?.players?.[id]?.gameState==='scheduled').length:0;
  const unsupplied=Math.max(0,(c.missing||0)-scheduled);
  const parts=[scheduled?`${scheduled} scheduled`:'',unsupplied?`${unsupplied} not supplied`:''].filter(Boolean).join(' · ');
  return `${c.covered} of ${c.required} played${parts?` · ${parts}`:''}`;
 }
 return `${c.covered} of ${c.required} starters scored${c.missing&&c.covered?' · partial total':''}`;
}

function game(season){
 if(season?.weekNotStated)return '';
 const g=season?.live?.games?.find(g=>g.teams?.some(t=>t.team==='CAR'));
 return g?`<div class="nfl-game${g.state==='in'?' is-live':''}"><span class="nfl-live">${esc(g.detail||g.state)}</span>${g.teams.map(t=>`<span>${esc(t.team)} <b>${esc(t.score)}</b></span>`).join('')}<span>NFL score</span></div>`:'';
}

function score(season,id,index,side){
 if(!id)return {};
 const live=season?.live?.players?.[id];
 return {
  ...live,
  actual:live?.actual??(side==='home'&&season?.lineup?.[index]===id?season?.values?.[index]:null),
  projection:live?.projection
 };
}

function projectionTitle(v){
 if(v.outForGame)return 'OUT for game (live source): remaining player time is 0%; live projection equals current points.';
 return `Live estimate: actual points + frozen baseline (${Number.isFinite(v.baseline)?v.baseline.toFixed(2):'unavailable'}) x regulation remaining (${Number.isFinite(v.fractionRemaining)?(v.fractionRemaining*100).toFixed(1)+'%':'unavailable'}). ${v.baselineCapturedPregame?'Baseline captured before kickoff.':'Baseline first captured during game; no pregame capture available.'}`;
}

function projectedTotal(season,side){
 const c=season?.live?.[side==='home'?'homeProjection':'awayProjection'];
 return c&&c.covered>0?`Live projection ${points2(c.total??c.subtotal)}${c.missing?` · ${c.covered} of ${c.required} covered`:''}`:'Live projection unavailable';
}
const hasProjection=(season,side)=>!/unavailable$/.test(projectedTotal(season,side));

export function rosterLayout(s,players,week,season){
 const slots=activeSlots(s);
 const find=id=>players.find(p=>p.id===id);
 const starter=s.lineup.map(find);
 const bench=s.roster.filter(id=>!s.lineup.includes(id)).map(find).filter(Boolean);
 const row=(p,i,isBench=false)=>{
  if(!p)return '';
  const slot=isBench?'BN':slots[i];
  const v=score(season,p.id,i,'home');
  return `<div class="nfl-roster-row" data-position="${esc(slot)}" data-player-position="${esc(posLabel(p.pos))}">${isBench?'<span class="nfl-slot pos-tag">BN</span>':`<label class="nfl-slot-control"><span class="sr-only">Choose ${esc(slot)} player</span><span class="nfl-slot-caption pos-tag" aria-hidden="true">${esc(slot)}</span><select name="slot${i}" aria-label="Choose ${esc(slot)} player">${s.roster.map(find).filter(q=>q&&eligible(q,slot)).map(q=>`<option value="${esc(q.id)}" ${q.id===p.id?'selected label="'+esc(slot)+'"':''}>${esc(slot)} · ${esc(q.name)}</option>`).join('')}</select></label>`}${person(p,v,false)}${pointsCell(v,false)}${isBench?`<button type="button" class="nfl-row-action" data-sample="drop-review" data-player="${esc(p.id)}">Drop</button>`:`<button type="button" class="nfl-row-action" data-sample="swap" data-slot="${i}" aria-label="Swap ${esc(p.name)}">↔</button>`}</div>`;
 };
 const shotSummary=season?.weekNotStated&&starter.length===9?(()=>{
  const cov=season?.live?.homeCoverage;
  const host=season?.live?.homeHostProjection;
  const totalStr=displayTotal(season,'home');
  const hostStr=host&&(Number.isFinite(host.total)?host.total.toFixed(2):Number.isFinite(host.subtotal)?host.subtotal.toFixed(2):'Not supplied');
  return `<div class="nfl-lineup-summary" aria-label="Screenshot scoring summary"><div><span class="nfl-sum-k">From your screenshot · Week not stated</span><strong>${esc(totalStr)} pts</strong><small>${cov?esc(coverage(season,'home')):''}</small></div><div><span class="nfl-sum-k">Host proj. (screenshot)</span><strong>${esc(hostStr||'Not supplied')}</strong><small>Playbook model: Not supplied</small></div></div>`;
 })():'';
 const headingMeta=season?.weekNotStated
  ?'From your screenshot · Host proj. (screenshot) · 12-team PPR'
  :'Points · live proj. · PPR';
 const benchSummary=bench.length?(season?.weekNotStated&&s.benchSupplied===false?`${bench.length} practice bench`:`${bench.length} ${bench.length===1?'player':'players'}`):'Not supplied';
 const benchBody=bench.length
  ?`<div class="nfl-bench-rows">${bench.map((p,i)=>row(p,i,true)).join('')}</div>`
  :`<p class="pb-empty">Bench not supplied in your screenshot. No bench players were invented.</p>`;
 return `${teamStatCards(season,week)}${season?scoreboardHeader(s,season):''}${game(season)}${weekStrip(s,players,week,season)}${lineupCheck(s,players,week,season)}<section class="pb-panel nfl-starters" aria-labelledby="starters-title"><div class="nfl-section-title"><h3 id="starters-title">Starters</h3><span>${esc(headingMeta)}</span></div><form class="nfl-lineup-form" data-sample-form="lineup" data-starter-count="${starter.length}">${starter.map((p,i)=>row(p,i)).join('')}${shotSummary}<div class="nfl-lineup-save"><span>Pick a player in a slot to reorder. ↔ swaps eligible slots locally.</span><button class="button primary">Save lineup</button></div></form></section><details class="nfl-bench pb-panel"${bench.length===0?' open':''}><summary><h3>Bench</h3><span>${esc(benchSummary)}</span></summary>${benchBody}</details>${source(season)}`;
}

// Shared scoreboard header (Overview + Matchup + Team): both teams, totals, coverage and honest source rows.
function scoreboardHeader(s,season){
 const ownCode=s.team||season.teamCode||'YOU';
 const oppCode=s.opponentCode||season.opponentCode||(ownCode==='GB'?'CAR':'F4F');
 const oppFictional=Boolean(s.opponentFictional||season.opponentFictional);
 const team=(name,code,total,home)=>{
  const shown=Number.isFinite(total)?total.toFixed(season?.weekNotStated?1:2):displayTotal(season,home?'home':'away');
  const has=/\d/.test(shown);
  const awayCov=season?.live?.awayCoverage;
  const awayPracticePts=!home&&Boolean(season?.weekNotStated&&awayCov&&awayCov.covered>0&&has);
  const sub=home?(season?.weekNotStated?'You · From your screenshot':'You'):(oppFictional?'Fictional opponent':'Opponent');
  const scoreLabel=home
   ?(season?.weekNotStated?(has?'From your screenshot':'Points not supplied yet'):(Number.isFinite(total)?'Points':has?'Partial total':'Points not supplied yet'))
   :(awayPracticePts?'From your screenshot (practice trade)':oppFictional?'Fictional team · Not supplied':(Number.isFinite(total)?'Points':has?'Partial total':'Points not supplied yet'));
  return `<div class="nfl-match-team ${home?'home':'away'}" data-nfl-team="${esc(code)}" style="${teamVars(code)}"><div class="nfl-who">${logo(code,name)}<div><h2>${esc(name)}</h2><small>${esc(sub)}</small></div></div><strong ${home?'data-sample-total':''} class="nfl-score${has?'':' is-missing'}">${esc(shown)}</strong><span class="nfl-underline" aria-hidden="true"></span><small class="op-sb-label">${esc(scoreLabel)}</small></div>`;
 };
 const proj=side=>{const t=projectedTotal(season,side).replace(/^Live projection /,'');return t==='unavailable'?'Not supplied':t};
 const sbRow=(label,a,b)=>`<div class="op-sb-row"><dd>${esc(a)}</dd><dt>${esc(label)}</dt><dd>${esc(b)}</dd></div>`;
 const scoreboard=()=>{
  if(season?.weekNotStated){
   const hp=season.live?.homeHostProjection;
   const ahp=season.live?.awayHostProjection;
   const hostHome=hp&&hp.covered>0&&(Number.isFinite(hp.total)?hp.total.toFixed(2):Number.isFinite(hp.subtotal)?hp.subtotal.toFixed(2):null);
   const hostAway=ahp&&ahp.covered>0&&(Number.isFinite(ahp.total)?ahp.total.toFixed(2):Number.isFinite(ahp.subtotal)?ahp.subtotal.toFixed(2):null);
   return `<dl class="op-sb-rows">${sbRow('Starters (screenshot)',coverage(season,'home'),coverage(season,'away'))}${sbRow('Host proj. (screenshot)',hostHome||'Not supplied',hostAway||'Not supplied')}${sbRow('Playbook model','Not supplied','Not supplied')}<div class="op-sb-row op-sb-wide"><dt>Context</dt><dd>12-team PPR · Week not stated · Opponent is fictional · Win probability not supplied</dd></div></dl>`;
  }
  const none=!hasProjection(season,'home')&&!hasProjection(season,'away');
  return `<dl class="op-sb-rows">${sbRow('Starters scored',coverage(season,'home'),coverage(season,'away'))}${none?'':sbRow('Live projection',proj('home'),proj('away'))}<div class="op-sb-row op-sb-wide"><dt>Not shown</dt><dd>${none?'Live projections (none supplied yet) · ':''}Win probability (no win model connected)</dd></div></dl>`;
 };
 return `<section class="nfl-match-header op-scoreboard" aria-label="Scoreboard" style="--ta:${clubAccent(ownCode)};--tb2:${clubAccent(oppCode)}"><div class="pb-banner-drift" aria-hidden="true"></div><div class="pb-banner-beam" aria-hidden="true"></div>${team(s.teamName||'Your Team',ownCode,season.home,true)}<span class="nfl-vs">vs</span>${team(season.opponent,oppCode,season.away,false)}${scoreboard()}</section>`;
}

export function matchupLayout(s,players,week,season){
 const slots=activeSlots(s);
 const find=id=>players.find(p=>p.id===id);
 const right=season.opponentLineup||[];
 const oppFictional=Boolean(s.opponentFictional||season.opponentFictional);
 const cell=(id,i,side,slot)=>{
  const p=id?find(id):null;
  if(!p){
   return `<div class="nfl-duel-player ${side} empty"><div class="nfl-duel-empty-copy"><strong class="is-missing">Not supplied</strong><small>${side==='away'&&oppFictional?`Fictional opponent · ${esc(slot)} not in catalog`:'Empty slot'}</small></div></div>`;
  }
  const v=score(season,id,i,side);
  return `<div class="nfl-duel-player ${side}">${person(p,v,side==='away'&&oppFictional)}${pointsCell(v,side==='away'&&oppFictional)}</div>`;
 };
 const benchLeft=s.roster.filter(id=>!s.lineup.includes(id));
 const benchRight=s.other.filter(id=>!right.includes(id));
 const duelMeta=season?.weekNotStated
  ?'From your screenshot vs Fictional opponent · Week not stated · PPR'
  :'Points · live proj. · PPR';
 const benchMeta=(benchLeft.length||benchRight.length)?`${benchLeft.length} / ${benchRight.length} players`:'Not supplied';
 const benchBody=(benchLeft.length||benchRight.length)
  ?`<div class="nfl-duel">${Array.from({length:Math.max(benchLeft.length,benchRight.length)},(_,i)=>`<div class="nfl-duel-row">${cell(benchLeft[i],i,'home','BN')}<span class="nfl-duel-slot pos-tag" data-position="BN">BN</span>${cell(benchRight[i],i,'away','BN')}</div>`).join('')}</div>`
  :`<p class="pb-empty">Bench not supplied in your screenshot (fictional opponent bench is also not supplied).</p>`;
 return `${scoreboardHeader(s,season)}${game(season)}<section class="pb-panel"><div class="nfl-section-title"><h3>Starting lineup</h3><span>${esc(duelMeta)}</span></div><div class="nfl-duel">${slots.map((slot,i)=>`<div class="nfl-duel-row">${cell(s.lineup[i],i,'home',slot)}<span class="nfl-duel-slot pos-tag" data-position="${esc(slot)}">${esc(slot)}</span>${cell(right[i],i,'away',slot)}</div>`).join('')}</div></section><details class="nfl-bench pb-panel"${(!benchLeft.length&&!benchRight.length)?' open':''}><summary><h3>Bench comparison</h3><span>${esc(benchMeta)}</span></summary>${benchBody}</details>${source(season)}`;
}

// Overview: this week at a glance (scoreboard, summary, lineup check, next steps, league table, activity).
// The slot-by-slot duel stays on Matchup. Only supplied values are shown.
export function overviewLayout(s,players,week,season){
 const record=t=>t.played?`${t.wins}–${t.losses}${t.ties?'–'+t.ties:''}`:(t.fictional?'Fictional · Not supplied':'Not supplied');
 const table=(season.standings||[]).map((t,i)=>`<li><strong>${i+1}. ${esc(t.name)}</strong> <span>${esc(record(t))}${t.played&&Number.isFinite(t.pf)?` · ${t.pf.toFixed(1)} PF`:''}</span></li>`).join('');
 const moves=(s.moves||[]).slice(0,4);
 const claims=s.claims?.length||0,messages=s.messages?.length||0;
 const activity=[
  ...moves.map(m=>`<li><a href="#transactions">${esc(m)}</a></li>`),
  claims?`<li><a href="#transactions">${claims} pending sample claim${claims===1?'':'s'}</a></li>`:'',
  messages?`<li><a href="#leagues">${messages} message${messages===1?'':'s'} in the league notebook</a></li>`:'',
  s.picks?.length?`<li><a href="#draft">Practice draft: ${s.picks.length} pick${s.picks.length===1?'':'s'} made</a></li>`:''
 ].filter(Boolean).join('');
 const weekLabel=season?.weekNotStated?'Week not stated':`Week ${week}`;
 const tickerItems=[
  ...moves.map(m=>`<strong>Move</strong> ${esc(m)}`),
  ...(claims?[`<strong>Claims</strong> ${claims} pending sample claim${claims===1?'':'s'}`]:[]),
  ...(messages?[`<strong>Notebook</strong> ${messages} league message${messages===1?'':'s'}`]:[]),
  ...(s.picks?.length?[`<strong>Draft</strong> ${s.picks.length} practice pick${s.picks.length===1?'':'s'}`]:[]),
  `<strong>${esc(weekLabel)}</strong> ${esc(s.name||'12-Team PPR League')} · ${s.lineup.length} starters set`,
  ...(season?.weekNotStated?[`<strong>From your screenshot</strong> ${displayTotal(season,'home')} pts · 11 fictional league teams`]:(season.standings||[]).map((t,i)=>`<strong>#${i+1} ${esc(t.name)}</strong> ${esc(record(t))}`))
 ];
 const tickerGroup=tickerItems.map(it=>`<span class="pb-marquee-item">${it}</span>`).join('');
 const marquee=tickerItems.length?`<div class="pb-marquee-host" aria-label="League activity ticker"><div class="pb-marquee-track" style="--pb-marquee-dur:${Math.max(24,tickerItems.length*6)}s"><div class="pb-marquee-group">${tickerGroup}</div><div class="pb-marquee-group" aria-hidden="true">${tickerGroup}</div></div></div>`:'';
 const tableMeta=season?.weekNotStated?`${(season.teams||[]).length} teams (11 fictional) · Week not stated`:'Completed weeks only';
 return `${teamStatCards(season,week)}${scoreboardHeader(s,season)}${marquee}${game(season)}${weekStrip(s,players,week,season)}${lineupCheck(s,players,week,season)}<div class="overview-grid"><section class="pb-panel"><div class="nfl-section-title"><h3>League table</h3><span>${esc(tableMeta)}</span></div><ol class="overview-standings">${table||'<li>No standings yet.</li>'}</ol></section><section class="pb-panel"><div class="nfl-section-title"><h3>Recent activity</h3><span>This browser only</span></div>${activity?`<ul class="overview-activity">${activity}</ul>`:'<p class="source-note pb-empty">No moves, claims, messages or practice picks yet.</p>'}</section></div><nav class="nfl-shortcuts" aria-label="Next steps"><a href="#team">Set lineup</a><a href="#players">Find players</a><a href="#standings">League table</a><a href="#matchup">Full matchup →</a></nav>${source(season)}`;
}

// "This week" strip: 01 lineup check, 02 injury designations, 03 week/kickoff, 04 starters scored.
// Every cell shows only supplied values; anything missing says "Not supplied" and why.
function weekStrip(s,players,week,season){
 const slots=activeSlots(s);
 const starters=slots.map((slot,i)=>{const id=s.lineup[i];return {slot,player:players.find(p=>p.id===id)||null,v:season?.live?.players?.[id]||{}}});
 const filled=starters.filter(x=>x.player).length;
 const alerts=lineupAlerts(starters.map(x=>({slot:x.slot,player:x.player,injury:x.v.injury||null,outForGame:!!x.v.outForGame})),season?.weekNotStated?null:week);
 const hurt=starters.filter(x=>x.v.injury?.status);
 const c=season?.live?.homeCoverage;
 const cell=(n,k,body,sub)=>`<div><span class="k">${n} · ${k}</span><b>${body}</b><small>${sub}</small></div>`;
 const lineup=alerts.length?`<i class="dot warn" aria-hidden="true"></i>${alerts.length} lineup ${alerts.length===1?'issue':'issues'}`:`<i class="dot" aria-hidden="true"></i>All ${filled} slots filled`;

 if(season?.weekNotStated){
  const injury=hurt.length?`<span class="tag q">${esc(String(hurt[0].v.injury.status).slice(0,1).toUpperCase())}</span>${hurt.length} starter${hurt.length===1?'':'s'} listed`:'No designations';
  const injurySub=hurt.length?esc(hurt.map(x=>x.player?.name).filter(Boolean).slice(0,2).join(', '))+' · From your screenshot':'From your screenshot';
  const scheduled=starters.filter(x=>x.v.gameState==='scheduled');
  const liveNow=starters.filter(x=>x.v.gameState==='in');
  const scheduleBody='Week not stated';
  const scheduleSub=[liveNow.length?`${liveNow.length} live`:'',scheduled.length?`${scheduled.length} scheduled`:''].filter(Boolean).join(' · ')||'From your screenshot';
  const scored=c?`${c.covered} of ${c.required} played`:'<span class="is-missing">Not supplied</span>';
  const scoredSub=`${displayTotal(season,'home')} pts · From your screenshot`;
  const benchCount=s.roster.filter(id=>!s.lineup.includes(id)).length;
  const lineupSub=benchCount>0
   ?`${filled} starters · ${benchCount} practice bench`
   :(s.benchSupplied===false?`${filled} starters · Bench Not supplied`:`${filled} starters · 0 bench`);
  return `<section class="week-strip" aria-label="Lineup summary">${cell('01','Lineup',lineup,lineupSub)}${cell('02','Injury',injury,injurySub)}${cell('03','Week',scheduleBody,scheduleSub)}${cell('04','Scoring',scored,scoredSub)}</section>`;
 }

 const feed=!!season?.live?.retrievedAt;
 const g=season?.live?.games?.find(g=>g.teams?.some(t=>t.team===(s.team||'CAR'))),kick=g?.kickoff&&Number.isFinite(Date.parse(g.kickoff))?new Date(g.kickoff):null;
 const injury=!feed?'<span class="is-missing">Not supplied</span>':hurt.length?`<span class="tag q">${esc(String(hurt[0].v.injury.status).slice(0,1).toUpperCase())}</span>${hurt.length} starter${hurt.length===1?'':'s'} listed`:'No designations';
 const injurySub=!feed?'Injury feed not loaded':hurt.length?esc(hurt.map(x=>x.player?.name).filter(Boolean).slice(0,2).join(', '))+', Sleeper designation':'Sleeper designations';
 const kickoff=kick?esc(kick.toLocaleString([], {weekday:'short',hour:'numeric',minute:'2-digit'})):'<span class="is-missing">Not supplied</span>';
 const scored=c?`${c.covered} of ${c.required} starters scored`:'<span class="is-missing">Not supplied</span>';
 return `<section class="week-strip" aria-label="This week">${cell('01','Lineup',lineup,'Lineup check')}${cell('02','Injury',injury,injurySub)}${cell('03','Kickoff',kickoff,kick?'Reference schedule':'Reference schedule not loaded')}${cell('04','Scoring',scored,c?`Week ${week} live reference`:`Week ${week} scores not supplied`)}</section>`;
}
