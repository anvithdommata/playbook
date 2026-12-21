function addColumn(db,table,name,type){
 const columns=db.prepare(`PRAGMA table_xinfo(${table})`).all();
 if(!columns.some(c=>c.name===name))db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`);
}

function initialSchema(db){
 db.exec(`
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'USER' CHECK(role IN ('USER','ADMIN')),verified INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS leagues(id TEXT PRIMARY KEY,name TEXT NOT NULL,owner_id TEXT REFERENCES users(id),code TEXT UNIQUE NOT NULL,settings TEXT NOT NULL,simulation INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS members(league_id TEXT REFERENCES leagues(id),user_id TEXT REFERENCES users(id),faab INTEGER NOT NULL CHECK(faab>=0),PRIMARY KEY(league_id,user_id));
 CREATE TABLE IF NOT EXISTS claims(id TEXT PRIMARY KEY,league_id TEXT REFERENCES leagues(id),user_id TEXT REFERENCES users(id),player TEXT NOT NULL,bid INTEGER NOT NULL CHECK(bid>=0),status TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS ownership(league_id TEXT REFERENCES leagues(id),player TEXT,user_id TEXT REFERENCES users(id),PRIMARY KEY(league_id,player));
 CREATE TABLE IF NOT EXISTS sheets(user_id TEXT REFERENCES users(id),name TEXT,players TEXT NOT NULL,PRIMARY KEY(user_id,name));
 CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,detail TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS model_configs(id INTEGER PRIMARY KEY,actor TEXT,version TEXT UNIQUE,config TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS identity_tokens(hash TEXT PRIMARY KEY,owner TEXT,purpose TEXT,expires INTEGER);
 CREATE TABLE IF NOT EXISTS mfa(owner TEXT PRIMARY KEY,secret TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0,last_step INTEGER NOT NULL DEFAULT -1);
 CREATE TABLE IF NOT EXISTS drafts(league TEXT PRIMARY KEY,state TEXT NOT NULL);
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
 CREATE TABLE IF NOT EXISTS board_notes(owner TEXT,player TEXT,tier INTEGER,note TEXT,PRIMARY KEY(owner,player));
 CREATE TABLE IF NOT EXISTS lineups(league TEXT,owner TEXT,week INTEGER,player TEXT,slot TEXT,PRIMARY KEY(league,owner,week,player),UNIQUE(league,owner,week,slot));
 CREATE TABLE IF NOT EXISTS league_weeks(league TEXT,week INTEGER,locks_at INTEGER NOT NULL,PRIMARY KEY(league,week));
 CREATE TABLE IF NOT EXISTS league_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,league TEXT NOT NULL,author TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL,deleted INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS message_page ON league_messages(league,id);
 CREATE TABLE IF NOT EXISTS trades(id TEXT PRIMARY KEY,league TEXT NOT NULL,sender TEXT NOT NULL,recipient TEXT NOT NULL,give_players TEXT NOT NULL,take_players TEXT NOT NULL,status TEXT NOT NULL,expires INTEGER NOT NULL,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS player_comments(id INTEGER PRIMARY KEY AUTOINCREMENT,league TEXT,player TEXT,author TEXT,body TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS watchlists(owner TEXT,player TEXT,PRIMARY KEY(owner,player));
 CREATE TABLE IF NOT EXISTS league_formats(league TEXT PRIMARY KEY,config TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS reserve_authorizations(league TEXT,week INTEGER,player TEXT,reason TEXT,actor TEXT,created INTEGER,PRIMARY KEY(league,week,player));
 CREATE TABLE IF NOT EXISTS catalog_versions(id INTEGER PRIMARY KEY,provider TEXT,version TEXT UNIQUE,as_of TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS player_catalog(id TEXT PRIMARY KEY,name TEXT,position TEXT,team TEXT,source INTEGER REFERENCES catalog_versions(id));
 CREATE TABLE IF NOT EXISTS player_identity(player TEXT PRIMARY KEY,sleeper TEXT UNIQUE,gsis TEXT,espn TEXT,status TEXT,injury TEXT,as_of TEXT);
 CREATE TABLE IF NOT EXISTS assistant_token_events(id INTEGER PRIMARY KEY,user_id TEXT NOT NULL,at INTEGER NOT NULL,tokens INTEGER NOT NULL,byo INTEGER NOT NULL DEFAULT 0,settled INTEGER NOT NULL DEFAULT 0);
 CREATE INDEX IF NOT EXISTS assistant_token_events_user_at ON assistant_token_events(user_id,at);
 CREATE TABLE IF NOT EXISTS assistant_usage(user_id TEXT,day TEXT,requests INTEGER NOT NULL DEFAULT 0,input_tokens INTEGER NOT NULL DEFAULT 0,output_tokens INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(user_id,day));
 CREATE TABLE IF NOT EXISTS assistant_rate_windows(user_id TEXT,minute INTEGER,requests INTEGER NOT NULL,PRIMARY KEY(user_id,minute));
 CREATE TABLE IF NOT EXISTS assistant_credentials(user_id TEXT PRIMARY KEY,provider TEXT NOT NULL,model TEXT NOT NULL,secret TEXT NOT NULL,hint TEXT NOT NULL,source TEXT NOT NULL,updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS assistant_oauth(user_id TEXT PRIMARY KEY,verifier TEXT NOT NULL,created INTEGER NOT NULL);
 `);
 addColumn(db,'claims','drop_player','TEXT');
 addColumn(db,'claims','priority','INTEGER NOT NULL DEFAULT 0');
}

function leagueIndexes(db){
 addColumn(db,'audit','league','TEXT');
 db.exec(`
  UPDATE audit SET league=json_extract(detail,'$.league') WHERE league IS NULL AND json_valid(detail);
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires);
  CREATE INDEX IF NOT EXISTS claims_status ON claims(league_id,status);
  CREATE INDEX IF NOT EXISTS ownership_user ON ownership(league_id,user_id);
  CREATE INDEX IF NOT EXISTS notifications_owner ON notifications(owner,id);
  CREATE INDEX IF NOT EXISTS trades_status ON trades(league,status);
  CREATE INDEX IF NOT EXISTS audit_league ON audit(league,id);
 `);
}

function deadlines(db){
 addColumn(db,'sessions','created','INTEGER');
 addColumn(db,'sessions','last_seen','INTEGER');
 db.prepare('UPDATE sessions SET created=expires-28800000,last_seen=? WHERE created IS NULL').run(Date.now());
 // Keep the index synchronized even when a maintenance tool edits the JSON directly.
 addColumn(db,'drafts','due_at',`INTEGER GENERATED ALWAYS AS (
  CASE WHEN NOT json_valid(state) THEN 0
   WHEN json_extract(state,'$.status')='ACTIVE' AND NOT coalesce(json_extract(state,'$.stalled'),0)
   THEN json_extract(state,'$.deadline') END
 ) VIRTUAL`);
 db.exec('CREATE INDEX IF NOT EXISTS drafts_due ON drafts(due_at) WHERE due_at IS NOT NULL');
}

function apply(db,steps){
 const version=()=>db.prepare('PRAGMA user_version').get().user_version;
 if(version()===steps.length)return;
 db.exec('BEGIN IMMEDIATE');
 try{
  const current=version();
  if(current>steps.length)throw Error('Unsupported newer database version');
  for(let i=current;i<steps.length;i++){
   steps[i](db);
   db.exec(`PRAGMA user_version=${i+1}`);
  }
  db.exec('COMMIT');
 }catch(error){
  db.exec('ROLLBACK');
  throw error;
 }
}

function assistantPreferences(db){
 db.exec(`CREATE TABLE IF NOT EXISTS assistant_preferences(
  user_id TEXT PRIMARY KEY, mode TEXT NOT NULL, provider TEXT, model TEXT, effort TEXT, updated INTEGER NOT NULL
 )`);
}

function upgradeClaudeOpus(db){
 db.exec(`UPDATE assistant_preferences SET model='claude-opus-5-6'
  WHERE mode='cli' AND provider='claude' AND model='claude-opus-5-5'`);
}

export function migrate(db){
 apply(db,[initialSchema,leagueIndexes,deadlines,assistantPreferences,upgradeClaudeOpus]);
}

// The live collector has its own SQLite file and version sequence.
export function migrateQuota(db){
 db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000');
 apply(db,[db=>db.exec(`
  CREATE TABLE IF NOT EXISTS quota(day TEXT PRIMARY KEY,used INTEGER NOT NULL,remaining INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS ticks(id TEXT PRIMARY KEY,day TEXT,at INTEGER);
 `)]);
}
