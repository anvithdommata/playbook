import { leagueFormat, formatFromConfig, formatFieldsJson, leagueLimits } from './league-format.mjs';
import { randomUUID } from 'node:crypto';
import { CLAIM, TRADE, next, tradeStatus } from './lifecycles.mjs';

export const slots = {
  QB: ['QB'],
  RB1: ['RB'],
  RB2: ['RB'],
  WR1: ['WR'],
  WR2: ['WR'],
  TE: ['TE'],
  FLEX: ['RB', 'WR', 'TE'],
};
export function createLeagueWorkspace(
  db,
  { index, one, all, run, fail, transaction, audit, noDraft, pendingAllowed, notify },
) {
  const membership = async (league, user) => {
    const leagueRow = await one(
      'SELECT l.*,f.config AS format_config FROM leagues l JOIN members m ON m.league_id=l.id LEFT JOIN league_formats f ON f.league=l.id WHERE l.id=? AND m.user_id=?',
      league,
      user,
    );
    if (!leagueRow) fail(404, 'League not found');
    return leagueRow;
  };
  const manager = (l, user) => {
    if (l.owner_id !== user) fail(403, 'League manager access required');
  };
  const weekNumber = (value) => {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > 18) fail(400, 'Week must be 1–18');
    return n;
  };
  const unlocked = async (league, week) => {
    const w = await one('SELECT locks_at FROM league_locks WHERE league=? AND week=?', league, week);
    if (!w) fail(409, 'Manager must set an explicit week lock before saving lineups');
    if (w.locks_at <= Date.now()) fail(409, 'This week is locked', 'CONFLICT_LOCKED');
  };
  const roster = async (league, owner) =>
    (await all(
      'SELECT player FROM ownership WHERE league_id=? AND user_id=? ORDER BY player',
      league,
      owner,
    )).map((r) => r.player);
  const movable = async (league, players) => {
    if (!players.length) return;
    for (const row of await all(
      'SELECT x.player FROM lineups x JOIN league_locks w ON w.league=x.league AND w.week=x.week WHERE x.league=? AND w.locks_at>?',
      league,
      Date.now(),
    ))
      if (players.includes(row.player))
        fail(409, 'Bench this player in every open week before a drop or trade');
  };
  const playerList = (value, rosterSize) => {
    if (
      !Array.isArray(value) ||
      !value.length ||
      value.length > rosterSize ||
      new Set(value).size !== value.length ||
      value.some((p) => typeof p !== 'string' || !index.has(p))
    )
      fail(400, 'Choose unique supported players');
    return value;
  };
  function parseRecord(json) {
    try {
      const value = JSON.parse(json);
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }
  const validOwner = (value) =>
    typeof value === 'string' && value.trim() && value !== 'league-worker' ? value : null;
  const workspaceFieldsSql = `
        CASE WHEN sc._member THEN (SELECT locks_at FROM league_locks WHERE league=sc.league_id AND week=?) END AS lock,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(mv ORDER BY mv.id DESC) FROM (
            SELECT a.id,a.actor,a.action,a.detail,a.created,
              t.sender,t.recipient,t.give_players,t.take_players
            FROM audit a LEFT JOIN trades t ON a.action='trade.accept'
              AND t.league=a.league AND t.id=CASE WHEN a.detail IS JSON THEN a.detail::jsonb->>'id' END
            WHERE a.league=sc.league_id AND a.action IN ('roster.drop','roster.correction','trade.accept','draft.pick')
            ORDER BY a.id DESC LIMIT 200
          ) mv
        ),'[]'::json) END AS audit_movements,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(wc ORDER BY wc.created DESC) FROM (
            SELECT id,user_id,player,bid,drop_player,created
            FROM claims WHERE league_id=sc.league_id AND status='WON'
            ORDER BY created DESC LIMIT 200
          ) wc
        ),'[]'::json) END AS claim_movements,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(json_build_object('user_id',user_id,'faab',faab) ORDER BY user_id)
          FROM members WHERE league_id=sc.league_id
        ),'[]'::json) END AS members,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(json_build_object('user_id',user_id,'player',player) ORDER BY player)
          FROM ownership WHERE league_id=sc.league_id
        ),'[]'::json) END AS ownership,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(json_build_object('owner',owner,'player',player,'slot',slot)) FROM week_lineups
        ),'[]'::json)::text END AS team_lineups_json,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(json_build_object('player',player,'slot',slot)) FROM week_lineups WHERE owner=sc._uid
        ),'[]'::json)::text END AS lineup_json,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(blocked) FROM blocked_members WHERE league=sc.league_id AND owner=sc._uid
        ),'[]'::json)::text END AS blocked_json,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(json_build_object('week',week,'player',player,'reason',reason,'actor',actor,'created',created,'officialInjuryValidation',false))
          FROM reserve_authorizations WHERE league=sc.league_id AND week=?
        ),'[]'::json)::text END AS reserve_auth_json,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(json_build_object(
            'id',tr.id,'league',tr.league,'sender',tr.sender,'recipient',tr.recipient,
            'give_players',tr.give_players::json,'take_players',tr.take_players::json,
            'status',CASE WHEN tr.status='PENDING' AND tr.expires<=? THEN 'EXPIRED' ELSE tr.status END,
            'expires',tr.expires,'created',tr.created
          ) ORDER BY tr.created DESC) FROM (
            SELECT * FROM trades WHERE league=sc.league_id AND (sender=sc._uid OR recipient=sc._uid)
            ORDER BY created DESC LIMIT 100
          ) tr
        ),'[]'::json)::text END AS trades_json,
        CASE WHEN sc._member THEN coalesce((
          SELECT json_agg(json_build_object('action',act.action,'created',act.created,'reason',act.reason) ORDER BY act.id DESC) FROM (
            SELECT id,action,created,CASE WHEN detail IS JSON THEN detail::jsonb->>'reason' END AS reason
            FROM audit WHERE league=sc.league_id ORDER BY id DESC LIMIT 30
          ) act
        ),'[]'::json)::text END AS activity_json`;
  const workspaceAuthSql = `
    WITH auth AS (
      SELECT u.id,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.hash=? AND s.expires>? AND (s.last_seen IS NULL OR s.last_seen>?)
    ),
    scope AS (
      SELECT a.id AS _uid,a.last_seen AS _last_seen,(m.user_id IS NOT NULL) AS _member,
        l.id AS league_id,l.settings,f.config AS format_config
      FROM auth a
      LEFT JOIN leagues l ON l.id=?
      LEFT JOIN members m ON m.league_id=l.id AND m.user_id=a.id
      LEFT JOIN league_formats f ON f.league=l.id AND m.user_id IS NOT NULL
    ),
    week_lineups AS (
      SELECT owner,player,slot FROM lineups
      WHERE league=(SELECT league_id FROM scope WHERE _member) AND week=?
    )
    SELECT sc._uid,sc._last_seen,sc._member,sc.settings,sc.format_config,
      ${workspaceFieldsSql}
    FROM scope sc`;
  const workspaceMemberSql = `
    WITH scope AS (
      SELECT m.user_id AS _uid,true AS _member,
        l.id AS league_id,l.settings,f.config AS format_config
      FROM leagues l
      JOIN members m ON m.league_id=l.id AND m.user_id=?
      LEFT JOIN league_formats f ON f.league=l.id
      WHERE l.id=?
    ),
    week_lineups AS (
      SELECT owner,player,slot FROM lineups
      WHERE league=(SELECT league_id FROM scope) AND week=?
    )
    SELECT sc._uid,sc._member,sc.settings,sc.format_config,
      ${workspaceFieldsSql}
    FROM scope sc`;
  const messagesAuthSql = `
    WITH auth AS (
      SELECT u.id,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.hash=? AND s.expires>? AND (s.last_seen IS NULL OR s.last_seen>?)
    )
    SELECT a.id AS _uid,a.last_seen AS _last_seen,(mem.user_id IS NOT NULL) AS _member,
      CASE WHEN mem.user_id IS NOT NULL THEN coalesce((
        SELECT json_agg(json_build_object(
          'id',msg.id,'author',msg.author,
          'body',CASE WHEN msg.deleted<>0 THEN '[Message removed]' ELSE msg.body END,
          'created',msg.created,'deleted',msg.deleted,'mine',msg.author=a.id
        ) ORDER BY msg.id ASC) FROM (
          SELECT id,author,body,created,deleted
          FROM league_messages m
          WHERE m.league=l.id AND m.id<?
            AND NOT EXISTS(SELECT 1 FROM blocked_members b WHERE b.league=l.id AND b.owner=a.id AND b.blocked=m.author)
          ORDER BY m.id DESC LIMIT 50
        ) msg
      ),'[]'::json)::text END AS payload
    FROM auth a
    LEFT JOIN leagues l ON l.id=?
    LEFT JOIN members mem ON mem.league_id=l.id AND mem.user_id=a.id`;
  const fastWorkspaceReadRe = /^\/api\/leagues\/([^/]+)\/(workspace|messages)$/;

  async function writeWorkspaceData(league, userId, week, data, send) {
    let draftPicks;
    async function legacyPickOwner(player) {
      if (!player) return null;
      if (!draftPicks) {
        const draft = parseRecord((await one('SELECT state FROM drafts WHERE league=?', league))?.state);
        draftPicks = Array.isArray(draft.picks) ? draft.picks : [];
      }
      const picks = draftPicks.filter(
        (p) => p?.player === player && validOwner(p.owner) && p.automatic !== false,
      );
      const automatic = picks.filter((p) => p.automatic === true);
      const matches = automatic.length ? automatic : picks;
      return matches.length === 1 ? matches[0].owner : null;
    }
    const movements = [];
    for (const row of data.audit_movements) {
      const detail = parseRecord(row.detail);
      const owner = validOwner(detail.owner);
      const player = typeof detail.player === 'string' && detail.player ? detail.player : null;
      const movement = {
        id: 'audit-' + row.id,
        type: row.action,
        owner: row.actor,
        player,
        created: row.created,
      };
      if (row.action === 'draft.pick') {
        const worker = row.actor === 'league-worker';
        movement.automatic = Boolean(detail.automatic || worker);
        movement.owner = owner || (worker ? await legacyPickOwner(player) : row.actor);
        if (!movement.owner) movement.ownerLabel = 'Automatic pick';
      } else if (row.action === 'roster.correction') {
        movement.owner = owner || row.actor;
      }
      if (row.sender)
        Object.assign(movement, {
          sender: row.sender,
          recipient: row.recipient,
          give: JSON.parse(row.give_players),
          take: JSON.parse(row.take_players),
        });
      movements.push(movement);
    }
    for (const c of data.claim_movements)
      movements.push({
        id: 'claim-' + c.id,
        type: 'waiver.award',
        owner: c.user_id,
        player: c.player,
        bid: c.bid,
        dropPlayer: c.drop_player,
        created: c.created,
      });
    movements.sort((a, b) => b.created - a.created);

    const members = data.members.map((m, i) => ({
      id: m.user_id,
      label: `Team ${i + 1}`,
      faab: m.faab,
      roster: [],
    }));
    const byOwner = new Map(members.map((m) => [m.id, m.roster]));
    for (const row of data.ownership) {
      byOwner.get(row.user_id)?.push(row.player);
    }
    const format = formatFromConfig(data.format_config);
    const limits = leagueLimits({ settings: data.settings, format });
    const headJson = JSON.stringify({
      movements: movements.slice(0, 200),
      week,
      limits,
      members,
      roster: byOwner.get(userId),
      lock: data.lock ?? null,
    });
    const fullJson =
      headJson.slice(0, -1) +
      ',' +
      formatFieldsJson(data.format_config, format) +
      ',"teamLineups":' +
      data.team_lineups_json +
      ',"lineup":' +
      data.lineup_json +
      ',"blocked":' +
      data.blocked_json +
      ',"reserveAuthorizations":' +
      data.reserve_auth_json +
      ',"trades":' +
      data.trades_json +
      ',"activity":' +
      data.activity_json +
      ',"catalog":' +
      index.json() +
      '}';
    if (send.raw) send.raw(200, fullJson);
    else send(200, JSON.parse(fullJson));
    return true;
  }

  async function getWorkspace({ league, user, url, send }) {
    const rawWeek = url.searchParams.get('week') || 1;
    const parsedWeek = Number(rawWeek);
    if (!Number.isInteger(parsedWeek) || parsedWeek < 1 || parsedWeek > 18) {
      await membership(league, user.id);
      weekNumber(rawWeek);
    }
    const week = parsedWeek;
    const data = await one(workspaceMemberSql, user.id, league, week, week, week, Date.now());
    if (!data) fail(404, 'League not found');
    return writeWorkspaceData(league, user.id, week, data, send);
  }

  async function listMessages({ league, user, url, send }) {
    const rawBefore = url.searchParams.get('before') || Number.MAX_SAFE_INTEGER;
    const before = Number(rawBefore);
    if (!Number.isSafeInteger(before) || before < 1) {
      await membership(league, user.id);
      fail(400, 'Invalid message cursor');
    }
    const data = await one(
      `SELECT coalesce((
         SELECT json_agg(json_build_object(
           'id',msg.id,'author',msg.author,
           'body',CASE WHEN msg.deleted<>0 THEN '[Message removed]' ELSE msg.body END,
           'created',msg.created,'deleted',msg.deleted,'mine',msg.author=mem.user_id
         ) ORDER BY msg.id ASC) FROM (
           SELECT id,author,body,created,deleted
           FROM league_messages m
           WHERE m.league=l.id AND m.id<?
             AND NOT EXISTS(SELECT 1 FROM blocked_members b WHERE b.league=l.id AND b.owner=? AND b.blocked=m.author)
           ORDER BY m.id DESC LIMIT 50
         ) msg
       ),'[]'::json)::text AS payload
       FROM leagues l JOIN members mem ON mem.league_id=l.id AND mem.user_id=? WHERE l.id=?`,
      before,
      user.id,
      user.id,
      league,
    );
    if (!data) fail(404, 'League not found');
    if (send.raw) send.raw(200, data.payload);
    else send(200, JSON.parse(data.payload));
    return true;
  }

  async function fastRead({ route, url, getSession, send, preview }) {
    const match = fastWorkspaceReadRe.exec(route);
    if (!match) return false;
    const league = match[1],
      action = match[2];
    if (action === 'messages') {
      const before = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
      if (!Number.isSafeInteger(before) || before < 1) return false;
      const s = getSession();
      const row = await one(messagesAuthSql, s.hash, s.now, s.idleCutoff, before, league);
      if (!row) {
        if (!preview) fail(401, 'Sign in to use your account');
        return false;
      }
      await s.touch(row._last_seen);
      if (!row._member) fail(404, 'League not found');
      send.raw(200, row.payload);
      return true;
    }
    const week = Number(url.searchParams.get('week') || 1);
    if (!Number.isInteger(week) || week < 1 || week > 18) return false;
    const s = getSession();
    const row = await one(
      workspaceAuthSql,
      s.hash,
      s.now,
      s.idleCutoff,
      league,
      week,
      week,
      week,
      s.now,
    );
    if (!row) {
      if (!preview) fail(401, 'Sign in to use your account');
      return false;
    }
    await s.touch(row._last_seen);
    if (!row._member) fail(404, 'League not found');
    return writeWorkspaceData(league, row._uid, week, row, send);
  }

  const readActions = new Map([
    ['workspace', getWorkspace],
    ['messages', listMessages],
  ]);

  async function setRosterFormat({ league, leagueRow, user, payload }) {
    manager(leagueRow, user.id);
    if (
      Object.keys(payload).some((k) => !['kicker', 'defense', 'irSlots'].includes(k)) ||
      typeof payload.kicker !== 'boolean' ||
      typeof payload.defense !== 'boolean' ||
      !Number.isInteger(payload.irSlots) ||
      payload.irSlots < 0 ||
      payload.irSlots > 4
    )
      fail(400, 'Provide kicker/defense booleans and irSlots integer 0-4');
    for (const [table, column] of [
      ['ownership', 'league_id'],
      ['claims', 'league_id'],
      ['drafts', 'league'],
      ['seasons', 'league'],
      ['lineups', 'league'],
      ['league_weeks', 'league'],
      ['stat_imports', 'league'],
      ['trades', 'league'],
    ])
      if (await one(`SELECT 1 FROM ${table} WHERE ${column}=?`, league))
        fail(
          409,
          'Configure format before ownership, claims, drafts, seasons, locks, lineups, stats or trades exist',
        );
    await run(
      'INSERT INTO league_formats VALUES(?,?) ON CONFLICT(league) DO UPDATE SET config=excluded.config',
      league,
      JSON.stringify(payload),
    );
    await audit(user.id, 'league.format', { league, ...payload });
  }

  async function authorizeReserve({ league, leagueRow, user, payload, now }) {
    manager(leagueRow, user.id);
    const week = weekNumber(payload.week);
    await unlocked(league, week);
    if (
      !(await leagueFormat(one, league)).config.irSlots ||
      !index.has(payload.player) ||
      !await one('SELECT 1 FROM ownership WHERE league_id=? AND player=?', league, payload.player) ||
      typeof payload.reason !== 'string' ||
      payload.reason.trim().length < 10 ||
      payload.reason.length > 500
    )
      fail(
        400,
        'Require configured IR, an owned player and a 10-500 character manager authorization reason',
      );
    await run(
      'INSERT INTO reserve_authorizations VALUES(?,?,?,?,?,?) ON CONFLICT(league,week,player) DO UPDATE SET reason=excluded.reason,actor=excluded.actor,created=excluded.created',
      league,
      week,
      payload.player,
      payload.reason.trim(),
      user.id,
      now,
    );
    await audit(user.id, 'reserve.manager-authorized', {
      league,
      week,
      player: payload.player,
      reason: payload.reason.trim(),
      officialInjuryValidation: false,
    });
  }

  async function setWeekLock({ league, leagueRow, user, payload, now }) {
    manager(leagueRow, user.id);
    const week = weekNumber(payload.week),
      time = Date.parse(payload.locksAt);
    if (
      typeof payload.locksAt !== 'string' ||
      !/(Z|[+-]\d{2}:\d{2})$/.test(payload.locksAt) ||
      !Number.isFinite(time) ||
      time <= now
    )
      fail(400, 'Choose a future lock time with a timezone');
    if (await one('SELECT 1 FROM league_weeks WHERE league=? AND week=?', league, week))
      fail(409, 'Existing lock times are immutable');
    const shared = await one('SELECT n.locks_at FROM nfl_weeks n JOIN seasons s ON s.year=n.season WHERE s.league=? AND n.week=? AND n.locks_at>s.created', league, week);
    if (shared?.locks_at <= now) fail(409, 'This NFL week has already started', 'CONFLICT_LOCKED');
    await run('INSERT INTO league_weeks VALUES(?,?,?)', league, week, time);
    await audit(user.id, 'lineup.lock-set', { league, week, time });
  }

  async function saveLineup({ league, user, payload }) {
    const week = weekNumber(payload.week);
    const state = await one(
      `SELECT (SELECT locks_at FROM league_locks WHERE league=? AND week=?) AS locks_at,
        (SELECT config FROM league_formats WHERE league=?) AS format_config,
        coalesce((
          SELECT json_agg(json_build_object('player',player,'slot',slot) ORDER BY player)
          FROM lineups WHERE league=? AND owner=? AND week=?
        ),'[]'::json) AS existing,
        coalesce((
          SELECT json_agg(player) FROM ownership WHERE league_id=? AND user_id=?
        ),'[]'::json) AS owned`,
      league,
      week,
      league,
      league,
      user.id,
      week,
      league,
      user.id,
    );
    if (!state?.locks_at) fail(409, 'Manager must set an explicit week lock before saving lineups');
    if (state.locks_at <= Date.now()) fail(409, 'This week is locked', 'CONFLICT_LOCKED');
    if (
      payload.expected !== undefined &&
      JSON.stringify(state.existing) !== JSON.stringify(payload.expected)
    )
      fail(409, 'Lineup changed in another session. Refresh before saving');
    const { slots } = formatFromConfig(state.format_config);
    if (!Array.isArray(payload.lineup) || payload.lineup.length > Object.keys(slots).length)
      fail(400, 'Invalid lineup');
    const owned = new Set(state.owned),
      seenPlayers = new Set(),
      seenSlots = new Set();
    for (const p of payload.lineup) {
      if (
        !p ||
        typeof p.player !== 'string' ||
        typeof p.slot !== 'string' ||
        !owned.has(p.player) ||
        !Object.hasOwn(slots, p.slot) ||
        !slots[p.slot]?.includes(index.position(p.player)) ||
        seenPlayers.has(p.player) ||
        seenSlots.has(p.slot)
      )
        fail(400, 'Lineup contains an unowned player, duplicate or ineligible slot');
      if (
        p.slot.startsWith('IR') &&
        !await one(
          'SELECT 1 FROM reserve_authorizations WHERE league=? AND week=? AND player=?',
          league,
          week,
          p.player,
        )
      )
        fail(
          400,
          'IR requires week-specific manager authorization, not official injury validation',
        );
      seenPlayers.add(p.player);
      seenSlots.add(p.slot);
    }
    await run('DELETE FROM lineups WHERE league=? AND owner=? AND week=?', league, user.id, week);
    if (payload.lineup.length) {
      await run(
        'INSERT INTO lineups(league,owner,week,player,slot) SELECT ?::text,?::text,?::bigint,n.player,n.slot FROM unnest(?::text[],?::text[]) AS n(player,slot)',
        league,
        user.id,
        week,
        payload.lineup.map((p) => p.player),
        payload.lineup.map((p) => p.slot),
      );
    }
    await audit(user.id, 'lineup.save', { league, week });
  }

  async function dropPlayer({ league, user, payload }) {
    if (!(await roster(league, user.id)).includes(payload.player))
      fail(409, 'Player is not on your roster');
    await movable(league, [payload.player]);
    await run(
      'DELETE FROM ownership WHERE league_id=? AND user_id=? AND player=?',
      league,
      user.id,
      payload.player,
    );
    await audit(user.id, 'roster.drop', { league, player: payload.player });
  }

  async function postMessage({ league, user, payload, now }) {
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!text || text.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))
      fail(400, 'Message must contain 1–2000 plain-text characters');
    if (await one('SELECT 1 FROM league_messages WHERE author=? AND created>?', user.id, now - 3000))
      fail(429, 'Wait three seconds between messages');
    await run(
      'INSERT INTO league_messages(league,author,body,created) VALUES(?,?,?,?)',
      league,
      user.id,
      text,
      now,
    );
    await notify(
      (await all(
        'SELECT user_id FROM members WHERE league_id=? AND user_id<>? AND user_id NOT IN (SELECT owner FROM blocked_members WHERE league=? AND blocked=?)',
        league,
        user.id,
        league,
        user.id,
      )).map((m) => m.user_id),
      league,
      'message.new',
      {},
    );
  }

  async function deleteMessage({ league, leagueRow, user, payload }) {
    const message = await one(
      'SELECT * FROM league_messages WHERE id=? AND league=?',
      payload.id,
      league,
    );
    if (!message) fail(404, 'Message not found');
    if (message.author !== user.id && leagueRow.owner_id !== user.id)
      fail(403, 'Only the author or league manager can remove a message');
    await run("UPDATE league_messages SET deleted=1,body='' WHERE id=?", message.id);
    await audit(user.id, 'message.remove', { league, id: message.id });
  }

  async function editClaim({ league, user, payload, now }) {
    const bid = Number(payload.bid),
      balance = (await one(
        'SELECT faab FROM members WHERE league_id=? AND user_id=?',
        league,
        user.id,
      )).faab;
    if (!Number.isInteger(bid) || bid < 0 || bid > balance)
      fail(400, 'Bid must be within your remaining budget');
    const prior = await one(
      'SELECT status,drop_player,priority FROM claims WHERE id=? AND league_id=? AND user_id=?',
      payload.id,
      league,
      user.id,
    );
    if (!prior) fail(409, 'Pending claim not found');
    next(CLAIM, prior.status, 'edit', 'Pending claim not found');
    const drop =
        payload.drop_player === undefined ? prior.drop_player : payload.drop_player || null,
      priority = payload.priority === undefined ? prior.priority : Number(payload.priority);
    if (!Number.isInteger(priority) || priority < 0 || priority > 1000)
      fail(400, 'Priority must be 0–1000');
    if (drop) {
      if (!(await roster(league, user.id)).includes(drop)) fail(409, 'Contingent drop must be owned');
      await movable(league, [drop]);
    }
    await run(
      'UPDATE claims SET bid=?,created=?,drop_player=?,priority=? WHERE id=?',
      bid,
      now,
      drop,
      priority,
      payload.id,
    );
    await audit(user.id, 'waiver.edit', { league });
  }

  async function cancelClaim({ league, user, payload }) {
    const claim = await one(
      'SELECT id,status FROM claims WHERE id=? AND league_id=? AND user_id=?',
      payload.id,
      league,
      user.id,
    );
    if (!claim) fail(409, 'Pending claim not found');
    await run(
      'UPDATE claims SET status=? WHERE id=?',
      next(CLAIM, claim.status, 'cancel', 'Pending claim not found'),
      claim.id,
    );
    await audit(user.id, 'waiver.cancel', { league });
  }

  async function proposeTrade({ league, user, limits, payload, now }) {
    if (
      typeof payload.recipient !== 'string' ||
      payload.recipient.length > 80 ||
      payload.recipient === user.id ||
      !await one('SELECT 1 FROM members WHERE league_id=? AND user_id=?', league, payload.recipient)
    )
      fail(400, 'Choose another league member');
    const give = playerList(payload.give, limits.rosterSize),
      take = playerList(payload.take, limits.rosterSize),
      mine = await roster(league, user.id),
      theirs = await roster(league, payload.recipient);
    if (
      give.some((p) => !mine.includes(p)) ||
      take.some((p) => !theirs.includes(p))
    )
      fail(409, 'Trade ownership changed');
    await movable(league, [...give, ...take]);
    if (
      (await one(
        "SELECT count(*) n FROM trades WHERE league=? AND sender=? AND status='PENDING' AND expires>?",
        league,
        user.id,
        now,
      )).n >= 20
    )
      fail(409, 'Resolve existing offers first');
    await run(
      'INSERT INTO trades VALUES(?,?,?,?,?,?,?,?,?)',
      randomUUID(),
      league,
      user.id,
      payload.recipient,
      JSON.stringify(give),
      JSON.stringify(take),
      'PENDING',
      now + 48 * 3600000,
      now,
    );
    await audit(user.id, 'trade.offer', { league });
    await notify([payload.recipient], league, 'trade.offer', {});
  }

  async function actOnTrade({ league, user, limits, payload, now }) {
    const trade = await one('SELECT * FROM trades WHERE id=? AND league=?', payload.id, league);
    if (!trade || tradeStatus(trade, now) !== 'PENDING') fail(409, 'Offer is no longer pending');
    if (payload.action === 'cancel') {
      if (trade.sender !== user.id) fail(403, 'Only the sender can cancel');
    } else if (['accept', 'reject'].includes(payload.action)) {
      if (trade.recipient !== user.id) fail(403, 'Only the recipient can respond');
    } else fail(400, 'Choose accept, reject or cancel');
    if (payload.action === 'accept') {
      const give = JSON.parse(trade.give_players),
        take = JSON.parse(trade.take_players),
        a = await roster(league, trade.sender),
        c = await roster(league, trade.recipient);
      if (
        give.some((p) => !a.includes(p)) ||
        take.some((p) => !c.includes(p)) ||
        a.length - give.length + take.length > limits.rosterSize ||
        c.length - take.length + give.length > limits.rosterSize
      )
        fail(409, 'Ownership or roster limits changed');
      await movable(league, [...give, ...take]);
      for (const p of give)
        await run(
          'UPDATE ownership SET user_id=? WHERE league_id=? AND player=?',
          trade.recipient,
          league,
          p,
        );
      for (const p of take)
        await run(
          'UPDATE ownership SET user_id=? WHERE league_id=? AND player=?',
          trade.sender,
          league,
          p,
        );
    }
    await run('UPDATE trades SET status=? WHERE id=?', next(TRADE, 'PENDING', payload.action), trade.id);
    await audit(user.id, 'trade.' + payload.action, { league, id: trade.id });
    await notify(
      [trade.sender, trade.recipient].filter((id) => id !== user.id),
      league,
      'trade.' + payload.action,
      { id: trade.id },
    );
  }

  const writeActions = new Map([
    ['roster-format', setRosterFormat],
    ['reserve-authorize', authorizeReserve],
    ['week-lock', setWeekLock],
    ['lineup', saveLineup],
    ['drop', dropPlayer],
    ['messages', postMessage],
    ['message-delete', deleteMessage],
    ['claim-edit', editClaim],
    ['claim-cancel', cancelClaim],
    ['trades', proposeTrade],
    ['trade-action', actOnTrade],
  ]);

  const handle = async ({ route, method, user, body, url, send }) => {
    if (route === '/api/watchlist') {
      if (method === 'GET')
        return (
          send(
            200,
            (await all('SELECT player FROM watchlists WHERE owner=? ORDER BY player', user.id)).map(
              (r) => r.player,
            ),
          ),
          true
        );
      if (method !== 'POST') fail(405, 'Method not allowed');
      const payload = await body();
      if (!payload || typeof payload !== 'object' || Array.isArray(payload))
        fail(400, 'JSON object required');
      if (
        typeof payload.player !== 'string' ||
        !index.has(payload.player) ||
        typeof payload.saved !== 'boolean'
      )
        fail(400, 'Choose a player and saved state');
      if (payload.saved)
        await run('INSERT INTO watchlists VALUES(?,?) ON CONFLICT DO NOTHING', user.id, payload.player);
      else await run('DELETE FROM watchlists WHERE owner=? AND player=?', user.id, payload.player);
      send(200, { ok: true });
      return true;
    }
    const match =
      /^\/api\/leagues\/([^/]+)\/(workspace|lineup|week-lock|drop|messages|player-comments|message-delete|trades|trade-action|claim-cancel|claim-edit|roster-format|reserve-authorize)$/.exec(
        route,
      );
    if (!match) return false;
    const league = match[1],
      action = match[2];
    const read = readActions.get(action);
    if (method === 'GET' && read) return read({ league, user, url, send });
    const leagueRow = await membership(league, user.id);
    const format = formatFromConfig(leagueRow.format_config);
    const limits = leagueLimits({ ...leagueRow, format });
    if (action === 'player-comments') {
      const payload = method === 'POST' ? await body() : null,
        player = String(payload?.player || url.searchParams.get('player') || '');
      if (!index.has(player)) fail(400, 'Choose a supported player');
      if (method === 'POST') {
        const text = String(payload?.body || '').trim();
        if (!text || text.length > 1000) fail(400, 'Use 1-1000 characters');
        await run(
          'INSERT INTO player_comments(league,player,author,body,created) VALUES(?,?,?,?,?)',
          league,
          player,
          user.id,
          text,
          Date.now(),
        );
        send(201, { ok: true });
        return true;
      }
      if (method !== 'GET') fail(405, 'Method not allowed');
      send(
        200,
        (await all(
          'SELECT author,body,created FROM player_comments WHERE league=? AND player=? ORDER BY id DESC LIMIT 50',
          league,
          player,
        )).map((r) => ({ ...r, author: r.author === user.id ? 'You' : 'League member' })),
      );
      return true;
    }
    if (method !== 'POST') fail(405, 'Method not allowed');
    const payload = await body(),
      now = Date.now();
    if (!payload || typeof payload !== 'object' || Array.isArray(payload))
      fail(400, 'JSON object required');
    if (
      ['message-delete'].includes(action) &&
      (!['number', 'string'].includes(typeof payload.id) ||
        !Number.isSafeInteger(Number(payload.id)) ||
        Number(payload.id) < 1)
    )
      fail(400, 'Invalid message ID');
    if (
      ['trade-action', 'claim-cancel', 'claim-edit'].includes(action) &&
      (typeof payload.id !== 'string' || payload.id.length > 80)
    )
      fail(400, 'Invalid record ID');
    await transaction(async () => {
      if (
        [
          'roster-format',
          'reserve-authorize',
          'lineup',
          'week-lock',
          'drop',
          'trades',
          'trade-action',
        ].includes(action)
      )
        await noDraft(league);
      if (['claim-edit', 'claim-cancel'].includes(action)) await pendingAllowed(league);
      await writeActions.get(action)?.({ league, leagueRow, user, format, limits, payload, now });
    }, 'league:' + league);
    send(200, { ok: true });
    return true;
  };
  handle.fastRead = fastRead;
  return handle;
}
