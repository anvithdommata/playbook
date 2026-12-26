import { specialScore, leagueFormat, leagueLimits } from './league-format.mjs';
import { randomUUID, randomBytes } from 'node:crypto';
import { DRAFT, CLAIM, REPORT, next, draftPhase, onClock } from './lifecycles.mjs';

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
export function scoreStats(stats, position) {
  if (position === 'K' || position === 'DEF') return specialScore(stats, position);
  if (
    !stats ||
    typeof stats !== 'object' ||
    Array.isArray(stats) ||
    Object.keys(PPR).some((k) => !Object.hasOwn(stats, k)) ||
    Object.keys(stats).some(
      (k) =>
        !Object.hasOwn(PPR, k) ||
        typeof stats[k] !== 'number' ||
        !Number.isFinite(stats[k]) ||
        Math.abs(stats[k]) > 10000 ||
        (!k.endsWith('Yards') && (!Number.isInteger(stats[k]) || stats[k] < 0 || stats[k] > 100)),
    )
  )
    throw Error('Provide every supported numeric stat, including explicit zeroes');
  return (
    Math.round(
      Object.entries(PPR).reduce((sum, [key, weight]) => sum + stats[key] * weight, 0) * 100,
    ) / 100
  );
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
  const saveDraft = async (id, d) => {
    d.revision++;
    await run(
      'INSERT INTO drafts VALUES(?,?) ON CONFLICT(league) DO UPDATE SET state=excluded.state',
      id,
      JSON.stringify(d),
    );
  };
  const activeDraft = async (id) => !['NONE', 'COMPLETE'].includes(draftPhase(await getDraft(id)));
  const noDraft = async (id) => {
    if ((await one('SELECT archived FROM seasons WHERE league=?', id))?.archived)
      fail(409, 'Archived season rosters are read-only', 'CONFLICT_LOCKED');
    if (await activeDraft(id))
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
      'SELECT 1 FROM lineups x JOIN league_weeks w ON x.league=w.league AND x.week=w.week WHERE x.league=? AND x.player=? AND w.locks_at>?',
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
          'SELECT x.player FROM lineups x JOIN league_weeks w ON x.league=w.league AND x.week=w.week WHERE x.league=? AND w.locks_at>?',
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
    await saveDraft(id, d);
    await notify([owner], id, 'draft.pick', { player, automatic });
    await audit(automatic ? 'league-worker' : owner, 'draft.pick', {
      league: id,
      player,
      owner,
      ...(automatic ? { automatic: true } : {}),
    });
  }
  const retryAfter = new Map();
  async function tick() {
    const now = Date.now();
    for (const [key, time] of retryAfter) if (time <= now) retryAfter.delete(key);
    async function attempt(league, kind, work) {
      const key = kind + ':' + league;
      if (retryAfter.has(key)) return;
      try {
        await transaction(work, 'league:' + league);
      } catch (error) {
        // A busy database is not the league's fault: try again soon and leave no failure record.
        retryAfter.set(key, now + (error.status === 503 ? 5000 : 600000));
        if (error.status === 503) return;
        try {
          await audit('league-worker', 'worker.failure', {
            league,
            kind,
            code: error.code || 'INTERNAL',
          });
        } catch {
          console.error('Worker audit unavailable', kind, league);
        }
      }
    }
    /** Different leagues can settle side by side; keep most connections free for people using the app. */
    async function each(leagues, work) {
      const queue = leagues.map((row) => row.league);
      await Promise.all(
        Array.from({ length: Math.min(4, queue.length) }, async () => {
          while (queue.length) await work(queue.shift());
        }),
      );
    }
    await each(await all('SELECT league FROM drafts WHERE due_at<=?', now), (league) =>
      attempt(league, 'autopick', async () => {
        const d = await getDraft(league);
        if (draftPhase(d, now) !== 'AWAITING_AUTOPICK') return;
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
        if (available) return pick(league, d, available, true);
        d.stalled = true;
        await saveDraft(league, d);
        await notify(
          [(await one('SELECT owner_id FROM leagues WHERE id=?', league)).owner_id],
          league,
          'draft.stalled',
          { reason: 'No available player' },
        );
      }),
    );
    await each(await all('SELECT league FROM waiver_runs WHERE deadline<=?', now), (league) =>
      attempt(league, 'waiver', async () => {
        // Another server may have settled this league while we waited for the lock.
        if (await one('SELECT 1 FROM waiver_runs WHERE league=? AND deadline<=?', league, now))
          await settle(league);
      }),
    );
  }
  async function seasonView(id) {
    const season = await one('SELECT * FROM seasons WHERE league=?', id);
    if (!season) return null;
    const teams = JSON.parse(season.teams);
    const imports = await all(
        'SELECT a.week,i.* FROM active_stats a JOIN stat_imports i ON i.id=a.import_id WHERE a.league=?',
        id,
      ),
      scores = new Map();
    const locks = new Map(
      (await all('SELECT week,locks_at FROM league_weeks WHERE league=?', id)).map((r) => [
        r.week,
        r.locks_at,
      ]),
    );
    const lineups = new Map();
    for (const row of await all(
      "SELECT week,owner,player FROM lineups WHERE league=? AND slot NOT LIKE 'IR%'",
      id,
    )) {
      const key = row.week + ':' + row.owner;
      if (!lineups.has(key)) lineups.set(key, []);
      lineups.get(key).push(row);
    }
    const now = Date.now();
    const completedStats = Object.fromEntries(
      imports.filter((i) => locks.get(i.week) <= now).map((i) => [i.week, JSON.parse(i.rows)]),
    );
    const score = (week, owner) => {
      const key = week + ':' + owner;
      if (scores.has(key)) return scores.get(key);
      const rows = completedStats[week],
        lineup = lineups.get(key) || [];
      if (!rows) return null;
      // Empty slots score zero; an unknown stat line never silently becomes zero.
      if (lineup.some((p) => !Object.hasOwn(rows, p.player))) return null;
      const result =
        Math.round(
          lineup.reduce((n, p) => n + scoreStats(rows[p.player], index.position(p.player)), 0) *
            100,
        ) / 100;
      scores.set(key, result);
      return result;
    };
    const schedule = (await all('SELECT * FROM matchups WHERE league=? ORDER BY week,home', id)).map(
      (g) => ({ ...g, homeScore: score(g.week, g.home), awayScore: score(g.week, g.away) }),
    );
    const table = teams.map((owner) => ({
      owner,
      wins: 0,
      losses: 0,
      ties: 0,
      pointsFor: 0,
      pointsAgainst: 0,
    }));
    for (const g of schedule.filter(
      (g) => g.stage === 'REGULAR' && g.homeScore !== null && g.awayScore !== null,
    )) {
      const a = table.find((t) => t.owner === g.home),
        b = table.find((t) => t.owner === g.away);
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
      (g) => g.stage === 'FINAL' || (season.playoffs === 2 && g.stage === 'PLAYOFF'),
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
    const played = schedule.filter((g) => g.homeScore !== null && g.awayScore !== null),
      high =
        played
          .flatMap((g) => [
            { owner: g.home, week: g.week, points: g.homeScore },
            { owner: g.away, week: g.week, points: g.awayScore },
          ])
          .sort((a, b) => b.points - a.points)[0] ?? null;
    const playerScores = Object.fromEntries(
      Object.entries(completedStats).map(([week, rows]) => [
        week,
        Object.fromEntries(
          Object.entries(rows).map(([player, stats]) => [
            player,
            scoreStats(stats, index.position(player)),
          ]),
        ),
      ]),
    );
    const format = await leagueFormat(one, id);
    return {
      ...season,
      format,
      limits: await limitsFor(id, format),
      playerStats: completedStats,
      playerScores,
      champion,
      recordBook: { highestTeamScore: high },
      teams,
      schedule,
      standings: table,
      imports: imports.map(({ rows, ...i }) => i),
      history: await all(
        'SELECT id,week,provider,version,as_of,created FROM stat_imports WHERE league=? ORDER BY created DESC LIMIT 100',
        id,
      ),
      rules: {
        scoring: 'Fixed PPR',
        weights: PPR,
        tiebreak: 'Record, points for, fewer points against, stable team ID',
        playoffTie: 'Higher regular-season seed wins',
        data: 'Manager-imported completed stat batches; not a live feed',
      },
    };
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
    await run('INSERT INTO waiver_runs VALUES(?,?)', id, deadline);
    await audit(user.id, 'waiver.deadline', { league: id, deadline });
  }

  async function createSeason({ id, user, manager, payload }) {
    manager();
    await noDraft(id);
    if (await one('SELECT 1 FROM seasons WHERE league=?', id)) fail(409, 'Season already exists');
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
    if (!s || s.archived)
      fail(409, 'An open season is required', s?.archived ? 'CONFLICT_LOCKED' : 'CONFLICT');
    const week = integer(
      payload.week,
      1,
      s.weeks + (s.playoffs === 4 ? 2 : s.playoffs === 2 ? 1 : 0),
    );
    if (s.playoffs && week <= s.weeks)
      fail(409, 'Regular-season imports freeze once playoffs are seeded');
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
    if (!s || s.playoffs || s.archived)
      fail(
        409,
        'Cannot revise a seeded or archived season',
        s?.archived ? 'CONFLICT_LOCKED' : 'CONFLICT',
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

  async function setPlayoffs({ id, user, manager, payload }) {
    manager();
    const view = await seasonView(id);
    if (!view || view.playoffs || view.archived)
      fail(
        409,
        'Playoffs already seeded or season missing/archived',
        view?.archived ? 'CONFLICT_LOCKED' : 'CONFLICT',
      );
    if (view.schedule.some((g) => g.homeScore === null || g.awayScore === null))
      fail(409, 'Every regular-season matchup needs completed sourced scoring');
    const n = integer(payload.teams, 2, 4);
    if (![2, 4].includes(n) || n > view.teams.length || view.weeks + (n === 4 ? 2 : 1) > 18)
      fail(400, 'Use two or four playoff teams within 18 weeks');
    const seeds = view.standings.slice(0, n);
    for (let i = 0; i < n / 2; i++)
      await run(
        "INSERT INTO matchups(league,week,home,away,stage) VALUES(?,?,?,?,'PLAYOFF')",
        id,
        view.weeks + 1,
        seeds[i].owner,
        seeds[n - 1 - i].owner,
      );
    await run('UPDATE seasons SET playoffs=? WHERE league=?', n, id);
    await audit(user.id, 'playoffs.seed', { league: id, teams: n });
  }

  async function advancePlayoffs({ id, user, manager }) {
    manager();
    const v = await seasonView(id);
    if (!v || v.playoffs !== 4 || v.archived)
      fail(409, 'A four-team playoff is required', v?.archived ? 'CONFLICT_LOCKED' : 'CONFLICT');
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
    await audit(user.id, 'playoffs.advance', { league: id });
  }

  async function archiveSeason({ id, user, manager }) {
    manager();
    const view = await seasonView(id);
    if (
      await one("SELECT 1 FROM claims WHERE league_id=? AND status='PENDING'", id) ||
      await one('SELECT 1 FROM waiver_runs WHERE league=?', id) ||
      await one("SELECT 1 FROM trades WHERE league=? AND status='PENDING' AND expires>?", id, Date.now())
    )
      fail(
        409,
        'Resolve pending claims, waiver deadlines and active trade offers before archiving',
      );
    if (
      !view ||
      view.archived ||
      (view.playoffs === 4 && !view.schedule.some((g) => g.stage === 'FINAL')) ||
      view.schedule.some((g) => g.homeScore === null || g.awayScore === null)
    )
      fail(
        409,
        'Complete every matchup before archiving',
        view?.archived ? 'CONFLICT_LOCKED' : 'CONFLICT',
      );
    await run('UPDATE seasons SET archived=1 WHERE league=?', id);
    await audit(user.id, 'season.archive', { league: id });
  }

  async function rollOverSeason({ id, league, user, manager, payload }) {
    manager();
    const season = await one('SELECT * FROM seasons WHERE league=?', id);
    if (!season?.archived) fail(409, 'Archive this season first');
    if (await one('SELECT 1 FROM season_rollovers WHERE previous=?', id))
      fail(409, 'A next-season league already exists');
    const year = integer(payload.year, season.year + 1, 2100),
      next = randomUUID(),
      settings = JSON.parse(league.settings);
    await run(
      'INSERT INTO leagues VALUES(?,?,?,?,?,0)',
      next,
      league.name.slice(0, 70) + ' ' + year,
      user.id,
      randomBytes(6).toString('hex'),
      league.settings,
    );
    for (const owner of await members(id))
      await run('INSERT INTO members VALUES(?,?,?)', next, owner, settings.faab);
    await run(
      'INSERT INTO league_formats(league,config) SELECT ?::text,config FROM league_formats WHERE league=?',
      next,
      id,
    );
    await run('INSERT INTO season_rollovers VALUES(?,?)', id, next);
    await audit(user.id, 'season.rollover', { league: id, next, year });
    await notify(await members(id), next, 'season.created', { year });
    return { result: { ok: true, nextLeague: next } };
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
        send(200, {
          enabled:
            (await one('SELECT enabled FROM notification_preferences WHERE owner=?', user.id))?.enabled !==
            0,
          items: (await all(
            'SELECT * FROM notifications WHERE owner=? ORDER BY id DESC LIMIT 100',
            user.id,
          )).map((n) => ({ ...n, detail: JSON.parse(n.detail) })),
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
      action = match[2],
      league = await one('SELECT * FROM leagues WHERE id=?', id);
    if (!league || !await one('SELECT 1 FROM members WHERE league_id=? AND user_id=?', id, user.id))
      fail(404, 'League not found');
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
  return { handle, tick, noDraft, pendingAllowed, notify, seasonView };
}
