// Backs up the embedded local database; stop the app first. A Postgres server uses pg_dump (see LOCAL-PLATFORM.md).
import {PGlite} from '@electric-sql/pglite';
import {existsSync,mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {lockDirectory} from '../backend/db.mjs';

const snapshot=file=>new Blob([readFileSync(file)],{type:'application/gzip'});
const refuse=file=>{if(existsSync(file))throw Error('Choose a new destination; existing files are never overwritten');};

/** Loads the snapshot into a throwaway database and checks that it is a Playbook one. */
export async function validateBackup(file){
 const db=await PGlite.create({loadDataDir:snapshot(file)});
 try{return (await db.query('SELECT (SELECT max(version) FROM schema_migrations)::int AS version,(SELECT count(*) FROM users)::int AS users')).rows[0];}
 finally{await db.close();}
}
export async function backupDatabase(source,destination){
 refuse(destination);
 if(!existsSync(path.join(source,'PG_VERSION')))throw Error('No Playbook database in '+source);
 const unlock=lockDirectory(source);
 try{
  const db=await PGlite.create({dataDir:source});
  try{
   mkdirSync(path.dirname(path.resolve(destination)),{recursive:true});
   writeFileSync(destination,Buffer.from(await (await db.dumpDataDir('gzip')).arrayBuffer()),{flag:'wx'});
  }finally{await db.close();}
 }finally{unlock();}
 return validateBackup(destination);
}
export async function restoreToNewDatabase(source,destination){
 refuse(destination);
 const contents=await validateBackup(source);
 await (await PGlite.create({dataDir:destination,loadDataDir:snapshot(source)})).close();
 return contents;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const [action,source,destination]=process.argv.slice(2),work={backup:backupDatabase,'restore-new':restoreToNewDatabase}[action];
 if(!work||!destination)throw Error('Usage: node scripts/database-backup.mjs backup DATABASE_FOLDER NEW_FILE.tar.gz | restore-new FILE.tar.gz NEW_FOLDER');
 console.log('Snapshot checked:',await work(source,destination),'Keep backups private; they contain account and league data.');
}
