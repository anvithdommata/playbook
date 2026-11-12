import {initFormats,specialScore,leagueFormat} from './league-format.mjs';
import {randomUUID,randomBytes} from 'node:crypto';
import {positions} from './league-workspace.mjs';
import {DRAFT,CLAIM,REPORT,next,draftPhase,onClock} from './lifecycles.mjs';

export const PPR={passYards:0.04,passTD:4,interceptions:-2,rushYards:0.1,rushTD:6,receptions:1,receiveYards:0.1,receiveTD:6,fumblesLost:-2,twoPoint:2};
export function scoreStats(stats,position){
 if(position==='K'||position==='DEF')return specialScore(stats,position);
 if(!stats||typeof stats!=='object'||Array.isArray(stats)||Object.keys(PPR).some(k=>!Object.hasOwn(stats,k))||Object.keys(stats).some(k=>!Object.hasOwn(PPR,k)||typeof stats[k]!=='number'||!Number.isFinite(stats[k])||Math.abs(stats[k])>10000||(!k.endsWith('Yards')&&(!Number.isInteger(stats[k])||stats[k]<0||stats[k]>100))))throw Error('Provide every supported numeric stat, including explicit zeroes');
 return Math.round(Object.entries(PPR).reduce((sum,[key,weight])=>sum+stats[key]*weight,0)*100)/100;
}
export function roundRobin(teams,weeks){
 const ring=[...teams];if(ring.length%2)ring.push(null);const rounds=[];
 for(let r=0;r<ring.length-1;r++){rounds.push(Array.from({length:ring.length/2},(_,i)=>[ring[i],ring[ring.length-1-i]]).filter(p=>p.every(Boolean)));ring.splice(1,0,ring.pop());}
 return Array.from({length:weeks},(_,i)=>rounds[i%rounds.length].map(([a,b])=>({week:i+1,home:i%2?a:b,away:i%2?b:a})) ).flat();
}

export function createLeagueEngine(db,h){
 const {one,all,run,fail,transaction,audit}=h;
 initFormats(db);
 db.exec(`CREATE TABLE IF NOT EXISTS drafts(league TEXT PRIMARY KEY,state TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS draft_queues(league TEXT,owner TEXT,players TEXT,PRIMARY KEY(league,owner));
 CREATE TABLE IF NOT EXISTS seasons(league TEXT PRIMARY KEY,year INTEGER,weeks INTEGER,teams TEXT,playoffs INTEGER DEFAULT 0,archived INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS matchups(league TEXT,week INTEGER,home TEXT,away TEXT,stage TEXT NOT NULL DEFAULT 'REGULAR',PRIMARY KEY(league,week,home));
 CREATE TABLE IF NOT EXISTS stat_imports(id TEXT PRIMARY KEY,league TEXT,week INTEGER,provider TEXT,as_of TEXT,version TEXT,rows TEXT,created INTEGER,UNIQUE(league,week,provider,version));
 CREATE TABLE IF NOT EXISTS active_stats(league TEXT,week INTEGER,import_id TEXT,PRIMARY KEY(league,week));
 CREATE TABLE IF NOT EXISTS waiver_runs(league TEXT PRIMARY KEY,deadline INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS notifications(id INTEGER PRIMARY KEY AUTOINCREMENT,owner TEXT,league TEXT,kind TEXT,detail TEXT,created INTEGER,seen INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS notification_preferences(owner TEXT PRIMARY KEY,enabled INTEGER NOT NULL DEFAULT 1);
 CREATE TABLE IF NOT EXISTS message_reports(id INTEGER PRIMARY KEY,league TEXT,message INTEGER,reporter TEXT,reason TEXT,status TEXT DEFAULT 'OPEN',UNIQUE(message,reporter));
 CREATE TABLE IF NOT EXISTS blocked_members(league TEXT,owner TEXT,blocked TEXT,PRIMARY KEY(league,owner,blocked));
 CREATE TABLE IF NOT EXISTS season_rollovers(previous TEXT PRIMARY KEY,next TEXT UNIQUE);
 CREATE TABLE IF NOT EXISTS board_notes(owner TEXT,player TEXT,tier INTEGER,note TEXT,PRIMARY KEY(owner,player));`);
 for(const [name,def] of [['drop_player','TEXT'],['priority','INTEGER NOT NULL DEFAULT 0']])if(!all('PRAGMA table_info(claims)').some(c=>c.name===name))db.exec(`ALTER TABLE claims ADD COLUMN ${name} ${def}`);
 const object=b=>{if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'JSON object required');return b;};
 const integer=(v,min,max)=>{if(!['string','number'].includes(typeof v)||v==='')fail(400,'Numeric value required');const n=Number(v);if(!Number.isInteger(n)||n<min||n>max)fail(400,`Use an integer from ${min} to ${max}`);return n;};
 const text=(v,max)=>{if(typeof v!=='string'||!v.trim()||v.length>max)fail(400,`Text must contain 1–${max} characters`);return v.trim();};
 const members=id=>all('SELECT user_id FROM members WHERE league_id=? ORDER BY user_id',id).map(m=>m.user_id);
 const roster=(id,user)=>all('SELECT player FROM ownership WHERE league_id=? AND user_id=?',id,user).map(p=>p.player);
 const getDraft=id=>{const r=one('SELECT state FROM drafts WHERE league=?',id);return r?JSON.parse(r.state):null;};
 const saveDraft=(id,d)=>{d.revision++;run('INSERT INTO drafts VALUES(?,?) ON CONFLICT(league) DO UPDATE SET state=excluded.state',id,JSON.stringify(d));};
 const activeDraft=id=>!['NONE','COMPLETE'].includes(draftPhase(getDraft(id)));
 const noDraft=id=>{if(one('SELECT archived FROM seasons WHERE league=?',id)?.archived)fail(409,'Archived season rosters are read-only');if(activeDraft(id))fail(409,'Roster transactions are unavailable until the draft is complete');};
 const notify=(owners,id,kind,detail)=>{for(const owner of owners)if(one('SELECT enabled FROM notification_preferences WHERE owner=?',owner)?.enabled!==0)run('INSERT INTO notifications(owner,league,kind,detail,created) VALUES(?,?,?,?,?)',owner,id,kind,JSON.stringify(detail),Date.now());};
 const canDrop=(id,player)=>!one('SELECT 1 FROM lineups x JOIN league_weeks w ON x.league=w.league AND x.week=w.week WHERE x.league=? AND x.player=? AND w.locks_at>?',id,player,Date.now());
 const pendingAllowed=id=>{const r=one('SELECT deadline FROM waiver_runs WHERE league=?',id);if(r&&r.deadline<=Date.now())fail(409,'Waiver deadline passed; processing is pending');};
 function settle(id){
  noDraft(id);let won=0;
  const remaining=all("SELECT * FROM claims WHERE league_id=? AND status='PENDING' ORDER BY bid DESC,created ASC,id ASC",id);
  // A team's earlier priority must resolve before its alternatives; inter-team competition remains highest bid first.
  while(remaining.length){
   const candidates=remaining.filter(c=>!remaining.some(p=>p.user_id===c.user_id&&(p.priority<c.priority||(p.priority===c.priority&&(p.created<c.created||(p.created===c.created&&p.id<c.id))))));
   const c=candidates[0];remaining.splice(remaining.indexOf(c),1);
   const owned=roster(id,c.user_id),balance=one('SELECT faab FROM members WHERE league_id=? AND user_id=?',id,c.user_id)?.faab;
   const dropOK=!c.drop_player||(owned.includes(c.drop_player)&&canDrop(id,c.drop_player));
   const win=!one('SELECT 1 FROM ownership WHERE league_id=? AND player=?',id,c.player)&&balance>=c.bid&&dropOK&&(owned.length<16||!!c.drop_player);
   if(win){if(c.drop_player)run('DELETE FROM ownership WHERE league_id=? AND user_id=? AND player=?',id,c.user_id,c.drop_player);run('INSERT INTO ownership VALUES(?,?,?)',id,c.player,c.user_id);run('UPDATE members SET faab=faab-? WHERE league_id=? AND user_id=?',c.bid,id,c.user_id);won++;}
   const outcome=next(CLAIM,c.status,win?'win':'lose');run('UPDATE claims SET status=? WHERE id=?',outcome,c.id);notify([c.user_id],id,'waiver.result',{player:c.player,status:outcome,bid:c.bid});
  }
  run('DELETE FROM waiver_runs WHERE league=?',id);audit('league-worker','waiver.resolve',{league:id,won});return won;
 }
 function pick(id,d,player,automatic=false){
  if(typeof player!=='string'||!Object.hasOwn(positions,player)||one('SELECT 1 FROM ownership WHERE league_id=? AND player=?',id,player))fail(409,'Player is unavailable');
  const owner=onClock(d);if(!owner)fail(409,'Draft is complete');
  if(roster(id,owner).length>=16)fail(409,'Roster is full');
  run('INSERT INTO ownership VALUES(?,?,?)',id,player,owner);d.picks.push({player,owner,automatic});
  const done=d.picks.length===d.rounds*d.teams.length;d.status=next(DRAFT,d.status,done?'finish':'pick');d.deadline=done?null:Date.now()+d.clock*1000;
  saveDraft(id,d);notify([owner],id,'draft.pick',{player,automatic});audit(automatic?'league-worker':owner,'draft.pick',{league:id,player});
 }
 function tick(){
  const now=Date.now();for(const row of all('SELECT league FROM drafts')){
   const d=getDraft(row.league);if(draftPhase(d,now)==='AWAITING_AUTOPICK')transaction(()=>{
    const owner=onClock(d);
    const queue=JSON.parse(one('SELECT players FROM draft_queues WHERE league=? AND owner=?',row.league,owner)?.players||'[]');
    const available=[...new Set([...queue,...Object.keys(positions).sort()])].find(p=>!one('SELECT 1 FROM ownership WHERE league_id=? AND player=?',row.league,p));
    if(available)pick(row.league,d,available,true);
   });
  }
  for(const r of all('SELECT league FROM waiver_runs WHERE deadline<=?',now))transaction(()=>settle(r.league));
 }
 function seasonView(id){
  const season=one('SELECT * FROM seasons WHERE league=?',id);if(!season)return null;const teams=JSON.parse(season.teams);
  const imports=all('SELECT a.week,i.* FROM active_stats a JOIN stat_imports i ON i.id=a.import_id WHERE a.league=?',id),scores=new Map();
  const score=(week,owner)=>{
   const key=week+':'+owner;if(scores.has(key))return scores.get(key);
   const locked=one('SELECT locks_at FROM league_weeks WHERE league=? AND week=?',id,week),batch=imports.find(i=>i.week===week);
   if(!locked||locked.locks_at>Date.now()||!batch)return null;
   const rows=JSON.parse(batch.rows),lineup=all("SELECT player FROM lineups WHERE league=? AND week=? AND owner=? AND slot NOT LIKE 'IR%'",id,week,owner);
   // Empty slots score zero; an unknown stat line never silently becomes zero.
   if(lineup.some(p=>!Object.hasOwn(rows,p.player)))return null;
   const result=Math.round(lineup.reduce((n,p)=>n+scoreStats(rows[p.player],positions[p.player]),0)*100)/100;scores.set(key,result);return result;
  };
  const schedule=all('SELECT * FROM matchups WHERE league=? ORDER BY week,home',id).map(g=>({...g,homeScore:score(g.week,g.home),awayScore:score(g.week,g.away)}));
  const table=teams.map(owner=>({owner,wins:0,losses:0,ties:0,pointsFor:0,pointsAgainst:0}));
  for(const g of schedule.filter(g=>g.stage==='REGULAR'&&g.homeScore!==null&&g.awayScore!==null)){
   const a=table.find(t=>t.owner===g.home),b=table.find(t=>t.owner===g.away);a.pointsFor+=g.homeScore;a.pointsAgainst+=g.awayScore;b.pointsFor+=g.awayScore;b.pointsAgainst+=g.homeScore;
   if(g.homeScore===g.awayScore){a.ties++;b.ties++;}else {const [winner,loser]=g.homeScore>g.awayScore?[a,b]:[b,a];winner.wins++;loser.losses++;}
  }
  table.sort((a,b)=>(b.wins+b.ties/2)-(a.wins+a.ties/2)||b.pointsFor-a.pointsFor||a.pointsAgainst-b.pointsAgainst||a.owner.localeCompare(b.owner));
  const final=schedule.find(g=>g.stage==='FINAL'||(season.playoffs===2&&g.stage==='PLAYOFF'));
  const champion=final&&final.homeScore!==null&&final.awayScore!==null?(final.homeScore===final.awayScore?(table.findIndex(t=>t.owner===final.home)<table.findIndex(t=>t.owner===final.away)?final.home:final.away):(final.homeScore>final.awayScore?final.home:final.away)):null;
  const played=schedule.filter(g=>g.homeScore!==null&&g.awayScore!==null),high=played.flatMap(g=>[{owner:g.home,week:g.week,points:g.homeScore},{owner:g.away,week:g.week,points:g.awayScore}]).sort((a,b)=>b.points-a.points)[0]??null;
  const completedStats=Object.fromEntries(imports.filter(i=>{const lock=one('SELECT locks_at FROM league_weeks WHERE league=? AND week=?',id,i.week);return lock&&lock.locks_at<=Date.now();}).map(i=>[i.week,JSON.parse(i.rows)]));
  const playerScores=Object.fromEntries(Object.entries(completedStats).map(([week,rows])=>[week,Object.fromEntries(Object.entries(rows).map(([player,stats])=>[player,scoreStats(stats,positions[player])]))]));
  return {...season,format:leagueFormat(one,id),playerStats:completedStats,playerScores,champion,recordBook:{highestTeamScore:high},teams,schedule,standings:table,imports:imports.map(({rows,...i})=>i),history:all('SELECT id,week,provider,version,as_of,created FROM stat_imports WHERE league=? ORDER BY created DESC LIMIT 100',id),rules:{scoring:'Fixed PPR',weights:PPR,tiebreak:'Record, points for, fewer points against, stable team ID',playoffTie:'Higher regular-season seed wins',data:'Manager-imported completed stat batches; not a live feed'}};
 }
 async function handle({route,method,user,body,url,send}){
  if(route==='/api/notifications'){
   if(method==='GET'){send(200,{enabled:one('SELECT enabled FROM notification_preferences WHERE owner=?',user.id)?.enabled!==0,items:all('SELECT * FROM notifications WHERE owner=? ORDER BY id DESC LIMIT 100',user.id).map(n=>({...n,detail:JSON.parse(n.detail)}))});return true;}
   if(method!=='POST')fail(405,'Method not allowed');const b=object(await body());if(typeof b.enabled==='boolean')run('INSERT INTO notification_preferences VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET enabled=excluded.enabled',user.id,b.enabled?1:0);if(b.seen===true)run('UPDATE notifications SET seen=1 WHERE owner=?',user.id);send(200,{ok:true});return true;
  }
  if(route==='/api/board-notes'){
   if(method==='GET'){send(200,all('SELECT player,tier,note FROM board_notes WHERE owner=?',user.id));return true;}
   if(method!=='POST')fail(405,'Method not allowed');const b=object(await body());if(typeof b.player!=='string'||!Object.hasOwn(positions,b.player))fail(400,'Unsupported player');const tier=integer(b.tier,1,20);if(typeof b.note!=='string'||b.note.length>2000)fail(400,'Note must contain at most 2000 characters');run('INSERT INTO board_notes VALUES(?,?,?,?) ON CONFLICT(owner,player) DO UPDATE SET tier=excluded.tier,note=excluded.note',user.id,b.player,tier,b.note);send(200,{ok:true});return true;
  }
  const match=/^\/api\/leagues\/([^/]+)\/(draft-state|draft-start|draft-pick|draft-control|draft-queue|season|season-create|stat-import|stat-activate|playoffs|playoff-advance|season-archive|season-rollover|season-export|roster-adjust|claims|resolve|waiver-deadline|message-report|report-resolve|reports|block-member)$/.exec(route);if(!match)return false;
  const id=match[1],action=match[2],league=one('SELECT * FROM leagues WHERE id=?',id);if(!league||!one('SELECT 1 FROM members WHERE league_id=? AND user_id=?',id,user.id))fail(404,'League not found');
  const manager=()=>{if(league.owner_id!==user.id)fail(403,'League manager access required');};
  if(method==='GET'){
   if(action==='draft-state'){const d=getDraft(id);send(200,{draft:d,phase:draftPhase(d),onClock:onClock(d),queue:JSON.parse(one('SELECT players FROM draft_queues WHERE league=? AND owner=?',id,user.id)?.players||'[]')});return true;}
   if(action==='season-export'){const view=seasonView(id);if(!view)fail(404,'Season not found');send(200,{...view,reserveAuthorizations:all('SELECT * FROM reserve_authorizations WHERE league=?',id),lineups:all('SELECT owner,week,player,slot FROM lineups WHERE league=?',id),statImports:all('SELECT * FROM stat_imports WHERE league=? ORDER BY created',id).map(i=>({...i,rows:JSON.parse(i.rows)}))});return true;}
   if(action==='season'){send(200,seasonView(id));return true;}
   if(action==='claims'){send(200,all('SELECT id,player,bid,status,created,drop_player,priority FROM claims WHERE league_id=? AND user_id=? ORDER BY created DESC',id,user.id));return true;}
   if(action==='waiver-deadline'){send(200,one('SELECT deadline FROM waiver_runs WHERE league=?',id)||{deadline:null});return true;}
   if(action==='reports'){manager();send(200,all('SELECT r.*,m.body FROM message_reports r JOIN league_messages m ON m.id=r.message WHERE r.league=? ORDER BY r.id DESC LIMIT 100',id));return true;}
   fail(405,'Method not allowed');
  }
  if(method!=='POST'||['draft-state','season','season-export','reports'].includes(action))fail(405,'Method not allowed');const b=object(await body());let result={ok:true},status=200;
  transaction(()=>{
   if(action==='draft-start'){
    manager();if(getDraft(id)||one('SELECT 1 FROM waiver_runs WHERE league=?',id)||one('SELECT 1 FROM seasons WHERE league=?',id)||one('SELECT 1 FROM ownership WHERE league_id=?',id)||one("SELECT 1 FROM claims WHERE league_id=? AND status='PENDING'",id))fail(409,'Start a draft only in a new league without rosters, pending claims or a season');
    const teams=members(id);if(teams.length<2)fail(409,'At least two members are required');const rounds=integer(b.rounds,1,16),clock=integer(b.clock??90,10,600);if(rounds*teams.length>Object.keys(positions).length)fail(400,'The current catalog cannot fill that many draft picks');
    const d={status:'ACTIVE',teams,rounds,clock,picks:[],revision:0,deadline:Date.now()+clock*1000};saveDraft(id,d);audit(user.id,'draft.start',{league:id});
   }else if(action==='draft-pick'||action==='draft-control'){
    const d=getDraft(id);if(!d)fail(409,'Draft not started');if(b.revision!==d.revision)fail(409,'Draft changed; refresh before acting');
    if(action==='draft-pick'){
     if(draftPhase(d)!=='ACTIVE')fail(409,'Draft is paused, complete or awaiting timeout processing');if(onClock(d)!==user.id)fail(403,'Another team is on the clock');pick(id,d,b.player);
    }else{
     manager();const event=['pause','resume','undo'].includes(b.action)?b.action:null;if(event==='undo'&&d.status==='PAUSED'&&!d.picks.length)fail(409,'No picks to undo');
     const to=next(DRAFT,d.status,event,'Pause before undoing; completed drafts cannot be changed');
     if(event==='pause'){d.remaining=Math.max(1000,d.deadline-Date.now());d.deadline=null;}
     else if(event==='resume')d.deadline=Date.now()+d.remaining;
     else{const p=d.picks.pop();if(!roster(id,p.owner).includes(p.player))fail(409,'Pick ownership changed');run('DELETE FROM ownership WHERE league_id=? AND player=?',id,p.player);d.remaining=d.clock*1000;}
     d.status=to;saveDraft(id,d);audit(user.id,'draft.'+b.action,{league:id});
    }
   }else if(action==='draft-queue'){
    if(!Array.isArray(b.players)||b.players.length>100||new Set(b.players).size!==b.players.length||b.players.some(p=>typeof p!=='string'||!Object.hasOwn(positions,p)))fail(400,'Queue must contain unique supported player IDs');run('INSERT INTO draft_queues VALUES(?,?,?) ON CONFLICT(league,owner) DO UPDATE SET players=excluded.players',id,user.id,JSON.stringify(b.players));
   }else if(action==='claims'){
    noDraft(id);pendingAllowed(id);const bid=integer(b.bid,0,10000),balance=one('SELECT faab FROM members WHERE league_id=? AND user_id=?',id,user.id).faab;
    if(typeof b.player!=='string'||!Object.hasOwn(positions,b.player)||bid>balance)fail(400,'Use a supported player and a bid within your budget');
    const drop=b.drop_player||null;if(drop&&(!roster(id,user.id).includes(drop)||!canDrop(id,drop)))fail(409,'Contingent drop must be owned and benched in every open week');
    if(one('SELECT 1 FROM ownership WHERE league_id=? AND player=?',id,b.player))fail(409,'Player already rostered');
    if(one("SELECT 1 FROM claims WHERE league_id=? AND user_id=? AND player=? AND status='PENDING'",id,user.id,b.player))fail(409,'A claim for this player is already pending');
    const priority=integer(b.priority??0,0,1000);run('INSERT INTO claims(id,league_id,user_id,player,bid,status,created,drop_player,priority) VALUES(?,?,?,?,?,?,?,?,?)',randomUUID(),id,user.id,b.player,bid,'PENDING',Date.now(),drop,priority);audit(user.id,'waiver.submit',{league:id,player:b.player});status=201;
   }else if(action==='resolve'){
    manager();const deadline=one('SELECT deadline FROM waiver_runs WHERE league=?',id);if(deadline&&deadline.deadline>Date.now())fail(409,'Cannot process sealed bids before the deadline');result={won:settle(id)};
   }else if(action==='waiver-deadline'){
    manager();noDraft(id);const deadline=Date.parse(b.deadline);if(typeof b.deadline!=='string'||!/(Z|[+-]\d{2}:\d{2})$/.test(b.deadline)||!Number.isFinite(deadline)||deadline<=Date.now())fail(400,'Choose a future deadline');if(one('SELECT 1 FROM waiver_runs WHERE league=?',id))fail(409,'Existing deadlines are immutable');run('INSERT INTO waiver_runs VALUES(?,?)',id,deadline);audit(user.id,'waiver.deadline',{league:id,deadline});
   }else if(action==='season-create'){
    manager();noDraft(id);if(one('SELECT 1 FROM seasons WHERE league=?',id))fail(409,'Season already exists');const teams=members(id);if(teams.length<2)fail(409,'At least two teams are required');const weeks=integer(b.weeks,1,16),year=integer(b.year,2020,2100);run('INSERT INTO seasons(league,year,weeks,teams) VALUES(?,?,?,?)',id,year,weeks,JSON.stringify(teams));for(const g of roundRobin(teams,weeks))run('INSERT INTO matchups(league,week,home,away) VALUES(?,?,?,?)',id,g.week,g.home,g.away);audit(user.id,'season.create',{league:id,year,weeks});
   }else if(action==='stat-import'){
    manager();const s=one('SELECT * FROM seasons WHERE league=?',id);if(!s||s.archived)fail(409,'An open season is required');
    const week=integer(b.week,1,s.weeks+(s.playoffs===4?2:s.playoffs===2?1:0));if(s.playoffs&&week<=s.weeks)fail(409,'Regular-season imports freeze once playoffs are seeded');if(!one('SELECT 1 FROM matchups WHERE league=? AND week=?',id,week))fail(409,'No matchups scheduled for this week');const provider=text(b.provider,100),version=text(b.version,100),asOf=text(b.asOf,50);if(!/(Z|[+-]\d{2}:\d{2})$/.test(asOf)||!Number.isFinite(Date.parse(asOf))||Date.parse(asOf)>Date.now()+60000)fail(400,'Use a valid past as-of timestamp');
    const rows=object(b.rows);if(!Object.keys(rows).length||Object.keys(rows).length>Object.keys(positions).length)fail(400,'Provide supported player stat lines');for(const [player,stats] of Object.entries(rows)){if(!Object.hasOwn(positions,player))fail(400,'Unsupported player');try{scoreStats(stats,positions[player]);}catch(e){fail(400,e.message);}}
    if(one('SELECT 1 FROM stat_imports WHERE league=? AND week=? AND provider=? AND version=?',id,week,provider,version))fail(409,'This source version is already imported');const importId=randomUUID();run('INSERT INTO stat_imports VALUES(?,?,?,?,?,?,?,?)',importId,id,week,provider,asOf,version,JSON.stringify(rows),Date.now());
    run('INSERT INTO active_stats VALUES(?,?,?) ON CONFLICT(league,week) DO UPDATE SET import_id=excluded.import_id',id,week,importId);audit(user.id,'stats.import',{league:id,week,provider,version});notify(members(id),id,'scoring.updated',{week,provider,version});
   }else if(action==='stat-activate'){
    manager();const s=one('SELECT * FROM seasons WHERE league=?',id);if(!s||s.playoffs||s.archived)fail(409,'Cannot revise a seeded or archived season');const batch=one('SELECT * FROM stat_imports WHERE id=? AND league=?',String(b.id||''),id);if(!batch)fail(404,'Import not found');run('UPDATE active_stats SET import_id=? WHERE league=? AND week=?',batch.id,id,batch.week);audit(user.id,'stats.rollback',{league:id,import:batch.id});
   }else if(action==='playoffs'){
    manager();const view=seasonView(id);if(!view||view.playoffs||view.archived)fail(409,'Playoffs already seeded or season missing/archived');if(view.schedule.some(g=>g.homeScore===null||g.awayScore===null))fail(409,'Every regular-season matchup needs completed sourced scoring');const n=integer(b.teams,2,4);if(![2,4].includes(n)||n>view.teams.length||view.weeks+(n===4?2:1)>18)fail(400,'Use two or four playoff teams within 18 weeks');const seeds=view.standings.slice(0,n);for(let i=0;i<n/2;i++)run("INSERT INTO matchups(league,week,home,away,stage) VALUES(?,?,?,?,'PLAYOFF')",id,view.weeks+1,seeds[i].owner,seeds[n-1-i].owner);run('UPDATE seasons SET playoffs=? WHERE league=?',n,id);audit(user.id,'playoffs.seed',{league:id,teams:n});
   }else if(action==='playoff-advance'){
    manager();const v=seasonView(id);if(!v||v.playoffs!==4||v.archived)fail(409,'A four-team playoff is required');const semis=v.schedule.filter(g=>g.stage==='PLAYOFF'&&g.week===v.weeks+1);if(semis.length!==2||semis.some(g=>g.homeScore===null||g.awayScore===null)||v.schedule.some(g=>g.week===v.weeks+2))fail(409,'Complete semifinals first; final may already exist');const seeds=v.standings.map(t=>t.owner),winner=g=>g.homeScore===g.awayScore?(seeds.indexOf(g.home)<seeds.indexOf(g.away)?g.home:g.away):(g.homeScore>g.awayScore?g.home:g.away);run("INSERT INTO matchups(league,week,home,away,stage) VALUES(?,?,?,?,'FINAL')",id,v.weeks+2,winner(semis[0]),winner(semis[1]));audit(user.id,'playoffs.advance',{league:id});
   }else if(action==='season-archive'){
    manager();const view=seasonView(id);if(one("SELECT 1 FROM claims WHERE league_id=? AND status='PENDING'",id)||one('SELECT 1 FROM waiver_runs WHERE league=?',id)||one("SELECT 1 FROM trades WHERE league=? AND status='PENDING' AND expires>?",id,Date.now()))fail(409,'Resolve pending claims, waiver deadlines and active trade offers before archiving');if(!view||view.archived||(view.playoffs===4&&!view.schedule.some(g=>g.stage==='FINAL'))||view.schedule.some(g=>g.homeScore===null||g.awayScore===null))fail(409,'Complete every matchup before archiving');run('UPDATE seasons SET archived=1 WHERE league=?',id);audit(user.id,'season.archive',{league:id});
   }else if(action==='season-rollover'){
    manager();const season=one('SELECT * FROM seasons WHERE league=?',id);if(!season?.archived)fail(409,'Archive this season first');if(one('SELECT 1 FROM season_rollovers WHERE previous=?',id))fail(409,'A next-season league already exists');const year=integer(b.year,season.year+1,2100),next=randomUUID(),settings=JSON.parse(league.settings);run('INSERT INTO leagues VALUES(?,?,?,?,?,0)',next,(league.name.slice(0,70)+' '+year),user.id,randomBytes(6).toString('hex'),league.settings);for(const owner of members(id))run('INSERT INTO members VALUES(?,?,?)',next,owner,settings.faab);run('INSERT INTO league_formats(league,config) SELECT ?,config FROM league_formats WHERE league=?',next,id);run('INSERT INTO season_rollovers VALUES(?,?)',id,next);audit(user.id,'season.rollover',{league:id,next,year});notify(members(id),next,'season.created',{year});result={ok:true,nextLeague:next};
   }else if(action==='roster-adjust'){
    manager();noDraft(id);const reason=text(b.reason,500);if(reason.length<10)fail(400,'Explain the correction in at least 10 characters');if(typeof b.player!=='string'||!Object.hasOwn(positions,b.player))fail(400,'Unsupported player');const owner=b.owner||null;if(owner&&!members(id).includes(owner))fail(400,'Choose a league member');const prior=one('SELECT user_id FROM ownership WHERE league_id=? AND player=?',id,b.player)?.user_id;if(owner&&prior!==owner&&roster(id,owner).length>=16)fail(409,'Destination roster is full');if(!canDrop(id,b.player))fail(409,'Bench the player in all open weeks before correcting ownership');run('DELETE FROM ownership WHERE league_id=? AND player=?',id,b.player);if(owner)run('INSERT INTO ownership VALUES(?,?,?)',id,b.player,owner);audit(user.id,'roster.correction',{league:id,player:b.player,owner,reason});notify([...new Set([prior,owner].filter(Boolean))],id,'roster.corrected',{player:b.player,reason});
   }else if(action==='message-report'){
    const message=integer(b.message,1,Number.MAX_SAFE_INTEGER),reason=text(b.reason,500);if(!one('SELECT 1 FROM league_messages WHERE id=? AND league=?',message,id))fail(404,'Message not found');run('INSERT OR IGNORE INTO message_reports(league,message,reporter,reason) VALUES(?,?,?,?)',id,message,user.id,reason);notify([league.owner_id],id,'moderation.report',{message});
   }else if(action==='report-resolve'){
    manager();const report=one('SELECT * FROM message_reports WHERE id=? AND league=?',integer(b.id,1,Number.MAX_SAFE_INTEGER),id);if(!report)fail(404,'Report not found');run('UPDATE message_reports SET status=? WHERE id=?',next(REPORT,report.status||'OPEN','resolve','Report is already resolved'),report.id);audit(user.id,'report.resolve',{league:id,id:report.id});
   }else if(action==='block-member'){
    if(typeof b.member!=='string'||b.member===user.id||!members(id).includes(b.member)||typeof b.blocked!=='boolean')fail(400,'Choose another member and block state');if(b.blocked)run('INSERT OR IGNORE INTO blocked_members VALUES(?,?,?)',id,user.id,b.member);else run('DELETE FROM blocked_members WHERE league=? AND owner=? AND blocked=?',id,user.id,b.member);
   }
  });send(status,result);return true;
 }
 return {handle,tick,noDraft,pendingAllowed,notify,seasonView};
}
