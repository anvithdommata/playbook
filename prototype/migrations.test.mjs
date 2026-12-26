import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApi} from './backend/api.mjs';
import {openDatabase} from './backend/db.mjs';
import {migrate,requireCurrentSchema} from './backend/migrations.mjs';
import {importSqlite} from './scripts/import-sqlite.mjs';

const dir=mkdtempSync(join(tmpdir(),'playbook-upgrade-')),file=join(dir,'old.sqlite'),target=join(dir,'postgres');
let db;
try{
 // Schema steps run once, repeat safely, and refuse a database this code does not know.
 db=await openDatabase(':memory:',{migrations:'none'});
 await assert.rejects(requireCurrentSchema(db),/npm run migrate/);
 await migrate(db);await requireCurrentSchema(db);
 const steps=()=>db.all('SELECT * FROM schema_migrations ORDER BY version'),first=await steps();
 await migrate(db);
 assert.deepEqual(await steps(),first);
 await db.run('INSERT INTO schema_migrations VALUES(?,?)',99,1);
 await assert.rejects(migrate(db),/newer/);
 await db.close();

 // An old, partly upgraded SQLite file comes across unchanged apart from the old upgrade rules.
 const now=Date.now(),token='a'.repeat(64),old=new DatabaseSync(file);
 old.exec(`PRAGMA user_version=4;
  CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT UNIQUE,password TEXT,role TEXT,verified INTEGER,created INTEGER);
  INSERT INTO users VALUES('u','old@example.test','unused','USER',1,0);
  CREATE TABLE audit(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,detail TEXT,created INTEGER);
  INSERT INTO audit VALUES(7,'u','draft.pick','{"league":"l"}',1),(8,'u','note','not json',2);
  CREATE TABLE sessions(hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),expires INTEGER NOT NULL);
  CREATE TABLE claims(id TEXT PRIMARY KEY,league_id TEXT,user_id TEXT,player TEXT NOT NULL,bid INTEGER NOT NULL,status TEXT NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE drafts(league TEXT PRIMARY KEY,state TEXT NOT NULL);
  INSERT INTO drafts VALUES('l','{"status":"ACTIVE","deadline":42}');
  CREATE TABLE assistant_preferences(user_id TEXT PRIMARY KEY,mode TEXT NOT NULL,provider TEXT,model TEXT,effort TEXT,updated INTEGER NOT NULL);
  INSERT INTO assistant_preferences VALUES('opus','cli','claude','claude-opus-5-5','high',1),
   ('other','cli','claude','claude-sonnet-5-5','low',2),('byom','byom','claude','claude-opus-5-5','high',3),('different','cli','other','claude-opus-5-5','high',4);
  CREATE TABLE league_messages(id INTEGER PRIMARY KEY,league TEXT NOT NULL,author TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,deleted INTEGER NOT NULL DEFAULT 0);`);
 old.prepare("INSERT INTO sessions VALUES(?,'u',?)").run(createHash('sha256').update(token).digest('hex'),now+3*3600000);
 const message=old.prepare('INSERT INTO league_messages VALUES(?,?,?,?,?,0)'),body='"quotes" \\ 🏈 line\nbreak';
 for(let i=1;i<=2500;i++)message.run(i,'l','u',body,i);
 const preferences=old.prepare('SELECT * FROM assistant_preferences ORDER BY user_id').all().map(r=>({...r}));
 preferences.find(r=>r.user_id==='opus').model='claude-opus-5-6';
 old.close();
 const before=readFileSync(file);
 db=await openDatabase(target);
 await importSqlite(db,file);
 assert.deepEqual(readFileSync(file),before,'the old file is only read');
 assert.deepEqual(await db.all('SELECT league FROM audit ORDER BY id'),[{league:'l'},{league:null}]);
 assert.equal((await db.one('SELECT due_at FROM drafts')).due_at,42);
 assert.deepEqual(await db.all('SELECT * FROM assistant_preferences ORDER BY user_id'),preferences);
 assert.deepEqual(await db.one('SELECT count(*) n,min(body) body FROM league_messages'),{n:2500,body});
 await db.run("INSERT INTO audit(actor,action,detail,created) VALUES('u','next','{}',3)");
 assert.equal((await db.one("SELECT id FROM audit WHERE action='next'")).id,9,'new rows continue after the old IDs');
 const session=await db.one('SELECT created,last_seen FROM sessions');
 assert.equal(session.created,now-5*3600000);assert.ok(session.last_seen>=now);
 await assert.rejects(importSqlite(db,file),/already has accounts/);
 // The old sign-in still works after a restart.
 await db.close();db=await openDatabase(target);
 const api=await createApi(db);await api.tick();
 let response;
 await api({method:'GET',headers:{cookie:'pb_session='+token},socket:{remoteAddress:'127.0.0.1'}},
  {writeHead(){},end(data){response=JSON.parse(data)}},new URL('http://localhost/api/auth/me'));
 assert.equal(response.user.id,'u');
 await db.close();

 // A failed import leaves nothing behind.
 const broken=new DatabaseSync(file);broken.exec('PRAGMA foreign_keys=OFF');broken.exec("INSERT INTO sessions VALUES('x','missing',1)");broken.close();
 db=await openDatabase(':memory:');
 await assert.rejects(importSqlite(db,file));
 assert.equal((await db.one('SELECT count(*) n FROM users')).n,0);
 console.log('PASS: schema steps, SQLite import, repeat open and failed-import rollback.');
}finally{
 if(db?.isOpen)await db.close();
 rmSync(dir,{recursive:true,force:true});
}
