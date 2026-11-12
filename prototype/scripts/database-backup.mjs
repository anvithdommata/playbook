import {DatabaseSync} from 'node:sqlite';
import {existsSync,mkdirSync,copyFileSync,constants} from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

export function validateDatabase(file){
 if(!existsSync(file))throw Error('Database file does not exist');const db=new DatabaseSync(file);try{if(db.prepare('PRAGMA quick_check').get().quick_check!=='ok'||db.prepare('PRAGMA foreign_key_check').all().length)throw Error('Database integrity check failed');if(!db.prepare("SELECT 1 FROM sqlite_master WHERE name='users'").get())throw Error('Not a Playbook database');}finally{db.close();}
}
export function backupDatabase(source,destination){
 if(!existsSync(source))throw Error('Source database does not exist');if(path.resolve(source)===path.resolve(destination)||existsSync(destination))throw Error('Choose a new destination; existing files are never overwritten');mkdirSync(path.dirname(destination),{recursive:true});const db=new DatabaseSync(source);try{db.prepare('VACUUM INTO ?').run(path.resolve(destination));}finally{db.close();}validateDatabase(destination);
}
export function restoreToNewDatabase(source,destination){
 validateDatabase(source);if(path.resolve(source)===path.resolve(destination)||existsSync(destination))throw Error('Restore requires a new destination; stop the app and choose a new DATABASE_PATH');mkdirSync(path.dirname(destination),{recursive:true});copyFileSync(source,destination,constants.COPYFILE_EXCL);validateDatabase(destination);
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){const [action,source,destination]=process.argv.slice(2);if(!source||!destination||!['backup','restore-new'].includes(action))throw Error('Usage: node scripts/database-backup.mjs backup|restore-new source.sqlite new-destination.sqlite');if(action==='backup')backupDatabase(source,destination);else restoreToNewDatabase(source,destination);console.log('Database snapshot validated. Keep backups private; they contain account and league data.');}
