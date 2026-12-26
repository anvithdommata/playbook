// The Playbook model's weekly forecast from /api/forecast. Its numbers are never mixed with the
// Sleeper reference, and a missing value stays missing with the model's own reason.
const time=value=>new Date(value).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
const missing=reason=>({points:null,note:reason,text:reason});
export function modelForecast(forecast,id,position){
 const row=forecast?.players?.[id];
 if(!forecast)return missing('No Playbook model forecast for this week');
 if(!row)return missing('Not in the Playbook model forecast');
 if(!Number.isFinite(row.points))return missing('No model forecast: '+String(row.reason||'not provided').replaceAll('_',' ').toLowerCase());
 const range=Number.isFinite(row.low)&&Number.isFinite(row.high)?`Range ${row.low.toFixed(1)}\u2013${row.high.toFixed(1)}`:'No range provided';
 return {points:row.points,note:range,text:`Playbook model ${forecast.models?.[position]?.version||'version unknown'}; issued ${time(forecast.issuedAt)}. ${range}`};
}
export const modelSourceNote=forecast=>forecast?`Playbook model forecast issued ${time(forecast.issuedAt)}. PPR points if the player plays; injuries can remove a player but do not adjust points. Blank means no forecast, not zero. Each player card shows the model version.`:'No Playbook model forecast has been published for this week.';
