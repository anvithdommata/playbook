import {migrate} from './migrations.mjs';
import {dataPath} from './data-path.mjs';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
export function openDatabase(file=process.env.DATABASE_PATH||dataPath('playbook.sqlite')){
 mkdirSync(path.dirname(file),{recursive:true});const db=new DatabaseSync(file);
 db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
 try{
  migrate(db);
  return db;
 }catch(error){
  db.close();
  throw error;
 }
}
