import assert from 'node:assert/strict';
import {createApi} from './backend/api.mjs';
import {createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDatabase} from './backend/db.mjs';

const dir=mkdtempSync(join(tmpdir(),'playbook-upgrade-'));
const file=join(dir,'old.sqlite');
let db=new DatabaseSync(file);
try{
 db.exec(`
  CREATE TABLE users(id TEXT PRIMARY KEY,email TEXT UNIQUE,password TEXT,role TEXT,verified INTEGER,created INTEGER);
  INSERT INTO users VALUES('u','old@example.test','unused','USER',1,0);
  CREATE TABLE audit(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,detail TEXT,created INTEGER);
  CREATE TABLE sessions(hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),expires INTEGER NOT NULL);
  CREATE TABLE claims(id TEXT PRIMARY KEY,league_id TEXT REFERENCES leagues(id),user_id TEXT REFERENCES users(id),player TEXT NOT NULL,bid INTEGER NOT NULL CHECK(bid>=0),status TEXT NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE drafts(league TEXT PRIMARY KEY,state TEXT NOT NULL);
  INSERT INTO audit VALUES(1,'u','draft.pick','{"league":"l"}',1);
  INSERT INTO drafts VALUES('l','{"status":"ACTIVE","deadline":42}');
 `);
 const now=Date.now(),token='a'.repeat(64);
 db.prepare("INSERT INTO sessions VALUES(?,'u',?)").run(createHash('sha256').update(token).digest('hex'),now+3*3600000);
 db.close();
 db=openDatabase(file);
 const read=sql=>db.prepare(sql).get();
 assert.equal(read('PRAGMA user_version').user_version,5);
 db.exec("INSERT INTO assistant_preferences VALUES('u','cli','codex','','low',1)");
 assert.equal(read('SELECT league FROM audit').league,'l');
 assert.equal(read('SELECT due_at FROM drafts').due_at,42);
 const session=read('SELECT created,last_seen FROM sessions');
 assert.equal(session.created,now-5*3600000);
 assert.ok(session.last_seen>=now);
 const api=createApi(db);
 api.tick();
 let response;
 await api({method:'GET',headers:{cookie:'pb_session='+token},socket:{remoteAddress:'127.0.0.1'}},
  {writeHead(){},end(data){response=JSON.parse(data)}},new URL('http://localhost/api/auth/me'));
 assert.equal(response.user.id,'u');
 db.prepare('SELECT priority,drop_player FROM claims').all();
 const version=read('PRAGMA schema_version').schema_version;
 db.exec(`PRAGMA user_version=4;
  INSERT INTO assistant_preferences VALUES('opus','cli','claude','claude-opus-5-5','high',1),
   ('other','cli','claude','claude-sonnet-5-5','low',2),
   ('byom','byom','claude','claude-opus-5-5','high',3),
   ('different','cli','other','claude-opus-5-5','high',4);
  INSERT INTO audit(actor,action,detail,created) VALUES('opus','assistant.provider.select','{"model":"claude-opus-5-5"}',1);
  INSERT INTO assistant_usage VALUES('opus','2026-01-01',1,3,7);
  INSERT INTO assistant_token_events VALUES(1,'opus',1,10,1,1)`);
 const history=()=>['audit','assistant_usage','assistant_token_events'].map(table=>db.prepare('SELECT * FROM '+table+' ORDER BY rowid').all());
 const before=history();
 const preferences=()=>db.prepare('SELECT * FROM assistant_preferences ORDER BY user_id').all();
 const expected=preferences();
 expected.find(row=>row.user_id==='opus').model='claude-opus-5-6';
 db.close();
 db=openDatabase(file);
 assert.equal(read('PRAGMA user_version').user_version,5);
 assert.deepEqual(preferences(),expected);
 assert.deepEqual(history(),before);
 db.close();
 db=openDatabase(file);
 assert.equal(read('PRAGMA schema_version').schema_version,version);
 assert.equal(read('PRAGMA user_version').user_version,5);
 assert.deepEqual(preferences(),expected);
 assert.deepEqual(history(),before);
 assert.equal(read("SELECT provider FROM assistant_preferences WHERE user_id='u'").provider,'codex');
 assert.equal(read('SELECT total_changes() n').n,0);
 assert.equal(read('PRAGMA integrity_check').integrity_check,'ok');
 console.log('Legacy upgrade and repeat open passed');
}finally{
 if(db.isOpen)db.close();
 rmSync(dir,{recursive:true,force:true});
}
