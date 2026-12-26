import { dataPath } from './data-path.mjs';
import { startAssistantTrace } from './assistant-tracing.mjs';
import { assistantTools, comparisonCard } from './assistant-tools.mjs';
import { SYSTEM, PROMPT_VERSION, CLASSIFY_NOTE } from './assistant-system.mjs';
import { CAPABILITIES, calculateTrade } from './assistant-policy.mjs';
import { readQuestion } from './assistant-language.mjs';
import { planActions } from './assistant-actions.mjs';
import { CLI_PROVIDERS, validateCli } from './assistant-cli-providers.mjs';
import { getTrending } from './trending.mjs';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';

// Keep automatic full-payload tracing off. Explicit redacted diagnostics are opt-in.
process.env.LANGSMITH_TRACING = 'false';
process.env.LANGCHAIN_TRACING_V2 = 'false';
export async function readLocalEnv() {
  try {
    return parseEnv(await readFile('.env.local', 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return {};
  }
}
export async function assistantConfig() {
  const local = await readLocalEnv();
  const value = (name) => process.env[name] || local[name];
  const integer = (name, fallback, max, min = 1) => {
    const raw = value(name),
      n = raw ? Number(raw) : fallback;
    if (!Number.isInteger(n) || n < min || n > max)
      throw Object.assign(new Error('Invalid assistant limit: ' + name), { status: 503 });
    return n;
  };
  return {
    tracingEnabled: value('PLAYBOOK_LANGSMITH_TRACING') === 'true',
    tracingProject: value('PLAYBOOK_LANGSMITH_PROJECT') || 'Playbook Assistant',
    cliMaxConcurrent: integer('PLAYBOOK_ASSISTANT_CLI_CONCURRENT_LIMIT', 8, 32),
  };
}

export function assistantProviderError(error, label = 'Assistant') {
  const code = Number(error?.statusCode || error?.status || error?.response?.status);
  let status = 502,
    message = `${label} could not complete the request. Check the connection and try again.`;
  if (code === 503 || code === 529) {
    status = 503;
    message = `${label} is temporarily busy. Try again shortly. Your model has not been changed.`;
  } else if (code === 429) {
    status = 429;
    message = `${label} reached its usage quota. Try again later.`;
  } else if (code === 401 || code === 403) {
    status = 503;
    message = `${label} rejected your credentials. Sign in again.`;
  } else if (code === 404 || code === 400) {
    status = 503;
    message = `${label} doesn't recognise the selected model. Choose another model in Account.`;
  } else if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
    status = 504;
    message = `${label} did not respond within 45 seconds. You can retry manually; no automatic retry or model switch was made.`;
  }
  return Object.assign(new Error(message), { status, safe: true });
}

/** The model is asked for JSON; a plain-text reply is still accepted as the answer. */
export function parseReply(text) {
  const raw = String(text || '').trim();
  const body = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const start = body.indexOf('{'),
    end = body.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try {
      const o = JSON.parse(body.slice(start, end + 1));
      if (
        o &&
        typeof o === 'object' &&
        (typeof o.answer === 'string' || typeof o.clarify === 'string' || o.offTopic === true)
      )
        return {
          answer: typeof o.answer === 'string' ? o.answer.trim() : '',
          actions: Array.isArray(o.actions) ? o.actions.slice(0, 3) : [],
          clarify: typeof o.clarify === 'string' && o.clarify.trim() ? o.clarify.trim() : null,
          offTopic: o.offTopic === true,
        };
    } catch {}
  }
  return { answer: raw, actions: [], clarify: null, offTopic: false };
}

// Season-to-date per-game rates from Sleeper weekly stats (via player research). Only completed
// games with a recorded line count; a rate with no denominator stays null, never zero.
export function summarizeResearch(pack) {
  const p = pack?.player;
  if (!p) return null;
  const games = (pack.history || []).filter(
    (h) => h.completed !== false && h.stats && Number.isFinite(h.points),
  );
  const g = games.length,
    sum = (k) => games.reduce((s, h) => s + (Number.isFinite(h.stats[k]) ? h.stats[k] : 0), 0),
    has = (k) => games.some((h) => Number.isFinite(h.stats[k]));
  const r = (v, d = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null),
    per = (k) => (g && has(k) ? r(sum(k) / g) : null),
    ratio = (a, b, d = 1) => (has(a) && has(b) && sum(b) > 0 ? r(sum(a) / sum(b), d) : null);
  const ppr = games.map((h) => h.points),
    last3 = ppr.slice(-3);
  const out = {
    name: p.name,
    pos: p.pos,
    team: p.team,
    season: pack.season,
    gamesWithStats: g,
    pprPerGame: g ? r(ppr.reduce((a, b) => a + b, 0) / g) : null,
    last3PprPerGame: last3.length ? r(last3.reduce((a, b) => a + b, 0) / last3.length) : null,
    bestGame: g ? r(Math.max(...ppr)) : null,
    worstGame: g ? r(Math.min(...ppr)) : null,
    positionRank: pack.metrics?.positionRank ?? null,
    carriesPerGame: per('rushAttempts'),
    rushYardsPerGame: per('rushYards'),
    yardsPerCarry: ratio('rushYards', 'rushAttempts'),
    targetsPerGame: per('targets'),
    receptionsPerGame: per('receptions'),
    catchRate:
      has('receptions') && has('targets') && sum('targets') > 0
        ? r((sum('receptions') / sum('targets')) * 100, 0)
        : null,
    receivingYardsPerGame: per('receiveYards'),
    yardsPerTarget: ratio('receiveYards', 'targets'),
    touchesPerGame:
      g && (has('rushAttempts') || has('receptions'))
        ? r((sum('rushAttempts') + sum('receptions')) / g)
        : null,
    totalTouchdowns: g ? sum('rushTD') + sum('receiveTD') + sum('passTD') : null,
    offensiveSnapsPerGame: per('offensiveSnaps'),
    pprPerSnap: ratio('pts_ppr', 'offensiveSnaps', 2),
    weekly: games.map((h) => ({ week: h.week, points: r(h.points), kickoff: h.kickoff || null })),
    injury: p.injury || null,
    bye: p.bye ?? null,
    source: 'Sleeper weekly stats via Playbook player research',
    asOf: pack.asOf || null,
  };
  out.pprPerSnap =
    has('offensiveSnaps') && sum('offensiveSnaps') > 0
      ? r(ppr.reduce((a, b) => a + b, 0) / sum('offensiveSnaps'), 2)
      : null;
  if (has('passAttempts') && sum('passAttempts') > 0)
    Object.assign(out, {
      passYardsPerGame: per('passYards'),
      passTouchdowns: sum('passTD'),
      interceptions: sum('interceptions'),
      completionPct:
        ratio('passCompletions', 'passAttempts', 3) !== null
          ? r((sum('passCompletions') / sum('passAttempts')) * 100, 1)
          : null,
      yardsPerAttempt: ratio('passYards', 'passAttempts'),
    });
  return out;
}
// Radar: each metric scaled 0–100 against the best value among the players shown, so different
// units share one shape. Metrics missing for any player are left off and listed.
function radarChart(list) {
  const defs = [
    ['pprPerGame', 'PPR/gm'],
    ['last3PprPerGame', 'Last 3'],
    ['touchesPerGame', 'Touches'],
    ['targetsPerGame', 'Targets'],
    ['catchRate', 'Catch %'],
    ['yardsPerCarry', 'Yds/carry'],
    ['yardsPerTarget', 'Yds/tgt'],
    ['totalTouchdowns', 'TDs'],
  ];
  const usable = defs.filter(([k]) => list.every((p) => Number.isFinite(p[k])));
  const metrics = usable
    .filter(([k]) => list.some((p) => p[k] > 0))
    .map(([key, label]) => ({ key, label }));
  if (metrics.length < 3) return null;
  const max = Object.fromEntries(
    metrics.map((m) => [m.key, Math.max(...list.map((p) => p[m.key]))]),
  );
  return {
    type: 'radar',
    title: `${list.map((p) => shortName(p.name)).join(' vs ')} · stat profile`,
    values: {
      metrics,
      series: list.map((p) => ({
        label: p.name,
        values: Object.fromEntries(
          metrics.map((m) => [
            m.key,
            max[m.key] > 0 ? Math.round((p[m.key] / max[m.key]) * 100) : 0,
          ]),
        ),
        raw: Object.fromEntries(
          metrics.map((m) => [m.key, String(p[m.key]) + (m.key === 'catchRate' ? '%' : '')]),
        ),
      })),
      context:
        'Each spoke is scaled to the best value shown (100 = best). Sleeper weekly stats, completed games only.',
    },
    missing: defs.filter((d) => !usable.includes(d)).map(([, l]) => l),
  };
}
// Weekly PPR line for two players over the weeks both played.
function weeklyChart(a, b) {
  const bw = new Map((b.weekly || []).map((w) => [w.week, w]));
  const points = (a.weekly || [])
    .filter(
      (w) => bw.has(w.week) && Number.isFinite(w.points) && Number.isFinite(bw.get(w.week).points),
    )
    .map((w) => ({
      label: 'Wk ' + w.week,
      date: a.season
        ? new Date(Date.UTC(a.season, 8, 1 + 7 * (w.week - 1))).toISOString()
        : undefined,
      model: w.points,
      baseline: bw.get(w.week).points,
    }));
  return points.length >= 2
    ? {
        type: 'line',
        title: 'PPR by week',
        points,
        labels: {
          model: a.name,
          baseline: b.name,
          context: 'Full-PPR points per game, weeks both players played · Sleeper weekly stats',
        },
        missing: [],
      }
    : null;
}
// Head-to-head chart of rates on a similar scale (yards would dwarf everything else).
function statsChart(a, b) {
  // Short axis labels: the assistant drawer is narrow and long labels overlap. The title says "per game".
  const rows = [
    ['PPR/gm', 'pprPerGame'],
    ['Last 3', 'last3PprPerGame'],
    ['Touches', 'touchesPerGame'],
    ['Targets', 'targetsPerGame'],
    ['TDs', 'totalTouchdowns'],
  ];
  const points = rows
    .filter(([, k]) => Number.isFinite(a[k]) && Number.isFinite(b[k]))
    .map(([label, k]) => ({ label, model: a[k], baseline: b[k] }));
  const missing = rows
    .filter(([, k]) => !(Number.isFinite(a[k]) && Number.isFinite(b[k])))
    .map(([label]) => label);
  return points.length
    ? {
        type: 'bars',
        title: `${a.name} vs ${b.name} · ${a.season} per game`,
        points,
        labels: {
          model: a.name,
          baseline: b.name,
          context:
            'Per game unless noted · Last 3 = PPR per game over the last 3 games · TDs = season total · Sleeper weekly stats, completed games only',
        },
        missing,
      }
    : null;
}

const REFUSAL =
  'I can only help with fantasy football: start/sit, lineups, waivers and FAAB, trades, drafts, projections and Playbook features. Ask me something about your team.';

/** Bklit bar chart spec for the drawer. Players without both values are left out and listed. */
// Axis labels use last names ("Bijan Robinson" → "Robinson") so groups don't overlap in the drawer.
export const shortName = (name) => {
  const parts = String(name || '')
    .replace(/\s+(Jr\.?|Sr\.?|II|III|IV|V)$/i, '')
    .trim()
    .split(/\s+/);
  return parts.length > 1 ? parts.slice(1).join(' ') : parts[0] || 'Player';
};
// One series when baseline is '' (the chart then hides the second bar and its legend).
function chartFor(
  players,
  { title, model = 'Playbook projection', baseline = 'Sleeper reference', context },
) {
  const single = !baseline,
    points = [],
    missing = [];
  for (const p of players) {
    if (Number.isFinite(p.a) && (single || Number.isFinite(p.b)))
      points.push({
        label: p.label,
        model: Math.round(p.a * 10) / 10,
        baseline: single ? 0 : Math.round(p.b * 10) / 10,
      });
    else missing.push(p.label);
  }
  return points.length
    ? { type: 'bars', title, points, labels: { model, baseline, context }, missing }
    : null;
}

export function createAssistant(
  db,
  {
    /** The saved forecast to answer from. The archived file is the only one with Sleeper reference points. */
    readSnapshot = async (source) =>
      JSON.parse(await readFile(dataPath('projection-snapshot.json'), 'utf8')),
    getConfig = assistantConfig,
    readTrending = getTrending,
    startTrace = startAssistantTrace,
    cliProviders = null,
    readResearch = null,
    now = () => Date.now(),
  } = {},
) {
  const busy = new Set();
  let cliConcurrent = 0;
  const fail = (status, message, code) => {
    throw Object.assign(new Error(message), { status, safe: true, ...(code ? { code } : {}) });
  };
  const NONE = { mode: 'none', provider: null, model: null, effort: null };
  const isCliEnabled = () => !!cliProviders?.enabled;
  async function selection(user) {
    const saved = user && await db.one('SELECT mode,provider,model,effort FROM assistant_preferences WHERE user_id=?', user.id);
    const localCliEnabled = isCliEnabled();
    const health = localCliEnabled ? await cliProviders.checkAll(user) : [];
    // A retired selection needs an explicit replacement, even if a CLI is ready.
    const active = saved && saved.mode !== 'byom'
      ? saved.mode === 'cli' && localCliEnabled ? saved : { ...NONE }
      : firstCli(health) || { ...NONE };
    return { active, localCliEnabled, cliProviders: health };
  }
  function firstCli(health) {
    const first = CLI_PROVIDERS.find(p => health.some(h => h.id === p.id && h.usable));
    return first ? { mode: 'cli', provider: first.id, model: first.models[0].id, effort: 'low' } : null;
  }

  async function providers(user) {
    const { active, localCliEnabled, cliProviders: health } = await selection(user);
    return {
      localCliEnabled,
      ...(cliProviders?.remote && { devices: await cliProviders.list(user) }),
      active,
      cliProviders: health,
    };
  }

  async function selectProvider(user, { mode, provider, model, effort }) {
    if (mode !== 'cli') fail(400, 'Invalid assistant mode.');
    if (!isCliEnabled()) fail(403, 'Local CLI providers are disabled.');
    if (model === undefined) model = CLI_PROVIDERS.find(p => p.id === provider)?.models[0].id;
    if (effort === undefined) effort = 'low';
    const entry = validateCli({ provider, model, effort });
    const health = await cliProviders.checkAll(user);
    if (cliProviders.remote && !entry.models.some(m => m.id === model)) fail(400, 'Select a supported model.');
    const found = health.find(p => p.id === provider);
    if (!found?.usable)
      fail(409, found?.hint || `${entry.label} is not available.`, 'PROVIDER_UNAVAILABLE');
    await db.run(`INSERT INTO assistant_preferences(user_id,mode,provider,model,effort,updated)
      VALUES(?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET mode=excluded.mode,
      provider=excluded.provider,model=excluded.model,effort=excluded.effort,updated=excluded.updated`, user.id, mode, provider, model, effort ?? null, now());
    return providers(user);
  }

  async function refreshProviders(user) {
    if (isCliEnabled()) cliProviders.clearCache();
    return providers(user);
  }

  async function status(user) {
    const { active, cliProviders: health, localCliEnabled } = await selection(user);
    const cli = health.find(p => p.id === active.provider);
    const { mode, model, provider, effort } = active;
    const own = mode === 'cli';
    return {
      promptVersion: PROMPT_VERSION,
      configured: !!cli?.usable,
      model,
      provider: own
        ? cli?.label || CLI_PROVIDERS.find(p => p.id === provider)?.label || provider
        : null,
      ownModel: own,
      thinking: effort,
      mode, activeProvider: provider, activeModel: model, activeEffort: effort, localCliEnabled,
      cliProviders: health.map(({ id, label, installed, auth, authDetail, usable, version, hint }) =>
        ({ id, label, installed, auth, authDetail, usable, version, hint })),
      singleTurn: true,
      tasks: CAPABILITIES,
      canPrepareChanges: true,
      tokens: null,
    };
  }
  async function answer(user, payload, signal) {
    if (
      typeof payload.question !== 'string' ||
      !payload.question.trim() ||
      payload.question.length > 500
    )
      fail(400, 'Ask a question with 1–500 characters');
    const config = { cliMaxConcurrent: 8, ...await getConfig() };
    if (busy.has(user.id)) fail(429, 'Your previous assistant request is still running');
    const question = payload.question.trim(),
      source = payload.source === 'sleeper' ? 'sleeper' : 'playbook';
    busy.add(user.id);
    let trace = null,
      traceResult = { status: 'error' },
      eventId = null,
      providerLabel = 'Assistant',
      heldCli = false;
    try {
      if (
        payload.leagueId &&
        !await db.one('SELECT 1 FROM members WHERE league_id=? AND user_id=?', String(payload.leagueId), user.id)
      )
        fail(404, 'League not found');
      const snapshot = await readSnapshot(source);
      const native = await assistantTools(db, user, payload, snapshot),
        leagueContext = native.context;
      const pool = [
        ...snapshot.players.map((p) => ({ id: p.id, name: p.name })),
        ...(leagueContext?.roster || [])
          .filter((r) => !snapshot.players.some((p) => p.id === r.id))
          .map((r) => ({ id: r.id, name: r.name })),
      ];
      const read = readQuestion(question, payload, pool),
        task = read.task;
      const local = (answer, extra = {}) => ({
        answer,
        model: null,
        thinking: null,
        task,
        usage: { inputTokens: 0, outputTokens: 0 },
        source: {
          season: snapshot.season,
          week: snapshot.week,
          issuedAt: snapshot.issuedAt,
          archived: snapshot.archived !== false,
        },
        ...extra,
      });
      if (read.scope === 'blocked') return local(REFUSAL, { mode: 'scope_refusal', task: null });
      if (task === 'help')
        return local(
          Object.values(CAPABILITIES)
            .map((v) => '• ' + v)
            .join('\n') +
            '\n• Prepare lineup moves, waiver claims with FAAB bids, and trade offers for you to confirm\n\nNothing changes until you tap Confirm. I can’t accept trades, change league settings, or act for other managers.',
          { mode: 'capabilities' },
        );
      if (task === 'trade_calculator') {
        const result = calculateTrade(snapshot.players, payload, source);
        if (result.error)
          return local(result.error + ' Open Trade calculator and fill in both sides.', {
            mode: 'needs_input',
          });
        const chart = chartFor(
          [
            { label: 'You give', a: result.givePoints },
            { label: 'You get', a: result.receivePoints },
          ],
          {
            title: 'Saved weekly points',
            model: 'Weekly points',
            baseline: '',
            context: `${source === 'sleeper' ? 'Sleeper approximation' : 'Playbook'} · saved ${snapshot.season} week ${snapshot.week}`,
          },
        );
        return local(
          `Hypothetical ${source === 'sleeper' ? 'Sleeper approximation' : 'Playbook'} comparison — saved ${snapshot.season} Week ${snapshot.week}:\nGive: ${result.give.join(', ')} — ${result.givePoints.toFixed(2)} pts\nReceive: ${result.receive.join(', ')} — ${result.receivePoints.toFixed(2)} pts\nRaw weekly difference: ${result.difference >= 0 ? '+' : ''}${result.difference.toFixed(2)} pts.\n\nThis is not a trade fairness score or a rest-of-season valuation. Multi-player totals ignore roster slots, replacement players, injuries and future weeks. No trade was offered or accepted.`,
          { mode: 'calculation', calculation: result, chart, charts: chart ? [chart] : [] },
        );
      }
      if (task === 'trending') {
        try {
          const trends = await readTrending();
          return local(
            `${trends.stale ? 'Sleeper is unavailable right now, so this is the last successful fetch. ' : ''}Sleeper add/drop activity — last ${trends.lookbackHours} hours, fetched ${trends.retrievedAt}:\nMost added:\n${trends.adds.map((p) => `${p.name} (${p.position}): ${p.count} adds`).join('\n')}\n\nMost dropped:\n${trends.drops.map((p) => `${p.name} (${p.position}): ${p.count} drops`).join('\n')}\n\n${trends.note}`,
            { mode: 'trending', trends },
          );
        } catch {
          return local(
            'Sleeper trending data is unavailable right now. I cannot infer current trends from archived predictions.',
            { mode: 'data_unavailable' },
          );
        }
      }
      // Personal moves need the manager's league. Without one, say so for free instead of spending tokens.
      if (!leagueContext && ['roster', 'trade_ideas', 'manage'].includes(task))
        return local(
          (task === 'manage'
            ? 'Pick one of your saved leagues in the assistant first, then I can prepare that change for you to confirm. '
            : 'Select a connected league first. ') +
            'Personalized ' +
            (task === 'trade_ideas'
              ? 'trade ideas require your complete roster, potential partners’ rosters, scoring, league format and a matching valuation horizon.'
              : 'lineup help requires your full roster, starting slots, scoring and current player availability.') +
            ' I will not invent those inputs. You can use Player comparison, Draft prep strategy, or the hypothetical Trade calculator now.',
          { mode: 'needs_data' },
        );

      const { active, cliProviders: health } = await selection(user);
      if (active.mode !== 'cli')
        fail(409, 'Connect your AI to use the assistant.', 'NO_AI_CONNECTED');
      const cli = health.find(p => p.id === active.provider);
      if (!cli?.usable) fail(503, cli?.hint || 'Check the selected CLI and refresh providers.');
      providerLabel = cli.label;
      if (cliConcurrent >= config.cliMaxConcurrent)
        fail(429, 'Too many local CLI requests are running right now. Try again shortly.');
      cliConcurrent++;
      heldCli = true;

      const normalized = (s) =>
        s
          .toLowerCase()
          .normalize('NFD')
          .replace(/[̀-ͯ]/g, '')
          .replace(/[^a-z0-9 ]/g, '');
      const namedIds = new Set(read.players.map((p) => p.id));
      const terms = normalized(question)
        .split(/\s+/)
        .filter((t) => t.length > 2);
      const rows = snapshot.players
        .map((p) => {
          const n = normalized(p.name);
          return {
            ...p,
            match:
              (namedIds.has(p.id) ? 5 : 0) +
              terms.reduce((v, t) => v + (n.split(' ').includes(t) ? 1 : 0), 0),
          };
        })
        .sort((a, b) => b.match - a.match || (b[source] ?? -999) - (a[source] ?? -999))
        .slice(0, 10)
        .map((p) => ({
          id: p.id,
          name: p.name,
          pos: p.position,
          team: p.team,
          playbook: p.playbook,
          sleeper: p.sleeper,
          pointsBasis: p.pointsBasis,
          sleeperScoring: p.sleeperScoring,
        }));
      const toolResults = [];
      let decision = null,
        chart = null;
      if (task !== 'unclear') {
        if (leagueContext)
          toolResults.push({
            name: 'get_league_context',
            result: JSON.parse(await native.contextTool.invoke({})),
          });
        if (['compare', 'projections'].includes(task))
          toolResults.push({
            name: 'get_player_projections',
            result: JSON.parse(await native.projectionTool.invoke({})),
          });
        if (leagueContext && ['waivers', 'manage', 'trade_ideas'].includes(task))
          toolResults.push({
            name: 'get_available_players',
            result: JSON.parse(await native.availableTool.invoke({})),
          });
        if (leagueContext && ['trade_ideas', 'manage'].includes(task)) {
          const members = await db.all('SELECT user_id FROM members WHERE league_id=? ORDER BY user_id', payload.leagueId);
          const owned = await db.all('SELECT user_id,player FROM ownership WHERE league_id=? ORDER BY player', payload.leagueId);
          toolResults.push({
            name: 'get_other_rosters',
            result: members.map(({ user_id: id }, i) => ({
              team: `Team ${i + 1}`,
              you: id === user.id,
              roster:
                id === user.id
                  ? undefined
                  : owned
                      .filter((r) => r.user_id === id)
                      .map((r) => native.player(r.player))
                      .map((p) => ({ name: p.name, pos: p.position, team: p.team })),
            })),
          });
        }
        decision =
          task === 'compare'
            ? comparisonCard(
                snapshot,
                {
                  ...payload,
                  playerIds:
                    payload.playerIds ??
                    (read.players.length >= 2 &&
                    read.players
                      .slice(0, 2)
                      .every((p) => snapshot.players.some((s) => s.id === p.id))
                      ? read.players.slice(0, 2).map((p) => p.id)
                      : undefined),
                },
                question,
              )
            : null;
        if (decision && leagueContext) decision.source.matchingLeagueWeek = native.matching;
        const compared = (read.players.length ? read.players : [])
          .map((p) => snapshot.players.find((s) => s.id === p.id))
          .filter(Boolean)
          .slice(0, 6);
        if (['compare', 'projections'].includes(task) && compared.length)
          chart = chartFor(
            compared.map((p) => ({ label: shortName(p.name), a: p.playbook, b: p.sleeper })),
            {
              title: 'Saved weekly projections',
              context: `PPR · saved ${snapshot.season} week ${snapshot.week} ${snapshot.archived === false ? '' : ' · archived, not live'}`,
            },
          );
        if ((task === 'roster' || task === 'manage') && leagueContext) {
          const comparisons = JSON.parse(await native.lineupTool.invoke({}));
          toolResults.push({ name: 'compare_eligible_lineups', result: comparisons });
          const best = comparisons.swaps?.find((s) => s.delta > 0);
          decision = {
            title: 'Saved lineup review',
            summary: `${leagueContext.lineup.length} of ${Object.keys(leagueContext.slots).length} starting slots filled. ${leagueContext.emptySlots.length} empty.`,
            metrics: [
              {
                label: 'Roster',
                value: `${leagueContext.roster.length}/${leagueContext.rosterLimit ?? 16}`,
              },
              { label: 'Lock', value: leagueContext.lockState },
              { label: 'FAAB', value: String(leagueContext.faabRemaining) },
            ],
            reasons: [
              best
                ? `${best.in.name} for ${best.out.name}: +${best.delta.toFixed(2)} saved points at ${best.slot}. Ask me to make the swap and I’ll prepare it for you to confirm.`
                : comparisons.reason || 'No positive covered single-player swap found.',
              'Current injuries and game status are not connected.',
            ],
            source: {
              ...native.source,
              rosterAsOf: new Date().toISOString(),
              matchingLeagueWeek: native.matching,
            },
            followUp: 'Review saved lineup',
          };
          if (comparisons.available && leagueContext.lineup.length) {
            const starters = leagueContext.lineup.map((s) => ({
              label: shortName(s.name),
              a: native.projection(snapshot.players.find((p) => p.id === s.id)),
            }));
            chart = chartFor(starters, {
              title: 'Your starters · saved projection',
              model: 'Projection',
              baseline: '',
              context: `${native.source.provider} · saved week ${snapshot.week}`,
            });
          }
        }
      }
      // Real per-game stats for up to three named players (comparisons, projections, start/sit).
      let playerStats = [],
        charts = [];
      if (
        readResearch &&
        task !== 'unclear' &&
        read.players.length &&
        ['compare', 'projections', 'roster', 'waivers', 'trade_ideas', 'manage'].includes(task)
      ) {
        let timer;
        const packs = await Promise.race([
          readResearch(read.players.slice(0, 3).map((p) => ({ id: p.id, name: p.name }))),
          new Promise((r) => {
            timer = setTimeout(() => r([]), 12000);
          }),
        ])
          .catch(() => [])
          .finally(() => clearTimeout(timer));
        playerStats = (packs || []).map(summarizeResearch).filter(Boolean);
        if (playerStats.length >= 2) {
          charts = [
            radarChart(playerStats.slice(0, 3)),
            weeklyChart(playerStats[0], playerStats[1]),
            statsChart(playerStats[0], playerStats[1]),
          ].filter(Boolean);
          if (charts.length) chart = charts[0];
        }
      }
      const evidence = JSON.stringify(
        task === 'unclear'
          ? {
              task,
              note: CLASSIFY_NOTE,
              leagueConnected: !!leagueContext,
              playerNamesInQuestion: read.players.map((p) => p.name),
            }
          : {
              task,
              wantsChange: read.wantsAction,
              taskRules:
                task === 'predraft'
                  ? 'No ADP, season-long projections or complete draft room is connected. Only general fantasy drafting/cheat-sheet strategy is supportable; archived single-week points must not be used as predraft rankings.'
                  : 'Use saved projections only at the indicated season/week. No current injury news or season-long trade values. Explain supplied deterministic results without changing numbers.',
              season: snapshot.season,
              week: snapshot.week,
              issuedAt: snapshot.issuedAt,
              status: snapshot.status,
              selectedSource: source,
              note: snapshot.note,
              league: leagueContext,
              players: rows,
              playerStats: playerStats.map(({ weekly, ...s }) => s),
              toolResults,
              decision,
              chartShown: (charts.length ? charts : chart ? [chart] : []).map((c) => ({
                type: c.type,
                title: c.title,
              })),
            },
      );
      if (evidence.length > 24000)
        fail(413, 'Assistant context is too large; select fewer players.');
      const system = SYSTEM;
      // Record CLI usage even on failure or when a CLI omits token counts.
      const estimate = Math.ceil((system.length + evidence.length + question.length) / 4);
      eventId = (await db.one('INSERT INTO assistant_token_events(user_id,at,tokens,byo) VALUES(?,?,?,1) RETURNING id', user.id, now(), estimate)).id;
      trace = await startTrace({
        tracingEnabled: config.tracingEnabled,
        tracingProject: config.tracingProject,
        model: active.model,
        thinking: active.effort,
      }, {
        mode: active.mode,
        provider: active.provider,
        task,
        promptVersion: PROMPT_VERSION,
        questionChars: question.length,
        evidenceChars: evidence.length,
        hasLeague: !!leagueContext,
        tools: toolResults.map((t) => t.name),
      });
      const human = `Evidence JSON:\n${evidence}\n\nQuestion:\n${question}`;
      const response = await cliProviders.call(active, { system, user: human, signal }, user);
      const input = Number(response.usage?.input_tokens) || 0,
        output = Number(response.usage?.output_tokens) || 0;
      await db.run('UPDATE assistant_token_events SET tokens=?,settled=1 WHERE id=?', input + output || estimate, eventId);
      eventId = null;
      const reply = parseReply(response.text);
      const base = {
        task,
        model: active.model,
        provider: providerLabel,
        ownModel: true,
        thinking: active.effort,
        promptVersion: PROMPT_VERSION,
        usage: { inputTokens: input, outputTokens: output },
        source: {
          season: snapshot.season,
          week: snapshot.week,
          issuedAt: snapshot.issuedAt,
          archived: snapshot.archived !== false,
        },
      };
      traceResult = {
        status: 'success',
        inputTokens: input,
        outputTokens: output,
        answerChars: (reply.answer || '').length,
      };
      if (reply.offTopic)
        return {
          ...base,
          answer: REFUSAL,
          mode: 'scope_refusal',
          actions: [],
          decision: null,
          chart: null,
        };
      if (!reply.answer && !reply.clarify)
        fail(502, `${providerLabel} returned no answer. Try a shorter question.`);
      const plan = await planActions(
        db,
        user,
        leagueContext
          ? { id: payload.leagueId, week: leagueContext.week, context: leagueContext }
          : null,
        reply.clarify ? [] : reply.actions,
        { now },
      );
      const text = [
        reply.answer,
        reply.clarify && !reply.answer.includes(reply.clarify) ? reply.clarify : '',
        plan.problems.length ? 'I couldn’t prepare everything: ' + plan.problems.join(' ') : '',
      ]
        .filter(Boolean)
        .join('\n\n');
      return {
        ...base,
        answer: text.slice(0, 5000),
        clarify: reply.clarify,
        mode: 'own_model',
        decision,
        chart,
        charts: charts.length ? charts : chart ? [chart] : [],
        actions: plan.proposals,
        toolsUsed: toolResults.map((t) => t.name),
        requestsRemaining: null,
      };
    } catch (error) {
      // Keep raw CLI messages and prompts out of logs.
      if (!error.safe && !cliProviders?.remote) {
        console.error(
          'Assistant failure:',
          error?.name,
          error?.status ?? error?.statusCode ?? '',
        );
      }
      const mapped = error.safe ? error : assistantProviderError(error, providerLabel);
      traceResult = { status: 'error', statusCode: mapped.status };
      throw mapped;
    } finally {
      if (eventId) {
        try { await db.run('UPDATE assistant_token_events SET settled=1 WHERE id=?', eventId); } catch {}
      }
      try {
        await trace?.finish(traceResult);
      } catch {}
      if (heldCli) cliConcurrent--;
      busy.delete(user.id);
    }
  }
  return { status, providers, selectProvider, refreshProviders, answer };
}
