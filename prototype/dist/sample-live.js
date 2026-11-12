import {referenceForecast,forecastCoverage,injuryStatus} from './forecast-identity.js';
import {baselineKey,freezeBaselines,estimateFromClock,playerOutForGame} from './live-estimate.js';
const slots={QB:['QB'],RB1:['RB'],RB2:['RB'],WR1:['WR'],WR2:['WR'],TE:['TE'],FLEX:['RB','WR','TE']};
export function sampleLiveSeason(season,catalog,feed,week,error=null,baselines=null){
 if(!feed)return {...season,live:{players:{},games:[],source:'Sleeper PPR reference',error:error||'Loading live data',stale:false}};
 const identities=Array.isArray(feed.identities)?feed.identities:[];
 const players=catalog.map(p=>{const matches=identities.filter(i=>i.id===p.id&&i.team===p.team&&i.position===p.pos);return {...p,sleeperId:matches.length===1?matches[0].sleeperId:null}});
 const values={};
 // A retained snapshot may still be displayed with an explicit stale indicator.
 // Admission rules, exact IDs, context and ambiguity checks remain unchanged.
 const snapshot={...feed,stale:false};
 const frozen=baselines||freezeBaselines(feed);
 for(const p of players){
  const actual=referenceForecast(p,players,snapshot,2026,week,'actuals'),projection=referenceForecast(p,players,snapshot,2026,week);
  const games=Number(feed.week)===Number(week)?(feed.games||[]).filter(g=>g.teams?.some(t=>t.team===p.team)):[];
  const game=games.length===1?games[0]:null,baseline=game&&p.sleeperId?frozen[baselineKey(feed,game,p.sleeperId)]:null;
  const outForGame=playerOutForGame(p,feed,game,week),estimate=estimateFromClock(actual.points,baseline?.value,game,{outForGame});
  values[p.id]={actual:actual.points,projection:estimate.value,outForGame,injury:injuryStatus(p,players,snapshot,2026,week),baseline:baseline?.value??null,baselineCapturedPregame:baseline?.capturedPregame??null,baselineCapturedAt:baseline?.capturedAt??null,fractionRemaining:estimate.fraction,updatedAt:actual.issuedAt,actualReason:actual.reason,projectionReason:projection.reason};
 }
 const coverage=(ids,kind)=>forecastCoverage(ids.map((player,i)=>({slot:Object.keys(slots)[i],player})),slots,id=>{const value=values[id]?.[kind];return {points:Number.isFinite(value)?Number(value.toFixed(2)):null}});
 const homeCoverage=coverage(season.lineup,'actual'),awayCoverage=coverage(season.opponentLineup,'actual');
 const live={players:values,games:Number(feed.week)===Number(week)?feed.games||[]:[],source:'Sleeper PPR reference',retrievedAt:feed.retrievedAt||null,stale:!!feed.stale||!!error,error:error||feed.error||null,homeCoverage,awayCoverage,homeProjection:coverage(season.lineup,'projection'),awayProjection:coverage(season.opponentLineup,'projection'),season:feed.season,week:feed.week};
 return {...season,live,final:false,home:homeCoverage.total,away:awayCoverage.total,values:season.lineup.map(id=>values[id]?.actual??null)};
}
