// Shared, portable browser-check helpers (repo playwright-core only; no machine-specific imports).
// Browser: CHROME_PATH, else installed Chrome, else Edge.
// App: PLAYBOOK_URL reuses a running server; otherwise the real server.mjs starts on a free port
// with a throwaway database in the OS temp folder (never prototype/data).
import {chromium} from 'playwright-core';
import {spawn} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const prototypeDir = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export async function launchBrowser() {
  const tries = process.env.CHROME_PATH ? [{executablePath: process.env.CHROME_PATH}] : [{channel: 'chrome'}, {channel: 'msedge'}];
  let last;
  for (const option of tries) {
    try { return await chromium.launch({...option, headless: true}); } catch (error) { last = error; }
  }
  throw new Error(`No browser found. Install Chrome or set CHROME_PATH. ${last?.message || ''}`);
}

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => { const {port} = probe.address(); probe.close(() => resolve(port)); });
});

export async function startApp() {
  if (process.env.PLAYBOOK_URL) return {url: process.env.PLAYBOOK_URL.replace(/\/$/, ''), close: async () => {}};
  const port = await freePort(), dir = await mkdtemp(path.join(os.tmpdir(), 'playbook-check-'));
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: prototypeDir,
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATABASE_PATH: path.join(dir, 'postgres'),
      NODE_NO_WARNINGS: '1',
      AUTO_STATS: 'false',
      PLAYBOOK_DEV_PREVIEW_AUTH: process.env.PLAYBOOK_DEV_PREVIEW_AUTH ?? 'false',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  const url = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  while (true) {
    if (child.exitCode !== null) { await rm(dir, {recursive: true, force: true}).catch(() => {}); throw new Error(`server.mjs exited early:\n${log}`); }
    try { const r = await fetch(url + '/'); if (r.ok) break; } catch {}
    if (Date.now() > deadline) { child.kill(); await new Promise(r => { child.once('exit', r); setTimeout(r, 3000); }); await rm(dir, {recursive: true, force: true}).catch(() => {}); throw new Error(`server.mjs did not start:\n${log}`); }
    await new Promise(r => setTimeout(r, 150));
  }
  return {
    url,
    async close() {
      child.kill();
      await new Promise(r => (child.exitCode !== null ? r() : child.once('exit', r)));
      await rm(dir, {recursive: true, force: true}).catch(() => {});
    },
  };
}
