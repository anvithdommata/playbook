# Load tests

All on one PC with made-up users, so there is no internet delay in any number. Part 2 (several servers) is the current
design; part 1 is how a single server got there.

# Part 2: several servers

Measured 2026-12-26 with no other project work running, on code `521ab19`. Each app server has 1 CPU and 1 GB; two workers;
Redis; NGINX; Postgres with 2 CPUs and 10 connections per process unless noted. Two runs per test, order swapped,
shown as run 1 / run 2. A do-nothing server answered 3,500 requests/s with no failures, so the load tester and NGINX
are not the limit.

## Targets

| Test | Load | Target | Result |
|---|---|---|---|
| Normal, 3 servers | 170 requests/s, 2 min | p95 under 300 ms, under 0.1% errors | p95 6 / 6 ms, 0 / 0.01% |
| Sunday, 1 server | 830 requests/s, 1 min | stays up | p95 8 / 7 ms, 0.61 / 0.26% refused |
| Sunday, 2 servers | same | stays up | p95 5 / 5 ms, 0.01 / 0.01% |
| Sunday, 1 of 3 servers killed | same | stays up | p95 5 / 5 ms, 0.01 / 0.01% |
| Sunday, Redis killed for 15 s | same | stays up | p95 5 / 6 ms, 0.01 / 0.01% |
| Sunday, Redis frozen for 15 s (one run) | same | stays up | p95 253 ms, 0.01% |
| Waivers, 1 of 2 workers killed | 29,880 claims due at once | under 60 s, no duplicates | all settled 4.6 / 4.4 s after the deadline |
| Waivers, nothing killed (one run) | same | | 2.0 s |
| Live drafts | 100 drafts, 1,200 connections | 95% of picks within 200 ms | p95 3 / 4 ms after the save; saving a pick itself p95 127 ms (run 1) |

- Repeated on the final code (`f9f2abe`, 4 connections each, request logs on). Sunday with 2 servers, five runs: three
  matched the table (p95 5 ms, 0.01-0.02%). The first two had one short burst of refusals (p95 21 / 16 ms, 0.15 / 0.19%)
  that did not come back; other programs on the PC are the likely cause, not proven. Waivers with a worker killed after
  347 and 353 leagues: settled 4.3 / 5.2 s after the deadline, nothing lost or duplicated.
- Steady load: 170 requests/s on 3 servers for 25 minutes, 251,754 requests (planned for 2 hours, stopped early). p95 was
  5.5 ms in the first 15 minutes and 5.6 ms after. No server errors: 33 requests (0.01%) were refused, by a rate limit or
  because two people changed the same thing. App server memory, database connections and Redis stayed flat. The database
  grew 17 MB. Each worker grew about 8 MB, from about 55 to 62 MB; 25 minutes cannot tell warm-up from a slow leak.
  A backup with its test restore took 6 s near the end and did not slow requests.
- In the first two runs, the killed worker died with 233 and 421 of 830 leagues done. No claim was lost, no player awarded twice, no budget
  went negative. `npm run check:crash -- 830` also killed Redis and cut Postgres mid-run and compared every award with
  an undisturbed run: identical, settled in 4.4 s and 6.2 s.
- About 0.5% of requests on waiver night are 400s: managers saving a lineup with a player the waivers just took.
- When Redis dies, all live-draft connections close. Browsers reconnect and refresh every 5 seconds until then. The load
  tester does not copy that, so the switch-over is checked in a browser test, not at 1,200 connections.

## Where it breaks

Refused or failed requests, 5,000 people online, 30 seconds per step:

| Requests/s | 1 server | 2 servers | 4 servers | 4 servers, 4-CPU Postgres (one run) |
|---|---|---|---|---|
| 1,000 | 0.1 / 0.3% | 0.0 / 0.0% | 0.8 / 0.0% | 0.0% |
| 1,500 | 8.0 / 3.9% | 0.8 / 0.9% | 4.2 / 5.7% | 0.0% |
| 2,000 | 36 / 36% | 1.3 / 1.5% | 13 / 15% | 0.0% |
| 2,500 | 50 / 52% | 18 / 20% | 35 / 33% | 0.7% |
| 3,500 | 70 / 69% | 41 / 44% | 52 / 52% | 2.1% |

- One or two servers: the app's CPU runs out first. From about 2,000 requests/s the 2-CPU Postgres does.
- Four servers were **worse** than two on the same database: 60 connections fought over 2 CPUs. Fewer connections each
  fixed most of it, and 4 is now the setting that ships:

| 4 servers, failed at | 10 connections each | 5 each | 3 each | 3 servers with 4 each (one run) |
|---|---|---|---|---|
| 1,500/s | 3.7 / 4.9% | 0.6 / 0.5% | 0.02 / 0.02% | 0.02% |
| 2,000/s | 16 / 19% | 11 / 11% | 7.9 / 7.8% | 5.0% |

- NGINX first retried a busy server's refusal (503) on the others, then marked them all as down. With two servers that
  turned 22% refused at 2,500/s into 94% failed, and 1.4% at 1,500/s into 38% (one run each). It no longer retries 503.

## Limits of these tests

- One PC, mostly 30-60 second steps; the longest run was 25 minutes. Three servers on one PC do not protect against losing the PC.
- The request mix is a guess. The assistant and pages that call outside services are left out.
- The table for one server is not a pure before/after of the code: waivers and jobs now run in separate workers.

## Run it again

    docker build -t playbook:scaled .
    IMAGE=playbook:scaled sh load/seed-shared.sh          # needs the part 1 seeds
    NGINX=<full path>/infra/nginx.conf sh load/scaled-suite.sh
    python load/summary.py load/results/scaled/*.log

# Part 1: one server, before and after

Measured 2026-12-25, before Redis, workers and shared stats. One app server limited to 1 CPU and 1 GB; Postgres, when used, in its own container (2 CPUs, 1 GB,
10 connections). No internet. Load generator: k6 on the same PC (24 threads).
Data: 10,000 users, 830 leagues of 12, 10 finished weeks.
The request mix is an estimate, not recorded traffic. It leaves out the assistant and pages that call outside services.

Versions: **original** (`d916ca0`, SQLite), **Postgres** (moved to Postgres, not optimized) and **optimized** (Postgres
plus saved season results, compression and load shedding). The versions took turns, so other work on the PC hit all of
them. Each cell gives round 1 / round 2. "Wait" includes connecting; requests are cut off at 10 seconds.

| Test | Original | Postgres | Optimized |
|---|---|---|---|
| Normal, 170 requests/s: p95 wait | 17 / 1,442 ms | not run | 12 / 11 ms |
| 300 requests/s: p95 wait | 451 / 459 ms | 794 / 1,467 ms | 37 / 471 ms |
| 400 requests/s: p95 wait | 4,465 / 2,928 ms | 7,545 / 9,816 ms | 40 / 1,276 ms |
| 400 requests/s: failed | 1.6 / 2.3% | 0 / 4.6% | 0.02 / 16.4% |
| 500 requests/s: failed | not run | not run | 13.3 / 0.8% |
| 600 requests/s: failed | not run | not run | 27.8 / 12.9% |
| Sunday, 830 requests/s: failed | 59.5 / 56.6% (timeouts) | 80.0 / 79.8% (timeouts) | 44.7 / 39.5% (quick refusals) |
| Waiver night, 29,880 claims: time to settle | 5.9 / 5.2 s | 1.9 / 1.6 s | 1.5 / 1.9 s |
| Waiver night: longest wait for a page | 5.9 / 5.2 s | 0.5 / 0.04 s | 0.6 / 0.5 s |
| 30 sign-ins/s: p95 wait (one round) | 39 ms | 47 ms | 41 ms |

No run lost a claim, awarded a player twice or left a negative budget.

## How far to trust these

- Other programs were busy during parts of round 2. The original's normal test (17 vs 1,442 ms) and the optimized
  version at 300 and 400 requests/s (it then did better at 500) disagree too much to be the app alone.
  Both rounds are shown; do not quote only the good one.
- Firm: Sunday overloads one server in every version; the app's single CPU is the limit (about 100%); memory is not.
- Not firm: the exact rate where the optimized version starts refusing. It is somewhere from 400 to 600 requests/s.

An older table (sign-in 1.3 s, waivers 7.4 s) was measured while other work ran and has been replaced by this one.

## Run it again

    docker network create --internal pbload
    # images: playbook:baseline (d916ca0), playbook:postgres, playbook:optimized; seeds: seed.mjs, seed-postgres.mjs
    sh load/compare.sh
    python load/summary.py load/results/three-way/*.log
