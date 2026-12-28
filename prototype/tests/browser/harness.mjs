// Runs the real Rust server and WASM app against an empty database in a temp folder, and drives Chrome.
// PLAYBOOK_SERVER: server binary (default target/debug/playbook-server). PLAYBOOK_DIST: web files (default dist).
// PLAYBOOK_CHROME: Chrome binary (default: the installed Chrome).
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from 'playwright-core';

const root = path.resolve(import.meta.dirname, '../..');
const exe = process.platform === 'win32' ? '.exe' : '';
const binary = path.resolve(process.env.PLAYBOOK_SERVER || path.join(root, `target/debug/playbook-server${exe}`));
const dist = path.resolve(process.env.PLAYBOOK_DIST || path.join(root, 'dist'));
export const PASSWORD = 'correct horse battery';

const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer().once('error', reject);
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

export const launch = () => chromium.launch(
  process.env.PLAYBOOK_CHROME ? { executablePath: process.env.PLAYBOOK_CHROME } : { channel: 'chrome' });

/** Starts the server. Provider calls go to a closed port, so nothing leaves the machine. */
export async function startServer(extra = {}) {
  assert.ok(existsSync(binary), `${binary} is missing: run cargo build -p playbook-server`);
  assert.ok(existsSync(path.join(dist, 'playbook_web_bg.wasm')), `${dist} has no WASM build`);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'playbook-browser-'));
  const database = path.join(dir, 'test.sqlite');
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const dead = 'http://127.0.0.1:9';
  const inherited = Object.fromEntries(['PATH', 'Path', 'SystemRoot', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'LD_LIBRARY_PATH']
    .filter(k => process.env[k]).map(k => [k, process.env[k]]));
  const child = spawn(binary, [], { cwd: dir, env: {
    ...inherited, PORT: String(port), HOST: '127.0.0.1', DATA_DIR: dir, DATABASE_PATH: database, DIST_DIR: dist,
    MODEL_ARTIFACT_DIR: dir, AUTO_STATS: 'false', PLAYBOOK_LOCAL_CLI_PROVIDERS: 'false', PLAYBOOK_DEV_PREVIEW_AUTH: 'false',
    HTTPS_PROXY: dead, HTTP_PROXY: dead, NO_PROXY: '127.0.0.1,localhost', MFA_ENCRYPTION_KEY: 'a'.repeat(64),
    RATE_LIMIT_AUTH: '3000', RATE_LIMIT_API: '30000', RATE_LIMIT_FLOOD: '300000', ...extra,
  } });
  let log = '';
  for (const out of [child.stdout, child.stderr]) out.on('data', d => { log += d; });
  const exited = new Promise(done => child.once('exit', done));
  const stop = async () => { child.kill(); await exited; await rm(dir, { recursive: true, force: true, maxRetries: 5 }); };
  for (let tries = 0; ; tries++) {
    if (await fetch(url).then(r => r.ok, () => false)) break;
    if (tries > 150 || child.exitCode !== null) { await stop(); throw Error(`server did not start: ${log.slice(-2000)}`); }
    await new Promise(r => setTimeout(r, 100));
  }
  return { url, stop,
    /** Stands in for the operator commands that have no web page. */
    sql(text, ...values) {
      const db = new DatabaseSync(database);
      try { db.exec('PRAGMA busy_timeout=5000'); return db.prepare(text).run(...values); } finally { db.close(); }
    } };
}

/** Opens a page in its own browser profile. `page.problems` collects script errors. */
export async function openPage(browser, url, { width = 1440, height = 900, init } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, reducedMotion: 'reduce' });
  // Only this server may answer.
  await context.route(u => u.origin !== url && !u.protocol.startsWith('data'), r => r.abort());
  if (init) await context.addInitScript(init);
  const page = await context.newPage();
  page.setDefaultTimeout(20_000);
  page.problems = [];
  page.on('pageerror', e => page.problems.push(e.message));
  page.on('console', m => { if (/panicked|unreachable|closure invoked/i.test(m.text())) page.problems.push(m.text()); });
  return page;
}

/** Changes the route inside the running app and waits until its content is ready. */
export async function visit(page, url, route) {
  if (!page.url().startsWith(url)) await page.goto(`${url}/#${route}`);
  else await page.evaluate(r => { location.hash = r; }, route);
  await page.waitForFunction(() => {
    const el = document.querySelector('#content');
    return el?.children.length && el.getAttribute('aria-busy') !== 'true' && !/^Loading/.test(el.innerText.trim());
  });
}

/** The current authenticator code for a base32 key. */
export function totp(key, now = Date.now()) {
  const bits = [...key.replace(/=+$/, '')].map(c => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const secret = Buffer.from(bits.match(/.{8}/g).map(b => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const hash = createHmac('sha1', secret).update(counter).digest();
  return String((hash.readUInt32BE(hash.at(-1) & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}

/** Put in `init`: counts what a page still holds. Read it with `held(page)`. */
export function trackResources() {
  const live = window.__live = { timers: new Set(), sockets: new Set(), listeners: 0 };
  const { setInterval: set, clearInterval: clear, WebSocket: Socket } = window;
  window.setInterval = (...args) => { const id = set(...args); live.timers.add(id); return id; };
  window.clearInterval = id => { live.timers.delete(id); clear(id); };
  window.WebSocket = class extends Socket {
    constructor(...args) { super(...args); live.sockets.add(this); this.addEventListener('close', () => live.sockets.delete(this)); }
  };
  for (const target of [window, document]) {
    const { addEventListener: add, removeEventListener: remove } = target;
    target.addEventListener = (...args) => { if (!args[2]?.once) live.listeners++; add.apply(target, args); };
    target.removeEventListener = (...args) => { live.listeners--; remove.apply(target, args); };
  }
}

/** Long-lived things on the page now, after a full garbage collection. */
export async function held(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.collectGarbage');
  const { jsEventListeners } = await cdp.send('Memory.getDOMCounters');
  await cdp.detach();
  const live = await page.evaluate(() => ({ timers: __live.timers.size, sockets: __live.sockets.size, global: __live.listeners }));
  return { ...live, listeners: jsEventListeners };
}
