# Scaling Playbook: architecture and shared contracts

Target: 10,000 users in 830 leagues, shown on one PC. Nothing is deployed; the AWS version is written and checked but never launched.

## Parts

| Part | Job | If it dies |
|---|---|---|
| NGINX | one address, sends each request to the least busy app server | single point on one PC; AWS uses a managed load balancer |
| App servers (`ROLE=web`) | API, pages, live-draft connections. Keep nothing that another server needs | others take over; browsers reconnect |
| Workers (`ROLE=worker`) | waivers, autopicks, NFL data | another worker finishes the job |
| Postgres | the only source of truth | the app answers 503 until it is back; nothing is half-saved |
| Redis | shared cache, rate limits, job queue, live-draft messages. Everything in it can be rebuilt | the app keeps working: memory cache, per-server limits, workers read due jobs from Postgres, browsers poll |
| Prometheus and Grafana | measurements | no effect on the app |

`ROLE` defaults to `all` (one process does everything, no Redis, embedded Postgres). That is still how `npm start` works.

## Contracts

**Environment:** `DATABASE_URL`, `REDIS_URL` (optional), `ROLE` = `all` / `web` / `worker`, `METRICS_PORT` (optional, separate port, never proxied), `TRUST_PROXY=1` behind NGINX, `AUTO_STATS=false` in tests.

**Health:** `/api/live` = the process answers (restart it if not). `/api/ready` = Postgres answers and the server is not shutting down (send it traffic). `/api/health` = the older combined check; on `ROLE=web` it does not depend on a local worker. Redis being down never fails a health check. Workers serve the same paths on `PORT` and no other API.

**Redis:** `backend/redis.mjs`. All keys and channels start with `pb:`. Every key has an expiry except the job queue's. No private data beyond what the browser of a league member already sees. Every caller handles failure.

**Rules checked under a lock stay in Postgres.** Redis is never asked whether a claim, pick, trade or budget is valid. One league's changes take turns through `transaction(work, 'league:' + id)`.

**Jobs:** Postgres (`drafts.due_at`, `waiver_runs.deadline`) says what is due. The Redis queue only hands out work. Running a job twice must change nothing the second time. Retries wait 1, 5 and 15 seconds.

**Live drafts:** WebSocket at `/ws`, signed in by the session cookie with an `Origin` check. Each draft change has a number (the draft revision). A browser that sees a gap reloads from Postgres. Channel `pb:draft:<league>`.

**Metrics:** names live in `backend/metrics.mjs`. No user, league or raw address in a label.
