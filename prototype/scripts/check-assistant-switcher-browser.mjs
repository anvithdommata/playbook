// Playwright browser verification for Assistant CLI Provider Switcher & Connect your AI states:
// 1. Signed-out #account & Assistant drawer: 0 HTTP 401 requests, 0 console/page errors, no BYOM/API-key text.
// 2. Signed-in CLI active matrix: 390, 1280, and 1920 (dark & light), real pointer clicks,
//    switching CLI/model/effort/LangChain, focus preservation, live cross-panel sync, 0 .op-skel.
// 3. Mode 'none' + CLI available (local): Account & Drawer show Connect your AI + hints + Re-check,
//    Gemini hidden when available:false, real pointer click on Re-check works.
// 4. Mode 'none' + hosted (localCliEnabled:false, langchain.available:false): Account & Drawer show hosted
//    Connect your AI copy, no dead Re-check button, Gemini hidden, other routes work normally with 0 errors.
// 5. Drawer 409 NO_AI_CONNECTED: shows calm Option E connect state (no red error), keeps typed question
//    in #assistant-question, link to Account present, input stays usable for free local answers (200).
// 6. Regressions preserved: S7/S11 concurrent & rapid cross-panel switching + failure reconciliation,
//    S8 mid-question switch attribution, failed load + Retry recovery, 409 PROVIDER_UNAVAILABLE revert & sync.
// 7. Guard: ZERO requests to removed routes (/api/assistant/model*, /api/assistant/connect/openrouter*, openrouter-callback*).
// 8. Optional SHOTS_DIR saves Account & Drawer screenshots at 1280 & 390 for all 3 states.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { launchBrowser, startApp } from './check-lib-browser.mjs';

const shotsDir = process.env.SHOTS_DIR || '';
if (shotsDir) await mkdir(shotsDir, { recursive: true });

function makeProvidersFixture({ langchainAvailable = true, langchainConfigured = true } = {}) {
  return {
    localCliEnabled: true,
    active: { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'low' },
    cliProviders: [
      {
        id: 'claude',
        label: 'Claude Code',
        cli: 'claude',
        efforts: ['low', 'medium', 'high'],
        loginHint: 'claude auth login',
        models: [
          { id: 'claude-opus-5-6', label: 'Opus 5.6' },
          { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
          { id: 'claude-haiku-5-5', label: 'Haiku 5.5' },
        ],
        installed: true,
        version: '2.1.348',
        auth: 'authenticated',
        authDetail: 'claude.ai pro firstParty',
        usable: true,
        hint: null,
      },
      {
        id: 'codex',
        label: 'Codex CLI',
        cli: 'codex',
        efforts: ['low', 'medium', 'high'],
        loginHint: 'codex login',
        models: [
          { id: '', label: 'Default model' },
          { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
          { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' },
        ],
        installed: true,
        version: '0.114.0',
        auth: 'authenticated',
        authDetail: 'ChatGPT',
        usable: true,
        hint: null,
      },
      {
        id: 'agy',
        label: 'Antigravity (AGY)',
        cli: 'agy',
        efforts: ['low', 'medium', 'high'],
        loginHint: 'agy login',
        models: [
          { id: 'gemini-4-neon', label: 'Gemini Neon' },
          { id: 'gemini-4-carbon', label: 'Gemini Carbon' },
        ],
        installed: true,
        version: '1.4.2',
        auth: 'unauthenticated',
        authDetail: null,
        usable: false,
        hint: 'Sign in: agy login',
      },
    ],
    langchain: {
      available: langchainAvailable,
      configured: langchainAvailable && langchainConfigured,
      model: 'gemini-3.1-flash-lite',
      thinking: 'low',
    },
  };
}

function makeNoneLocalFixture() {
  return {
    localCliEnabled: true,
    active: { mode: 'none', provider: null, model: null, effort: null },
    cliProviders: [
      {
        id: 'claude',
        label: 'Claude Code',
        cli: 'claude',
        efforts: ['low', 'medium', 'high'],
        loginHint: 'claude auth login',
        models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6' }],
        installed: true,
        version: '2.1.348',
        auth: 'unauthenticated',
        authDetail: null,
        usable: false,
        hint: 'Sign in: claude auth login',
      },
      {
        id: 'codex',
        label: 'Codex CLI',
        cli: 'codex',
        efforts: ['low', 'medium', 'high'],
        loginHint: 'codex login',
        models: [{ id: '', label: 'Default model' }],
        installed: false,
        version: null,
        auth: 'uninstalled',
        authDetail: null,
        usable: false,
        hint: 'Install Codex CLI',
      },
      {
        id: 'agy',
        label: 'Antigravity (AGY)',
        cli: 'agy',
        efforts: ['low', 'medium', 'high'],
        loginHint: 'agy login',
        models: [{ id: 'gemini-4-neon', label: 'Gemini Neon' }],
        installed: true,
        version: '1.4.2',
        auth: 'unauthenticated',
        authDetail: null,
        usable: false,
        hint: 'Sign in: agy login',
      },
    ],
    langchain: { available: false, configured: false, model: 'gemini-3.1-flash-lite', thinking: 'low' },
  };
}

function makeNoneHostedFixture() {
  return {
    localCliEnabled: false,
    active: { mode: 'none', provider: null, model: null, effort: null },
    cliProviders: [],
    langchain: { available: false, configured: false, model: 'gemini-3.1-flash-lite', thinking: 'low' },
  };
}

function makeStatusFrom(prov) {
  const active = prov.active || { mode: 'none', provider: null, model: null, effort: null };
  const cli = (prov.cliProviders || []).find((p) => p.id === active.provider);
  const own = active.mode === 'cli';
  const none = active.mode === 'none';
  return {
    configured: own ? !!cli?.usable : none ? false : !!(prov.langchain?.available && prov.langchain?.configured),
    mode: active.mode,
    provider: own ? (cli?.label || active.provider) : none ? null : 'Playbook (Gemini)',
    model: own ? active.model : none ? null : prov.langchain.model,
    ownModel: own,
    thinking: none ? null : (active.effort || 'low'),
    activeProvider: active.provider,
    activeModel: active.model,
    activeEffort: active.effort,
    localCliEnabled: prov.localCliEnabled,
    cliProviders: prov.cliProviders,
    minuteRequestLimit: own || none ? null : 10,
    globalDailyRequestLimit: own || none ? null : 1000,
    maxConcurrent: own || none ? null : 2,
    maxOutputTokens: own || none ? null : 1200,
    dailyRequestLimit: own || none ? null : 50,
    tokens: none
      ? null
      : {
          share: 20,
          fiveHour: { limit: 50000, used: 10000, remaining: 40000 },
          week: { limit: 500000, used: 25000, remaining: 475000 },
        },
  };
}

async function realClick(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, 'Target for real pointer click must be visible');
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.waitForTimeout(45);
  await page.mouse.up();
}

async function auditSurface(page, selector, { mobile, label }) {
  return page.evaluate(({ selector, mobile, label }) => {
    const root = document.querySelector(selector);
    if (!root) return { missing: true, label };
    const visible = (e) => {
      if (!e || !e.offsetParent || !e.getClientRects().length) return false;
      const st = getComputedStyle(e);
      return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity) > 0;
    };
    const controls = root.querySelectorAll('button, a[href], select, input:not([type=hidden]), textarea, [role=button]');
    const smallTargets = [];
    const unnamed = [];
    const unlabeled = [];
    for (const e of controls) {
      if (!visible(e)) continue;
      if (e.matches('button, a[href], [role=button]')) {
        if (!(e.getAttribute('aria-label') || e.textContent.trim() || e.title)) unnamed.push(e.outerHTML.slice(0, 80));
      }
      if (e.matches('input, select, textarea')) {
        if (!(e.labels?.length || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby'))) unlabeled.push(e.outerHTML.slice(0, 80));
      }
      if (mobile) {
        const rect = e.getBoundingClientRect();
        if (Math.min(rect.width, rect.height) < 39.5) {
          smallTargets.push(`${e.tagName.toLowerCase()}.${e.className || '-'}(${Math.round(rect.width)}x${Math.round(rect.height)})`);
        }
      }
    }
    const rootRect = root.getBoundingClientRect();
    return {
      missing: false,
      label,
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
      rootOverflow: root.scrollWidth - root.clientWidth,
      rootExceedsViewport: rootRect.right > innerWidth + 1,
      opSkelCount: root.querySelectorAll('.op-skel').length,
      smallTargets,
      unnamed,
      unlabeled,
    };
  }, { selector, mobile, label });
}

async function openAssistantDrawer(page, mobile) {
  if (!mobile) {
    await realClick(page, page.locator('#assistant-trigger'));
  } else {
    await page.evaluate(() => document.querySelector('#assistant-trigger')?.click());
  }
  await page.locator('.drawer #assistant-switcher').waitFor({ timeout: 5000 });
}

const REMOVED_ROUTE_RE = /\/api\/assistant\/(model|connect\/openrouter)|openrouter-callback/;

const browser = await launchBrowser();
const app = await startApp();
const removedRouteHits = [];

try {
  // 1. Signed-out check: 0 HTTP 401 requests, 0 console/page errors, no BYOM/API-key text
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript(() => {
      sessionStorage.setItem('playbook-opening-reveal', 'seen');
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
      localStorage.setItem('playbook-theme', 'dark');
    });
    const page = await ctx.newPage();
    const unauthorized = [];
    const errors = [];
    page.on('request', (req) => { if (REMOVED_ROUTE_RE.test(req.url())) removedRouteHits.push(req.url()); });
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    page.on('response', (r) => {
      if (r.status() === 401) unauthorized.push(`${r.request().method()} ${new URL(r.url()).pathname}`);
    });

    await page.goto(`${app.url}/#account`, { waitUntil: 'networkidle' });
    await page.locator('#assistant-model-panel').waitFor({ timeout: 5000 });
    await page.waitForFunction(() => /Sign in to connect/i.test(document.querySelector('#assistant-model-panel')?.textContent || ''));
    const acctSignedOut = await page.locator('#assistant-model-panel').textContent();
    assert.ok(!/BYOM|OpenRouter|API|connected model/i.test(acctSignedOut || ''), `Signed-out Account leaked removed copy: ${acctSignedOut}`);

    await openAssistantDrawer(page, false);
    await page.waitForFunction(() => /Sign in to connect/i.test(document.querySelector('#assistant-switcher')?.textContent || ''));
    const statusText = await page.locator('#assistant-status').textContent();
    assert.match(statusText || '', /Sign in/i);

    assert.deepEqual(unauthorized, [], `Expected 0 HTTP 401 requests when signed out, got: ${unauthorized.join(', ')}`);
    assert.deepEqual(errors, [], `Expected 0 console/page errors when signed out, got: ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 2. Signed-in CLI active matrix: 390, 1280, and 1920 (dark & light) + full real-pointer interactive flow
  for (const [theme, vwLabel, width, height] of [
    ['dark', '1280', 1280, 800],
    ['light', '1280', 1280, 800],
    ['dark', '390', 390, 844],
    ['light', '390', 390, 844],
    ['dark', '1920', 1920, 960],
  ]) {
    const mobile = width < 500;
    const providersState = makeProvidersFixture({ langchainAvailable: true, langchainConfigured: true });
    const selectPosts = [];
    providersState.devices = [
      {id:'aabbcc', created:Date.now(), connected:true},
      {id:'112233', created:Date.now(), connected:false},
    ];
    let refreshCount = 0;

    const ctx = await browser.newContext({
      viewport: { width, height },
      isMobile: mobile,
      hasTouch: mobile,
      reducedMotion: 'reduce',
    });
    await ctx.addInitScript((t) => {
      sessionStorage.setItem('playbook-opening-reveal', 'seen');
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
      localStorage.setItem('playbook-theme', t);
    }, theme);

    const unexpectedApi = [];
    await ctx.route('**/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      if (REMOVED_ROUTE_RE.test(p)) removedRouteHits.push(`${req.method()} ${p}`);
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

      if (p === '/api/auth/me') return json({ user: { id: 'u1', email: 'coach@example.test', role: 'USER' }, emailDelivery: false });
      if (p === '/api/auth/mfa/status') return json({ enabled: false, configured: false, emailDelivery: false });
      if (p === '/api/leagues') return json([{ id: 'lg1', name: '12-Team PPR League', manager: true, faab: 100 }]);
      if (p === '/api/assistant/helper/code' && req.method() === 'POST')
        return json({code:'AABBCCDD-112233445566', expires:Date.now()+300000});
      if (p === '/api/assistant/helper/remove' && req.method() === 'POST') {
        const {id} = req.postDataJSON();
        providersState.devices = providersState.devices.filter(d=>d.id!==id);
        return json(providersState);
      }
      if (p === '/api/assistant/providers' && req.method() === 'GET') return json(providersState);
      if (p === '/api/assistant/status' && req.method() === 'GET') return json(makeStatusFrom(providersState));
      if (p === '/api/assistant/providers/select' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        selectPosts.push(body);
        if (body.mode === 'cli') {
          const cli = providersState.cliProviders.find((c) => c.id === body.provider);
          if (!cli || !cli.usable) return json({ error: cli?.hint || 'Selected CLI is unavailable', code: 'PROVIDER_UNAVAILABLE' }, 409);
          providersState.active = { mode: 'cli', provider: body.provider, model: body.model ?? '', effort: body.effort || 'low' };
        } else if (body.mode === 'langchain') {
          providersState.active = { mode: 'langchain', provider: 'gemini', model: providersState.langchain.model, effort: providersState.langchain.thinking };
        } else {
          return json({ error: 'Invalid assistant mode.', code: 'VALIDATION' }, 400);
        }
        return json(providersState);
      }
      if (p === '/api/assistant/providers/refresh' && req.method() === 'POST') {
        refreshCount++;
        return json(providersState);
      }
      unexpectedApi.push(`${req.method()} ${p}`);
      return json({ error: `Unexpected unmocked API route: ${req.method()} ${p}` }, 500);
    });

    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

    await page.goto(`${app.url}/#account`, { waitUntil: 'networkidle' });
    await page.locator('#assistant-model-panel .am-cli-card').first().waitFor({ timeout: 5000 });

    const pair = page.locator('#am-pair');
    await pair.press('Enter');
    await page.getByText('AABBCCDD-112233445566').waitFor({timeout:5000});
    assert.ok(await pair.evaluate(el=>document.activeElement===el));
    const computers = page.getByRole('region',{name:'Your computers'});
    assert.ok((await computers.textContent()).includes('node helper/playbook-helper.mjs ' + app.url));
    assert.match(await computers.textContent(), /Connected.*Disconnected/s);
    await computers.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
    for (const button of await computers.getByRole('button').all()) await button.click({trial:true,timeout:3000});
    if (shotsDir) await computers.screenshot({path:`${shotsDir}/computers-${theme}-${vwLabel}.png`});

    // Confirm zero BYOM/OpenRouter/API-key UI anywhere
    const acctText = await page.locator('#assistant-model-panel').textContent();
    assert.ok(!/BYOM|OpenRouter|API key|Save key/i.test(acctText || ''), `BYOM text leaked on Account: ${acctText}`);

    const acctAudit = await auditSurface(page, '#assistant-model-panel', { mobile, label: `account ${theme} ${vwLabel}` });
    assert.equal(acctAudit.missing, false);
    assert.ok(acctAudit.pageOverflow <= 1, `Account page overflow ${acctAudit.pageOverflow}px on ${theme} ${vwLabel}`);
    assert.ok(acctAudit.rootOverflow <= 1, `Account panel overflow ${acctAudit.rootOverflow}px on ${theme} ${vwLabel}`);
    assert.equal(acctAudit.opSkelCount, 0);
    assert.deepEqual(acctAudit.unnamed, []);
    assert.deepEqual(acctAudit.unlabeled, []);
    assert.deepEqual(acctAudit.smallTargets, []);

    const remove = page.locator('[data-am-remove="112233"]');
    await remove.press('Enter');
    await remove.waitFor({state:'detached',timeout:5000});
    await page.waitForFunction(()=>document.activeElement?.id==='am-pair');
    assert.equal(await computers.locator('[data-am-remove]').count(),1);

    const agyCard = page.locator('[data-am-cli-card="agy"]');
    assert.match(await agyCard.textContent(), /Sign in: agy login/);
    assert.equal(await page.locator('[data-am-cli-use="agy"]').isDisabled(), true);

    if (shotsDir && theme === 'dark' && (vwLabel === '1280' || vwLabel === '390')) {
      await page.evaluate(() => {
        const el = document.querySelector('#assistant-model-panel');
        if (el) window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - 84));
      });
      await page.screenshot({ path: `${shotsDir}/account-cli-active-${vwLabel}.png`, fullPage: false });
    }

    await openAssistantDrawer(page, mobile);
    await page.locator('#asw-provider').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('#asw-provider option[value="byom"]').count(), 0, 'BYOM option must not exist in drawer');

    const drawerAudit = await auditSurface(page, '.drawer', { mobile, label: `drawer ${theme} ${vwLabel}` });
    assert.equal(drawerAudit.missing, false);
    assert.ok(drawerAudit.pageOverflow <= 1, `Drawer page overflow ${drawerAudit.pageOverflow}px on ${theme} ${vwLabel}`);
    assert.ok(drawerAudit.rootOverflow <= 1, `Drawer overflow ${drawerAudit.rootOverflow}px on ${theme} ${vwLabel}`);
    assert.deepEqual(drawerAudit.unnamed, []);
    assert.deepEqual(drawerAudit.unlabeled, []);
    assert.deepEqual(drawerAudit.smallTargets, []);

    const agyOptDisabled = await page.locator('#asw-provider option[value="cli:agy"]').evaluate((o) => o.disabled);
    assert.equal(agyOptDisabled, true);

    if (shotsDir && theme === 'dark' && (vwLabel === '1280' || vwLabel === '390')) {
      await page.screenshot({ path: `${shotsDir}/drawer-cli-active-${vwLabel}.png`, fullPage: false });
    }

    if (theme === 'dark' && vwLabel === '1280') {
      // Switch provider -> model -> effort with focus preservation
      await page.locator('#asw-provider').focus();
      await page.locator('#asw-provider').selectOption('cli:codex');
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('Codex CLI') && !document.querySelector('#asw-provider')?.disabled);
      assert.deepEqual(selectPosts.at(-1), { mode: 'cli', provider: 'codex', model: '', effort: 'low' });
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'asw-provider');

      await page.locator('#asw-model').focus();
      await page.locator('#asw-model').selectOption('gpt-6.3-astra');
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('GPT-6.3 Astra') && !document.querySelector('#asw-model')?.disabled);
      assert.deepEqual(selectPosts.at(-1), { mode: 'cli', provider: 'codex', model: 'gpt-6.3-astra', effort: 'low' });
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'asw-model');

      await page.locator('#asw-effort').selectOption('high');
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('high effort'));
      assert.deepEqual(selectPosts.at(-1), { mode: 'cli', provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' });
      assert.match(await page.locator('#assistant-model-panel .am-active-pill').textContent() || '', /Codex CLI · GPT-6\.3 Astra · High effort/);

      // Switch to LangChain backup -> fresh /assistant/status loads token limits, Effort hides
      await page.locator('#asw-provider').selectOption('langchain');
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('40,000 of 50,000'));
      assert.deepEqual(selectPosts.at(-1), { mode: 'langchain' });
      assert.equal(await page.locator('#asw-effort').evaluate((el) => !!el.closest('[hidden]')), true);

      // Switch back to CLI -> old limit/token numbers clear immediately
      await page.locator('#asw-provider').selectOption('cli:claude');
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('Claude Code') && !document.querySelector('#assistant-limits')?.textContent.includes('40,000'));

      // Real pointer click on drawer Refresh
      const prevRefresh = refreshCount;
      await realClick(page, page.locator('[data-asw-refresh]'));
      await page.waitForFunction(() => document.querySelector('#assistant-switcher')?.textContent.includes('CLI providers re-checked'));
      assert.equal(refreshCount, prevRefresh + 1);

      await realClick(page, page.locator('.drawer [data-close-drawer]'));
      await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });

      // Account panel focus preservation + real pointer click on Use & Re-check CLIs
      await page.locator('[data-am-cli-model="claude"]').focus();
      await page.locator('[data-am-cli-model="claude"]').selectOption('claude-sonnet-5-5');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-am-cli-model')), 'claude');
      await page.locator('[data-am-cli-effort="claude"]').focus();
      await page.locator('[data-am-cli-effort="claude"]').selectOption('medium');
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-am-cli-effort')), 'claude');
      await realClick(page, page.locator('[data-am-cli-use="claude"]'));
      await page.waitForFunction(() => /Claude Code · Sonnet 5\.5 · Medium effort/.test(document.querySelector('#assistant-model-panel .am-active-pill')?.textContent || ''));
      assert.deepEqual(selectPosts.at(-1), { mode: 'cli', provider: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' });

      const beforeAcctRefresh = refreshCount;
      await realClick(page, page.locator('[data-am-refresh]'));
      await page.waitForFunction(() => /CLI provider status refreshed/.test(document.querySelector('#assistant-model-panel')?.textContent || ''));
      assert.equal(refreshCount, beforeAcctRefresh + 1);
      assert.equal(selectPosts.some((p) => p.provider === 'agy'), false);
    }

    assert.deepEqual(unexpectedApi, [], `${theme} ${vwLabel} unexpected API calls: ${unexpectedApi.join(', ')}`);
    assert.deepEqual(errors, [], `${theme} ${vwLabel} console/page errors: ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 3. Mode 'none' + CLI available (local) AND Mode 'none' + hosted AND Gemini hidden when available:false
  //    Tested at 390, 1280, and 1920 with real pointer clicks + 409 NO_AI_CONNECTED keeping typed question + free local 200!
  for (const scenario of ['none-local', 'none-hosted']) {
    for (const [vwLabel, width, height] of [['1280', 1280, 800], ['390', 390, 844], ['1920', 1920, 960]]) {
      const mobile = width < 500;
      const providersState = scenario === 'none-local' ? makeNoneLocalFixture() : makeNoneHostedFixture();
      let refreshCount = 0;
      const unexpectedApi = [];

      const ctx = await browser.newContext({
        viewport: { width, height },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: 'reduce',
      });
      await ctx.addInitScript(() => {
        sessionStorage.setItem('playbook-opening-reveal', 'seen');
        localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
        localStorage.setItem('playbook-theme', 'dark');
      });

      await ctx.route('**/api/**', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const p = url.pathname;
        if (REMOVED_ROUTE_RE.test(p)) removedRouteHits.push(`${req.method()} ${p}`);
        const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

        if (p === '/api/auth/me') return json({ user: { id: 'u1', email: 'coach@example.test', role: 'USER' }, emailDelivery: false });
        if (p === '/api/auth/mfa/status') return json({ enabled: false, configured: false, emailDelivery: false });
        if (p === '/api/leagues') return json([{ id: 'lg1', name: '12-Team PPR League', manager: true, faab: 100 }]);
        if (p === '/api/football/public') return json({ games: [], identities: [] });
        if (p === '/api/trending') return json({ added: [], dropped: [] });
        if (p === '/api/assistant/providers' && req.method() === 'GET') return json(providersState);
        if (p === '/api/assistant/status' && req.method() === 'GET') return json(makeStatusFrom(providersState));
        if (p === '/api/assistant/providers/refresh' && req.method() === 'POST') {
          refreshCount++;
          return json(providersState);
        }
        if (p === '/api/assistant' && req.method() === 'POST') {
          const body = JSON.parse(req.postData() || '{}');
          if (/trending/i.test(body.question || '')) {
            return json({
              answer: 'Top trending NFL players right now (free local answer).',
              mode: 'trending',
              model: null,
              provider: null,
            });
          }
          return json({ error: 'Connect your AI to use the assistant.', code: 'NO_AI_CONNECTED' }, 409);
        }
        unexpectedApi.push(`${req.method()} ${p}`);
        return json({ error: `Unexpected unmocked API route: ${req.method()} ${p}` }, 500);
      });

      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error' && !/status of 409/.test(m.text())) errors.push(`console: ${m.text()}`);
      });

      await page.goto(`${app.url}/#account`, { waitUntil: 'networkidle' });
      await page.locator('#assistant-model-panel .am-connect-card').waitFor({ timeout: 5000 });

      const checkConnectCardGeometry = async (themeLabel) => {
        const g = await page.evaluate(() => {
          const card = document.querySelector('#assistant-model-panel .am-connect-card');
          if (!card) return { missing: true };
          const cs = getComputedStyle(card);
          const cr = card.getBoundingClientRect();
          const h3 = card.querySelector('h3');
          const lede = card.querySelector('p.am-lede');
          const btn = card.querySelector('[data-am-refresh]');
          const h3r = h3 ? h3.getBoundingClientRect() : null;
          const lr = lede ? lede.getBoundingClientRect() : null;
          const br = btn ? btn.getBoundingClientRect() : null;
          return {
            missing: false,
            borders: {
              top: parseFloat(cs.borderTopWidth),
              right: parseFloat(cs.borderRightWidth),
              bottom: parseFloat(cs.borderBottomWidth),
              left: parseFloat(cs.borderLeftWidth),
            },
            paddings: {
              top: parseFloat(cs.paddingTop),
              right: parseFloat(cs.paddingRight),
              bottom: parseFloat(cs.paddingBottom),
              left: parseFloat(cs.paddingLeft),
            },
            ledeText: lede ? lede.textContent.trim() : '',
            h3Insets: h3r ? {
              top: h3r.top - cr.top,
              left: h3r.left - cr.left,
              right: cr.right - h3r.right,
              bottom: cr.bottom - h3r.bottom,
            } : null,
            ledeBottomInset: lr ? cr.bottom - lr.bottom : null,
            btnInsets: br ? {
              top: br.top - cr.top,
              left: br.left - cr.left,
              right: cr.right - br.right,
              bottom: cr.bottom - br.bottom,
            } : null,
          };
        });
        assert.equal(g.missing, false, `${scenario} ${themeLabel} ${vwLabel}: .am-connect-card missing`);
        for (const side of ['top', 'right', 'bottom', 'left']) {
          assert.ok(g.borders[side] >= 1, `${scenario} ${themeLabel} ${vwLabel}: .am-connect-card border-${side} ${g.borders[side]}px < 1px`);
          assert.ok(g.paddings[side] >= 12, `${scenario} ${themeLabel} ${vwLabel}: .am-connect-card padding-${side} ${g.paddings[side]}px < 12px`);
        }
        assert.ok(g.h3Insets, `${scenario} ${themeLabel} ${vwLabel}: .am-connect-card h3 missing`);
        for (const side of ['top', 'left', 'right', 'bottom']) {
          assert.ok(g.h3Insets[side] >= 12, `${scenario} ${themeLabel} ${vwLabel}: h3 ${side} inset ${g.h3Insets[side].toFixed(1)}px < 12px`);
        }
        assert.ok(g.ledeBottomInset >= 12, `${scenario} ${themeLabel} ${vwLabel}: lede bottom inset ${g.ledeBottomInset?.toFixed?.(1)}px < 12px`);
        assert.ok(!/^Connect your AI\./.test(g.ledeText), `${scenario} ${themeLabel} ${vwLabel}: .am-connect-card body must not repeat "Connect your AI.": ${g.ledeText}`);
        if (scenario === 'none-local') {
          assert.ok(g.btnInsets, `${scenario} ${themeLabel} ${vwLabel}: [data-am-refresh] missing`);
          for (const side of ['top', 'left', 'right', 'bottom']) {
            assert.ok(g.btnInsets[side] >= 12, `${scenario} ${themeLabel} ${vwLabel}: [data-am-refresh] ${side} inset ${g.btnInsets[side].toFixed(1)}px < 12px`);
          }
        } else {
          assert.equal(g.btnInsets, null, `${scenario} ${themeLabel} ${vwLabel}: hosted card must not render [data-am-refresh]`);
        }
      };

      const acctText = await page.locator('#assistant-model-panel').textContent();
      assert.match(acctText || '', /No AI connected/);
      assert.ok(!/LangChain|Gemini API backup|shared model|BYOM|OpenRouter|API key|GOOGLE_API_KEY|\.env/i.test(acctText || ''), `${scenario} Account leaked forbidden text: ${acctText}`);
      assert.equal(await page.locator('#assistant-model-panel [data-am-use-langchain]').count(), 0, `${scenario} Account must hide LangChain backup`);
      if (scenario === 'none-local') {
        assert.match(acctText || '', /Sign in to Claude Code, Codex or Antigravity on this computer, then re-check\./);
        assert.match(acctText || '', /Sign in: claude auth login/);
        assert.equal(await page.locator('#assistant-model-panel [data-am-refresh]').count(), 1);
      } else {
        assert.match(acctText || '', /Using your own Claude, Codex or Antigravity plan isn’t available on the hosted site yet\. The rest of Playbook works normally\./);
        assert.equal(await page.locator('#assistant-model-panel [data-am-refresh]').count(), 0, 'Hosted Account must have no dead Re-check button');
      }

      // Check .am-connect-card geometry & surface audit in both dark and light themes at 390, 1280, and 1920
      await checkConnectCardGeometry('dark');
      const acctAudit = await auditSurface(page, '#assistant-model-panel', { mobile, label: `${scenario} account dark ${vwLabel}` });
      assert.ok(acctAudit.pageOverflow <= 1 && acctAudit.rootOverflow <= 1, `${scenario} account dark overflow at ${vwLabel}`);
      assert.deepEqual(acctAudit.smallTargets, []);

      if (shotsDir && (vwLabel === '1280' || vwLabel === '390')) {
        await page.evaluate(() => {
          const el = document.querySelector('#assistant-model-panel');
          if (el) window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - 84));
        });
        await page.screenshot({ path: `${shotsDir}/account-${scenario}-${vwLabel}.png`, fullPage: false });
      }

      await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
      await page.waitForTimeout(30);
      await checkConnectCardGeometry('light');
      const acctLightAudit = await auditSurface(page, '#assistant-model-panel', { mobile, label: `${scenario} account light ${vwLabel}` });
      assert.ok(acctLightAudit.pageOverflow <= 1 && acctLightAudit.rootOverflow <= 1, `${scenario} account light overflow at ${vwLabel}`);
      assert.deepEqual(acctLightAudit.smallTargets, []);
      await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
      await page.waitForTimeout(30);

      // Open drawer & check Connect your AI state + 409 NO_AI_CONNECTED keeping typed question + free local 200
      await openAssistantDrawer(page, mobile);
      await page.locator('#assistant-switcher .asw-bar.is-connect').waitFor({ timeout: 5000 });
      const swText = await page.locator('#assistant-switcher').textContent();
      assert.ok(!/LangChain|Gemini API backup|shared model|BYOM|OpenRouter|API key|GOOGLE_API_KEY|\.env/i.test(swText || ''), `${scenario} Drawer leaked forbidden text: ${swText}`);
      assert.equal(
        await page.locator('#assistant-switcher a[href="#account"]').count(),
        scenario === 'none-local' ? 1 : 0,
        `${scenario} drawer Open Account button count mismatch`,
      );
      assert.equal(await page.locator('#assistant-switcher [data-asw-refresh]').count(), scenario === 'none-local' ? 1 : 0);
      if (scenario === 'none-local') {
        assert.equal(await page.locator('#assistant-status').textContent(), 'Connect your AI to use the assistant.');
        assert.match(await page.locator('#assistant-limits').textContent() || '', /connect your AI in Account/i);
        assert.match(await page.locator('#assistant-intro-setup').textContent() || '', /manage your AI setup in Account/i);
      } else {
        assert.equal(
          await page.locator('#assistant-status').textContent(),
          'AI analysis isn’t available on the hosted site yet · free local answers work.',
        );
        assert.equal(
          await page.locator('#assistant-limits').textContent(),
          "Fantasy football only · free local answers work · AI analysis isn't available on the hosted site yet",
        );
        const introSetupText = await page.locator('#assistant-intro-setup').textContent() || '';
        assert.match(introSetupText, /hosted site yet/i);
        assert.ok(!/in account|connect[^.]*account|open account/i.test(introSetupText), `Hosted intro must not tell users to connect in Account: ${introSetupText}`);
        assert.ok(!/open account/i.test(swText || ''), `Hosted drawer switcher must not show Open Account: ${swText}`);
      }

      const drawerAudit = await auditSurface(page, '.drawer', { mobile, label: `${scenario} drawer ${vwLabel}` });
      assert.ok(drawerAudit.pageOverflow <= 1 && drawerAudit.rootOverflow <= 1, `${scenario} drawer overflow at ${vwLabel}`);
      assert.deepEqual(drawerAudit.smallTargets, []);

      if (shotsDir && (vwLabel === '1280' || vwLabel === '390')) {
        await page.screenshot({ path: `${shotsDir}/drawer-${scenario}-${vwLabel}.png`, fullPage: false });
      }

      // Send a question that triggers 409 NO_AI_CONNECTED -> calm connect card (no red error), typed question kept in input!
      const typedQ = 'Should I trade Justin Jefferson for Bijan Robinson?';
      await page.locator('#assistant-question').fill(typedQ);
      await realClick(page, page.locator('#assistant-form button'));
      await page.locator('#messages [data-assistant-connect-notice]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#assistant-question').inputValue(), typedQ, `${scenario} (${vwLabel}): 409 NO_AI_CONNECTED must keep the typed question in #assistant-question`);
      assert.equal(await page.locator('#messages .is-error').count(), 0, `${scenario} (${vwLabel}): 409 NO_AI_CONNECTED must NOT render red .is-error`);
      assert.equal(
        await page.locator('#messages [data-assistant-connect-notice] a[href="#account"]').count(),
        scenario === 'none-local' ? 1 : 0,
        `${scenario} (${vwLabel}): 409 connect notice Open Account link count mismatch`,
      );
      assert.equal(
        await page.locator('#messages [data-assistant-connect-notice] [data-asw-refresh]').count(),
        scenario === 'none-local' ? 1 : 0,
        `${scenario} (${vwLabel}): 409 connect notice Re-check button count mismatch`,
      );
      const noticeBodyText = await page.locator('#messages [data-assistant-connect-notice] p').first().textContent() || '';
      assert.ok(!/^Connect your AI\./.test(noticeBodyText.trim()), `${scenario} (${vwLabel}): 409 notice body must not repeat "Connect your AI.": ${noticeBodyText}`);
      assert.equal(await page.locator('#assistant-question').isDisabled(), false, 'Input must stay usable after 409 NO_AI_CONNECTED');

      if (shotsDir && vwLabel === '1280') {
        const shotTag = scenario === 'none-local' ? 'local' : 'hosted';
        await page.screenshot({ path: `${shotsDir}/drawer-409-${shotTag}-1280.png`, fullPage: false });
      }

      // Free local answer still returns 200 cleanly from the same input
      await page.locator('#assistant-question').fill('Which NFL players are trending?');
      await realClick(page, page.locator('#assistant-form button'));
      await page.waitForFunction(() => /Top trending NFL players right now/.test(document.querySelector('#messages')?.textContent || ''), undefined, { timeout: 5000 });
      assert.match(await page.locator('#messages .assistant-meta').last().textContent() || '', /no AI tokens used/);

      // Close drawer and verify real click on Account Re-check CLIs when local
      if (scenario === 'none-local' && vwLabel === '1280') {
        await realClick(page, page.locator('.drawer [data-close-drawer]'));
        await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });
        await realClick(page, page.locator('#assistant-model-panel [data-am-refresh]'));
        await page.waitForFunction(() => /CLI provider status refreshed/.test(document.querySelector('#assistant-model-panel')?.textContent || ''));
        assert.equal(refreshCount, 1);
      }

      // Rest of Playbook works normally in mode 'none' (no blocked pages or errors)
      if (vwLabel === '1280') {
        await page.goto(`${app.url}/#players`, { waitUntil: 'networkidle' });
        await page.locator('#player-search').waitFor({ timeout: 5000 });
        await page.goto(`${app.url}/#team`, { waitUntil: 'networkidle' });
        await page.locator('[data-sample-page="team"]').waitFor({ timeout: 5000 });
      }

      assert.deepEqual(unexpectedApi, [], `${scenario} ${vwLabel} unexpected API calls: ${unexpectedApi.join(', ')}`);
      assert.deepEqual(errors, [], `${scenario} ${vwLabel} console/page errors: ${errors.join(' | ')}`);
      await ctx.close();
    }
  }

  // 4. Gemini hidden when langchain.available: false even with a CLI active
  {
    const providersState = makeProvidersFixture({ langchainAvailable: false, langchainConfigured: false });
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript(() => {
      sessionStorage.setItem('playbook-opening-reveal', 'seen');
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
      localStorage.setItem('playbook-theme', 'dark');
    });
    await ctx.route('**/api/**', async (route) => {
      const req = route.request();
      const p = new URL(req.url()).pathname;
      if (REMOVED_ROUTE_RE.test(p)) removedRouteHits.push(`${req.method()} ${p}`);
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (p === '/api/auth/me') return json({ user: { id: 'u1', email: 'coach@example.test', role: 'USER' }, emailDelivery: false });
      if (p === '/api/auth/mfa/status') return json({ enabled: false, configured: false, emailDelivery: false });
      if (p === '/api/leagues') return json([{ id: 'lg1', name: '12-Team PPR League', manager: true, faab: 100 }]);
      if (p === '/api/assistant/providers') return json(providersState);
      if (p === '/api/assistant/status') return json(makeStatusFrom(providersState));
      return json({}, 200);
    });
    const page = await ctx.newPage();
    await page.goto(`${app.url}/#account`, { waitUntil: 'networkidle' });
    await page.locator('#assistant-model-panel .am-cli-card').first().waitFor({ timeout: 5000 });
    assert.equal(await page.locator('#assistant-model-panel [data-am-use-langchain]').count(), 0, 'Account must hide LangChain when available:false');
    assert.ok(!/LangChain|Gemini API backup|shared model/i.test(await page.locator('#assistant-model-panel').textContent() || ''));
    await openAssistantDrawer(page, false);
    await page.locator('#asw-provider').waitFor({ timeout: 5000 });
    assert.equal(await page.locator('#asw-provider option[value="langchain"]').count(), 0, 'Drawer must hide LangChain option when available:false');
    await ctx.close();
  }

  // 5. Regressions preserved: S7/S11 concurrent & rapid switching, S8 mid-question switch, failed reload + Retry, 409 PROVIDER_UNAVAILABLE
  {
    const providersState = makeProvidersFixture({ langchainAvailable: true, langchainConfigured: true });
    const unexpectedApi = [];
    let holdSelect = null;
    let releaseSelect = null;
    let selectArrived = null;
    let holdAssistant = null;
    let releaseAssistant = null;
    let assistantArrived = null;
    let failInitialLoadOnce = true;
    let failSelectPredicate = null;

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript(() => {
      sessionStorage.setItem('playbook-opening-reveal', 'seen');
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
      localStorage.setItem('playbook-theme', 'dark');
    });

    await ctx.route('**/api/**', async (route) => {
      const req = route.request();
      const p = new URL(req.url()).pathname;
      if (REMOVED_ROUTE_RE.test(p)) removedRouteHits.push(`${req.method()} ${p}`);
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

      if (p === '/api/auth/me') return json({ user: { id: 'u1', email: 'coach@example.test', role: 'USER' }, emailDelivery: false });
      if (p === '/api/auth/mfa/status') return json({ enabled: false, configured: false, emailDelivery: false });
      if (p === '/api/leagues') return json([{ id: 'lg1', name: '12-Team PPR League', manager: true, faab: 100 }]);
      if (p === '/api/assistant/providers' && req.method() === 'GET') {
        if (failInitialLoadOnce) {
          failInitialLoadOnce = false;
          return json({ error: 'Database busy', code: 'UNAVAILABLE' }, 500);
        }
        return json(providersState);
      }
      if (p === '/api/assistant/status' && req.method() === 'GET') return json(makeStatusFrom(providersState));
      if (p === '/api/assistant/providers/select' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.mode === 'cli') {
          const cli = providersState.cliProviders.find((c) => c.id === body.provider);
          if (!cli || !cli.usable) return json({ error: cli?.hint || 'CLI unavailable', code: 'PROVIDER_UNAVAILABLE' }, 409);
        }
        if (holdSelect) {
          const gate = holdSelect;
          holdSelect = null;
          selectArrived?.();
          await gate;
        }
        if (failSelectPredicate && failSelectPredicate(body)) {
          const custom = failSelectPredicate(body);
          failSelectPredicate = null;
          if (custom && typeof custom === 'object') return json(custom.body, custom.status);
          return json({ error: 'Temporary save failure', code: 'UNAVAILABLE' }, 500);
        }
        const snapshot = structuredClone(providersState);
        if (body.mode === 'cli') {
          snapshot.active = { mode: 'cli', provider: body.provider, model: body.model ?? '', effort: body.effort || 'low' };
        } else {
          snapshot.active = { mode: 'langchain', provider: 'gemini', model: snapshot.langchain.model, effort: snapshot.langchain.thinking };
        }
        providersState.active = snapshot.active;
        return json(snapshot);
      }
      if (p === '/api/assistant' && req.method() === 'POST') {
        if (holdAssistant) {
          const gate = holdAssistant;
          holdAssistant = null;
          assistantArrived?.();
          await gate;
        }
        return json({
          answer: 'Justin Jefferson projects ahead of Garrett Wilson this week.',
          provider: 'Playbook (Gemini)',
          model: 'gemini-3.1-flash-lite',
          ownModel: false,
          thinking: 'low',
          usage: { inputTokens: 90, outputTokens: 30 },
          source: { season: 2026, week: 8, archived: true },
          tokens: {
            share: 20,
            fiveHour: { limit: 50000, used: 10120, remaining: 39880 },
            week: { limit: 500000, used: 25120, remaining: 474880 },
          },
        });
      }
      unexpectedApi.push(`${req.method()} ${p}`);
      return json({ error: `Unexpected unmocked API route: ${req.method()} ${p}` }, 500);
    });

    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !/status of (409|500)/.test(m.text())) errors.push(`console: ${m.text()}`);
    });

    // (a) Failed load + Retry recovery on Account panel
    await page.goto(`${app.url}/#account`, { waitUntil: 'networkidle' });
    await page.locator('#assistant-model-panel [data-am-reload]').waitFor({ timeout: 5000 });
    assert.match(await page.locator('#assistant-model-panel .am-note.is-error[role="alert"]').textContent() || '', /Database busy/);
    await realClick(page, page.locator('#assistant-model-panel [data-am-reload]'));
    await page.locator('#assistant-model-panel .am-cli-card').first().waitFor({ timeout: 5000 });

    await openAssistantDrawer(page, false);
    await page.locator('#asw-provider').waitFor({ timeout: 5000 });

    // (b) S7/S11: delayed /select + drawer reopen keeps busy + concurrent bidirectional cross-panel saves + failure reconciliation
    {
      let arrivedResolve;
      const arrived = new Promise((r) => { arrivedResolve = r; });
      selectArrived = arrivedResolve;
      holdSelect = new Promise((r) => { releaseSelect = r; });

      await page.locator('#asw-provider').selectOption('cli:codex');
      await arrived;
      assert.equal(await page.locator('#asw-provider').isDisabled(), true);

      await realClick(page, page.locator('.drawer [data-close-drawer]'));
      await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });
      await openAssistantDrawer(page, false);
      await page.locator('#asw-provider').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#asw-provider').isDisabled(), true);

      releaseSelect();
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('Codex CLI') && !document.querySelector('#asw-provider')?.disabled);

      // Concurrent Order 1: Drawer save #1 (cli:claude), queued Account save #2 (langchain) wins
      let arrivedResolve2;
      const arrived2 = new Promise((r) => { arrivedResolve2 = r; });
      selectArrived = arrivedResolve2;
      holdSelect = new Promise((r) => { releaseSelect = r; });
      await page.locator('#asw-provider').selectOption('cli:claude');
      await arrived2;
      await page.evaluate(() => { document.querySelector('#assistant-model-panel [data-am-use-langchain]')?.click(); });
      releaseSelect();
      await page.waitForFunction(() =>
        document.querySelector('#asw-provider')?.value === 'langchain' &&
        !document.querySelector('#asw-provider')?.disabled &&
        document.querySelector('#assistant-model-panel .am-active-pill')?.textContent.includes('LangChain')
      , undefined, { timeout: 5000 });

      // Concurrent Order 2 (reverse): Account save #1 (cli:codex), queued Drawer save #2 (cli:claude) wins
      let arrivedResolve2b;
      const arrived2b = new Promise((r) => { arrivedResolve2b = r; });
      selectArrived = arrivedResolve2b;
      holdSelect = new Promise((r) => { releaseSelect = r; });
      await page.evaluate(() => { document.querySelector('#assistant-model-panel [data-am-cli-use="codex"]')?.click(); });
      await arrived2b;
      await page.locator('#asw-provider').selectOption('cli:claude');
      releaseSelect();
      await page.waitForFunction(() =>
        document.querySelector('#asw-provider')?.value === 'cli:claude' &&
        !document.querySelector('#asw-provider')?.disabled &&
        document.querySelector('#assistant-model-panel .am-active-pill')?.textContent.includes('Claude Code')
      , undefined, { timeout: 5000 });

      // Failure reconciliation Direction 1: Drawer succeeds (cli:codex), queued Account fails (langchain) -> Account reconciles to codex
      let arrivedResolve3;
      const arrived3 = new Promise((r) => { arrivedResolve3 = r; });
      selectArrived = arrivedResolve3;
      holdSelect = new Promise((r) => { releaseSelect = r; });
      failSelectPredicate = (b) => b.mode === 'langchain';
      await page.locator('#asw-provider').selectOption('cli:codex');
      await arrived3;
      await page.evaluate(() => { document.querySelector('#assistant-model-panel [data-am-use-langchain]')?.click(); });
      releaseSelect();
      await page.waitForFunction(() =>
        document.querySelector('#asw-provider')?.value === 'cli:codex' &&
        !document.querySelector('#asw-provider')?.disabled &&
        document.querySelector('#assistant-model-panel .am-active-pill')?.textContent.includes('Codex CLI') &&
        /Temporary save failure/.test(document.querySelector('#assistant-model-panel .am-note.is-error')?.textContent || '')
      , undefined, { timeout: 5000 });

      // Failure reconciliation Direction 2: Account succeeds (langchain), queued Drawer fails (cli:claude) -> Drawer reconciles to langchain
      let arrivedResolve4;
      const arrived4 = new Promise((r) => { arrivedResolve4 = r; });
      selectArrived = arrivedResolve4;
      holdSelect = new Promise((r) => { releaseSelect = r; });
      failSelectPredicate = (b) => b.mode === 'cli' && b.provider === 'claude';
      await page.evaluate(() => { document.querySelector('#assistant-model-panel [data-am-use-langchain]')?.click(); });
      await arrived4;
      await page.locator('#asw-provider').selectOption('cli:claude');
      releaseSelect();
      await page.waitForFunction(() =>
        document.querySelector('#asw-provider')?.value === 'langchain' &&
        !document.querySelector('#asw-provider')?.disabled &&
        document.querySelector('#assistant-model-panel .am-active-pill')?.textContent.includes('LangChain') &&
        /Temporary save failure/.test(document.querySelector('#assistant-switcher .asw-feedback.is-error')?.textContent || '')
      , undefined, { timeout: 5000 });
    }

    // (c) S8: mid-question provider switch does not misattribute reply or overwrite newly switched CLI limits
    {
      assert.equal(await page.locator('#asw-provider').inputValue(), 'langchain');
      let qArrivedResolve;
      const qArrived = new Promise((r) => { qArrivedResolve = r; });
      assistantArrived = qArrivedResolve;
      holdAssistant = new Promise((r) => { releaseAssistant = r; });

      await page.locator('#assistant-question').fill('jefferson or wilson this week?');
      await realClick(page, page.locator('#assistant-form button'));
      await qArrived;

      await page.locator('#asw-provider').selectOption('cli:claude');
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('Claude Code') && !document.querySelector('#asw-provider')?.disabled);

      releaseAssistant();
      await page.locator('#messages .assistant-meta').first().waitFor({ timeout: 5000 });
      const metaText = await page.locator('#messages .assistant-meta').last().textContent();
      assert.match(metaText || '', /LangChain backup · gemini-3\.1-flash-lite · 120 tokens/);
      assert.ok(!(metaText || '').includes('local CLI'));
      assert.match(await page.locator('#assistant-limits').textContent() || '', /Claude Code/);
    }

    // (d) B-001: stale 409 PROVIDER_UNAVAILABLE reverts select, re-fetches, and syncs Drawer + Account
    {
      failSelectPredicate = (b) => {
        if (b.mode !== 'langchain') return false;
        providersState.langchain.configured = false;
        return {
          status: 409,
          body: { error: 'LangChain backup is not configured on this server.', code: 'PROVIDER_UNAVAILABLE' },
        };
      };
      await page.locator('#asw-provider').selectOption('langchain');
      await page.locator('#assistant-switcher .asw-feedback.is-error[role="alert"]').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#asw-provider').inputValue(), 'cli:claude');
      assert.equal(await page.locator('#asw-provider option[value="langchain"]').evaluate((o) => o.disabled), true);
      assert.equal(await page.locator('#assistant-model-panel [data-am-use-langchain]').isDisabled(), true);
    }

    assert.deepEqual(unexpectedApi, [], `Regression suite unexpected API calls: ${unexpectedApi.join(', ')}`);
    assert.deepEqual(errors, [], `Regression suite console/page errors: ${errors.join(' | ')}`);
    await ctx.close();
  }

  assert.deepEqual(removedRouteHits, [], `Must never request removed BYOM/OpenRouter routes, got: ${removedRouteHits.join(', ')}`);

  console.log(
    `PASS assistant switcher browser check: signed-out 0x401; CLI active (390/1280/1920 dark/light); mode none local & hosted (390/1280/1920 real pointer clicks); 409 NO_AI_CONNECTED keeps question & input usable for free local 200; Gemini hidden when available:false; 0 removed-route calls; S7/S8/Retry/B-001 regressions verified${shotsDir ? `; shots saved to ${shotsDir}` : ''}`,
  );
} finally {
  await browser.close();
  await app.close();
}
