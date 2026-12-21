// Lineup check for My Team: flags empty starting slots, starters on bye, starters ruled out
// of a live game, and Sleeper injury designations. It only reports facts already in the page
// data. It never suggests a replacement or estimates points.
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SEVERE=/^(out|o|ir|injured reserve|pup|suspended|sus|nfi|cov)/i;
const DOUBT=/^(doubtful|d)$/i;
const Q=/^(questionable|q)$/i;

/** starters: [{slot, player:{name,bye?}|null, injury?:{status}|null, outForGame?:bool}] */
export function lineupAlerts(starters,week){
 const alerts=[];
 for(const {slot,player,injury,outForGame} of starters){
  if(!player){alerts.push({level:'bad',slot,text:`${slot} slot is empty`});continue}
  const name=player.name;
  if(Number.isInteger(player.bye)&&player.bye===Number(week)){alerts.push({level:'bad',slot,text:`${name} is on bye in week ${week}`});continue}
  if(outForGame){alerts.push({level:'bad',slot,text:`${name} is out for this game (live source)`});continue}
  const s=injury?.status;
  if(!s)continue;
  const src=injury?.source||'Sleeper';
  if(SEVERE.test(s))alerts.push({level:'bad',slot,text:`${name} is listed ${s}`,source:src});
  else if(DOUBT.test(s))alerts.push({level:'warn',slot,text:`${name} is listed doubtful`,source:src});
  else if(Q.test(s))alerts.push({level:'info',slot,text:`${name} is listed questionable`,source:src});
  else alerts.push({level:'info',slot,text:`${name}: ${s}`,source:src});
 }
 const order={bad:0,warn:1,info:2};
 return alerts.sort((a,b)=>order[a.level]-order[b.level]);
}

/** feedNote explains coverage, e.g. that injury tags need a matching live week. */
export function lineupCheckHtml(alerts,{starters,feedNote=''}={}){
 const filled=starters.filter(s=>s.player).length,total=starters.length;
 if(!alerts.length)return `<section class="pb-lineup-check is-clear" aria-label="Lineup check"><span class="pb-lc-dot" aria-hidden="true"></span><div><strong>Lineup check</strong><p>All ${total} starting slots are filled. No bye weeks or reported injuries among your starters.${feedNote?' '+esc(feedNote):''}</p></div></section>`;
 const bad=alerts.filter(a=>a.level==='bad').length;
 return `<section class="pb-lineup-check${bad?' is-bad':' is-warn'}" aria-label="Lineup check"><span class="pb-lc-dot" aria-hidden="true"></span><div><strong>Lineup check · ${alerts.length} ${alerts.length===1?'issue':'issues'}</strong><ul>${alerts.map(a=>`<li data-level="${a.level}"><span class="pb-lc-slot">${esc(a.slot)}</span>${esc(a.text)}${a.source?` <small>${esc(a.source)}</small>`:''}</li>`).join('')}</ul><p class="source-note">${filled}/${total} slots filled.${feedNote?' '+esc(feedNote):''}</p></div></section>`;
}
