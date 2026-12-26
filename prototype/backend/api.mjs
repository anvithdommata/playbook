import { log, requestId, summarize, traceRequest } from './log.mjs';
import { createLiveDrafts } from './live-drafts.mjs';
import { createRateLimit } from './rate-limit.mjs';
import { metrics } from './metrics.mjs';
import { observeRequest } from './http-metrics.mjs';
import { dataPath } from './data-path.mjs';
import { readLiveStatus } from './live-status.mjs';
import { readModelReadiness, selectArtifact, fallbackContext } from './model-readiness.mjs';
import { buildPredictionInputs, readPredictionCatalog } from './prediction-inputs.mjs';
import { createFootballFeed } from './football-feed.mjs';
import { createTrending, getTrending } from './trending.mjs';
import { createPlayerResearch } from './player-research.mjs';
// Public identities are limited to the two teams used by the sample workspace.
const SAMPLE_TEAMS = ['CAR', 'GB'];
const football = createFootballFeed();
import { createIdentity } from './identity.mjs';
import { createCatalogIndex } from './catalog-index.mjs';
import { createPlayerCatalog } from './player-catalog.mjs';
import { leagueLimits } from './league-format.mjs';
import { createNflData } from './nfl-data.mjs';
import { createLeagueEngine } from './league-engine.mjs';
import { createLeagueWorkspace } from './league-workspace.mjs';
import { createAssistant } from './assistant.mjs';
import { createHelper } from './assistant-helper.mjs';
import { createCliProviders } from './assistant-cli-providers.mjs';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID, createHash, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { gzip, constants as zlibConstants } from 'node:zlib';
const gzipAsync = promisify(gzip);
const statusCodes = {
  400: 'VALIDATION',
  401: 'AUTH_REQUIRED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'METHOD_NOT_ALLOWED',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  415: 'UNSUPPORTED_MEDIA_TYPE',
  429: 'RATE_LIMITED',
  500: 'INTERNAL',
  502: 'UNAVAILABLE',
  503: 'UNAVAILABLE',
  504: 'UNAVAILABLE',
};
const methods = new Map();
for (const route of [
  'health',
  'live',
  'ready',
  'auth/me',
  'auth/mfa/status',
  'trending',
  'football/public',
  'football',
  'catalog',
  'admin/live-status',
  'admin/model-readiness',
  'admin/prediction-inputs',
  'admin/overview',
  'assistant/status',
  'assistant/providers',
  'projections',
  'forecast',
]) {
  methods.set('/api/' + route, 'GET');
}
for (const route of [
  'auth/register',
  'auth/login',
  'auth/logout',
  'auth/logout-all',
  'auth/request-verification',
  'auth/verify-email',
  'auth/request-reset',
  'auth/reset-password',
  'auth/change-password',
  'auth/mfa/start',
  'auth/mfa/enable',
  'auth/mfa/disable',
  'assistant',
  'assistant/providers/select',
  'assistant/providers/refresh',
  'assistant/helper/code',
  'assistant/helper/remove',
  'leagues/join',
  'admin/catalog',
  'admin/model-config',
  'admin/simulate',
]) {
  methods.set('/api/' + route, 'POST');
}
for (const route of [
  'leagues',
  'sheets',
  'notifications',
  'board-notes',
  'watchlist',
]) {
  methods.set('/api/' + route, 'GET, POST');
}
const playerResearchRoute = /^\/api\/players\/([a-zA-Z0-9_-]{1,64})\/research$/;
const sharedStatsRoute = /^\/api\/stats\/(nfl-[0-9a-f-]{10,40})$/;
const leagueActionRoute = /^\/api\/leagues\/[^/]+\/([^/]+)$/;
const cookieSessionRe = /(?:^|;\s*)pb_session=([a-f0-9]+)/;
const leagueGetActions = new Set(['draft-state', 'season', 'season-export', 'reports', 'workspace']);
const leagueGetPostActions = new Set(['claims', 'waiver-deadline', 'player-comments', 'messages']);
const leaguePostActions = new Set([
  'draft-start',
  'draft-pick',
  'draft-control',
  'draft-queue',
  'season-create',
  'stat-import',
  'stat-activate',
  'playoffs',
  'playoff-advance',
  'season-archive',
  'season-rollover',
  'roster-adjust',
  'resolve',
  'message-report',
  'report-resolve',
  'block-member',
  'lineup',
  'week-lock',
  'drop',
  'message-delete',
  'trades',
  'trade-action',
  'claim-cancel',
  'claim-edit',
  'roster-format',
  'reserve-authorize',
]);
const noSessionRoutes = new Set([
  'GET /api/trending',
  'GET /api/football/public',
  'POST /api/auth/register',
  'POST /api/auth/login',
  'POST /api/auth/logout',
  'POST /api/auth/request-verification',
  'POST /api/auth/verify-email',
  'POST /api/auth/request-reset',
  'POST /api/auth/reset-password',
]);
function allowedMethods(route, preview) {
  if (preview && route === '/api/auth/dev-switch') return 'POST';
  if (playerResearchRoute.test(route) || sharedStatsRoute.test(route)) return 'GET';
  const action = leagueActionRoute.exec(route)?.[1];
  if (action) {
    if (leagueGetActions.has(action)) return 'GET';
    if (leagueGetPostActions.has(action)) return 'GET, POST';
    if (leaguePostActions.has(action)) return 'POST';
  }
  return methods.get(route);
}
const derive = promisify(scrypt),
  sha = (s) => createHash('sha256').update(s).digest('hex');
export async function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  return salt + ':' + Buffer.from(await derive(password, salt, 64)).toString('hex');
}
export async function checkPassword(password, encoded) {
  const [salt, hash] = encoded.split(':');
  const actual = Buffer.from(await derive(password, salt, 64));
  return timingSafeEqual(actual, Buffer.from(hash, 'hex'));
}
export async function createApi(
  db,
  {
    redis,
    role = 'all',
    draining = () => false,
    bucketCap = 50000,
    maxInFlight = Number(process.env.MAX_IN_FLIGHT || 128),
    origin = 'http://127.0.0.1:4173',
    allowLoopbackOrigins = !process.env.PUBLIC_ORIGIN,
    secure = false,
    devPreviewAuth = false,
    sendMail,
    mfaKey,
    footballFeed = redis ? createFootballFeed({redis}) : football,
    trendingFeed = redis ? createTrending({redis}) : getTrending,
    modelReadinessReader = readModelReadiness,
    playerResearch,
    nflData,
    assistantOptions = {},
  } = {},
) {
  // The shared preview identity must never own a personal helper.
  const isDevPreview = () => !helper && Boolean(devPreviewAuth) && process.env.NODE_ENV !== 'production';
  const loopback = /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.exec(origin);
  const aliases = new Set(
    loopback ? ['127.0.0.1', 'localhost', '[::1]'].map(host => 'http://' + host + (loopback[1] || '')) : [],
  );
  function acceptsOrigin(value) {
    return value === origin || (allowLoopbackOrigins && process.env.NODE_ENV !== 'production' &&
      !process.env.PUBLIC_ORIGIN && aliases.has(value));
  }
  // Player research is created further down; this closure only runs at request time.
  // Forecast snapshots use NFL (GSIS) IDs; research uses catalog IDs. Match by ID, then GSIS ID, then exact name.
  const readResearch = async (players) => {
    const feed = await footballFeed.get().catch(() => null);
    const season = Number(feed?.season) || new Date().getUTCFullYear(),
      week = Math.min(18, Math.max(1, Number(feed?.week) || 18));
    const catalog = await readPredictionCatalog(db),
      name = (s) =>
        String(s || '')
          .toLowerCase()
          .trim();
    const resolve = (p) =>
      catalog.find((c) => c.id === p.id)?.id ||
      catalog.find((c) => c.gsisId && c.gsisId === p.id)?.id ||
      (catalog.filter((c) => name(c.name) === name(p.name)).length === 1
        ? catalog.find((c) => name(c.name) === name(p.name)).id
        : null);
    return Promise.all(
      players.map((p) => {
        const id = resolve(p);
        return id ? research.get(id, { season, week }).catch(() => null) : null;
      }),
    );
  };
  const nfl = nflData || createNflData(db);
  const helper = createHelper(db, redis);
  const assistant = createAssistant(db, {
    readResearch, readTrending: trendingFeed, cliProviders: helper || createCliProviders(),
    // The model's current forecast when one is imported, otherwise the archived example.
    readSnapshot: async (source) =>
      (source !== 'sleeper' && await nfl.snapshot()) ||
      JSON.parse(await readFile(dataPath('projection-snapshot.json'), 'utf8')),
    ...assistantOptions,
  });
  const idleMs = Number(process.env.SESSION_IDLE_MS || 7200000);
  if (!Number.isSafeInteger(idleMs) || idleMs <= 0) throw Error('Invalid SESSION_IDLE_MS');
  if (!Number.isSafeInteger(maxInFlight) || maxInFlight < 1) throw Error('Invalid MAX_IN_FLIGHT');
  let nextPurge = 0,
    inFlight = 0;
  async function sessionUser(token, now) {
    if (!token) return null;
    const hash = sha(token);
    const user = await one(
      `SELECT u.id,u.email,u.role,u.verified,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id
   WHERE s.hash=? AND s.expires>? AND (s.last_seen IS NULL OR s.last_seen>?)`,
      hash,
      now,
      now - idleMs,
    );
    if (user && (user.last_seen === null || now - user.last_seen >= 60000)) {
      await run('UPDATE sessions SET last_seen=? WHERE hash=?', now, hash);
    }
    return user;
  }
  const fail = (status, message, code = statusCodes[status]) => {
    throw Object.assign(new Error(message), { status, code });
  };
  const rateLimit = createRateLimit(redis, bucketCap, fail);
  const { one, all, run, transaction } = db;
  const audit = (actor, action, detail) =>
    run(
      'INSERT INTO audit(actor,action,detail,created,league) VALUES(?,?,?,?,?)',
      actor,
      action,
      JSON.stringify(detail),
      Date.now(),
      detail?.league ?? null,
    );
  const index = await createCatalogIndex(db);
  const workspace = createLeagueWorkspace(db, {
    index,
    one,
    all,
    run,
    fail,
    transaction,
    audit,
    noDraft: (id) => engine.noDraft(id),
    pendingAllowed: (id) => engine.pendingAllowed(id),
    notify: (...args) => engine.notify(...args),
  });
  const live = createLiveDrafts({db, redis, acceptsOrigin, cookieSessionRe, rateLimit, idleMs});
  const engine = createLeagueEngine(db, { publishDraft: live.publish, index, one, all, run, fail, transaction, audit });
  const catalog = createPlayerCatalog(db, { index, one, all, run, fail, transaction, audit });
  const research = playerResearch || createPlayerResearch({ db, redis, footballFeed });
  const identity = createIdentity(db, {
    one,
    all,
    run,
    fail,
    transaction,
    audit,
    hashPassword,
    checkPassword,
    sendMail,
    origin,
    mfaKey,
  });
  const safeUser = (u) =>
    u ? { id: u.id, email: u.email, role: u.role, verified: !!u.verified } : null;
  async function body(req, route) {
    const limit = route === '/api/admin/catalog' || route.endsWith('/stat-import') ? 524288 : 65536;
    if (Number(req.headers['content-length']) > limit) fail(413, 'Request too large');
    const chunks = [];
    let bytes = 0;
    function append(chunk) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bytes += buffer.length;
      if (bytes > limit) fail(413, 'Request too large');
      chunks.push(buffer);
    }
    if (typeof req.on !== 'function') {
      for await (const chunk of req) append(chunk);
    } else {
      // Leaving an IncomingMessage async iterator early destroys the socket before we can send 413.
      await new Promise((resolve, reject) => {
        if (req.aborted || req.destroyed)
          return reject(Object.assign(new Error('Request aborted'), { status: 400 }));
        if (req.readableEnded) return resolve();
        function cleanup() {
          req.off('data', onData);
          req.off('end', onEnd);
          req.off('error', onError);
          req.off('aborted', onAborted);
          req.off('close', onClose);
        }
        function onData(chunk) {
          try {
            append(chunk);
          } catch (error) {
            req.pause();
            onError(error);
          }
        }
        function onEnd() {
          cleanup();
          resolve();
        }
        function onError(error) {
          cleanup();
          reject(error);
        }
        function onAborted() {
          onError(Object.assign(new Error('Request aborted'), { status: 400 }));
        }
        function onClose() {
          if (req.readableEnded) onEnd();
          else onAborted();
        }
        req.once('end', onEnd);
        req.once('error', onError);
        req.once('aborted', onAborted);
        req.once('close', onClose);
        req.on('data', onData);
      });
    }
    let value;
    try {
      value = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8') || '{}');
    } catch {
      fail(400, 'Invalid JSON', 'INVALID_JSON');
    }
    if (!value || typeof value !== 'object' || Array.isArray(value))
      fail(400, 'JSON object required', 'VALIDATION');
    return value;
  }
  async function slate(params, prediction = false) {
    const message = prediction
      ? 'Choose a regular-season year and week'
      : 'Choose a valid regular-season year and week';
    let season = params.has('season') ? Number(params.get('season')) : null;
    let week = params.has('week') ? Number(params.get('week')) : null;
    const validSeason = (n) =>
      Number.isInteger(n) && n >= 2000 && n <= (prediction ? 2100 : new Date().getUTCFullYear());
    const validWeek = (n) => Number.isInteger(n) && n >= 1 && n <= 18;
    if ((season !== null && !validSeason(season)) || (week !== null && !validWeek(week)))
      fail(400, message);
    let feed;
    if (prediction || season === null || week === null) {
      try {
        feed = await footballFeed.get();
      } catch {
        feed = null;
      }
      season ??= Number(feed?.season);
      week ??= Number(feed?.week);
      if (!validSeason(season) || !validWeek(week))
        fail(503, 'Football feed is unavailable', 'UNAVAILABLE');
    }
    return { season, week, feed };
  }
  // Sleeper add/drop counts across all Sleeper leagues. playbookId is set only when the
  // Sleeper ID matches a Playbook catalog player, so the UI can open that player's card.
  async function getTrending({ send }) {
    let trends;
    try {
      trends = await trendingFeed();
    } catch {
      fail(503, 'Sleeper trending data is unavailable right now.');
    }
    const bySleeper = new Map(
      (await readPredictionCatalog(db))
        .filter((p) => p.sleeperId)
        .map((p) => [String(p.sleeperId), p.id]),
    );
    const tag = (list) =>
      list.map((p) => ({ ...p, playbookId: bySleeper.get(String(p.id)) ?? null }));
    const { time, ...rest } = trends;
    return send(200, { ...rest, adds: tag(trends.adds), drops: tag(trends.drops) });
  }

  async function getPublicFootball({ send }) {
    const feed = await footballFeed.get();
    const identities = (await readPredictionCatalog(db))
      .filter((p) => SAMPLE_TEAMS.includes(p.team))
      .map(({ id, sleeperId, position, team }) => ({ id, sleeperId, position, team }));
    return send(200, { ...feed, identities });
  }

  async function ensureDevPreviewUser(role) {
    const email = role === 'ADMIN' ? 'admin@local.playbook' : 'user@local.playbook';
    const account = await one('SELECT * FROM users WHERE email=?', email);
    if (account && account.role === role && account.verified) return account;
    const password = await hashPassword(randomBytes(32).toString('hex'));
    if (account) {
      await run('UPDATE users SET role=?, verified=1, password=? WHERE id=?', role, password, account.id);
      return one('SELECT * FROM users WHERE email=?', email);
    }
    await run(
      `INSERT INTO users(id,email,password,role,verified,created) VALUES(?,?,?,?,1,?)
       ON CONFLICT(email) DO UPDATE SET role=excluded.role, verified=1, password=excluded.password`,
      randomUUID(), email, password, role, Date.now(),
    );
    return one('SELECT * FROM users WHERE email=?', email);
  }

  async function issueDevSession(account, res, oldToken) {
    const session = randomBytes(32).toString('hex'), created = Date.now();
    await transaction(async () => {
      if (oldToken) await run('DELETE FROM sessions WHERE hash=?', sha(oldToken));
      await run(
        'INSERT INTO sessions(hash,user_id,expires,created,last_seen) VALUES(?,?,?,?,?)',
        sha(session), account.id, created + 8 * 3600000, created, created,
      );
    });
    res.setHeader(
      'Set-Cookie',
      `pb_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secure ? '; Secure' : ''}`,
    );
  }

  async function switchDevRole({ req, route, res, token, user, send }) {
    if (!isDevPreview()) fail(404, 'Not found');
    const payload = await body(req, route);
    if (payload.role !== 'ADMIN' && payload.role !== 'USER') fail(400, 'Choose ADMIN or USER');
    const account = await ensureDevPreviewUser(payload.role);
    await issueDevSession(account, res, token);
    await audit(account.id, 'dev_role_switch', { role: payload.role, from: user?.id ?? null });
    return getAccount({ user: account, send });
  }

  const listLeaguesAuthSql = `
    WITH auth AS (
      SELECT u.id,s.last_seen FROM sessions s JOIN users u ON u.id=s.user_id
      WHERE s.hash=? AND s.expires>? AND (s.last_seen IS NULL OR s.last_seen>?)
    )
    SELECT a.id AS _uid,a.last_seen AS _last_seen,
      coalesce((
        SELECT json_agg(
          CASE WHEN l.owner_id=a.id
            THEN json_build_object('id',l.id,'name',l.name,'owner_id',l.owner_id,'code',l.code,'settings',l.settings::json,'simulation',l.simulation,'faab',m.faab,'manager',true)
            ELSE json_build_object('id',l.id,'name',l.name,'owner_id',l.owner_id,'settings',l.settings::json,'simulation',l.simulation,'faab',m.faab,'manager',false)
          END
        )
        FROM leagues l JOIN members m ON m.league_id=l.id WHERE m.user_id=a.id
      ),'[]'::json)::text AS payload
    FROM auth a`;
  const signedOutAccountJson = JSON.stringify({ user: null, emailDelivery: identity.emailDelivery });
  function getAccount({ user, send }) {
    if (isDevPreview())
      return send(200, { user: safeUser(user), emailDelivery: identity.emailDelivery, devPreviewAuth: true });
    if (!user) return send.raw(200, signedOutAccountJson);
    return send(200, { user: safeUser(user), emailDelivery: identity.emailDelivery });
  }

  const publicRoutes = new Map([
    ['GET /api/trending', getTrending],
    ['GET /api/football/public', getPublicFootball],
    ['GET /api/auth/me', getAccount],
  ]);

  async function register({ req, route, now, send }) {
    const payload = await body(req, route),
      email = String(payload.email || '')
        .trim()
        .toLowerCase(),
      password = String(payload.password || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254)
      fail(400, 'Enter a valid email address');
    if (password.length < 8 || password.length > 128)
      fail(400, 'Use a password with 8–128 characters');
    const encoded = await hashPassword(password);
    await run(
      'INSERT INTO users(id,email,password,created) VALUES(?,?,?,?) ON CONFLICT(email) DO NOTHING',
      randomUUID(),
      email,
      encoded,
      now,
    );
    return send(202, {
      message: identity.emailDelivery
        ? 'Registration received. Request a verification code from Account to verify your email.'
        : 'Registration received. Email delivery is not configured; use the local verification command for test accounts.',
    });
  }

  async function login({ req, res, route, token, send }) {
    const payload = await body(req, route),
      email = String(payload.email || '')
        .trim()
        .toLowerCase(),
      password = String(payload.password || '');
    if (password.length > 128) fail(400, 'Invalid password');
    const account = await one('SELECT * FROM users WHERE email=?', email);
    const encoded = account?.password || '0'.repeat(32) + ':' + '0'.repeat(128);
    if (!(await checkPassword(password, encoded)) || !account)
      fail(401, 'Email or password is incorrect');
    if (!account.verified)
      fail(
        403,
        'Verify this local test account before signing in. Email delivery is not configured.',
      );
    await identity.checkSecondFactor(account, payload.code);
    if (
      process.env.NODE_ENV === 'production' &&
      account.role === 'ADMIN' &&
      !await one('SELECT 1 FROM mfa WHERE owner=? AND enabled=1', account.id)
    )
      fail(403, 'Enroll ADMIN MFA before enabling production', 'ADMIN_MFA_REQUIRED');
    const session = randomBytes(32).toString('hex'),
      created = Date.now();
    if (token) await run('DELETE FROM sessions WHERE hash=?', sha(token));
    await run(
      'INSERT INTO sessions(hash,user_id,expires,created,last_seen) VALUES(?,?,?,?,?)',
      sha(session),
      account.id,
      created + 8 * 3600000,
      created,
      created,
    );
    res.setHeader(
      'Set-Cookie',
      `pb_session=${session}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secure ? '; Secure' : ''}`,
    );
    return send(200, { user: safeUser(account) });
  }

  async function logout({ req, res, route, user, token, send }) {
    if (route === '/api/auth/logout-all') {
      if (!user && !isDevPreview()) fail(401, 'Sign in to use your account');
      await body(req, route);
      const target = user || await one('SELECT id FROM users WHERE email=?', 'user@local.playbook');
      if (target) for (const table of ['sessions', 'helper_devices']) await run(`DELETE FROM ${table} WHERE user_id=?`, target.id);
    } else if (token) await run('DELETE FROM sessions WHERE hash=?', sha(token));
    res.setHeader(
      'Set-Cookie',
      `pb_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`,
    );
    return send(200, { ok: true });
  }

  const authRoutes = new Map([
    ['POST /api/auth/dev-switch', switchDevRole],
    ['POST /api/auth/register', register],
    ['POST /api/auth/login', login],
    ['POST /api/auth/logout', logout],
    ['POST /api/auth/logout-all', logout],
  ]);

  async function getLiveStatus({ send }) {
    return send(200, await readLiveStatus());
  }

  function getModelReadiness({ url, send }) {
    if (url.search)
      fail(
        400,
        'This diagnostic uses a fixed server-owned snapshot; query parameters are not supported',
      );
    let context;
    try {
      const selection = selectArtifact();
      if (selection.context !== fallbackContext) context = selection.context;
      return send(200, {
        diagnosticSnapshot: true,
        ...modelReadinessReader(selection.context, selection),
      });
    } catch {
      return send(503, {
        error: 'Model readiness snapshot is unavailable',
        code: 'MODEL_READINESS_ARTIFACT_UNAVAILABLE',
        diagnosticSnapshot: true,
        ...context,
      });
    }
  }

  async function getPredictionInputs({ url, send }) {
    const { season, week, feed } = await slate(url.searchParams, true);
    const asOf = new Date().toISOString();
    return send(
      200,
      buildPredictionInputs({
        catalog: await readPredictionCatalog(db),
        feed,
        season,
        week,
        asOf,
        cutoff: asOf,
      }),
    );
  }

  async function getFootball({ send }) {
    return send(200, await footballFeed.get());
  }

  async function getAssistantStatus({ user, send }) {
    return send(200, await assistant.status(user));
  }

  async function getProviders({ user, send }) {
    return send(200, await assistant.providers(user));
  }

  async function selectProvider({ req, route, user, send }) {
    const result = await assistant.selectProvider(user, await body(req, route));
    await audit(user.id, 'assistant.provider.select', result.active);
    return send(200, result);
  }

  async function refreshProviders({ req, route, user, send }) {
    await body(req, route);
    return send(200, await assistant.refreshProviders(user));
  }

  async function manageHelper({ req, route, user, send }) {
    if (!helper) fail(404, 'Helper disabled.');
    if (['user@local.playbook', 'admin@local.playbook'].includes(user.email)) fail(403, 'Use your personal account.');
    const data = await body(req, route);
    if (route.endsWith('/code')) return send(200, await helper.issue(user));
    await helper.remove(user, data.id);
    return send(200, await assistant.providers(user));
  }

  async function askAssistant({ req, res, route, user, send }) {
    const controller = new AbortController();
    res.once?.('close', () => controller.abort());
    return send(200, await assistant.answer(user, await body(req, route), controller.signal));
  }

  async function getProjections({ send }) {
    try {
      return send(200, JSON.parse(await readFile(dataPath('projection-snapshot.json'), 'utf8')));
    } catch {
      fail(503, 'Projection snapshot not connected');
    }
  }

  async function getForecast({ url, send }) {
    const { season, week } = await slate(url.searchParams);
    const found = await nfl.forecast(season, week);
    if (!found) return send(200, null);
    found.gzip ??= await gzipAsync(found.json);
    return send.raw(200, found.json, found.gzip);
  }

  async function listLeagues({ user, send }) {
    return send(
      200,
      (await all(
        'SELECT l.*,m.faab FROM leagues l JOIN members m ON m.league_id=l.id WHERE m.user_id=?',
        user.id,
      )).map((l) => ({
        ...l,
        settings: JSON.parse(l.settings),
        code: l.owner_id === user.id ? l.code : undefined,
        manager: l.owner_id === user.id,
      })),
    );
  }

  async function createLeague({ req, route, user, send }) {
    const payload = await body(req, route),
      name = String(payload.name || '').trim();
    if (name.length < 3 || name.length > 80) fail(400, 'League name must have 3–80 characters');
    const budget = Number(payload.faab ?? 100);
    if (!Number.isInteger(budget) || budget < 0 || budget > 10000)
      fail(400, 'FAAB budget must be 0–10000');
    const id = randomUUID(),
      code = randomBytes(6).toString('hex');
    await transaction(async () => {
      await run(
        'INSERT INTO leagues VALUES(?,?,?,?,?,0)',
        id,
        name,
        user.id,
        code,
        JSON.stringify({ scoring: 'PPR', faab: budget, teams: 12 }),
      );
      await run('INSERT INTO members VALUES(?,?,?)', id, user.id, budget);
      await audit(user.id, 'league.create', { id });
    });
    return send(201, { id, code });
  }

  async function joinLeague({ req, route, user, send }) {
    const payload = await body(req, route),
      leagueRow = await one(
        'SELECT * FROM leagues WHERE code=? AND simulation=0',
        String(payload.code || ''),
      );
    if (!leagueRow) fail(404, 'Invite code not found');
    await transaction(async () => {
      if (!await one('SELECT 1 FROM members WHERE league_id=? AND user_id=?', leagueRow.id, user.id)) {
        if (
          await one('SELECT 1 FROM drafts WHERE league=?', leagueRow.id) ||
          await one('SELECT 1 FROM seasons WHERE league=?', leagueRow.id)
        )
          fail(409, 'Membership is frozen after drafting or scheduling begins');
        if (
          (await one('SELECT count(*) AS n FROM members WHERE league_id=?', leagueRow.id)).n >=
          leagueLimits(leagueRow).maxTeams
        )
          fail(409, 'League is full');
        await run(
          'INSERT INTO members VALUES(?,?,?)',
          leagueRow.id,
          user.id,
          JSON.parse(leagueRow.settings).faab,
        );
      }
    }, 'league:' + leagueRow.id);
    return send(200, { id: leagueRow.id });
  }

  const accountRoutes = new Map([
    ['GET /api/admin/live-status', getLiveStatus],
    ['GET /api/admin/model-readiness', getModelReadiness],
    ['GET /api/admin/prediction-inputs', getPredictionInputs],
    ['GET /api/football', getFootball],
    ['GET /api/assistant/status', getAssistantStatus],
    ['GET /api/assistant/providers', getProviders],
    ['POST /api/assistant/providers/select', selectProvider],
    ['POST /api/assistant/providers/refresh', refreshProviders],
    ['POST /api/assistant/helper/code', manageHelper],
    ['POST /api/assistant/helper/remove', manageHelper],
    ['POST /api/assistant', askAssistant],
    ['GET /api/projections', getProjections],
    ['GET /api/forecast', getForecast],
    ['GET /api/leagues', listLeagues],
    ['POST /api/leagues', createLeague],
    ['POST /api/leagues/join', joinLeague],
  ]);

  async function listSheets({ user, send }) {
    return send(
      200,
      (await all('SELECT name,players FROM sheets WHERE user_id=?', user.id)).map((s) => ({
        ...s,
        players: JSON.parse(s.players),
      })),
    );
  }

  async function saveSheet({ req, route, user, send }) {
    const payload = await body(req, route);
    if (
      typeof payload.name !== 'string' ||
      payload.name.length < 1 ||
      payload.name.length > 60 ||
      !Array.isArray(payload.players) ||
      payload.players.length > 1000 ||
      payload.players.some((p) => typeof p !== 'string' || p.length > 60)
    )
      fail(400, 'Invalid cheat sheet');
    await run(
      'INSERT INTO sheets VALUES(?,?,?) ON CONFLICT(user_id,name) DO UPDATE SET players=excluded.players',
      user.id,
      payload.name,
      JSON.stringify([...new Set(payload.players)]),
    );
    return send(200, { ok: true });
  }

  async function getOverview({ send }) {
    return send(200, {
      users: (await one('SELECT count(*) n FROM users')).n,
      leagues: (await one('SELECT count(*) n FROM leagues')).n,
      audit: await all('SELECT action,detail,created FROM audit ORDER BY id DESC LIMIT 30'),
      configs: await all('SELECT version,config,created FROM model_configs ORDER BY id DESC LIMIT 10'),
    });
  }

  async function saveModelConfig({ req, route, user, now, send }) {
    const payload = await body(req, route);
    if (
      !/^[a-z0-9._-]{1,60}$/i.test(payload.version || '') ||
      typeof payload.notes !== 'string' ||
      payload.notes.length > 2000
    )
      fail(400, 'Provide a version and notes');
    await transaction(async () => {
      if (await one('SELECT 1 FROM model_configs WHERE version=?', payload.version))
        fail(409, 'Version already exists');
      await run(
        'INSERT INTO model_configs(actor,version,config,created) VALUES(?,?,?,?)',
        user.id,
        payload.version,
        JSON.stringify({ notes: payload.notes, status: 'DRAFT_NOT_TRAINED' }),
        now,
      );
      await audit(user.id, 'model.config.draft', { version: payload.version });
    });
    return send(201, { status: 'DRAFT_NOT_TRAINED' });
  }

  async function simulateLeague({ req, route, user, now, send }) {
    const payload = await body(req, route),
      n = Number(payload.teams ?? 12);
    if (!Number.isInteger(n) || n < 2 || n > 12) fail(400, 'Use 2–12 teams');
    const result = await transaction(async () => {
      const id = randomUUID();
      await run(
        'INSERT INTO leagues VALUES(?,?,?,?,?,1)',
        id,
        'Simulation ' + new Date(now).toISOString(),
        user.id,
        randomBytes(6).toString('hex'),
        JSON.stringify({ scoring: 'PPR', faab: 100, teams: n }),
      );
      await run('INSERT INTO members VALUES(?,?,?)', id, user.id, 100);
      await audit(user.id, 'simulation.create', { id, teams: n });
      return {
        id,
        teams: n,
        simulation: true,
        status: 'Sandbox league created; participants not provisioned',
      };
    });
    return send(201, result);
  }

  const remainingRoutes = new Map([
    ['GET /api/sheets', listSheets],
    ['POST /api/sheets', saveSheet],
    ['GET /api/admin/overview', getOverview],
    ['POST /api/admin/model-config', saveModelConfig],
    ['POST /api/admin/simulate', simulateLeague],
  ]);

  const api = (req, res, url) => traceRequest(req, res, async () => {
    const acceptEncoding = req.headers['accept-encoding'];
    const start = performance.now();
    let failure;
    metrics.httpInFlight.inc();
    let pattern = 'other', statusCode = 500;
    const canGzip =
      typeof acceptEncoding === 'string' &&
      /gzip/i.test(acceptEncoding) &&
      !/\bgzip\s*;\s*q\s*=\s*0(?:\.0+)?(?:\s*,|\s*$)/i.test(acceptEncoding);
    let sent = false;
    let pendingSend = null;
    let counted = false;
    const writePayload = (code, payload, precompressed) => {
      if (sent || res.destroyed || res.writableEnded) return;
      sent = true;
      statusCode = code;
      const headers = { 'Content-Type': 'application/json', 'Cache-Control': (code === 200 && send.cacheControl) || 'no-store' };
      if (code === 413) {
        headers.Connection = 'close';
        headers['Content-Length'] = Buffer.byteLength(payload);
        res.writeHead(code, headers);
        const socket = req.socket || res.socket;
        const close = () => {
          req.pause?.();
          if (!socket || socket.destroyed) return;
          socket.end?.();
          const timeout = setTimeout(() => socket.destroy?.(), 500).unref();
          socket.once?.('close', () => clearTimeout(timeout));
        };
        if (!res.write || req.complete) return res.end(payload, close);
        // Node destroys Connection: close sockets on finish. Flush the complete response
        // now and briefly discard in-flight bytes to avoid a TCP reset on Windows.
        let done = false;
        function finish() {
          if (done) return;
          done = true;
          clearTimeout(timer);
          req.off?.('end', finish);
          req.off?.('aborted', finish);
          req.off?.('close', finish);
          req.off?.('error', finish);
          res.off?.('close', finish);
          res.off?.('error', finish);
          if (socket && !socket.destroyed) req.once?.('error', () => {});
          if (res.destroyed || res.writableEnded) close();
          else res.end(close);
        }
        try {
          res.write(payload);
        } catch {
          return close();
        }
        const timer = setTimeout(finish, 250).unref();
        req.once?.('end', finish);
        req.once?.('aborted', finish);
        req.once?.('close', finish);
        req.once?.('error', finish);
        res.once?.('close', finish);
        res.once?.('error', finish);
        req.resume?.();
        return;
      }
      if (canGzip && precompressed) {
        headers['Content-Encoding'] = 'gzip';
        headers.Vary = 'Accept-Encoding';
        headers['Content-Length'] = precompressed.length;
        res.writeHead(code, headers);
        res.end(precompressed);
        return;
      }
      if (canGzip && payload.length >= 1024) {
        pendingSend = gzipAsync(payload, { level: zlibConstants.Z_BEST_SPEED }).then(
          (compressed) => {
            if (res.destroyed || res.writableEnded) return;
            headers['Content-Encoding'] = 'gzip';
            headers.Vary = 'Accept-Encoding';
            headers['Content-Length'] = compressed.length;
            res.writeHead(code, headers);
            res.end(compressed);
          },
          () => {
            if (res.destroyed || res.writableEnded) return;
            res.writeHead(code, headers);
            res.end(payload);
          },
        );
        return;
      }
      headers['Content-Length'] = Buffer.byteLength(payload);
      res.writeHead(code, headers);
      res.end(payload);
    };
    const send = (code, value) => {
      if (code >= 500 && value.error && !value.diagnosticSnapshot) value = { ...value, requestId: requestId() };
      writePayload(code, JSON.stringify(value));
    };
    send.raw = (code, jsonString, precompressed) => writePayload(code, jsonString, precompressed);
    send.gzip = canGzip;
    try {
      const route = url.pathname,
        method = req.method;
      const preview = isDevPreview();
      const allow = allowedMethods(route, preview);
      if (allow) pattern = route;
      if (role === 'worker' && !['/api/health', '/api/live', '/api/ready'].includes(route))
        fail(404, 'Endpoint not found');
      if (!allow && (preview || route.startsWith('/api/leagues/'))) fail(404, 'Endpoint not found');
      if (allow && allow !== method && (!allow.includes(',') || !allow.split(', ').includes(method)))
        fail(405, 'Method not allowed');
      if (route === '/api/live') return send(200, { ok: true });
      if (route === '/api/health' || route === '/api/ready') {
        const worker = {
          lastTickAt,
          ok: role === 'web' || (workerState === 'healthy' && lastTickAt !== null && Date.now() - lastTickAt <= 30000),
        };
        let ok = false;
        try {
          ok = !draining() && !!(await one('SELECT 1 AS ok')).ok && !draining();
        } catch {}
        if (route === '/api/ready') return send(ok ? 200 : 503, { ok });
        ok &&= worker.ok;
        return send(ok ? 200 : 503, { ok, storage: db.embedded ? 'postgres-embedded' : 'postgres', worker });
      }
      if (inFlight >= maxInFlight) {
        metrics.httpShed.inc();
        summarize('http.overload', { status: 503 });
        res.setHeader?.('Retry-After', '1');
        return send(503, { error: 'The service is busy. Try again shortly.', code: 'UNAVAILABLE' });
      }
      inFlight++;
      counted = true;
      if (!['GET', 'HEAD'].includes(method)) {
        if (!acceptsOrigin(req.headers.origin)) fail(403, 'Request origin rejected', 'ORIGIN_REJECTED');
        if (!req.headers['content-type']?.startsWith('application/json'))
          fail(415, 'JSON required');
      }
      const now = Date.now();
      const token = cookieSessionRe.exec(req.headers.cookie || '')?.[1];
      await rateLimit(req, route, now, token);
      if (route.startsWith('/api/leagues') || route.startsWith('/api/assistant') || route === '/api/admin/catalog')
        await index.refresh(method === 'POST');
      const researchRoute = playerResearchRoute.exec(route);
      if (researchRoute && method === 'GET') {
        if ([...url.searchParams.keys()].some((k) => !['season', 'week'].includes(k)))
          fail(400, 'Only season and week are supported');
        const { season, week } = await slate(url.searchParams);
        return send(200, await research.get(researchRoute[1], { season, week }));
      }
      const key = method + ' ' + route;
      if (method === 'GET' && token) {
        let hash;
        const getSession = () => {
          hash ??= sha(token);
          return {
            hash,
            now,
            idleCutoff: now - idleMs,
            touch: (lastSeen) =>
              lastSeen === null || now - lastSeen >= 60000
                ? run('UPDATE sessions SET last_seen=? WHERE hash=?', now, hash)
                : undefined,
          };
        };
        if (route === '/api/leagues') {
          const s = getSession();
          const row = await one(listLeaguesAuthSql, s.hash, now, s.idleCutoff);
          if (row) {
            await s.touch(row._last_seen);
            return send.raw(200, row.payload);
          }
          if (!preview) fail(401, 'Sign in to use your account');
        } else if (await engine.fastRead({ route, url, getSession, send, preview })) {
          return;
        } else if (await workspace.fastRead({ route, url, getSession, send, preview })) {
          return;
        }
      }
      let user = noSessionRoutes.has(key) ? null : await sessionUser(token, now);
      const publicHandler = publicRoutes.get(key);
      const needsSession = route.startsWith('/api/auth/')
        ? route === '/api/auth/me' ||
          route === '/api/auth/change-password' || route.startsWith('/api/auth/mfa/')
        : !publicHandler;
      if (preview && !user && needsSession) {
        user = await ensureDevPreviewUser('USER');
        await issueDevSession(user, res, token);
      }
      const request = { req, res, route, url, user, token, now, send };
      if (publicHandler) return await publicHandler(request);
      if (await identity.handle({ route, method, user, body: () => body(req, route), send }))
        return;
      const authHandler = authRoutes.get(key);
      if (authHandler) return await authHandler(request);
      if (!user) fail(401, 'Sign in to use your account');
      if (route.startsWith('/api/admin') && user.role !== 'ADMIN')
        fail(403, 'ADMIN access required');
      if (
        route.startsWith('/api/admin') &&
        process.env.NODE_ENV === 'production' &&
        !await one('SELECT 1 FROM mfa WHERE owner=? AND enabled=1', user.id)
      )
        fail(403, 'ADMIN MFA enrollment required', 'ADMIN_MFA_REQUIRED');
      const sharedStats = sharedStatsRoute.exec(route);
      if (sharedStats) return await engine.sendSharedStats(sharedStats[1], send);
      const accountHandler = accountRoutes.get(key);
      if (accountHandler) return await accountHandler(request);
      if (await catalog.handle({ route, method, user, body: () => body(req, route), send })) return;
      if (await engine.handle({ route, method, user, body: () => body(req, route), url, send }))
        return;
      if (await workspace({ route, method, user, body: () => body(req, route), url, send })) return;
      const remainingHandler = remainingRoutes.get(key);
      if (remainingHandler) return await remainingHandler(request);
      fail(404, 'Endpoint not found');
    } catch (error) {
      const status = error.status || 500;
      if (!error.status) failure = error;
      if (status === 405) res.setHeader('Allow', allowedMethods(url.pathname, isDevPreview()) || 'POST');
      send(status, {
        error: error.status ? error.message : 'Request failed',
        code: (error.status && error.code) || statusCodes[status] || 'INTERNAL',
      });
    } finally {
      if (pendingSend) await pendingSend;
      if (counted) inFlight--;
      const ms = Math.round(performance.now() - start);
      if (statusCode >= 500 || ms > 1000) {
        const route = pattern.replace(/^\/api\/(leagues|players|stats)\/[^/]+/, '/api/$1/:id');
        const fields = { route, status: statusCode, ms };
        if (statusCode === 503) {
          if (counted || pattern === '/api/health' || pattern === '/api/ready') summarize('http.unavailable', fields);
        } else if (statusCode >= 500) log('error', 'http.failed', { ...fields, error: failure });
        else log('warn', 'http.slow', fields);
      }
      observeRequest(req.method, pattern, statusCode, start);
    }
  });
  let lastTickAt = null,
    workerState = 'starting',
    ticking = null;
  api.engine = engine;
  async function runTick(jobs) {
    const now = Date.now();
    try {
      if (now >= nextPurge) {
        await run('DELETE FROM sessions WHERE expires<=? OR last_seen<=?', now, now - idleMs);
        nextPurge = now + 60000;
      }
      await index.refresh();
      await (jobs || engine).tick();
      workerState = 'healthy';
    } catch (error) {
      workerState = 'degraded';
      throw error;
    } finally {
      lastTickAt = Date.now();
    }
  }
  /** Fetches finished NFL stats and the newest model forecast. Kept apart from league work: it waits on other sites. */
  api.refreshNfl = () => nfl.refresh();
  /** Runs due league work. A call made while one is running waits for that one. */
  api.tick = (jobs) =>
    (ticking ??= runTick(jobs).finally(() => {
      ticking = null;
    }));
  api.attachDrafts = server => {
    const stop = live.attach(server, helper);
    return () => { helper?.close(); stop(); };
  };
  return api;
}
