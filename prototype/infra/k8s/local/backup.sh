#!/bin/sh
set -eu
umask 077
export LC_ALL=C PGCONNECT_TIMEOUT=10
pattern='playbook-????????T????????????Z.dump'

fresh() {
    [ -n "$(find /backups -maxdepth 1 -type f -name "$pattern" -mmin "-$1" -print -quit)" ]
}

since_nightly() {
    echo "$((($(date +%s) + 22 * 3600) % 86400))"
}

case ${1:-once} in
    health) fresh 1560; exit ;;
    nightly)
        # Catch up after downtime, then run at 02:00 UTC.
        if ! fresh "$(($(since_nightly) / 60 + 1))"; then sh "$0" once || :; fi
        while :; do
            sleep "$((86400 - $(since_nightly)))"
            sh "$0" once || :
        done ;;
    once) ;;
    *) exit 2 ;;
esac

scratch=playbook_backup_restore_check
created=no
tmp=
alert() {
    [ -n "${ALERTMANAGER_URL:-}" ] || return 0
    ends=$(date -u -d "@$(($(date +%s) + $1))" +%Y-%m-%dT%H:%M:%SZ)
    busybox wget -q -T 5 -O /dev/null --header 'Content-Type: application/json' \
        --post-data '[{"labels":{"alertname":"BackupFailed","severity":"critical"},"annotations":{"summary":"Playbook PostgreSQL backup failed"},"endsAt":"'"$ends"'"}]' \
        "${ALERTMANAGER_URL%/}/api/v2/alerts" 2>/dev/null
}
cleanup() {
    status=$?
    if [ "$created" = yes ]; then dropdb -w "$scratch" || :; fi
    if [ -n "$tmp" ]; then rm -f "$tmp" || :; fi
    if [ "$status" != 0 ]; then
        echo "Playbook backup failed" >&2
        # Stays open for longer than a day, so only a good backup closes it.
        alert 100000 || echo "Backup alert delivery failed" >&2
    fi
    exit "$status"
}
[ "$PGDATABASE" != "$scratch" ] || exit 1
# The lock goes away with the process, so a killed run never blocks the next one.
exec 9>/backups/.lock
flock -n 9 || { echo "Another backup is running" >&2; exit 1; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Holding the lock, anything left under these names is from a killed run.
rm -f /backups/.partial.*
dropdb -w --if-exists "$scratch"
createdb -w -T template0 "$scratch"
created=yes
tmp=$(mktemp /backups/.partial.XXXXXX)
export tmp
counts='SELECT (SELECT max(version) FROM schema_migrations),
    (SELECT count(*) FROM users), (SELECT count(*) FROM leagues),
    (SELECT count(*) FROM ownership), (SELECT count(*) FROM claims),
    (SELECT count(*) FROM waiver_runs), (SELECT count(*) FROM drafts);'

# psql waits for its child, keeping the exporting transaction open throughout pg_dump.
expected=$(psql -XwqAt -v ON_ERROR_STOP=1 <<SQL
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SELECT pg_export_snapshot() AS snapshot \gset
\setenv SNAPSHOT :snapshot
\! pg_dump -w -Fc --snapshot="\$SNAPSHOT" -f "\$tmp" >/dev/null
\if :SHELL_ERROR
    \quit
\endif
$counts
COMMIT;
SQL
)
[ -n "$expected" ] || exit 1
pg_restore -w --exit-on-error -d "$scratch" "$tmp"
actual=$(psql -XwqAt -v ON_ERROR_STOP=1 -d "$scratch" -c "$counts")
[ "$expected" = "$actual" ] || { echo "Restored schema version or counts differ" >&2; exit 1; }
stamp=$(psql -XwqAt -v ON_ERROR_STOP=1 -c "SELECT to_char(clock_timestamp() AT TIME ZONE 'UTC', 'YYYYMMDD\"T\"HH24MISSUS\"Z\"')")
dropdb -w "$scratch"
created=no

file=/backups/playbook-$stamp.dump
touch "$tmp"
mv "$tmp" "$file"
tmp=
echo "Verified $file"
alert 0 || :
set -- /backups/$pattern
while [ "$#" -gt 7 ]; do
    rm "$1"
    shift
done
