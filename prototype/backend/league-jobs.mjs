import { DelayedError, Queue, Worker } from 'bullmq';
import { metrics } from './metrics.mjs';

export const retryDelay = attempt => [1000, 5000, 15000][attempt - 1] ?? -1;
export const jobId = ({ kind, league, deadline }) =>
  kind + '-' + Buffer.from(league).toString('base64url') + '-' + deadline;

export function startLeagueJobs(engine, redis, max = 10) {
  const limit = Number(process.env.WORKER_CONCURRENCY || 4);
  if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid WORKER_CONCURRENCY');
  const concurrency = Math.max(1, Math.min(limit, max - 1));
  let stopping = false, pending, maintenance = 0;

  // Reconnecting consumers can overlap the direct fallback. Share the same database budget.
  let slots = concurrency;
  const waiters = [];
  async function execute(row) {
    if (slots) slots--;
    else await new Promise(resolve => waiters.push(resolve));
    const { kind, deadline } = row;
    const start = Date.now();
    let result = 'error';
    try {
      const changed = await engine.runLeague(row);
      result = changed === undefined ? 'stale' : 'success';
      if (changed !== undefined) metrics.jobLag.observe({ kind }, (Date.now() - deadline) / 1000);
    } finally {
      if (waiters.length) waiters.shift()();
      else slots++;
      metrics.jobs.inc({ kind, result });
      metrics.jobDuration.observe({ kind }, (Date.now() - start) / 1000);
    }
  }

  // Keep a draft lane free even with hundreds of waivers waiting.
  const lanes = redis ? ['autopick', 'waiver'].map(kind => {
    const options = { prefix: 'pb', connection: redis.queue() };
    const queue = new Queue(kind, options);
    const worker = new Worker(kind, async (job, token) => {
      try {
        await execute(job.data);
      } catch (error) {
        // A busy or restarting database is not the league's fault: wait without using up a retry.
        if (error.status === 503) {
          await job.moveToDelayed(Date.now() + 5000, token);
          throw new DelayedError();
        }
        if (job.attemptsMade >= 3) await engine.recordFailure(job.data, error);
        throw error;
      }
    }, {
      ...options, connection: redis.queue(),
      concurrency: kind === 'autopick' ? 1 : Math.max(1, concurrency - 1),
      lockDuration: 3000, stalledInterval: 1000, maxStalledCount: 10, runRetryDelay: 1000,
      settings: { backoffStrategy: retryDelay },
    });
    // redis.mjs already logs connection errors with a rate limit.
    let reported = 0;
    const report = error => {
      if (stopping || !redis.ok() || Date.now() - reported < 30000) return;
      reported = Date.now();
      console.error('League queue:', kind, error.message);
    };
    queue.on('error', report);
    worker.on('error', report);
    return { kind, queue, worker };
  }) : [];

  async function offer(rows) {
    const maintain = Date.now() >= maintenance;
    await Promise.all(lanes.map(async ({ kind, queue }) => {
      const batch = rows.filter(row => row.kind === kind);
      if (batch.length) await queue.addBulk(batch.map(data => ({
        name: kind, data,
        opts: { jobId: jobId(data), attempts: 4, backoff: { type: 'league' }, removeOnComplete: true },
      })));
      if (!maintain) return;
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
      for (const [state, count] of Object.entries(counts)) metrics.jobsWaiting.set({ kind, state }, count);
      if (counts.failed) {
        const failed = await queue.getJobs(['failed'], 0, 99, true);
        for (const job of failed) {
          if (job?.finishedOn <= Date.now() - 600000)
            await job.retry('failed', { resetAttemptsMade: true }).catch(() => {}); // another scheduler may win
        }
      }
    }));
    if (maintain) maintenance = Date.now() + 5000;
  }

  const direct = new Map();
  function runDirect(kind, rows, width) {
    if (direct.has(kind) || !rows.length) return;
    direct.set(kind, engine.tick(rows, width, execute, () => stopping)
      .finally(() => direct.delete(kind)));
  }

  async function tick() {
    const rows = await engine.findDue();
    if (stopping) return;
    // BullMQ waits indefinitely through disconnects. Bound the wait and keep at most one outstanding batch.
    if (redis?.ok() && !pending) {
      pending = offer(rows).then(() => true, () => false).finally(() => { pending = null; });
      let timeout;
      const sent = await Promise.race([pending, new Promise(resolve => {
        timeout = setTimeout(() => resolve(false), 500);
      })]);
      clearTimeout(timeout);
      if (sent) return;
    }
    if (stopping) return;
    runDirect('autopick', rows.filter(row => row.kind === 'autopick'), 1);
    runDirect('waiver', rows.filter(row => row.kind === 'waiver'), Math.max(1, concurrency - 1));
  }
  async function close() {
    stopping = true;
    await Promise.all([...direct.values(), ...lanes.map(async ({ worker, queue }) => {
      await worker.close();
      await queue.close();
    })]);
  }
  return { tick, close };
}
