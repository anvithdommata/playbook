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
