// Read-only website contract. Model feature construction stays in NFL Predictions.
export const INPUT_SCHEMA = 'playbook.prediction-inputs.v1';
export const REFERENCE_SCORING = 'sleeper:pts_ppr';
const time = value => typeof value === 'string' && /(Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
const team = value => ({WSH:'WAS',JAC:'JAX',LA:'LAR'}[value] || value);
const missing = reason => ({value:null,reason});
export async function readPredictionCatalog(db) {
 return await db.all(`SELECT c.id,c.name,c.position,c.team,i.sleeper AS "sleeperId",i.gsis AS "gsisId",i.espn AS "espnId",i.status,i.injury,i.as_of AS "rosterAsOf",v.provider,v.version,v.as_of AS "sourceAsOf" FROM player_catalog c LEFT JOIN player_identity i ON i.player=c.id LEFT JOIN catalog_versions v ON v.id=c.source ORDER BY c.id`);
}
// Accepts the normalized /api/football result; never fetches and never admits actuals/news as features.
export function buildPredictionInputs({catalog,feed=null,season,week,asOf,cutoff,scoring=REFERENCE_SCORING}) {
 if (!Number.isInteger(season)||season<2000||season>2100||!Number.isInteger(week)||week<1||week>18) throw Error('Regular-season year/week required');
 if (!Number.isFinite(time(asOf))||!Number.isFinite(time(cutoff))||time(cutoff)>time(asOf)) throw Error('Explicit UTC/offset asOf and cutoff <= asOf required');
 if (scoring!==REFERENCE_SCORING) throw Error('Unsupported scoring: provider pts_ppr only; exact league/model scoring equivalence unverified');
 const ids=new Set();
 for(const p of catalog){if(!p.id||ids.has(p.id))throw Error('Duplicate/missing catalog ID');ids.add(p.id)}
 const duplicate = key => {const counts=new Map();for(const p of catalog)if(p[key])counts.set(String(p[key]),(counts.get(String(p[key]))||0)+1);return new Set([...counts].filter(([,n])=>n>1).map(([id])=>id))};
 const collisions={sleeperId:duplicate('sleeperId'),gsisId:duplicate('gsisId'),espnId:duplicate('espnId')};
 const feedReason=!feed?'FEED_UNAVAILABLE':Number(feed.season)!==season||Number(feed.week)!==week?'FEED_SEASON_WEEK_MISMATCH':feed.stale?'FEED_STALE':!Number.isFinite(time(feed.retrievedAt))||time(feed.retrievedAt)>time(cutoff)?'FEED_NOT_AVAILABLE_AT_CUTOFF':null;
 const players=catalog.map(p=>{
  const reasons=[];
  const rosterReason=!Number.isFinite(time(p.rosterAsOf))?'ROSTER_TIMESTAMP_UNKNOWN':time(p.rosterAsOf)>time(cutoff)?'ROSTER_AFTER_CUTOFF':null;
  if(rosterReason)reasons.push(rosterReason);
  const identityConflict=Object.keys(collisions).some(k=>p[k]&&collisions[k].has(String(p[k])));
  if(identityConflict)reasons.push('IDENTITY_AMBIGUOUS');
  if(!p.gsisId)reasons.push('GSIS_MISSING');
  const games=feedReason||rosterReason?[]:(feed.games||[]).filter(g=>g.teams?.some(t=>team(t.team)===team(p.team)));
  let game=null, gameReason=feedReason||rosterReason;
  if(!gameReason){if(games.length!==1)gameReason=games.length?'GAME_AMBIGUOUS':'NO_GAME_OR_BYE_UNVERIFIED';else{const g=games[0];if(!Number.isFinite(time(g.kickoff))||time(g.kickoff)<=time(cutoff)||g.completed||g.state!=='pre')gameReason='GAME_NOT_PREGAME_AT_CUTOFF';else{const opponent=g.teams.filter(t=>team(t.team)!==team(p.team));if(opponent.length!==1)gameReason='OPPONENT_AMBIGUOUS';else game={id:g.id,kickoff:g.kickoff,opponent:team(opponent[0].team)};}}}
  if(gameReason)reasons.push(gameReason);
  let reference=missing(feedReason||rosterReason||gameReason||(identityConflict?'IDENTITY_AMBIGUOUS':null)||'PROVIDER_PROJECTION_MISSING');
  if(game&&!identityConflict&&p.sleeperId){
   const matches=(feed.projections||[]).filter(r=>String(r.id)===String(p.sleeperId));
   if(matches.length>1)reference=missing('PROVIDER_ID_AMBIGUOUS');
   else if(matches.length===1){const r=matches[0];const reason=Number(r.season)!==season||Number(r.week)!==week?'PROVIDER_SEASON_WEEK_MISMATCH':team(r.team)!==team(p.team)||team(r.opponent)!==game.opponent||r.position!==(p.position==='FB'?'RB':p.position)?'PROVIDER_CONTEXT_CONFLICT':!Number.isFinite(time(r.updatedAt))?'PROVIDER_TIMESTAMP_UNKNOWN':time(r.updatedAt)>time(cutoff)?'PROVIDER_AFTER_CUTOFF':typeof r.points!=='number'||!Number.isFinite(r.points)?'PROVIDER_POINTS_MISSING':null;
    reference=reason?missing(reason):{value:r.points,reason:null,provider:'Sleeper reference',version:'normalized-football-feed:pts_ppr',scoring,issuedAt:r.updatedAt,retrievedAt:feed.retrievedAt};
   }
  }
  if(reference.reason)reasons.push(reference.reason);
  reasons.push('MODEL_FEATURES_NOT_CONNECTED','GAME_ACTIVE_UNVERIFIED','COLD_START_TRANSFER_STRATEGY_UNVERIFIED');
  return {id:p.id,name:p.name,position:p.position,team:p.team,identity:{sleeper:p.sleeperId||null,gsis:p.gsisId||null,espn:p.espnId||null},roster:{status:rosterReason?null:p.status||null,injury:rosterReason?null:p.injury||null,asOf:p.rosterAsOf||null,reason:rosterReason,provider:p.provider||null,version:p.version||null,contractVerified:false,gameActive:null},game:game?{value:game,reason:null}:missing(gameReason),referenceProjection:reference,playbookProjection:missing('CURRENT_MODEL_OUTPUT_NOT_CONNECTED'),metrics:{historicalFeatures:missing('MODEL_FEATURES_NOT_CONNECTED'),rawProviderStats:missing('NORMALIZED_FEED_OMITS_RAW_STATS')},readiness:{modelReady:false,referenceReady:reference.reason===null,reasons:[...new Set(reasons)]}};
 });
 return {schema:INPUT_SCHEMA,season,week,seasonType:'REG',asOf,cutoff,scoring,scoringEquivalenceVerified:false,catalogScope:'Team-assigned offensive directory; includes inactive/IR/practice squad; independent signed-contract verification unavailable',players,summary:{catalogRows:players.length,referenceReady:players.filter(p=>p.readiness.referenceReady).length,modelReady:0}};
}
