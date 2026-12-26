import {leagueFormat,leagueLimits} from './league-format.mjs';
import {tool} from '@langchain/core/tools';
import {createCatalogIndex} from './catalog-index.mjs';
import {slots} from './league-workspace.mjs';
import {PPR} from './league-engine.mjs';

const fail=(status,message)=>{throw Object.assign(new Error(message),{status,safe:true});};
// Each tool closes over the authenticated user. No tool accepts an owner or league override.
export async function assistantTools(db,user,payload,snapshot){
 const positions=(await createCatalogIndex(db)).all();
 if(payload.playerIds!==undefined&&(!Array.isArray(payload.playerIds)||payload.playerIds.length>10||payload.playerIds.some(id=>typeof id!=='string'||id.length>80)))fail(400,'Invalid player selection');
 if(payload.week!==undefined&&!['string','number'].includes(typeof payload.week))fail(400,'Invalid week');
 const week=payload.week===undefined?Number(snapshot.week):Number(payload.week);
 if(!Number.isInteger(week)||week<1||week>18)fail(400,'Choose a week from 1 to 18');
 const catalog=await db.all('SELECT id,name,position,team FROM player_catalog');
 const player=id=>{const p=catalog.find(p=>p.id===id)||snapshot.players.find(p=>p.id===id);return {id,name:p?.name||id,position:p?.position||positions[id]||null,team:p?.team||null};};
 let context=null,activeSlots=slots;
 if(payload.leagueId){
  if(typeof payload.leagueId!=='string'||payload.leagueId.length>80)fail(400,'Invalid league');
  const league=await db.one('SELECT l.name,l.settings,m.faab FROM leagues l JOIN members m ON m.league_id=l.id WHERE l.id=? AND m.user_id=?', payload.leagueId,user.id);
  if(!league)fail(404,'League not found');
  const members=await db.all('SELECT user_id FROM members WHERE league_id=? ORDER BY user_id', payload.leagueId);
  const label=id=>{const i=members.findIndex(m=>m.user_id===id);return i<0?'Unknown team':`Team ${i+1}`;};
  const roster=(await db.all('SELECT player FROM ownership WHERE league_id=? AND user_id=? ORDER BY player', payload.leagueId,user.id)).map(p=>player(p.player));
  const savedLineup=(await db.all('SELECT player,slot FROM lineups WHERE league=? AND owner=? AND week=? ORDER BY slot', payload.leagueId,user.id,week)).map(p=>({...player(p.player),slot:p.slot}));
  const format=await leagueFormat(db.one,payload.leagueId);activeSlots=format.startingSlots;const lineup=savedLineup.filter(p=>Object.hasOwn(activeSlots,p.slot)),reserves=savedLineup.filter(p=>Object.hasOwn(format.reserveSlots,p.slot));
  const lock=(await db.one('SELECT locks_at FROM league_locks WHERE league=? AND week=?', payload.leagueId,week))?.locks_at;
  const season=await db.one('SELECT year,archived FROM seasons WHERE league=?', payload.leagueId);
  const match=await db.one('SELECT home,away,stage FROM matchups WHERE league=? AND week=? AND (home=? OR away=?)', payload.leagueId,week,user.id,user.id);
  context={name:league.name,team:label(user.id),week,season:season?.year??null,archived:!!season?.archived,scoring:{format:'PPR',weights:PPR},faabRemaining:league.faab,rosterLimit:leagueLimits({format}).rosterSize,roster,lineup,reserves,slots:activeSlots,scoringConfig:format.scoringConfig,emptySlots:Object.keys(activeSlots).filter(s=>!lineup.some(p=>p.slot===s)),lockAt:lock?new Date(lock).toISOString():null,lockState:!lock?'not_configured':lock<=Date.now()?'locked':'open',matchup:match?{home:label(match.home),away:label(match.away),stage:match.stage}:null,newsStatus:'not_connected',gameStatus:'not_connected',rosterSource:'Saved native league ownership and week-specific lineups; no external league sync.'};
 }
 const matching=(!context||context.week===Number(snapshot.week)&&context.season===Number(snapshot.season));
 const projection=p=>Number.isFinite(p?.[payload.source==='sleeper'?'sleeper':'playbook'])?p[payload.source==='sleeper'?'sleeper':'playbook']:null;
 const source={provider:payload.source==='sleeper'?'Sleeper scoring approximation':'Playbook',season:snapshot.season,week:snapshot.week,issuedAt:snapshot.issuedAt,archived:snapshot.archived!==false};
 const noArgs={type:'object',properties:{},additionalProperties:false};
 const make=(name,description,fn)=>tool(async()=>JSON.stringify(await fn()),{name,description,schema:noArgs});
 const contextTool=make('get_league_context','Read the signed-in member’s saved roster, starters, locks, scoring and matchup.',()=>context);
 const projectionTool=make('get_player_projections','Read at most ten supplied saved forecasts, preserving dates and missing values.',()=>({source,matchingLeagueWeek:matching,players:(()=>{const named=snapshot.players.filter(p=>payload.playerIds?.includes(p.id)||String(payload.question||'').toLowerCase().includes(p.name.toLowerCase()));return (named.length?named:snapshot.players).slice(0,10).map(p=>({...player(p.id),points:projection(p)}));})()}));
 const lineupTool=make('compare_eligible_lineups','Read saved starters and calculate eligible bench substitutions only when forecast season/week matches.',()=>{
  if(!context)return {available:false,reason:'Select a saved league.'};
  const covered=context.roster.filter(p=>projection(snapshot.players.find(x=>x.id===p.id))!==null);
  const missing=context.roster.filter(p=>!covered.some(x=>x.id===p.id)).map(p=>p.id);
  if(!matching)return {available:false,reason:'Forecast season/week does not match this league week.',source,contextWeek:week};
  const candidates=[];
  for(const starter of context.lineup){const old=projection(snapshot.players.find(p=>p.id===starter.id));if(old===null)continue;
   for(const bench of context.roster.filter(p=>!context.lineup.some(s=>s.id===p.id)&&!context.reserves.some(s=>s.id===p.id)&&activeSlots[starter.slot]?.includes(p.position))){const next=projection(snapshot.players.find(p=>p.id===bench.id));if(next!==null)candidates.push({slot:starter.slot,out:starter,in:bench,current:old,proposed:next,delta:Math.round((next-old)*100)/100});}
  }
  candidates.sort((a,b)=>b.delta-a.delta);
  return {available:true,source,missingPlayerIds:missing,swaps:candidates.slice(0,5),lockState:context.lockState,note:'Hypothetical single swaps, not a global optimum. No current injury availability. No lineup changes submitted.'};
 });
 const availableTool=make('get_available_players','Read native free-agent ownership availability, not external NFL availability or waiver claims.',async ()=>{
  if(!context)return null;
  const owned=new Set((await db.all('SELECT player FROM ownership WHERE league_id=?',payload.leagueId)).map(r=>r.player));
  return {scope:'native_league_only',players:[...new Set([...Object.keys(positions),...catalog.map(p=>p.id)])].filter(id=>!owned.has(id)).slice(0,50).map(player),note:'Limited loaded catalog. No pending bids or claim details are returned.'};
 });
 return {context,matching,source,tools:[contextTool,projectionTool,lineupTool,availableTool],contextTool,projectionTool,lineupTool,availableTool,player,projection};
}

export function comparisonCard(snapshot,payload,question){
 const chosen=payload.playerIds;
 if(chosen!==undefined&&(!Array.isArray(chosen)||chosen.length!==2||chosen.some(id=>typeof id!=='string')||new Set(chosen).size!==2))fail(400,'Choose two distinct covered players');
 const players=chosen?chosen.map(id=>snapshot.players.find(p=>p.id===id)):snapshot.players.filter(p=>question.toLowerCase().includes(p.name.toLowerCase())).slice(0,2);
 if(players.length!==2||players.some(p=>!p))return null;
 const source=payload.source==='sleeper'?'sleeper':'playbook',values=players.map(p=>Number.isFinite(p[source])?p[source]:null);
 return {title:'Player comparison',summary:values.every(v=>v!==null)?`${players[values[0]>=values[1]?0:1].name} leads by ${Math.abs(values[0]-values[1]).toFixed(2)} saved weekly points.`:'A selected forecast is unavailable.',metrics:players.map((p,i)=>({label:p.name,value:values[i]===null?'Unavailable':values[i].toFixed(2)+' pts'})),reasons:['Saved weekly forecasts; not current injury or game data.','Different positions may not be interchangeable in your lineup.'],source:{provider:source,season:snapshot.season,week:snapshot.week,issuedAt:snapshot.issuedAt,archived:snapshot.archived!==false},followUp:'Review player projections'};
}
