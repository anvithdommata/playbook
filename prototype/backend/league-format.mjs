export const baseSlots={QB:['QB'],RB1:['RB'],RB2:['RB'],WR1:['WR'],WR2:['WR'],TE:['TE'],FLEX:['RB','WR','TE']};
export const specialWeights={K:{fg0to39:3,fg40to49:4,fg50plus:5,extraPoints:1,missedFieldGoals:-1,missedExtraPoints:-1},DEF:{sacks:1,interceptions:2,fumbleRecoveries:2,touchdowns:6,safeties:2,blockedKicks:2}};
const specialEntries={K:Object.entries(specialWeights.K),DEF:Object.entries(specialWeights.DEF)};
const specialKeys={K:Object.keys(specialWeights.K),DEF:[...Object.keys(specialWeights.DEF),'pointsAllowed']};
export function specialScore(stats,position){
 const entries=specialEntries[position],keys=specialKeys[position];
 if(!stats||typeof stats!=='object'||Array.isArray(stats)||Object.keys(stats).length!==keys.length)throw Error('Provide every position-specific numeric stat as a nonnegative integer, including explicit zeroes');
 for(let i=0;i<keys.length;i++){
  const k=keys[i];
  if(!Object.hasOwn(stats,k)||typeof stats[k]!=='number'||!Number.isInteger(stats[k])||stats[k]<0||stats[k]>1000)throw Error('Provide every position-specific numeric stat as a nonnegative integer, including explicit zeroes');
 }
 let total=0;
 for(let i=0;i<entries.length;i++)total+=stats[entries[i][0]]*entries[i][1];
 const pa=stats.pointsAllowed;
 return total+(position==='DEF'?(pa===0?10:pa<=6?7:pa<=13?4:pa<=20?1:pa<=27?0:pa<=34?-1:-4):0);
}

// All current formats count reserve players within the roster cap.
const rosterLimit=16;
export function leagueLimits(league){
 const settings=typeof league.settings==='string'?JSON.parse(league.settings):league.settings;
 const format=league.format;
 const extra=format?.reserveCountsTowardRosterLimit===false?format.config.irSlots:0;
 return {maxTeams:settings?.teams??12,rosterSize:(format?.rosterLimit??rosterLimit)+extra};
}

function buildFormat(config){
 const startingSlots={...baseSlots,...(config.kicker?{K:['K']}:{}),...(config.defense?{DEF:['DEF']}:{})};
 const reserveSlots=Object.fromEntries(Array.from({length:config.irSlots},(_,i)=>['IR'+(i+1),['QB','RB','WR','TE','K','DEF']]));
 return {config,startingSlots,reserveSlots,slots:{...startingSlots,...reserveSlots},rosterLimit,reserveCountsTowardRosterLimit:true,scoringConfig:{offense:'fixed-ppr-v1',kicker:config.kicker?specialWeights.K:null,defense:config.defense?{...specialWeights.DEF,pointsAllowedBands:[[0,10],[6,7],[13,4],[20,1],[27,0],[34,-1],[1000,-4]]}:null},reserveEligibility:'week-specific audited manager authorization; not official injury validation'};
}
const defaultFormat=buildFormat({kicker:false,defense:false,irSlots:0});
const defaultFormatFieldsJson=JSON.stringify(defaultFormat).slice(1,-1);
export function formatFromConfig(rawConfig){
 if(!rawConfig)return defaultFormat;
 return buildFormat(typeof rawConfig==='string'?JSON.parse(rawConfig):rawConfig);
}
export function formatFieldsJson(rawConfig,format){
 if(!rawConfig)return defaultFormatFieldsJson;
 return JSON.stringify(format??formatFromConfig(rawConfig)).slice(1,-1);
}
export async function leagueFormat(one,league){
 return formatFromConfig((await one('SELECT config FROM league_formats WHERE league=?',league))?.config);
}
