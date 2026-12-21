// Playwright regression suite for QA Round 3 (B3-003 MAJOR + A3-001, A3-002, A3-003, B3-001).
// Uses check-lib-browser.mjs (never touches reserved ports 4200/4210/4211 or qa/).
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
  // PART 1: Saved-mode checks (B3-003 Roster format persistence + B3-001 dropdown)
  // ============================================================================
  const prevDevAuth = process.env.PLAYBOOK_DEV_PREVIEW_AUTH;
  process.env.PLAYBOOK_DEV_PREVIEW_AUTH = 'true';
  const savedApp = await startApp();
  if (prevDevAuth === undefined) delete process.env.PLAYBOOK_DEV_PREVIEW_AUTH;
  else process.env.PLAYBOOK_DEV_PREVIEW_AUTH = prevDevAuth;
  const SAVED_APP = savedApp.url;
  try {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 840 } });
    await ctx.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
      localStorage.setItem('playbook-theme', 'light');
    });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(`saved: ${e.message}`));

    await page.goto(`${SAVED_APP}/#leagues`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#platform-page')?.getAttribute('aria-busy') === 'false', { timeout: 10000 });

    // Create a fresh pristine league as USER manager
    const created = await apiJson(page, '/leagues', { name: 'QA3 Pristine League', faab: 100 });
    assert.equal(created.status, 201, `Failed to create pristine league: ${JSON.stringify(created)}`);
    const leagueId = created.body.id;

    // Select that league and navigate to #commish
    await page.evaluate((id) => {
      localStorage.setItem('pb-selected-league', id);
      localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
    }, leagueId);
    await page.goto(`${SAVED_APP}/#commish`, { waitUntil: 'networkidle' });
    await page.locator('details[data-engine-section="roster-format"] summary').waitFor({ timeout: 8000 });
    await page.waitForFunction(() => !document.querySelector('.brand-reveal'), { timeout: 5000 }).catch(() => {});

    // B3-001: In saved mode, open league dropdown and verify NO sample matchup is ticked
    await page.locator('.league-dropdown > summary').click();
    await page.locator('.league-dropdown[open] .league-popover').waitFor({ timeout: 5000 });
    const dropdownState = await page.evaluate(() => {
      const checks = [...document.querySelectorAll('[data-league-check]')].map((el) => ({
        league: el.dataset.leagueCheck,
        hidden: el.hidden,
        visible: !el.hidden && getComputedStyle(el).display !== 'none',
      }));
      const btns = [...document.querySelectorAll('.league-popover [data-league]')].map((el) => ({
        league: el.dataset.league,
        active: el.classList.contains('active'),
      }));
      const savedSel = document.querySelector('#saved-league-select');
      const selectedText = savedSel?.options?.[savedSel.selectedIndex]?.textContent?.trim() || '';
      return {
        mode: document.querySelector('#workspace-source')?.value,
        headerLabel: document.querySelector('#league-current')?.textContent?.trim() || '',
        selectedText,
        checks,
        btns,
      };
    });
    assert.equal(dropdownState.mode, 'saved', 'B3-001: workspace mode must be saved');
    assert.equal(dropdownState.selectedText, 'QA3 Pristine League', `B3-001: active saved league must be selected (got "${dropdownState.selectedText}")`);
    assert.equal(dropdownState.headerLabel, 'QA3 Pristine League', `B3-001: header label must match saved league`);
    assert.ok(dropdownState.checks.every((c) => c.hidden && !c.visible), `B3-001: sample matchups must NOT be ticked in saved mode: ${JSON.stringify(dropdownState.checks)}`);
    assert.ok(dropdownState.btns.every((b) => !b.active), `B3-001: sample matchup buttons must NOT have .active in saved mode: ${JSON.stringify(dropdownState.btns)}`);
    if (shotsDir) {
      await page.screenshot({ path: path.join(shotsDir, 'saved-league-dropdown-1280.png'), fullPage: false });
    }
    await page.keyboard.press('Escape');

    // B3-003: Roster format form — save K=Enabled, DEF=Enabled, IR=2 -> reopen -> verify prefilled -> re-save unchanged -> verify values kept!
    await page.locator('details[data-engine-section="roster-format"] summary').click();
    const formSel = 'form[data-engine-form="roster-format"]';
    await page.locator(`${formSel} select[name="kicker"]`).selectOption('true');
    await page.locator(`${formSel} select[name="defense"]`).selectOption('true');
    await page.locator(`${formSel} input[name="irSlots"]`).fill('2');
    await page.locator(`${formSel} button`).click();

    // Wait for re-render to settle and workspace config to reflect saved values
    await page.waitForFunction(() => document.querySelector('#platform-page')?.getAttribute('aria-busy') === 'false', { timeout: 8000 });
    await page.waitForTimeout(250);

    // Reopen Roster format details on #commish
    const rosterDetails = page.locator('details[data-engine-section="roster-format"]');
    if (!(await rosterDetails.evaluate((el) => el.open))) {
      await rosterDetails.locator('summary').click();
    }
    const reopenedValues = await page.evaluate(() => {
      const f = document.querySelector('form[data-engine-form="roster-format"]');
      return {
        kicker: f?.querySelector('select[name="kicker"]')?.value,
        defense: f?.querySelector('select[name="defense"]')?.value,
        irSlots: f?.querySelector('input[name="irSlots"]')?.value,
      };
    });
    assert.deepEqual(
      reopenedValues,
      { kicker: 'true', defense: 'true', irSlots: '2' },
      `B3-003: reopened Roster format form on #commish must prefill saved values (got ${JSON.stringify(reopenedValues)})`,
    );
    if (shotsDir) {
      await rosterDetails.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shotsDir, 'commish-roster-format-reopened-1280.png'), fullPage: false });
    }

    // Re-save UNCHANGED and verify values are NOT wiped
    await page.locator(`${formSel} button`).click();
    await page.waitForFunction(() => document.querySelector('#platform-page')?.getAttribute('aria-busy') === 'false', { timeout: 8000 });
    await page.waitForTimeout(250);
    if (!(await rosterDetails.evaluate((el) => el.open))) {
      await rosterDetails.locator('summary').click();
    }
    const afterResaveValues = await page.evaluate(() => {
      const f = document.querySelector('form[data-engine-form="roster-format"]');
      return {
        kicker: f?.querySelector('select[name="kicker"]')?.value,
        defense: f?.querySelector('select[name="defense"]')?.value,
        irSlots: f?.querySelector('input[name="irSlots"]')?.value,
      };
    });
    assert.deepEqual(
      afterResaveValues,
      { kicker: 'true', defense: 'true', irSlots: '2' },
      `B3-003: re-saving Roster format unchanged must preserve values (got ${JSON.stringify(afterResaveValues)})`,
    );

    // Verify backend workspace API still holds kicker=true, defense=true, irSlots=2 and slots K/DEF/IR1/IR2
    const ws = await apiJson(page, `/leagues/${leagueId}/workspace?week=1`);
    assert.equal(ws.status, 200);
    assert.deepEqual(ws.body.config, { kicker: true, defense: true, irSlots: 2 }, `B3-003: server config wiped: ${JSON.stringify(ws.body.config)}`);
    assert.ok(ws.body.slots.K && ws.body.slots.DEF && ws.body.slots.IR1 && ws.body.slots.IR2, 'B3-003: server slots must keep K, DEF, IR1, IR2');

    // Also verify #leagues (via leagueWorkspace -> enginePanel) prefills saved values identically
    await page.goto(`${SAVED_APP}/#leagues`, { waitUntil: 'networkidle' });
    await page.locator('details[data-engine-section="roster-format"] summary').waitFor({ timeout: 8000 });
    await page.locator('details[data-engine-section="roster-format"] summary').click();
    const leaguesFormValues = await page.evaluate(() => {
      const f = document.querySelector('form[data-engine-form="roster-format"]');
      return {
        kicker: f?.querySelector('select[name="kicker"]')?.value,
        defense: f?.querySelector('select[name="defense"]')?.value,
        irSlots: f?.querySelector('input[name="irSlots"]')?.value,
      };
    });
    assert.deepEqual(
      leaguesFormValues,
      { kicker: 'true', defense: 'true', irSlots: '2' },
      `B3-003: #leagues Roster format form must also prefill saved values (got ${JSON.stringify(leaguesFormValues)})`,
    );
    console.log('PASS B3-003: Roster format prefills saved K/DEF/IR on #commish and #leagues, and re-saving unchanged keeps all values');

    // Verify switching from saved mode to a sample matchup ticks ONLY that sample matchup
    await page.locator('.league-dropdown > summary').click();
    await page.locator('.league-popover [data-league="dynasty"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.workspace === 'sample', { timeout: 5000 });
    const sampleChecks = await page.evaluate(() =>
      [...document.querySelectorAll('[data-league-check]')].map((el) => ({
        league: el.dataset.leagueCheck,
        hidden: el.hidden,
      })),
    );
    assert.deepEqual(
      sampleChecks,
      [
        { league: 'syndicate', hidden: true },
        { league: 'dynasty', hidden: false },
      ],
      `B3-001: clicking dynasty sample matchup should switch to sample mode and tick ONLY dynasty`,
    );
    console.log('PASS B3-001: Saved-mode league dropdown selects active saved league with 0 sample ticks; sample mode ticks only active sample matchup');

    await ctx.close();
  } finally {
    await savedApp.close();
  }

  // ============================================================================
  // PART 2: Sample-mode checks (A3-001, A3-002, A3-003)
  // ============================================================================
  const sampleApp = await startApp();
  const SAMPLE_APP = sampleApp.url;
  try {
    async function newSampleContext(viewport, theme = 'light') {
      const ctx = await browser.newContext({
        viewport,
        isMobile: viewport.width < 500,
        hasTouch: viewport.width < 500,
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

    // --- 2A. A3-001 (390px #players: 1 player selected -> Compare bar + toast no overlap) & A3-003 (390px Filters sheet) ---
    {
      const { ctx, page } = await newSampleContext({ width: 390, height: 844 }, 'light');
      await page.goto(`${SAMPLE_APP}/#players`, { waitUntil: 'networkidle' });
      await page.locator('[data-compare]').first().waitFor({ timeout: 8000 });
      await page.waitForTimeout(250);

      // A3-001: Select ONLY ONE player -> compare bar shows "1/2 selected · Choose another player", then trigger toast
      await page.locator('[data-compare]').first().check();
      await page.locator('.compare-bar').waitFor({ timeout: 5000 });
      await page.locator('[data-watch]').first().click();
      await page.waitForTimeout(200);

      const onePlayerGeo = await page.evaluate(() => {
        const bar = document.querySelector('.compare-bar');
        const toast = document.querySelector('#toast');
        const tabbar = document.querySelector('.m-tabbar');
        const br = bar.getBoundingClientRect();
        const tr = toast.getBoundingClientRect();
        const mr = tabbar ? tabbar.getBoundingClientRect() : null;
        return {
          barText: bar.textContent.trim(),
          barTop: Math.round(br.top),
          barBottom: Math.round(br.bottom),
          barHeight: Math.round(br.height),
          toastShow: toast.classList.contains('show'),
          toastTop: Math.round(tr.top),
          toastBottom: Math.round(tr.bottom),
          tabbarTop: mr ? Math.round(mr.top) : null,
          cssVar: getComputedStyle(document.documentElement).getPropertyValue('--compare-bar-h').trim(),
        };
      });
      assert.match(onePlayerGeo.barText, /1\/2 selected/, `A3-001: expected 1/2 selected bar, got "${onePlayerGeo.barText}"`);
      assert.equal(onePlayerGeo.toastShow, true, 'A3-001: toast must be visible');
      assert.ok(
        onePlayerGeo.toastBottom <= onePlayerGeo.barTop - 6,
        `A3-001: toast (bottom=${onePlayerGeo.toastBottom}) overlaps 1-player compare bar (top=${onePlayerGeo.barTop}, h=${onePlayerGeo.barHeight}, var=${onePlayerGeo.cssVar})`,
      );
      if (onePlayerGeo.tabbarTop !== null) {
        assert.ok(
          onePlayerGeo.barBottom <= onePlayerGeo.tabbarTop - 4,
          `A3-001: compare bar (bottom=${onePlayerGeo.barBottom}) overlaps mobile tabbar (top=${onePlayerGeo.tabbarTop})`,
        );
      }
      if (shotsDir) {
        await page.screenshot({ path: path.join(shotsDir, 'players-compare-one-toast-390.png'), fullPage: false });
      }
      console.log(`PASS A3-001 (390, 1 player): #toast (bottom=${onePlayerGeo.toastBottom}) clears .compare-bar (top=${onePlayerGeo.barTop}, bottom=${onePlayerGeo.barBottom}, h=${onePlayerGeo.barHeight}, var=${onePlayerGeo.cssVar}) above tabbar (${onePlayerGeo.tabbarTop})`);

      // Clear selection before opening Filters sheet
      await page.locator('#clear-compare').click();
      await page.waitForTimeout(100);

      // A3-003: Open Filters sheet at 390px -> verify zero sideways overflow, unclipped histogram/note/Questionable, Sort buttons >= 40px
      await page.locator('.op-filter-toggle').click();
      await page.locator('dialog.pb-filter-sheet[open]').waitFor({ timeout: 5000 });
      await page.waitForTimeout(250);

      const sheetCheck = await page.evaluate(() => {
        const dlg = document.querySelector('dialog.pb-filter-sheet');
        const body = dlg.querySelector('.pb-fs-body');
        const dr = dlg.getBoundingClientRect();
        const hist = dlg.querySelector('.pb-hist');
        const hr = hist?.getBoundingClientRect();
        const note = dlg.querySelector('.pb-fs-note');
        const nr = note?.getBoundingClientRect();
        const qBtn = [...dlg.querySelectorAll('button')].find((b) => /Questionable/i.test(b.textContent));
        const qr = qBtn?.getBoundingClientRect();
        const sortGroup = dlg.querySelector('.pb-seg[aria-label="Sort by"]');
        const sortButtons = [...(sortGroup?.querySelectorAll('button') || [])].map((b) => ({
          label: b.textContent.trim(),
          height: Math.round(b.getBoundingClientRect().height),
          right: Math.round(b.getBoundingClientRect().right),
        }));
        const allSegButtons = [...dlg.querySelectorAll('.pb-seg > button')].map((b) => ({
          label: b.textContent.trim(),
          height: Math.round(b.getBoundingClientRect().height),
          right: Math.round(b.getBoundingClientRect().right),
        }));
        const foot = dlg.querySelector('.pb-fs-foot');
        const fr = foot.getBoundingClientRect();
        const footHit = document.elementFromPoint(fr.left + fr.width / 2, fr.top + fr.height / 2);
        return {
          dlgClientWidth: dlg.clientWidth,
          dlgScrollWidth: dlg.scrollWidth,
          bodyClientWidth: body.clientWidth,
          bodyScrollWidth: body.scrollWidth,
          dlgLeft: Math.round(dr.left),
          dlgRight: Math.round(dr.right),
          histRight: hr ? Math.round(hr.right) : null,
          noteRight: nr ? Math.round(nr.right) : null,
          qLeft: qr ? Math.round(qr.left) : null,
          qRight: qr ? Math.round(qr.right) : null,
          qHeight: qr ? Math.round(qr.height) : null,
          footTopHitOk: footHit === foot || foot.contains(footHit),
          footHitDesc: footHit ? `${footHit.tagName}.${footHit.className}` : 'null',
          sortButtons,
          minSegHeight: Math.min(...allSegButtons.map((b) => b.height)),
          maxSegRight: Math.max(...allSegButtons.map((b) => b.right)),
        };
      });

      assert.ok(
        sheetCheck.dlgScrollWidth <= sheetCheck.dlgClientWidth + 1,
        `A3-003: Filters dialog overflows horizontally (scrollWidth=${sheetCheck.dlgScrollWidth} > clientWidth=${sheetCheck.dlgClientWidth})`,
      );
      assert.ok(
        sheetCheck.bodyScrollWidth <= sheetCheck.bodyClientWidth + 1,
        `A3-003: Filters body overflows horizontally (scrollWidth=${sheetCheck.bodyScrollWidth} > clientWidth=${sheetCheck.bodyClientWidth})`,
      );
      assert.ok(sheetCheck.histRight <= sheetCheck.dlgRight, `A3-003: histogram right (${sheetCheck.histRight}) clipped past dialog right (${sheetCheck.dlgRight})`);
      assert.ok(sheetCheck.noteRight <= sheetCheck.dlgRight, `A3-003: range note right (${sheetCheck.noteRight}) clipped past dialog right (${sheetCheck.dlgRight})`);
      assert.ok(sheetCheck.qRight !== null && sheetCheck.qRight <= sheetCheck.dlgRight, `A3-003: Questionable button right (${sheetCheck.qRight}) clipped past dialog right (${sheetCheck.dlgRight})`);
      assert.ok(sheetCheck.maxSegRight <= sheetCheck.dlgRight, `A3-003: segmented button right (${sheetCheck.maxSegRight}) clipped past dialog right (${sheetCheck.dlgRight})`);
      assert.ok(sheetCheck.minSegHeight >= 40, `A3-003: segmented/sort buttons must be >=40px tall (min=${sheetCheck.minSegHeight}px, sort=${JSON.stringify(sheetCheck.sortButtons)})`);
      assert.equal(sheetCheck.footTopHitOk, true, `A3-003: sticky footer must paint above scrolled body buttons (hit=${sheetCheck.footHitDesc})`);

      if (shotsDir) {
        await page.screenshot({ path: path.join(shotsDir, 'players-filters-sheet-390.png'), fullPage: false });
        await page.evaluate(() => {
          const dlg = document.querySelector('dialog.pb-filter-sheet');
          if (dlg) dlg.scrollTop = dlg.scrollHeight;
        });
        await page.waitForTimeout(100);
        await page.screenshot({ path: path.join(shotsDir, 'players-filters-sheet-bottom-390.png'), fullPage: false });
      }
      console.log(`PASS A3-003 (390): Filters sheet has 0 sideways overflow (dlg ${sheetCheck.dlgScrollWidth}/${sheetCheck.dlgClientWidth}px, body ${sheetCheck.bodyScrollWidth}/${sheetCheck.bodyClientWidth}px), Questionable right=${sheetCheck.qRight}<=dlgRight=${sheetCheck.dlgRight}, min seg/sort button height=${sheetCheck.minSegHeight}px`);

      await ctx.close();
    }

    // --- 2B. A3-002 (Sample #overview: after processing a claim, Recent activity shows the awarded claim and does NOT say "No claims yet") ---
    {
      const { ctx, page } = await newSampleContext({ width: 1280, height: 840 }, 'light');
      await page.goto(`${SAMPLE_APP}/#transactions`, { waitUntil: 'networkidle' });
      await page.locator('[data-sample-form="claim"] select[name="player"]').waitFor({ timeout: 8000 });

      // Submit a sample claim and process it
      const claimedName = await page.evaluate(() => {
        const sel = document.querySelector('[data-sample-form="claim"] select[name="player"]');
        return sel?.options?.[sel.selectedIndex]?.textContent?.trim() || '';
      });
      await page.locator('[data-sample-form="claim"] input[name="bid"]').fill('12');
      await page.locator('[data-sample-form="claim"] button[type="submit"], [data-sample-form="claim"] button.primary').click();
      await page.locator('[data-sample="resolve"]:not([disabled])').waitFor({ timeout: 5000 });
      await page.locator('[data-sample="resolve"]').click();
      await page.waitForFunction(() => /Processed sample claims/i.test(document.querySelector('#sample-message')?.textContent || ''), { timeout: 5000 });

      // Navigate to #overview and verify ticker AND Recent activity both list the processed claim
      await page.goto(`${SAMPLE_APP}/#overview`, { waitUntil: 'networkidle' });
      await page.locator('.overview-grid').waitFor({ timeout: 8000 });
      const overviewActivity = await page.evaluate(() => {
        const ticker = document.querySelector('.pb-marquee-host')?.textContent || '';
        const panels = [...document.querySelectorAll('.overview-grid .pb-panel')];
        const recentPanel = panels.find((p) => /Recent activity/i.test(p.querySelector('h3')?.textContent || ''));
        return {
          ticker,
          recentText: recentPanel?.textContent || '',
          recentItems: [...(recentPanel?.querySelectorAll('.overview-activity li') || [])].map((li) => li.textContent.trim()),
        };
      });
      assert.match(overviewActivity.ticker, /Practice claim awarded/i, 'A3-002: ticker should list the awarded claim');
      assert.ok(overviewActivity.recentItems.length >= 1, `A3-002: Recent activity must list processed claim (got text: "${overviewActivity.recentText}")`);
      assert.match(overviewActivity.recentItems[0], /Practice claim awarded/i, `A3-002: Recent activity first item should mention awarded claim (got "${overviewActivity.recentItems[0]}")`);
      assert.ok(!/No (moves, )?claims/i.test(overviewActivity.recentText), `A3-002: Recent activity must NOT say no claims yet after a processed claim`);
      console.log(`PASS A3-002 (#overview sample): Recent activity lists "${overviewActivity.recentItems[0]}" matching ticker (claimed "${claimedName}")`);

      await ctx.close();
    }
  } finally {
    await sampleApp.close();
  }

  assert.equal(pageErrors.length, 0, `Unexpected page errors:\n${pageErrors.join('\n')}`);
  console.log('PASS QA Round 3 browser regression suite (B3-003, A3-001, A3-002, A3-003, B3-001; 0 page errors).');
} finally {
  await browser.close();
}
