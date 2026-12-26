#!/bin/sh
# Copies the Postgres seeds, brings them to the current schema and replaces 830 private copies of the
# weekly stats with one shared set, which is how the app now stores them.
# Usage: IMAGE=playbook:scaled sh load/seed-shared.sh   (from: FROM, to: SEED)
export MSYS_NO_PATHCONV=1
set -e
IMAGE=${IMAGE:?}; FROM=${FROM:-pbseed-pgopt}; SEED=${SEED:-pbseed-shared}
for s in season waivers draft; do
  docker volume rm -f $SEED-$s >/dev/null; docker volume create $SEED-$s >/dev/null
  docker run --rm --network none -v $FROM-$s:/a:ro -v $SEED-$s:/b postgres:18-alpine cp -a /a/. /b/
  docker run -d --name pbseed-db --network pbload --network-alias db -e POSTGRES_PASSWORD=load -v $SEED-$s:/var/lib/postgresql postgres:18-alpine >/dev/null
  until docker exec pbseed-db pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do sleep 0.5; done
  docker run --rm --network pbload -e DATABASE_URL=postgres://postgres:load@db:5432/postgres $IMAGE node scripts/migrate.mjs
  docker exec -i pbseed-db psql -v ON_ERROR_STOP=1 -q -U postgres <<'SQL'
BEGIN;
INSERT INTO stat_imports SELECT 'nfl-'||left(md5(i.id),32),NULL,i.week,i.provider,i.as_of,i.version,'{"players":'||i.rows||',"dnp":[]}',i.created FROM stat_imports i JOIN active_stats a ON a.import_id=i.id WHERE a.league='l00100';
INSERT INTO nfl_weeks SELECT 2026,w.week,w.locks_at,(SELECT id FROM stat_imports s WHERE s.league IS NULL AND s.week=w.week) FROM league_weeks w WHERE w.league='l00100';
DELETE FROM active_stats; DELETE FROM league_weeks; DELETE FROM stat_imports WHERE league IS NOT NULL;
UPDATE seasons SET created=0;
COMMIT;
VACUUM FULL ANALYZE stat_imports;
VACUUM ANALYZE;
SELECT 'leagues using shared weeks: '||count(DISTINCT league)||', weeks '||count(*) FROM league_stats;
SELECT 'database '||pg_size_pretty(pg_database_size(current_database()));
SQL
  docker stop -t 60 pbseed-db >/dev/null; docker rm pbseed-db >/dev/null; echo "$s ready"
done
