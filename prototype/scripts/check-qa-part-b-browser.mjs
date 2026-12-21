// Playwright regression suite for QA Round 1 Part B (B-001 through B-012).
// Starts a throwaway live server with PLAYBOOK_DEV_PREVIEW_AUTH='true' (without altering check-lib-browser.mjs defaults).
import assert from 'node:assert/strict';
import { launchBrowser, startApp } from './check-lib-browser.mjs';

process.env.PLAYBOOK_DEV_PREVIEW_AUTH = 'true';

const browser = await launchBrowser();

async function apiJson(page, path, body) {
  return page.evaluate(async ({ path, body }) => {
    const r = await fetch('/api' + path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, { path, body });
}

try {
  // ---------------- 1. B-001: Unconfigured LangChain disabled + 409 PROVIDER_UNAVAILABLE revert & sync ----------------
  {
    const app = await startApp();
    const APP = app.url;
    try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
      localStorage.setItem('playbook-theme', 'dark');
    });
    const providersState = {
      localCliEnabled: true,
      active: { mode: 'cli', provider: 'claude', model: 'claude-opus-5-6', effort: 'low' },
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
          auth: 'authenticated',
          authDetail: 'claude.ai pro',
          usable: true,
          hint: null,
        },
        {
          id: 'codex',
          label: 'Codex CLI',
          cli: 'codex',
          efforts: ['low', 'medium', 'high'],
          loginHint: 'codex login',
          models: [{ id: '', label: 'Default model' }],
          installed: true,
          version: '0.114.0',
          auth: 'authenticated',
          authDetail: 'ChatGPT',
          usable: true,
          hint: null,
        },
      ],
      byom: { connected: null, available: false, providers: {} },
      langchain: { configured: false, model: 'gemini-3.1-flash-lite', thinking: 'low' },
    };
    let rejectCodexWith409 = false;
    let providersGetCount = 0;

    await ctx.route('**/api/assistant/providers**', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
      if (url.pathname === '/api/assistant/providers' && req.method() === 'GET') {
        providersGetCount++;
        return json(providersState);
      }
      if (url.pathname === '/api/assistant/providers/select' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (rejectCodexWith409 && body.mode === 'cli' && body.provider === 'codex') {
          rejectCodexWith409 = false;
          const codex = providersState.cliProviders.find((c) => c.id === 'codex');
          codex.usable = false;
          codex.auth = 'unauthenticated';
          codex.hint = 'Sign in: codex login';
          return json({ error: 'Sign in: codex login', code: 'PROVIDER_UNAVAILABLE' }, 409);
        }
        return json(providersState);
      }
      return route.continue();
    });

    const page = await ctx.newPage();
    const nativeDialogs = [];
    page.on('dialog', (d) => { nativeDialogs.push(d.message()); d.dismiss(); });
    await page.goto(`${APP}/#account`, { waitUntil: 'networkidle' });
    await page.locator('#assistant-model-panel [data-am-use-langchain]').waitFor({ timeout: 5000 });

    // Unconfigured LangChain disabled in Account with clear reason
    assert.equal(await page.locator('#assistant-model-panel [data-am-use-langchain]').isDisabled(), true, 'B-001: Account LangChain button must be disabled when unconfigured');
    assert.match(await page.locator('#assistant-model-panel').textContent(), /Not configured on this server/, 'B-001: Account must explain LangChain is not configured');

    // Open Assistant drawer and verify LangChain option is disabled with reason
    await page.locator('#assistant-trigger').click();
    await page.locator('#asw-provider').waitFor({ timeout: 5000 });
    const lcOpt = await page.locator('#asw-provider option[value="langchain"]').evaluate((o) => ({ disabled: o.disabled, text: o.textContent }));
    assert.equal(lcOpt.disabled, true, 'B-001: Drawer LangChain option must be disabled when unconfigured');
    assert.match(lcOpt.text || '', /Not configured on this server/, 'B-001: Drawer LangChain option must state reason');

    // Simulate stale state -> server returns 409 PROVIDER_UNAVAILABLE on selecting codex
    rejectCodexWith409 = true;
    const getsBefore = providersGetCount;
    await page.locator('#asw-provider').selectOption('cli:codex');
    await page.locator('#assistant-switcher .asw-feedback.is-error[role="alert"]').waitFor({ timeout: 5000 });
    const alertText = await page.locator('#assistant-switcher .asw-feedback.is-error[role="alert"]').textContent();
    assert.match(alertText || '', /Sign in: codex login/, 'B-001: 409 error must display inline alert');
    assert.ok(providersGetCount > getsBefore, 'B-001: 409 must trigger fresh GET /api/assistant/providers');
    assert.equal(await page.locator('#asw-provider').inputValue(), 'cli:claude', 'B-001: Drawer <select> must revert to authoritative active provider');
    assert.equal(await page.locator('#asw-provider option[value="cli:codex"]').evaluate((o) => o.disabled), true, 'B-001: Newly unavailable CLI option must be disabled after re-fetch');
    // Account panel must stay synced via emitProviderChange
    assert.equal(await page.locator('#assistant-model-panel [data-am-cli-use="codex"]').isDisabled(), true, 'B-001: Account panel must sync after drawer 409 re-fetch');
    assert.match(await page.locator('#assistant-model-panel .am-active-pill').textContent(), /Claude Code/, 'B-001: Account active pill must match server active provider');
    assert.deepEqual(nativeDialogs, [], 'B-001: zero native dialogs');
    console.log('PASS B-001: unconfigured LangChain disabled with reason in Account & Drawer; 409 PROVIDER_UNAVAILABLE alerts inline, re-fetches, reverts <select>, and syncs Drawer + Account');
    await ctx.close();
    } finally {
      await app.close();
    }
  }

  // ---------------- 2. Live server end-to-end (Batch A): B-002, B-007, B-003, B-010, B-006, B-009 + trade accept ----------------
  const nativeDialogs = [];
  const pageErrors = [];
  {
  const app = await startApp();
  const APP = app.url;
  try {

  // Member 1 context (starts as dev USER)
  const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await ctx1.addInitScript(() => {
    localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
    localStorage.setItem('playbook-theme', 'light');
  });
  const page = await ctx1.newPage();
  page.on('dialog', (d) => { nativeDialogs.push(`ctx1: ${d.type()} ${d.message()}`); d.dismiss(); });
  page.on('pageerror', (e) => pageErrors.push(`ctx1: ${e.message}`));

  // Establish dev USER session & create first league ("QA First League")
  await page.goto(`${APP}/#leagues`, { waitUntil: 'networkidle' });
  await page.locator('form[data-platform-form="create-league"]').waitFor({ timeout: 5000 });
  await page.locator('form[data-platform-form="create-league"] input[name="name"]').fill('QA First League');
  await page.locator('form[data-platform-form="create-league"] button').click();
  await page.waitForFunction(() => document.querySelector('#saved-league-select')?.selectedOptions?.[0]?.textContent === 'QA First League');

  // B-002: Create a SECOND league via Guided setup (#setup) while already on #leagues -> immediately listed & selected without refresh!
  await page.locator('.pb-setup-cta').click();
  await page.locator('#pb-onboard[open]').waitFor({ timeout: 5000 });
  await page.locator('#pb-onboard [data-ob="intent"][data-v="create"]').click();
  await page.locator('#pb-onboard [data-ob-next]').click();
  await page.locator('#pb-onboard input[name="ob-name"]').fill('QA Second Guided League');
  await page.locator('#pb-onboard [data-ob-next]').click();
  await page.locator('#pb-onboard [data-ob="faab"][data-v="200"]').click();
  await page.locator('#pb-onboard [data-ob-next]').click();
  await page.locator('#pb-onboard [data-ob-next]').click(); // Review -> Account
  await page.waitForFunction(() => !document.querySelector('#pb-onboard [data-ob-next]')?.disabled && /Create league/i.test(document.querySelector('#pb-onboard [data-ob-next]')?.textContent || ''));
  await page.locator('#pb-onboard [data-ob-next]').click(); // Create league
  await page.locator('#pb-onboard .ob-done').waitFor({ timeout: 5000 });
  const inviteCode = (await page.locator('#pb-onboard .ob-code code').textContent() || '').trim();
  assert.match(inviteCode, /^[0-9a-f]{12}$/, 'B-002: invite code generated');

  // Click "Open your league" -> must select & open QA Second Guided League immediately with NO page refresh!
  await page.locator('#pb-onboard [data-ob-next]').click();
  await page.locator('#pb-onboard[open]').waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForFunction(() => {
    const sel = document.querySelector('#saved-league-select');
    const platSel = document.querySelector('#platform-league');
    return sel?.selectedOptions?.[0]?.textContent === 'QA Second Guided League'
      && platSel?.selectedOptions?.[0]?.textContent.includes('QA Second Guided League');
  }, { timeout: 5000 });
  const secondLeagueId = await page.locator('#saved-league-select').inputValue();
  const leagueOptions = await page.locator('#saved-league-select option').allTextContents();
  assert.ok(leagueOptions.includes('QA First League') && leagueOptions.includes('QA Second Guided League'), 'B-002: #saved-league-select lists both leagues without refresh');
  console.log('PASS B-002: creating a second league via #setup immediately lists and selects it in #saved-league-select and opens it without refresh');

  // B-007: Navigate to saved #team, click "League chat", verify landing scrolled to #native-messages (NOT scrollY === 0 at league creation!)
  await page.goto(`${APP}/#team`, { waitUntil: 'networkidle' });
  await page.locator('.team-quicklinks button', { hasText: 'League chat' }).waitFor({ timeout: 5000 });
  await page.locator('.team-quicklinks button', { hasText: 'League chat' }).click();
  await page.locator('#native-messages').waitFor({ timeout: 5000 });
  await page.waitForFunction(() => {
    const el = document.querySelector('#native-messages');
    if (!el) return false;
    const r = el.getBoundingClientRect();
    return window.scrollY > 100 && r.top >= -40 && r.top <= window.innerHeight * 0.75;
  }, { timeout: 5000 });
  const chatScroll = await page.evaluate(() => ({
    scrollY: Math.round(window.scrollY),
    msgTop: Math.round(document.querySelector('#native-messages').getBoundingClientRect().top),
    hash: location.hash,
  }));
  assert.equal(chatScroll.hash, '#leagues', 'B-007: navigated to #leagues');
  assert.ok(chatScroll.scrollY > 100, `B-007: expected scrollY > 100, got ${chatScroll.scrollY}`);
  console.log(`PASS B-007: clicking "League chat" on saved #team scrolled directly to #native-messages (scrollY=${chatScroll.scrollY}, top=${chatScroll.msgTop}px)`);

  // Create Member 2 context (ADMIN preview account) and join the second league so we have a 2-team league for chat, report, draft, trade, schedule, stats, archive!
  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await ctx2.addInitScript(() => {
    localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
    localStorage.setItem('playbook-theme', 'light');
  });
  const adminPage = await ctx2.newPage();
  adminPage.on('dialog', (d) => { nativeDialogs.push(`ctx2: ${d.type()} ${d.message()}`); d.dismiss(); });
  adminPage.on('pageerror', (e) => pageErrors.push(`ctx2: ${e.message}`));

  await adminPage.goto(`${APP}/#account`, { waitUntil: 'networkidle' });
  await adminPage.locator('[data-platform-dev-role="ADMIN"]').click();
  await adminPage.waitForFunction(() => document.querySelector('[data-platform-dev-role="ADMIN"]')?.getAttribute('aria-pressed') === 'true');
  const joinRes = await apiJson(adminPage, '/leagues/join', { code: inviteCode });
  assert.equal(joinRes.status, 200, 'Member 2 joined league');

  // Member 2 posts a message in league chat
  const msgRes = await apiJson(adminPage, `/leagues/${secondLeagueId}/messages`, { text: 'Check this message for B-003 report and B-010 delete' });
  assert.ok([200, 201].includes(msgRes.status), `Member 2 posted league message (status=${msgRes.status})`);

  // B-003: Member 1 clicks "Report message" -> Option E prompt <dialog> opens, submits reason cleanly (0 native prompt)
  await page.locator('[data-workspace-action="refresh-messages"]').click();
  await page.locator('[data-engine-action="message-report"]').first().waitFor({ timeout: 5000 });
  await page.locator('[data-engine-action="message-report"]').first().click();
  await page.locator('#pb-action-dialog[open]').waitFor({ timeout: 5000 });
  assert.match(await page.locator('#pb-dialog-title').textContent(), /Report message/i, 'B-003: Option E prompt dialog title');
  // Test required validation: clicking submit empty shows inline error without closing
  await page.locator('#pb-action-dialog [data-dialog-confirm]').click();
  assert.match(await page.locator('#pb-action-dialog .saved-dialog-error').textContent(), /Please enter/i, 'B-003: empty reason shows inline validation error');
  await page.locator('#pb-action-dialog input[name="value"]').fill('Off-topic spam test reason');
  await page.locator('#pb-action-dialog [data-dialog-confirm]').click();
  await page.locator('#pb-action-dialog[open]').waitFor({ state: 'detached', timeout: 5000 });
  // Confirm report landed in Message reports section
  await page.locator('details[data-engine-section="reports"] summary').click();
  await page.waitForFunction(() => /Off-topic spam test reason/.test(document.querySelector('details[data-engine-section="reports"]')?.textContent || ''));
  console.log('PASS B-003: Report message opens Option E prompt <dialog>, validates empty input, and submits report cleanly (0 native prompt)');

  // B-010: Member 1 (league manager) clicks "Remove message" -> Option E confirm <dialog> opens, removes message (0 native confirm)
  await page.locator('[data-workspace-action="message-delete"]').first().waitFor({ timeout: 5000 });
  await page.locator('[data-workspace-action="message-delete"]').first().click();
  await page.locator('#pb-action-dialog[open]').waitFor({ timeout: 5000 });
  assert.match(await page.locator('#pb-dialog-title').textContent(), /Remove this message/i, 'B-010: Option E confirm dialog title');
  await page.locator('#pb-action-dialog [data-dialog-confirm]').click();
  await page.locator('#pb-action-dialog[open]').waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForFunction(() => !document.querySelector('#league-messages')?.textContent.includes('Check this message for B-003'));
  console.log('PASS B-010: Remove message uses Option E confirm <dialog> and removes message cleanly');

  // B-006: Start a 2-team 2-round shared draft on #draft (1280px), make picks, verify two-column desktop layout & multi-column pick board!
  await page.goto(`${APP}/#draft`, { waitUntil: 'networkidle' });
  await page.locator('form[data-engine-form="draft-start"]').waitFor({ timeout: 5000 });
  await page.locator('form[data-engine-form="draft-start"] input[name="rounds"]').fill('2');
  await page.locator('form[data-engine-form="draft-start"] button').click();
  await page.locator('#native-draft-state .engine-draft-layout').waitFor({ timeout: 5000 });

  // Complete all 4 snake picks across both members via API/UI
  const draftIds = ['allen', 'jackson', 'bijan', 'gibbs'];
  for (let i = 0; i < 4; i++) {
    const st = (await apiJson(page, `/leagues/${secondLeagueId}/draft-state`)).body;
    const onClockIsUser = st.onClock === (await apiJson(page, '/auth/me')).body.user.id;
    const picker = onClockIsUser ? page : adminPage;
    const r = await apiJson(picker, `/leagues/${secondLeagueId}/draft-pick`, { player: draftIds[i], revision: st.draft.revision });
    assert.equal(r.status, 200, `Draft pick ${i + 1} succeeded`);
  }
  await page.locator('[data-engine-action="refresh"]').click();
  await page.waitForFunction(() => document.querySelectorAll('#native-draft-state .engine-draft-pick').length === 4, { timeout: 5000 });

  const draftGeom = await page.evaluate(() => {
    const controls = document.querySelector('#native-draft-state .engine-draft-controls').getBoundingClientRect();
    const board = document.querySelector('#native-draft-state .engine-draft-board').getBoundingClientRect();
    const picks = [...document.querySelectorAll('#native-draft-state .engine-draft-pick')].map((el) => {
      const r = el.getBoundingClientRect();
      return { left: Math.round(r.left), width: Math.round(r.width), top: Math.round(r.top) };
    });
    return {
      controlsRight: Math.round(controls.right),
      boardLeft: Math.round(board.left),
      controlsTop: Math.round(controls.top),
      boardTop: Math.round(board.top),
      picks,
    };
  });
  assert.ok(draftGeom.boardLeft >= draftGeom.controlsRight - 2, `B-006: Draft board (left=${draftGeom.boardLeft}) must sit beside controls (right=${draftGeom.controlsRight}) at 1280px`);
  assert.ok(new Set(draftGeom.picks.map((p) => p.left)).size >= 2, `B-006: Completed draft picks must use multi-column grid, got lefts=${draftGeom.picks.map((p) => p.left).join(',')}`);
  assert.ok(draftGeom.picks.every((p) => p.width < 600), `B-006: Pick cards must not stretch full width (got ${draftGeom.picks.map((p) => p.width).join(',')})`);
  console.log(`PASS B-006: #draft at 1280px renders two-column layout (controls right=${draftGeom.controlsRight}px, board left=${draftGeom.boardLeft}px) and 2-col pick grid (widths=${draftGeom.picks[0].width}px)`);

  // Trade accept + B-009 (Drop) on #leagues using Option E confirm dialogs
  await page.goto(`${APP}/#leagues`, { waitUntil: 'networkidle' });
  await page.locator('#league-workspace').waitFor({ timeout: 5000 });

  // Member 2 proposes trade to Member 1 -> Member 1 accepts via Option E confirm dialog!
  const ws2 = (await apiJson(adminPage, `/leagues/${secondLeagueId}/workspace?week=1`)).body;
  const ws1 = (await apiJson(page, `/leagues/${secondLeagueId}/workspace?week=1`)).body;
  const m1Id = (await apiJson(page, '/auth/me')).body.user.id;
  const tradeOfferRes = await apiJson(adminPage, `/leagues/${secondLeagueId}/trades`, {
    recipient: m1Id,
    give: [ws2.roster[0]],
    take: [ws1.roster[0]],
  });
  assert.ok([200, 201].includes(tradeOfferRes.status), `Member 2 sent trade offer (status=${tradeOfferRes.status})`);
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('[data-workspace-action="trade-action"][data-response="accept"]').waitFor({ timeout: 5000 });
  await page.locator('[data-workspace-action="trade-action"][data-response="accept"]').click();
  await page.locator('#pb-action-dialog[open]').waitFor({ timeout: 5000 });
  assert.match(await page.locator('#pb-dialog-title').textContent(), /Accept trade offer/i, 'Trade accept opens Option E confirm dialog');
  await page.locator('#pb-action-dialog [data-dialog-confirm]').click();
  await page.locator('#pb-action-dialog[open]').waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForFunction(() => /ACCEPTED/.test(document.querySelector('#league-workspace')?.textContent || ''));

  // B-009: Click Drop on #leagues -> Option E confirm <dialog> opens and drops player
  const dropCountBefore = await page.locator('[data-workspace-action="drop"]').count();
  await page.locator('[data-workspace-action="drop"]').first().click();
  await page.locator('#pb-action-dialog[open]').waitFor({ timeout: 5000 });
  assert.match(await page.locator('#pb-dialog-title').textContent(), /^Drop .+\?$/i, 'B-009: Drop opens Option E confirm dialog');
  await page.locator('#pb-action-dialog [data-dialog-confirm]').click();
  await page.locator('#pb-action-dialog[open]').waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForFunction((n) => document.querySelectorAll('[data-workspace-action="drop"]').length === n - 1, dropCountBefore);
  console.log('PASS B-009 & trade accept: Drop and Accept trade offer use Option E confirm <dialog> and update roster cleanly');
  await ctx1.close();
  await ctx2.close();
  } finally {
    await app.close();
  }
  }

  // ---------------- 3. Live server end-to-end (Batch B): B-004, B-011, B-012, playoff-advance, B-005 (390px), B-008 (#admin) ----------------
  {
  const app = await startApp();
  const APP = app.url;
  try {
  const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await ctx1.addInitScript(() => {
    localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
    localStorage.setItem('playbook-theme', 'light');
  });
  const page = await ctx1.newPage();
  page.on('dialog', (d) => { nativeDialogs.push(`b-ctx1: ${d.type()} ${d.message()}`); d.dismiss(); });
  page.on('pageerror', (e) => pageErrors.push(`b-ctx1: ${e.message}`));

  const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
  await ctx2.addInitScript(() => {
    localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
    localStorage.setItem('playbook-theme', 'light');
  });
  const adminPage = await ctx2.newPage();
  adminPage.on('dialog', (d) => { nativeDialogs.push(`b-ctx2: ${d.type()} ${d.message()}`); d.dismiss(); });
  adminPage.on('pageerror', (e) => pageErrors.push(`b-ctx2: ${e.message}`));

  await page.goto(`${APP}/#account`, { waitUntil: 'networkidle' });
  const created = await apiJson(page, '/leagues', { name: 'QA Commish League', faab: 100 });
  assert.equal(created.status, 201, 'Created league for Batch B');
  const secondLeagueId = created.body.id;
  await page.evaluate((id) => localStorage.setItem('pb-selected-league', id), secondLeagueId);

  await adminPage.goto(`${APP}/#account`, { waitUntil: 'networkidle' });
  await adminPage.locator('[data-platform-dev-role="ADMIN"]').click();
  await adminPage.waitForFunction(() => document.querySelector('[data-platform-dev-role="ADMIN"]')?.getAttribute('aria-pressed') === 'true');
  assert.equal((await apiJson(adminPage, '/leagues/join', { code: created.body.code })).status, 200, 'Member 2 joined Batch B league');

  // Lock week 1 briefly in the future (1.2s) so week 1 scores cleanly after stat import, allowing B-012 season-archive to succeed end-to-end
  assert.equal((await apiJson(page, `/leagues/${secondLeagueId}/week-lock`, { week: 1, locksAt: new Date(Date.now() + 1200).toISOString() })).status, 200, 'Week 1 lock scheduled');

  // B-004, B-011, B-012 on #commish: Generate schedule -> verify real table headers (0 "Column 1".."Column 4"), import stats twice -> Restore version (B-011), Archive season (B-012)
  await page.goto(`${APP}/#commish`, { waitUntil: 'networkidle' });
  await page.locator('details[data-engine-section="season"] > summary').click();
  await page.locator('form[data-engine-form="season-create"] input[name="weeks"]').fill('1');
  await page.locator('form[data-engine-form="season-create"] button').click();
  await page.waitForFunction(() => document.querySelectorAll('details[data-engine-section="season"] table').length === 2, { timeout: 5000 });
  // Re-open season details after re-render (it starts collapsed — the exact B-004 trigger!)
  await page.locator('details[data-engine-section="season"] > summary').click();
  const commishHeaders = await page.evaluate(() =>
    [...document.querySelectorAll('details[data-engine-section="season"] table')].map((t) =>
      [...t.querySelectorAll('thead th')].map((th) => th.textContent.replace(/[↕↓↑]/g, '').trim()),
    ),
  );
  assert.deepEqual(commishHeaders[0], ['Team', 'W–L–T', 'PF', 'PA'], `B-004: standings headers mismatch: ${JSON.stringify(commishHeaders[0])}`);
  assert.deepEqual(commishHeaders[1], ['Week', 'Matchup', 'Scores', 'Stage'], `B-004: schedule headers mismatch: ${JSON.stringify(commishHeaders[1])}`);
  assert.ok(!commishHeaders.flat().some((h) => /^Column \d+$/.test(h)), 'B-004: must have ZERO "Column 1".."Column 4" headers');
  console.log('PASS B-004: #commish standings & schedule tables preserve descriptive headers (0 "Column 1".."Column 4") even after initializing inside closed <details>');

  // Wait for week 1 lock to pass, then import two versions of Week 1 stats so "Restore this version" (B-011) and "Archive completed season" (B-012) both succeed end-to-end
  await page.waitForTimeout(1300);
  const zeroStats = { passYards: 0, passTD: 0, interceptions: 0, rushYards: 0, rushTD: 0, receptions: 0, receiveYards: 0, receiveTD: 0, fumblesLost: 0, twoPoint: 0 };
  const s1 = await apiJson(page, `/leagues/${secondLeagueId}/stat-import`, {
    week: 1, provider: 'QA Feed', version: 'v1', asOf: new Date().toISOString(), rows: { allen: { ...zeroStats, passYards: 250 } },
  });
  assert.equal(s1.status, 200, 'Stat import v1 succeeded');
  const s2 = await apiJson(page, `/leagues/${secondLeagueId}/stat-import`, {
    week: 1, provider: 'QA Feed', version: 'v2', asOf: new Date().toISOString(), rows: { allen: { ...zeroStats, passYards: 300 } },
  });
  assert.equal(s2.status, 200, 'Stat import v2 succeeded');
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('details[data-engine-section="season"] > summary').click();
  await page.locator('[data-engine-action="stat-activate"]').first().waitFor({ timeout: 5000 });
  await page.locator('[data-engine-action="stat-activate"]').first().click();
  await page.locator('#pb-action-dialog[open]').waitFor({ timeout: 5000 });
  assert.match(await page.locator('#pb-dialog-title').textContent(), /Restore stat import version/i, 'B-011: stat-activate opens Option E confirm dialog');
  await page.locator('#pb-action-dialog [data-dialog-confirm]').click();
  await page.locator('#pb-action-dialog[open]').waitFor({ state: 'detached', timeout: 5000 });
  console.log('PASS B-011: Restore this version opens Option E confirm <dialog> and restores stat import cleanly');

  // B-012: Archive completed season opens Option E confirm <dialog>
  await page.waitForTimeout(150);
  await page.locator('details[data-engine-section="season"] > summary').click();
  await page.locator('[data-engine-action="season-archive"]').waitFor({ timeout: 5000 });
  await page.locator('[data-engine-action="season-archive"]').click();
  await page.locator('#pb-action-dialog[open]').waitFor({ timeout: 5000 });
  assert.match(await page.locator('#pb-dialog-title').textContent(), /Archive completed season/i, 'B-012: season-archive opens Option E confirm dialog');
  await page.locator('#pb-action-dialog [data-dialog-confirm]').click();
  await page.locator('#pb-action-dialog[open]').waitFor({ state: 'detached', timeout: 5000 });
  await page.waitForTimeout(150);
  await page.locator('details[data-engine-section="season"] > summary').click();
  assert.match(await page.locator('details[data-engine-section="season"]').textContent(), /Archived/, 'B-012: season archived cleanly');
  console.log('PASS B-012: Archive completed season opens Option E confirm <dialog> and archives season cleanly');

  // Also verify playoff-advance uses Option E confirm dialog cleanly (using a lightweight route mock for playoffs: 4)
  {
    await page.route(`**/api/leagues/${secondLeagueId}/season`, async (route) => {
      const resp = await route.fetch();
      const body = await resp.json();
      body.archived = false;
      body.playoffs = 4;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('details[data-engine-section="season"] > summary').click();
    await page.locator('[data-engine-action="playoff-advance"]').waitFor({ timeout: 5000 });
    await page.locator('[data-engine-action="playoff-advance"]').click();
    await page.locator('#pb-action-dialog[open]').waitFor({ timeout: 5000 });
    assert.match(await page.locator('#pb-dialog-title').textContent(), /Create championship final/i, 'playoff-advance opens Option E confirm dialog');
    await page.keyboard.press('Escape');
    await page.locator('#pb-action-dialog[open]').waitFor({ state: 'detached', timeout: 5000 });
    await page.unroute(`**/api/leagues/${secondLeagueId}/season`);
  }

  // B-005: Mobile 390x844 tap targets on #leagues (>= 40px tall for all jump buttons and management summaries)
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${APP}/#leagues`, { waitUntil: 'networkidle' });
  await page.locator('#league-workspace .workspace-jump button').first().waitFor({ timeout: 5000 });
  const mobileTargets = await page.evaluate(() => {
    const els = [
      ...document.querySelectorAll('#league-workspace .workspace-jump button'),
      ...document.querySelectorAll('#league-workspace details > summary'),
      ...document.querySelectorAll('#native-engine details > summary'),
    ];
    return els.map((el) => ({
      text: el.textContent.trim().slice(0, 40),
      height: Math.round(el.getBoundingClientRect().height),
      offsetHeight: el.offsetHeight,
    }));
  });
  assert.ok(mobileTargets.length >= 10, `B-005: expected >=10 jump buttons & summaries, got ${mobileTargets.length}`);
  const tooSmall = mobileTargets.filter((t) => t.height < 40 || t.offsetHeight < 40);
  assert.deepEqual(tooSmall, [], `B-005: controls under 40px at 390px: ${JSON.stringify(tooSmall)}`);
  const mobOverflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.ok(mobOverflow <= 1, `B-005: #leagues mobile overflow ${mobOverflow}px`);
  console.log(`PASS B-005: all ${mobileTargets.length} #leagues jump buttons and management <summary> controls measure >=40px tall at 390px (min=${Math.min(...mobileTargets.map((t) => t.height))}px, overflow=${mobOverflow}px)`);

  // B-008: #admin in ADMIN view renders Live status, Model readiness (honest 503 unavailable), and Prediction inputs panels
  await adminPage.goto(`${APP}/#admin`, { waitUntil: 'networkidle' });
  await adminPage.locator('[data-admin-panel="live-status"]').waitFor({ timeout: 5000 });
  await adminPage.locator('[data-admin-panel="model-readiness"]').waitFor({ timeout: 5000 });
  await adminPage.locator('[data-admin-panel="prediction-inputs"]').waitFor({ timeout: 5000 });
  const adminPanels = await adminPage.evaluate(() => {
    const read = (k) => document.querySelector(`[data-admin-panel="${k}"]`)?.innerText || '';
    return {
      live: read('live-status'),
      readiness: read('model-readiness'),
      inputs: read('prediction-inputs'),
      hasOverview: /Accounts/.test(document.body.innerText) && /Audit trail/.test(document.body.innerText),
    };
  });
  assert.equal(adminPanels.hasOverview, true, 'B-008: Admin overview & audit trail still render');
  assert.match(adminPanels.live, /Live status[\s\S]*Primary fresh/i, 'B-008: Live status card rendered');
  assert.match(adminPanels.readiness, /Model readiness[\s\S]*MODEL_READINESS_ARTIFACT_UNAVAILABLE|Model readiness[\s\S]*Catalog rows/i, 'B-008: Model readiness renders honest 503 unavailable or snapshot data');
  assert.match(adminPanels.inputs, /Prediction inputs[\s\S]*Catalog rows|Prediction inputs[\s\S]*Unavailable/i, 'B-008: Prediction inputs card rendered');
  console.log('PASS B-008: #admin renders Live status, Model readiness (honest 503 unavailable state), and Prediction inputs alongside Admin overview');

  await ctx1.close();
  await ctx2.close();
  } finally {
    await app.close();
  }
  }

  assert.deepEqual(nativeDialogs, [], `Expected ZERO native prompt/confirm dialogs, got: ${nativeDialogs.join(' | ')}`);
  assert.deepEqual(pageErrors, [], `Expected ZERO page errors, got: ${pageErrors.join(' | ')}`);
  console.log('PASS QA Part B browser regression suite (B-001..B-012, 0 native dialogs, 0 page errors).');
} finally {
  await browser.close();
}
