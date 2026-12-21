import { leagueFormat, leagueLimits } from './league-format.mjs';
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
  const membership = (league, user) => {
    const leagueRow = one('SELECT * FROM leagues WHERE id=?', league);
    if (!leagueRow || !one('SELECT 1 FROM members WHERE league_id=? AND user_id=?', league, user))
      fail(404, 'League not found');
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
  const unlocked = (league, week) => {
    const w = one('SELECT locks_at FROM league_weeks WHERE league=? AND week=?', league, week);
    if (!w) fail(409, 'Manager must set an explicit week lock before saving lineups');
    if (w.locks_at <= Date.now()) fail(409, 'This week is locked', 'CONFLICT_LOCKED');
  };
  const roster = (league, owner) =>
    all(
      'SELECT player FROM ownership WHERE league_id=? AND user_id=? ORDER BY player',
      league,
      owner,
    ).map((r) => r.player);
  const movable = (league, players) => {
    if (!players.length) return;
    for (const row of all(
      'SELECT x.player FROM lineups x JOIN league_weeks w ON w.league=x.league AND w.week=x.week WHERE x.league=? AND w.locks_at>?',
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
  function getWorkspace({ league, user, format, limits, url, send }) {
    const week = weekNumber(url.searchParams.get('week') || 1);
    let draftPicks;
    function legacyPickOwner(player) {
      if (!player) return null;
      if (!draftPicks) {
        const draft = parseRecord(one('SELECT state FROM drafts WHERE league=?', league)?.state);
        draftPicks = Array.isArray(draft.picks) ? draft.picks : [];
      }
      const picks = draftPicks.filter(
        (p) => p?.player === player && validOwner(p.owner) && p.automatic !== false,
      );
      const automatic = picks.filter((p) => p.automatic === true);
      const matches = automatic.length ? automatic : picks;
      return matches.length === 1 ? matches[0].owner : null;
    }
    const movements = all(
      `SELECT a.id,a.actor,a.action,a.detail,a.created,
     t.sender,t.recipient,t.give_players,t.take_players
    FROM audit a LEFT JOIN trades t ON a.action='trade.accept'
     AND t.league=a.league AND t.id=CASE WHEN json_valid(a.detail) THEN json_extract(a.detail,'$.id') END
    WHERE a.league=? AND a.action IN ('roster.drop','roster.correction','trade.accept','draft.pick')
    ORDER BY a.id DESC LIMIT 200`,
      league,
    ).map((row) => {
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
        movement.owner = owner || (worker ? legacyPickOwner(player) : row.actor);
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
      return movement;
    });
    for (const c of all(
      "SELECT id,user_id,player,bid,drop_player,created FROM claims WHERE league_id=? AND status='WON' ORDER BY created DESC LIMIT 200",
      league,
    ))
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

    const members = all(
      'SELECT user_id,faab FROM members WHERE league_id=? ORDER BY user_id',
      league,
    ).map((m, i) => ({ id: m.user_id, label: `Team ${i + 1}`, faab: m.faab, roster: [] }));
    const byOwner = new Map(members.map((m) => [m.id, m.roster]));
    for (const row of all(
      'SELECT user_id,player FROM ownership WHERE league_id=? ORDER BY player',
      league,
    )) {
      byOwner.get(row.user_id)?.push(row.player);
    }
    send(200, {
      movements: movements.slice(0, 200),
      teamLineups: all(
        'SELECT owner,player,slot FROM lineups WHERE league=? AND week=?',
        league,
        week,
      ),
      blocked: all(
        'SELECT blocked FROM blocked_members WHERE league=? AND owner=?',
        league,
        user.id,
      ).map((r) => r.blocked),
      week,
      ...format,
      limits,
      reserveAuthorizations: all(
        'SELECT week,player,reason,actor,created FROM reserve_authorizations WHERE league=? AND week=?',
        league,
        week,
      ).map((r) => ({ ...r, officialInjuryValidation: false })),
      catalog: index.all(),
      members,
      roster: byOwner.get(user.id),
      lineup: all(
        'SELECT player,slot FROM lineups WHERE league=? AND owner=? AND week=?',
        league,
        user.id,
        week,
      ),
      lock:
        one('SELECT locks_at FROM league_weeks WHERE league=? AND week=?', league, week)
          ?.locks_at ?? null,
      trades: all(
        'SELECT * FROM trades WHERE league=? AND (sender=? OR recipient=?) ORDER BY created DESC LIMIT 100',
        league,
        user.id,
        user.id,
      ).map((t) => ({
        ...t,
        give_players: JSON.parse(t.give_players),
        take_players: JSON.parse(t.take_players),
        status: tradeStatus(t),
      })),
      activity: all(
        "SELECT action,created,CASE WHEN json_valid(detail) THEN json_extract(detail,'$.reason') END AS reason FROM audit WHERE league=? ORDER BY id DESC LIMIT 30",
        league,
      ),
    });
    return true;
  }

  function listMessages({ league, user, url, send }) {
    const before = Number(url.searchParams.get('before') || Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(before) || before < 1) fail(400, 'Invalid message cursor');
    const rows = all(
      'SELECT id,author,body,created,deleted FROM league_messages WHERE league=? AND id<? AND author NOT IN (SELECT blocked FROM blocked_members WHERE league=? AND owner=?) ORDER BY id DESC LIMIT 50',
      league,
      before,
      league,
      user.id,
    ).reverse();
    send(
      200,
      rows.map((r) => ({
        ...r,
        body: r.deleted ? '[Message removed]' : r.body,
        mine: r.author === user.id,
      })),
    );
    return true;
  }

  const readActions = new Map([
    ['workspace', getWorkspace],
    ['messages', listMessages],
  ]);

  function setRosterFormat({ league, leagueRow, user, payload }) {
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
      if (one(`SELECT 1 FROM ${table} WHERE ${column}=?`, league))
        fail(
          409,
          'Configure format before ownership, claims, drafts, seasons, locks, lineups, stats or trades exist',
        );
    run(
      'INSERT INTO league_formats VALUES(?,?) ON CONFLICT(league) DO UPDATE SET config=excluded.config',
      league,
      JSON.stringify(payload),
    );
    audit(user.id, 'league.format', { league, ...payload });
  }

  function authorizeReserve({ league, leagueRow, user, payload, now }) {
    manager(leagueRow, user.id);
    const week = weekNumber(payload.week);
    unlocked(league, week);
    if (
      !leagueFormat(one, league).config.irSlots ||
      !index.has(payload.player) ||
      !one('SELECT 1 FROM ownership WHERE league_id=? AND player=?', league, payload.player) ||
      typeof payload.reason !== 'string' ||
      payload.reason.trim().length < 10 ||
      payload.reason.length > 500
    )
      fail(
        400,
        'Require configured IR, an owned player and a 10-500 character manager authorization reason',
      );
    run(
      'INSERT INTO reserve_authorizations VALUES(?,?,?,?,?,?) ON CONFLICT(league,week,player) DO UPDATE SET reason=excluded.reason,actor=excluded.actor,created=excluded.created',
      league,
      week,
      payload.player,
      payload.reason.trim(),
      user.id,
      now,
    );
    audit(user.id, 'reserve.manager-authorized', {
      league,
      week,
      player: payload.player,
      reason: payload.reason.trim(),
      officialInjuryValidation: false,
    });
  }

  function setWeekLock({ league, leagueRow, user, payload, now }) {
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
    if (one('SELECT 1 FROM league_weeks WHERE league=? AND week=?', league, week))
      fail(409, 'Existing lock times are immutable');
    run('INSERT INTO league_weeks VALUES(?,?,?)', league, week, time);
    audit(user.id, 'lineup.lock-set', { league, week, time });
  }

  function saveLineup({ league, user, payload }) {
    const week = weekNumber(payload.week);
    unlocked(league, week);
    const existing = all(
      'SELECT player,slot FROM lineups WHERE league=? AND owner=? AND week=? ORDER BY player',
      league,
      user.id,
      week,
    );
    if (
      payload.expected !== undefined &&
      JSON.stringify(existing) !== JSON.stringify(payload.expected)
    )
      fail(409, 'Lineup changed in another session. Refresh before saving');
    const { slots } = leagueFormat(one, league);
    if (!Array.isArray(payload.lineup) || payload.lineup.length > Object.keys(slots).length)
      fail(400, 'Invalid lineup');
    const owned = roster(league, user.id),
      seenPlayers = new Set(),
      seenSlots = new Set();
    for (const p of payload.lineup) {
      if (
        !p ||
        typeof p.player !== 'string' ||
        typeof p.slot !== 'string' ||
        !owned.includes(p.player) ||
        !Object.hasOwn(slots, p.slot) ||
        !slots[p.slot]?.includes(index.position(p.player)) ||
        seenPlayers.has(p.player) ||
        seenSlots.has(p.slot)
      )
        fail(400, 'Lineup contains an unowned player, duplicate or ineligible slot');
      if (
        p.slot.startsWith('IR') &&
        !one(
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
    run('DELETE FROM lineups WHERE league=? AND owner=? AND week=?', league, user.id, week);
    for (const p of payload.lineup)
      run('INSERT INTO lineups VALUES(?,?,?,?,?)', league, user.id, week, p.player, p.slot);
    audit(user.id, 'lineup.save', { league, week });
  }

  function dropPlayer({ league, user, payload }) {
    if (!roster(league, user.id).includes(payload.player))
      fail(409, 'Player is not on your roster');
    movable(league, [payload.player]);
    run(
      'DELETE FROM ownership WHERE league_id=? AND user_id=? AND player=?',
      league,
      user.id,
      payload.player,
    );
    audit(user.id, 'roster.drop', { league, player: payload.player });
  }

  function postMessage({ league, user, payload, now }) {
    const text = typeof payload.text === 'string' ? payload.text.trim() : '';
    if (!text || text.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text))
      fail(400, 'Message must contain 1–2000 plain-text characters');
    if (one('SELECT 1 FROM league_messages WHERE author=? AND created>?', user.id, now - 3000))
      fail(429, 'Wait three seconds between messages');
    run(
      'INSERT INTO league_messages(league,author,body,created) VALUES(?,?,?,?)',
      league,
      user.id,
      text,
      now,
    );
    notify(
      all(
        'SELECT user_id FROM members WHERE league_id=? AND user_id<>? AND user_id NOT IN (SELECT owner FROM blocked_members WHERE league=? AND blocked=?)',
        league,
        user.id,
        league,
        user.id,
      ).map((m) => m.user_id),
      league,
      'message.new',
      {},
    );
  }

  function deleteMessage({ league, leagueRow, user, payload }) {
    const message = one(
      'SELECT * FROM league_messages WHERE id=? AND league=?',
      payload.id,
      league,
    );
    if (!message) fail(404, 'Message not found');
    if (message.author !== user.id && leagueRow.owner_id !== user.id)
      fail(403, 'Only the author or league manager can remove a message');
    run("UPDATE league_messages SET deleted=1,body='' WHERE id=?", message.id);
    audit(user.id, 'message.remove', { league, id: message.id });
  }

  function editClaim({ league, user, payload, now }) {
    const bid = Number(payload.bid),
      balance = one(
        'SELECT faab FROM members WHERE league_id=? AND user_id=?',
        league,
        user.id,
      ).faab;
    if (!Number.isInteger(bid) || bid < 0 || bid > balance)
      fail(400, 'Bid must be within your remaining budget');
    const prior = one(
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
      if (!roster(league, user.id).includes(drop)) fail(409, 'Contingent drop must be owned');
      movable(league, [drop]);
    }
    run(
      'UPDATE claims SET bid=?,created=?,drop_player=?,priority=? WHERE id=?',
      bid,
      now,
      drop,
      priority,
      payload.id,
    );
    audit(user.id, 'waiver.edit', { league });
  }

  function cancelClaim({ league, user, payload }) {
    const claim = one(
      'SELECT id,status FROM claims WHERE id=? AND league_id=? AND user_id=?',
      payload.id,
      league,
      user.id,
    );
    if (!claim) fail(409, 'Pending claim not found');
    run(
      'UPDATE claims SET status=? WHERE id=?',
      next(CLAIM, claim.status, 'cancel', 'Pending claim not found'),
      claim.id,
    );
    audit(user.id, 'waiver.cancel', { league });
  }

  function proposeTrade({ league, user, limits, payload, now }) {
    if (
      typeof payload.recipient !== 'string' ||
      payload.recipient.length > 80 ||
      payload.recipient === user.id ||
      !one('SELECT 1 FROM members WHERE league_id=? AND user_id=?', league, payload.recipient)
    )
      fail(400, 'Choose another league member');
    const give = playerList(payload.give, limits.rosterSize),
      take = playerList(payload.take, limits.rosterSize);
    if (
      give.some((p) => !roster(league, user.id).includes(p)) ||
      take.some((p) => !roster(league, payload.recipient).includes(p))
    )
      fail(409, 'Trade ownership changed');
    movable(league, [...give, ...take]);
    if (
      one(
        "SELECT count(*) n FROM trades WHERE league=? AND sender=? AND status='PENDING' AND expires>?",
        league,
        user.id,
        now,
      ).n >= 20
    )
      fail(409, 'Resolve existing offers first');
    run(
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
    audit(user.id, 'trade.offer', { league });
    notify([payload.recipient], league, 'trade.offer', {});
  }

  function actOnTrade({ league, user, limits, payload, now }) {
    const trade = one('SELECT * FROM trades WHERE id=? AND league=?', payload.id, league);
    if (!trade || tradeStatus(trade, now) !== 'PENDING') fail(409, 'Offer is no longer pending');
    if (payload.action === 'cancel') {
      if (trade.sender !== user.id) fail(403, 'Only the sender can cancel');
    } else if (['accept', 'reject'].includes(payload.action)) {
      if (trade.recipient !== user.id) fail(403, 'Only the recipient can respond');
    } else fail(400, 'Choose accept, reject or cancel');
    if (payload.action === 'accept') {
      const give = JSON.parse(trade.give_players),
        take = JSON.parse(trade.take_players),
        a = roster(league, trade.sender),
        c = roster(league, trade.recipient);
      if (
        give.some((p) => !a.includes(p)) ||
        take.some((p) => !c.includes(p)) ||
        a.length - give.length + take.length > limits.rosterSize ||
        c.length - take.length + give.length > limits.rosterSize
      )
        fail(409, 'Ownership or roster limits changed');
      movable(league, [...give, ...take]);
      for (const p of give)
        run(
          'UPDATE ownership SET user_id=? WHERE league_id=? AND player=?',
          trade.recipient,
          league,
          p,
        );
      for (const p of take)
        run(
          'UPDATE ownership SET user_id=? WHERE league_id=? AND player=?',
          trade.sender,
          league,
          p,
        );
    }
    run('UPDATE trades SET status=? WHERE id=?', next(TRADE, 'PENDING', payload.action), trade.id);
    audit(user.id, 'trade.' + payload.action, { league, id: trade.id });
    notify(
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

  return async ({ route, method, user, body, url, send }) => {
    if (route === '/api/watchlist') {
      if (method === 'GET')
        return (
          send(
            200,
            all('SELECT player FROM watchlists WHERE owner=? ORDER BY player', user.id).map(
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
        run('INSERT OR IGNORE INTO watchlists VALUES(?,?)', user.id, payload.player);
      else run('DELETE FROM watchlists WHERE owner=? AND player=?', user.id, payload.player);
      send(200, { ok: true });
      return true;
    }
    const match =
      /^\/api\/leagues\/([^/]+)\/(workspace|lineup|week-lock|drop|messages|player-comments|message-delete|trades|trade-action|claim-cancel|claim-edit|roster-format|reserve-authorize)$/.exec(
        route,
      );
    if (!match) return false;
    const league = match[1],
      action = match[2],
      leagueRow = membership(league, user.id);
    const format = leagueFormat(one, league);
    const limits = leagueLimits({ ...leagueRow, format });
    if (action === 'player-comments') {
      const payload = method === 'POST' ? await body() : null,
        player = String(payload?.player || url.searchParams.get('player') || '');
      if (!index.has(player)) fail(400, 'Choose a supported player');
      if (method === 'POST') {
        const text = String(payload?.body || '').trim();
        if (!text || text.length > 1000) fail(400, 'Use 1-1000 characters');
        run(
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
        all(
          'SELECT author,body,created FROM player_comments WHERE league=? AND player=? ORDER BY id DESC LIMIT 50',
          league,
          player,
        ).map((r) => ({ ...r, author: r.author === user.id ? 'You' : 'League member' })),
      );
      return true;
    }
    const read = readActions.get(action);
    if (method === 'GET' && read)
      return read({ league, user, format, limits, url, send, leagueRow });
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
    transaction(() => {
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
        noDraft(league);
      if (['claim-edit', 'claim-cancel'].includes(action)) pendingAllowed(league);
      writeActions.get(action)?.({ league, leagueRow, user, format, limits, payload, now });
    });
    send(200, { ok: true });
    return true;
  };
}
