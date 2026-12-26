import { requestId, summarize } from './log.mjs';
import { specialScore, leagueFormat, formatFromConfig, leagueLimits } from './league-format.mjs';
import { randomUUID, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { DRAFT, CLAIM, REPORT, SEASON, next, can, draftPhase, seasonPhase, onClock } from './lifecycles.mjs';

const gzipAsync = promisify(gzip);

export const PPR = {
  passYards: 0.04,
  passTD: 4,
  interceptions: -2,
  rushYards: 0.1,
  rushTD: 6,
  receptions: 1,
  receiveYards: 0.1,
  receiveTD: 6,
  fumblesLost: -2,
  twoPoint: 2,
};
const PPR_KEYS = Object.keys(PPR);
const PPR_WEIGHTS = PPR_KEYS.map((k) => PPR[k]);
const PPR_IS_YARDS = PPR_KEYS.map((k) => k.endsWith('Yards'));
const SEASON_RULES = {
  scoring: 'Fixed PPR',
  weights: PPR,
  tiebreak: 'Record, points for, fewer points against, stable team ID',
  playoffTie: 'Higher regular-season seed wins',
  data: 'Final NFL stats shared by every league, or a manager import; not a live feed',
};
function lru(limit) {
  const map = new Map();
  return {
    get(key) {
      if (!map.has(key)) return undefined;
      const value = map.get(key);
      map.delete(key);
      map.set(key, value);
      return value;
    },
    set(key, value) {
      if (map.has(key)) map.delete(key);
      else if (map.size >= limit) map.delete(map.keys().next().value);
      map.set(key, value);
    },
  };
}
export function scoreStats(stats, position) {
  if (position === 'K' || position === 'DEF') return specialScore(stats, position);
  if (!stats || typeof stats !== 'object' || Array.isArray(stats))
    throw Error('Provide every supported numeric stat, including explicit zeroes');
  let sum = 0;
  for (let i = 0; i < PPR_KEYS.length; i++) {
    const k = PPR_KEYS[i];
    if (!Object.hasOwn(stats, k))
      throw Error('Provide every supported numeric stat, including explicit zeroes');
    const v = stats[k];
    if (
      typeof v !== 'number' ||
      !Number.isFinite(v) ||
      Math.abs(v) > 10000 ||
      (!PPR_IS_YARDS[i] && (!Number.isInteger(v) || v < 0 || v > 100))
    )
      throw Error('Provide every supported numeric stat, including explicit zeroes');
    sum += v * PPR_WEIGHTS[i];
  }
  for (const k in stats) {
    if (Object.hasOwn(stats, k) && !Object.hasOwn(PPR, k))
      throw Error('Provide every supported numeric stat, including explicit zeroes');
  }
  return Math.round(sum * 100) / 100;
}
export function roundRobin(teams, weeks) {
  const ring = [...teams];
  if (ring.length % 2) ring.push(null);
  const rounds = [];
  for (let r = 0; r < ring.length - 1; r++) {
    rounds.push(
      Array.from({ length: ring.length / 2 }, (_, i) => [
        ring[i],
        ring[ring.length - 1 - i],
      ]).filter((p) => p.every(Boolean)),
    );
    ring.splice(1, 0, ring.pop());
  }
  return Array.from({ length: weeks }, (_, i) =>
    rounds[i % rounds.length].map(([a, b]) => ({
      week: i + 1,
      home: i % 2 ? a : b,
      away: i % 2 ? b : a,
    })),
  ).flat();
}

export function createLeagueEngine(db, h) {
  const { index, one, all, run, fail, transaction, audit } = h;

  const object = (b) => {
    if (!b || typeof b !== 'object' || Array.isArray(b)) fail(400, 'JSON object required');
    return b;
  };
  const integer = (v, min, max) => {
    if (!['string', 'number'].includes(typeof v) || v === '') fail(400, 'Numeric value required');
    const n = Number(v);
    if (!Number.isInteger(n) || n < min || n > max)
      fail(400, `Use an integer from ${min} to ${max}`);
    return n;
  };
  const text = (v, max) => {
    if (typeof v !== 'string' || !v.trim() || v.length > max)
      fail(400, `Text must contain 1–${max} characters`);
    return v.trim();
  };
  const members = async (id) =>
    (await all('SELECT user_id FROM members WHERE league_id=? ORDER BY user_id', id)).map((m) => m.user_id);
  const roster = async (id, user) =>
    (await all('SELECT player FROM ownership WHERE league_id=? AND user_id=?', id, user)).map(
      (p) => p.player,
    );
  const getDraft = async (id) => {
    const r = await one('SELECT state FROM drafts WHERE league=?', id);
    return r ? JSON.parse(r.state) : null;
  };
  const saveDraft = async (id, d, picked = false) => {
    d.revision++;
    await run(
      `INSERT INTO drafts(league,state,request_id) VALUES(?,?,?)
       ON CONFLICT(league) DO UPDATE SET state=excluded.state,
       request_id=CASE WHEN drafts.due_at IS DISTINCT FROM excluded.due_at THEN excluded.request_id ELSE drafts.request_id END`,
      id, JSON.stringify(d), requestId(),
    );
    if (h.publishDraft) db.afterCommit(() => h.publishDraft(id, d, picked));
  };
  const activeDraft = async (id) => !['NONE', 'COMPLETE'].includes(draftPhase(await getDraft(id)));
  const noDraft = async (id) => {
    const row = await one(
      'SELECT (SELECT archived FROM seasons WHERE league=?) AS archived,(SELECT state FROM drafts WHERE league=?) AS draft_state',
      id,
      id,
    );
    if (row?.archived) fail(409, 'Archived season rosters are read-only', 'CONFLICT_LOCKED');
    if (row?.draft_state && !['NONE', 'COMPLETE'].includes(draftPhase(JSON.parse(row.draft_state))))
      fail(409, 'Roster transactions are unavailable until the draft is complete');
  };
  /** Saves notices in one statement, skipping owners who turned notifications off. */
  const notifyEach = (id, kind, notices) =>
    run(
      `INSERT INTO notifications(owner,league,kind,detail,created)
       SELECT n.owner,?::text,?::text,n.detail,?::bigint
       FROM unnest(?::text[],?::text[]) WITH ORDINALITY AS n(owner,detail,position)
       WHERE NOT EXISTS(SELECT 1 FROM notification_preferences p WHERE p.owner=n.owner AND p.enabled=0)
       ORDER BY n.position`,
      id,
      kind,
      Date.now(),
      notices.map((n) => n.owner),
      notices.map((n) => JSON.stringify(n.detail)),
    );
  const notify = (owners, id, kind, detail) =>
    notifyEach(id, kind, owners.map((owner) => ({ owner, detail })));
  const canDrop = async (id, player) =>
    !await one(
      'SELECT 1 FROM lineups x JOIN league_locks w ON x.league=w.league AND x.week=w.week WHERE x.league=? AND x.player=? AND w.locks_at>?',
      id,
      player,
      Date.now(),
    );
  const pendingAllowed = async (id) => {
    const r = await one('SELECT deadline FROM waiver_runs WHERE league=?', id);
    if (r && r.deadline <= Date.now())
      fail(409, 'Waiver deadline passed; processing is pending', 'CONFLICT_LOCKED');
  };
  async function limitsFor(id, format) {
    format ??= await leagueFormat(one, id);
    const row = await one('SELECT settings FROM leagues WHERE id=?', id);
    return leagueLimits({ ...row, format });
  }
  async function settle(id) {
    const { rosterSize } = await limitsFor(id);
    await noDraft(id);
    const remaining = await all(
      "SELECT * FROM claims WHERE league_id=? AND status='PENDING' ORDER BY bid DESC,created ASC,id ASC",
      id,
    );
    // Read the league once, decide in memory, then save every result together. The caller holds the league lock.
    const before = new Map(
      (await all('SELECT player,user_id FROM ownership WHERE league_id=?', id)).map((r) => [
        r.player,
        r.user_id,
      ]),
    );
    const after = new Map(before),
      size = new Map(),
      spent = new Map(),
      results = [];
    for (const owner of before.values()) size.set(owner, (size.get(owner) || 0) + 1);
    const budget = new Map(
      (await all('SELECT user_id,faab FROM members WHERE league_id=?', id)).map((m) => [
        m.user_id,
        m.faab,
      ]),
    );
    const started = new Set(
      (
        await all(
          'SELECT x.player FROM lineups x JOIN league_locks w ON x.league=w.league AND x.week=w.week WHERE x.league=? AND w.locks_at>?',
          id,
          Date.now(),
        )
      ).map((r) => r.player),
    );
    // A team's earlier priority must resolve before its alternatives; inter-team competition remains highest bid first.
    while (remaining.length) {
      const c = remaining.find(
        (c) =>
          !remaining.some(
            (p) =>
              p.user_id === c.user_id &&
              (p.priority < c.priority ||
                (p.priority === c.priority &&
                  (p.created < c.created || (p.created === c.created && p.id < c.id)))),
          ),
      );
      remaining.splice(remaining.indexOf(c), 1);
      const held = size.get(c.user_id) || 0,
        drop = c.drop_player;
      const win =
        !after.has(c.player) &&
        budget.get(c.user_id) - (spent.get(c.user_id) || 0) >= c.bid &&
        (drop ? after.get(drop) === c.user_id && !started.has(drop) : held < rosterSize);
      if (win) {
        if (drop) after.delete(drop);
        after.set(c.player, c.user_id);
        size.set(c.user_id, held + (drop ? 0 : 1));
        spent.set(c.user_id, (spent.get(c.user_id) || 0) + c.bid);
      }
      results.push({ claim: c, status: next(CLAIM, c.status, win ? 'win' : 'lose') });
    }
    const won = results.filter((r) => r.status === CLAIM.PENDING.win).length;
    if (won) {
      const left = [...before].filter(([player, owner]) => after.get(player) !== owner),
        joined = [...after].filter(([player, owner]) => before.get(player) !== owner);
      await run(
        'DELETE FROM ownership WHERE league_id=? AND player=ANY(?::text[])',
        id,
        left.map(([player]) => player),
      );
      await run(
        'INSERT INTO ownership SELECT ?::text,n.player,n.owner FROM unnest(?::text[],?::text[]) AS n(player,owner)',
        id,
        joined.map(([player]) => player),
        joined.map(([, owner]) => owner),
      );
      await run(
        'UPDATE members m SET faab=m.faab-n.bid FROM unnest(?::text[],?::bigint[]) AS n(owner,bid) WHERE m.league_id=? AND m.user_id=n.owner',
        [...spent.keys()],
        [...spent.values()],
        id,
      );
    }
    if (results.length) {
      await run(
        'UPDATE claims c SET status=n.status FROM unnest(?::text[],?::text[]) AS n(id,status) WHERE c.id=n.id',
        results.map((r) => r.claim.id),
        results.map((r) => r.status),
      );
      await notifyEach(
        id,
        'waiver.result',
        results.map(({ claim, status }) => ({
          owner: claim.user_id,
          detail: { player: claim.player, status, bid: claim.bid },
        })),
      );
    }
    await run('DELETE FROM waiver_runs WHERE league=?', id);
    await audit('league-worker', 'waiver.resolve', { league: id, won });
    return won;
  }
  async function pick(id, d, player, automatic = false) {
    if (
      typeof player !== 'string' ||
      !index.has(player) ||
      await one('SELECT 1 FROM ownership WHERE league_id=? AND player=?', id, player)
    )
      fail(409, 'Player is unavailable');
    const owner = onClock(d);
    if (!owner) fail(409, 'Draft is complete');
    if ((await roster(id, owner)).length >= (await limitsFor(id)).rosterSize) fail(409, 'Roster is full');
    await run('INSERT INTO ownership VALUES(?,?,?)', id, player, owner);
    d.picks.push({ player, owner, automatic });
    const done = d.picks.length === d.rounds * d.teams.length;
    d.status = next(DRAFT, d.status, done ? 'finish' : 'pick');
    d.deadline = done ? null : Date.now() + d.clock * 1000;
    await saveDraft(id, d, true);
    await notify([owner], id, 'draft.pick', { player, automatic });
    await audit(automatic ? 'league-worker' : owner, 'draft.pick', {
      league: id,
      player,
      owner,
      ...(automatic ? { automatic: true } : {}),
    });
  }
  const retryAfter = new Map();
  async function findDue(now = Date.now()) {
    return all(`SELECT 'autopick' AS kind, league, due_at AS deadline, request_id AS "requestId" FROM drafts WHERE due_at<=?
      UNION ALL SELECT 'waiver', league, deadline, request_id FROM waiver_runs WHERE deadline<=?`, now, now);
  }
  async function runLeague({ kind, league, deadline }) {
    const result = await transaction(async () => {
      if (deadline > Date.now()) return;
      if (kind === 'autopick') {
        const d = await getDraft(league);
        if (d?.deadline !== deadline || draftPhase(d) !== 'AWAITING_AUTOPICK') return;
        const owner = onClock(d);
        const queue = JSON.parse(
          (await one('SELECT players FROM draft_queues WHERE league=? AND owner=?', league, owner))
            ?.players || '[]',
        );
        const taken = new Set(
          (await all('SELECT player FROM ownership WHERE league_id=?', league)).map((r) => r.player),
        );
        const available = [...queue, ...index.ids().sort()].find(
          (p) => index.has(p) && !taken.has(p),
        );
        if (available) {
          await pick(league, d, available, true);
          return d.revision;
        }
        d.status = next(DRAFT, d.status, 'stall');
        delete d.stalled;
        await saveDraft(league, d);
        await notify(
          [(await one('SELECT owner_id FROM leagues WHERE id=?', league)).owner_id],
          league,
          'draft.stalled',
          { reason: 'No available player' },
        );
        return d.revision;
      }
      if (kind === 'waiver' && await one('SELECT 1 FROM waiver_runs WHERE league=? AND deadline=?', league, deadline)) {
        await settle(league);
        return true;
      }
    }, 'league:' + league);
    // A numeric result is the committed draft revision, including a stalled draft.
    return result;
  }
  async function recordFailure({ league, kind }, error) {
    try {
      await audit('league-worker', 'worker.failure', { league, kind, code: error.code || 'INTERNAL' });
    } catch {
      summarize('job.audit_failed', { kind });
    }
  }
  async function tick(rows, concurrency = 4, execute = runLeague, stopping = () => false) {
    rows ??= await findDue();
    const now = Date.now();
    for (const [key, retry] of retryAfter) if (retry.time <= now) retryAfter.delete(key);
    let cursor = 0;
    await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, async () => {
      while (!stopping() && cursor < rows.length) {
        const row = rows[cursor++];
        const key = row.kind + ':' + row.league;
        if (retryAfter.get(key)?.deadline === row.deadline) continue;
        try {
          await execute(row);
        } catch (error) {
          const busy = error.status === 503;
          retryAfter.set(key, { deadline: row.deadline, time: Date.now() + (busy ? 5000 : 600000) });
          if (!busy) await recordFailure(row, error);
        }
      }
    }));
  }
  // Immutable stat_imports rows are keyed by their UUID; seasonGzipCache also verifies the freshly computed metadata JSON.
  const statCache = lru(256);
  const seasonGzipCache = lru(64);
  const seasonSelectFields = (memberGuard) => `
      l.settings,f.config AS format_config,
      s.league AS s_league,s.year,s.weeks,s.teams,s.playoffs,s.archived,
      CASE WHEN ${memberGuard}s.league IS NOT NULL THEN coalesce((
        SELECT json_agg(json_build_object('id',i.id,'league',i.league,'week',i.week,'provider',i.provider,'as_of',i.as_of,'version',i.version,'created',i.created))
        FROM league_stats ac JOIN stat_imports i ON i.id=ac.import_id WHERE ac.league=l.id
      ),'[]'::json) END AS imports,
      CASE WHEN ${memberGuard}s.league IS NOT NULL THEN coalesce((
        SELECT json_agg(json_build_object('week',week,'locks_at',locks_at))
        FROM league_locks WHERE league=l.id
      ),'[]'::json) END AS locks,
      CASE WHEN ${memberGuard}s.league IS NOT NULL THEN coalesce((
        SELECT json_agg(json_build_object('week',week,'owner',owner,'player',player))
        FROM lineups WHERE league=l.id AND slot NOT LIKE 'IR%'
      ),'[]'::json) END AS lineups,
      CASE WHEN ${memberGuard}s.league IS NOT NULL THEN coalesce((
        SELECT json_agg(json_build_object('league',league,'week',week,'home',home,'away',away,'stage',stage) ORDER BY week,home)
        FROM matchups WHERE league=l.id
      ),'[]'::json) END AS matchups,
      CASE WHEN ${memberGuard}s.league IS NOT NULL THEN coalesce((
        SELECT json_agg(h ORDER BY h.created DESC) FROM (
          SELECT id,week,provider,version,as_of,created FROM stat_imports WHERE league=l.id ORDER BY created DESC LIMIT 100
        ) h
      ),'[]'::json)::text END AS history_json`;
  const seasonBundleMemberSql = `
    SELECT ${seasonSelectFields('')}
    FROM leagues l
    JOIN members m ON m.league_id=l.id AND m.user_id=?
    LEFT JOIN league_formats f ON f.league=l.id
    LEFT JOIN seasons s ON s.league=l.id
    WHERE l.id=?`;
  const seasonBundleDirectSql = `
    SELECT ${seasonSelectFields('')}
    FROM leagues l
    LEFT JOIN league_formats f ON f.league=l.id
    LEFT JOIN seasons s ON s.league=l.id
    WHERE l.id=?`;
  const seasonBundleAuthSql = `
    WITH auth AS (
      SELECT u.id,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.hash=? AND s.expires>? AND (s.last_seen IS NULL OR s.last_seen>?)
    )
    SELECT a.id AS _uid,a.last_seen AS _last_seen,(m.user_id IS NOT NULL) AS _member,
      ${seasonSelectFields('m.user_id IS NOT NULL AND ')}
    FROM auth a
    LEFT JOIN leagues l ON l.id=?
    LEFT JOIN members m ON m.league_id=l.id AND m.user_id=a.id
    LEFT JOIN league_formats f ON f.league=l.id AND m.user_id IS NOT NULL
    LEFT JOIN seasons s ON s.league=l.id AND m.user_id IS NOT NULL`;
  const notificationsAuthSql = `
    WITH auth AS (
      SELECT u.id,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.hash=? AND s.expires>? AND (s.last_seen IS NULL OR s.last_seen>?)
    )
    SELECT a.id AS _uid,a.last_seen AS _last_seen,
      json_build_object(
        'enabled',coalesce((SELECT enabled FROM notification_preferences WHERE owner=a.id),1)<>0,
        'items',coalesce((
          SELECT json_agg(json_build_object(
            'id',n.id,'owner',n.owner,'league',n.league,'kind',n.kind,
            'detail',n.detail::json,'created',n.created,'seen',n.seen
          ) ORDER BY n.id DESC) FROM (
            SELECT id,owner,league,kind,detail,created,seen FROM notifications WHERE owner=a.id ORDER BY id DESC LIMIT 100
          ) n
        ),'[]'::json)
      )::text AS payload
    FROM auth a`;
  const claimsAuthSql = `
    WITH auth AS (
      SELECT u.id,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.hash=? AND s.expires>? AND (s.last_seen IS NULL OR s.last_seen>?)
    )
    SELECT a.id AS _uid,a.last_seen AS _last_seen,(mem.user_id IS NOT NULL) AS _member,
      CASE WHEN mem.user_id IS NOT NULL THEN coalesce((
        SELECT json_agg(c ORDER BY c.created DESC) FROM (
          SELECT id,player,bid,status,created,drop_player,priority
          FROM claims WHERE league_id=l.id AND user_id=a.id ORDER BY created DESC
        ) c
      ),'[]'::json)::text END AS payload
    FROM auth a
    LEFT JOIN leagues l ON l.id=?
    LEFT JOIN members mem ON mem.league_id=l.id AND mem.user_id=a.id`;
  const fastLeagueReadRe = /^\/api\/leagues\/([^/]+)\/(season|claims)$/;

  async function loadStatEntries(lockedImports) {
    const entries = new Map();
    const missing = [];
    for (const imp of lockedImports) {
      const cached = statCache.get(imp.id);
      if (cached) entries.set(imp.id, cached);
      else missing.push(imp.id);
    }
    if (missing.length) {
      const rows = await all('SELECT id,league,rows FROM stat_imports WHERE id=ANY(?::text[])', missing);
      for (const r of rows) {
        const batch = JSON.parse(r.rows);
        // Shared batches list players who did not play separately: they score zero and have no stat line.
        const stats = r.league === null ? batch.players : batch;
        const scores = Object.create(null);
        if (r.league === null) for (const player of batch.dnp) scores[player] = 0;
        const scored = Object.create(null);
        for (const [player, st] of Object.entries(stats)) {
          scores[player] = scored[player] = scoreStats(st, index.position(player));
        }
        const entry = {
          scores,
          shared: r.league === null,
          statsJson: JSON.stringify(stats),
          scoresJson: JSON.stringify(scored),
        };
        statCache.set(r.id, entry);
        entries.set(r.id, entry);
      }
    }
    return entries;
  }

  async function computeSeasonParts(row) {
    const teams = JSON.parse(row.teams);
    const imports = row.imports;
    const locks = new Map();
    for (const r of row.locks) locks.set(r.week, r.locks_at);
    const lineups = new Map();
    for (const r of row.lineups) {
      const key = r.week + ':' + r.owner;
      let list = lineups.get(key);
      if (!list) {
        list = [];
        lineups.set(key, list);
      }
      list.push(r.player);
    }
    const now = Date.now();
    const lockedImports = imports
      .filter((i) => locks.get(i.week) <= now)
      .sort((a, b) => a.week - b.week);
    const entries = await loadStatEntries(lockedImports);
    const completedScores = new Map();
    for (const imp of lockedImports) {
      const entry = entries.get(imp.id);
      if (entry) completedScores.set(imp.week, entry.scores);
    }
    const scores = new Map();
    const score = (week, owner) => {
      const key = week + ':' + owner;
      if (scores.has(key)) return scores.get(key);
      const weekScores = completedScores.get(week);
      if (!weekScores) return null;
      const lineup = lineups.get(key);
      if (!lineup || !lineup.length) {
        scores.set(key, 0);
        return 0;
      }
      // Empty slots score zero; an unknown stat line never silently becomes zero.
      let total = 0;
      for (let i = 0; i < lineup.length; i++) {
        const pts = weekScores[lineup[i]];
        if (pts === undefined) {
          scores.set(key, null);
          return null;
        }
        total += pts;
      }
      const result = Math.round(total * 100) / 100;
      scores.set(key, result);
      return result;
    };
    const schedule = row.matchups.map((g) => ({
      ...g,
      homeScore: score(g.week, g.home),
      awayScore: score(g.week, g.away),
    }));
    const table = teams.map((owner) => ({
      owner,
      wins: 0,
      losses: 0,
      ties: 0,
      pointsFor: 0,
      pointsAgainst: 0,
    }));
    const byOwner = new Map(table.map((t) => [t.owner, t]));
    let high = null;
    for (const g of schedule) {
      if (g.homeScore === null || g.awayScore === null) continue;
      if (!high || g.homeScore > high.points) high = { owner: g.home, week: g.week, points: g.homeScore };
      if (g.awayScore > high.points) high = { owner: g.away, week: g.week, points: g.awayScore };
      if (g.stage !== 'REGULAR') continue;
      const a = byOwner.get(g.home),
        b = byOwner.get(g.away);
      a.pointsFor += g.homeScore;
      a.pointsAgainst += g.awayScore;
      b.pointsFor += g.awayScore;
      b.pointsAgainst += g.homeScore;
      if (g.homeScore === g.awayScore) {
        a.ties++;
        b.ties++;
      } else {
        const [winner, loser] = g.homeScore > g.awayScore ? [a, b] : [b, a];
        winner.wins++;
        loser.losses++;
      }
    }
    table.sort(
      (a, b) =>
        b.wins + b.ties / 2 - (a.wins + a.ties / 2) ||
        b.pointsFor - a.pointsFor ||
        a.pointsAgainst - b.pointsAgainst ||
        a.owner.localeCompare(b.owner),
    );
    const final = schedule.find(
      (g) => g.stage === 'FINAL' || (row.playoffs === 2 && g.stage === 'PLAYOFF'),
    );
    const champion =
      final && final.homeScore !== null && final.awayScore !== null
        ? final.homeScore === final.awayScore
          ? table.findIndex((t) => t.owner === final.home) <
            table.findIndex((t) => t.owner === final.away)
            ? final.home
            : final.away
          : final.homeScore > final.awayScore
            ? final.home
            : final.away
        : null;
    const format = formatFromConfig(row.format_config);
    const phase = seasonPhase(row, { hasFinal: Boolean(final && final.stage === 'FINAL') });
    const base = {
      league: row.s_league,
      year: row.year,
      weeks: row.weeks,
      teams,
      playoffs: row.playoffs,
      archived: row.archived,
      phase,
      format,
      limits: leagueLimits({ settings: row.settings, format }),
      champion,
      recordBook: { highestTeamScore: high },
      schedule,
      standings: table,
      imports,
      rules: SEASON_RULES,
    };
    return { base, historyJson: row.history_json, lockedImports, entries };
  }

  async function seasonView(id, { includeStats = true } = {}) {
    const row = await one(seasonBundleDirectSql, id);
    if (!row?.s_league) return null;
    const { base, historyJson, lockedImports, entries } = await computeSeasonParts(row);
    const playerStats = {};
    const playerScores = {};
    if (includeStats) {
      for (const imp of lockedImports) {
        const entry = entries.get(imp.id);
        if (!entry) continue;
        playerStats[imp.week] = JSON.parse(entry.statsJson);
        playerScores[imp.week] = { ...entry.scores };
      }
    }
    return { ...base, history: JSON.parse(historyJson), playerStats, playerScores };
  }

  async function writeSeasonRow(id, row, send) {
    if (!row.s_league) {
      send(200, null);
      return true;
    }
    const { base, historyJson, lockedImports, entries } = await computeSeasonParts(row);
    const restJson = JSON.stringify(base).slice(0, -1) + ',"history":' + historyJson + '}';
    const cacheKey = id + '|' + lockedImports.map((i) => i.week + ':' + i.id).join(',');
    if (send.gzip && send.raw) {
      const cached = seasonGzipCache.get(cacheKey);
      if (cached && cached.restJson === restJson) {
        send.raw(200, null, cached.gzipBuf);
        return true;
      }
    }
    let statsParts = '',
      scoresParts = '';
    for (let i = 0; i < lockedImports.length; i++) {
      const imp = lockedImports[i];
      const entry = entries.get(imp.id);
      // Every league would repeat the same shared week, so the page fetches it once from /api/stats/:id.
      if (!entry || entry.shared) continue;
      const prefix = (statsParts ? ',' : '') + '"' + imp.week + '":';
      statsParts += prefix + entry.statsJson;
      scoresParts += prefix + entry.scoresJson;
    }
    const fullJson =
      restJson.slice(0, -1) +
      ',"playerStats":{' +
      statsParts +
      '},"playerScores":{' +
      scoresParts +
      '}}';
    if (send.raw) {
      if (send.gzip && fullJson.length >= 1024) {
        const gzipBuf = await gzipAsync(fullJson, { level: 4 });
        seasonGzipCache.set(cacheKey, { restJson, gzipBuf });
        send.raw(200, fullJson, gzipBuf);
      } else {
        send.raw(200, fullJson);
      }
    } else {
      send(200, JSON.parse(fullJson));
    }
    return true;
  }

  /** One shared week's stat lines and points. The id names exact content, so browsers may keep it. */
  async function sendSharedStats(id, send) {
    let entry = statCache.get(id);
    if (!entry) {
      const row = await one('SELECT id FROM stat_imports WHERE id=? AND league IS NULL', id);
      if (row) entry = (await loadStatEntries([row])).get(id);
    }
    if (!entry?.shared) fail(404, 'Stats not found');
    entry.json ??= `{"playerStats":${entry.statsJson},"playerScores":${entry.scoresJson}}`;
    entry.gzip ??= await gzipAsync(entry.json);
    send.cacheControl = 'private, max-age=31536000, immutable';
    send.raw(200, entry.json, entry.gzip);
  }

  async function sendSeason({ id, user, send }) {
    const row = await one(seasonBundleMemberSql, user.id, id);
    if (!row) fail(404, 'League not found');
    return writeSeasonRow(id, row, send);
  }

  async function fastRead({ route, getSession, send, preview }) {
    if (route === '/api/notifications') {
      const s = getSession();
      const row = await one(notificationsAuthSql, s.hash, s.now, s.idleCutoff);
      if (!row) {
        if (!preview) fail(401, 'Sign in to use your account');
        return false;
      }
      await s.touch(row._last_seen);
      send.raw(200, row.payload);
      return true;
    }
    const match = fastLeagueReadRe.exec(route);
    if (!match) return false;
    const id = match[1],
      action = match[2],
      s = getSession();
    if (action === 'claims') {
      const row = await one(claimsAuthSql, s.hash, s.now, s.idleCutoff, id);
      if (!row) {
        if (!preview) fail(401, 'Sign in to use your account');
        return false;
      }
      await s.touch(row._last_seen);
      if (!row._member) fail(404, 'League not found');
      send.raw(200, row.payload);
      return true;
    }
    const row = await one(seasonBundleAuthSql, s.hash, s.now, s.idleCutoff, id);
    if (!row) {
      if (!preview) fail(401, 'Sign in to use your account');
      return false;
    }
    await s.touch(row._last_seen);
    if (!row._member) fail(404, 'League not found');
    return writeSeasonRow(id, row, send);
  }
  async function getDraftState({ id, user, send }) {
    const d = await getDraft(id);
    send(200, {
      draft: d,
      phase: draftPhase(d),
      onClock: onClock(d),
      queue: JSON.parse(
        (await one('SELECT players FROM draft_queues WHERE league=? AND owner=?', id, user.id))?.players ||
          '[]',
      ),
    });
    return true;
  }

  async function exportSeason({ id, send }) {
    const view = await seasonView(id);
    if (!view) fail(404, 'Season not found');
    send(200, {
      ...view,
      reserveAuthorizations: await all('SELECT * FROM reserve_authorizations WHERE league=?', id),
      lineups: await all('SELECT owner,week,player,slot FROM lineups WHERE league=?', id),
      statImports: (await all('SELECT * FROM stat_imports WHERE league=? ORDER BY created', id)).map(
        (i) => ({ ...i, rows: JSON.parse(i.rows) }),
      ),
    });
    return true;
  }

  async function getSeason({ id, send }) {
    send(200, await seasonView(id));
    return true;
  }

  async function listClaims({ id, user, send }) {
    send(
      200,
      await all(
        'SELECT id,player,bid,status,created,drop_player,priority FROM claims WHERE league_id=? AND user_id=? ORDER BY created DESC',
        id,
        user.id,
      ),
    );
    return true;
  }

  async function getWaiverDeadline({ id, send }) {
    send(200, await one('SELECT deadline FROM waiver_runs WHERE league=?', id) || { deadline: null });
    return true;
  }

  async function listReports({ id, manager, send }) {
    manager();
    send(
      200,
      await all(
        'SELECT r.*,m.body FROM message_reports r JOIN league_messages m ON m.id=r.message WHERE r.league=? ORDER BY r.id DESC LIMIT 100',
        id,
      ),
    );
    return true;
  }

  const readActions = new Map([
    ['draft-state', getDraftState],
    ['season-export', exportSeason],
    ['season', getSeason],
    ['claims', listClaims],
    ['waiver-deadline', getWaiverDeadline],
    ['reports', listReports],
  ]);

  async function startDraft({ id, user, manager, payload }) {
    manager();
    if (
      await getDraft(id) ||
      await one('SELECT 1 FROM waiver_runs WHERE league=?', id) ||
      await one('SELECT 1 FROM seasons WHERE league=?', id) ||
      await one('SELECT 1 FROM ownership WHERE league_id=?', id) ||
      await one("SELECT 1 FROM claims WHERE league_id=? AND status='PENDING'", id)
    )
      fail(409, 'Start a draft only in a new league without rosters, pending claims or a season');
    const teams = await members(id);
    if (teams.length < 2) fail(409, 'At least two members are required');
    const rounds = integer(payload.rounds, 1, (await limitsFor(id)).rosterSize),
      clock = integer(payload.clock ?? 90, 10, 600);
    if (rounds * teams.length > index.ids().length)
      fail(400, 'The current catalog cannot fill that many draft picks');
    const d = {
      status: 'ACTIVE',
      teams,
      rounds,
      clock,
      picks: [],
      revision: 0,
      deadline: Date.now() + clock * 1000,
    };
    await saveDraft(id, d);
    await audit(user.id, 'draft.start', { league: id });
  }

  async function currentDraft(id, payload) {
    const d = await getDraft(id);
    if (!d) fail(409, 'Draft not started');
    if (payload.revision !== d.revision)
      fail(409, 'Draft changed; refresh before acting', 'CONFLICT_DRAFT_REVISION');
    return d;
  }

  async function pickPlayer({ id, user, payload }) {
    const d = await currentDraft(id, payload);
    if (draftPhase(d) !== 'ACTIVE')
      fail(409, 'Draft is paused, complete or awaiting timeout processing');
    if (onClock(d) !== user.id) fail(403, 'Another team is on the clock');
    await pick(id, d, payload.player);
  }

  async function controlDraft({ id, user, manager, payload }) {
    const d = await currentDraft(id, payload);
    manager();
    const event = ['pause', 'resume', 'undo'].includes(payload.action) ? payload.action : null;
    if (event === 'undo' && d.status === 'PAUSED' && !d.picks.length) fail(409, 'No picks to undo');
    const to = next(
      DRAFT,
      d.status,
      event,
      'Pause before undoing; completed drafts cannot be changed',
    );
    if (event === 'pause') {
      d.remaining = Math.max(1000, d.deadline - Date.now());
      d.deadline = null;
    } else if (event === 'resume') d.deadline = Date.now() + d.remaining;
    else {
      const p = d.picks.pop();
      if (!(await roster(id, p.owner)).includes(p.player)) fail(409, 'Pick ownership changed');
      await run('DELETE FROM ownership WHERE league_id=? AND player=?', id, p.player);
      d.remaining = d.clock * 1000;
    }
    delete d.stalled;
    d.status = to;
    await saveDraft(id, d);
    await audit(user.id, 'draft.' + payload.action, { league: id });
  }

  async function queueDraft({ id, user, payload }) {
    if (
      !Array.isArray(payload.players) ||
      payload.players.length > 100 ||
      new Set(payload.players).size !== payload.players.length ||
      payload.players.some((p) => typeof p !== 'string' || !index.has(p))
    )
      fail(400, 'Queue must contain unique supported player IDs');
    await run(
      'INSERT INTO draft_queues VALUES(?,?,?) ON CONFLICT(league,owner) DO UPDATE SET players=excluded.players',
      id,
      user.id,
      JSON.stringify(payload.players),
    );
  }

  async function submitClaim({ id, user, payload }) {
    await noDraft(id);
    await pendingAllowed(id);
    const bid = integer(payload.bid, 0, 10000),
      balance = (await one('SELECT faab FROM members WHERE league_id=? AND user_id=?', id, user.id)).faab;
    if (typeof payload.player !== 'string' || !index.has(payload.player) || bid > balance)
      fail(400, 'Use a supported player and a bid within your budget');
    const drop = payload.drop_player || null;
    if (drop && (!(await roster(id, user.id)).includes(drop) || !await canDrop(id, drop)))
      fail(409, 'Contingent drop must be owned and benched in every open week');
    if (await one('SELECT 1 FROM ownership WHERE league_id=? AND player=?', id, payload.player))
      fail(409, 'Player already rostered');
    if (
      await one(
        "SELECT 1 FROM claims WHERE league_id=? AND user_id=? AND player=? AND status='PENDING'",
        id,
        user.id,
        payload.player,
      )
    )
      fail(409, 'A claim for this player is already pending');
    const priority = integer(payload.priority ?? 0, 0, 1000);
    await run(
      'INSERT INTO claims(id,league_id,user_id,player,bid,status,created,drop_player,priority) VALUES(?,?,?,?,?,?,?,?,?)',
      randomUUID(),
      id,
      user.id,
      payload.player,
      bid,
      'PENDING',
      Date.now(),
      drop,
      priority,
    );
    await audit(user.id, 'waiver.submit', { league: id, player: payload.player });
    return { status: 201 };
  }

  async function resolveClaims({ id, manager }) {
    manager();
    const deadline = await one('SELECT deadline FROM waiver_runs WHERE league=?', id);
    if (deadline && deadline.deadline > Date.now())
      fail(409, 'Cannot process sealed bids before the deadline');
    return { result: { won: await settle(id) } };
  }

  async function setWaiverDeadline({ id, user, manager, payload }) {
    manager();
    await noDraft(id);
    const deadline = Date.parse(payload.deadline);
    if (
      typeof payload.deadline !== 'string' ||
      !/(Z|[+-]\d{2}:\d{2})$/.test(payload.deadline) ||
      !Number.isFinite(deadline) ||
      deadline <= Date.now()
    )
      fail(400, 'Choose a future deadline');
    if (await one('SELECT 1 FROM waiver_runs WHERE league=?', id))
      fail(409, 'Existing deadlines are immutable');
    await run('INSERT INTO waiver_runs(league,deadline,request_id) VALUES(?,?,?)', id, deadline, requestId());
    await audit(user.id, 'waiver.deadline', { league: id, deadline });
  }

  async function createSeason({ id, user, manager, payload }) {
    manager();
    await noDraft(id);
    next(SEASON, seasonPhase(await one('SELECT * FROM seasons WHERE league=?', id)), 'create', 'Season already exists');
    const teams = await members(id);
    if (teams.length < 2) fail(409, 'At least two teams are required');
    const weeks = integer(payload.weeks, 1, 16),
      year = integer(payload.year, 2020, 2100);
    await run(
      'INSERT INTO seasons(league,year,weeks,teams) VALUES(?,?,?,?)',
      id,
      year,
      weeks,
      JSON.stringify(teams),
    );
    for (const g of roundRobin(teams, weeks))
      await run(
        'INSERT INTO matchups(league,week,home,away) VALUES(?,?,?,?)',
        id,
        g.week,
        g.home,
        g.away,
      );
    await audit(user.id, 'season.create', { league: id, year, weeks });
  }

  async function importStats({ id, user, manager, payload }) {
    manager();
    const s = await one('SELECT * FROM seasons WHERE league=?', id);
    const phase = seasonPhase(s);
    if (!can(SEASON, phase, 'importRegular') && !can(SEASON, phase, 'importPlayoff'))
      fail(409, 'An open season is required', phase === 'ARCHIVED' ? 'CONFLICT_LOCKED' : 'CONFLICT');
    const week = integer(
      payload.week,
      1,
      s.weeks + (s.playoffs === 4 ? 2 : s.playoffs === 2 ? 1 : 0),
    );
    next(
      SEASON,
      phase,
      week <= s.weeks ? 'importRegular' : 'importPlayoff',
      'Regular-season imports freeze once playoffs are seeded',
    );
    if (!await one('SELECT 1 FROM matchups WHERE league=? AND week=?', id, week))
      fail(409, 'No matchups scheduled for this week');
    const provider = text(payload.provider, 100),
      version = text(payload.version, 100),
      asOf = text(payload.asOf, 50);
    if (
      !/(Z|[+-]\d{2}:\d{2})$/.test(asOf) ||
      !Number.isFinite(Date.parse(asOf)) ||
      Date.parse(asOf) > Date.now() + 60000
    )
      fail(400, 'Use a valid past as-of timestamp');
    const rows = object(payload.rows);
    if (!Object.keys(rows).length || Object.keys(rows).length > index.ids().length)
      fail(400, 'Provide supported player stat lines');
    for (const [player, stats] of Object.entries(rows)) {
      if (!index.has(player)) fail(400, 'Unsupported player');
      try {
        scoreStats(stats, index.position(player));
      } catch (e) {
        fail(400, e.message);
      }
    }
    if (
      await one(
        'SELECT 1 FROM stat_imports WHERE league=? AND week=? AND provider=? AND version=?',
        id,
        week,
        provider,
        version,
      )
    )
      fail(409, 'This source version is already imported');
    const importId = randomUUID();
    await run(
      'INSERT INTO stat_imports VALUES(?,?,?,?,?,?,?,?)',
      importId,
      id,
      week,
      provider,
      asOf,
      version,
      JSON.stringify(rows),
      Date.now(),
    );
    await run(
      'INSERT INTO active_stats VALUES(?,?,?) ON CONFLICT(league,week) DO UPDATE SET import_id=excluded.import_id',
      id,
      week,
      importId,
    );
    await audit(user.id, 'stats.import', { league: id, week, provider, version });
    await notify(await members(id), id, 'scoring.updated', { week, provider, version });
  }

  async function activateStats({ id, user, manager, payload }) {
    manager();
    const s = await one('SELECT * FROM seasons WHERE league=?', id);
    const phase = seasonPhase(s);
    next(
      SEASON,
      phase,
      'activateStats',
      'Cannot revise a seeded or archived season',
      phase === 'ARCHIVED' ? 'CONFLICT_LOCKED' : 'CONFLICT',
    );
    const batch = await one(
      'SELECT * FROM stat_imports WHERE id=? AND league=?',
      String(payload.id || ''),
      id,
    );
    if (!batch) fail(404, 'Import not found');
    await run('UPDATE active_stats SET import_id=? WHERE league=? AND week=?', batch.id, id, batch.week);
    await audit(user.id, 'stats.rollback', { league: id, import: batch.id });
  }

  /** Keeps the exact shared stats that decided a result, so later corrections cannot change it. */
  const pinStats = (id, throughWeek) =>
    run(
      'INSERT INTO active_stats SELECT league,week,import_id FROM league_stats WHERE league=? AND week<=? ON CONFLICT DO NOTHING',
      id,
      throughWeek,
    );

  async function setPlayoffs({ id, user, manager, payload }) {
    manager();
    const view = await seasonView(id, { includeStats: false });
    const phase = seasonPhase(view);
    if (!can(SEASON, phase, 'seed2'))
      fail(
        409,
        'Playoffs already seeded or season missing/archived',
        phase === 'ARCHIVED' ? 'CONFLICT_LOCKED' : 'CONFLICT',
      );
    if (view.schedule.some((g) => g.homeScore === null || g.awayScore === null))
      fail(409, 'Every regular-season matchup needs completed sourced scoring');
    const n = integer(payload.teams, 2, 4);
    if (![2, 4].includes(n) || n > view.teams.length || view.weeks + (n === 4 ? 2 : 1) > 18)
      fail(400, 'Use two or four playoff teams within 18 weeks');
    next(SEASON, phase, n === 4 ? 'seed4' : 'seed2');
    const seeds = view.standings.slice(0, n);
    for (let i = 0; i < n / 2; i++)
      await run(
        "INSERT INTO matchups(league,week,home,away,stage) VALUES(?,?,?,?,'PLAYOFF')",
        id,
        view.weeks + 1,
        seeds[i].owner,
        seeds[n - 1 - i].owner,
      );
    await pinStats(id, view.weeks);
    await run('UPDATE seasons SET playoffs=? WHERE league=?', n, id);
    await audit(user.id, 'playoffs.seed', { league: id, teams: n });
  }

  async function advancePlayoffs({ id, user, manager }) {
    manager();
    const v = await seasonView(id, { includeStats: false });
    const phase = seasonPhase(v, { hasFinal: Boolean(v?.schedule?.some((g) => g.stage === 'FINAL')) });
    if (!v || v.playoffs !== 4 || v.archived)
      fail(409, 'A four-team playoff is required', phase === 'ARCHIVED' ? 'CONFLICT_LOCKED' : 'CONFLICT');
    next(SEASON, phase, 'advance', 'Complete semifinals first; final may already exist');
    const semis = v.schedule.filter((g) => g.stage === 'PLAYOFF' && g.week === v.weeks + 1);
    if (
      semis.length !== 2 ||
      semis.some((g) => g.homeScore === null || g.awayScore === null) ||
      v.schedule.some((g) => g.week === v.weeks + 2)
    )
      fail(409, 'Complete semifinals first; final may already exist');
    const seeds = v.standings.map((t) => t.owner),
      winner = (g) =>
        g.homeScore === g.awayScore
          ? seeds.indexOf(g.home) < seeds.indexOf(g.away)
            ? g.home
            : g.away
          : g.homeScore > g.awayScore
            ? g.home
            : g.away;
    await run(
      "INSERT INTO matchups(league,week,home,away,stage) VALUES(?,?,?,?,'FINAL')",
      id,
      v.weeks + 2,
      winner(semis[0]),
      winner(semis[1]),
    );
    await pinStats(id, v.weeks + 1);
    await audit(user.id, 'playoffs.advance', { league: id });
  }

  async function archiveSeason({ id, user, manager }) {
    manager();
    const view = await seasonView(id, { includeStats: false });
    if (
      await one("SELECT 1 FROM claims WHERE league_id=? AND status='PENDING'", id) ||
      await one('SELECT 1 FROM waiver_runs WHERE league=?', id) ||
      await one("SELECT 1 FROM trades WHERE league=? AND status='PENDING' AND expires>?", id, Date.now())
    )
      fail(
        409,
        'Resolve pending claims, waiver deadlines and active trade offers before archiving',
      );
    const phase = seasonPhase(view, {
      hasFinal: Boolean(view?.schedule?.some((g) => g.stage === 'FINAL')),
    });
    next(
      SEASON,
      phase,
      'archive',
      'Complete every matchup before archiving',
      phase === 'ARCHIVED' ? 'CONFLICT_LOCKED' : 'CONFLICT',
    );
    if (view.schedule.some((g) => g.homeScore === null || g.awayScore === null))
      fail(409, 'Complete every matchup before archiving', 'CONFLICT');
    await pinStats(id, 18);
    await run('UPDATE seasons SET archived=1 WHERE league=?', id);
    await audit(user.id, 'season.archive', { league: id });
  }

  async function rollOverSeason({ id, league, user, manager, payload }) {
    manager();
    const season = await one('SELECT * FROM seasons WHERE league=?', id);
    const rolledOver = Boolean(await one('SELECT 1 FROM season_rollovers WHERE previous=?', id));
    const phase = seasonPhase(season, { rolledOver });
    next(
      SEASON,
      phase,
      'rollover',
      phase === 'ROLLED_OVER' ? 'A next-season league already exists' : 'Archive this season first',
    );
    const year = integer(payload.year, season.year + 1, 2100),
      nextId = randomUUID(),
      settings = JSON.parse(league.settings);
    await run(
      'INSERT INTO leagues VALUES(?,?,?,?,?,0)',
      nextId,
      league.name.slice(0, 70) + ' ' + year,
      user.id,
      randomBytes(6).toString('hex'),
      league.settings,
    );
    for (const owner of await members(id))
      await run('INSERT INTO members VALUES(?,?,?)', nextId, owner, settings.faab);
    await run(
      'INSERT INTO league_formats(league,config) SELECT ?::text,config FROM league_formats WHERE league=?',
      nextId,
      id,
    );
    await run('INSERT INTO season_rollovers VALUES(?,?)', id, nextId);
    await audit(user.id, 'season.rollover', { league: id, next: nextId, year });
    await notify(await members(id), nextId, 'season.created', { year });
    return { result: { ok: true, nextLeague: nextId } };
  }

  async function adjustRoster({ id, user, manager, payload }) {
    manager();
    await noDraft(id);
    const reason = text(payload.reason, 500);
    if (reason.length < 10) fail(400, 'Explain the correction in at least 10 characters');
    if (typeof payload.player !== 'string' || !index.has(payload.player))
      fail(400, 'Unsupported player');
    const owner = payload.owner || null;
    if (owner && !(await members(id)).includes(owner)) fail(400, 'Choose a league member');
    const prior = (await one(
      'SELECT user_id FROM ownership WHERE league_id=? AND player=?',
      id,
      payload.player,
    ))?.user_id;
    if (owner && prior !== owner && (await roster(id, owner)).length >= (await limitsFor(id)).rosterSize)
      fail(409, 'Destination roster is full');
    if (!await canDrop(id, payload.player))
      fail(409, 'Bench the player in all open weeks before correcting ownership');
    await run('DELETE FROM ownership WHERE league_id=? AND player=?', id, payload.player);
    if (owner) await run('INSERT INTO ownership VALUES(?,?,?)', id, payload.player, owner);
    await audit(user.id, 'roster.correction', { league: id, player: payload.player, owner, reason });
    await notify([...new Set([prior, owner].filter(Boolean))], id, 'roster.corrected', {
      player: payload.player,
      reason,
    });
  }

  async function reportMessage({ id, league, user, payload }) {
    const message = integer(payload.message, 1, Number.MAX_SAFE_INTEGER),
      reason = text(payload.reason, 500);
    if (!await one('SELECT 1 FROM league_messages WHERE id=? AND league=?', message, id))
      fail(404, 'Message not found');
    await run(
      'INSERT INTO message_reports(league,message,reporter,reason) VALUES(?,?,?,?) ON CONFLICT DO NOTHING',
      id,
      message,
      user.id,
      reason,
    );
    await notify([league.owner_id], id, 'moderation.report', { message });
  }

  async function resolveReport({ id, user, manager, payload }) {
    manager();
    const report = await one(
      'SELECT * FROM message_reports WHERE id=? AND league=?',
      integer(payload.id, 1, Number.MAX_SAFE_INTEGER),
      id,
    );
    if (!report) fail(404, 'Report not found');
    await run(
      'UPDATE message_reports SET status=? WHERE id=?',
      next(REPORT, report.status || 'OPEN', 'resolve', 'Report is already resolved'),
      report.id,
    );
    await audit(user.id, 'report.resolve', { league: id, id: report.id });
  }

  async function blockMember({ id, user, payload }) {
    if (
      typeof payload.member !== 'string' ||
      payload.member === user.id ||
      !(await members(id)).includes(payload.member) ||
      typeof payload.blocked !== 'boolean'
    )
      fail(400, 'Choose another member and block state');
    if (payload.blocked)
      await run('INSERT INTO blocked_members VALUES(?,?,?) ON CONFLICT DO NOTHING', id, user.id, payload.member);
    else
      await run(
        'DELETE FROM blocked_members WHERE league=? AND owner=? AND blocked=?',
        id,
        user.id,
        payload.member,
      );
  }

  const writeActions = new Map([
    ['draft-start', startDraft],
    ['draft-pick', pickPlayer],
    ['draft-control', controlDraft],
    ['draft-queue', queueDraft],
    ['claims', submitClaim],
    ['resolve', resolveClaims],
    ['waiver-deadline', setWaiverDeadline],
    ['season-create', createSeason],
    ['stat-import', importStats],
    ['stat-activate', activateStats],
    ['playoffs', setPlayoffs],
    ['playoff-advance', advancePlayoffs],
    ['season-archive', archiveSeason],
    ['season-rollover', rollOverSeason],
    ['roster-adjust', adjustRoster],
    ['message-report', reportMessage],
    ['report-resolve', resolveReport],
    ['block-member', blockMember],
  ]);

  async function handle({ route, method, user, body, url, send }) {
    if (route === '/api/notifications') {
      if (method === 'GET') {
        const row = await one(
          `SELECT (SELECT enabled FROM notification_preferences WHERE owner=?) AS enabled,
            coalesce((
              SELECT json_agg(n ORDER BY n.id DESC) FROM (
                SELECT * FROM notifications WHERE owner=? ORDER BY id DESC LIMIT 100
              ) n
            ),'[]'::json) AS items`,
          user.id,
          user.id,
        );
        send(200, {
          enabled: row?.enabled !== 0,
          items: row.items.map((n) => ({ ...n, detail: JSON.parse(n.detail) })),
        });
        return true;
      }
      if (method !== 'POST') fail(405, 'Method not allowed');
      const payload = object(await body());
      if (typeof payload.enabled === 'boolean')
        await run(
          'INSERT INTO notification_preferences VALUES(?,?) ON CONFLICT(owner) DO UPDATE SET enabled=excluded.enabled',
          user.id,
          payload.enabled ? 1 : 0,
        );
      if (payload.seen === true) await run('UPDATE notifications SET seen=1 WHERE owner=?', user.id);
      send(200, { ok: true });
      return true;
    }
    if (route === '/api/board-notes') {
      if (method === 'GET') {
        send(200, await all('SELECT player,tier,note FROM board_notes WHERE owner=?', user.id));
        return true;
      }
      if (method !== 'POST') fail(405, 'Method not allowed');
      const payload = object(await body());
      if (typeof payload.player !== 'string' || !index.has(payload.player))
        fail(400, 'Unsupported player');
      const tier = integer(payload.tier, 1, 20);
      if (typeof payload.note !== 'string' || payload.note.length > 2000)
        fail(400, 'Note must contain at most 2000 characters');
      await run(
        'INSERT INTO board_notes VALUES(?,?,?,?) ON CONFLICT(owner,player) DO UPDATE SET tier=excluded.tier,note=excluded.note',
        user.id,
        payload.player,
        tier,
        payload.note,
      );
      send(200, { ok: true });
      return true;
    }
    const match =
      /^\/api\/leagues\/([^/]+)\/(draft-state|draft-start|draft-pick|draft-control|draft-queue|season|season-create|stat-import|stat-activate|playoffs|playoff-advance|season-archive|season-rollover|season-export|roster-adjust|claims|resolve|waiver-deadline|message-report|report-resolve|reports|block-member)$/.exec(
        route,
      );
    if (!match) return false;
    const id = match[1],
      action = match[2];
    if (method === 'GET' && action === 'season') return sendSeason({ id, user, send });
    if (method === 'GET' && action === 'claims') {
      const row = await one(
        `SELECT coalesce((
           SELECT json_agg(c ORDER BY c.created DESC) FROM (
             SELECT id,player,bid,status,created,drop_player,priority
             FROM claims WHERE league_id=l.id AND user_id=? ORDER BY created DESC
           ) c
         ),'[]'::json) AS rows
         FROM leagues l JOIN members m ON m.league_id=l.id AND m.user_id=? WHERE l.id=?`,
        user.id,
        user.id,
        id,
      );
      if (!row) fail(404, 'League not found');
      send(200, row.rows);
      return true;
    }
    const league = await one(
      'SELECT l.* FROM leagues l JOIN members m ON m.league_id=l.id WHERE l.id=? AND m.user_id=?',
      id,
      user.id,
    );
    if (!league) fail(404, 'League not found');
    const manager = () => {
      if (league.owner_id !== user.id) fail(403, 'League manager access required');
    };
    if (method === 'GET') {
      const read = readActions.get(action);
      if (read) return read({ id, user, manager, send });
      fail(405, 'Method not allowed');
    }
    if (method !== 'POST' || ['draft-state', 'season', 'season-export', 'reports'].includes(action))
      fail(405, 'Method not allowed');
    const payload = object(await body());
    const write = writeActions.get(action);
    let response;
    await transaction(async () => {
      response = await write({ id, league, user, manager, payload });
    }, 'league:' + id);
    if (['draft-start', 'draft-pick', 'draft-control'].includes(action))
      retryAfter.delete('autopick:' + id);
    if (['resolve', 'waiver-deadline'].includes(action)) retryAfter.delete('waiver:' + id);
    send(response?.status ?? 200, response?.result ?? { ok: true });
    return true;
  }
  return { handle, fastRead, sendSharedStats, tick, findDue, runLeague, recordFailure, noDraft, pendingAllowed, notify, seasonView };
}
