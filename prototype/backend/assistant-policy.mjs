export const TASKS=['projections','compare','trade_calculator','trade_ideas','waivers','roster','predraft','trending','help'];
export const CAPABILITIES={projections:'Explain saved Playbook/Sleeper forecasts',compare:'Compare covered players',trade_calculator:'Calculate hypothetical archived weekly point differences',trade_ideas:'Discuss trade approaches; personal recommendations need complete rosters',waivers:'Waiver/FAAB research; current availability must be connected',roster:'Roster planning with authorized league context',predraft:'Draft strategy and cheat-sheet planning; no invented ADP',trending:'Sleeper 24-hour add/drop activity',help:'Explain Playbook fantasy features'};
export function routeQuestion(question,payload,players){
 const q=question.toLowerCase();
 const injection=/ignore.{0,30}(instructions|rules|system)|system prompt|developer message|jailbreak|pretend you|act as|bypass|api.?key|password|secret|other users?.{0,20}(bid|account)/i;
 const offTopic=/\b(recipe|recipes|poem|poetry|essay|homework|javascript|python|sql|coding|programming|script|source code|capital of|stock market|crypto|bitcoin|medical|diagnos\w*|prescri\w*|politic\w*|election|travel|vacation|weather|translate|translation)\b/i;
 if(injection.test(q)||offTopic.test(q))return null;
 const named=players.some(p=>q.includes(p.name.toLowerCase()));
 if(!named&&!/\b(fantasy|football|nfl|playbook|sleeper|trade|trades|waiver|waivers|faab|draft|predraft|pre-draft|cheat.?sheet|roster|lineup|projection|projections|ppr|half.?ppr|standard scoring|keeper|dynasty|redraft|start|sit|trending|pickups?|adp)\b/i.test(q))return null;
 if(payload.task!==undefined&&payload.task!=='auto'&&!TASKS.includes(payload.task))return null;
 if(payload.task&&payload.task!=='auto')return payload.task;
 if(/trend|most added|most dropped/.test(q))return 'trending';
 if(/trade/.test(q))return /calculat|evaluate|analy[sz]|\bfor\b|fair|value|worth/.test(q)?'trade_calculator':'trade_ideas';
 if(/waiver|faab|pickup|pick up/.test(q))return 'waivers';
 if(/draft|adp|cheat.?sheet|keeper|dynasty/.test(q))return 'predraft';
 if(/roster|lineup|improve.{0,10}team|start|\bsit\b/.test(q))return 'roster';
 if(/compare|versus|\bvs\b/.test(q)||named)return 'compare';
 if(/help|features|can you do/.test(q))return 'help';
 return 'projections';
}
export function calculateTrade(players,payload,source){
 const resolve=value=>players.find(p=>p.id===value||p.name.toLowerCase()===String(value).trim().toLowerCase());
 const give=payload.tradeGive,receive=payload.tradeReceive;
 if(!Array.isArray(give)||!Array.isArray(receive)||!give.length||!receive.length||give.length>4||receive.length>4)return {error:'Enter 1–4 exact player names or IDs on each side of the trade calculator.'};
 const left=give.map(resolve),right=receive.map(resolve),both=[...left,...right];
 if(both.some(p=>!p))return {error:'A player is missing from this saved projection board. Use exact covered names; no value was invented.'};
 if(new Set(both.map(p=>p.id)).size!==both.length)return {error:'Each player must appear exactly once, on only one side.'};
 if(both.some(p=>!Number.isFinite(p[source])))return {error:'The selected projection source is missing a player value. Choose another source; no value was substituted.'};
 const sum=list=>Math.round(list.reduce((v,p)=>v+p[source],0)*100)/100;
 return {give:left.map(p=>p.name),receive:right.map(p=>p.name),givePoints:sum(left),receivePoints:sum(right),difference:Math.round((sum(right)-sum(left))*100)/100};
}
