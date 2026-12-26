// Fills a NEW database with 10,000 test users. Usage: node seed.mjs <season|waivers|draft> <file>
import { existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import * as S from './shape.js';
const [mode, file] = process.argv.slice(2);
if (!['season', 'waivers', 'draft'].includes(mode) || !file) throw Error('Usage: seed.mjs <season|waivers|draft> <file>');
if (existsSync(file)) throw Error('Refusing to seed an existing database: ' + file);
const app = process.env.APP_DIR || '/app';
const { openDatabase } = await import(app + '/backend/db.mjs');
const { hashPassword } = await import(app + '/backend/api.mjs');
const { roundRobin } = await import(app + '/backend/league-engine.mjs');
const db = openDatabase(file), now = Date.now(), day = 86400000;
const password = await hashPassword('load-test-password');
const into = (table, n, cols = '') => { const s = db.prepare(`INSERT INTO ${table}${cols} VALUES(${Array(n).fill('?')})`); return (...a) => s.run(...a); };
const user = into('users', 6), session = into('sessions', 5, '(hash,user_id,expires,created,last_seen)'), league = into('leagues', 6), member = into('members', 3),
  own = into('ownership', 3), lineup = into('lineups', 5), week = into('league_weeks', 3), stats = into('stat_imports', 8), active = into('active_stats', 3),
  season = into('seasons', 4, '(league,year,weeks,teams)'), game = into('matchups', 4, '(league,week,home,away)'), draft = into('drafts', 2, '(league,state)'),
  audit = into('audit', 5, '(actor,action,detail,created,league)'), note = into('notifications', 5, '(owner,league,kind,detail,created)'),
  message = into('league_messages', 4, '(league,author,body,created)'), claim = into('claims', 9, '(id,league_id,user_id,player,bid,status,created,drop_player,priority)'),
  waiver = into('waiver_runs', 2), catalog = into('player_catalog', 5);
let rnd = 7; const rand = n => (rnd = (rnd * 48271) % 2147483647) % n;
const sha = s => createHash('sha256').update(s).digest('hex');
const line = () => ({ passYards: rand(300), passTD: rand(3), interceptions: rand(2), rushYards: rand(110), rushTD: rand(2), receptions: rand(9), receiveYards: rand(120), receiveTD: rand(2), fumblesLost: rand(2), twoPoint: 0 });
db.exec('PRAGMA synchronous=OFF; BEGIN');
const version = Number(db.prepare('INSERT INTO catalog_versions(provider,version,as_of,created) VALUES(?,?,?,?)').run('load-test', 'seed-1', new Date(now).toISOString(), now).lastInsertRowid);
for (const pos of Object.keys(S.POOL)) for (let i = 0; i < S.POOL[pos]; i++) catalog(S.player(pos, i), `Test ${pos} ${i}`, pos, 'T' + (i % 32), version);
for (let u = 0; u < S.USERS; u++) {
  user(S.userId(u), `user${u}@load.test`, password, 'USER', 1, now);
  session(sha(S.token(u)), S.userId(u), now + 30 * day, now, now);
}
for (let l = 0; l < S.LEAGUES; l++) {
  const id = S.leagueId(l), teams = Array.from({ length: S.TEAMS }, (_, t) => S.userId(l * S.TEAMS + t));
  league(id, 'Load league ' + l, teams[0], 'code' + S.pad(l), JSON.stringify({ scoring: 'PPR', faab: 100, teams: 12 }), 0);
  for (const t of teams) member(id, t, 100);
  if (mode === 'draft') {
    if (l < 100) draft(id, JSON.stringify({ status: 'ACTIVE', teams, rounds: 16, clock: 600, picks: [], revision: 0, deadline: now + 7 * day }));
    continue;
  }
  const picks = [], rows = {};
  for (let t = 0; t < S.TEAMS; t++) for (const p of Object.values(S.rosterOf(t)).flat()) {
    own(id, p, teams[t]); picks.push({ player: p, owner: teams[t], automatic: false }); rows[p] = null;
    audit(teams[t], 'draft.pick', JSON.stringify({ league: id, player: p, owner: teams[t] }), now - 80 * day, id);
  }
  draft(id, JSON.stringify({ status: 'COMPLETE', teams, rounds: 16, clock: 90, picks, revision: 192, deadline: null }));
  season(id, 2026, S.WEEKS, JSON.stringify(teams));
  for (const g of roundRobin(teams, S.WEEKS)) game(id, g.week, g.home, g.away);
  for (let w = 1; w <= S.DONE_WEEKS + 1; w++) {
    const done = w <= S.DONE_WEEKS;
    week(id, w, done ? now - (S.DONE_WEEKS + 1 - w) * 7 * day : now + 30 * day);
    teams.forEach((t, i) => { for (const p of S.lineupOf(i)) lineup(id, t, w, p.player, p.slot); });
    if (!done) continue;
    for (const p in rows) rows[p] = line();
    stats(id + 'w' + w, id, w, 'load-test', new Date(now - day).toISOString(), 'v1', JSON.stringify(rows), now - day);
    active(id, w, id + 'w' + w);
  }
  teams.forEach((t, i) => {
    for (let k = 0; k < 20; k++) note(t, id, 'scoring.updated', JSON.stringify({ week: k % 10 + 1, provider: 'load-test', version: 'v1' }), now - k * day);
    for (let k = 0; k < 3; k++) message(id, t, 'Load test message number ' + k + ' from team ' + i, now - k * day - i * 60000);
    if (mode === 'waivers') for (let k = 0; k < 3; k++)
      // Teams compete for the same players on purpose: 36 claims over 12 players per league.
      claim(`${id}-${i}-${k}`, id, t, S.freeAgent(l * 7 + (i + k * 5) % 12), 5 + rand(30), 'PENDING', now + k, S.rosterOf(i).RB[4 - k], k);
  });
}
// Deadline sits a little in the future so the server is already up and serving when it passes.
if (mode === 'waivers') for (let l = 0; l < S.LEAGUES; l++) waiver(S.leagueId(l), now + 30 * day);
db.exec('COMMIT; PRAGMA wal_checkpoint(TRUNCATE)');
const n = t => db.prepare('SELECT count(*) n FROM ' + t).get().n;
console.log(JSON.stringify({ mode, mb: Math.round(statSync(file).size / 1048576), ...Object.fromEntries(['users', 'leagues', 'ownership', 'lineups', 'stat_imports', 'audit', 'notifications', 'claims', 'drafts'].map(t => [t, n(t)])),
  statsMB: Math.round(db.prepare('SELECT sum(length(rows)) n FROM stat_imports').get().n / 1048576 || 0) }));
db.close();
