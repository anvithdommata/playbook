// Playwright browser verification for Assistant CLI Provider & Model Switcher (drawer + Account panel):
// 1. Signed-out #account & Assistant drawer: 0 HTTP 401 requests, 0 console/page errors.
// 2. Signed-in mocked /api/assistant/providers (claude usable, codex usable, agy !usable with "Sign in: agy login",
//    plus byom & langchain): renders cleanly in BOTH Assistant drawer & Account -> Your AI model at 1280 and 390
//    (dark & light), no horizontal overflow, >=40px tap targets at 390, accessible labels, 0 .op-skel.
// 3. Interactive checks:
//    - Switching provider/model/effort posts exact JSON to POST /api/assistant/providers/select
//      and syncs #assistant-limits (usageLine), #assistant-status, and Account panel.
//    - Clicking "Re-check CLIs" (Account) and "Refresh" (drawer) posts to POST /api/assistant/providers/refresh.
//    - Unusable agy cannot be activated and shows "Sign in: agy login" in both surfaces.
// 4. Optional screenshot output when SHOTS_DIR is set.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { launchBrowser, startApp } from './check-lib-browser.mjs';

const shotsDir = process.env.SHOTS_DIR || '';
if (shotsDir) await mkdir(shotsDir, { recursive: true });

function makeProvidersFixture() {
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
    byom: {
      connected: {
        provider: 'openrouter',
        label: 'OpenRouter',
        model: 'openrouter/auto',
        hint: '…9f2a',
        source: 'oauth',
      },
      available: true,
      providers: {
        gemini: { label: 'Google Gemini', defaultModel: 'gemini-3.1-flash-lite', keyHint: 'Starts with "AIza"' },
        openai: { label: 'OpenAI', defaultModel: null, keyHint: 'Starts with "sk-"' },
        anthropic: { label: 'Anthropic', defaultModel: 'claude-haiku-5-5', keyHint: 'Starts with "sk-ant-"' },
        openrouter: { label: 'OpenRouter', defaultModel: 'openrouter/auto', keyHint: 'Starts with "sk-or-"' },
      },
    },
    langchain: { configured: true, model: 'gemini-3.1-flash-lite', thinking: 'low' },
  };
}

function makeStatusFrom(prov) {
  const active = prov.active;
  const cli = prov.cliProviders.find((p) => p.id === active.provider);
  return {
    configured: active.mode === 'cli' ? !!cli?.usable : active.mode === 'byom' ? !!prov.byom?.connected : !!prov.langchain?.configured,
    mode: active.mode,
    provider: active.mode === 'cli' ? cli?.label : active.mode === 'byom' ? prov.byom?.connected?.label : 'Playbook (Gemini)',
    model: active.mode === 'cli' ? active.model : active.mode === 'byom' ? prov.byom?.connected?.model : prov.langchain.model,
    ownModel: active.mode !== 'langchain',
    thinking: active.effort || 'low',
    activeProvider: active.provider,
    activeModel: active.model,
    activeEffort: active.effort || 'low',
    localCliEnabled: prov.localCliEnabled,
    cliProviders: prov.cliProviders,
    tokens: {
      share: 20,
      fiveHour: { limit: 50000, used: 10000, remaining: 40000 },
      week: { limit: 500000, used: 25000, remaining: 475000 },
    },
  };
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
    await page.locator('#assistant-trigger').click();
  } else {
    // Open profile menu on mobile or click the assistant button inside it
    await page.locator('.op-avatar').click();
    const assistantBtn = page.locator('.op-menu button', { hasText: /assistant/i }).first();
    if (await assistantBtn.count()) {
      await assistantBtn.click();
    } else {
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.querySelector('#assistant-trigger')?.click());
    }
  }
  await page.locator('.drawer #assistant-switcher').waitFor({ timeout: 5000 });
}

const browser = await launchBrowser();
const app = await startApp();
try {
  // 1. Signed-out check: 0 HTTP 401 requests & 0 console/page errors on #account and Assistant drawer
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
      localStorage.setItem('playbook-theme', 'dark');
    });
    const page = await ctx.newPage();
    const unauthorized = [];
    const errors = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    page.on('response', (r) => {
      if (r.status() === 401) unauthorized.push(`${r.request().method()} ${new URL(r.url()).pathname}`);
    });

    await page.goto(`${app.url}/#account`, { waitUntil: 'networkidle' });
    await page.locator('#assistant-model-panel').waitFor({ timeout: 5000 });
    await page.waitForFunction(() => /Sign in to choose/i.test(document.querySelector('#assistant-model-panel')?.textContent || ''));

    await openAssistantDrawer(page, false);
    await page.waitForFunction(() => /Sign in to choose/i.test(document.querySelector('#assistant-switcher')?.textContent || ''));
    const statusText = await page.locator('#assistant-status').textContent();
    assert.match(statusText || '', /Sign in/i, 'signed-out drawer must show clean sign-in status');

    assert.deepEqual(unauthorized, [], `Expected 0 HTTP 401 requests when signed out, got: ${unauthorized.join(', ')}`);
    assert.deepEqual(errors, [], `Expected 0 console/page errors when signed out, got: ${errors.join(' | ')}`);
    await ctx.close();
  }

  // 2. Signed-in matrix: 1280 & 390 x dark & light + full interactive flow
  for (const theme of ['dark', 'light']) {
    for (const [vwLabel, width, height] of [['desk', 1280, 800], ['mob', 390, 844]]) {
      const mobile = width < 500;
      const providersState = makeProvidersFixture();
      const selectPosts = [];
      let refreshCount = 0;

      const ctx = await browser.newContext({
        viewport: { width, height },
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: 'reduce',
      });
      await ctx.addInitScript((t) => {
        localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
        localStorage.setItem('playbook-theme', t);
      }, theme);

      const unexpectedApi = [];
      await ctx.route('**/api/**', async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const p = url.pathname;
        const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

        if (p === '/api/auth/me') return json({ user: { id: 'u1', email: 'coach@example.test', role: 'USER' }, emailDelivery: false });
        if (p === '/api/auth/mfa/status') return json({ enabled: false, configured: false, emailDelivery: false });
        if (p === '/api/leagues') return json([{ id: 'lg1', name: 'Sunday Syndicate', manager: true, faab: 100 }]);
        if (p === '/api/assistant/providers' && req.method() === 'GET') return json(providersState);
        if (p === '/api/assistant/status' && req.method() === 'GET') return json(makeStatusFrom(providersState));
        if (p === '/api/assistant/providers/select' && req.method() === 'POST') {
          const body = JSON.parse(req.postData() || '{}');
          selectPosts.push(body);
          if (body.mode === 'cli') {
            const cli = providersState.cliProviders.find((c) => c.id === body.provider);
            if (!cli || !cli.usable) {
              return json({ error: cli?.hint || 'Selected CLI is unavailable', code: 'UNAVAILABLE' }, 503);
            }
            providersState.active = {
              mode: 'cli',
              provider: body.provider,
              model: body.model ?? '',
              effort: body.effort || 'low',
            };
          } else if (body.mode === 'byom') {
            if (!providersState.byom?.connected) return json({ error: 'No BYOM model connected', code: 'VALIDATION' }, 400);
            providersState.active = {
              mode: 'byom',
              provider: providersState.byom.connected.provider,
              model: providersState.byom.connected.model,
              effort: 'low',
            };
          } else {
            providersState.active = {
              mode: 'langchain',
              provider: 'gemini',
              model: providersState.langchain.model,
              effort: providersState.langchain.thinking,
            };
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

      // Audit Account -> Your AI model panel
      const acctAudit = await auditSurface(page, '#assistant-model-panel', { mobile, label: `account ${theme} ${vwLabel}` });
      assert.equal(acctAudit.missing, false, `Account panel missing on ${theme} ${vwLabel}`);
      assert.ok(acctAudit.pageOverflow <= 1, `Account page overflow ${acctAudit.pageOverflow}px on ${theme} ${vwLabel}`);
      assert.ok(acctAudit.rootOverflow <= 1, `Account panel overflow ${acctAudit.rootOverflow}px on ${theme} ${vwLabel}`);
      assert.equal(acctAudit.opSkelCount, 0, 'Must not render .op-skel');
      assert.deepEqual(acctAudit.unnamed, [], `Account unnamed controls: ${acctAudit.unnamed.join(', ')}`);
      assert.deepEqual(acctAudit.unlabeled, [], `Account unlabeled inputs: ${acctAudit.unlabeled.join(', ')}`);
      assert.deepEqual(acctAudit.smallTargets, [], `Account small targets at 390: ${acctAudit.smallTargets.join(', ')}`);

      // Verify unusable agy on Account panel
      const agyCard = page.locator('[data-am-cli-card="agy"]');
      assert.match(await agyCard.textContent(), /Sign in: agy login/);
      assert.equal(await page.locator('[data-am-cli-use="agy"]').isDisabled(), true, 'agy Use button must be disabled');

      // Capture Account CLI panel screenshot on desktop dark/light & mobile dark
      if (shotsDir && (vwLabel === 'desk' || theme === 'dark')) {
        await page.evaluate(() => {
          const el = document.querySelector('#assistant-model-panel');
          if (el) window.scrollTo(0, Math.max(0, el.getBoundingClientRect().top + window.scrollY - 84));
        });
        await page.screenshot({ path: `${shotsDir}/account-cli-${vwLabel}-${theme}.png`, fullPage: false });
      }

      // Open Assistant drawer while on #account so we can also test live sync!
      await openAssistantDrawer(page, mobile);
      await page.locator('#asw-provider').waitFor({ timeout: 5000 });

      const drawerAudit = await auditSurface(page, '.drawer', { mobile, label: `drawer ${theme} ${vwLabel}` });
      assert.equal(drawerAudit.missing, false, `Drawer missing on ${theme} ${vwLabel}`);
      assert.ok(drawerAudit.pageOverflow <= 1, `Drawer page overflow ${drawerAudit.pageOverflow}px on ${theme} ${vwLabel}`);
      assert.ok(drawerAudit.rootOverflow <= 1, `Drawer overflow ${drawerAudit.rootOverflow}px on ${theme} ${vwLabel}`);
      assert.deepEqual(drawerAudit.unnamed, [], `Drawer unnamed controls: ${drawerAudit.unnamed.join(', ')}`);
      assert.deepEqual(drawerAudit.unlabeled, [], `Drawer unlabeled inputs: ${drawerAudit.unlabeled.join(', ')}`);
      assert.deepEqual(drawerAudit.smallTargets, [], `Drawer small targets at 390: ${drawerAudit.smallTargets.join(', ')}`);

      // Verify unusable agy in drawer: disabled option + hint shown
      const agyOptDisabled = await page.locator('#asw-provider option[value="cli:agy"]').evaluate((o) => o.disabled);
      assert.equal(agyOptDisabled, true, 'agy option in drawer select must be disabled');
      assert.match(await page.locator('#assistant-switcher').textContent(), /Sign in: agy login/);

      // Capture signed-in Assistant drawer switcher screenshot
      if (shotsDir && (vwLabel === 'desk' || theme === 'dark')) {
        await page.screenshot({ path: `${shotsDir}/drawer-switcher-${vwLabel}-${theme}.png`, fullPage: false });
      }

      // Full interactive flow on desktop dark (and quick select check on all views)
      if (theme === 'dark' && vwLabel === 'desk') {
        // 1) Switch provider to Codex CLI in drawer + Opus #1 focus preservation
        await page.locator('#asw-provider').focus();
        await page.locator('#asw-provider').selectOption('cli:codex');
        await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('Codex CLI') && !document.querySelector('#asw-provider')?.disabled);
        assert.deepEqual(selectPosts.at(-1), { mode: 'cli', provider: 'codex', model: '', effort: 'low' });
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'asw-provider', 'Opus #1: focus must stay on #asw-provider after drawer redraw');

        // 2) Switch model to gpt-6.3-astra in drawer + Opus #1 focus preservation
        await page.locator('#asw-model').focus();
        await page.locator('#asw-model').selectOption('gpt-6.3-astra');
        await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('GPT-6.3 Astra') && !document.querySelector('#asw-model')?.disabled);
        assert.deepEqual(selectPosts.at(-1), { mode: 'cli', provider: 'codex', model: 'gpt-6.3-astra', effort: 'low' });
        assert.equal(await page.evaluate(() => document.activeElement?.id), 'asw-model', 'Opus #1: focus must stay on #asw-model after drawer redraw');

        // 3) Switch effort to high in drawer
        await page.locator('#asw-effort').selectOption('high');
        await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('high effort'));
        assert.deepEqual(selectPosts.at(-1), { mode: 'cli', provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' });

        // Verify Account panel synced via playbook:assistant-provider-change!
        const acctActivePill = await page.locator('#assistant-model-panel .am-active-pill').textContent();
        assert.match(acctActivePill || '', /Codex CLI · GPT-6\.3 Astra · High effort/);

        // 4) Switch to LangChain backup in drawer -> Effort hides, usageLine shows LangChain backup + token counts
        await page.locator('#asw-provider').selectOption('langchain');
        await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('40,000 of 50,000'));
        assert.deepEqual(selectPosts.at(-1), { mode: 'langchain' });
        const effortHidden = await page.locator('#asw-effort').evaluate((el) => !!el.closest('[hidden]'));
        assert.equal(effortHidden, true, 'Effort select should hide in langchain mode');

        // 5) Refresh CLIs from drawer
        const prevRefresh = refreshCount;
        await page.locator('[data-asw-refresh]').click();
        await page.waitForFunction(() => document.querySelector('#assistant-switcher')?.textContent.includes('CLI providers re-checked'));
        assert.equal(refreshCount, prevRefresh + 1, 'Drawer refresh must POST /api/assistant/providers/refresh');

        // Close drawer & test Account panel controls
        await page.locator('.drawer [data-close-drawer]').click();
        await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });

        // 6) Pick Claude Sonnet 5.5 + Medium effort on Account panel & verify Opus #1 focus preservation, then click Use
        await page.locator('[data-am-cli-model="claude"]').focus();
        await page.locator('[data-am-cli-model="claude"]').selectOption('claude-sonnet-5-5');
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute('data-am-cli-model')),
          'claude',
          'Opus #1: focus must stay on Account CLI model select after redraw',
        );
        await page.locator('[data-am-cli-effort="claude"]').focus();
        await page.locator('[data-am-cli-effort="claude"]').selectOption('medium');
        assert.equal(
          await page.evaluate(() => document.activeElement?.getAttribute('data-am-cli-effort')),
          'claude',
          'Opus #1: focus must stay on Account CLI effort select after redraw',
        );
        await page.locator('[data-am-cli-use="claude"]').click();
        await page.waitForFunction(() => /Claude Code · Sonnet 5\.5 · Medium effort/.test(document.querySelector('#assistant-model-panel .am-active-pill')?.textContent || ''));
        assert.deepEqual(selectPosts.at(-1), { mode: 'cli', provider: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' });

        // 7) Click Re-check CLIs on Account panel
        const beforeAcctRefresh = refreshCount;
        await page.locator('[data-am-refresh]').click();
        await page.waitForFunction(() => /CLI provider status refreshed/.test(document.querySelector('#assistant-model-panel')?.textContent || ''));
        assert.equal(refreshCount, beforeAcctRefresh + 1, 'Account Re-check CLIs must POST /api/assistant/providers/refresh');

        // 8) Verify zero posts ever targeted agy
        assert.equal(selectPosts.some((p) => p.provider === 'agy'), false, 'Unusable agy must never be selected');

        // 9) Verify 0 running animations under reduced motion
        const animCount = await page.evaluate(() => document.getAnimations().length);
        assert.equal(animCount, 0, `Expected 0 animations under reducedMotion:reduce, got ${animCount}`);
      }

      assert.deepEqual(unexpectedApi, [], `${theme} ${vwLabel} unexpected API calls: ${unexpectedApi.join(', ')}`);
      assert.deepEqual(errors, [], `${theme} ${vwLabel} console/page errors: ${errors.join(' | ')}`);
      await ctx.close();
    }
  }

  // 3. Round 1 Regression Checks: S7, S8, S9, S10
  {
    const providersState = makeProvidersFixture();
    const unexpectedApi = [];
    let holdSelect = null;
    let releaseSelect = null;
    let selectArrived = null;
    let holdAssistant = null;
    let releaseAssistant = null;
    let assistantArrived = null;
    let failNextProvidersGet = false;
    let failSelectPredicate = null;
    const selectPosts = [];

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
      localStorage.setItem('playbook-theme', 'dark');
    });

    await ctx.route('**/api/**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const p = url.pathname;
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

      if (p === '/api/auth/me') return json({ user: { id: 'u1', email: 'coach@example.test', role: 'USER' }, emailDelivery: false });
      if (p === '/api/auth/mfa/status') return json({ enabled: false, configured: false, emailDelivery: false });
      if (p === '/api/leagues') return json([{ id: 'lg1', name: 'Sunday Syndicate', manager: true, faab: 100 }]);
      if (p === '/api/assistant/providers' && req.method() === 'GET') {
        if (failNextProvidersGet) {
          failNextProvidersGet = false;
          return json({ error: 'Database busy', code: 'UNAVAILABLE' }, 500);
        }
        return json(providersState);
      }
      if (p === '/api/assistant/status' && req.method() === 'GET') return json(makeStatusFrom(providersState));
      if (p === '/api/assistant/providers/select' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        selectPosts.push(body);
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
        } else if (body.mode === 'byom') {
          snapshot.active = { mode: 'byom', provider: snapshot.byom?.connected?.provider || 'openrouter', model: snapshot.byom?.connected?.model || '', effort: 'low' };
        } else {
          snapshot.active = { mode: 'langchain', provider: 'gemini', model: snapshot.langchain.model, effort: snapshot.langchain.thinking };
        }
        providersState.active = snapshot.active;
        return json(snapshot);
      }
      if (p === '/api/assistant/model/remove' && req.method() === 'POST') {
        providersState.byom.connected = null;
        return json({ ok: true });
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

    await page.goto(`${app.url}/#account`, { waitUntil: 'networkidle' });
    await page.locator('#assistant-model-panel .am-cli-card').first().waitFor({ timeout: 5000 });
    await openAssistantDrawer(page, false);
    await page.locator('#asw-provider').waitFor({ timeout: 5000 });

    // (a) S7: delayed /select + drawer close/reopen keeps busy; older delayed response cannot overwrite newer selection
    {
      let arrivedResolve;
      const arrived = new Promise((r) => { arrivedResolve = r; });
      selectArrived = arrivedResolve;
      holdSelect = new Promise((r) => { releaseSelect = r; });

      await page.locator('#asw-provider').selectOption('cli:codex');
      await arrived;
      assert.equal(await page.locator('#asw-provider').isDisabled(), true, 'S7: #asw-provider must be disabled while /select is in flight');

      // Close and reopen drawer while /select is STILL in flight
      await page.locator('.drawer [data-close-drawer]').click();
      await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });
      await openAssistantDrawer(page, false);
      await page.locator('#asw-provider').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#asw-provider').isDisabled(), true, 'S7: reopening drawer during in-flight /select must NOT clear busy');
      assert.match(await page.locator('#assistant-switcher').textContent(), /Updating AI provider/, 'S7: busy message must persist across drawer reopen');

      releaseSelect();
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('Codex CLI') && !document.querySelector('#asw-provider')?.disabled);

      // Now exercise REAL concurrent cross-panel saves (S7 + S11):
      // Order 1: start delayed Drawer save (cli:claude), while in flight trigger REAL Account save ([data-am-use-langchain]).
      // Both panels and server state (after reopening) must converge to newer Account save (langchain).
      let arrivedResolve2;
      const arrived2 = new Promise((r) => { arrivedResolve2 = r; });
      selectArrived = arrivedResolve2;
      holdSelect = new Promise((r) => { releaseSelect = r; });

      await page.locator('#asw-provider').selectOption('cli:claude');
      await arrived2;
      assert.equal(await page.locator('#asw-provider').isDisabled(), true, 'S7: drawer busy during first save');

      // Trigger REAL Account save while Drawer save #1 is still pending (Account button is in DOM under drawer backdrop)
      await page.evaluate(() => {
        document.querySelector('#assistant-model-panel [data-am-use-langchain]')?.click();
      });

      // Release Drawer save #1; Account save #2 must run next and win on server + both panels
      releaseSelect();
      await page.waitForFunction(() =>
        document.querySelector('#asw-provider')?.value === 'langchain' &&
        !document.querySelector('#asw-provider')?.disabled &&
        document.querySelector('#assistant-model-panel .am-active-pill')?.textContent.includes('LangChain')
      , { timeout: 5000 });
      assert.equal(providersState.active.mode, 'langchain', 'S7/S11: server state must persist newer Account save (langchain)');

      // Close and reopen drawer (fresh GET /api/assistant/providers) to confirm persisted state
      await page.locator('.drawer [data-close-drawer]').click();
      await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });
      await openAssistantDrawer(page, false);
      await page.locator('#asw-provider').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#asw-provider').inputValue(), 'langchain', 'S7/S11: reopened drawer must still show persisted langchain');

      // Order 2 (reverse): start delayed Account save (cli:codex), while in flight trigger REAL Drawer save (cli:claude).
      // Both panels and persisted server state must converge to newer Drawer save (cli:claude), then switch back to langchain for S8.
      let arrivedResolve3;
      const arrived3 = new Promise((r) => { arrivedResolve3 = r; });
      selectArrived = arrivedResolve3;
      holdSelect = new Promise((r) => { releaseSelect = r; });

      await page.evaluate(() => {
        document.querySelector('#assistant-model-panel [data-am-cli-use="codex"]')?.click();
      });
      await arrived3;

      await page.locator('#asw-provider').selectOption('cli:claude');
      releaseSelect();
      await page.waitForFunction(() =>
        document.querySelector('#asw-provider')?.value === 'cli:claude' &&
        !document.querySelector('#asw-provider')?.disabled &&
        document.querySelector('#assistant-model-panel .am-active-pill')?.textContent.includes('Claude Code')
      , { timeout: 5000 });
      assert.equal(providersState.active.provider, 'claude', 'S7/S11: reverse order must persist newer Drawer save (claude)');

      // Reopen to confirm persisted claude
      await page.locator('.drawer [data-close-drawer]').click();
      await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });
      await openAssistantDrawer(page, false);
      await page.locator('#asw-provider').waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#asw-provider').inputValue(), 'cli:claude', 'S7/S11: reopened drawer must confirm persisted claude');

      // S7 failure reconciliation Direction 1: Drawer save #1 (cli:codex) succeeds, queued Account save #2 (langchain) fails ->
      // Account must reconcile to Drawer's succeeded cli:codex instead of staying stale on claude.
      let arrivedResolve4;
      const arrived4 = new Promise((r) => { arrivedResolve4 = r; });
      selectArrived = arrivedResolve4;
      holdSelect = new Promise((r) => { releaseSelect = r; });
      failSelectPredicate = (b) => b.mode === 'langchain';

      await page.locator('#asw-provider').selectOption('cli:codex');
      await arrived4;
      await page.evaluate(() => {
        document.querySelector('#assistant-model-panel [data-am-use-langchain]')?.click();
      });
      releaseSelect();
      await page.waitForFunction(() =>
        document.querySelector('#asw-provider')?.value === 'cli:codex' &&
        !document.querySelector('#asw-provider')?.disabled &&
        document.querySelector('#assistant-model-panel .am-active-pill')?.textContent.includes('Codex CLI') &&
        /Temporary save failure/.test(document.querySelector('#assistant-model-panel .am-note.is-error')?.textContent || '')
      , { timeout: 5000 });

      // S7 failure reconciliation Direction 2: Account save #1 (langchain) succeeds, queued Drawer save #2 (cli:claude) fails ->
      // Drawer must reconcile to Account's succeeded langchain instead of staying stale on codex.
      let arrivedResolve5;
      const arrived5 = new Promise((r) => { arrivedResolve5 = r; });
      selectArrived = arrivedResolve5;
      holdSelect = new Promise((r) => { releaseSelect = r; });
      failSelectPredicate = (b) => b.mode === 'cli' && b.provider === 'claude';

      await page.evaluate(() => {
        document.querySelector('#assistant-model-panel [data-am-use-langchain]')?.click();
      });
      await arrived5;
      await page.locator('#asw-provider').selectOption('cli:claude');
      releaseSelect();
      await page.waitForFunction(() =>
        document.querySelector('#asw-provider')?.value === 'langchain' &&
        !document.querySelector('#asw-provider')?.disabled &&
        document.querySelector('#assistant-model-panel .am-active-pill')?.textContent.includes('LangChain') &&
        /Temporary save failure/.test(document.querySelector('#assistant-switcher .asw-feedback.is-error')?.textContent || '')
      , { timeout: 5000 });
    }

    // (b) S8: mid-question provider switch does not misattribute reply or overwrite #assistant-limits/#assistant-status
    {
      // Ensure we are on langchain before sending the question
      assert.equal(await page.locator('#asw-provider').inputValue(), 'langchain');
      let qArrivedResolve;
      const qArrived = new Promise((r) => { qArrivedResolve = r; });
      assistantArrived = qArrivedResolve;
      holdAssistant = new Promise((r) => { releaseAssistant = r; });

      await page.locator('#assistant-question').fill('jefferson or wilson this week?');
      await page.locator('#assistant-form button').click();
      await qArrived;

      // Switch active provider to Claude Code while POST /api/assistant is still in flight
      await page.locator('#asw-provider').selectOption('cli:claude');
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('Claude Code') && !document.querySelector('#asw-provider')?.disabled);

      // Now complete the in-flight Gemini/LangChain response
      releaseAssistant();
      await page.locator('#messages .assistant-meta').first().waitFor({ timeout: 5000 });

      const metaText = await page.locator('#messages .assistant-meta').last().textContent();
      assert.match(metaText || '', /LangChain backup · gemini-3\.1-flash-lite · 120 tokens/, `S8: expected Gemini/LangChain attribution, got: ${metaText}`);
      assert.ok(!(metaText || '').includes('local CLI'), `S8: reply must NOT be misattributed as local CLI: ${metaText}`);
      assert.match(await page.locator('#assistant-limits').textContent(), /Claude Code/, 'S8: #assistant-limits must keep newly switched Claude Code');
      assert.match(await page.locator('#assistant-status').textContent(), /Claude Code/, 'S8: #assistant-status must keep newly switched Claude Code');

      // Switch back to langchain to verify tokens WERE updated cleanly (39,880 remaining)
      await page.locator('#asw-provider').selectOption('langchain');
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('39,880 of 50,000'));
    }

    // Close drawer for S9 on Account panel
    await page.locator('.drawer [data-close-drawer]').click();
    await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });

    // (c) S9: failed reload after BYOM disconnect surfaces error + Retry and does NOT broadcast stale cached providers
    {
      await page.evaluate(() => {
        window.__accountBroadcasts = 0;
        document.addEventListener('playbook:assistant-provider-change', (e) => {
          if (e.detail?.source === 'account') window.__accountBroadcasts++;
        });
      });
      failNextProvidersGet = true;
      await page.locator('[data-am-remove]').click();
      await page.locator('#assistant-model-panel .am-note.is-error[role="alert"]').waitFor({ timeout: 5000 });
      const errText = await page.locator('#assistant-model-panel .am-note.is-error').textContent();
      assert.match(errText || '', /Could not reload current provider settings/i, 'S9: must surface reload failure error');
      assert.equal(await page.locator('#assistant-model-panel .am-note.is-ok').count(), 0, 'S9: must NOT show green success note when reload fails');
      assert.equal(await page.locator('#assistant-model-panel [data-am-reload]').isVisible(), true, 'S9: must render Retry button on failed reload');
      assert.equal(await page.evaluate(() => window.__accountBroadcasts), 0, 'S9: must NOT broadcast stale cached providers on reload failure');

      // Click Retry and verify recovery now succeeds and broadcasts fresh disconnected BYOM state
      await page.locator('#assistant-model-panel [data-am-reload]').click();
      await page.locator('#assistant-model-panel [data-am-openrouter]').waitFor({ timeout: 5000 });
      assert.equal(await page.evaluate(() => window.__accountBroadcasts), 1, 'S9: Retry recovery should broadcast fresh providers');
    }

    // (d) S10: disconnected active BYOM renders selected disabled option and allows switching directly to cli:claude
    {
      providersState.byom.connected = null;
      providersState.active = { mode: 'byom', provider: 'openrouter', model: '', effort: 'low' };
      await openAssistantDrawer(page, false);
      await page.locator('#asw-provider').waitFor({ timeout: 5000 });

      const byomOpt = await page.locator('#asw-provider option[value="byom"]').evaluate((o) => ({
        selected: o.selected,
        disabled: o.disabled,
        text: o.textContent,
      }));
      assert.deepEqual(byomOpt, { selected: true, disabled: true, text: 'BYOM — Not connected (connect in Account)' }, 'S10/B2-007: must render selected disabled BYOM placeholder');
      assert.equal(await page.locator('#asw-provider').inputValue(), 'byom', 'S10: select value must be byom, not silently first CLI');

      // Switch directly to cli:claude and confirm disconnected BYOM option remains present as disabled (B2-007)
      await page.locator('#asw-provider').selectOption('cli:claude');
      await page.waitForFunction(() => document.querySelector('#assistant-limits')?.textContent.includes('Claude Code') && !document.querySelector('#asw-provider')?.disabled);
      assert.deepEqual(selectPosts.at(-1), { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'low' });
      const byomStillPresent = await page.locator('#asw-provider option[value="byom"]').evaluate((o) => ({
        selected: o.selected,
        disabled: o.disabled,
        text: o.textContent,
      }));
      assert.deepEqual(byomStillPresent, { selected: false, disabled: true, text: 'BYOM — Not connected (connect in Account)' }, 'B2-007: disconnected BYOM must remain as disabled option');
    }

    // (e) B-001: stale 409 PROVIDER_UNAVAILABLE from Drawer & Account shows inline alert, re-fetches fresh providers, reverts <select>, and syncs both panels
    {
      // Server state now has langchain unconfigured, but browser still has stale langchain.configured: true until 409 triggers re-fetch!
      failSelectPredicate = (b) => {
        if (b.mode !== 'langchain') return false;
        providersState.langchain.configured = false;
        return {
          status: 409,
          body: {
            error: 'LangChain backup is not configured. Add GOOGLE_API_KEY in .env.local or choose another provider.',
            code: 'PROVIDER_UNAVAILABLE',
          },
        };
      };
      await page.locator('#asw-provider').selectOption('langchain');
      await page.locator('#assistant-switcher .asw-feedback.is-error[role="alert"]').waitFor({ timeout: 5000 });
      const drawerErr = await page.locator('#assistant-switcher .asw-feedback.is-error[role="alert"]').textContent();
      assert.match(drawerErr || '', /LangChain backup is not configured/i, 'B-001: drawer must display 409 PROVIDER_UNAVAILABLE inline alert');
      assert.equal(await page.locator('#asw-provider').inputValue(), 'cli:claude', 'B-001: drawer select must revert to server authoritative active provider');
      assert.equal(await page.locator('#asw-provider option[value="langchain"]').evaluate((o) => o.disabled), true, 'B-001: re-fetched unconfigured LangChain option must now be disabled');
      // Account panel must also be synced via emitProviderChange -> LangChain button disabled + reason visible!
      assert.equal(await page.locator('#assistant-model-panel [data-am-use-langchain]').isDisabled(), true, 'B-001: Account LangChain button must sync to disabled after drawer 409 re-fetch');
      assert.match(await page.locator('#assistant-model-panel').textContent(), /Not configured on this server/, 'B-001: Account panel must show inline reason after sync');

      // Also test stale 409 PROVIDER_UNAVAILABLE initiated from Account (e.g., Codex auth expired mid-session)
      await page.locator('.drawer [data-close-drawer]').click();
      await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });
      failSelectPredicate = (b) => {
        if (b.mode !== 'cli' || b.provider !== 'codex') return false;
        const codex = providersState.cliProviders.find((c) => c.id === 'codex');
        codex.usable = false;
        codex.auth = 'unauthenticated';
        codex.hint = 'Sign in: codex login';
        return {
          status: 409,
          body: { error: 'Sign in: codex login', code: 'PROVIDER_UNAVAILABLE' },
        };
      };
      await page.locator('[data-am-cli-use="codex"]').click();
      await page.locator('#assistant-model-panel .am-note.is-error[role="alert"]').waitFor({ timeout: 5000 });
      assert.match(await page.locator('#assistant-model-panel .am-note.is-error[role="alert"]').textContent(), /Sign in: codex login/);
      assert.equal(await page.locator('[data-am-cli-use="codex"]').isDisabled(), true, 'B-001: Account must re-fetch and disable newly-unusable Codex');
      assert.match(await page.locator('#assistant-model-panel .am-active-pill').textContent(), /Claude Code/, 'B-001: Account active pill must stay on server authoritative provider');
    }

    assert.deepEqual(unexpectedApi, [], `Regression suite unexpected API calls: ${unexpectedApi.join(', ')}`);
    assert.deepEqual(errors, [], `Regression suite console/page errors: ${errors.join(' | ')}`);
    await ctx.close();
  }

  console.log(
    `PASS assistant switcher browser check: signed-out 0x401 & 0 console errors; signed-in 1280/390 x dark/light drawer + Account CLI panel no overflow, >=40px tap targets at 390, 0 .op-skel, accessible labels; select/refresh exact JSON & live cross-panel sync; unusable agy blocked (503 guard) with "Sign in: agy login"; S7/S8/S9/S10/Opus#1 regressions verified${shotsDir ? `; shots saved to ${shotsDir}` : ''}`,
  );
} finally {
  await browser.close();
  await app.close();
}
