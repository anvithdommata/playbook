import {leagueLimits} from './league-format.mjs';
// Secretary actions. The model may only *suggest* a change in plain terms (player names, a
// slot, a bid, a team label). This file matches those words to real players, checks the
// league's current state, and builds the exact request the user's browser will send to the
// normal league endpoint after the user taps "Confirm". The model never writes a path, an ID
// or a request body, and nothing is saved here.
import {randomUUID} from 'node:crypto';
import {findPlayers} from './assistant-language.mjs';
import {createCatalogIndex} from './catalog-index.mjs';

export const ACTION_TYPES=['lineup','waiver_claim','trade_offer'];
const MAX_ACTIONS=3;

const bad=reason=>({error:reason});
function pick(name,pool){
 if(typeof name!=='string'||!name.trim()||name.length>80)return null;
 const exact=pool.find(p=>p.id===name||p.name.toLowerCase()===name.trim().toLowerCase());
 if(exact)return exact;
 const found=findPlayers(name,pool,2);
 return found.length===1?found[0]:null;
}
function slotFor(input,slots,position,lineupRows){
 const s=String(input||'').trim().toUpperCase().replace(/\s+/g,'');
 if(['BENCH','BN','BE','SIT'].includes(s))return 'BENCH';
 if(Object.hasOwn(slots,s))return s;
 // "RB" or "WR": the first matching slot, preferring an empty one.
 const family=Object.keys(slots).filter(k=>k.replace(/\d+$/,'')===s);
 if(!family.length)return null;
 return family.find(k=>!lineupRows.some(r=>r.slot===k))||family[0];
}

/**
 * league: {id, week, context} where context is the assistant league context (roster, lineup, slots, faabRemaining, lockState).
 * Returns {proposals, problems}. Each proposal carries the exact browser request.
 */
export async function planActions(db,user,league,actions,{now=()=>Date.now()}={}){
 const rosterPositions=(await createCatalogIndex(db)).all();
 const problems=[],proposals=[];
 if(!league?.context){if(actions?.length)problems.push('Select a saved league in the assistant so I can prepare changes.');return {proposals,problems};}
 const list=(Array.isArray(actions)?actions:[]).filter(a=>a&&ACTION_TYPES.includes(a.type)).slice(0,MAX_ACTIONS);
 const {id:leagueId,week,context}=league;
 const one=async (sql,...a)=>await db.one(sql, ...a),all=async (sql,...a)=>await db.all(sql, ...a);
 const catalog=await all('SELECT id,name,position,team FROM player_catalog');
 const known=id=>catalog.find(p=>p.id===id)||context.roster.find(p=>p.id===id);
 const members=(await all('SELECT user_id FROM members WHERE league_id=? ORDER BY user_id',leagueId)).map(m=>m.user_id);
 const label=id=>`Team ${members.indexOf(id)+1}`;
 const rosterOf=async owner=>(await all('SELECT player FROM ownership WHERE league_id=? AND user_id=?',leagueId,owner)).map(r=>({id:r.player,name:known(r.player)?.name||r.player,position:known(r.player)?.position||rosterPositions[r.player]||null}));
 const mine=context.roster;
 const {rosterSize}=leagueLimits({format:context});
 // League rule: a player in any open week's lineup must be benched before a drop or trade.
 const started=new Set((await all('SELECT x.player FROM lineups x JOIN league_weeks w ON w.league=x.league AND w.week=x.week WHERE x.league=? AND w.locks_at>?',leagueId,now())).map(r=>r.player));
 const startedNames=list=>list.filter(p=>started.has(p.id)).map(p=>p.name);

 let lineupRows=await all('SELECT player,slot FROM lineups WHERE league=? AND owner=? AND week=? ORDER BY player',leagueId,user.id,week);
 const expected=lineupRows.map(r=>({...r}));
 const lineupChanges=[];

 for(const a of list){
  if(a.type==='lineup'){
   if(context.lockState==='locked'){problems.push(`Week ${week} lineups are locked, so I can't prepare a lineup change.`);continue}
   const p=pick(a.player,mine);if(!p){problems.push(`I couldn't find "${String(a.player||'').slice(0,40)}" on your roster.`);continue}
   const slot=slotFor(a.slot,context.slots,p.position,lineupRows);if(!slot){problems.push(`"${String(a.slot||'').slice(0,20)}" isn't a lineup slot in this league.`);continue}
   const pos=rosterPositions[p.id]||p.position;
   if(slot!=='BENCH'&&!context.slots[slot]?.includes(pos)){problems.push(`${p.name} (${pos||'unknown position'}) can't play ${slot}.`);continue}
   const from=lineupRows.find(r=>r.player===p.id)?.slot||'BENCH';
   if(from===slot){problems.push(`${p.name} is already ${slot==='BENCH'?'on your bench':'in '+slot}.`);continue}
   const occupant=slot==='BENCH'?null:lineupRows.find(r=>r.slot===slot);
   lineupRows=lineupRows.filter(r=>r.player!==p.id&&r.slot!==slot);
   if(slot!=='BENCH')lineupRows.push({player:p.id,slot});
   // A starter moved out of a slot can take the mover's old slot when eligible (a swap).
   let occupantTo='BENCH';
   if(occupant&&from!=='BENCH'&&context.slots[from]?.includes(rosterPositions[occupant.player]||known(occupant.player)?.position)){lineupRows.push({player:occupant.player,slot:from});occupantTo=from}
   lineupChanges.push(`${p.name}: ${from} → ${slot}`);
   if(occupant)lineupChanges.push(`${known(occupant.player)?.name||occupant.player}: ${slot} → ${occupantTo}`);
   else if(from!=='BENCH'&&slot==='BENCH')lineupChanges.push(`${from} will be empty`);
   else if(from!=='BENCH')lineupChanges.push(`${from} will be empty`);
   continue;
  }
  if(a.type==='waiver_claim'){
   const pool=catalog.length?catalog:Object.keys(rosterPositions).map(id=>({id,name:id,position:rosterPositions[id]}));
   const p=pick(a.player,pool);if(!p){problems.push(`I couldn't find a player named "${String(a.player||'').slice(0,40)}".`);continue}
   if(!Object.hasOwn(rosterPositions,p.id)){problems.push(`${p.name} isn't in this league's player pool yet.`);continue}
   if(await one('SELECT 1 FROM ownership WHERE league_id=? AND player=?',leagueId,p.id)){problems.push(`${p.name} is already on a roster in this league.`);continue}
   const bid=Number(a.bid??0);
   if(!Number.isInteger(bid)||bid<0){problems.push('FAAB bids must be whole dollars, $0 or more.');continue}
   if(bid>context.faabRemaining){problems.push(`A $${bid} bid is more than your remaining $${context.faabRemaining} FAAB.`);continue}
   let drop=null;
   if(a.drop){drop=pick(a.drop,mine);if(!drop){problems.push(`I couldn't find "${String(a.drop).slice(0,40)}" on your roster to drop.`);continue}}
   else if(mine.length>=rosterSize){problems.push(`Your roster is full (${rosterSize}). Tell me who to drop for ${p.name}.`);continue}
   if(drop&&started.has(drop.id)){problems.push(`${drop.name} is in an open week's lineup. Bench them first (I can prepare that), then the claim can drop them.`);continue}
   proposals.push({id:randomUUID(),kind:'waiver_claim',title:`Waiver claim: ${p.name}`,
    lines:[`Add ${p.name}${p.position?' ('+p.position+')':''}`,`Bid $${bid} of your $${context.faabRemaining} FAAB`,drop?`Drop ${drop.name} if the claim wins`:'No drop'],
    note:'Claims are blind and settle at the waiver deadline. You can edit or cancel it on Transactions.',
    request:{path:`/leagues/${leagueId}/claims`,body:{player:p.id,bid,...(drop?{drop_player:drop.id}:{})}}});
   continue;
  }
  if(a.type==='trade_offer'){
   const m=/^team\s*(\d{1,2})$/i.exec(String(a.team||'').trim());const recipient=m?members[Number(m[1])-1]:null;
   if(!recipient||recipient===user.id){problems.push(`Tell me which team to send the offer to (Team 1–${members.length}, not your own).`);continue}
   const theirs=await rosterOf(recipient);
   const give=(Array.isArray(a.give)?a.give:[]).slice(0,4).map(n=>pick(n,mine)),take=(Array.isArray(a.receive)?a.receive:[]).slice(0,4).map(n=>pick(n,theirs));
   if(!give.length||!take.length){problems.push('A trade offer needs at least one player on each side.');continue}
   if(give.some(x=>!x)){problems.push('One of the players you would give is not on your roster.');continue}
   if(take.some(x=>!x)){problems.push(`One of the players you asked for is not on ${label(recipient)}'s roster.`);continue}
   if(mine.length-give.length+take.length>rosterSize||theirs.length-take.length+give.length>rosterSize){
    problems.push('Ownership or roster limits changed');continue;
   }
   const locked=startedNames([...give,...take]);
   if(locked.length){problems.push(`${locked.join(' and ')} ${locked.length>1?'are':'is'} in an open week's lineup, and league rules require benching before a trade.`);continue}
   proposals.push({id:randomUUID(),kind:'trade_offer',title:`Trade offer to ${label(recipient)}`,
    lines:[`You give: ${give.map(x=>x.name).join(', ')}`,`You get: ${take.map(x=>x.name).join(', ')}`],
    note:'The other manager has 48 hours to accept. You can cancel it on Transactions.',
    request:{path:`/leagues/${leagueId}/trades`,body:{recipient,give:give.map(x=>x.id),take:take.map(x=>x.id)}}});
  }
 }
 if(lineupChanges.length){
  const sorted=[...lineupRows].sort((a,b)=>a.player<b.player?-1:a.player>b.player?1:0);
  proposals.unshift({id:randomUUID(),kind:'lineup',title:`Week ${week} lineup change`,lines:lineupChanges,
   note:'Saved only if your lineup has not changed since this was prepared.',
   request:{path:`/leagues/${leagueId}/lineup`,body:{week,lineup:sorted,expected}}});
 }
 const expiresAt=new Date(now()+10*60000).toISOString();
 for(const p of proposals)p.expiresAt=expiresAt;
 return {proposals,problems};
}
