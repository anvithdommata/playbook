import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, open, readFile, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import WebSocket from 'ws';
import { CLI_PROVIDERS, callCliProvider, checkCliProvider, clearCliCache } from '../backend/assistant-cli-providers.mjs';

export function endpoint(site) {
  const url = new URL(site);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) throw Error('Use an HTTPS site origin.');
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = '/helper';
  return url;
}

function exact(m, keys) {
  const fields = keys.split(' ');
  return m && typeof m === 'object' && Object.keys(m).length === fields.length &&
    fields.every(key => Object.hasOwn(m, key));
}
const validId = id => typeof id === 'string' && /^[0-9a-f]{32}$/.test(id);

export function validRequest(m) {
  if (!exact(m, 'effort id model provider system type user') || m.type !== 'run' || !validId(m.id)) return false;
  const entry = CLI_PROVIDERS.find(p => p.id === m.provider);
  return Boolean(entry?.models.some(model => model.id === m.model) && entry.efforts.includes(m.effort) &&
    typeof m.system === 'string' && typeof m.user === 'string' &&
    Buffer.byteLength(m.system) + Buffer.byteLength(m.user) <= 128 * 1024);
}

async function saveToken(file, token) {
  const handle = await open(file, 'wx', 0o600);
  try {
    if (process.platform === 'win32') {
      const run = (name, args) => execFileSync(join(process.env.SystemRoot, 'System32', name), args,
        { windowsHide: true, encoding: 'utf8' });
      const sid = run('whoami.exe', ['/user', '/fo', 'csv', '/nh']).match(/S-1-[\d-]+/)[0];
      run('icacls.exe', [file, '/inheritance:r', '/grant:r', '*' + sid + ':F']);
    }
    await handle.writeFile(token);
  } catch (error) {
    await handle.close();
    await unlink(file).catch(() => {});
    throw error;
  }
  await handle.close();
}

export function connect(url, credentials, { save = async () => {}, env = process.env, log = console.log } = {}) {
  const ws = new WebSocket(url, { maxPayload: 256 * 1024, handshakeTimeout: 10000, perMessageDeflate: false });
  const deps = { env: { ...env, PLAYBOOK_LOCAL_CLI_PROVIDERS: 'true' } };
  for (const key of Object.keys(deps.env))
    if (/^(OPENAI_API_KEY|ANTHROPIC_API_KEY|ANTHROPIC_AUTH_TOKEN|GEMINI_API_KEY|GOOGLE_API_KEY|CODEX_API_KEY)$/i.test(key))
      delete deps.env[key];
  const send = data => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(data)); };
  let active, providers, checking = false;
  async function health() {
    if (!providers || checking || active) return;
    checking = true;
    try {
      clearCliCache();
      const health = await Promise.all(providers.map(async id => {
        const { installed, usable, version } = await checkCliProvider(id, deps);
        return { id, installed, usable, version };
      }));
      send({ type: 'health', health });
    } finally { checking = false; }
  }
  async function receive(m) {
    if (!providers) {
      const pairing = Boolean(credentials.code);
      if (!exact(m, pairing ? 'providers token type' : 'providers type') || m.type !== 'ready' ||
          !Array.isArray(m.providers) || new Set(m.providers).size !== m.providers.length ||
          !m.providers.every(id => CLI_PROVIDERS.some(p => p.id === id)) ||
          (pairing && (typeof m.token !== 'string' || !/^[0-9a-f]{64}$/.test(m.token)))) return ws.close(1008);
      providers = m.providers;
      if (pairing) await save(m.token);
      log('Connected. Keep this window open. Press Ctrl+C to disconnect.');
      return health();
    }
    if (exact(m, 'id type') && m.type === 'cancel' && validId(m.id)) {
      if (active?.id === m.id) active.controller.abort();
      return;
    }
    if (!validRequest(m) || !providers.includes(m.provider)) return ws.close(1008);
    if (active) return send({ type: 'failed', id: m.id });
    const controller = new AbortController();
    active = { id: m.id, controller };
    log(new Date().toISOString() + ' ' + m.provider);
    try {
      const { text } = await callCliProvider(m, { system: m.system, user: m.user, signal: controller.signal }, deps);
      send({ type: 'answer', id: m.id, text });
    } catch {
      send({ type: 'failed', id: m.id });
    } finally { active = null; }
  }
  const timer = setInterval(() => health().catch(() => ws.terminate()), 35000);
  ws.on('open', () => send(credentials));
  ws.on('error', () => ws.terminate());
  ws.on('close', () => { clearInterval(timer); active?.controller.abort(); });
  ws.on('message', (data, binary) => {
    try {
      if (binary) return ws.close(1008);
      receive(JSON.parse(data)).catch(() => ws.terminate());
    } catch { ws.close(1008); }
  });
  return ws;
}

async function main() {
  const url = endpoint(process.argv[2]);
  const dir = join(homedir(), '.playbook');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, createHash('sha256').update(url.origin).digest('hex') + '.token');
  const token = await readFile(file, 'utf8').catch(e => { if (e.code !== 'ENOENT') throw e; });
  if (token !== undefined && !/^[0-9a-f]{64}$/.test(token)) throw Error('Invalid device token');
  let code;
  if (!token) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { code = (await rl.question('Playbook pairing code: ')).trim().toUpperCase(); }
    finally { rl.close(); }
    if (!/^[A-F0-9]{8}-[A-F0-9]{12}$/.test(code)) throw Error('Invalid code');
  }
  const ws = connect(url, token ? { token } : { code }, { save: value => saveToken(file, value) });
  process.once('SIGINT', () => ws.terminate());
  ws.on('close', status => {
    if (status === 4001) {
      unlink(file).catch(() => {});
      console.error('Pairing expired or removed. Get a new code and run the command again.');
    } else if (status === 4002) console.error('This computer is already connected. Wait 35 seconds after a lost connection.');
    else console.log('Disconnected. Run the command again to reconnect.');
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(() => { console.error('Check the HTTPS site, pairing code and private token file.'); process.exitCode = 1; });
