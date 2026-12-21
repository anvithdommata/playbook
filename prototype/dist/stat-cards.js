// Stat cards (behaviour after EasyUI "Stat Card", MIT; original vanilla implementation).
// Shows only values present in the supplied season object, as cards. Missing values are never shown as
// zero or an estimate: they collapse into one plain note that says what is missing and why. Win probability
// has no source in this app, so it is always listed in that note.
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const finite=Number.isFinite;

export function sparkline(values,label){
 const pts=values.map((v,i)=>[i,v]).filter(([,v])=>finite(v));
 if(pts.length<2)return '';
 const w=96,h=28,xs=values.length-1||1,lo=Math.min(...pts.map(p=>p[1])),hi=Math.max(...pts.map(p=>p[1])),span=hi-lo||1;
 const d=pts.map(([i,v],k)=>`${k?'L':'M'}${(i/xs*w).toFixed(1)} ${(h-2-(v-lo)/span*(h-4)).toFixed(1)}`).join(' ');
 return `<svg class="op-spark" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}

function card({label,value,decimals=0,display,note,delta,deltaLabel,spark}){
 const has=finite(value);
 const shown=has?value.toFixed(decimals):(display??'Unavailable');
 const pill=finite(delta)?`<span class="op-delta ${delta>0?'up':delta<0?'down':''}" title="${esc(deltaLabel||'')}">${delta>0?'▲':delta<0?'▼':'■'} ${Math.abs(delta).toFixed(decimals)}</span>`:'';
 return `<article class="op-stat${has||display?'':' is-empty'}"><span class="op-stat-label">${esc(label)}</span><strong ${has?`data-countup="${value}" data-decimals="${decimals}"`:''}>${esc(shown)}</strong><div class="op-stat-foot">${pill}<small>${esc(note||'')}</small>${spark||''}</div></article>`;
}

function missingNote(missing,allMissing){
 if(!missing.length)return '';
 const list=missing.map(m=>`${m.label} (${m.reason})`).join(', ');
 return `<p class="op-stats-note source-note" role="note">${allMissing?'Not available yet':'Also not available'}: ${esc(list)}.</p>`;
}

/** Points, record, rank and win probability for the sample team (season.teams[0]). */
export function teamStatCards(season,week){
 if(!season)return '';
 if(season.weekNotStated){
  const cov=season.live?.homeCoverage;
  const awayCov=season.live?.awayCoverage;
  const hostCov=season.live?.homeHostProjection;
  const pts=finite(season.home)?season.home:(cov&&cov.covered>0&&finite(cov.subtotal)?cov.subtotal:null);
  const hostTotal=hostCov&&hostCov.covered>0?(finite(hostCov.total)?hostCov.total:hostCov.subtotal):null;
  const cards=[],missing=[];
  if(finite(pts)){
   const scheduled=cov?.missing?(season.lineup||[]).filter(id=>season.live?.players?.[id]?.gameState==='scheduled').length:0;
   const unsupplied=Math.max(0,(cov?.missing||0)-scheduled);
   const missingParts=[scheduled?`${scheduled} scheduled`:'',unsupplied?`${unsupplied} not supplied`:''].filter(Boolean).join(' · ');
   const playedNote=cov?`${cov.covered} of ${cov.required} played${missingParts?` · ${missingParts}`:''} · Week not stated`:'Week not stated';
   cards.push(card({label:'Points · From your screenshot',value:pts,decimals:1,note:playedNote}));
  } else {
   missing.push({label:'Points',reason:'no starter points supplied yet'});
  }
  if(finite(hostTotal)){
   cards.push(card({label:'Host proj. (screenshot)',value:hostTotal,decimals:2,note:`Not Playbook · ${hostCov.covered}/${hostCov.required} starters`}));
  }
  if(awayCov&&awayCov.covered>0&&finite(awayCov.subtotal)){
   cards.push(card({label:'Opponent · Practice trade',value:awayCov.subtotal,decimals:1,note:`${awayCov.covered} of ${awayCov.required} · From your screenshot`}));
  } else {
   missing.push({label:'Opponent points',reason:'fictional team, not supplied'});
  }
  missing.push({label:'Playbook model',reason:'not supplied'});
  missing.push({label:'Record & rank',reason:'week not stated; no completed games'});
  missing.push({label:'Win probability',reason:'no win model connected'});
  return `<section class="op-stats${cards.length?'':' is-empty'}" aria-label="Team summary">${cards.join('')}${missingNote(missing,!cards.length)}</section>`;
 }
 const me=season.teams?.[0];
 const weeks=(season.weeks||[]).filter(w=>w.week<=week);
 const scores=weeks.map(w=>w.score);
 const current=weeks.find(w=>w.week===week);
 const prev=weeks.find(w=>w.week===week-1);
 const pts=finite(current?.score)?current.score:finite(season.home)?season.home:null;
 const delta=finite(pts)&&finite(prev?.score)?pts-prev.score:null;
 const played=me?.played||0;
 const rank=played?season.standings.findIndex(t=>t===me||t.name===me.name)+1:null;
 const scored=scores.filter(finite).length;
 const cards=[],missing=[];
 if(finite(pts))cards.push(card({label:`Week ${week} points`,value:pts,decimals:2,note:'PPR starters',delta,deltaLabel:`Change from week ${week-1}`,spark:sparkline(scores,`Weekly points, ${scored} of ${scores.length} weeks scored`)}));
 else missing.push({label:`Week ${week} points`,reason:'no starter points supplied yet'});
 if(played)cards.push(card({label:'Record',value:null,display:`${me.wins}–${me.losses}${me.ties?'–'+me.ties:''}`,note:`${played} completed games`}));
 else missing.push({label:'Record',reason:`no completed games${season.incomplete?`, ${season.incomplete} incomplete`:''}`});
 if(rank)cards.push(card({label:'League rank',value:rank,note:`of ${season.standings.length} teams`}));
 else missing.push({label:'League rank',reason:'needs a completed game'});
 missing.push({label:'Win probability',reason:'no win model connected'});
 return `<section class="op-stats${cards.length?'':' is-empty'}" aria-label="Team summary">${cards.join('')}${missingNote(missing,!cards.length)}</section>`;
}

/** Honest roll-up: NEVER counts up from 0 on first mount; values render at their final figure immediately.
 *  Live/subsequent value changes are rolled and flashed by workspace-motion.ts. */
export function runCountUps(root=document){
 for(const el of root.querySelectorAll?.('[data-countup]:not([data-counted])')||[]){
  el.dataset.counted='1';
  const to=Number(el.dataset.countup),dp=Number(el.dataset.decimals||0);
  if(finite(to))el.textContent=to.toFixed(dp);
 }
}
