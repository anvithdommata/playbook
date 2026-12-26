// Run with local.ps1 start -NoForward. This only exercises the local playbook namespace.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import assert from 'node:assert/strict';

const scope = ['--context', 'docker-desktop', '--namespace', 'playbook'];
async function kubectl(...args) {
  return (await promisify(execFile)('kubectl', [...scope, ...args])).stdout.trim();
}
const pods = async () => JSON.parse(await kubectl('get', 'pods', '-l', 'app=web', '-o', 'json')).items;
const ready = pod => !pod.metadata.deletionTimestamp &&
  pod.status.conditions?.some(c => c.type === 'Ready' && c.status === 'True');
async function until(check, message) {
  for (let i = 0; i < 60; i++) {
    if (await check()) return;
    await sleep(2000);
  }
  throw Error(message);
}
assert.ok((await pods()).filter(ready).length >= 3, 'Start the local stack first');
const forward = spawn('kubectl', [...scope, 'port-forward', '--address', '127.0.0.1', 'service/proxy', '4180:8080']);
try {
  await new Promise((resolve, reject) => {
    forward.stderr.on('data', chunk => process.stderr.write(chunk));
    forward.once('exit', code => reject(Error('port-forward exited ' + code)));
    forward.stdout.on('data', chunk => {
      if (String(chunk).includes('Forwarding from 127.0.0.1')) resolve();
    });
  });
  const url = 'http://127.0.0.1:4180/api/health';
  async function request() {
    const response = await fetch(url, { signal: AbortSignal.timeout(3000) });
    await response.text();
    assert.equal(response.status, 200);
  }
  await request();
  assert.equal((await fetch('http://127.0.0.1:4180/metrics')).status, 404);
  let running = true, total = 0, errors = 0;
  const traffic = (async () => {
    while (running) {
      total++;
      try { await request(); }
      catch (error) { errors++; console.error(error.message); }
      await sleep(300);
    }
  })();
  try {
    await kubectl('rollout', 'restart', 'deployment/web');
    console.log(await kubectl('rollout', 'status', 'deployment/web', '--timeout=180s'));
  } finally {
    running = false;
    await traffic;
    console.log('Rolling restart', { total, errors });
  }
  assert.equal(errors, 0);
  const before = (await pods()).filter(ready).map(p => p.metadata.name);
  await kubectl('delete', 'pod', before[0], '--wait=false');
  await until(async () => {
    const current = (await pods()).filter(ready);
    const replacement = current.find(p => !before.includes(p.metadata.name));
    if (!replacement || current.length < before.length) return false;
    console.log('Replaced', before[0], 'with', replacement.metadata.name);
    return true;
  }, 'No replacement became ready');
  await request();
  await until(async () => {
    const hpa = JSON.parse(await kubectl('get', 'hpa', 'web', '-o', 'json'));
    const cpu = hpa.status.currentMetrics?.find(m => m.resource?.name === 'cpu')?.resource.current;
    if (!Number.isFinite(cpu?.averageUtilization)) return false;
    console.log('Autoscaler CPU', cpu);
    return true;
  }, 'Autoscaler did not read CPU');
} finally {
  forward.kill();
}
