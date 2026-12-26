// Two app servers sharing one real Postgres. Needs TEST_DATABASE_URL (a server where databases may be created).
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import http from 'node:http';
import {createApi} from './backend/api.mjs';
import {openDatabase} from './backend/db.mjs';
import {createCatalogIndex} from './backend/catalog-index.mjs';
import {steps} from './backend/migrations.mjs';
const STEPS=steps.length;

const adminUrl=process.env.TEST_DATABASE_URL;
if(!adminUrl)throw Error('Set TEST_DATABASE_URL to a throwaway Postgres server');
const name='playbook_test_'+randomBytes(4).toString('hex'),url=new URL(adminUrl);url.pathname='/'+name;
const admin=await openDatabase(adminUrl,{max:1,migrations:'none'});
await admin.exec(`CREATE DATABASE ${name}`);
const pools=[],servers=[],POOL=4;
try{
 await assert.rejects(openDatabase(url.href),/npm run migrate/,'an app server refuses a database that is not migrated');
 const twins=await Promise.all([1,2].map(()=>openDatabase(url.href,{max:1,migrations:'apply'})));
 assert.deepEqual(await twins[0].one('SELECT count(*) n,max(version) last FROM schema_migrations'),{n:STEPS,last:STEPS},'two deploy jobs apply each step once');
 await Promise.all(twins.map(d=>d.close()));

 // Enough players for a full draft and separate free agents.
 const seed=await openDatabase(url.href,{max:1}),version=await seed.one("INSERT INTO catalog_versions(provider,version,as_of,created) VALUES('test','v1','2026-09-01',1) RETURNING id");
 for(let i=0;i<120;i++)await seed.run('INSERT INTO player_catalog VALUES(?,?,?,?,?)','test_'+i,'Player '+i,['QB','RB','WR','TE'][i%4],'BUF',version.id);
 await seed.close();

 const apis=[];
 for(let i=0;i<2;i++){
  const db=await openDatabase(url.href,{max:POOL}),server=http.createServer();pools.push(db);servers.push(server);
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port,api=await createApi(db,{origin});
  server.on('request',(q,s)=>api(q,s,new URL(q.url,origin)));apis.push({api,origin});
 }
 const [db]=pools,count=async(sql,...a)=>(await db.one('SELECT count(*) n FROM '+sql,...a)).n;
 const users=Array.from({length:16},(_,i)=>'u'+String(i).padStart(2,'0')),token=id=>createHash('sha256').update(id).digest('hex');
 for(const id of users){
  await db.run('INSERT INTO users VALUES(?,?,?,?,?,?)',id,id+'@example.test','unused','USER',1,Date.now());
  await db.run('INSERT INTO sessions(hash,user_id,expires) VALUES(?,?,?)',createHash('sha256').update(token(id)).digest('hex'),id,Date.now()+3600000);
 }
 const call=async(server,path,body,user)=>{
  const {origin}=apis[server];
  const r=await fetch(origin+'/api'+path,{method:body===undefined?'GET':'POST',headers:{Origin:origin,'Content-Type':'application/json',...user&&{Cookie:'pb_session='+token(user)}},body:body===undefined?undefined:JSON.stringify(body)});
  return {status:r.status,body:await r.json()};
 };
 const statuses=async work=>(await Promise.all(work)).map(r=>r.status).sort();

 // The same new account on both servers at once.
 const account={email:'twice@example.test',password:'a long test password'};
 const signups=await statuses([0,1].map(s=>call(s,'/auth/register',account)));
 assert.equal(await count("users WHERE email='twice@example.test'"),1,'one account, got '+signups);

 // Sixteen people race for a 12-team league.
 const created=await call(0,'/leagues',{name:'Race'},users[0]);assert.equal(created.status,201,JSON.stringify(created.body));
 const league=created.body;
 const joins=await statuses(users.slice(1).map((u,i)=>call(i%2,'/leagues/join',{code:league.code},u)));
 assert.equal(await count('members WHERE league_id=?',league.id),12,'the league stops at 12: '+joins);
 const teams=(await db.all('SELECT user_id FROM members WHERE league_id=? ORDER BY user_id',league.id)).map(r=>r.user_id);
 const base='/leagues/'+league.id;

 // The same draft turn is sent to both servers.
 assert.equal((await call(0,base+'/draft-start',{rounds:2,clock:60},users[0])).status,200);
 const players=(await createCatalogIndex(db)).ids().filter(id=>id.startsWith('test_'));
 for(let i=0;i<5;i++){
  const state=(await call(0,base+'/draft-state',undefined,users[0])).body;
  const picks=[0,1,0,1].map((s,k)=>call(s,base+'/draft-pick',{revision:state.draft.revision,player:players[i*4+k]},state.onClock));
  assert.deepEqual(await statuses(picks),[200,409,409,409]);
  assert.equal(await count('ownership WHERE league_id=?',league.id),i+1);
 }

 // Both servers' workers wake up for the same overdue waivers in many leagues, while members keep changing claims.
 const LEAGUES=40,free=players.slice(30,36),ids=Array.from({length:LEAGUES},(_,i)=>'w'+i);
 for(const id of ids){
  await db.run("INSERT INTO leagues VALUES(?,?,?,?,'{}',0)",id,id,teams[0],'code-'+id);
  for(const t of teams)await db.run('INSERT INTO members VALUES(?,?,100)',id,t);
  let k=0;for(const t of teams)for(let c=0;c<3;c++)await db.run("INSERT INTO claims(id,league_id,user_id,player,bid,status,created,priority) VALUES(?,?,?,?,?,'PENDING',?,?)",`${id}-${k}`,id,t,free[k%free.length],40+(k*7)%30,k++,c);
  await db.run('INSERT INTO waiver_runs VALUES(?,1)',id);
 }
 const total=LEAGUES*teams.length*3;
 for(let i=0;i<60&&await count('waiver_runs');i++){
  await Promise.all([...apis.map(a=>a.api.tick()),call(i%2,`/leagues/${ids[i%LEAGUES]}/claim-cancel`,{id:ids[i%LEAGUES]+'-0'},teams[0])]);
 }
 assert.equal(await count('waiver_runs'),0,'every league settled');
 assert.equal(await count("claims WHERE league_id LIKE 'w%'"),total);
 assert.equal(await count("claims WHERE league_id LIKE 'w%' AND status='PENDING'"),0);
 assert.equal(await count("audit WHERE action='waiver.resolve' AND league LIKE 'w%'"),LEAGUES,'each league settled once');
 assert.equal(await count("audit WHERE action='worker.failure'"),0);
 assert.equal(await count("(SELECT 1 FROM claims WHERE status='WON' GROUP BY league_id,player HAVING count(*)>1) d"),0,'no player awarded twice');
 assert.equal(await count("claims c WHERE status='WON' AND NOT EXISTS(SELECT 1 FROM ownership o WHERE o.league_id=c.league_id AND o.player=c.player AND o.user_id=c.user_id)"),0);
 assert.equal(await count("members m WHERE faab<>100-coalesce((SELECT sum(bid) FROM claims c WHERE c.league_id=m.league_id AND c.user_id=m.user_id AND status='WON'),0)"),0,'budgets match the winning bids');

 // The connection cap holds under a burst, and requests wait their turn instead of failing.
 let peak=0,watching=true;
 const watch=(async()=>{while(watching)peak=Math.max(peak,(await admin.one('SELECT count(*) n FROM pg_stat_activity WHERE datname=? AND backend_type=?',name,'client backend')).n);})();
 const burst=await statuses(Array.from({length:200},(_,i)=>call(i%2,'/leagues',undefined,teams[i%12])));
 watching=false;await watch;
 assert.ok(burst.every(s=>s===200),'burst: '+[...new Set(burst)]);
 assert.ok(peak<=POOL*2,'connections stay capped, saw '+peak);

 // Every connection is cut. The servers recover without a restart.
 await admin.all('SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=?',name);
 await new Promise(r=>setTimeout(r,200));
 assert.deepEqual(await statuses([0,1].map(s=>call(s,'/leagues',undefined,teams[0]))),[200,200]);
 console.log(`PASS: two servers on Postgres: sign-up, join and draft races, ${total} claims settled once, ${peak} connections at most, recovery after a cut.`);
}finally{
 for(const s of servers){s.closeAllConnections();await new Promise(r=>s.close(r));}
 for(const p of pools)await p.close();
 await admin.exec(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);await admin.close();
}
