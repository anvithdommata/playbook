export const BASELINES_KEY='pb-live-projection-baselines-v1';
export const baselineKey=(feed,game,id)=>`${feed.season}:${feed.week}:${game.id}:${id}`;
export function freezeBaselines(feed,previous={}){
 const result={...previous};if(feed.stale)return result;
 const rows=feed.projections||[],counts=new Map();for(const p of rows)counts.set(String(p.id),(counts.get(String(p.id))||0)+1);
 for(const p of rows){
  if(counts.get(String(p.id))!==1||!Number.isFinite(p.points)||Number(p.season)!==Number(feed.season)||Number(p.week)!==Number(feed.week))continue;
  const games=(feed.games||[]).filter(g=>g.teams?.some(t=>t.team===p.team));if(games.length!==1)continue;
  const game=games[0],key=baselineKey(feed,game,p.id);if(result[key])continue;
  result[key]={value:p.points,capturedAt:feed.retrievedAt,gameId:game.id,capturedPregame:game.state==='pre'&&Date.parse(feed.retrievedAt)<Date.parse(game.kickoff)};
 }
 return result;
}
export function playerOutForGame(player,feed,game,week){
 if(game?.state!=='in'||Number(feed?.week)!==Number(week)||!player?.sleeperId)return false;
 const rows=(feed.actuals||[]).filter(r=>String(r.id)===String(player.sleeperId));if(rows.length!==1)return false;
 const row=rows[0],time=value=>typeof value==='number'?value:Date.parse(value);
 return row.team===player.team&&row.position===player.pos&&Number(row.week)===Number(week)&&Number(row.season)===Number(feed.season)
  &&/^out(?: for (?:the )?game)?$/i.test(String(row.injury||'').trim())
  &&Number.isFinite(row.points)&&time(row.updatedAt)>=Date.parse(game.kickoff)&&time(row.updatedAt)<=Date.parse(feed.retrievedAt)+300000;
}
export function estimateFromClock(actual,baseline,game,{outForGame=false}={}){
 let fraction=null;
 if(outForGame&&game?.state==='in')fraction=0;
 else if(game?.completed||game?.state==='post')fraction=0;
 else if(game?.state==='pre')fraction=1;
 else if(game?.state==='in'){
  if(game.period>4)fraction=0;
  else if(/halftime/i.test(game.detail||''))fraction=.5;
  else if(Number.isInteger(game.period)&&game.period>=1&&game.period<=4){
   const m=/^(\d{1,2}):(\d{2})$/.exec(game.clock||'');
   if(m&&Number(m[1])<=15&&Number(m[2])<60&&(Number(m[1])<15||Number(m[2])===0))fraction=((4-game.period)*900+Number(m[1])*60+Number(m[2]))/3600;
  }
 }
 const value=game?.state==='pre'?(Number.isFinite(baseline)?baseline:null):fraction===0?(Number.isFinite(actual)?actual:null):Number.isFinite(actual)&&Number.isFinite(baseline)&&fraction!==null?actual+baseline*fraction:null;
 return {value,fraction};
}
