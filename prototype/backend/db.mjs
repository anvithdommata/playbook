import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
export function openDatabase(file=process.env.DATABASE_PATH||'data/playbook.sqlite'){
 mkdirSync(path.dirname(file),{recursive:true});const db=new DatabaseSync(file);
 db.exec(`PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
 CREATE TABLE IF NOT EXISTS users(id TEXT PRIMARY KEY,email TEXT UNIQUE NOT NULL,password TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'USER' CHECK(role IN ('USER','ADMIN')),verified INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS sessions(hash TEXT PRIMARY KEY,user_id TEXT REFERENCES users(id),expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS leagues(id TEXT PRIMARY KEY,name TEXT NOT NULL,owner_id TEXT REFERENCES users(id),code TEXT UNIQUE NOT NULL,settings TEXT NOT NULL,simulation INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS members(league_id TEXT REFERENCES leagues(id),user_id TEXT REFERENCES users(id),faab INTEGER NOT NULL CHECK(faab>=0),PRIMARY KEY(league_id,user_id));
 CREATE TABLE IF NOT EXISTS claims(id TEXT PRIMARY KEY,league_id TEXT REFERENCES leagues(id),user_id TEXT REFERENCES users(id),player TEXT NOT NULL,bid INTEGER NOT NULL CHECK(bid>=0),status TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS ownership(league_id TEXT REFERENCES leagues(id),player TEXT,user_id TEXT REFERENCES users(id),PRIMARY KEY(league_id,player));
 CREATE TABLE IF NOT EXISTS sheets(user_id TEXT REFERENCES users(id),name TEXT,players TEXT NOT NULL,PRIMARY KEY(user_id,name));
 CREATE TABLE IF NOT EXISTS audit(id INTEGER PRIMARY KEY,actor TEXT,action TEXT,detail TEXT,created INTEGER);
 CREATE TABLE IF NOT EXISTS model_configs(id INTEGER PRIMARY KEY,actor TEXT,version TEXT UNIQUE,config TEXT,created INTEGER);
 `);return db;
}
