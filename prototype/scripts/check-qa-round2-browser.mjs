// Playwright regression suite for QA Round 2 (6 majors + 8 minors + Coordinator stale-label check).
// Uses check-lib-browser.mjs (keeps PLAYBOOK_DEV_PREVIEW_AUTH default 'false' in check-lib-browser.mjs).
// Optional: set SHOTS_DIR to save the 4 visual verification PNGs.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { launchBrowser, startApp } from './check-lib-browser.mjs';

const shotsDir = process.env.SHOTS_DIR || '';
if (shotsDir) await mkdir(shotsDir, { recursive: true });

async function apiJson(page, apiPath, body) {
  return page.evaluate(async ({ apiPath, body }) => {
    const r = await fetch('/api' + apiPath, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, body: await r.json().catch(() => null) };
  }, { apiPath, body });
}

const browser = await launchBrowser();
const pageErrors = [];

try {
  // ============================================================================
  // PART 1: Sample-mode QA Round 2 checks (A2-001, A2-002, A2-003, A2-005,
  //         A2-006, A2-007, A2-008, A2-009, Coordinator stale-label check)
  // ============================================================================
  const sampleApp = await startApp();
  const SAMPLE_APP = sampleApp.url;
  try {
    async function newSampleContext(viewport, theme = 'light', reducedMotion = 'no-preference') {
      const ctx = await browser.newContext({
        viewport,
        isMobile: viewport.width < 500,
        hasTouch: viewport.width < 500,
        reducedMotion,
      });
      await ctx.addInitScript((t) => {
        localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
        localStorage.setItem('playbook-theme', t);
      }, theme);
      await ctx.route('**/api/football/**', (r) =>
        r.fulfill({ contentType: 'application/json', body: JSON.stringify({ games: [], identities: [] }) }),
      );
      await ctx.route('**/api/players/*/research*', (r) =>
        r.fulfill({ contentType: 'application/json', body: JSON.stringify({ player: null, history: [], news: [], schedule: [], projections: [], sources: [], missing: [] }) }),
      );
      await ctx.route('**/api/auth/me', (r) =>
        r.fulfill({ contentType: 'application/json', body: JSON.stringify({ user: null, devPreviewAuth: false }) }),
      );
      await ctx.route('**/api/trending*', (r) =>
        r.fulfill({ contentType: 'application/json', body: JSON.stringify({ added: [], dropped: [] }) }),
      );
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(`sample: ${e.message}`));
      return { ctx, page };
    }

    // --- 1A. Coordinator stale-label check + A2-006 + A2-008 (#team Refresh) + A2-009 (refused swap toast) + A2-002 + A2-008 (#players RB) at 390x844 light (motion ON) ---
    {
      const { ctx, page } = await newSampleContext({ width: 390, height: 844 }, 'light', 'no-preference');
      await page.goto(`${SAMPLE_APP}/#team`, { waitUntil: 'networkidle' });
      await page.locator('.pb-more summary').waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);

      // Coordinator stale-label check on fresh profile
      const headerText = await page.locator('.dashboard-header').innerText();
      assert.ok(!/Panthers|Packers|Sunday Syndicate/i.test(headerText), `Coordinator check: stale brand found in header: ${headerText}`);
      assert.match(await page.locator('#league-current').innerText(), /12-Team PPR/, 'Coordinator check: header shows 12-Team PPR');
      console.log('PASS Coordinator stale-label check: fresh profile header shows 12-Team PPR · Your Team (0 Panthers/Packers/Sunday Syndicate)');

      // A2-006: #team 390px ⋯ overflow menu fully on-screen (left >= 8px) and above score cards/panels; real click on Reset works
      await page.locator('.pb-more summary').click();
      await page.locator('.pb-more[open] [data-sample="reset"]').waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);
      const moreCheck = await page.evaluate(() => {
        const pop = document.querySelector('.pb-more > div');
        const btn = document.querySelector('.pb-more [data-sample="reset"]');
        const pr = pop.getBoundingClientRect();
        const br = btn.getBoundingClientRect();
        const hit = document.elementFromPoint(br.left + br.width / 2, br.top + br.height / 2);
        return {
          popLeft: Math.round(pr.left),
          popRight: Math.round(pr.right),
          btnLeft: Math.round(br.left),
          btnRight: Math.round(br.right),
          hitOk: hit === btn || btn.contains(hit),
          hitDesc: hit ? `${hit.tagName}.${hit.className}` : 'null',
        };
      });
      assert.ok(moreCheck.popLeft >= 8, `A2-006: .pb-more popover left (${moreCheck.popLeft}px) must be >= 8px at 390px`);
      assert.ok(moreCheck.popRight <= 382, `A2-006: .pb-more popover right (${moreCheck.popRight}px) must fit inside 390px`);
      assert.ok(moreCheck.btnLeft >= 8, `A2-006: Reset button left (${moreCheck.btnLeft}px) must be >= 8px`);
      assert.equal(moreCheck.hitOk, true, `A2-006: Reset button must paint above score cards, hit=${moreCheck.hitDesc}`);
      if (shotsDir) {
        await page.screenshot({ path: path.join(shotsDir, 'team-more-menu-390.png'), fullPage: false });
      }
      await page.locator('.pb-more [data-sample="reset"]').click({ timeout: 4000 });
      await page.waitForFunction(() => /Sample workspace restored/i.test(document.querySelector('#sample-message')?.textContent || ''));
      console.log(`PASS A2-006 (390 light): ⋯ menu on-screen (left=${moreCheck.popLeft}px, right=${moreCheck.popRight}px), paints above cards, Reset clicked cleanly`);

      // A2-008 (#team Refresh scores): focus stays on [data-sample-refresh] after live refresh completes
      await page.locator('[data-sample-refresh]').focus();
      await page.locator('[data-sample-refresh]').click();
      await page.waitForTimeout(350);
      const refreshActive = await page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        isRefresh: Boolean(document.activeElement?.matches?.('[data-sample-refresh]')),
      }));
      assert.equal(refreshActive.isRefresh, true, `A2-008: Focus dropped after Refresh scores (active=${refreshActive.tag})`);

      // A2-009 (#team refused swap): scrolled down to Jordan Love, tap swap with empty bench -> visible #toast in viewport!
      const qbSwap = page.locator('[data-sample="swap"][data-slot="0"]');
      await qbSwap.scrollIntoViewIfNeeded();
      await qbSwap.click();
      await page.waitForTimeout(120);
      const refusedCheck = await page.evaluate(() => {
        const t = document.querySelector('#toast');
        const tr = t.getBoundingClientRect();
        const ts = getComputedStyle(t);
        return {
          hasShow: t.classList.contains('show'),
          text: t.textContent.trim(),
          opacity: ts.opacity,
          inViewport: tr.top >= 0 && tr.bottom <= window.innerHeight,
          sampleMsg: document.querySelector('#sample-message')?.textContent.trim() || '',
        };
      });
      assert.equal(refusedCheck.hasShow, true, 'A2-009: Refused swap must activate #toast.show');
      assert.match(refusedCheck.text, /No eligible replacement/i, `A2-009: Visible toast must contain refusal message (got "${refusedCheck.text}")`);
      assert.equal(refusedCheck.inViewport, true, 'A2-009: Refused swap toast must be inside viewport');
      assert.match(refusedCheck.sampleMsg, /No eligible replacement/i, 'A2-009: #sample-message still records refusal for screen readers');
      console.log('PASS A2-009 (390): Refused empty-bench swap surfaces in-viewport #toast while keeping #sample-message');

      // A2-002 (#players 390px toast vs .compare-bar) + A2-008 (#players RB filter focus)
      await page.goto(`${SAMPLE_APP}/#players`, { waitUntil: 'networkidle' });
      await page.locator('[data-compare="allen"]').waitFor({ timeout: 5000 });
      await page.locator('[data-compare="allen"]').check();
      await page.locator('[data-compare="jackson"]').check();
      await page.locator('[data-watch="mcbride"]').click();
      await page.waitForTimeout(100);
      const stackCheck = await page.evaluate(() => {
        const hasClass = document.documentElement.classList.contains('has-compare-bar');
        const tabbar = document.querySelector('.m-tabbar').getBoundingClientRect();
        const compare = document.querySelector('.compare-bar').getBoundingClientRect();
        const toast = document.querySelector('#toast').getBoundingClientRect();
        return {
          hasClass,
          toastBottom: Math.round(toast.bottom),
          compareTop: Math.round(compare.top),
          compareBottom: Math.round(compare.bottom),
          tabTop: Math.round(tabbar.top),
        };
      });
      assert.equal(stackCheck.hasClass, true, 'A2-002: html.has-compare-bar must be active when compare bar is open');
      assert.ok(stackCheck.toastBottom <= stackCheck.compareTop, `A2-002: #toast bottom (${stackCheck.toastBottom}) must sit ABOVE .compare-bar top (${stackCheck.compareTop})`);
      assert.ok(stackCheck.compareBottom <= stackCheck.tabTop, `A2-002: .compare-bar bottom (${stackCheck.compareBottom}) must stay above .m-tabbar (${stackCheck.tabTop})`);
      await page.locator('#clear-compare').click();
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('has-compare-bar')), false, 'A2-002: html.has-compare-bar cleared when compare bar closes');
      console.log(`PASS A2-002 (390): #toast (bottom=${stackCheck.toastBottom}) stacks cleanly above .compare-bar (top=${stackCheck.compareTop}, bottom=${stackCheck.compareBottom}) above .m-tabbar (${stackCheck.tabTop})`);

      // A2-008 (#players position filter RB): focus stays on RB button after render()
      await page.locator('button[data-position="RB"]').click();
      await page.waitForTimeout(300);
      const rbFocus = await page.evaluate(() => ({
        tag: document.activeElement?.tagName,
        pos: document.activeElement?.dataset?.position || null,
      }));
      assert.equal(rbFocus.pos, 'RB', `A2-008: Focus must remain on RB button after filter click (got ${rbFocus.tag} pos=${rbFocus.pos})`);
      console.log('PASS A2-008 (#players RB & #team Refresh scores): focus stays on activated control (never drops to BODY)');

      await ctx.close();
    }

    // --- 1B. A2-005 (#standings 390 dark records Not supplied) & A2-007 (#standings & #lab 1280 dark Columns menu) ---
    {
      const { ctx, page } = await newSampleContext({ width: 390, height: 844 }, 'dark', 'no-preference');
      await page.goto(`${SAMPLE_APP}/#standings`, { waitUntil: 'networkidle' });
      await page.locator('.data-panel table tbody tr').first().waitFor({ timeout: 5000 });
      const standingsCells = await page.evaluate(() =>
        [...document.querySelectorAll('.data-panel table tbody tr')].map((tr) => ({
          team: tr.cells[0]?.innerText.trim(),
          played: tr.cells[2]?.innerText.trim(),
          record: tr.cells[3]?.innerText.trim(),
          pf: tr.cells[4]?.innerText.trim(),
          pa: tr.cells[5]?.innerText.trim(),
        })),
      );
      assert.equal(standingsCells.length, 12, 'A2-005: 12 teams on #standings');
      for (const r of standingsCells) {
        assert.equal(r.played, 'Not supplied', `A2-005: ${r.team} Played must be "Not supplied", got "${r.played}"`);
        assert.equal(r.record, 'Not supplied', `A2-005: ${r.team} Record must be "Not supplied", got "${r.record}"`);
        assert.equal(r.pf, 'Not supplied');
        assert.equal(r.pa, 'Not supplied');
      }
      console.log('PASS A2-005 (390 dark): #standings renders Played, W–L–T, PF, PA as "Not supplied" (zero 0 / 0–0–0)');
      await ctx.close();
    }

    {
      const { ctx, page } = await newSampleContext({ width: 1280, height: 800 }, 'dark', 'no-preference');
      // #standings Columns menu
      await page.goto(`${SAMPLE_APP}/#standings`, { waitUntil: 'networkidle' });
      await page.locator('.table-tools-toggle > summary').waitFor({ timeout: 5000 });
      await page.locator('.table-tools-toggle > summary').click();
      await page.locator('.column-options > summary').click();
      await page.locator('.column-options[open] input[data-visible]').first().waitFor({ timeout: 5000 });
      await page.waitForTimeout(200);

      if (shotsDir) {
        await page.screenshot({ path: path.join(shotsDir, 'standings-columns-menu-1280.png'), fullPage: false });
      }

      const standingsHits = await page.evaluate(() => {
        const menu = document.querySelector('.column-options[open] > div');
        const items = [...menu.querySelectorAll('input[data-visible], button[data-move]')];
        return items.map((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return {
            ok: hit === el || el.contains(hit) || menu.contains(hit),
            hitTag: hit?.tagName,
            desc: el.getAttribute('aria-label') || el.closest('label')?.textContent.trim(),
          };
        });
      });
      const blockedStandings = standingsHits.filter((h) => !h.ok);
      assert.deepEqual(blockedStandings, [], `A2-007 (#standings): Columns menu items covered by table: ${JSON.stringify(blockedStandings)}`);

      // Real Playwright click on PF checkbox (index 4, well below first item!) and move Played button
      await page.locator('.column-options[open] input[data-visible="4"]').click({ timeout: 4000 });
      const pfHidden = await page.evaluate(() => document.querySelector('.data-panel table thead th:nth-child(5)')?.hidden);
      assert.equal(pfHidden, true, 'A2-007 (#standings): Clicking PF checkbox must hide PF column');
      await page.locator('.column-options[open] button[data-move="2"][data-direction="1"]').click({ timeout: 4000 });

      // #lab Columns menu
      await page.goto(`${SAMPLE_APP}/#lab`, { waitUntil: 'networkidle' });
      await page.locator('.table-tools-toggle > summary').waitFor({ timeout: 5000 });
      await page.locator('.table-tools-toggle > summary').click();
      await page.locator('.column-options > summary').click();
      await page.locator('.column-options[open] input[data-visible]').first().waitFor({ timeout: 5000 });
      await page.waitForTimeout(150);

      const labHits = await page.evaluate(() => {
        const menu = document.querySelector('.column-options[open] > div');
        const items = [...menu.querySelectorAll('input[data-visible], button[data-move]')];
        return items.map((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return {
            ok: hit === el || el.contains(hit) || menu.contains(hit),
            hitTag: hit?.tagName,
            desc: el.getAttribute('aria-label') || el.closest('label')?.textContent.trim(),
          };
        });
      });
      const blockedLab = labHits.filter((h) => !h.ok);
      assert.deepEqual(blockedLab, [], `A2-007 (#lab): Columns menu items covered by table: ${JSON.stringify(blockedLab)}`);
      await page.locator('.column-options[open] input[data-visible="2"]').click({ timeout: 4000 });
      const labColHidden = await page.evaluate(() => document.querySelector('.data-panel table thead th:nth-child(3)')?.hidden);
      assert.equal(labColHidden, true, 'A2-007 (#lab): Clicking Sample PPR checkbox must hide column');
      console.log(`PASS A2-007 (1280 dark): Columns menu paints cleanly above table on #standings (${standingsHits.length} controls) and #lab (${labHits.length} controls)`);
      await ctx.close();
    }

    // --- 1C. A2-001 (sample #week-select disabled/fixed) + A2-003 (#matchup & #team post-claim / post-trade honesty) at 1280x800 light ---
    {
      const { ctx, page } = await newSampleContext({ width: 1280, height: 800 }, 'light', 'reduce');

      // A2-001: sample mode screenshot fixture locks #week-select to single disabled option with honest note
      await page.goto(`${SAMPLE_APP}/#matchup`, { waitUntil: 'networkidle' });
      await page.locator('.league-dropdown > summary').click();
      const sampleWeekCheck = await page.evaluate(() => {
        const sel = document.querySelector('#week-select');
        const note = document.querySelector('#week-select-note');
        return {
          disabled: sel.disabled,
          optionCount: sel.options.length,
          optionText: sel.options[0]?.textContent?.trim() || '',
          noteText: note?.textContent?.trim() || '',
        };
      });
      assert.equal(sampleWeekCheck.disabled, true, 'A2-001: #week-select must be disabled in screenshot fixture sample mode');
      assert.equal(sampleWeekCheck.optionCount, 1, `A2-001: #week-select must have 1 fixed option, got ${sampleWeekCheck.optionCount}`);
      assert.match(sampleWeekCheck.optionText, /Week not stated/i, 'A2-001: Fixed option explains Week not stated');
      assert.match(sampleWeekCheck.noteText, /screenshot fixture/i, 'A2-001: Honest note explains screenshot fixture');
      await page.keyboard.press('Escape');
      console.log(`PASS A2-001 (1280 light): Sample #week-select disabled with single fixed option "${sampleWeekCheck.optionText}"`);

      // A2-003: Claim AJ Dillon ($5), process, trade Bijan Robinson for Jahmyr Gibbs, check #matchup & #team
      await page.goto(`${SAMPLE_APP}/#transactions`, { waitUntil: 'networkidle' });
      await page.locator('[data-sample-form="claim"] select[name="player"]').selectOption('sl_6828');
      await page.locator('[data-sample-form="claim"] input[name="bid"]').fill('5');
      await page.locator('[data-sample-form="claim"] button').click();
      await page.locator('[data-sample="resolve"]:not([disabled])').click();
      await page.waitForFunction(() => /Practice claim awarded: AJ Dillon \$5/i.test(document.querySelector('#content')?.textContent || ''));

      await page.locator('[data-sample-form="trade-review"] select[name="give"]').selectOption('bijan');
      await page.locator('[data-sample-form="trade-review"] select[name="take"]').selectOption('gibbs');
      await page.locator('[data-sample-form="trade-review"] button').click();
      await page.locator('[data-sample="trade-confirm"]').click();
      await page.waitForFunction(() => /Practice trade accepted.*Bijan Robinson for Jahmyr Gibbs/i.test(document.querySelector('#content')?.textContent || ''));

      // Check #matchup honesty
      await page.goto(`${SAMPLE_APP}/#matchup`, { waitUntil: 'networkidle' });
      await page.locator('.nfl-match-header').waitFor({ timeout: 5000 });
      const matchupCheck = await page.evaluate(() => {
        const away = document.querySelector('.nfl-match-team.away');
        const rows = [...document.querySelectorAll('.op-sb-row')].map((r) => r.innerText.replace(/\s+/g, ' ').trim());
        return {
          awayScore: away?.querySelector('.nfl-score')?.textContent.trim(),
          awayLabel: away?.querySelector('.op-sb-label')?.textContent.trim(),
          rows,
          fullText: document.querySelector('.nfl-match-header')?.innerText || '',
        };
      });
      assert.equal(matchupCheck.awayScore, '11.5', `A2-003: Fourth & Forever should show 11.5 (Bijan), got ${matchupCheck.awayScore}`);
      assert.equal(matchupCheck.awayLabel, 'From your screenshot (practice trade)', `A2-003: Away score label must be honest, got "${matchupCheck.awayLabel}"`);
      assert.ok(matchupCheck.rows.some((r) => /1 of 9 · Partial \(practice trade\)/.test(r)), `A2-003: Away count row must say "1 of 9 · Partial (practice trade)", got ${JSON.stringify(matchupCheck.rows)}`);
      assert.ok(!matchupCheck.fullText.includes('0 of 9'), 'A2-003: Must NOT show "0 of 9" beside 11.5');
      assert.ok(!matchupCheck.fullText.includes('Fictional team · Not supplied'), 'A2-003: Must NOT show "Fictional team · Not supplied" beside 11.5');
      if (shotsDir) {
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: path.join(shotsDir, 'matchup-after-trade-1280.png'), fullPage: false });
      }

      // Check #team honesty with 1 practice bench player
      await page.goto(`${SAMPLE_APP}/#team`, { waitUntil: 'networkidle' });
      await page.locator('.week-strip').waitFor({ timeout: 5000 });
      const teamCheck = await page.evaluate(() => ({
        stripText: document.querySelector('.week-strip')?.innerText || '',
        benchSummary: document.querySelector('.nfl-bench > summary')?.innerText || '',
        statsText: document.querySelector('.op-stats')?.innerText || '',
      }));
      assert.match(teamCheck.stripText, /9 starters · 1 practice bench/i, `A2-003: #team strip must reflect 1 practice bench, got "${teamCheck.stripText}"`);
      assert.ok(!/Bench Not supplied/i.test(teamCheck.stripText), 'A2-003: #team strip must NOT say "Bench Not supplied" when bench has 1 player');
      assert.match(teamCheck.benchSummary, /1 practice bench/i, `A2-003: Bench summary must say "1 practice bench", got "${teamCheck.benchSummary}"`);
      assert.ok(!/Opponent points \(fictional team, not supplied\)/i.test(teamCheck.statsText), 'A2-003: Stat cards must not claim opponent points are not supplied when opponent holds Bijan 11.5');

      // Reset sample workspace -> confirm "Bench Not supplied" returns when bench is empty
      await page.locator('.pb-more > summary').click();
      await page.locator('[data-sample="reset"]').click();
      await page.waitForFunction(() => /9 starters · Bench Not supplied/i.test(document.querySelector('.week-strip')?.textContent || ''));
      console.log('PASS A2-003 (1280 light): Post-claim/post-trade #matchup (11.5 + 1 of 9 · Partial (practice trade)) and #team (9 starters · 1 practice bench) are completely consistent');
      await ctx.close();
    }
  } finally {
    await sampleApp.close();
  }

  // ============================================================================
  // PART 2: Saved-mode QA Round 2 checks (B2-001, B2-002, B2-003, B2-004,
  //         B2-006, B2-007)
  // ============================================================================
  const prevPreviewEnv = process.env.PLAYBOOK_DEV_PREVIEW_AUTH;
  process.env.PLAYBOOK_DEV_PREVIEW_AUTH = 'true';
  const savedApp = await startApp();
  const SAVED_APP = savedApp.url;
  try {
    const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx1.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
      localStorage.setItem('playbook-theme', 'light');
    });
    const page = await ctx1.newPage();
    page.on('pageerror', (e) => pageErrors.push(`saved-ctx1: ${e.message}`));

    const ctx2 = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx2.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
      localStorage.setItem('playbook-theme', 'light');
    });
    const adminPage = await ctx2.newPage();
    // Drafts normally update over a WebSocket (shared.test.mjs). Block it here so B2-001 covers the 5 s fallback.
    for (const p of [page, adminPage]) await p.routeWebSocket('**/ws?*', ws => ws.close());
    adminPage.on('pageerror', (e) => pageErrors.push(`saved-ctx2: ${e.message}`));

    // Create 2-member saved league
    await page.goto(`${SAVED_APP}/#account`, { waitUntil: 'networkidle' });
    const created = await apiJson(page, '/leagues', { name: 'QA Round 2 League', faab: 100 });
    assert.equal(created.status, 201, 'Created saved league');
    const leagueId = created.body.id;
    await page.evaluate((id) => localStorage.setItem('pb-selected-league', id), leagueId);

    await adminPage.goto(`${SAVED_APP}/#account`, { waitUntil: 'networkidle' });
    await adminPage.locator('[data-platform-dev-role="ADMIN"]').click();
    await adminPage.waitForFunction(() => document.querySelector('[data-platform-dev-role="ADMIN"]')?.getAttribute('aria-pressed') === 'true');
    assert.equal((await apiJson(adminPage, '/leagues/join', { code: created.body.code })).status, 200, 'Member 2 joined');

    // --- B2-002: Saved mode #team Week 12 -> header #week-select has 18 options, value 12, bidirectional sync ---
    await page.goto(`${SAVED_APP}/#team`, { waitUntil: 'networkidle' });
    await page.locator('#saved-week').waitFor({ timeout: 5000 });
    await page.locator('#saved-week').selectOption('12');
    await page.waitForFunction(() => document.querySelector('#saved-week')?.value === '12');

    await page.locator('.league-dropdown > summary').click();
    await page.locator('#week-select').waitFor({ timeout: 5000 });
    const weekCheck = await page.evaluate(() => {
      const sel = document.querySelector('#week-select');
      return {
        disabled: sel.disabled,
        value: sel.value,
        count: sel.options.length,
        first: sel.options[0]?.textContent?.trim(),
        last: sel.options[sel.options.length - 1]?.textContent?.trim(),
        savedWeek: document.querySelector('#saved-week')?.value,
      };
    });
    assert.equal(weekCheck.disabled, false, 'B2-002: #week-select must be enabled in saved mode');
    assert.equal(weekCheck.count, 18, `B2-002: #week-select must have 18 saved weeks, got ${weekCheck.count}`);
    assert.equal(weekCheck.value, '12', `B2-002: #week-select must sync to Week 12, got "${weekCheck.value}"`);
    assert.equal(weekCheck.first, 'Week 1');
    assert.equal(weekCheck.last, 'Week 18');
    if (shotsDir) {
      await page.screenshot({ path: path.join(shotsDir, 'saved-week-select-1280.png'), fullPage: false });
    }

    // Reverse sync: change header #week-select to 15 -> #saved-week updates to 15
    await page.locator('#week-select').selectOption('15');
    await page.waitForFunction(() => document.querySelector('#saved-week')?.value === '15');
    await page.keyboard.press('Escape');
    await page.locator('#saved-week').selectOption('12');
    await page.waitForFunction(() => document.querySelector('#saved-week')?.value === '12' && document.querySelector('#week-select')?.value === '12');
    console.log('PASS B2-002 (1280 light): Saved-mode #week-select shows 18 saved weeks and stays bidirectionally synced with #saved-week (12 <-> 15)');

    // --- B2-004: Saved mode #team lock notice button opens #leagues directly at Set immutable week lock ([name=locksAt]) below sticky header ---
    const lockBtn = page.locator('.info-banner button[data-nav="leagues"][data-nav-target="native-week-lock"]');
    await lockBtn.waitFor({ timeout: 5000 });
    await lockBtn.click();
    await page.locator('#native-week-lock [name="locksAt"]').waitFor({ timeout: 5000 });
    await page.waitForTimeout(150);
    const lockJump = await page.evaluate(() => {
      const header = document.querySelector('.dashboard-header').getBoundingClientRect();
      const target = document.querySelector('#native-week-lock').getBoundingClientRect();
      const input = document.querySelector('[name="locksAt"]');
      return {
        hash: location.hash,
        nativeWeek: document.querySelector('#native-week')?.value,
        locksAtCount: document.querySelectorAll('[name="locksAt"]').length,
        headerBottom: Math.round(header.bottom),
        targetTop: Math.round(target.top),
        inputVisible: Boolean(input && input.getBoundingClientRect().height > 0),
      };
    });
    assert.equal(lockJump.hash, '#leagues', 'B2-004: Lock button must navigate to #leagues');
    assert.equal(lockJump.locksAtCount, 1, 'B2-004: [name=locksAt] form must be present on #leagues');
    assert.equal(lockJump.nativeWeek, '12', 'B2-004: #native-week synced to Week 12');
    assert.ok(lockJump.targetTop >= lockJump.headerBottom, `B2-004: #native-week-lock top (${lockJump.targetTop}) must sit below sticky header (${lockJump.headerBottom})`);
    console.log(`PASS B2-004: Saved #team lock button opens #leagues directly at #native-week-lock ([name=locksAt] count=1, top=${lockJump.targetTop}px >= header ${lockJump.headerBottom}px)`);

    // --- B2-003: League chat jump puts #native-messages heading cleanly BELOW sticky header at 1280px AND 390px ---
    for (const [label, vp] of [['1280', { width: 1280, height: 800 }], ['390', { width: 390, height: 844 }]]) {
      await page.setViewportSize(vp);
      await page.goto(`${SAVED_APP}/#team`, { waitUntil: 'networkidle' });
      await page.locator('.team-quicklinks button', { hasText: 'League chat' }).click();
      await page.locator('#native-messages').waitFor({ timeout: 5000 });
      await page.waitForFunction(() => window.scrollY > 100, { timeout: 5000 });
      await page.waitForTimeout(100);
      const chatGeom = await page.evaluate(() => {
        const header = document.querySelector('.dashboard-header').getBoundingClientRect();
        const heading = document.querySelector('#native-messages').getBoundingClientRect();
        return { headerBottom: Math.round(header.bottom), headingTop: Math.round(heading.top), scrollY: Math.round(window.scrollY) };
      });
      assert.ok(chatGeom.headingTop >= chatGeom.headerBottom, `B2-003 (${label}): #native-messages top (${chatGeom.headingTop}px) clipped under sticky header (${chatGeom.headerBottom}px)`);
      console.log(`PASS B2-003 (${label}): League chat jump places #native-messages below sticky header (headingTop=${chatGeom.headingTop}px >= headerBottom=${chatGeom.headerBottom}px)`);
    }
    await page.setViewportSize({ width: 1280, height: 800 });

    // --- B2-001: #draft 5s poll preserves chosen player in pick <select> AND unsaved queue textarea ---
    await page.goto(`${SAVED_APP}/#draft`, { waitUntil: 'networkidle' });
    await page.locator('form[data-engine-form="draft-start"] input[name="rounds"]').fill('1');
    await page.locator('form[data-engine-form="draft-start"] button').click();
    await page.locator('#native-draft-state .engine-draft-layout').waitFor({ timeout: 5000 });

    // Determine who is on the clock for pick 1 and test on that user's page!
    const draftState = (await apiJson(page, `/leagues/${leagueId}/draft-state`)).body;
    const m1Id = (await apiJson(page, '/auth/me')).body.user.id;
    const onClockPage = draftState.onClock === m1Id ? page : adminPage;
    if (onClockPage === adminPage) {
      await adminPage.evaluate((id) => localStorage.setItem('pb-selected-league', id), leagueId);
      await adminPage.goto(`${SAVED_APP}/#draft`, { waitUntil: 'networkidle' });
    }
    await onClockPage.locator('form[data-engine-form="draft-pick"] select[name="player"]').waitFor({ timeout: 5000 });
    await onClockPage.locator('form[data-engine-form="draft-pick"] select[name="player"]').selectOption('bijan');
    await onClockPage.locator('form[data-engine-form="draft-queue"] textarea[name="players"]').fill('bijan,reed');
    await onClockPage.locator('form[data-engine-form="draft-queue"] textarea[name="players"]').focus();

    // Wait >5.5s so the 5000ms draft poll fires while focus is outside #native-draft-state form!
    let pollHits = 0;
    const countPoll = (req) => {
      if (new URL(req.url()).pathname.endsWith('/draft-state')) pollHits++;
    };
    onClockPage.on('request', countPoll);
    await onClockPage.waitForTimeout(5600);
    onClockPage.off('request', countPoll);
    assert.ok(pollHits >= 1, `B2-001: Expected >=1 draft-state poll in 5.6s, got ${pollHits}`);

    const afterPoll = await onClockPage.evaluate(() => ({
      selected: document.querySelector('form[data-engine-form="draft-pick"] select[name="player"]')?.value,
      queue: document.querySelector('form[data-engine-form="draft-queue"] textarea[name="players"]')?.value,
    }));
    assert.equal(afterPoll.selected, 'bijan', `B2-001: 5s poll reset pick select from bijan to "${afterPoll.selected}"`);
    assert.equal(afterPoll.queue, 'bijan,reed', `B2-001: Queue input changed to "${afterPoll.queue}"`);

    // Submit the pick and verify Bijan Robinson was actually drafted!
    await onClockPage.locator('form[data-engine-form="draft-pick"] button').click();
    await onClockPage.waitForFunction(() => /Bijan Robinson/.test(document.querySelector('#native-draft-state .engine-draft-board')?.textContent || ''), { timeout: 5000 });
    console.log(`PASS B2-001: 5s draft poll (${pollHits} poll hit) preserved selected player "bijan" & queue text "bijan,reed", and drafted Bijan Robinson`);

    // Finish pick 2 so draft completes cleanly before season creation
    const st2 = (await apiJson(page, `/leagues/${leagueId}/draft-state`)).body;
    const picker2 = st2.onClock === m1Id ? page : adminPage;
    assert.equal((await apiJson(picker2, `/leagues/${leagueId}/draft-pick`, { player: 'allen', revision: st2.draft.revision })).status, 200);

    // --- B2-006: #commish "Record score: ... · ... · Week 1" has real ' · ' separators and ZERO literal '?' ---
    assert.equal((await apiJson(page, `/leagues/${leagueId}/week-lock`, { week: 1, locksAt: new Date(Date.now() + 1200).toISOString() })).status, 200);
    // Put drafted player into starting lineup before week 1 locks so score is non-zero (e.g. >0)
    const ws1 = (await apiJson(page, `/leagues/${leagueId}/workspace?week=1`)).body;
    const p1 = ws1.roster[0];
    const slot1 = Object.entries(ws1.slots).find(([, elig]) => elig.includes(ws1.catalog[p1]))?.[0];
    if (p1 && slot1) {
      await apiJson(page, `/leagues/${leagueId}/lineup`, { week: 1, lineup: [{ slot: slot1, player: p1 }], expected: [] });
    }
    assert.equal((await apiJson(page, `/leagues/${leagueId}/season-create`, { year: 2026, weeks: 1 })).status, 200);
    await page.waitForTimeout(1300);
    const zeroStats = { passYards: 0, passTD: 0, interceptions: 0, rushYards: 0, rushTD: 0, receptions: 0, receiveYards: 0, receiveTD: 0, fumblesLost: 0, twoPoint: 0 };
    const imp = await apiJson(page, `/leagues/${leagueId}/stat-import`, {
      week: 1,
      provider: 'QA Feed',
      version: 'v1',
      asOf: new Date().toISOString(),
      rows: { bijan: { ...zeroStats, rushYards: 80 }, allen: { ...zeroStats, passYards: 200 } },
    });
    assert.equal(imp.status, 200, 'Imported Week 1 stats for B2-006');
    await page.goto(`${SAVED_APP}/#commish`, { waitUntil: 'networkidle' });
    await page.locator('details[data-engine-section="season"] > summary').click();
    const recordText = await page.locator('details[data-engine-section="season"]').innerText();
    assert.match(recordText, /Record score:\s*\d+(?:\.\d+)?\s*·\s*.+\s*·\s*Week 1/, `B2-006: Record score must use " · " separators, got: ${recordText}`);
    assert.ok(!/Record score:.*\?/.test(recordText), `B2-006: Literal "?" found in Record score line: ${recordText}`);
    console.log('PASS B2-006: #commish Record score uses " · " separators (zero literal "?")');

    // --- B2-007: Assistant drawer renders Connect your AI cleanly in mode 'none' (no BYOM, Gemini hidden when unavailable) ---
    for (const [localCliEnabled, expectedFragment] of [
      [true, 'Sign in to Claude Code, Codex or Antigravity on this computer, then re-check.'],
      [false, 'Using your own Claude, Codex or Antigravity plan isn’t available on the hosted site yet.'],
    ]) {
      await page.route('**/api/assistant/providers', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            localCliEnabled,
            active: { mode: 'none', provider: null, model: null, effort: null },
            cliProviders: localCliEnabled
              ? [{ id: 'claude', label: 'Claude Code', cli: 'claude', efforts: ['low'], models: [{ id: 'claude-opus-5-6', label: 'Opus 5.6' }], installed: true, usable: false, auth: 'unauthenticated', hint: 'Sign in: claude auth login' }]
              : [],
            langchain: { available: false, configured: false, model: 'gemini-3.1-flash-lite', thinking: 'low' },
          }),
        }),
      );
      await page.locator('#assistant-trigger').click();
      await page.locator('#assistant-switcher .asw-bar.is-connect').waitFor({ timeout: 5000 });
      const swText = await page.locator('#assistant-switcher').textContent();
      assert.ok(swText.includes(expectedFragment), `B2-007 (localCli=${localCliEnabled}): expected Connect your AI copy, got "${swText}"`);
      assert.ok(!/BYOM|OpenRouter|LangChain|Gemini|GOOGLE_API_KEY|\.env/i.test(swText), `B2-007: removed BYOM/Gemini/key text leaked: "${swText}"`);
      assert.equal(await page.locator('#assistant-switcher [data-asw-refresh]').count(), localCliEnabled ? 1 : 0, `B2-007: refresh button count mismatch for localCli=${localCliEnabled}`);
      await page.locator('.drawer [data-close-drawer]').click();
      await page.locator('.drawer').waitFor({ state: 'detached', timeout: 5000 });
      await page.unroute('**/api/assistant/providers');
    }
    console.log('PASS B2-007: Assistant drawer renders clean Connect your AI state in mode none (local CLI & hosted; 0 BYOM, Gemini hidden when unavailable)');

    await ctx1.close();
    await ctx2.close();
  } finally {
    if (prevPreviewEnv === undefined) delete process.env.PLAYBOOK_DEV_PREVIEW_AUTH;
    else process.env.PLAYBOOK_DEV_PREVIEW_AUTH = prevPreviewEnv;
    await savedApp.close();
  }

  assert.deepEqual(pageErrors, [], `Expected 0 page errors, got: ${pageErrors.join(' | ')}`);
  console.log(`PASS QA Round 2 browser regression suite (all 6 majors + 8 minors + stale-label check; 0 page errors${shotsDir ? `; 4 shots saved to ${shotsDir}` : ''}).`);
} finally {
  await browser.close();
}
