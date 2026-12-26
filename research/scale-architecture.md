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
| Nightly backup | dumps Postgres at 02:00 UTC, restores the copy into a scratch database, compares the row counts of six main tables, keeps 7 | an alert, except when its container is gone (see below) |
| Prometheus, Grafana, Alertmanager | measurements, dashboards, six alerts to Discord | no effect on the app |

`ROLE` defaults to `all` (one process does everything, no Redis, embedded Postgres). That is still how `npm start` works.

## Contracts

**Environment:** `DATABASE_URL`, `REDIS_URL` (optional), `ROLE` = `all` / `web` / `worker`, `METRICS_PORT` (optional, separate port, never proxied), `TRUST_PROXY=1` behind NGINX, `AUTO_STATS=false` in tests.

**Health:** `/api/live` = the process answers (restart it if not). `/api/ready` = Postgres answers and the server is not shutting down (send it traffic). `/api/health` = the older combined check; on `ROLE=web` it does not depend on a local worker. Redis being down never fails a health check. Workers serve the same paths on `PORT` and no other API.

**Redis:** `backend/redis.mjs`. All keys and channels start with `pb:`. Every key has an expiry except the job queue's. No private data beyond what the browser of a league member already sees. Every caller handles failure.

**Rules checked under a lock stay in Postgres.** Redis is never asked whether a claim, pick, trade or budget is valid. One league's changes take turns through `transaction(work, 'league:' + id)`.

**Jobs:** Postgres (`drafts.due_at`, `waiver_runs.deadline`) says what is due. The Redis queue only hands out work. Running a job twice must change nothing the second time. Retries wait 1, 5 and 15 seconds.

**Live drafts:** WebSocket at `/ws`, signed in by the session cookie with an `Origin` check. Each draft change has a number (the draft revision). A browser that sees a gap reloads from Postgres. Channel `pb:draft:<league>`.

**Metrics:** names live in `backend/metrics.mjs`. No user, league or raw address in a label.

**Logs:** one JSON line per event from `backend/log.mjs`; NGINX logs only failures. NGINX gives each request an ID, the app returns it as `X-Request-ID`, and a job saves the ID of the request that caused it, so one search follows a problem from the load balancer to a worker. A logged error has its code and file position, never its message, because messages can hold private data.

**Alerts:** rules and their tests are in `prototype/infra/monitoring/`. The Discord address lives in a Git-ignored file. "Backup failed" stays open until a backup works.

## Results

Full tables, limits and how to repeat them: [load/README.md](../prototype/load/README.md). In short, on one PC with simulated users:

- Every target passed: normal traffic, the Sunday spike with a server or Redis killed, about 30,000 waiver claims with a worker killed, and 1,200 live-draft connections.
- One server used to fail 57-60% of the Sunday spike (830 requests/s). It now refuses under 1%, and two servers refuse almost nothing.
- Steady traffic for 25 minutes (about 250,000 requests) stayed at p95 under 6 ms with no server errors, including during a backup.
- Break-point: about 1,000 requests/s with one server, 1,500 with two. Then Postgres is the limit; giving it 4 CPUs carried four servers past 2,500.

## Decisions and why

| Choice | Instead of | Why |
|---|---|---|
| Postgres with one lock per league | SQLite | several servers can write at once, and one league's changes still take turns |
| REST | GraphQL | the pages already ask for what they need, and compression plus shared weekly stats fixed the large responses |
| One app with roles | microservices | one codebase and one database transaction per waiver run |
| Redis for cache, limits, queue and messages | Kafka | thousands of jobs a week, not millions a second; one service to run |
| Postgres decides what is due, Redis only hands it out | queue as the record | losing Redis loses nothing |
| WebSockets for drafts only | everywhere | other pages do not need updates within a second |
| Refuse work early (503) when a server is full | let requests queue | under overload most people still get fast pages |
| Few database connections per server | a big pool each | the database has 2 CPUs; more connections only made it slower |
| One Postgres | read replicas or sharding | 10,000 users fit well inside one; its CPU is the first thing to grow |
| People's own AI plans through a helper on their computer | a shared paid API | no AI bill, and the site never sees their sign-in. Google's terms allow this for its CLI; Anthropic and OpenAI should confirm before a public launch |

## What is not proven

Nothing has run in AWS or been opened to the internet. The Terraform was checked offline with a stand-in for AWS. Real people, real internet delay, load for longer than 25 minutes and losing the whole PC are untested. Backups sit on the same PC as the database, so they cover mistakes and corruption, not a lost disk. Alerts were tested against a stand-in for Discord, and nothing yet notices if the backup container itself is gone. The helper was tested with a fake AI program only.

## Resume wording that matches the evidence

- Scaled a fantasy football platform (Node.js, PostgreSQL, Redis, NGINX) from one server failing 57% of an 830 requests/s game-day spike to a load-balanced cluster serving it at a typical p95 of 5 ms with under 0.2% errors, in k6 tests simulating 5,000 concurrent users.
- Built a fault-tolerant waiver queue (BullMQ, PostgreSQL advisory locks, idempotent jobs) that settled 29,880 claims across 830 leagues in about 5 seconds with a worker killed mid-run, with no lost or duplicate awards.
- Delivered live draft picks to 1,200 WebSocket connections across 3 servers through Redis pub/sub, p95 under 5 ms from save to delivery.
- Found through load testing that load-balancer retries turned a 22% overload into a 94% outage, and that oversized connection pools made four servers slower than two; fixed both.
- Containerized with Docker and Kubernetes (rolling restarts with no failed requests, autoscaling from 3 to 6 servers), added Prometheus and Grafana with tested alerts, and wrote and validated Terraform for AWS (EKS, RDS, ElastiCache).
- Added nightly PostgreSQL backups that restore and check themselves, and request IDs that trace a failure from load balancer to background worker.

Say "simulated" or "load-tested", and "wrote and validated" for AWS. Do not say "deployed" or "10,000 users" without "seeded" or "simulated".
