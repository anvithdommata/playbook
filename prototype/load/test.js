// k6 load test. TEST = normal | soak | sunday | steps | login | waivers | draft | sockets
import http from 'k6/http';
import { sleep } from 'k6';
import exec from 'k6/execution';
import { WebSocket } from 'k6/websockets';
import { Counter, Trend } from 'k6/metrics';
import * as S from './shape.js';
const BASE = __ENV.BASE || 'http://app:4173', ORIGIN = __ENV.ORIGIN || 'https://playbook.test', TEST = __ENV.TEST || 'normal';
const ONLINE = Number(__ENV.ONLINE || (TEST === 'sunday' ? 5000 : 1000));
const SHARED = (__ENV.SHARED || '').split(',').filter(Boolean);
const problems = new Counter('problems'), seen = new Trend('pick_seen_ms', true), sockets = new Counter('sockets'), gaps = new Counter('socket_gaps'), closed = new Counter('socket_closed_early');
const names = ['workspace', 'season', 'leagues', 'me', 'notifications', 'messages', 'claims', 'waiver-deadline', 'page', 'shared-stats', 'lineup-save', 'claim-submit', 'message-post'];
const rate = (r, duration, startTime = '0s') => ({ executor: 'constant-arrival-rate', rate: r, timeUnit: '1s', duration, startTime, preAllocatedVUs: Math.min(3000, r * 2), maxVUs: Math.min(6000, r * 10), gracefulStop: '10s', exec: 'browse' });
const STEPS = (__ENV.STEPS || '25,50,100,200,400').split(',').map(Number);
// The soak is cut into 15-minute parts, so a slow decline shows.
const PARTS = Number(__ENV.PARTS || 8), PART_MIN = Number(__ENV.PART_MIN || 15);
const plans = {
  soak: Object.fromEntries(Array.from({ length: PARTS }, (_, i) => ['part' + (i + 1), rate(170, PART_MIN + 'm', i * PART_MIN + 'm')])),
  normal: { normal: rate(170, '120s') },
  sunday: { sunday: rate(830, '60s') },
  steps: Object.fromEntries(STEPS.map((r, i) => ['rps' + r, rate(r, '30s', i * 42 + 's')])),
  login: { login: { executor: 'constant-arrival-rate', rate: Number(__ENV.LOGINS || 20), timeUnit: '1s', duration: '30s', preAllocatedVUs: 200, maxVUs: 1000, gracefulStop: '10s', exec: 'login' } },
  waivers: { waivers: rate(20, '90s') },
  sockets: {
    listen: { executor: 'per-vu-iterations', vus: Number(__ENV.SOCKETS || 1200), iterations: 1, maxDuration: '110s', exec: 'listen' },
    pick: { executor: 'constant-vus', vus: 100, duration: '60s', startTime: '20s', exec: 'makePick' },
  },
  draft: {
    watch: { executor: 'constant-vus', vus: 1200, duration: '60s', exec: 'watchDraft' },
    pick: { executor: 'constant-vus', vus: 100, duration: '60s', exec: 'makePick' },
  },
};
const scenarios = plans[TEST];
const thresholds = {};
for (const s of Object.keys(scenarios)) for (const m of ['http_req_duration', 'http_req_failed', 'http_reqs', 'dropped_iterations', 'iteration_duration']) thresholds[`${m}{scenario:${s}}`] = [m === 'http_req_failed' ? 'rate>=0' : m.endsWith('_duration') ? 'max>=0' : 'count>=0'];
for (const n of [...names, 'login', 'draft-state', 'draft-pick']) thresholds[`http_req_duration{name:${n}}`] = ['max>=0'];
const statuses = ['400', '405', '401', '403', '404', '409', '429', '500', '502', '503', '504', '1000', '1050', '1100', '1101', '1200', '1210', '1211', '1212', '1213', '1220'];
for (const s of statuses) thresholds[`problems{status:${s}}`] = ['count>=0'];
export const options = { scenarios, thresholds, discardResponseBodies: true, summaryTrendStats: ['min', 'med', 'p(95)', 'p(99)', 'max', 'count'] };
const ip = u => `10.${1 + (u >> 16)}.${(u >> 8) & 255}.${u & 255}`;
const params = (u, name) => ({ timeout: '10s', tags: { name }, headers: { 'Accept-Encoding': 'gzip', Cookie: 'pb_session=' + S.token(u), 'X-Real-IP': ip(u), 'CF-Connecting-IP': ip(u), Origin: ORIGIN, 'Content-Type': 'application/json' } });
function note(r, name) { if (r.status < 200 || r.status > 299) problems.add(1, { name, status: String(r.status || r.error_code) }); return r; }
const get = (u, name, path) => note(http.get(BASE + path, params(u, name)), name);
const post = (u, name, path, body) => note(http.post(BASE + path, JSON.stringify(body), params(u, name)), name);
const roll = n => Math.floor(Math.random() * n);
export function browse() {
  // Online users are spread evenly over all leagues.
  const u = Math.floor(roll(ONLINE) * (S.LEAGUES * S.TEAMS) / ONLINE), team = u % S.TEAMS, l = '/api/leagues/' + S.leagueId(S.leagueOf(u)) + '/', x = Math.random() * 100;
  if (x < 22) get(u, 'workspace', l + 'workspace?week=11');
  else if (x < 36) get(u, 'season', l + 'season');
  else if (x < 50) get(u, 'leagues', '/api/leagues');
  else if (x < 60) get(u, 'me', '/api/auth/me');
  else if (x < 72) get(u, 'notifications', '/api/notifications');
  else if (x < 82) get(u, 'messages', l + 'messages');
  else if (x < 87) get(u, 'claims', l + 'claims');
  else if (x < 90) get(u, 'waiver-deadline', l + 'waiver-deadline');
  else if (x < 92 || (x < 94 && !SHARED.length)) get(u, 'page', '/app.js');
  // Browsers keep each finished week for good, so only first visits ask for one.
  else if (x < 94) get(u, 'shared-stats', '/api/stats/' + SHARED[roll(SHARED.length)]);
  else if (x < 97 || TEST === 'waivers') post(u, 'lineup-save', l + 'lineup', { week: 11, lineup: S.lineupOf(team, roll(2)) });
  else if (x < 98.5) post(u, 'claim-submit', l + 'claims', { player: S.freeAgent(roll(S.FREE_AGENTS)), bid: roll(40) });
  else post(u, 'message-post', l + 'messages', { text: 'Load test chat ' + roll(1e9) });
}
export function login() {
  const u = roll(S.USERS), p = params(u, 'login'); delete p.headers.Cookie;
  note(http.post(BASE + '/api/auth/login', JSON.stringify({ email: `user${u}@load.test`, password: 'load-test-password' }), p), 'login');
}
const state = u => { const p = params(u, 'draft-state'); p.responseType = 'text'; return note(http.get(`${BASE}/api/leagues/${S.leagueId(S.leagueOf(u))}/draft-state`, p), 'draft-state'); };
// Same behaviour as the current page: ask again every 5 seconds.
let slot;
export function watchDraft() {
  slot ??= exec.scenario.iterationInTest;
  const u = slot % 1200;
  if (__ITER === 0) sleep(Math.random() * 5);
  const r = state(u);
  if (r.status === 200) {
    const d = r.json('draft'), last = d.picks[d.picks.length - 1];
    if (last && last.player && watchDraft.count !== undefined && d.picks.length > watchDraft.count) seen.add(Math.max(0, Date.now() - (d.deadline - d.clock * 1000)));
    watchDraft.count = d.picks.length;
  }
  sleep(5);
}
// Each watcher keeps one connection open, like the draft page. Delay runs from the saved pick to its arrival here;
// both containers read the same PC clock.
export function listen() {
  const u = exec.scenario.iterationInTest % 1200;
  sleep(Math.random() * 10);
  const p = params(u, 'socket');
  const ws = new WebSocket(`${BASE.replace('http', 'ws')}/ws?league=${S.leagueId(S.leagueOf(u))}`, null, { headers: { Cookie: p.headers.Cookie, Origin: ORIGIN, 'X-Real-IP': ip(u), 'CF-Connecting-IP': ip(u) } });
  let last = null, done = false;
  ws.onopen = () => { sockets.add(1); setTimeout(() => { done = true; ws.close(); }, 90000 - __VU % 1000); };
  ws.onmessage = ({ data }) => {
    const event = JSON.parse(data), revision = event.sync ?? event.revision;
    if (last !== null && revision > last + (event.sync === undefined ? 1 : 0)) gaps.add(1);
    last = Math.max(last ?? 0, revision);
    if (event.pick) seen.add(Math.max(0, Date.now() - event.savedAt));
  };
  ws.onclose = () => { if (!done) closed.add(1); };
  ws.onerror = (e) => { problems.add(1, { name: 'socket', status: '1000' }); console.error(String(e.error).slice(0, 120)); };
}
export function makePick() {
  // Slower than the 5 s refresh, so every pick is seen and timed.
  slot ??= exec.scenario.iterationInTest;
  const l = slot % 100, r = state(l * S.TEAMS);
  if (r.status === 200 && r.json('onClock')) {
    const d = r.json('draft'), u = Number(r.json('onClock').slice(1)), n = d.picks.length, team = u % S.TEAMS;
    const all = Object.values(S.rosterOf(team)).flat();
    post(u, 'draft-pick', `/api/leagues/${S.leagueId(l)}/draft-pick`, { player: all[Math.floor(n / S.TEAMS)], revision: d.revision });
  }
  sleep(7);
}
export function handleSummary(data) {
  const pick = (m) => data.metrics[m]?.values, out = { test: TEST, scenarios: {}, routes: {}, totals: { problems: pick('problems')?.count || 0, by_status: Object.fromEntries(statuses.map(s => [s, pick(`problems{status:${s}}`)?.count]).filter(x => x[1])), received_mb: Math.round((pick('data_received')?.count || 0) / 1048576), pick_seen: pick('pick_seen_ms'), sockets: pick('sockets')?.count, socket_gaps: pick('socket_gaps')?.count, sockets_dropped: pick('socket_closed_early')?.count } };
  for (const s of Object.keys(scenarios)) out.scenarios[s] = { /* whole wait including connecting; one request per iteration, except in the draft test */ wait: pick(`iteration_duration{scenario:${s}}`), latency: pick(`http_req_duration{scenario:${s}}`), failed: pick(`http_req_failed{scenario:${s}}`)?.rate, requests: pick(`http_reqs{scenario:${s}}`)?.count, never_sent: pick(`dropped_iterations{scenario:${s}}`)?.count || 0 };
  for (const m of Object.keys(data.metrics)) { const n = /^http_req_duration\{name:(.+)\}$/.exec(m)?.[1]; if (n && pick(m).count) out.routes[n] = pick(m); }
  return { [`/out/${__ENV.LABEL || TEST}.json`]: JSON.stringify(out, null, 1), stdout: JSON.stringify(out) + '\n' };
}
