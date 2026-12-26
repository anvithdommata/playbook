// NFL data shared by every league: one finished stat batch and one model forecast per week.
// A manager's own import still wins for that league; see the league_stats and league_locks views.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { PPR, scoreStats } from './league-engine.mjs';

export const STATS_PROVIDER = 'Sleeper weekly stats (unofficial endpoint)';
const refuse = (message) => { throw Object.assign(Error(message), { status: 400 }); };
const sha = (text) => createHash('sha256').update(text).digest('hex');
const weekKey = (season, week) => {
  if (!Number.isInteger(season) || season < 2000 || season > 2100 || !Number.isInteger(week) || week < 1 || week > 18)
    refuse('A regular-season year and week are required');
};

const count = (s, ...keys) => keys.reduce((n, k) => n + (s[k] || 0), 0);
/** One provider line as the complete stat line this app scores. */
export function statLine(s, position) {
  if (position === 'K')
    return {
      fg0to39: count(s, 'fgm') - count(s, 'fgm_40_49') - (s.fgm_50p ?? count(s, 'fgm_50_59', 'fgm_60p')),
      fg40to49: count(s, 'fgm_40_49'),
      fg50plus: s.fgm_50p ?? count(s, 'fgm_50_59', 'fgm_60p'),
      extraPoints: count(s, 'xpm'),
      missedFieldGoals: count(s, 'fgmiss'),
      missedExtraPoints: count(s, 'xpmiss'),
    };
  if (position === 'DEF') {
    if (!Number.isFinite(s.pts_allow)) return null;
    return {
      sacks: Math.floor(count(s, 'sack')),
      interceptions: count(s, 'int'),
      fumbleRecoveries: count(s, 'fum_rec'),
      touchdowns: count(s, 'def_td', 'def_st_td'),
      safeties: count(s, 'safe'),
      blockedKicks: count(s, 'blk_kick'),
      pointsAllowed: s.pts_allow,
    };
  }
  return {
    passYards: count(s, 'pass_yd'),
    passTD: count(s, 'pass_td'),
    interceptions: count(s, 'pass_int'),
    rushYards: count(s, 'rush_yd'),
    rushTD: count(s, 'rush_td'),
    receptions: count(s, 'rec'),
    receiveYards: count(s, 'rec_yd'),
    receiveTD: count(s, 'rec_td'),
    fumblesLost: count(s, 'fum_lost'),
    twoPoint: count(s, 'pass_2pt', 'rush_2pt', 'rec_2pt'),
  };
}

/**
 * A finished week for every catalog player with a known provider identity. Players without a line
 * did not play and score zero; players without an identity stay unknown rather than zero.
 */
export function buildBatch(rows, identities, { season, week }) {
  const byId = new Map();
  for (const r of rows) {
    if (Number(r.season) !== season || Number(r.week) !== week) refuse('Provider rows are for another week');
    if (byId.has(String(r.player_id))) refuse('Provider returned a player twice');
    byId.set(String(r.player_id), r);
  }
  const players = {}, dnp = [];
  let checked = 0, differ = 0;
  for (const { id, position, sleeper } of identities) {
    const s = byId.get(sleeper)?.stats;
    if (!s || !(s.gp > 0)) { dnp.push(id); continue; }
    const line = statLine(s, position);
    if (!line) continue;
    players[id] = line;
    if (Number.isFinite(s.pts_ppr)) {
      checked++;
      // Known rule differences: the provider scores an interception as -1 instead of -2, and gives defenses
      // one point per forced fumble and special-teams recovery. Everything else should agree.
      const points = scoreStats(line, position) + (position === 'DEF' ? count(s, 'ff', 'def_st_ff', 'def_st_fum_rec') : position === 'K' ? 0 : line.interceptions * (-1 - PPR.interceptions));
      if (Math.abs(points - s.pts_ppr) > 0.011) differ++;
    }
  }
  if (Object.keys(players).length < 200) refuse('Too few players have stats for a finished week');
  // Special-teams plays by individual players are not part of this app's scoring, so a few lines differ.
  if (checked < 200 || differ / checked > 0.02) refuse(`${differ} of ${checked} players do not match the provider's own points`);
  return { players, dnp: dnp.sort(), checked, differ };
}

const TEAM = { LA: 'LAR', JAC: 'JAX', WSH: 'WAS' };
const FORECAST_SCHEMA = 'nfl-predictions.weekly-forecast';
/** Rejects anything but a complete current-week forecast, then matches players by exact identity. */
export function readForecast(f, catalog) {
  if (f?.schema !== FORECAST_SCHEMA || !/^1\./.test(f.schema_version)) refuse('Unsupported forecast format');
  weekKey(f.season, f.week);
  if (f.replay || f.season_type !== 'REG') refuse('Only current regular-season forecasts can be published');
  const issued = Date.parse(f.issued_utc);
  if (!Number.isFinite(issued) || issued > Date.now() + 60000) refuse('Forecast needs a past issue time');
  const s = f.scoring || {};
  const expected = { passing_yards: PPR.passYards, passing_tds: PPR.passTD, passing_interceptions: PPR.interceptions, rushing_yards: PPR.rushYards, rushing_tds: PPR.rushTD, receptions: PPR.receptions, receiving_yards: PPR.receiveYards, receiving_tds: PPR.receiveTD, rushing_fumbles_lost: PPR.fumblesLost };
  for (const [k, v] of Object.entries(expected)) if (s[k] !== v) refuse('Forecast scoring differs from league scoring: ' + k);
  if (!Array.isArray(f.players) || f.players.length < 200 || f.players.length > 3000) refuse('Unexpected number of forecast players');
  const bySleeper = new Map(catalog.filter((c) => c.sleeper).map((c) => [c.sleeper, c]));
  const defenses = new Map(catalog.filter((c) => c.position === 'DEF').map((c) => [c.team, c]));
  const players = {}, seen = new Set();
  let forecast = 0, matched = 0;
  for (const p of f.players) {
    if (seen.has(p.player_id)) refuse('Forecast lists a player twice');
    seen.add(p.player_id);
    const n = p.expected_points;
    for (const v of [n, p.low, p.high]) if (v !== null && !(Number.isFinite(v) && v > -20 && v < 80)) refuse('Forecast has an impossible number');
    if (p.excluded ? n !== null || !p.exclusion_reason : n === null) refuse('Forecast has a missing value without a reason');
    if ((p.low !== null && p.low > n) || (p.high !== null && p.high < n)) refuse('Forecast range does not contain its value');
    const defense = ['DST', 'DEF', 'D/ST'].includes(p.position), team = TEAM[p.team] || p.team;
    const c = defense ? defenses.get(team) : bySleeper.get(String(p.sleeper_id));
    if (n !== null && !defense) forecast++;
    if (!c || c.position !== (defense ? 'DEF' : p.position) || c.team !== team) continue;
    if (n !== null && !defense) matched++;
    players[c.id] = { points: n, low: p.low, high: p.high, reason: p.exclusion_reason, injury: p.injury_status, opponent: TEAM[p.opponent] || p.opponent, home: p.home, kickoff: p.kickoff_utc };
  }
  if (forecast < 100) refuse('Too few players have a forecast');
  return { season: f.season, week: f.week, issued, players, forecast, matched,
    meta: { schemaVersion: f.schema_version, cutoff: f.statistical_cutoff, notes: f.notes, models: Object.fromEntries(Object.entries(f.models).map(([k, m]) => [k === 'DST' ? 'DEF' : k, { version: m.version, trainedThrough: m.trained_through }])) } };
}

const finished = (event) => event.status?.type?.completed === true || event.status?.type?.name === 'STATUS_CANCELED';

export function createNflData(db, { fetcher = fetch, now = Date.now, forecastDir = process.env.FORECAST_DIR } = {}) {
  async function json(url) {
    const r = await fetcher(url, { signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw Error('NFL data source returned ' + r.status);
    return r.json();
  }
  const board = (query = '') => json('https://site.api.espn.com/apis/site/v2/sports/football/nfl/scoreboard' + query);
  const catalog = () => db.all('SELECT c.id,c.name,c.position,c.team,i.sleeper FROM player_catalog c LEFT JOIN player_identity i ON i.player=c.id ORDER BY c.id');

  /** Saves the week's schedule and, once every game is over, its stats. Safe to repeat. */
  async function syncWeek(season, week, schedule) {
    weekKey(season, week);
    schedule ??= await board(`?dates=${season}&seasontype=2&week=${week}`);
    if (schedule.season?.year !== season || schedule.week?.number !== week) throw Error('Schedule is for another week');
    const kickoffs = (schedule.events || []).map((e) => Date.parse(e.date)).filter(Number.isFinite);
    if (!kickoffs.length) return { season, week, status: 'NO_SCHEDULE' };
    // Once a week has started its lock time never moves.
    await db.run('INSERT INTO nfl_weeks(season,week,locks_at) VALUES(?,?,?) ON CONFLICT(season,week) DO UPDATE SET locks_at=excluded.locks_at WHERE nfl_weeks.locks_at>?', season, week, Math.min(...kickoffs), now());
    if (!schedule.events.every(finished)) return { season, week, status: 'NOT_FINISHED' };
    const identities = (await catalog()).filter((c) => c.sleeper);
    if (!identities.length) return { season, week, status: 'NO_PLAYER_IDENTITIES' };
    const batch = buildBatch(await json(`https://api.sleeper.app/stats/nfl/${season}/${week}?season_type=regular`), identities, { season, week });
    const rows = JSON.stringify({ players: batch.players, dnp: batch.dnp }), version = sha(rows).slice(0, 16), id = `nfl-${season}-${week}-${version}`;
    const added = await db.transaction(async () => {
      const added = await db.run('INSERT INTO stat_imports VALUES(?,NULL,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING', id, week, STATS_PROVIDER, new Date(now()).toISOString(), version, rows, now());
      await db.run('UPDATE nfl_weeks SET import_id=? WHERE season=? AND week=?', id, season, week);
      if (added) await db.run('INSERT INTO audit(actor,action,detail,created) VALUES(?,?,?,?)', 'nfl-worker', 'nfl.stats', JSON.stringify({ season, week, version, players: Object.keys(batch.players).length, checked: batch.checked, differ: batch.differ }), now());
      return added;
    }, 'nfl-stats');
    return { season, week, status: added ? 'IMPORTED' : 'UNCHANGED', id, players: Object.keys(batch.players).length, checked: batch.checked, differ: batch.differ };
  }

  /** The newest forecast in the model project's output folder, checked against its published hash. */
  async function importForecast(directory) {
    const pointer = JSON.parse(await readFile(path.join(directory, 'latest.json'), 'utf8'));
    if (await db.one('SELECT 1 FROM forecasts WHERE id=?', pointer.sha256)) return { status: 'UNCHANGED', id: pointer.sha256 };
    const file = path.resolve(directory, pointer.forecast);
    if (path.relative(path.resolve(directory), file).startsWith('..')) refuse('Forecast path leaves its folder');
    const raw = await readFile(file);
    if (sha(raw) !== pointer.sha256) refuse('Forecast file does not match its published hash');
    const f = readForecast(JSON.parse(raw), await catalog());
    if (f.matched / f.forecast < 0.8) refuse(`Only ${f.matched} of ${f.forecast} forecast players match the catalog. Refresh the player catalog first`);
    await db.run('INSERT INTO forecasts VALUES(?,?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING', pointer.sha256, f.season, f.week, f.issued, JSON.stringify(f.meta), JSON.stringify(f.players), now());
    await db.run('INSERT INTO audit(actor,action,detail,created) VALUES(?,?,?,?)', 'nfl-worker', 'nfl.forecast', JSON.stringify({ season: f.season, week: f.week, id: pointer.sha256, matched: f.matched, forecast: f.forecast }), now());
    return { status: 'IMPORTED', id: pointer.sha256, season: f.season, week: f.week, matched: f.matched, forecast: f.forecast };
  }

  // A published forecast never changes, so its text is kept until a newer one is issued.
  let cached = null;
  /** Newest forecast for a week, or the newest of all. Returns { id, json } or null. */
  async function forecast(season, week) {
    const head = season === undefined
      ? await db.one('SELECT id FROM forecasts ORDER BY season DESC,week DESC,issued DESC LIMIT 1')
      : await db.one('SELECT id FROM forecasts WHERE season=? AND week=? ORDER BY issued DESC LIMIT 1', season, week);
    if (!head) return null;
    if (cached?.id !== head.id) {
      const r = await db.one('SELECT * FROM forecasts WHERE id=?', head.id);
      cached = { id: r.id, json: JSON.stringify({ provider: 'Playbook model', id: r.id, season: r.season, week: r.week, issuedAt: new Date(r.issued).toISOString(), scoring: 'fixed-ppr-v1', ...JSON.parse(r.meta), players: JSON.parse(r.players) }) };
    }
    return cached;
  }

  /** The newest forecast in the shape the assistant's saved-forecast tools read. */
  async function snapshot() {
    const found = await forecast();
    if (!found) return null;
    const f = JSON.parse(found.json);
    return {
      status: 'model forecast', issuedAt: f.issuedAt, season: f.season, week: f.week, archived: false,
      note: 'Playbook model forecast. It assumes each player plays; missing values are unknown, not zero.',
      players: (await catalog()).filter((c) => f.players[c.id]?.points != null).map((c) => ({ id: c.id, name: c.name, position: c.position, team: c.team, season: f.season, week: f.week, playbook: f.players[c.id].points, sleeper: null, designation: f.players[c.id].injury, pointsBasis: 'expected points if active', sourceTime: f.issuedAt })),
    };
  }

  let nextAt = 0;
  /** Runs every minute from the server; asks the providers at most every 15 minutes. */
  async function refresh() {
    if (now() < nextAt) return;
    nextAt = now() + 900000;
    const problems = [];
    if (forecastDir) await importForecast(forecastDir).catch((e) => problems.push('forecast: ' + e.message));
    try {
      const current = await board();
      if (current.season?.type === 2) {
        const season = current.season.year, week = current.week.number;
        await syncWeek(season, week, current);
        // The provider corrects last week's stats for a few days.
        if (week > 1) await syncWeek(season, week - 1);
      }
    } catch (e) { problems.push('stats: ' + e.message); }
    if (problems.length) throw Error(problems.join('; '));
  }
  return { syncWeek, importForecast, forecast, snapshot, refresh };
}
