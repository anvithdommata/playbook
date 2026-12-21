import {referenceForecast,forecastCoverage,injuryStatus} from './forecast-identity.js';
import {baselineKey,freezeBaselines,estimateFromClock,playerOutForGame} from './live-estimate.js';

const defaultSlots={QB:['QB'],RB1:['RB'],RB2:['RB'],WR1:['WR'],WR2:['WR'],TE:['TE'],FLEX:['RB','WR','TE']};

function round2(n){return Number.isFinite(n)?Math.round(n*100)/100:null;}
function round1(n){return Number.isFinite(n)?Math.round(n*10)/10:null;}

export function sampleLiveSeason(season,catalog,feed,week,error=null,baselines=null){
 const slots=season?.slots||defaultSlots;
 const slotKeys=Object.keys(slots);
 const shotMap=season?.screenshotPlayers||null;
 const values={};

 // Seed screenshot values (only for the user's screenshot starters; fictional opponents remain null / Not supplied).
 if(shotMap){
  for(const [id,snap] of Object.entries(shotMap)){
   values[id]={
    actual:Number.isFinite(snap.actual)?snap.actual:null,
    projection:null,
    hostProjection:Number.isFinite(snap.hostProjection)?snap.hostProjection:null,
    playbookProjection:null,
    gameState:snap.gameState||null,
    gameText:snap.gameText||null,
    statLine:snap.statLine||null,
    outForGame:false,
    injury:snap.injury||null,
    baseline:null,
    baselineCapturedPregame:null,
    baselineCapturedAt:null,
    fractionRemaining:null,
    updatedAt:null,
    actualReason:Number.isFinite(snap.actual)?null:'Not played yet (scheduled)',
    projectionReason:'Not supplied',
    source:snap.source||'From your screenshot',
    liveOverride:false
   };
  }
 }

 const hasFeed=Boolean(feed);
 if(hasFeed){
  const identities=Array.isArray(feed.identities)?feed.identities:[];
  const players=catalog.map(p=>{
   const matches=identities.filter(i=>i.id===p.id&&i.team===p.team&&i.position===p.pos);
   return {...p,sleeperId:matches.length===1?matches[0].sleeperId:null};
  });
  // A retained snapshot may still be displayed with an explicit stale indicator.
  // Admission rules, exact IDs, context and ambiguity checks remain unchanged.
  const snapshot={...feed,stale:false};
  const frozen=baselines||freezeBaselines(feed);
  for(const p of players){
   const actual=referenceForecast(p,players,snapshot,2026,week,'actuals');
   const projection=referenceForecast(p,players,snapshot,2026,week);
   const games=Number(feed.week)===Number(week)?(feed.games||[]).filter(g=>g.teams?.some(t=>t.team===p.team)):[];
   const game=games.length===1?games[0]:null;
   const baseline=game&&p.sleeperId?frozen[baselineKey(feed,game,p.sleeperId)]:null;
   const outForGame=playerOutForGame(p,feed,game,week);
   const estimate=estimateFromClock(actual.points,baseline?.value,game,{outForGame});
   const feedInjury=injuryStatus(p,players,snapshot,2026,week);
   const existing=values[p.id];
   const hasLiveRow=Number.isFinite(actual.points)||Number.isFinite(estimate.value)||outForGame||Boolean(feedInjury);
   if(existing&&!hasLiveRow)continue;
   values[p.id]={
    ...(existing||{}),
    actual:Number.isFinite(actual.points)?actual.points:(existing?existing.actual:null),
    projection:Number.isFinite(estimate.value)?estimate.value:null,
    outForGame,
    injury:feedInjury||(existing?existing.injury:null),
    baseline:baseline?.value??null,
    baselineCapturedPregame:baseline?.capturedPregame??null,
    baselineCapturedAt:baseline?.capturedAt??null,
    fractionRemaining:estimate.fraction,
    updatedAt:actual.issuedAt,
    actualReason:actual.reason,
    projectionReason:projection.reason,
    source:hasLiveRow?'Sleeper PPR reference':(existing?.source||'Sleeper PPR reference'),
    liveOverride:hasLiveRow
   };
  }
 }

 const coverage=(ids,kind,decimals=2)=>{
  const c=forecastCoverage((ids||[]).map((player,i)=>({slot:slotKeys[i],player})),slots,id=>{
   if(!id)return {points:null};
   const value=values[id]?.[kind];
   return {points:Number.isFinite(value)?Number(value.toFixed(decimals)):null};
  });
  return {
   ...c,
   total:decimals===1?round1(c.total):round2(c.total),
   subtotal:decimals===1?round1(c.subtotal):round2(c.subtotal)
  };
 };

 const homeCoverage=coverage(season.lineup,'actual',shotMap?1:2);
 const awayCoverage=coverage(season.opponentLineup,'actual',shotMap?1:2);
 const homeHostProjection=shotMap?coverage(season.lineup,'hostProjection',2):null;
 const awayHostProjection=shotMap?coverage(season.opponentLineup,'hostProjection',2):null;

 if(!hasFeed&&!shotMap){
  return {...season,live:{players:{},games:[],source:'Sleeper PPR reference',error:error||'Loading live data',stale:false}};
 }

 const live={
  players:values,
  games:hasFeed&&Number(feed.week)===Number(week)?feed.games||[]:[],
  source:shotMap?'From your screenshot':'Sleeper PPR reference',
  retrievedAt:feed?.retrievedAt||null,
  stale:Boolean(feed?.stale||(hasFeed&&error)),
  error:shotMap?null:(error||feed?.error||null),
  homeCoverage,
  awayCoverage,
  homeHostProjection,
  awayHostProjection,
  homeProjection:coverage(season.lineup,'projection',2),
  awayProjection:coverage(season.opponentLineup,'projection',2),
  season:feed?.season||null,
  week:season.weekNotStated?null:(feed?.week??null)
 };
 return {
  ...season,
  live,
  final:false,
  home:homeCoverage.total,
  away:awayCoverage.total,
  values:(season.lineup||[]).map(id=>id?(values[id]?.actual??null):null)
 };
}
