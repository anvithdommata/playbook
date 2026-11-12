// Stat cards (behaviour after EasyUI "Stat Card", MIT; original vanilla implementation).
// Shows only values present in the supplied season object. Missing values render as
// "Unavailable" / "—" and never as zero or an estimate. Win probability has no source
// in this app, so it is always reported as unavailable.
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

/** Points, record, rank and win probability for the sample team (season.teams[0]). */
export function teamStatCards(season,week){
 if(!season)return '';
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
 return `<section class="op-stats" aria-label="Team summary">${[
  card({label:`Week ${week} points`,value:pts,decimals:2,note:finite(pts)?'PPR starters':'No supplied starter points',delta,deltaLabel:`Change from week ${week-1}`,spark:sparkline(scores,`Weekly points, ${scored} of ${scores.length} weeks scored`)}),
  card({label:'Record',value:null,display:played?`${me.wins}–${me.losses}${me.ties?'–'+me.ties:''}`:'—',note:played?`${played} completed games`:`No completed games${season.incomplete?` · ${season.incomplete} incomplete`:''}`}),
  card({label:'League rank',value:rank,note:rank?`of ${season.standings.length} teams`:'Needs a completed game'}),
  card({label:'Win probability',value:null,note:'No win model connected'})
 ].join('')}</section>`;
}

/** Count-up for [data-countup] values; respects reduced motion. */
export function runCountUps(root=document){
 const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
 for(const el of root.querySelectorAll('[data-countup]:not([data-counted])')){
  el.dataset.counted='1';const to=Number(el.dataset.countup),dp=Number(el.dataset.decimals||0);
  if(reduce||!finite(to))continue;
  const t0=performance.now(),dur=700;
  const step=t=>{const k=Math.min(1,(t-t0)/dur),e=1-Math.pow(1-k,3);el.textContent=(to*e).toFixed(dp);if(k<1)requestAnimationFrame(step);else el.textContent=to.toFixed(dp)};
  requestAnimationFrame(step);
 }
}
