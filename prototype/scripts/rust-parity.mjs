// Sends the same requests to the old JavaScript server and the Rust server and reports every difference.
//
//   cargo build -p playbook-server
//   node scripts/rust-parity.mjs <js app directory> [playbook-server executable]
//
// Both servers use temporary databases and folders, random local ports and no network. The assistant
// is answered by a fake helper in this script. Exits with 1 if anything differs.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import {createServer} from 'node:net';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {gunzipSync} from 'node:zlib';
import {WebSocket} from 'ws';

const root = fileURLToPath(new URL('../', import.meta.url));
const [jsArg, exeArg] = process.argv.slice(2);
if (!jsArg) {
  console.error('Usage: node scripts/rust-parity.mjs <js app directory> [playbook-server executable]');
  process.exit(2);
}
const jsRoot = resolve(jsArg);
const exe = resolve(exeArg || join(root, 'target/debug/playbook-server' + (process.platform === 'win32' ? '.exe' : '')));
for (const file of [join(jsRoot, 'server.mjs'), exe])
  if (!existsSync(file)) {
    console.error('Not found: ' + file);
    process.exit(2);
  }
const {totp} = await import(pathToFileURL(join(jsRoot, 'backend/identity.mjs')).href);

const sandbox = await mkdtemp(join(tmpdir(), 'playbook-parity-'));
const children = [], sockets = [];
const agent = new http.Agent({keepAlive: false});
// Every outside request of the Rust servers goes to this proxy, which refuses it at once.
const refusal = http.createServer((_, res) => res.writeHead(502).end()).listen(0, '127.0.0.1');
refusal.on('connect', (_, socket) => socket.on('error', () => {}).end('HTTP/1.1 502 Offline\r\n\r\n'));
refusal.on('clientError', (_, socket) => socket.destroy());
await once(refusal, 'listening');
const sha = value => createHash('sha256').update(value).digest('hex');

// ---------------------------------------------------------------------------------------------
// Servers

async function freePort() {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const {port} = server.address();
  await new Promise(done => server.close(done));
  return port;
}

async function start(name, rust, extra = {}) {
  const dir = join(sandbox, name + (rust ? '-rust' : '-js'));
  await mkdir(join(dir, 'dist/assets'), {recursive: true});
  const files = {
    'dist/index.html': '<h1>Offline</h1>', 'dist/app.js': 'export {}', 'dist/style.css': 'a{}', 'dist/data.json': '{}',
    'dist/logo.svg': '<svg/>', 'dist/photo.jpg': 'jpg', 'dist/icon.png': 'png', 'dist/assets/note.txt': 'text',
    'secret.txt': 'secret',
    'projection-snapshot.json': JSON.stringify({season: 2026, week: 1, issuedAt: '2026-09-01T00:00:00Z', archived: true,
      players: [{id: 'allen', name: 'Josh Allen', position: 'QB', team: 'BUF', playbook: 21.5, sleeper: 20.25},
        {id: 'jackson', name: 'Lamar Jackson', position: 'QB', team: 'BAL', playbook: 22.5, sleeper: 21.25}]}),
  };
  for (const [file, text] of Object.entries(files)) await writeFile(join(dir, file), text);
  const db = rust ? join(dir, 'test.sqlite') : ':memory:';
  const port = await freePort(), origin = 'http://127.0.0.1:' + port;
  // Outside requests go to a proxy that refuses them, so the Rust server cannot reach a provider.
  const nowhere = 'http://127.0.0.1:' + refusal.address().port;
  const env = {
    SystemRoot: process.env.SystemRoot, TEMP: dir, TMP: dir, TMPDIR: dir, HOME: dir, USERPROFILE: dir, PATH: dir,
    HTTP_PROXY: nowhere, HTTPS_PROXY: nowhere, ALL_PROXY: nowhere, NO_PROXY: '',
    ROLE: 'web', HOST: '127.0.0.1', PORT: String(port), PUBLIC_ORIGIN: origin, DATA_DIR: dir, DATABASE_PATH: db,
    DIST_DIR: join(dir, 'dist'), PLAYBOOK_DEV_PREVIEW_AUTH: 'false', AUTO_STATS: 'false', PLAYBOOK_LOCAL_CLI_PROVIDERS: 'false',
    ASSISTANT_HELPER: 'true', ASSISTANT_HELPER_PROVIDERS: 'codex', MFA_ENCRYPTION_KEY: 'ab'.repeat(32), TRUST_PROXY: '1',
    RATE_LIMIT_AUTH: '1000', RATE_LIMIT_API: '100000', RATE_LIMIT_FLOOD: '100000', MODEL_ARTIFACT_DIR: dir, FORECAST_DIR: dir,
    ...extra,
  };
  for (const [key, value] of Object.entries(env)) if (value === undefined || value === null) delete env[key];
  if (!rust) {
    // A copy, so static files and .env.local come from the temporary folder. The added message
    // hook lets this script write test rows into the private in-memory database.
    const source = (await readFile(join(jsRoot, 'server.mjs'), 'utf8'))
      .replaceAll("'./backend/", "'" + pathToFileURL(join(jsRoot, 'backend')).href + '/')
      .replace('const db=await openDatabase();', '$&\nprocess.on("message",async ([sql,args])=>{try{await db.run(sql,...args);process.send("")}catch(e){process.send(e.message)}});');
    assert(source.includes('process.on("message"'), 'server.mjs changed: cannot add the test hook');
    await writeFile(join(dir, 'server.mjs'), 'globalThis.fetch=async()=>{throw Error("offline")};\n' + source);
  }
  const child = spawn(rust ? exe : process.execPath, rust ? [] : ['--no-warnings', 'server.mjs'],
    {env, cwd: dir, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', ...(rust ? [] : ['ipc'])]});
  children.push(child);
  let errors = '';
  child.stderr.on('data', data => { errors += data; });
  child.on('error', error => { errors += error.message; });
  const server = {origin, port, rust, cookies: {}, ids: new Map(), prompts: []};
  for (let tries = 0; ; tries++) {
    if (child.exitCode !== null || !child.pid || tries > 600) throw Error(`${rust ? 'Rust' : 'JS'} server did not start: ${errors}`);
    if (await request(server, 'GET', '/api/live').then(r => r.status === 200, () => false)) break;
    await delay(100);
  }
  server.sql = async (sql, ...args) => {
    if (rust) {
      const sqlite = new DatabaseSync(db);
      try {
        sqlite.exec('PRAGMA busy_timeout=5000');
        sqlite.prepare(sql).run(...args);
      } finally { sqlite.close(); }
    } else {
      child.send([sql, args]);
      const [error] = await once(child, 'message', {signal: AbortSignal.timeout(5000)});
      if (error) throw Error(error);
    }
  };
  return server;
}

/** `fetch` would tidy the path and hide HEAD bodies and compression, so this uses plain HTTP. */
function request(server, method, path, headers = {}, body) {
  return new Promise((done, failed) => {
    let answered = false;
    const req = http.request({host: '127.0.0.1', port: server.port, method, path, headers, agent, timeout: 30000}, res => {
      answered = true;
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', failed);
      res.on('end', () => done({status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks)}));
    });
    req.on('timeout', () => req.destroy(Error('timeout ' + method + ' ' + path)));
    // A refused upload may be cut off while it is still being sent. The answer still arrives.
    req.on('error', error => { if (!answered) failed(Error(`${server.rust ? 'Rust' : 'JS'} ${method} ${path}: ${error.message}`)); });
    req.end(body);
  });
}

// ---------------------------------------------------------------------------------------------
// Comparison. IDs, codes and times differ on purpose: each ID becomes a number in order of
// appearance, so two servers must still use the same ID in the same places.

function normalize(value, server, key = '') {
  if (Array.isArray(value)) return value.map(item => normalize(item, server));
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [normalize(k, server), normalize(v, server, k)]));
  if (typeof value === 'number' && value > 1e12 && value < 5e12) return '<timestamp>';
  if (key === 'remaining' && value > 1000) return '<running clock>';
  if (typeof value !== 'string') return value;
  // The JS text has a doubled space here, which no page shows.
  if (key === 'context') return value.replace('  ·', ' ·');
  if (key === 'storage') {
    assert.equal(value, server.rust ? 'sqlite-embedded' : 'postgres-embedded');
    return '<embedded>';
  }
  if (key === 'secret') {
    assert.match(value, /^[A-Z2-7]{32}$/);
    return '<secret>';
  }
  if (key === 'uri') return value.replace(/secret=[A-Z2-7]+/, 'secret=<secret>');
  // JSON kept as text inside a field, such as an audit detail.
  if (/^[[{].*[\]}]$/s.test(value)) try { return {json: normalize(JSON.parse(value), server)}; } catch {}
  if (key === 'code' && /^[A-F0-9]+(-[A-F0-9]+)+$/.test(value)) return '<pairing code>';
  const known = id => {
    if (!server.ids.has(id)) server.ids.set(id, '<id' + server.ids.size + '>');
    return server.ids.get(id);
  };
  return value
    .replace(/\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b|\b[a-f\d]{32}\b|\b[a-f\d]{12}\b/g, known)
    .replace(/\bnfl-[\da-f]{10,40}\b/g, known)
    .replaceAll(server.origin, '<origin>')
    .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|\+00:00)/g, date => date.startsWith('2026-09-01') ? date : '<date>');
}

let comparisons = 0, failures = 0;
const covered = new Set();
function same(label, [js, rust]) {
  comparisons++;
  try {
    assert.deepEqual(rust, js);
  } catch (error) {
    failures++;
    // "+" lines are Rust, "-" lines are JavaScript.
    console.error(`\nDIFFERENT ${label}\n${error.message.split('\n').slice(3, 60).join('\n').slice(0, 2500)}`);
  }
}

const shownHeaders = ['allow', 'cache-control', 'content-type', 'content-encoding', 'content-length', 'vary', 'retry-after', 'connection',
  'x-frame-options', 'x-content-type-options', 'referrer-policy', 'content-security-policy', 'x-request-id', 'location'];

function comparer(servers) {
  return async function compare(path, body, user = 'a', options = {}) {
    const method = options.method || (body === undefined ? 'GET' : 'POST');
    const values = await Promise.all(servers.map(async server => {
      const route = (typeof path === 'function' ? path(server) : path).replace(':league', server.league || 'demo');
      const payload = typeof body === 'function' ? body(server) : body;
      const text = payload === undefined ? undefined : typeof payload === 'string' ? payload : JSON.stringify(payload);
      const headers = {'X-Request-ID': 'f'.repeat(32), Origin: server.origin};
      if (text !== undefined) headers['Content-Type'] = 'application/json';
      if (server.cookies[user]) headers.Cookie = server.cookies[user];
      for (const [name, value] of Object.entries(options.headers || {})) {
        if (value === null) delete headers[name];
        else headers[name] = typeof value === 'function' ? value(server) : value;
      }
      const reply = await request(server, method, route, headers, text);
      const shown = Object.fromEntries(shownHeaders.filter(name => name in reply.headers).map(name => [name, reply.headers[name]]));
      const zipped = shown['content-encoding'] === 'gzip';
      const raw = (zipped ? gunzipSync(reply.body) : reply.body).toString();
      const isJson = shown['content-type'] === 'application/json';
      const data = isJson && raw ? JSON.parse(raw) : raw;
      // Rust always declares the length. Node sends static files and empty answers in chunks instead.
      // Browsers treat both alike, so only a wrong length counts.
      if (method !== 'HEAD' && 'content-length' in shown) assert.equal(Number(shown['content-length']), reply.body.length, method + ' ' + route + ' content-length');
      delete shown['content-length'];
      const cookie = reply.headers['set-cookie']?.[0];
      if (cookie) server.cookies[user] = cookie.split(';')[0];
      if (options.save && reply.status < 300) options.save(server, data);
      const result = {
        status: reply.status, headers: shown, cookie: cookie?.replace(/pb_session=[a-f0-9]{64}/, 'pb_session=<token>'),
        data: normalize(data, server),
      };
      return options.view ? options.view(result) : result;
    }));
    const label = `${method} ${typeof path === 'function' ? path({}) : path}${options.note ? ' (' + options.note + ')' : ''}`;
    covered.add(method + ' ' + (typeof path === 'function' ? path({}) : path).split('?')[0]);
    same(label, values);
    // A wrong expectation means this script no longer tests what it says, even if both agree.
    if (options.status && values[0].status !== options.status) {
      failures++;
      console.error(`\nUNEXPECTED ${label}: JavaScript answered ${values[0].status}, not ${options.status}: ${JSON.stringify(values[0].data).slice(0, 300)}`);
    }
    return values;
  };
}

// ---------------------------------------------------------------------------------------------
// The old route table is the list of routes and methods to check.

const api = await readFile(join(jsRoot, 'backend/api.mjs'), 'utf8');
const quoted = text => [...text.matchAll(/'([\w/-]+)'/g)].map(match => match[1]);
const routes = new Map();
for (const [, list, allow] of api.matchAll(/for \(const route of \[([\s\S]*?)\]\) \{\s*methods\.set\('\/api\/' \+ route, '([^']+)'/g))
  for (const name of quoted(list)) routes.set('/api/' + name, allow);
for (const [, type, list] of api.matchAll(/const league(GetPost|Get|Post)Actions = new Set\(\[([\s\S]*?)\]\)/g))
  for (const name of quoted(list)) routes.set('/api/leagues/:league/' + name, {Get: 'GET', Post: 'POST', GetPost: 'GET, POST'}[type]);
routes.set('/api/players/allen/research', 'GET');
routes.set('/api/stats/nfl-0000000000', 'GET');
assert(routes.size > 75, 'Could not read the route table from backend/api.mjs');

async function checkRouting(servers) {
  const compare = comparer(servers);
  for (const [path, allow] of routes) {
    const wrong = allow === 'GET' ? 'POST' : allow === 'POST' ? 'GET' : 'DELETE';
    const [js] = await compare(path, wrong === 'POST' ? {} : undefined, 'nobody', {method: wrong, status: 405, note: 'wrong method'});
    assert.equal(js.headers.allow, allow, path);
    // Signed out, so this shows which routes ask for a session. HEAD is not GET for the API.
    for (const method of allow.split(', ')) await compare(path, method === 'POST' ? {} : undefined, 'nobody', {method, note: 'signed out'});
  }
  await compare('/api/live', undefined, 'nobody', {method: 'HEAD', status: 405});
  for (const path of ['/api/nothing', '/api/', '/api/leagues/', '/api/leagues/demo/nothing', '/api/leagues/demo/season/more', '/api/auth/dev-switch',
    '/api/players/a.b/research', '/api/stats/other'])
    for (const body of [undefined, {}]) await compare(path, body, 'nobody', {note: 'unknown'});
}

async function checkStatic(servers) {
  const compare = comparer(servers);
  for (const path of ['/', '/index.html', '/app.js', '/style.css', '/data.json', '/logo.svg', '/photo.jpg', '/icon.png', '/assets/note.txt', '/app.js?v=1',
    '/missing', '/assets', '/assets/', '/%zz', '/..%2fsecret.txt', '/../secret.txt', '/%2e%2e/secret.txt', '/..%5csecret.txt', '/%2e%2e%2fdist-other', '/a%00b', '//app.js', '/apix'])
    for (const method of ['GET', 'HEAD']) await compare(path, undefined, 'nobody', {method});
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) await compare('/', undefined, 'nobody', {method, status: 405});
}

async function checkRequestRules(servers) {
  const compare = comparer(servers), path = '/api/auth/register';
  await compare(path, {}, 'nobody', {headers: {Origin: 'https://invalid.example'}, status: 403});
  await compare(path, {}, 'nobody', {headers: {Origin: null}, status: 403, note: 'no Origin'});
  await compare(path, {}, 'nobody', {headers: {Origin: 'null'}, status: 403, note: 'null Origin'});
  await compare(path, {}, 'nobody', {headers: {Origin: s => s.origin.replace('127.0.0.1', 'localhost')}, status: 403, note: 'other loopback name'});
  await compare(path, {}, 'nobody', {headers: {'Content-Type': 'text/plain'}, status: 415});
  await compare(path, {}, 'nobody', {headers: {'Content-Type': null}, status: 415, note: 'no type'});
  await compare(path, {}, 'nobody', {headers: {'Content-Type': 'application/json; charset=utf-8'}, status: 400, note: 'charset'});
  for (const [note, text] of Object.entries({broken: '[', array: '[]', null: 'null', number: '5', empty: '', invalidEscape: '{"email":"\\x"}'}))
    await compare(path, text, 'nobody', {status: 400, note});
  await compare(path, JSON.stringify({email: 'x'.repeat(65536 - 12)}), 'nobody', {status: 400, note: 'largest body'});
  await compare(path, 'x'.repeat(65537), 'nobody', {status: 413, note: 'too large'});
  await compare(path, 'x'.repeat(65537), 'nobody', {headers: {'Transfer-Encoding': 'chunked'}, status: 413, note: 'too large, chunked'});
  await compare('/api/live', undefined, 'nobody', {headers: {'X-Request-ID': 'not-an-id'}, view: r => ({...r, headers: {...r.headers, 'x-request-id': r.headers['x-request-id'].replace(/^[a-f0-9]{32}$/, '<new id>')}}), note: 'bad request ID'});
  for (const path of ['/api/live', '/api/ready', '/api/health', '/api/auth/me']) await compare(path, undefined, 'nobody', {status: 200});
  await compare('/api/auth/me', undefined, 'nobody', {headers: {Cookie: 'pb_session=' + 'ab'.repeat(32)}, status: 200, note: 'unknown session'});
  await compare('/api/leagues', undefined, 'nobody', {headers: {Cookie: 'pb_session=' + 'ab'.repeat(32)}, status: 401, note: 'unknown session'});
}

const password = 'parity password 1';
const tokenFor = async (servers, user, purpose, life = 60000) => {
  const token = randomBytes(32).toString('hex');
  for (const server of servers)
    await server.sql('INSERT INTO identity_tokens SELECT ?,id,?,CAST(? AS BIGINT) FROM users WHERE email=?', sha(token), purpose, String(Date.now() + life), user + '@example.test');
  return token;
};

async function checkAccounts(servers) {
  const compare = comparer(servers);
  for (const body of [{}, {email: 'bad', password}, {email: 'a b@x.y', password}, {email: 'a@example.test', password: 'short'}, {email: 'a@example.test', password: 'x'.repeat(129)},
    {email: 'x'.repeat(250) + '@x.yy', password}, {email: 5, password}, {email: ['odd@example.test'], password: 12345678901}])
    await compare('/api/auth/register', body, 'nobody', {note: JSON.stringify(body).slice(0, 60)});
  for (const user of ['a', 'b', 'c']) {
    const account = {email: user === 'a' ? ' A@Example.test ' : user + '@example.test', password};
    await compare('/api/auth/register', account, user, {status: 202});
    await compare('/api/auth/register', account, user, {status: 202, note: 'again'});
    await compare('/api/auth/login', account, user, {status: 403, note: 'not verified'});
    // Draft order follows the user ID, so both servers need the same one.
    for (const server of servers) await server.sql('UPDATE users SET id=? WHERE email=?', 'user-' + user, user + '@example.test');
    const old = await tokenFor(servers, user, 'verify', -1000);
    await compare('/api/auth/verify-email', {token: old}, user, {status: 400, note: 'expired'});
    const token = await tokenFor(servers, user, 'verify');
    await compare('/api/auth/reset-password', {token, password}, user, {status: 400, note: 'wrong purpose'});
    await compare('/api/auth/verify-email', {token}, user, {status: 200});
    await compare('/api/auth/verify-email', {token}, user, {status: 400, note: 'used'});
    await compare('/api/auth/login', account, user, {status: 200});
  }
  for (const body of [{token: 5}, {token: 'z'.repeat(64)}, {}]) await compare('/api/auth/verify-email', body, 'nobody', {status: 400, note: JSON.stringify(body)});
  await compare('/api/auth/login', {email: 'a@example.test', password: 'wrong password'}, 'nobody', {status: 401});
  await compare('/api/auth/login', {email: 'none@example.test', password}, 'nobody', {status: 401});
  await compare('/api/auth/login', {email: 'a@example.test', password: 'x'.repeat(129)}, 'nobody', {status: 400});
  await compare('/api/auth/me');
  for (const action of ['request-verification', 'request-reset']) await compare('/api/auth/' + action, {email: 'a@example.test'}, 'a', {status: 503});
}

async function checkSecurity(servers) {
  const compare = comparer(servers), post = (action, ...args) => compare('/api/auth/' + action, ...args);
  const next = server => totp(server.secret, Math.floor(Date.now() / 30000) + 1);
  const login = {email: 'c@example.test', password};
  await compare('/api/auth/mfa/status', undefined, 'c');
  await post('mfa/start', {currentPassword: 'wrong'}, 'c', {status: 401});
  await post('mfa/enable', {currentPassword: password, code: '000000'}, 'c', {status: 409, note: 'not started'});
  await post('mfa/disable', {currentPassword: password, code: '000000'}, 'c', {status: 409, note: 'not enabled'});
  await post('mfa/start', {currentPassword: password}, 'c', {status: 200, save: (s, r) => { s.secret = decode(r.secret); }});
  await post('mfa/enable', {currentPassword: password, code: 'abc'}, 'c', {status: 401});
  await post('mfa/enable', s => ({currentPassword: password, code: totp(s.secret)}), 'c', {status: 200});
  await compare('/api/auth/me', undefined, 'c', {status: 200, note: 'signed out by MFA'});
  await post('login', login, 'c', {status: 401, note: 'no code'});
  await post('login', s => ({...login, code: s.code = next(s)}), 'c', {status: 200});
  await post('login', s => ({...login, code: s.code}), 'nobody', {status: 401, note: 'code used twice'});
  await compare('/api/auth/mfa/status', undefined, 'c');
  await post('mfa/start', {currentPassword: password}, 'c', {status: 409, note: 'already enabled'});
  await post('mfa/disable', s => ({currentPassword: password, code: s.code}), 'c', {status: 401, note: 'code used twice'});
  // Allow the same code again instead of waiting 30 seconds.
  for (const server of servers) await server.sql('UPDATE mfa SET last_step=-1');
  await post('mfa/disable', s => ({currentPassword: password, code: next(s)}), 'c', {status: 200});
  await post('login', login, 'c', {status: 200});
  await post('change-password', {currentPassword: 'wrong', password: 'another password'}, 'c', {status: 401});
  await post('change-password', {currentPassword: password, password: 'short'}, 'c', {status: 400});
  await post('change-password', {currentPassword: password, password: 'another password'}, 'c', {status: 200});
  await compare('/api/leagues', undefined, 'c', {status: 401, note: 'signed out by password change'});
  await post('login', login, 'c', {status: 401, note: 'old password'});
  const token = await tokenFor(servers, 'c', 'reset');
  await post('reset-password', {token, password: 'short'}, 'c', {status: 400});
  await post('reset-password', {token, password}, 'c', {status: 200});
  await post('login', login, 'c', {status: 200});
  await post('logout', {}, 'c', {status: 200});
  await compare('/api/auth/me', undefined, 'c');
  await post('logout', {}, 'c', {status: 200, note: 'again'});
  await post('login', login, 'c', {status: 200});
  await post('logout-all', {}, 'c', {status: 200});
  await compare('/api/leagues', undefined, 'c', {status: 401});
  await post('login', login, 'c', {status: 200});
}

function decode(secret) {
  const bits = [...secret].map(char => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(char).toString(2).padStart(5, '0')).join('');
  return Buffer.from(bits.match(/.{8}/g).map(byte => parseInt(byte, 2)));
}

async function checkSavedItems(servers) {
  const compare = comparer(servers);
  await compare('/api/catalog');
  await compare('/api/catalog', undefined, 'a', {headers: {'Accept-Encoding': 'gzip'}});
  await compare('/api/catalog', undefined, 'a', {headers: {'Accept-Encoding': 'br, gzip;q=0'}});
  for (const body of [{name: 'Mine', players: ['allen', 'allen', 'cook']}, {name: 'Mine', players: ['cook']}, {name: '', players: []}, {name: 'x'.repeat(61), players: []},
    {name: 'Mine', players: [5]}, {name: 'Mine', players: 'allen'}, {name: 5, players: []}, {name: 'Mine', players: Array(1001).fill('a')}])
    await compare('/api/sheets', body, 'a', {note: JSON.stringify(body).slice(0, 50)});
  await compare('/api/sheets');
  await compare('/api/sheets', undefined, 'b');
  for (const body of [{player: 'allen', saved: true}, {player: 'cook', saved: true}, {player: 'cook', saved: false}, {player: 'nobody', saved: true}, {player: 'allen', saved: 1}, {}])
    await compare('/api/watchlist', body, 'a', {note: JSON.stringify(body)});
  await compare('/api/watchlist');
  for (const body of [{player: 'allen', tier: 1, note: 'Top'}, {player: 'allen', tier: '2', note: ''}, {player: 'allen', tier: 21, note: ''}, {player: 'allen', tier: 1.5, note: ''},
    {player: 'none', tier: 1, note: ''}, {player: 'allen', tier: 1, note: 5}, {player: 'allen', tier: 1, note: 'x'.repeat(2001)}, {player: 'allen', tier: '', note: ''}, {player: 'allen', tier: true, note: ''}])
    await compare('/api/board-notes', body, 'a', {note: JSON.stringify(body).slice(0, 60)});
  await compare('/api/board-notes');
  await compare('/api/notifications');
  await compare('/api/projections');
  for (const query of ['', '?season=2026&week=1', '?season=x&week=1', '?season=2026&week=19', '?season=1999&week=1', '?week=1', '?season=&week=']) {
    await compare('/api/forecast' + query);
    await compare('/api/players/allen/research' + query);
  }
  await compare('/api/players/allen/research?other=1', undefined, 'a', {status: 400});
  await compare('/api/players/none/research?season=2026&week=1');
  for (const path of ['/api/football', '/api/football/public', '/api/trending', '/api/stats/nfl-0000000000']) await compare(path, undefined, 'a', {note: 'offline'});
}

async function checkAdmin(servers) {
  const compare = comparer(servers), asOf = '2026-09-01T00:00:00Z';
  for (const path of ['overview', 'live-status', 'model-readiness', 'prediction-inputs']) await compare('/api/admin/' + path, undefined, 'b', {status: 403});
  for (const path of ['catalog', 'model-config', 'simulate']) await compare('/api/admin/' + path, {}, 'b', {status: 403});
  for (const server of servers) await server.sql("UPDATE users SET role='ADMIN' WHERE id='user-a'");
  for (const body of [{version: 'v1', notes: 'First'}, {version: 'v1', notes: 'Again'}, {version: 'bad version', notes: ''}, {version: 'v2'}, {version: 5, notes: ''}, {version: 'v3', notes: 'x'.repeat(2001)}])
    await compare('/api/admin/model-config', body, 'a', {note: JSON.stringify(body).slice(0, 50)});
  for (const teams of [undefined, 4, '6', 1, 13, 2.5, 'x', null]) await compare('/api/admin/simulate', {teams}, 'a', {note: 'teams ' + teams});
  const player = {id: 'new-player', name: 'New Player', position: 'WR', team: 'GB'};
  const update = {provider: 'Parity', version: 'one', asOf, players: [player]};
  for (const [note, change] of Object.entries({ok: {}, again: {}, 'no provider': {provider: ' '}, 'no zone': {asOf: '2026-09-01T00:00:00'}, future: {asOf: '2099-01-01T00:00:00Z'}, empty: {players: []},
    duplicate: {players: [player, player]}, 'bad position': {players: [{...player, position: 'LB'}]}, 'moved position': {version: 'two', players: [{...player, position: 'RB'}]},
    prototype: {players: [{...player, id: 'constructor'}]}, rename: {version: 'three', players: [{...player, name: 'Renamed Player'}]}}))
    await compare('/api/admin/catalog', {...update, ...change}, 'a', {note});
  await compare('/api/admin/catalog', 'x'.repeat(100000), 'a', {status: 400, note: 'larger body limit'});
  await compare('/api/admin/catalog', 'x'.repeat(524289), 'a', {status: 413});
  await compare('/api/catalog', undefined, 'a', {note: 'after import'});
  await compare('/api/admin/overview', undefined, 'a', {status: 200});
  await compare('/api/admin/live-status');
  await compare('/api/admin/model-readiness');
  await compare('/api/admin/model-readiness?x=1', undefined, 'a', {status: 400});
  for (const query of ['', '?season=2026&week=1', '?season=2026&week=0']) await compare('/api/admin/prediction-inputs' + query);
}

async function checkLeague(servers) {
  const compare = comparer(servers), league = (action, ...args) => compare('/api/leagues/:league/' + action, ...args);
  const later = ms => new Date(Date.now() + ms).toISOString();
  const lockWeek = async week => { for (const s of servers) await s.sql('UPDATE league_weeks SET locks_at=CAST(? AS BIGINT) WHERE league=? AND week=CAST(? AS BIGINT)', String(Date.now() - 1000), s.league, String(week)); };
  for (const body of [{name: 'ab'}, {name: 'x'.repeat(81)}, {name: 'League', faab: -1}, {name: 'League', faab: 1.5}, {name: 'League', faab: 10001}, {name: 'League', faab: 'x'}])
    await compare('/api/leagues', body, 'a', {status: 400, note: JSON.stringify(body).slice(0, 40)});
  await compare('/api/leagues', {name: ' Offline League ', faab: '50'}, 'a', {status: 201, save: (s, r) => { s.league = r.id; s.invite = r.code; }});
  await compare('/api/leagues/join', {code: 'none'}, 'b', {status: 404});
  await compare('/api/leagues/join', s => ({code: s.invite}), 'b', {status: 200});
  await compare('/api/leagues/join', s => ({code: s.invite}), 'b', {status: 200, note: 'again'});
  await compare('/api/leagues');
  await compare('/api/leagues', undefined, 'b');
  for (const action of ['workspace', 'season', 'draft-state', 'claims', 'messages', 'waiver-deadline', 'reports', 'season-export', 'player-comments?player=allen']) {
    await league(action, undefined, 'c', {status: 404, note: 'not a member'});
    await league(action, undefined, 'a', {note: 'new league'});
  }
  for (const week of ['0', '19', '1.5', 'x', '']) await league('workspace?week=' + week);

  // An empty request to every action shows which check comes first: league, role, phase or fields.
  const emptyRequests = async note => {
    for (const [route, allow] of routes) {
      const action = route.split(':league/')[1];
      if (!action || !allow.includes('POST') || ['season-archive', 'resolve', 'playoffs', 'playoff-advance'].includes(action)) continue;
      for (const user of ['a', 'b', 'c']) await league(action, {}, user, {note: `empty, ${note}, ${user}`});
    }
  };
  await emptyRequests('new league');

  // Roster format, then a draft of allen, jackson, gibbs, cook.
  for (const body of [{kicker: true, defense: true, irSlots: 5}, {kicker: 1, defense: true, irSlots: 1}, {}]) await league('roster-format', body, 'a', {status: 400, note: JSON.stringify(body)});
  await league('roster-format', {kicker: true, defense: true, irSlots: 1}, 'b', {status: 403});
  await league('roster-format', {kicker: true, defense: false, irSlots: 1}, 'a', {status: 200});
  await league('workspace');
  await league('draft-queue', {players: ['cook', 'allen']}, 'b', {status: 200});
  for (const players of [['cook', 'cook'], ['none'], 'cook', Array(101).fill('cook')]) await league('draft-queue', {players}, 'b', {status: 400, note: JSON.stringify(players).slice(0, 30)});
  await league('draft-pick', {revision: 1, player: 'allen'}, 'a', {status: 409, note: 'not started'});
  await league('draft-start', {rounds: 2, clock: 60}, 'b', {status: 403});
  for (const body of [{rounds: 0}, {rounds: 99}, {rounds: 2, clock: 5}, {rounds: 'x'}, {rounds: null}]) await league('draft-start', body, 'a', {status: 400, note: JSON.stringify(body)});
  const live = await Promise.all(servers.map(s => liveDraft(s, 'a')));
  await league('draft-start', {rounds: 2, clock: 60}, 'a', {status: 200});
  await league('draft-start', {rounds: 2, clock: 60}, 'a', {status: 409, note: 'again'});
  await compare('/api/leagues/join', s => ({code: s.invite}), 'c', {status: 409, note: 'after draft started'});
  await league('roster-format', {kicker: true, defense: false, irSlots: 1}, 'a', {status: 409, note: 'after draft started'});
  const state = user => league('draft-state', undefined, user, {status: 200, save: (s, r) => { s.revision = r.draft.revision; }});
  const pick = (user, player, status) => league('draft-pick', s => ({revision: s.revision, player}), user, {status, note: user + ' ' + player});
  await state('b');
  await pick('b', 'jackson', 403);
  await pick('a', 'none', 409);
  await pick('a', 'allen', 200);
  await pick('b', 'jackson', 409);
  await state('a');
  await league('draft-control', s => ({revision: s.revision, action: 'pause'}), 'b', {status: 403});
  await league('draft-control', s => ({revision: s.revision, action: 'other'}), 'a', {note: 'unknown action'});
  await league('draft-control', s => ({revision: s.revision, action: 'undo'}), 'a', {status: 409, note: 'not paused'});
  await league('draft-control', s => ({revision: s.revision, action: 'pause'}), 'a', {status: 200});
  await state('a');
  await pick('b', 'jackson', 409);
  await league('draft-control', s => ({revision: s.revision, action: 'undo'}), 'a', {status: 200});
  await state('a');
  await league('draft-control', s => ({revision: s.revision, action: 'undo'}), 'a', {status: 409, note: 'nothing left'});
  await league('draft-control', s => ({revision: s.revision, action: 'resume'}), 'a', {status: 200});
  for (const [user, player] of [['a', 'allen'], ['b', 'jackson'], ['b', 'gibbs'], ['a', 'cook']]) {
    await state(user);
    await pick(user, player, 200);
  }
  await state('a');
  await pick('a', 'reed', 409);
  await delay(200);
  same('WebSocket /ws draft messages', servers.map((s, i) => live[i].messages.map(text => normalize(JSON.parse(text), s))));

  await emptyRequests('drafted');
  // Schedule and lineups.
  await league('workspace');
  await league('season-create', {year: 2026, weeks: 2}, 'b', {status: 403});
  for (const body of [{year: 2019, weeks: 1}, {year: 2026, weeks: 17}, {}]) await league('season-create', body, 'a', {status: 400, note: JSON.stringify(body)});
  await league('season-create', {year: 2026, weeks: 2}, 'a', {status: 200});
  await league('season-create', {year: 2026, weeks: 2}, 'a', {status: 409, note: 'again'});
  await league('season');
  await league('lineup', {week: 1, lineup: []}, 'a', {status: 409, note: 'no lock yet'});
  for (const body of [{week: 1, locksAt: '2026-01-01T00:00:00Z'}, {week: 1, locksAt: '2099-01-01T00:00:00'}, {week: 19, locksAt: later(3600000)}, {week: 1, locksAt: 5}])
    await league('week-lock', body, 'a', {status: 400, note: JSON.stringify(body)});
  await league('week-lock', {week: 1, locksAt: later(3600000)}, 'b', {status: 403});
  for (const week of [1, 2]) await league('week-lock', {week, locksAt: later(3600000)});
  await league('week-lock', {week: 1, locksAt: later(3600000)}, 'a', {status: 409});
  for (const [note, body] of Object.entries({unowned: {week: 1, lineup: [{player: 'jackson', slot: 'QB'}]}, slot: {week: 1, lineup: [{player: 'allen', slot: 'RB1'}]}, unknown: {week: 1, lineup: [{player: 'allen', slot: 'XX'}]},
    twice: {week: 1, lineup: [{player: 'cook', slot: 'RB1'}, {player: 'cook', slot: 'RB2'}]}, text: {week: 1, lineup: 'x'}, item: {week: 1, lineup: [null]}, reserve: {week: 1, lineup: [{player: 'cook', slot: 'IR1'}]}}))
    await league('lineup', body, 'a', {note});
  await league('lineup', {week: 1, lineup: [{player: 'allen', slot: 'QB'}]}, 'a', {status: 200});
  await league('lineup', {week: 1, lineup: [], expected: []}, 'a', {status: 409, note: 'changed elsewhere'});
  for (const body of [{week: 1, player: 'cook', reason: 'short'}, {week: 1, player: 'jackson-x', reason: 'Out with an injury'}, {week: 0, player: 'cook', reason: 'Out with an injury'}])
    await league('reserve-authorize', body, 'a', {note: JSON.stringify(body)});
  await league('reserve-authorize', {week: 1, player: 'cook', reason: ' Out with an injury '}, 'a', {status: 200});
  await league('lineup', {week: 1, lineup: [{player: 'allen', slot: 'QB'}, {player: 'cook', slot: 'IR1'}]}, 'a', {status: 200});
  await league('workspace');

  await emptyRequests('season');
  // Claims.
  for (const body of [{player: 'reed', bid: 51}, {player: 'reed', bid: -1}, {player: 'reed', bid: 1.5}, {player: 'reed'}, {player: 'reed', bid: 'x'}, {player: 'none', bid: 1}, {player: 'jackson', bid: 1},
    {player: 'reed', bid: 1, drop_player: 'jackson'}, {player: 'reed', bid: 1, drop_player: 'allen'}, {player: 'reed', bid: 1, priority: 1001}])
    await league('claims', body, 'a', {note: JSON.stringify(body)});
  await league('claims', {player: 'reed', bid: 2, priority: 1}, 'a', {status: 201});
  await league('claims', {player: 'reed', bid: 3}, 'a', {status: 409, note: 'again'});
  await league('claims', {player: 'reed', bid: '5'}, 'b', {status: 201});
  await league('claims', {player: 'waddle', bid: 1}, 'b');
  await league('claims', undefined, 'a', {save: (s, r) => { s.claim = (r.claims || r)[0].id; }});
  await league('claims', undefined, 'b');
  for (const change of [{bid: 99}, {bid: 3.5}, {bid: 4, priority: 2000}, {bid: 4, drop_player: 'jackson'}, {bid: 4, priority: 2}, {id: 5, bid: 4}, {id: 'none', bid: 4}])
    await league('claim-edit', s => ({id: s.claim, ...change}), 'a', {note: JSON.stringify(change)});
  await league('claim-edit', s => ({id: s.claim, bid: 1}), 'b', {status: 409, note: 'not mine'});
  await league('claim-cancel', s => ({id: s.claim}), 'b', {status: 409, note: 'not mine'});
  for (const body of [{deadline: '2020-01-01T00:00:00Z'}, {deadline: later(3600000).slice(0, -1)}, {}]) await league('waiver-deadline', body, 'a', {status: 400, note: Object.keys(body).join()});
  await league('waiver-deadline', {deadline: later(3600000)}, 'b', {status: 403});
  await league('waiver-deadline', {deadline: later(3600000)}, 'a');
  await league('waiver-deadline', {deadline: later(7200000)}, 'a', {status: 409});
  await league('waiver-deadline');
  await league('resolve', {}, 'a', {status: 409, note: 'before the deadline'});
  await league('resolve', {}, 'b', {status: 403});

  // Trades.
  for (const change of [{recipient: 'user-a'}, {recipient: 'user-c'}, {give: []}, {give: ['gibbs']}, {give: ['allen']}, {give: ['cook', 'cook']}, {take: 'gibbs'}, {take: []}])
    await league('trades', {recipient: 'user-b', give: ['cook'], take: ['gibbs'], ...change}, 'a', {note: JSON.stringify(change)});
  const offer = async () => {
    await league('trades', {recipient: 'user-b', give: ['allen'], take: ['gibbs']}, 'a');
    await league('workspace', undefined, 'a', {save: (s, r) => { s.trade = r.trades.find(t => t.status === 'PENDING')?.id; }});
  };
  await league('lineup', {week: 1, lineup: []}, 'a', {status: 200, note: 'bench all'});
  await offer();
  await league('trade-action', s => ({id: s.trade, action: 'accept'}), 'a', {status: 403});
  await league('trade-action', s => ({id: s.trade, action: 'cancel'}), 'b', {status: 403});
  await league('trade-action', s => ({id: s.trade, action: 'other'}), 'b', {status: 400});
  await league('trade-action', {id: 'none', action: 'accept'}, 'b', {status: 409});
  await league('trade-action', s => ({id: s.trade, action: 'cancel'}), 'a', {status: 200});
  await offer();
  await league('trade-action', s => ({id: s.trade, action: 'reject'}), 'b', {status: 200});
  await offer();
  for (const s of servers) await s.sql("UPDATE ownership SET user_id='user-a' WHERE league_id=? AND player='gibbs'", s.league);
  await league('trade-action', s => ({id: s.trade, action: 'accept'}), 'b', {status: 409, note: 'player has moved'});
  await league('workspace', undefined, 'b', {note: 'after a refused trade'});
  for (const s of servers) await s.sql("UPDATE ownership SET user_id='user-b' WHERE league_id=? AND player='gibbs'", s.league);
  await league('trade-action', s => ({id: s.trade, action: 'accept'}), 'b', {status: 200});
  await league('workspace', undefined, 'b', {note: 'after a trade'});

  // Drops, corrections, messages and reports.
  await league('drop', {player: 'jackson'}, 'a', {status: 409});
  await league('drop', {player: 'cook'}, 'a', {status: 200});
  for (const body of [{player: 'cook', owner: 'user-a', reason: 'short'}, {player: 'cook', owner: 'user-c', reason: 'Correcting a mistake'}, {player: 'none', owner: 'user-a', reason: 'Correcting a mistake'}])
    await league('roster-adjust', body, 'a', {status: 400, note: JSON.stringify(body)});
  await league('roster-adjust', {player: 'cook', owner: 'user-a', reason: 'Correcting a mistake'}, 'b', {status: 403});
  await league('roster-adjust', {player: 'cook', owner: 'user-a', reason: 'Correcting a mistake'}, 'a', {status: 200});
  await league('messages', {text: ' '}, 'a', {status: 400});
  await league('messages', {text: 'x'.repeat(2001)}, 'a', {status: 400});
  await league('messages', {text: ' <b>Hello</b> '}, 'a');
  await league('messages', {text: 'Too soon'}, 'a', {status: 429});
  await league('messages', {text: 'Hi'}, 'b');
  await league('messages', undefined, 'b', {save: (s, r) => { s.message = Math.min(...(r.messages || r).map(m => m.id)); }});
  for (const before of ['1', '2', '0', 'x', '1.5']) await league('messages?before=' + before);
  await league('message-report', s => ({message: s.message, reason: 'Rude words'}), 'b');
  await league('message-report', {message: 9999, reason: 'Rude words'}, 'b', {status: 404});
  await league('message-report', s => ({message: s.message, reason: ''}), 'b', {status: 400});
  await league('reports', undefined, 'b', {status: 403});
  await league('reports', undefined, 'a', {save: (s, r) => { s.report = (r.reports || r)[0].id; }});
  await league('report-resolve', s => ({id: s.report}), 'a');
  await league('report-resolve', {id: 9999}, 'a', {status: 404});
  for (const body of [{member: 'user-b', blocked: true}, {member: 'user-a', blocked: true}, {member: 'user-b', blocked: 1}]) await league('block-member', body, 'a', {note: JSON.stringify(body)});
  await league('messages', undefined, 'a', {note: 'member blocked'});
  await league('block-member', {member: 'user-b', blocked: false}, 'a', {status: 200});
  await league('message-delete', s => ({id: s.message}), 'b', {status: 403});
  for (const id of ['x', 0, null, 1.5]) await league('message-delete', {id}, 'a', {status: 400, note: String(id)});
  await league('message-delete', s => ({id: String(s.message)}), 'a', {status: 200});
  await league('messages');
  await league('player-comments', {player: 'allen', body: ' Good '}, 'a', {status: 201});
  await league('player-comments', {player: 'allen', body: ''}, 'a', {status: 400});
  await league('player-comments', {player: 'none', body: 'x'}, 'a', {status: 400});
  await league('player-comments?player=allen');
  await league('player-comments', undefined, 'a', {status: 400});
  await compare('/api/notifications', undefined, 'b', {save: (s, r) => assert(r.unread !== 0 || r.length || r.items?.length)});
  await compare('/api/notifications', {seen: true, enabled: false}, 'b', {status: 200});
  await compare('/api/notifications', undefined, 'b');

  // Waivers settle once the deadline has passed.
  for (const s of servers) await s.sql('UPDATE waiver_runs SET deadline=CAST(? AS BIGINT) WHERE league=?', String(Date.now() - 1000), s.league);
  await league('claims', {player: 'lamb', bid: 1}, 'a', {note: 'after the deadline'});
  await league('claim-cancel', s => ({id: s.claim}), 'a', {note: 'after the deadline'});
  await league('resolve', {}, 'a');
  await league('resolve', {}, 'a', {note: 'again'});
  await league('claims');
  await league('claims', undefined, 'b');
  await league('workspace', undefined, 'b', {note: 'after waivers'});

  // Scoring, playoffs, archive and the next season.
  for (const week of [1, 2]) await league('lineup', {week, lineup: [{player: 'jackson', slot: 'QB'}]}, 'b', {note: 'week ' + week});
  await lockWeek(1);
  await lockWeek(2);
  await league('lineup', {week: 1, lineup: []}, 'b', {status: 409, note: 'locked'});
  const line = values => ({...Object.fromEntries(['passYards', 'passTD', 'interceptions', 'rushYards', 'rushTD', 'receptions', 'receiveYards', 'receiveTD', 'fumblesLost', 'twoPoint'].map(key => [key, 0])), ...values});
  const stats = {provider: 'Parity', version: 'one', asOf: '2026-09-01T00:00:00Z', week: 1, rows: {jackson: line({passYards: 250, passTD: 2}), cook: line({rushYards: 80})}};
  await league('stat-import', stats, 'b', {status: 403});
  for (const [note, change] of Object.entries({week: {week: 3}, provider: {provider: ''}, 'no zone': {asOf: '2026-09-01T00:00:00'}, future: {asOf: '2099-01-01T00:00:00Z'}, 'no rows': {rows: {}}, player: {rows: {none: line({})}},
    field: {rows: {jackson: line({other: 1})}}, number: {rows: {jackson: line({passYards: 'x'})}}, 'rows array': {rows: []}, 'missing field': {rows: {jackson: {passYards: 1}}}, 'half a touchdown': {rows: {jackson: line({passTD: 0.5})}}}))
    await league('stat-import', {...stats, ...change}, 'a', {status: 400, note});
  await league('stat-import', stats, 'a');
  await league('stat-import', stats, 'a', {status: 409, note: 'again'});
  await league('season', undefined, 'a', {save: (s, r) => { s.import = JSON.stringify(r).match(/"id":"([\da-f-]{36})"/)?.[1]; }});
  await league('stat-import', {...stats, version: 'two', rows: {jackson: line({passYards: 300})}}, 'a');
  await league('stat-activate', s => ({id: s.import || 'none'}), 'a');
  await league('stat-activate', {id: 'none'}, 'a', {status: 404});
  await league('playoffs', {teams: 2}, 'a', {status: 409, note: 'week 2 has no scores'});
  await league('season-archive', {}, 'a', {status: 409});
  await league('season-rollover', {year: 2027}, 'a', {status: 409});
  await league('stat-import', {...stats, week: 2}, 'a');
  await league('season');
  await league('playoffs', {teams: 3}, 'a');
  await league('playoffs', {teams: 2}, 'a');
  await league('playoff-advance', {}, 'a', {status: 409});
  await league('stat-import', {...stats, week: 1, version: 'late'}, 'a', {status: 409, note: 'regular season is over'});
  await league('week-lock', {week: 3, locksAt: later(3600000)}, 'a');
  await league('lineup', {week: 3, lineup: [{player: 'jackson', slot: 'QB'}]}, 'b');
  await lockWeek(3);
  await league('stat-import', {...stats, week: 3}, 'a');
  await league('season');
  await league('season-export');
  await league('season-archive', {}, 'b', {status: 403});
  await league('season-archive', {}, 'a', {status: 200});
  await league('season-archive', {}, 'a', {status: 409, note: 'again'});
  await emptyRequests('archived');
  await league('drop', {player: 'jackson'}, 'b', {note: 'archived'});
  await league('season-rollover', {year: 2026}, 'a', {status: 400});
  await league('season-rollover', {year: 2027}, 'a');
  await league('season-rollover', {year: 2028}, 'a', {status: 409, note: 'again'});
  await league('season', undefined, 'b');
  await league('workspace', undefined, 'b', {note: 'archived'});
  await compare('/api/leagues', undefined, 'b', {note: 'after rollover'});
  await compare('/api/admin/overview', undefined, 'a', {note: 'audit trail'});
  for (const item of live) item.ws.terminate();
}

async function liveDraft(server, user) {
  const ws = new WebSocket(`${server.origin.replace('http:', 'ws:')}/ws?league=${server.league}`, {origin: server.origin, headers: {Cookie: server.cookies[user]}});
  sockets.push(ws);
  const messages = [];
  ws.on('message', data => messages.push(String(data)));
  await once(ws, 'message', {signal: AbortSignal.timeout(5000)});
  return {ws, messages};
}

async function checkSockets(servers) {
  const outcome = (server, path, options = {}) => new Promise(done => {
    const ws = new WebSocket(server.origin.replace('http:', 'ws:') + path, {origin: server.origin, ...options});
    sockets.push(ws);
    ws.on('unexpected-response', (_, res) => { done('refused ' + res.statusCode); ws.terminate(); });
    ws.on('error', () => done('error'));
    ws.on('close', code => done('closed ' + code));
    ws.on('open', () => options.say && ws.send(options.say));
    setTimeout(() => done('open'), 1500).unref();
  });
  const cookie = user => server => ({headers: {Cookie: server.cookies[user]}});
  const cases = {
    'other path': ['/other'], 'signed out': ['/ws?league=x'], 'other origin': ['/ws?league=x', () => ({origin: 'https://invalid.example'})],
    'no league': ['/ws', cookie('a')], 'not a member': [':ws', cookie('c')], 'member speaks': [':ws', s => ({...cookie('a')(s), say: 'hello'})],
    'helper with a bad code': ['/helper', () => ({say: '{"code":"nothing"}'})], 'helper with other data': ['/helper', () => ({say: 'hello'})],
    'helper with an unknown token': ['/helper', () => ({say: JSON.stringify({token: 'ab'.repeat(32)})})],
  };
  for (const [note, [path, options = () => ({})]] of Object.entries(cases))
    same('WebSocket ' + note, await Promise.all(servers.map(s => outcome(s, path.replace(':ws', '/ws?league=' + s.league), options(s)))));
}

async function fakeHelper(server) {
  const ws = new WebSocket(server.origin.replace('http:', 'ws:') + '/helper');
  sockets.push(ws);
  const signal = AbortSignal.timeout(8000);
  await once(ws, 'open', {signal});
  ws.send(JSON.stringify({code: server.pair}));
  const [data] = await once(ws, 'message', {signal});
  const ready = JSON.parse(data);
  assert.equal(ready.type, 'ready');
  assert.deepEqual(ready.providers, ['codex']);
  ws.on('message', bytes => {
    const message = JSON.parse(bytes);
    if (message.type === 'cancel') { server.cancelled++; ws.send(JSON.stringify({type: 'failed', id: message.id})); }
    if (message.type !== 'run') return;
    server.prompts.push({...message, id: undefined});
    if (server.reply === undefined) return;
    ws.send(JSON.stringify(server.reply === null ? {type: 'failed', id: message.id} : {type: 'answer', id: message.id, text: server.reply}));
  });
  ws.send(JSON.stringify({type: 'health', health: [{id: 'codex', installed: true, usable: true, version: '1.2.3'}]}));
  for (;;) {
    const reply = await request(server, 'GET', '/api/assistant/status', {Cookie: server.cookies.a});
    if (JSON.parse(reply.body).configured) return;
    if (signal.aborted) throw Error('The helper did not become ready');
    await delay(25);
  }
}

async function checkAssistant(servers) {
  const compare = comparer(servers);
  const ask = async (note, body, reply) => {
    for (const server of servers) Object.assign(server, {reply: typeof reply === 'object' && reply ? JSON.stringify(reply) : reply, prompts: []});
    await compare('/api/assistant', body, 'a', {note});
    // What the model was shown matters as much as the answer.
    same('prompt for ' + note, servers.map(server => normalize(server.prompts, server).map(p => ({...p, user: splitJson(p.user)}))));
  };
  // JS reads player names from the imported catalog, and Rust also knows the sample players without it.
  const players = [['allen', 'Josh Allen', 'QB', 'BUF'], ['jackson', 'Lamar Jackson', 'QB', 'BAL'], ['darnold', 'Sam Darnold', 'QB', 'MIN'], ['bijan', 'Bijan Robinson', 'RB', 'ATL'], ['gibbs', 'Jahmyr Gibbs', 'RB', 'DET'], ['cook', 'James Cook', 'RB', 'BUF'], ['bigsby', 'Tank Bigsby', 'RB', 'JAX'], ['jefferson', 'Justin Jefferson', 'WR', 'MIN'], ['chase', "Ja'Marr Chase", 'WR', 'CIN'], ['wilson', 'Garrett Wilson', 'WR', 'NYJ'], ['reed', 'Jayden Reed', 'WR', 'GB'], ['mooney', 'Darnell Mooney', 'WR', 'ATL'], ['downs', 'Josh Downs', 'WR', 'IND'], ['shakir', 'Khalil Shakir', 'WR', 'BUF'], ['dell', 'Tank Dell', 'WR', 'HOU'], ['bowers', 'Brock Bowers', 'TE', 'LV'], ['mcbride', 'Trey McBride', 'TE', 'ARI'], ['otton', 'Cade Otton', 'TE', 'TB']]
    .map(([id, name, position, team]) => ({id, name, position, team}));
  await compare('/api/admin/catalog', {provider: 'Parity', version: 'samples', asOf: '2026-09-01T00:00:00Z', players}, 'a', {status: 201});
  await compare('/api/assistant/status');
  await compare('/api/assistant/providers');
  await ask('no model', {question: 'Who should I start at QB?'});
  for (const body of [{mode: 'cli', provider: 'codex'}, {mode: 'other'}, {mode: 'cli', provider: 'none'}, {}]) await compare('/api/assistant/providers/select', body, 'a', {note: 'before pairing ' + JSON.stringify(body)});
  await compare('/api/assistant/helper/remove', {id: 'none'}, 'a');
  await compare('/api/assistant/helper/code', {}, 'a', {status: 200, save: (s, r) => { s.pair = r.code; }});
  for (const server of servers) await fakeHelper(server);
  await compare('/api/assistant/providers', undefined, 'a', {status: 200, note: 'paired', save: (s, r) => { s.device = (r.devices || r.helper?.devices)?.[0]?.id; }});
  for (const body of [{mode: 'cli', provider: 'codex', model: 'none'}, {mode: 'cli', provider: 'codex', effort: 'none'}, {mode: 'cli', provider: 'claude'}, {mode: 'cli', provider: 'codex'}])
    await compare('/api/assistant/providers/select', body, 'a', {note: JSON.stringify(body)});
  await compare('/api/assistant/providers/refresh', {}, 'a');
  for (const body of [{}, {question: ''}, {question: 5}, {question: 'x'.repeat(5000)}, {question: 'Start Josh Allen?', task: 'none'}, {question: 'Start Josh Allen?', league: 'none'}, {question: 'Start Josh Allen?', week: 40}])
    await ask('invalid ' + JSON.stringify(body).slice(0, 50), body, {answer: 'Fine.'});
  await ask('off topic', {question: 'Write a recipe for lasagna'}, {answer: 'Boil pasta.'});
  await ask('help', {question: 'What can you do?', task: 'help'}, {answer: 'Help.'});
  await ask('draft prep', {question: 'How should I prepare for my fantasy football draft?', task: 'predraft'}, {answer: 'Prepare a tiered draft board.'});
  await ask('compare', {question: 'Should I start Josh Allen or Lamar Jackson this week?', task: 'compare'}, {answer: 'Start Lamar Jackson.', clarify: 'Which week?'});
  for (const playerIds of [['allen', 'jackson'], ['allen'], ['allen', 'allen'], ['allen', 'none'], 'allen', [1], null])
    await ask('compare ' + JSON.stringify(playerIds), {question: 'Who is better?', task: 'compare', playerIds}, {answer: 'Either.'});
  await ask('compare by Sleeper', {question: 'Josh Allen or Lamar Jackson?', task: 'compare', source: 'sleeper'}, {answer: 'Either.'});
  await ask('projections', {question: 'Show the projections for Josh Allen'}, {answer: 'He is projected for 21.5.'});
  await ask('trending', {question: 'Who is trending on waivers?', task: 'trending'}, {answer: 'No data.'});
  await ask('plain text reply', {question: 'Is Josh Allen a good fantasy pick?'}, 'Yes, he is.');
  await ask('provider failed', {question: 'Is Josh Allen a good fantasy pick?'}, null);
  await ask('empty reply', {question: 'Is Josh Allen a good fantasy pick?'}, '');
  // A new league, because the other one is archived by now.
  await compare('/api/leagues', {name: 'Assistant League', faab: 20}, 'a', {status: 201, save: (s, r) => { s.second = r.id; s.invite = r.code; }});
  await compare('/api/leagues/join', s => ({code: s.invite}), 'b', {status: 200});
  for (const server of servers)
    for (const [player, user] of [['allen', 'user-a'], ['cook', 'user-a'], ['jackson', 'user-b'], ['gibbs', 'user-b']])
      await server.sql('INSERT INTO ownership VALUES(?,?,?)', server.second, player, user);
  await compare(s => `/api/leagues/${s.second || ':second'}/week-lock`, {week: 1, locksAt: new Date(Date.now() + 3600000).toISOString()}, 'a');
  const inLeague = task => s => ({question: 'Help me with my fantasy team', task, league: s.second, leagueId: s.second, week: 1});
  for (const task of ['roster', 'waivers', 'trade_ideas', 'trade_calculator', 'manage']) await ask('league ' + task, inLeague(task), {answer: 'Here is my advice.'});
  const plan = (note, action) => ask('plan ' + note, inLeague('manage'), {answer: 'Prepared.', actions: [].concat(action)});
  for (const bid of [0, 7, 20, 21, -1, 1.5, '3', 'x', null, true, [], {}]) await plan('bid ' + JSON.stringify(bid), {type: 'waiver_claim', player: 'Jayden Reed', bid});
  await plan('no bid', {type: 'waiver_claim', player: 'Jayden Reed'});
  await plan('unknown player', {type: 'waiver_claim', player: 'Nobody', bid: 1});
  await plan('owned player', {type: 'waiver_claim', player: 'Lamar Jackson', bid: 1});
  await plan('drop', {type: 'waiver_claim', player: 'Jayden Reed', bid: 1, drop: 'James Cook'});
  await plan('lineup', {type: 'lineup', moves: [{player: 'Josh Allen', slot: 'QB'}]});
  await plan('wrong slot', {type: 'lineup', moves: [{player: 'Josh Allen', slot: 'RB1'}]});
  await plan('trade', {type: 'trade_offer', give: ['James Cook'], take: ['Jahmyr Gibbs']});
  await plan('trade with no owner', {type: 'trade_offer', give: ['James Cook'], take: ['Jayden Reed']});
  await plan('four actions', Array(4).fill({type: 'waiver_claim', player: 'Jayden Reed', bid: 1}));
  await plan('unknown action', {type: 'delete_league'});
  await compare(s => `/api/leagues/${s.second || ':second'}/claims`, undefined, 'a', {note: 'plans change nothing'});
  // With an imported model forecast for this league week, answers use it instead of the archived example.
  const points = {allen: 24.5, cook: 16.25, bigsby: 18, jackson: 25.75, gibbs: null};
  const saved = [[2026, 1], [2026, 2]];
  for (const [season, week] of saved)
    for (const server of servers)
      await server.sql('INSERT INTO forecasts VALUES(?,CAST(? AS BIGINT),CAST(? AS BIGINT),CAST(? AS BIGINT),?,?,CAST(? AS BIGINT))', 'forecast-' + week, String(season), String(week), '1788220800000', '{}',
        JSON.stringify(Object.fromEntries(Object.entries(points).map(([id, value]) => [id, {points: value, injury: null}]))), '1788220800000');
  for (const server of servers) {
    await server.sql("INSERT INTO ownership VALUES(?,'bigsby','user-a')", server.second);
    await server.sql('INSERT INTO seasons(league,weeks,year,teams) VALUES(?,CAST(? AS BIGINT),CAST(? AS BIGINT),?)', server.second, '14', '2026', '[]');
    for (const [player, slot] of [['allen', 'QB'], ['cook', 'RB1']])
      await server.sql('INSERT INTO lineups(league,owner,week,player,slot) VALUES(?,?,CAST(? AS BIGINT),?,?)', server.second, 'user-a', '2', player, slot);
  }
  // Closing the tab while the computer works must stop the command there and free the person.
  same('closed tab', await Promise.all(servers.map(async server => {
    Object.assign(server, {reply: undefined, prompts: [], cancelled: 0});
    const headers = {'Content-Type': 'application/json', Origin: server.origin, Cookie: server.cookies.a};
    const post = signal => fetch(server.origin + '/api/assistant', {method: 'POST', headers, body: JSON.stringify({question: 'How should I draft?', task: 'predraft'}), signal});
    const tab = new AbortController(), first = post(tab.signal).catch(error => error.name);
    const until = async check => { for (let n = 0; n < 200 && !check(); n++) await delay(20); };
    await until(() => server.prompts.length);
    const second = (await post()).status;
    tab.abort();
    await until(() => server.cancelled);
    server.reply = 'Tiers.';
    let after;
    for (let n = 0; n < 50 && after !== 200; n++) { after = (await post()).status; await delay(20); }
    return {first: await first, second, cancelled: server.cancelled, after};
  })));
  await ask('model forecast', {question: 'Compare Josh Allen and Lamar Jackson', task: 'compare'}, {answer: 'Lamar Jackson.'});
  for (const server of servers) assert(server.prompts[0]?.user.includes('24.5'), 'The imported forecast must reach the model');
  for (const week of [2, 3]) for (const task of ['roster', 'manage', 'waivers', 'trade_ideas'])
    await ask(`model forecast, league ${task}, week ${week}`, s => ({question: 'Who should I start?', task, leagueId: s.second, week}), {answer: 'Start Tank Bigsby.'});
  await ask('model forecast, Sleeper points', {question: 'Compare Josh Allen and Lamar Jackson', task: 'compare', source: 'sleeper'}, {answer: 'Lamar Jackson.'});
  await compare('/api/assistant/helper/remove', s => ({id: s.device || 'none'}), 'a');
  await compare('/api/assistant/status', undefined, 'a', {note: 'after unpairing'});
}

/** Evidence is compared as data, because JSON key order carries no meaning. */
function splitJson(text) {
  const lines = String(text).split('\n');
  return lines.map(line => {
    if (!/^[[{]/.test(line)) return line;
    try {
      const data = JSON.parse(line);
      // JS lists its sample players first and then database order; Rust sorts by ID. Neither order means anything.
      for (const {name, result} of data.toolResults || []) if (name === 'get_available_players') result.players.sort((a, b) => a.id < b.id ? -1 : 1);
      return data;
    } catch { return line; }
  });
}

async function checkPreview(servers) {
  const compare = comparer(servers);
  await compare('/api/auth/me', undefined, 'p', {status: 200});
  await compare('/api/auth/me', undefined, 'p', {status: 200, note: 'same session'});
  await compare('/api/leagues', undefined, 'q', {status: 200, note: 'first visit'});
  await compare('/api/nothing', undefined, 'p', {status: 404});
  await compare('/api/auth/dev-switch', undefined, 'p', {status: 405});
  for (const role of ['ADMIN', 'USER', 'OTHER', null]) await compare('/api/auth/dev-switch', {role}, 'p', {note: String(role)});
  await compare('/api/auth/dev-switch', {role: 'ADMIN'}, 'p');
  await compare('/api/admin/overview', undefined, 'p', {status: 200});
  await compare('/api/assistant/status', undefined, 'p');
  await compare('/api/assistant/providers', undefined, 'p');
  await compare('/api/assistant/helper/code', {}, 'p', {status: 404, note: 'helper off'});
  await compare('/api/sheets', {name: 'x', players: []}, 'p', {headers: {Origin: s => s.origin.replace('127.0.0.1', 'localhost')}, status: 200, note: 'loopback name'});
  await compare('/api/sheets', {name: 'x', players: []}, 'p', {headers: {Origin: 'http://localhost:1'}, status: 403, note: 'other port'});
  await compare('/api/auth/logout-all', {}, 'p', {status: 200});
  // Limits: this pair allows few sign-in attempts per minute.
  for (let i = 0; i < 14; i++) await compare('/api/auth/login', {email: 'none@example.test', password}, 'r', {headers: {'X-Real-IP': '192.0.2.1'}, note: 'attempt ' + (i + 1)});
}

async function checkWorkerRole(servers) {
  const compare = comparer(servers);
  for (const path of ['/', '/api/live', '/api/ready', '/api/auth/me', '/api/nothing']) await compare(path, undefined, 'nobody');
  await compare('/', undefined, 'nobody', {method: 'POST'});
  const healthy = async server => {
    for (let tries = 0; tries < 100; tries++) {
      if ((await request(server, 'GET', '/api/health')).status === 200) return;
      await delay(100);
    }
  };
  await Promise.all(servers.map(healthy));
  await compare('/api/health', undefined, 'nobody', {status: 200});
}

const pair = (name, env) => Promise.all([start(name, false, env), start(name, true, env)]);
const section = async (name, work) => {
  const began = Date.now();
  try {
    await work();
  } catch (error) {
    failures++;
    console.error(`\nSTOPPED ${name}: ${error.stack}`);
  }
  console.log(`finished ${name} in ${Math.round((Date.now() - began) / 1000)} s`);
};

try {
  const [main, preview, worker] = await Promise.all([
    pair('main'),
    pair('preview', {PLAYBOOK_DEV_PREVIEW_AUTH: 'true', ASSISTANT_HELPER: 'false', PUBLIC_ORIGIN: null, RATE_LIMIT_AUTH: '12'}),
    pair('worker', {ROLE: 'worker'}),
  ]);
  // These use separate servers, or only signed-out requests, so they can run side by side.
  await Promise.all([
    section('routes and methods', () => checkRouting(main)),
    section('static files', () => checkStatic(main)),
    section('request rules', () => checkRequestRules(main)),
    section('preview sign-in and limits', () => checkPreview(preview)),
    section('worker role', () => checkWorkerRole(worker)),
    (async () => {
      await section('accounts', () => checkAccounts(main));
      await section('saved items and football data', () => checkSavedItems(main));
      await section('admin', () => checkAdmin(main));
      await section('league', () => checkLeague(main));
      await section('sockets', () => checkSockets(main));
      await section('assistant', () => checkAssistant(main));
      await section('MFA and passwords', () => checkSecurity(main));
    })(),
  ]);
  // Routes that only had wrong-method or signed-out checks.
  const missed = [...routes].flatMap(([path, allow]) => allow.split(', ').map(method => method + ' ' + path)).filter(key => !covered.has(key));
  if (missed.length) console.log('Not covered: ' + missed.join(', '));
  console.log(`${routes.size} route patterns. ${comparisons} comparisons, ${failures} problems.`);
  process.exitCode = failures ? 1 : 0;
} finally {
  for (const ws of sockets) ws.terminate();
  await Promise.all(children.map(async child => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
    const closed = once(child, 'exit');
    child.kill();
    await closed;
  }));
  refusal.close();
  await rm(sandbox, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
}
