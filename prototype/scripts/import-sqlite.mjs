// Copies an old SQLite Playbook database into an empty Postgres one, all or nothing. The old file is only read.
import {DatabaseSync} from 'node:sqlite';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {openDatabase} from '../backend/db.mjs';

const batchRows=1000,batchChars=4e6;

export async function importSqlite(db,file){
 const old=new DatabaseSync(file,{readOnly:true});
 try{
  const version=old.prepare('PRAGMA user_version').get().user_version;
  return await db.transaction(async()=>{
   if(await db.one('SELECT 1 FROM users LIMIT 1'))throw Error('The new database already has accounts. Import only into an empty one.');
   let total=0;
   // Creation order, so rows arrive after the rows they point to.
   for(const {name} of await db.all("SELECT relname AS name FROM pg_class WHERE relkind='r' AND relnamespace='public'::regnamespace AND relname<>'schema_migrations' ORDER BY oid")){
    const had=new Set(old.prepare('SELECT name FROM pragma_table_info(?)').all(name).map(c=>c.name));
    const columns=(await db.all("SELECT column_name AS name FROM information_schema.columns WHERE table_schema='public' AND table_name=? AND is_generated='NEVER' ORDER BY ordinal_position",name)).map(c=>c.name).filter(c=>had.has(c));
    if(!columns.length)continue;
    const list=columns.map(c=>`"${c}"`).join(',');
    let batch=[],chars=0,copied=0;
    const save=async()=>{
     if(batch.length)copied+=await db.run(`INSERT INTO "${name}"(${list}) SELECT ${list} FROM json_populate_recordset(NULL::"${name}",?::json)`,'['+batch.join(',')+']');
     batch=[];chars=0;
    };
    for(const row of old.prepare(`SELECT ${list} FROM "${name}"`).iterate()){
     const json=JSON.stringify(row);
     batch.push(json);chars+=json.length;
     if(batch.length>=batchRows||chars>=batchChars)await save();
    }
    await save();
    const expected=old.prepare(`SELECT count(*) n FROM "${name}"`).get().n;
    if(copied!==expected)throw Error(`${name}: copied ${copied} of ${expected} rows`);
    total+=copied;
   }
   for(const {table_name:name} of await db.all("SELECT table_name FROM information_schema.columns WHERE table_schema='public' AND is_identity='YES'"))
    await db.one(`SELECT setval(pg_get_serial_sequence('${name}','id'),(SELECT coalesce(max(id),0)+1 FROM "${name}"),false)`);
   // What the old SQLite upgrade steps filled in.
   await db.run("UPDATE audit SET league=detail::jsonb->>'league' WHERE league IS NULL AND detail IS JSON OBJECT");
   await db.run('UPDATE sessions SET created=coalesce(created,expires-28800000),last_seen=coalesce(last_seen,?)',Date.now());
   if(version<5)await db.run("UPDATE assistant_preferences SET model='claude-opus-5-6' WHERE mode='cli' AND provider='claude' AND model='claude-opus-5-5'");
   return total;
  },'schema');
 }finally{old.close();}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 if(!process.argv[2])throw Error('Usage: npm run import:sqlite -- OLD_FILE');
 const db=await openDatabase();
 try{console.log('Imported',await importSqlite(db,process.argv[2]),'rows');}finally{await db.close();}
}
