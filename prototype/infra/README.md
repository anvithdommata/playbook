# Playbook local operations

Run from prototype in Windows PowerShell. Use one stack at a time. Only loopback ports are published. Both scripts tag the production-dependency image playbook:infra. The local origin uses HTTP, so local app processes run in development mode with preview authentication disabled by the container host setting. Automatic stats refresh is disabled to avoid external calls during tests.

## Compose

```powershell
.\infra\compose.ps1 start -Monitoring
.\infra\compose.ps1 stop
```

The script creates random passwords in ignored .env.scale on first use. Keep that file with the local volumes. The app is at http://127.0.0.1:4180. Omit -Monitoring to skip the monitoring services. Grafana is at http://127.0.0.1:3000/d/playbook (admin and GRAFANA_PASSWORD), Prometheus at http://127.0.0.1:9090. Wait for two scrapes before interpreting rates.

Use `-Web 4` at start or `docker compose --env-file .env.scale -p playbook-scale up -d --no-deps --scale web=4 web` while running. Allow several seconds for DNS. Keep web at 9 or fewer. Each process holds 4 database connections on purpose: on a 2-CPU Postgres, more connections made pages slower, not faster (see load/README.md). Raise it only together with the database's CPUs. Stop preserves data. Only for disposable tests, append `-v` to `docker compose --env-file .env.scale -p playbook-scale --profile monitoring down` to destroy the project's volumes.

## Docker Desktop Kubernetes

```powershell
.\infra\k8s\local.ps1 start
# Stop the port-forward with Ctrl+C before scaling down.
.\infra\k8s\local.ps1 stop
```

The script targets docker-desktop and playbook explicitly. It also tags the local build with a digest suffix so Docker Desktop refreshes pods when the contents change. It installs the pinned metrics-server release if the API is missing. The local-only kubelet TLS exception is for Docker Desktop self-signed certificates. Stop removes the autoscaler and migration Job and scales Deployments and StatefulSets to zero. Secrets, PVCs, and cluster-wide metrics-server survive. Keep the postgres Secret with its disk.

For the rolling restart, replacement pod and CPU checks, start with `-NoForward` and run `node infra/k8s/smoke.mjs`. This restarts the web Deployment and deletes one web pod. The script owns a temporary loopback port-forward.

## Postgres backups and recovery

Compose and local Kubernetes run at 02:00 UTC and keep seven verified dumps. Compose also catches up at startup and becomes unhealthy without a verified dump in the last 26 hours. A failed run posts `BackupFailed` to Alertmanager when available. Set `ALERTMANAGER_URL=` in .env.scale to disable delivery. Run an extra backup with the stack running using

```powershell
docker compose --env-file .env.scale -p playbook-scale exec -T backup sh /backup.sh
```

Compose uses the postgres-backups volume. To use a host folder, set e.g. `BACKUP_DIR=D:/PlaybookBackups` in .env.scale before starting. Local Kubernetes uses the postgres-backups PVC. **A copy on the same disk is lost with the disk.** Copy completed `playbook-*.dump` files to protected off-machine storage. Treat them like production data. AWS uses RDS backups.

Every run needs room on Postgres for a second database and on backup storage for an eighth dump. It restores into `playbook_backup_restore_check` and compares the migration version and counts for users, leagues, ownership, claims, waiver runs and drafts against the dump snapshot. That database name is reserved for this: each run removes one left behind by a killed run. Two backups cannot run at once.

### Disaster recovery

1. Keep web, worker, migration and scheduled backup processes stopped. Start only Postgres on the replacement host with the playbook role and your saved credentials. For Compose use the commands below. Set BACKUP_DIR to the folder containing the recovered dump or use the surviving volume. Choose the desired UTC timestamp from the listing and replace the example name.

   ```powershell
   $stack = @('--env-file','.env.scale','-p','playbook-scale')
   docker compose @stack up -d --wait db
   docker compose @stack run --rm --no-deps backup ls -lt /backups
   docker compose @stack run --rm --no-deps backup sh -ec 'createdb -T template0 playbook_recovered && pg_restore --exit-on-error --single-transaction -d playbook_recovered /backups/playbook-20261225T020000000000Z.dump'
   docker compose @stack exec -T db psql -U playbook -d playbook_recovered -c 'SELECT max(version) FROM schema_migrations; SELECT count(*) FROM users; SELECT count(*) FROM leagues;'
   ```

2. Proceed only after a successful restore and plausible checks. Retry with a fresh database name if needed. For Compose, change the database path in the shared DATABASE_URL and the backup service's PGDATABASE in compose.yaml to `playbook_recovered`. Start with `.\infra\compose.ps1 start`, check /api/ready and inspect a known league. Keep the previous database until recovery is confirmed.
3. For local Kubernetes, suspend the CronJob and stop app writes first. Run the same createdb, pg_restore and psql commands from a Postgres client with the dump mounted and the postgres Secret for authentication. Change the DATABASE_URL database name in the connections Secret and its generator in k8s/local.ps1, and PGDATABASE in k8s/local/backup.yaml. Reapply the overlay, restart web and worker pods with the updated Secret, then resume backups after checking the league.

## Monitoring and routing

The proxy uses [NGINX dynamic upstream resolution](https://nginx.org/en/docs/http/ngx_http_upstream_module.html#resolve). Kustomize restricts file loading to its own tree, so CI compares the two nginx.conf copies. The Compose resolver trusts only the tunnel container for client IPs. Kubernetes trusts no external IP header. Keep the app and metrics ports private. NetworkPolicy enforcement requires a supporting CNI.

The Kubernetes scrape configuration assumes Prometheus (pod label app=prometheus) and a blackbox-exporter Service named probe on port 9115 in playbook. Mount prometheus-k8s.yml and alerts.yml together. The local Kubernetes overlay does not install the monitoring stack. The Postgres alert checks API readiness, so it also fires on proxy or application outages. Waiver lag is measured on completion. The retry panel counts delayed queue entries between attempts.

Terraform and the AWS overlay are offline examples. The optional tunnel is documented separately in tunnel/README.md.

### Discord alerts for Compose

Run `.\infra\compose.ps1 start -Monitoring` from `prototype` to create `.env.scale`. Alerts appear at http://127.0.0.1:9093 and stay local by default.

1. In Discord, open **Server Settings → Integrations → Webhooks → New Webhook**. Select the channel, save and copy the webhook URL.
2. Paste only the URL on one line in `prototype/.env.discord` (plain UTF-8 without a BOM). Add `DISCORD_WEBHOOK_FILE=./.env.discord` to `prototype/.env.scale`. Both files are git-ignored. Keep the URL private.
3. Run `.\infra\compose.ps1 start -Monitoring` again. Send a test from PowerShell and allow about 30 seconds for the first message.

```powershell
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:9093/api/v2/alerts -ContentType application/json -Body '[{"labels":{"alertname":"DeliveryTest","severity":"info"},"annotations":{"summary":"Test alert. Check that this message reached the intended channel."}}]'
```

The test expires automatically. Discord sends a recovery message at the next five-minute group update. Ongoing alerts repeat every four hours. To disable delivery, remove the file setting from `.env.scale` and rerun the start command.
