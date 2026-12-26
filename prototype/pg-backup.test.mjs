import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {steps} from './backend/migrations.mjs';

// Run only db and backup, on a private network with disposable storage.
const id = 'pbbk-' + randomUUID().slice(0, 8);
const env = {...process.env, POSTGRES_PASSWORD: randomUUID(), BACKUP_DIR: '', ALERTMANAGER_URL: ''};
function docker(args, input, failure = false) {
  const result = spawnSync('docker', args, {input, env, encoding: 'utf8', timeout: 120000});
  if (result.error) throw result.error;
  if (failure) {
    assert.ok(result.status > 0, result.stderr);
    assert.match(result.stderr, failure);
  } else assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
const {services: {db, backup}} = JSON.parse(docker(['compose', 'config', '--format', 'json']));
delete backup.depends_on; // Seed using the actual migration steps below.
const config = JSON.stringify({
  services: {db, backup},
  networks: {default: {name: id}},
  volumes: {'postgres-data': {name: id + '-data'}, 'postgres-backups': {name: id + '-backups'}}
});
const compose = (...args) => docker(['compose', '-p', id, '-f', '-', ...args], config);
const sql = query => docker(['exec', '-i', id + '-db-1', 'psql', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-U', 'playbook'], query);
const shell = (script, failure) => docker(['exec', '-i', id + '-backup-1', 'sh', '-e'], script, failure);
const tables = ['schema_migrations', 'users', 'leagues', 'ownership', 'claims', 'waiver_runs', 'drafts'];
const rows = tables.map(t => `SELECT row_to_json(t)::text FROM ${t} t ORDER BY 1;`).join('\n');

try {
  compose('up', '-d', '--wait', 'db');
  sql('CREATE TABLE schema_migrations(version bigint PRIMARY KEY, applied bigint NOT NULL)');
  for (const [i, step] of steps.entries()) {
    await step({exec: sql});
    sql(`INSERT INTO schema_migrations VALUES (${i + 1}, 0)`);
  }
  sql(`
    INSERT INTO users(id,email,password,created) VALUES ('u','u@example.test','fixture',0);
    INSERT INTO leagues(id,name,owner_id,code,settings) VALUES ('l','Test','u','abc','{}');
    INSERT INTO ownership VALUES ('l','WR','u');
    INSERT INTO claims(id,league_id,user_id,player,bid,status,created) VALUES ('c','l','u','QB',3,'pending',1);
    INSERT INTO waiver_runs VALUES ('l',99);
    INSERT INTO drafts(league,state) VALUES ('l','{}');`);
  const expected = sql(rows);
  compose('up', '-d', '--wait', '--wait-timeout', '45', 'backup');
  shell('sh /backup.sh health');
  // Commit a concurrent write exactly between snapshot export and pg_dump importing it.
  const verified = shell(`mkdir /tmp/bin
cat >/tmp/bin/pg_dump <<'EOF'
#!/bin/sh
set -e
psql -Xwq -v ON_ERROR_STOP=1 -c "INSERT INTO ownership VALUES ('l','RB','u')"
exec /usr/local/bin/pg_dump "$@"
EOF
chmod +x /tmp/bin/pg_dump
PATH=/tmp/bin:$PATH sh /backup.sh`);
  assert.equal(sql('SELECT count(*) FROM ownership'), '2');
  const archive = verified.match(/Verified (\/backups\/playbook-\w+\.dump)/)[1];
  assert.equal(shell('ls /backups/*.dump | wc -l'), '2');

  // Fill the retention window with copies and check byte-for-byte preservation on failure.
  shell(`for n in 1 2 3 4 5 6; do cp "${archive}" /backups/playbook-2000010$n'T000000000000Z.dump'; done`);
  const hashes = () => shell('sha256sum /backups/*.dump');
  const before = hashes();
  shell(`echo '#!/bin/sh
/usr/local/bin/pg_dump "$@" || exit 1
echo broken > "$tmp"' >/tmp/bin/pg_dump
PATH=/tmp/bin:$PATH sh /backup.sh`, /pg_restore: error/);
  assert.equal(hashes(), before);
  shell(`echo '#!/bin/sh
exec /usr/local/bin/pg_dump --exclude-table-data=ownership "$@"' >/tmp/bin/pg_dump
PATH=/tmp/bin:$PATH sh /backup.sh`, /Restored schema version or counts differ/);
  assert.equal(hashes(), before);
  shell(`echo '#!/bin/sh
/usr/local/bin/pg_dump "$@"
exit 1' >/tmp/bin/pg_dump
PATH=/tmp/bin:$PATH sh /backup.sh`, /Playbook backup failed/);
  assert.equal(hashes(), before);
  shell('PGPORT=1 ALERTMANAGER_URL=http://127.0.0.1:1 sh /backup.sh', /connection.*failed[\s\S]*Backup alert delivery failed/i);
  assert.equal(hashes(), before);
  sql('CREATE DATABASE playbook_backup_restore_check');
  shell('touch /backups/.partial.killed');
  shell('exec 8>/backups/.lock; flock 8; sh /backup.sh 8>&-', /Another backup is running/);
  assert.equal(hashes(), before);
  // Leftovers of a killed run are cleared, not a reason to stop backing up.
  shell('sh /backup.sh');
  shell('test ! -e /backups/.partial.killed');
  assert.equal(sql("SELECT count(*) FROM pg_database WHERE datname='playbook_backup_restore_check'"), '0');
  assert.equal(shell('ls /backups/*.dump | wc -l'), '7');
  shell('test ! -e /backups/playbook-20000101T000000000000Z.dump');
  shell('touch -t 200001010000 /backups/*.dump');
  shell('sh /backup.sh health', /^$/);

  shell(`dropdb playbook
createdb -T template0 playbook
pg_restore --exit-on-error -d playbook "${archive}"`);
  assert.equal(sql(rows), expected);
  console.log('PASS: snapshot under concurrent writes, full recovery, retention, stale health, corruption, outage, overlap and leftovers of a killed run.');
} finally {
  compose('down', '-v');
}
