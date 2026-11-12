import {initFormats,leagueFormat} from './league-format.mjs';
import {randomUUID} from 'node:crypto';
import {CLAIM,TRADE,next,tradeStatus} from './lifecycles.mjs';

// This catalog is deliberately limited to the existing sample player IDs.
export const positions = Object.fromEntries(Object.entries({QB:['allen','jackson','darnold'],RB:['bijan','gibbs','cook','bigsby'],WR:['jefferson','chase','wilson','reed','mooney','downs','shakir','dell'],TE:['bowers','mcbride','otton']}).flatMap(([pos,ids])=>ids.map(id=>[id,pos])));
export const slots = {QB:['QB'],RB1:['RB'],RB2:['RB'],WR1:['WR'],WR2:['WR'],TE:['TE'],FLEX:['RB','WR','TE']};
export function createLeagueWorkspace(db,{one,all,run,fail,transaction,audit,noDraft,pendingAllowed,notify}) {
 initFormats(db);
 db.exec(`CREATE TABLE IF NOT EXISTS lineups(league TEXT,owner TEXT,week INTEGER,player TEXT,slot TEXT,PRIMARY KEY(league,owner,week,player),UNIQUE(league,owner,week,slot));
 CREATE TABLE IF NOT EXISTS league_weeks(league TEXT,week INTEGER,locks_at INTEGER NOT NULL,PRIMARY KEY(league,week));
 CREATE TABLE IF NOT EXISTS league_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,league TEXT NOT NULL,author TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,deleted INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS message_page ON league_messages(league,id);
 CREATE TABLE IF NOT EXISTS trades(id TEXT PRIMARY KEY,league TEXT NOT NULL,sender TEXT NOT NULL,recipient TEXT NOT NULL,give_players TEXT NOT NULL,take_players TEXT NOT NULL,status TEXT NOT NULL,expires INTEGER NOT NULL,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS player_comments(id INTEGER PRIMARY KEY AUTOINCREMENT,league TEXT,player TEXT,author TEXT,body TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS watchlists(owner TEXT,player TEXT,PRIMARY KEY(owner,player));`);
 const membership=(league,user)=>{const l=one('SELECT * FROM leagues WHERE id=?',league);if(!l||!one('SELECT 1 FROM members WHERE league_id=? AND user_id=?',league,user))fail(404,'League not found');return l;};
 const manager=(l,user)=>{if(l.owner_id!==user)fail(403,'League manager access required');};
 const weekNumber=value=>{const n=Number(value);if(!Number.isInteger(n)||n<1||n>18)fail(400,'Week must be 1–18');return n;};
 const unlocked=(league,week)=>{const w=one('SELECT locks_at FROM league_weeks WHERE league=? AND week=?',league,week);if(!w)fail(409,'Manager must set an explicit week lock before saving lineups');if(w.locks_at<=Date.now())fail(409,'This week is locked');};
 const roster=(league,owner)=>all('SELECT player FROM ownership WHERE league_id=? AND user_id=? ORDER BY player',league,owner).map(r=>r.player);
 const movable=(league,players)=>{if(!players.length)return;for(const row of all('SELECT x.player FROM lineups x JOIN league_weeks w ON w.league=x.league AND w.week=x.week WHERE x.league=? AND w.locks_at>?',league,Date.now()))if(players.includes(row.player))fail(409,'Bench this player in every open week before a drop or trade');};
 const playerList=value=>{if(!Array.isArray(value)||!value.length||value.length>16||new Set(value).size!==value.length||value.some(p=>typeof p!=='string'||!Object.hasOwn(positions,p)))fail(400,'Choose unique supported players');return value;};
 return async ({route,method,user,body,url,send})=>{
  if(route==='/api/watchlist'){
   if(method==='GET')return send(200,all('SELECT player FROM watchlists WHERE owner=? ORDER BY player',user.id).map(r=>r.player)),true;
   if(method!=='POST')fail(405,'Method not allowed');const b=await body();if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'JSON object required');if(typeof b.player!=='string'||!Object.hasOwn(positions,b.player)||typeof b.saved!=='boolean')fail(400,'Choose a player and saved state');
   if(b.saved)run('INSERT OR IGNORE INTO watchlists VALUES(?,?)',user.id,b.player);else run('DELETE FROM watchlists WHERE owner=? AND player=?',user.id,b.player);send(200,{ok:true});return true;
  }
  const match=/^\/api\/leagues\/([^/]+)\/(workspace|lineup|week-lock|drop|messages|player-comments|message-delete|trades|trade-action|claim-cancel|claim-edit|roster-format|reserve-authorize)$/.exec(route);if(!match)return false;
  const league=match[1],action=match[2],l=membership(league,user.id);
  if(action==='player-comments'){
   const b=method==='POST'?await body():null,player=String(b?.player||url.searchParams.get('player')||'');if(!Object.hasOwn(positions,player))fail(400,'Choose a supported player');
   if(method==='POST'){const text=String(b?.body||'').trim();if(!text||text.length>1000)fail(400,'Use 1-1000 characters');run('INSERT INTO player_comments(league,player,author,body,created) VALUES(?,?,?,?,?)',league,player,user.id,text,Date.now());send(201,{ok:true});return true;}
   if(method!=='GET')fail(405,'Method not allowed');send(200,all('SELECT author,body,created FROM player_comments WHERE league=? AND player=? ORDER BY id DESC LIMIT 50',league,player).map(r=>({...r,author:r.author===user.id?'You':'League member'})));return true;
  }
  if(action==='workspace'&&method==='GET'){
   const week=weekNumber(url.searchParams.get('week')||1);
   const movements=all("SELECT id,actor,action,detail,created FROM audit WHERE json_extract(detail,'$.league')=? AND action IN ('roster.drop','roster.correction','trade.accept','draft.pick') ORDER BY id DESC LIMIT 200",league).map(row=>{const d=JSON.parse(row.detail);const t=row.action==='trade.accept'?one('SELECT sender,recipient,give_players,take_players FROM trades WHERE id=? AND league=?',d.id,league):null;return {id:'audit-'+row.id,type:row.action,owner:row.actor,player:d.player||null,created:row.created,...(t?{sender:t.sender,recipient:t.recipient,give:JSON.parse(t.give_players),take:JSON.parse(t.take_players)}:{})};});
   for(const c of all("SELECT id,user_id,player,bid,drop_player,created FROM claims WHERE league_id=? AND status='WON' ORDER BY created DESC LIMIT 200",league))movements.push({id:'claim-'+c.id,type:'waiver.award',owner:c.user_id,player:c.player,bid:c.bid,dropPlayer:c.drop_player,created:c.created});
   movements.sort((a,b)=>b.created-a.created);

   send(200,{movements:movements.slice(0,200),teamLineups:all('SELECT owner,player,slot FROM lineups WHERE league=? AND week=?',league,week),blocked:all('SELECT blocked FROM blocked_members WHERE league=? AND owner=?',league,user.id).map(r=>r.blocked),week,...leagueFormat(one,league),reserveAuthorizations:all('SELECT week,player,reason,actor,created FROM reserve_authorizations WHERE league=? AND week=?',league,week).map(r=>({...r,officialInjuryValidation:false})),catalog:positions,members:all('SELECT user_id FROM members WHERE league_id=? ORDER BY user_id',league).map((m,i)=>({id:m.user_id,label:`Team ${i+1}`,faab:one('SELECT faab FROM members WHERE league_id=? AND user_id=?',league,m.user_id).faab,roster:roster(league,m.user_id)})),roster:roster(league,user.id),lineup:all('SELECT player,slot FROM lineups WHERE league=? AND owner=? AND week=?',league,user.id,week),lock:one('SELECT locks_at FROM league_weeks WHERE league=? AND week=?',league,week)?.locks_at??null,trades:all('SELECT * FROM trades WHERE league=? AND (sender=? OR recipient=?) ORDER BY created DESC LIMIT 100',league,user.id,user.id).map(t=>({...t,give_players:JSON.parse(t.give_players),take_players:JSON.parse(t.take_players),status:tradeStatus(t)})),activity:all('SELECT action,created,json_extract(detail,\'$.reason\') AS reason FROM audit WHERE json_extract(detail,\'$.league\')=? ORDER BY id DESC LIMIT 30',league)});return true;
  }
  if(action==='messages'&&method==='GET'){
   const before=Number(url.searchParams.get('before')||Number.MAX_SAFE_INTEGER);if(!Number.isSafeInteger(before)||before<1)fail(400,'Invalid message cursor');
   const rows=all('SELECT id,author,body,created,deleted FROM league_messages WHERE league=? AND id<? AND author NOT IN (SELECT blocked FROM blocked_members WHERE league=? AND owner=?) ORDER BY id DESC LIMIT 50',league,before,league,user.id).reverse();
   send(200,rows.map(r=>({...r,body:r.deleted?'[Message removed]':r.body,mine:r.author===user.id})));return true;
  }
  if(method!=='POST')fail(405,'Method not allowed');const b=await body(),now=Date.now();if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'JSON object required');if(['message-delete'].includes(action)&&(!['number','string'].includes(typeof b.id)||!Number.isSafeInteger(Number(b.id))||Number(b.id)<1))fail(400,'Invalid message ID');if(['trade-action','claim-cancel','claim-edit'].includes(action)&&(typeof b.id!=='string'||b.id.length>80))fail(400,'Invalid record ID');
  transaction(()=>{
   if(['roster-format','reserve-authorize','lineup','week-lock','drop','trades','trade-action'].includes(action))noDraft(league);
   if(['claim-edit','claim-cancel'].includes(action))pendingAllowed(league);
   if(action==='roster-format'){
    manager(l,user.id);
    if(Object.keys(b).some(k=>!['kicker','defense','irSlots'].includes(k))||typeof b.kicker!=='boolean'||typeof b.defense!=='boolean'||!Number.isInteger(b.irSlots)||b.irSlots<0||b.irSlots>4)fail(400,'Provide kicker/defense booleans and irSlots integer 0-4');
    for(const [table,column] of [['ownership','league_id'],['claims','league_id'],['drafts','league'],['seasons','league'],['lineups','league'],['league_weeks','league'],['stat_imports','league'],['trades','league']])if(one(`SELECT 1 FROM ${table} WHERE ${column}=?`,league))fail(409,'Configure format before ownership, claims, drafts, seasons, locks, lineups, stats or trades exist');
    run('INSERT INTO league_formats VALUES(?,?) ON CONFLICT(league) DO UPDATE SET config=excluded.config',league,JSON.stringify(b));audit(user.id,'league.format',{league,...b});
   }else if(action==='reserve-authorize'){
    manager(l,user.id);const week=weekNumber(b.week);unlocked(league,week);
    if(!leagueFormat(one,league).config.irSlots||!Object.hasOwn(positions,b.player)||!one('SELECT 1 FROM ownership WHERE league_id=? AND player=?',league,b.player)||typeof b.reason!=='string'||b.reason.trim().length<10||b.reason.length>500)fail(400,'Require configured IR, an owned player and a 10-500 character manager authorization reason');
    run('INSERT INTO reserve_authorizations VALUES(?,?,?,?,?,?) ON CONFLICT(league,week,player) DO UPDATE SET reason=excluded.reason,actor=excluded.actor,created=excluded.created',league,week,b.player,b.reason.trim(),user.id,now);audit(user.id,'reserve.manager-authorized',{league,week,player:b.player,reason:b.reason.trim(),officialInjuryValidation:false});
   }else if(action==='week-lock'){
    manager(l,user.id);const week=weekNumber(b.week),time=Date.parse(b.locksAt);if(typeof b.locksAt!=='string'||!/(Z|[+-]\d{2}:\d{2})$/.test(b.locksAt)||!Number.isFinite(time)||time<=now)fail(400,'Choose a future lock time with a timezone');
    if(one('SELECT 1 FROM league_weeks WHERE league=? AND week=?',league,week))fail(409,'Existing lock times are immutable');
    run('INSERT INTO league_weeks VALUES(?,?,?)',league,week,time);audit(user.id,'lineup.lock-set',{league,week,time});
   }else if(action==='lineup'){
    const week=weekNumber(b.week);unlocked(league,week);const existing=all('SELECT player,slot FROM lineups WHERE league=? AND owner=? AND week=? ORDER BY player',league,user.id,week);if(b.expected!==undefined&&JSON.stringify(existing)!==JSON.stringify(b.expected))fail(409,'Lineup changed in another session. Refresh before saving');const {slots}=leagueFormat(one,league);if(!Array.isArray(b.lineup)||b.lineup.length>Object.keys(slots).length)fail(400,'Invalid lineup');
    const owned=roster(league,user.id),seenPlayers=new Set(),seenSlots=new Set();for(const p of b.lineup){if(!p||typeof p.player!=='string'||typeof p.slot!=='string'||!owned.includes(p.player)||!Object.hasOwn(slots,p.slot)||!slots[p.slot]?.includes(positions[p.player])||seenPlayers.has(p.player)||seenSlots.has(p.slot))fail(400,'Lineup contains an unowned player, duplicate or ineligible slot');if(p.slot.startsWith('IR')&&!one('SELECT 1 FROM reserve_authorizations WHERE league=? AND week=? AND player=?',league,week,p.player))fail(400,'IR requires week-specific manager authorization, not official injury validation');seenPlayers.add(p.player);seenSlots.add(p.slot);}
    run('DELETE FROM lineups WHERE league=? AND owner=? AND week=?',league,user.id,week);for(const p of b.lineup)run('INSERT INTO lineups VALUES(?,?,?,?,?)',league,user.id,week,p.player,p.slot);audit(user.id,'lineup.save',{league,week});
   }else if(action==='drop'){
    if(!roster(league,user.id).includes(b.player))fail(409,'Player is not on your roster');movable(league,[b.player]);run('DELETE FROM ownership WHERE league_id=? AND user_id=? AND player=?',league,user.id,b.player);audit(user.id,'roster.drop',{league,player:b.player});
   }else if(action==='messages'){
    const text=typeof b.text==='string'?b.text.trim():'';if(!text||text.length>2000||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))fail(400,'Message must contain 1–2000 plain-text characters');
    if(one('SELECT 1 FROM league_messages WHERE author=? AND created>?',user.id,now-3000))fail(429,'Wait three seconds between messages');
    run('INSERT INTO league_messages(league,author,body,created) VALUES(?,?,?,?)',league,user.id,text,now);notify(all('SELECT user_id FROM members WHERE league_id=? AND user_id<>? AND user_id NOT IN (SELECT owner FROM blocked_members WHERE league=? AND blocked=?)',league,user.id,league,user.id).map(m=>m.user_id),league,'message.new',{});
   }else if(action==='message-delete'){
    const message=one('SELECT * FROM league_messages WHERE id=? AND league=?',b.id,league);if(!message)fail(404,'Message not found');if(message.author!==user.id&&l.owner_id!==user.id)fail(403,'Only the author or league manager can remove a message');
    run("UPDATE league_messages SET deleted=1,body='' WHERE id=?",message.id);audit(user.id,'message.remove',{league,id:message.id});
   }else if(action==='claim-edit'){
    const bid=Number(b.bid),balance=one('SELECT faab FROM members WHERE league_id=? AND user_id=?',league,user.id).faab;if(!Number.isInteger(bid)||bid<0||bid>balance)fail(400,'Bid must be within your remaining budget');
    const prior=one('SELECT status,drop_player,priority FROM claims WHERE id=? AND league_id=? AND user_id=?',b.id,league,user.id);if(!prior)fail(409,'Pending claim not found');next(CLAIM,prior.status,'edit','Pending claim not found');const drop=b.drop_player===undefined?prior.drop_player:(b.drop_player||null),priority=b.priority===undefined?prior.priority:Number(b.priority);if(!Number.isInteger(priority)||priority<0||priority>1000)fail(400,'Priority must be 0–1000');if(drop){if(!roster(league,user.id).includes(drop))fail(409,'Contingent drop must be owned');movable(league,[drop]);}run('UPDATE claims SET bid=?,created=?,drop_player=?,priority=? WHERE id=?',bid,now,drop,priority,b.id);audit(user.id,'waiver.edit',{league});
   }else if(action==='claim-cancel'){
    const claim=one('SELECT id,status FROM claims WHERE id=? AND league_id=? AND user_id=?',b.id,league,user.id);if(!claim)fail(409,'Pending claim not found');run('UPDATE claims SET status=? WHERE id=?',next(CLAIM,claim.status,'cancel','Pending claim not found'),claim.id);audit(user.id,'waiver.cancel',{league});
   }else if(action==='trades'){
    if(typeof b.recipient!=='string'||b.recipient.length>80||b.recipient===user.id||!one('SELECT 1 FROM members WHERE league_id=? AND user_id=?',league,b.recipient))fail(400,'Choose another league member');
    const give=playerList(b.give),take=playerList(b.take);if(give.some(p=>!roster(league,user.id).includes(p))||take.some(p=>!roster(league,b.recipient).includes(p)))fail(409,'Trade ownership changed');movable(league,[...give,...take]);
    if(one("SELECT count(*) n FROM trades WHERE league=? AND sender=? AND status='PENDING' AND expires>?",league,user.id,now).n>=20)fail(409,'Resolve existing offers first');
    run('INSERT INTO trades VALUES(?,?,?,?,?,?,?,?,?)',randomUUID(),league,user.id,b.recipient,JSON.stringify(give),JSON.stringify(take),'PENDING',now+48*3600000,now);audit(user.id,'trade.offer',{league});notify([b.recipient],league,'trade.offer',{});
   }else if(action==='trade-action'){
    const t=one('SELECT * FROM trades WHERE id=? AND league=?',b.id,league);if(!t||tradeStatus(t,now)!=='PENDING')fail(409,'Offer is no longer pending');
    if(b.action==='cancel'){if(t.sender!==user.id)fail(403,'Only the sender can cancel');}
    else if(['accept','reject'].includes(b.action)){if(t.recipient!==user.id)fail(403,'Only the recipient can respond');}
    else fail(400,'Choose accept, reject or cancel');
    if(b.action==='accept'){
     const give=JSON.parse(t.give_players),take=JSON.parse(t.take_players),a=roster(league,t.sender),c=roster(league,t.recipient);
     if(give.some(p=>!a.includes(p))||take.some(p=>!c.includes(p))||a.length-give.length+take.length>16||c.length-take.length+give.length>16)fail(409,'Ownership or roster limits changed');movable(league,[...give,...take]);
     for(const p of give)run('UPDATE ownership SET user_id=? WHERE league_id=? AND player=?',t.recipient,league,p);for(const p of take)run('UPDATE ownership SET user_id=? WHERE league_id=? AND player=?',t.sender,league,p);
    }
    run('UPDATE trades SET status=? WHERE id=?',next(TRADE,'PENDING',b.action),t.id);audit(user.id,'trade.'+b.action,{league,id:t.id});notify([t.sender,t.recipient].filter(id=>id!==user.id),league,'trade.'+b.action,{id:t.id});
   }
  });send(200,{ok:true});return true;
 };
}
