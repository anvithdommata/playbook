// Turns the three SQLite seeds in the pbseed volume into Postgres volumes, using the app's own importer.
// Usage: node load/seed-postgres.mjs   Env: IMAGE SEED (volume name prefix)
import { execFileSync } from 'node:child_process';
const image = process.env.IMAGE || 'playbook:postgres', docker = (...a) => execFileSync('docker', a, { encoding: 'utf8', maxBuffer: 1e8 }).trim();
for (const seed of ['season', 'waivers', 'draft']) {
  const volume = (process.env.SEED || 'pbseed-pg') + '-' + seed, started = Date.now();
  try { docker('volume', 'rm', '-f', volume); } catch {}
  docker('volume', 'create', volume);
  docker('run', '-d', '--name', 'pbseed-db', '--network', 'pbload', '--network-alias', 'db', '-e', 'POSTGRES_PASSWORD=load', '-v', volume + ':/var/lib/postgresql', 'postgres:18-alpine', '-c', 'max_wal_size=4GB');
  try {
    for (let i = 0; ; i++) { try { docker('exec', 'pbseed-db', 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'); break; } catch (e) { if (i > 60) throw e; await new Promise(r => setTimeout(r, 500)); } }
    const log = docker('run', '--rm', '-u', 'root', '--network', 'pbload', '-v', 'pbseed:/seed', '-e', 'DATABASE_URL=postgres://postgres:load@db:5432/postgres', image, 'sh', '-c', `node scripts/migrate.mjs && node --no-warnings scripts/import-sqlite.mjs /seed/${seed}.sqlite`);
    docker('exec', 'pbseed-db', 'psql', '-U', 'postgres', '-c', 'VACUUM ANALYZE');
    console.log(seed, log.split('\n').pop(), docker('exec', 'pbseed-db', 'psql', '-U', 'postgres', '-At', '-c', 'SELECT pg_size_pretty(pg_database_size(current_database()))'), (Date.now() - started) / 1000 + ' s');
    docker('stop', '-t', '60', 'pbseed-db');
  } finally { docker('rm', '-f', 'pbseed-db'); }
}
