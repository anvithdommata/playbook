export const baseSlots={QB:['QB'],RB1:['RB'],RB2:['RB'],WR1:['WR'],WR2:['WR'],TE:['TE'],FLEX:['RB','WR','TE']};
export const specialWeights={K:{fg0to39:3,fg40to49:4,fg50plus:5,extraPoints:1,missedFieldGoals:-1,missedExtraPoints:-1},DEF:{sacks:1,interceptions:2,fumbleRecoveries:2,touchdowns:6,safeties:2,blockedKicks:2}};
export function specialScore(stats,position){
 const weights=specialWeights[position],keys=[...Object.keys(weights),...(position==='DEF'?['pointsAllowed']:[])];
 if(!stats||typeof stats!=='object'||Array.isArray(stats)||Object.keys(stats).length!==keys.length||keys.some(k=>!Object.hasOwn(stats,k)||typeof stats[k]!=='number'||!Number.isInteger(stats[k])||stats[k]<0||stats[k]>1000))throw Error('Provide every position-specific numeric stat as a nonnegative integer, including explicit zeroes');
 const pa=stats.pointsAllowed;
 return Object.entries(weights).reduce((n,[k,w])=>n+stats[k]*w,0)+(position==='DEF'?(pa===0?10:pa<=6?7:pa<=13?4:pa<=20?1:pa<=27?0:pa<=34?-1:-4):0);
}

// All current formats count reserve players within the roster cap.
const rosterLimit=16;
export function leagueLimits(league){
 const settings=typeof league.settings==='string'?JSON.parse(league.settings):league.settings;
 const format=league.format;
 const extra=format?.reserveCountsTowardRosterLimit===false?format.config.irSlots:0;
 return {maxTeams:settings?.teams??12,rosterSize:(format?.rosterLimit??rosterLimit)+extra};
}

export async function leagueFormat(one,league){
 const config=JSON.parse((await one('SELECT config FROM league_formats WHERE league=?',league))?.config||'{"kicker":false,"defense":false,"irSlots":0}');
 const startingSlots={...baseSlots,...(config.kicker?{K:['K']}:{}),...(config.defense?{DEF:['DEF']}: {})};
 const reserveSlots=Object.fromEntries(Array.from({length:config.irSlots},(_,i)=>['IR'+(i+1),['QB','RB','WR','TE','K','DEF']]));
 return {config,startingSlots,reserveSlots,slots:{...startingSlots,...reserveSlots},rosterLimit,reserveCountsTowardRosterLimit:true,scoringConfig:{offense:'fixed-ppr-v1',kicker:config.kicker?specialWeights.K:null,defense:config.defense?{...specialWeights.DEF,pointsAllowedBands:[[0,10],[6,7],[13,4],[20,1],[27,0],[34,-1],[1000,-4]]}:null},reserveEligibility:'week-specific audited manager authorization; not official injury validation'};
}
