import { dataPath } from './data-path.mjs';
import { startAssistantTrace } from './assistant-tracing.mjs';
import { assistantTools, comparisonCard } from './assistant-tools.mjs';
import { SYSTEM, SYSTEM_OWN, PROMPT_VERSION, CLASSIFY_NOTE } from './assistant-system.mjs';
import { CAPABILITIES, calculateTrade } from './assistant-policy.mjs';
import { readQuestion } from './assistant-language.mjs';
import { planActions } from './assistant-actions.mjs';
import { createTokenBudget, estimateTokens } from './assistant-budget.mjs';
import { CLI_PROVIDERS, validateCli } from './assistant-cli-providers.mjs';
import { getTrending } from './trending.mjs';
import { readFile } from 'node:fs/promises';
import { parseEnv } from 'node:util';
import { ChatGoogle } from '@langchain/google';
import { ChatPromptTemplate } from '@langchain/core/prompts';
import { StringOutputParser } from '@langchain/core/output_parsers';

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
const isProduction = () => process.env.NODE_ENV === 'production';
export async function assistantConfig() {
  const local = await readLocalEnv();
  const key = isProduction()
    ? ''
    : process.env.GOOGLE_API_KEY ||
      process.env.GEMINI_API_KEY ||
      local.GOOGLE_API_KEY ||
      local.GEMINI_API_KEY ||
      '';
  const model =
    process.env.PLAYBOOK_GEMINI_MODEL || local.PLAYBOOK_GEMINI_MODEL || 'gemini-3.1-flash-lite';
  // The browser never chooses an expensive model or elevates reasoning effort.
  if (!['gemini-3.1-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'].includes(model))
    throw Object.assign(new Error('Unsupported assistant model configuration'), { status: 503 });
  const value = (name) => process.env[name] || local[name];
  const integer = (name, fallback, max, min = 1) => {
    const raw = value(name),
      n = raw ? Number(raw) : fallback;
    if (!Number.isInteger(n) || n < min || n > max)
      throw Object.assign(new Error('Invalid assistant limit: ' + name), { status: 503 });
    return n;
  };
  const thinking = value('PLAYBOOK_ASSISTANT_THINKING') || 'low';
  if (!['low', 'medium', 'high'].includes(thinking))
    throw Object.assign(new Error('Invalid assistant thinking setting'), { status: 503 });
  return {
    key,
    model,
    thinking,
    tracingEnabled: value('PLAYBOOK_LANGSMITH_TRACING') === 'true',
    tracingProject: value('PLAYBOOK_LANGSMITH_PROJECT') || 'Playbook Assistant',
    maxOutputTokens: integer('PLAYBOOK_ASSISTANT_MAX_OUTPUT_TOKENS', 700, 4096),
    dailyRequestLimit: integer('PLAYBOOK_ASSISTANT_DAILY_LIMIT', 25, 1000),
    minuteRequestLimit: integer('PLAYBOOK_ASSISTANT_MINUTE_LIMIT', 5, 100),
    globalDailyRequestLimit: integer('PLAYBOOK_ASSISTANT_GLOBAL_DAILY_LIMIT', 100, 10000),
    maxConcurrent: integer('PLAYBOOK_ASSISTANT_CONCURRENT_LIMIT', 2, 8),
    cliMaxConcurrent: integer('PLAYBOOK_ASSISTANT_CLI_CONCURRENT_LIMIT', 8, 32),
    ownerTokens5h: integer('PLAYBOOK_ASSISTANT_OWNER_TOKENS_5H', 1000000, 1000000000, 1000),
    ownerTokensWeek: integer('PLAYBOOK_ASSISTANT_OWNER_TOKENS_WEEK', 10000000, 10000000000, 1000),
    userShare: integer('PLAYBOOK_ASSISTANT_USER_SHARE', 20, 1000, 1),
  };
}

export function assistantFinalText(message) {
  const content = message?.content;
  if (typeof content === 'string') return content;
  return Array.isArray(content)
    ? content
        .filter((part) => part?.type === 'text' && part.thought !== true)
        .map((part) => part.text || '')
        .join('')
    : '';
}
export function assistantProviderError(error, label = 'Gemini') {
  const code = Number(error?.statusCode || error?.status || error?.response?.status);
  const own = label !== 'Gemini';
  let status = 502,
    message = `${label} could not complete the request. Check the connection and try again.`;
  if (code === 503 || code === 529) {
    status = 503;
    message = `${label} is temporarily busy. Try again shortly. Your model has not been changed.`;
  } else if (code === 429) {
    status = 429;
    message = own
      ? `${label} rate-limited your key or its quota is used up. Check your ${label} account.`
      : 'Google has rate-limited this Gemini key or its quota is exhausted. Wait before retrying, or check your Google quota.';
  } else if (code === 401 || code === 403) {
    status = 503;
    message = own
      ? `${label} rejected your saved key or model access. Update it in Account.`
      : 'Google rejected the configured Gemini credentials or model access. The owner needs to check the private key and API permissions.';
  } else if (code === 404 || (code === 400 && own)) {
    status = 503;
    message = own
      ? `${label} doesn't recognise the model you chose. Change the model name in Account.`
      : 'The configured Gemini model is unavailable for this key. Ask the owner to check model access.';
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
    invoke,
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
  const budget = createTokenBudget(db, { now });
  const limits = (c) => ({
    dailyRequestLimit: 25,
    minuteRequestLimit: 5,
    globalDailyRequestLimit: 100,
    maxConcurrent: 2,
    cliMaxConcurrent: 8,
    maxOutputTokens: 700,
    ownerTokens5h: 1000000,
    ownerTokensWeek: 10000000,
    userShare: 20,
    ...c,
  });
  const busy = new Set();
  let concurrent = 0,
    cliConcurrent = 0;
  const fail = (status, message, code) => {
    throw Object.assign(new Error(message), { status, safe: true, ...(code ? { code } : {}) });
  };
  const NONE = { mode: 'none', provider: null, model: null, effort: null };
  const isCliEnabled = () => !!cliProviders?.enabled;
  async function preference(user) {
    const saved = user && await db.one('SELECT mode,provider,model,effort FROM assistant_preferences WHERE user_id=?', user.id);
    return saved?.mode === 'cli' && !isCliEnabled() ? null : saved;
  }
  async function hasStoredCredential(user) {
    return Boolean(
      user && await db.one('SELECT 1 FROM assistant_credentials WHERE user_id=?', user.id),
    );
  }
  function firstCli(health) {
    const first = CLI_PROVIDERS.find(p => health.some(h => h.id === p.id && h.usable));
    return first ? { mode: 'cli', provider: first.id, model: first.models[0].id, effort: 'low' } : null;
  }

  function choose(saved, c, health, usedByom, production) {
    const mode = saved?.mode;
    if (mode === 'cli') return { ...saved };
    if (production) return firstCli(health) || { ...NONE };
    if (mode === 'byom' || (!mode && usedByom)) return firstCli(health) || { ...NONE };
    if (c.key) return { mode: 'langchain', provider: 'gemini', model: c.model, effort: c.thinking };
    return firstCli(health) || { ...NONE };
  }

  async function providers(user, c) {
    const production = isProduction() || !!cliProviders?.remote;
    const saved = await preference(user);
    c ??= await getConfig();
    const localCliEnabled = isCliEnabled();
    const health = localCliEnabled ? await cliProviders.checkAll(user) : [];
    const usedByom = saved?.mode === 'byom' || (!saved && await hasStoredCredential(user));
    return {
      localCliEnabled,
      ...(cliProviders?.remote && { devices: await cliProviders.list(user) }),
      active: choose(saved, c, health, usedByom, production),
      cliProviders: health,
      langchain: {
        available: !production,
        configured: !production && Boolean(c.key),
        model: c.model,
        thinking: c.thinking,
      },
    };
  }

  async function selectProvider(user, { mode, provider, model, effort }) {
    if (!['cli', 'langchain'].includes(mode)) fail(400, 'Invalid assistant mode.');
    let c;
    if (mode === 'cli') {
      if (!isCliEnabled()) fail(403, 'Local CLI providers are disabled.');
      if (model === undefined) model = CLI_PROVIDERS.find(p => p.id === provider)?.models[0].id;
      if (effort === undefined) effort = 'low';
      const entry = validateCli({ provider, model, effort });
      const health = await cliProviders.checkAll(user);
      if (cliProviders.remote && !entry.models.some(m => m.id === model)) fail(400, 'Select a supported model.');
      const found = health.find(p => p.id === provider);
      if (!found?.usable)
        fail(409, found?.hint || `${entry.label} is not available.`, 'PROVIDER_UNAVAILABLE');
    } else {
      if (isProduction() || cliProviders?.remote) fail(403, 'Shared Gemini is disabled in production.');
      if (effort !== undefined && !['low', 'medium', 'high'].includes(effort))
        fail(400, 'Invalid reasoning effort.');
      provider = model = null;
      effort = null;
      c = await getConfig();
      if (!c.key)
        fail(409, 'LangChain backup is not configured. Add GOOGLE_API_KEY in .env.local or choose another provider.', 'PROVIDER_UNAVAILABLE');
    }
    await db.run(`INSERT INTO assistant_preferences(user_id,mode,provider,model,effort,updated)
      VALUES(?,?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET mode=excluded.mode,
      provider=excluded.provider,model=excluded.model,effort=excluded.effort,updated=excluded.updated`, user.id, mode, provider, model, effort ?? null, now());
    return providers(user, c);
  }

  async function refreshProviders(user) {
    if (isCliEnabled()) cliProviders.clearCache();
    return providers(user);
  }

  async function status(user) {
    const c = limits(await getConfig());
    const { active, cliProviders: health, localCliEnabled, langchain } = await providers(user, c);
    const cli = health.find(p => p.id === active.provider);
    const { mode, model, provider, effort } = active;
    const own = mode === 'cli';
    const none = mode === 'none';
    return {
      promptVersion: PROMPT_VERSION,
      minuteRequestLimit: own || none ? null : c.minuteRequestLimit,
      globalDailyRequestLimit: own || none ? null : c.globalDailyRequestLimit,
      maxConcurrent: own || none ? null : c.maxConcurrent,
      configured: own ? !!cli?.usable : none ? false : !!langchain.configured,
      model: none ? null : model,
      provider: own
        ? cli?.label || CLI_PROVIDERS.find(p => p.id === provider)?.label || provider
        : none
          ? null
          : 'Playbook (Gemini)',
      ownModel: own,
      thinking: none ? null : effort,
      mode, activeProvider: provider, activeModel: model, activeEffort: effort, localCliEnabled,
      cliProviders: health.map(({ id, label, installed, auth, authDetail, usable, version, hint }) =>
        ({ id, label, installed, auth, authDetail, usable, version, hint })),
      maxOutputTokens: own || none ? null : c.maxOutputTokens,
      singleTurn: true,
      dailyRequestLimit: own || none ? null : c.dailyRequestLimit,
      tasks: CAPABILITIES,
      canPrepareChanges: true,
      tokens: none
        ? null
        : user
          ? await budget.usage(user.id, c)
          : {
              share: c.userShare,
              fiveHour: { limit: Math.floor(c.ownerTokens5h / c.userShare) },
              week: { limit: Math.floor(c.ownerTokensWeek / c.userShare) },
            },
    };
  }
  async function answer(user, payload, signal) {
    if (
      typeof payload.question !== 'string' ||
      !payload.question.trim() ||
      payload.question.length > 500
    )
      fail(400, 'Ask a question with 1–500 characters');
    const config = limits(await getConfig());
    if (busy.has(user.id)) fail(429, 'Your previous assistant request is still running');
    const question = payload.question.trim(),
      source = payload.source === 'sleeper' ? 'sleeper' : 'playbook';
    busy.add(user.id);
    let trace = null,
      traceResult = { status: 'error' },
      reservation = null,
      providerLabel = 'Gemini',
      heldShared = false,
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

      const production = isProduction() || !!cliProviders?.remote;
      const saved = await preference(user);
      const usedByom = saved?.mode === 'byom' || (!saved && await hasStoredCredential(user));
      const lcOk = !production && Boolean(config.key);
      const needCli = saved?.mode === 'cli' || production || usedByom || !lcOk;
      const health = isCliEnabled() && needCli ? await cliProviders.checkAll(user) : [];
      const active = choose(saved, config, health, usedByom, production);
      const own = active.mode === 'cli';
      if (active.mode === 'cli') {
        const cli = health.find(p => p.id === active.provider);
        if (!cli?.usable) fail(503, cli?.hint || 'Check the selected CLI and refresh providers.');
        providerLabel = cli.label;
        if (cliConcurrent >= config.cliMaxConcurrent)
          fail(429, 'Too many local CLI requests are running right now. Try again shortly.');
        cliConcurrent++;
        heldCli = true;
      } else if (active.mode === 'langchain') {
        if (production || !config.key)
          fail(409, 'Connect your AI to use the assistant.', 'NO_AI_CONNECTED');
        if (concurrent >= config.maxConcurrent) fail(429, 'Assistant is busy. Try again shortly.');
        concurrent++;
        heldShared = true;
      } else {
        fail(409, 'Connect your AI to use the assistant.', 'NO_AI_CONNECTED');
      }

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
      const day = new Date(now()).toISOString().slice(0, 10),
        minute = Math.floor(now() / 60000);
      const system = own ? SYSTEM_OWN : SYSTEM;
      const estimate = estimateTokens(system, evidence, question) + (own ? 0 : config.maxOutputTokens);
      // Limits shared by everyone are checked one request at a time; people using their own AI only wait for themselves.
      await db.transaction(async () => {
        if (!own) {
          const usage =
            (await db.one('SELECT requests FROM assistant_usage WHERE user_id=? AND day=?', user.id, day))?.requests || 0;
          if (usage >= config.dailyRequestLimit)
            fail(429, `Daily assistant limit reached (${config.dailyRequestLimit} requests).`);
          const total =
            (await db.one('SELECT SUM(requests) AS n FROM assistant_usage WHERE day=?', day)).n ||
            0;
          if (total >= config.globalDailyRequestLimit)
            fail(429, 'The app-wide daily assistant limit has been reached.');
          const recent =
            (await db.one('SELECT requests FROM assistant_rate_windows WHERE user_id=? AND minute=?', user.id, minute))?.requests || 0;
          if (recent >= config.minuteRequestLimit)
            fail(429, 'Assistant requests are too frequent. Try again next minute.');
        }
        reservation = await budget.reserve(user.id, estimate, config, { byo: own });
        if (!own) {
          await db.run('INSERT INTO assistant_usage(user_id,day,requests) VALUES(?,?,1) ON CONFLICT(user_id,day) DO UPDATE SET requests=assistant_usage.requests+1', user.id, day);
          await db.run('DELETE FROM assistant_rate_windows WHERE minute<?', minute - 2);
          await db.run('INSERT INTO assistant_rate_windows VALUES(?,?,1) ON CONFLICT(user_id,minute) DO UPDATE SET requests=assistant_rate_windows.requests+1', user.id, minute);
        }
      }, own ? 'assistant:' + user.id : 'assistant');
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
      let response;
      if (active.mode === 'cli')
        response = await cliProviders.call(active, { system, user: human, signal }, user);
      else if (invoke) {
        response = await invoke({ question, evidence, config, system });
      } else {
        const llm = new ChatGoogle({
          model: config.model,
          apiKey: config.key,
          platformType: 'gai',
          reasoningEffort: config.thinking,
          maxOutputTokens: config.maxOutputTokens,
          maxRetries: 0,
        });
        // The system prompt contains a JSON example; double its braces so the template keeps them as text.
        const prompt = ChatPromptTemplate.fromMessages([
          ['system', SYSTEM.replaceAll('{','{{').replaceAll('}','}}')],
          ['human', 'Evidence JSON:\n{evidence}\n\nQuestion:\n{question}'],
        ]);
        // Explicit LangChain pipeline; no agent loops, web search or tracing callbacks.
        const messages = await prompt.formatMessages({ evidence, question });
        const message = await llm.invoke(messages, {
          signal: AbortSignal.timeout(45000),
          callbacks: [],
          tags: ['playbook-assistant'],
          tracingEnabled: false,
        });
        const text = await new StringOutputParser().invoke(assistantFinalText(message));
        response = { text, usage: message.usage_metadata };
      }
      const input = Number(response.usage?.input_tokens) || 0,
        output = Number(response.usage?.output_tokens) || 0;
      await budget.settle(reservation, input + output);
      reservation = null;
      if (!own) await db.run('UPDATE assistant_usage SET input_tokens=input_tokens+?,output_tokens=output_tokens+? WHERE user_id=? AND day=?', input, output, user.id, day);
      const reply = parseReply(response.text);
      const base = {
        task,
        model: active.model,
        provider: own ? providerLabel : 'Playbook (Gemini)',
        ownModel: own,
        thinking: active.effort,
        promptVersion: PROMPT_VERSION,
        usage: { inputTokens: input, outputTokens: output },
        source: {
          season: snapshot.season,
          week: snapshot.week,
          issuedAt: snapshot.issuedAt,
          archived: snapshot.archived !== false,
        },
        tokens: await budget.usage(user.id, config),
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
        mode: own ? 'own_model' : 'gemini',
        decision,
        chart,
        charts: charts.length ? charts : chart ? [chart] : [],
        actions: plan.proposals,
        toolsUsed: toolResults.map((t) => t.name),
        requestsRemaining: own
          ? null
          : Math.max(
              0,
              config.dailyRequestLimit -
                (await db.one('SELECT requests FROM assistant_usage WHERE user_id=? AND day=?', user.id, day)).requests,
            ),
      };
    } catch (error) {
      // Server log only, so an unexpected failure is diagnosable; keys are redacted and nothing extra reaches the browser.
      if (!error.safe && !cliProviders?.remote) {
        const keyText = String(config?.key || '');
        const clean = (s) => (keyText ? String(s).split(keyText).join('[key]') : String(s));
        console.error(
          'Assistant failure:',
          error?.name,
          error?.status ?? error?.statusCode ?? '',
          clean(error?.message).slice(0, 300),
          clean(error?.stack?.split(/\r?\n/)[1] || '').trim(),
        );
      }
      const mapped = error.safe ? error : assistantProviderError(error, providerLabel);
      traceResult = { status: 'error', statusCode: mapped.status };
      throw mapped;
    } finally {
      if (reservation)
        try {
          await budget.settle(reservation);
        } catch {}
      try {
        await trace?.finish(traceResult);
      } catch {}
      if (heldShared) concurrent--;
      if (heldCli) cliConcurrent--;
      busy.delete(user.id);
    }
  }
  return { status, providers, selectProvider, refreshProviders, answer, budget };
}
