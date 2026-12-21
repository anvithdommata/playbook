// Browser regression suite for QA Round 1 Part A (A-001 through A-008) at 1280x800 and 390x844.
import assert from 'node:assert/strict';
import {launchBrowser, startApp} from './check-lib-browser.mjs';

const browser = await launchBrowser();
const app = await startApp();
const APP = app.url;

async function newSamplePage(viewport) {
  const context = await browser.newContext({viewport, reducedMotion: 'reduce'});
  await context.addInitScript(() => {
    localStorage.setItem('pb-data-mode', '"sample"');
  });
  await context.route('**/api/football/**', r =>
    r.fulfill({contentType: 'application/json', body: JSON.stringify({games: [], identities: []})})
  );
  await context.route('**/api/players/*/research*', r =>
    r.fulfill({contentType: 'application/json', body: JSON.stringify({player: null, history: [], news: [], schedule: [], projections: [], sources: [], missing: []})})
  );
  await context.route('**/api/auth/me', r =>
    r.fulfill({contentType: 'application/json', body: JSON.stringify({user: null, devPreviewAuth: false})})
  );
  await context.route('**/api/trending*', r =>
    r.fulfill({contentType: 'application/json', body: JSON.stringify({added: [], dropped: []})})
  );
  const page = await context.newPage();
  const pageErrors = [];
  const portrait404s = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  page.on('response', res => {
    if (res.url().includes('/portraits/') && res.status() >= 400) {
      portrait404s.push(`${res.status()} ${res.url()}`);
    }
  });
  return {context, page, pageErrors, portrait404s};
}

try {
  // ---------------- Desktop 1280x800: A-001, A-002, A-004, A-005, A-006, A-007, A-008 ----------------
  {
    const {context, page, pageErrors, portrait404s} = await newSamplePage({width: 1280, height: 800});
    await page.goto(APP + '/#players');
    await page.locator('[data-compare="allen"]').waitFor();

    // A-001: Compare Josh Allen & Lamar Jackson shows real table values (no NaN) and non-empty chart.
    const tableVals = await page.evaluate(() => {
      const read = id => {
        const row = document.querySelector(`[data-compare="${id}"]`)?.closest('tr');
        return {
          model: row?.cells[3]?.innerText.trim(),
          host: row?.cells[4]?.innerText.trim(),
          avail: row?.cells[6]?.innerText.trim(),
        };
      };
      return {allen: read('allen'), jackson: read('jackson'), cook: read('cook'), bijan: read('bijan')};
    });
    assert.equal(tableVals.allen.model, '24.6');
    assert.equal(tableVals.allen.host, '22.9');
    assert.equal(tableVals.jackson.model, '23.1');
    assert.equal(tableVals.jackson.host, '22.3');

    await page.locator('[data-compare="allen"]').check();
    await page.locator('[data-compare="jackson"]').check();
    await page.locator('#compare-now').click();
    await page.locator('.modal').waitFor();
    await page.waitForTimeout(250);
    const compareCheck = await page.evaluate(() => {
      const modal = document.querySelector('.modal');
      const text = modal?.innerText || '';
      const hasSvg = Boolean(modal?.querySelector('.bklit-slot svg'));
      const barCount = modal?.querySelectorAll('.bklit-slot svg rect').length || 0;
      return {text, hasSvg, barCount};
    });
    assert.ok(!/\bNaN\b/.test(compareCheck.text), 'A-001: Compare modal must never show NaN');
    assert.ok(compareCheck.text.includes('24.6') && compareCheck.text.includes('22.9'), 'A-001: Josh Allen values match table');
    assert.ok(compareCheck.text.includes('23.1') && compareCheck.text.includes('22.3'), 'A-001: Lamar Jackson values match table');
    assert.ok(compareCheck.text.includes('1.5 points above'), 'A-001: Diff sentence uses real points');
    assert.ok(compareCheck.hasSvg && compareCheck.barCount >= 2, `A-001: Compare chart renders real bars (got ${compareCheck.barCount})`);
    assert.ok(!compareCheck.text.includes('No supplied numeric values'), 'A-001: Compare chart is not empty');
    await page.locator('.modal [data-close-modal]').click();
    await page.locator('#clear-compare').click();
    console.log('PASS A-001 (1280): Compare modal renders exact table values, diff sentence, and non-empty bar chart (0 NaN)');

    // A-006: Roster ownership consistency across Players table, Available-only filter, Player card, and Transactions.
    assert.equal(tableVals.allen.avail, 'Rostered', 'A-006: Josh Allen is Rostered in Players table');
    assert.equal(tableVals.cook.avail, 'Available', 'A-006: James Cook is Available in Players table');
    assert.equal(tableVals.bijan.avail, 'My roster', 'A-006: Bijan Robinson is My roster in Players table');
    await page.locator('[data-pb-quick="available"]').click();
    await page.waitForTimeout(80);
    const availIds = await page.evaluate(() =>
      [...document.querySelectorAll('#content tbody [data-compare]')].map(el => el.dataset.compare)
    );
    assert.ok(!availIds.includes('allen'), 'A-006: Available only excludes Josh Allen');
    assert.ok(!availIds.includes('bijan'), 'A-006: Available only excludes Bijan Robinson');
    assert.ok(availIds.includes('cook'), 'A-006: Available only includes James Cook');
    await page.locator('[data-pb-quick="available"]').click();
    await page.waitForTimeout(80);

    // Open Josh Allen card -> must say Fourth & Forever (fictional), NOT Free agent.
    await page.locator('[data-detail="allen"]').click();
    await page.locator('.player-card-dialog').waitFor();
    const allenCard = await page.locator('.player-card-dialog').innerText();
    assert.ok(allenCard.includes('Fourth & Forever'), 'A-006: Josh Allen card shows Fourth & Forever owner');
    assert.ok(!/League availability[\s\S]*Free agent/i.test(allenCard), 'A-006: Josh Allen card must not say Free agent');
    await page.getByRole('button', {name: 'Close player card', exact: true}).click();

    // Open James Cook card -> must say Free agent.
    await page.locator('[data-detail="cook"]').click();
    await page.locator('.player-card-dialog').waitFor();
    const cookCard = await page.locator('.player-card-dialog').innerText();
    assert.ok(cookCard.includes('Free agent'), 'A-006: James Cook card shows Free agent');
    await page.getByRole('button', {name: 'Close player card', exact: true}).click();

    // A-004 + A-007 (desktop #players): Sort by Name & Difference persists across starring; focus stays on star button.
    await page.locator('[data-sort="name"]').click();
    await page.waitForTimeout(80);
    const namesBeforeStar = await page.evaluate(() =>
      [...document.querySelectorAll('#content tbody .player-name')].map(el => el.textContent.trim())
    );
    assert.equal(namesBeforeStar[0], 'Bijan Robinson', 'A-004: Name sort orders alphabetically by player name');
    assert.equal(namesBeforeStar[1], 'Brock Bowers');
    await page.locator('[data-watch="cook"]').focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(100);
    const afterNameStar = await page.evaluate(() => ({
      names: [...document.querySelectorAll('#content tbody .player-name')].map(el => el.textContent.trim()),
      sortAttr: document.querySelector('[data-sort="name"]')?.closest('th')?.getAttribute('aria-sort'),
      activeTag: document.activeElement?.tagName,
      activeWatch: document.activeElement?.dataset?.watch || null,
    }));
    assert.deepEqual(afterNameStar.names, namesBeforeStar, 'A-004: Name sort preserved after starring');
    assert.equal(afterNameStar.sortAttr, 'ascending', 'A-004: aria-sort preserved after starring');
    assert.notEqual(afterNameStar.activeTag, 'BODY', 'A-007: Focus must not drop to BODY after starring');
    assert.equal(afterNameStar.activeWatch, 'cook', 'A-007: Focus restored to updated watch button');

    await page.locator('[data-sort="delta"]').click();
    await page.waitForTimeout(80);
    const deltaBeforeStar = await page.evaluate(() =>
      [...document.querySelectorAll('#content tbody .player-name')].map(el => el.textContent.trim())
    );
    await page.locator('[data-watch="cook"]').click();
    await page.waitForTimeout(100);
    const deltaAfterStar = await page.evaluate(() =>
      [...document.querySelectorAll('#content tbody .player-name')].map(el => el.textContent.trim())
    );
    assert.deepEqual(deltaAfterStar, deltaBeforeStar, 'A-004: Difference sort preserved after starring');
    console.log('PASS A-004 & A-007 (1280): #players Name/Difference sort and star button focus persist across watchlist toggle');

    // A-002 + A-006 (#transactions): Free agent selector matches active league; practice claim, process, and trade work cleanly.
    await page.goto(APP + '/#transactions');
    await page.locator('[data-sample-form="claim"]').waitFor();
    const txInitial = await page.evaluate(() => {
      const opts = [...document.querySelectorAll('[data-sample-form="claim"] select[name="player"] option')].map(o => o.value);
      const resolveDisabled = document.querySelector('[data-sample="resolve"]')?.disabled;
      return {opts, resolveDisabled};
    });
    assert.ok(!txInitial.opts.includes('allen'), 'A-006: Transactions free-agent selector excludes rostered Josh Allen');
    assert.ok(!txInitial.opts.includes('jackson'), 'A-006: Transactions free-agent selector excludes rostered Lamar Jackson');
    assert.ok(!txInitial.opts.includes('bijan'), 'A-006: Transactions free-agent selector excludes your Bijan Robinson');
    assert.ok(txInitial.opts.includes('cook'), 'A-006: Transactions free-agent selector includes free agent James Cook');
    assert.equal(txInitial.resolveDisabled, true, 'A-002: Process sample claims is disabled when 0 claims are pending');

    await page.locator('[data-sample-form="claim"] select[name="player"]').selectOption('cook');
    await page.locator('[data-sample-form="claim"] input[name="bid"]').fill('5');
    await page.locator('[data-sample-form="claim"] button').click();
    await page.waitForTimeout(80);
    const afterClaim = await page.locator('#content').innerText();
    assert.ok(!/draft/i.test(await page.locator('#sample-message').innerText()), 'A-002: Claim never returns unrelated draft-import error');
    assert.ok(/1 pending/i.test(afterClaim) && afterClaim.includes('James Cook'), 'A-002: Pending claim recorded');
    assert.equal(await page.locator('[data-sample="resolve"]').isDisabled(), false, 'A-002: Process button enables once claim is pending');

    await page.locator('[data-sample="resolve"]').click();
    await page.waitForTimeout(80);
    const afterResolve = await page.locator('#content').innerText();
    assert.ok(/\$95 sample FAAB/i.test(afterResolve), 'A-002: Processing deducts sample FAAB');
    assert.ok(afterResolve.includes('Practice claim awarded: James Cook $5'), 'A-002: Local activity records awarded claim');

    // Trade review: Jordan Love (QB) for Josh Allen (QB) -> confirm -> logged in Local activity.
    await page.locator('[data-sample-form="trade-review"] select[name="give"]').selectOption('sl_6804');
    await page.locator('[data-sample-form="trade-review"] select[name="take"]').selectOption('allen');
    await page.locator('[data-sample-form="trade-review"] button').click();
    await page.locator('[data-sample="trade-confirm"]').waitFor();
    assert.ok(!/draft/i.test(await page.locator('#sample-message').innerText()), 'A-002: Trade review never returns draft-import error');
    await page.locator('[data-sample="trade-confirm"]').click();
    await page.waitForTimeout(80);
    const afterTrade = await page.locator('#content').innerText();
    assert.ok(afterTrade.includes('Practice trade accepted (simulated): Jordan Love for Josh Allen'), 'A-002: Local activity records practice trade');
    console.log('PASS A-002 & A-006 (1280): #transactions claim/process/trade work as local practice and roster status is unified across Players, Card, and Transactions');

    // Reset sample workspace via #team before testing A-005 & A-007 & A-008.
    await page.goto(APP + '/#team');
    await page.locator('[data-sample="swap"][data-slot="1"]').waitFor();
    await page.locator('.pb-more summary').click();
    await page.locator('[data-sample="reset"]').click();
    await page.waitForTimeout(80);

    // A-005 + A-007 (desktop #team): Swap RB1 <-> RB2 keeps focus on swap button and shows visible clickable Undo toast.
    const rbBefore = await page.locator('[name="slot1"]').inputValue();
    await page.locator('[data-sample="swap"][data-slot="1"]').focus();
    await page.keyboard.press('Enter');
    await page.waitForTimeout(120);
    const afterSwap = await page.evaluate(() => {
      const toast = document.querySelector('.op-toast');
      const style = toast ? getComputedStyle(toast) : null;
      return {
        slot1: document.querySelector('[name="slot1"]')?.value,
        activeTag: document.activeElement?.tagName,
        activeSlot: document.activeElement?.dataset?.slot || null,
        hasIsOn: toast?.classList.contains('is-on') || false,
        opacity: style?.opacity || null,
        pointerEvents: style?.pointerEvents || null,
      };
    });
    assert.notEqual(afterSwap.slot1, rbBefore, 'A-005: Starter swap updated slot1');
    assert.notEqual(afterSwap.activeTag, 'BODY', 'A-007: Focus must not drop to BODY after starter swap');
    assert.equal(afterSwap.activeSlot, '1', 'A-007: Focus restored to updated slot swap button');
    assert.equal(afterSwap.hasIsOn, true, 'A-005: Undo toast has .is-on');
    assert.equal(afterSwap.opacity, '1', 'A-005: Undo toast opacity is 1');
    assert.equal(afterSwap.pointerEvents, 'auto', 'A-005: Undo toast pointer-events is auto');
    await page.locator('.op-toast button').click();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('[name="slot1"]').inputValue(), rbBefore, 'A-005: Clicking Undo restores prior starter');
    console.log('PASS A-005 & A-007 (1280): #team swap preserves focus and renders visible, clickable Undo toast');

    // A-008: Visit routes and open starter cards (including non-cached portrait IDs) with ZERO portrait 404s.
    for (const route of ['home', 'overview', 'matchup', 'standings', 'leagues', 'draft']) {
      await page.goto(APP + '/#' + route);
      await page.waitForTimeout(120);
    }
    await page.goto(APP + '/#matchup');
    await page.locator('[data-detail="sl_9506"]').first().waitFor();
    for (const id of ['sl_9506', 'sl_11632', 'sl_13279', 'fx_def_kc', 'fx_k_reichard', 'sl_6804']) {
      await page.locator(`[data-detail="${id}"]`).first().click();
      await page.locator('.player-card-dialog').waitFor();
      await page.waitForTimeout(60);
      await page.getByRole('button', {name: 'Close player card', exact: true}).click();
    }
    assert.deepEqual(portrait404s, [], `A-008: Expected 0 portrait 404s, got: ${portrait404s.join(', ')}`);
    assert.deepEqual(pageErrors, [], `Desktop page errors: ${pageErrors.join(', ')}`);
    console.log('PASS A-008 (1280): Zero /portraits/* 404s across routes and starter cards (including uncached sl_* and fx_* IDs)');
    await context.close();
  }

  // ---------------- Mobile 390x844: A-003, A-004, A-005, A-007, A-008 ----------------
  {
    const {context, page, pageErrors, portrait404s} = await newSamplePage({width: 390, height: 844});
    await page.goto(APP + '/#players');
    await page.locator('[data-compare="allen"]').waitFor();

    // A-004 (mobile Filters sheet): Choose Name, close, star first player, verify list doesn't jump & Name stays pressed.
    await page.locator('.op-filter-toggle').click();
    await page.locator('.pb-filter-sheet[open]').waitFor();
    await page.locator('.pb-filter-sheet [aria-label="Sort by"] button[data-v="name"]').click();
    await page.waitForTimeout(100);
    await page.locator('.pb-filter-sheet [data-fs-show]').click();
    await page.waitForTimeout(80);
    const mobileFirstBefore = await page.locator('#content tbody .player-name').first().innerText();
    assert.equal(mobileFirstBefore.trim(), 'Bijan Robinson', 'A-004 (390): Name sort puts Bijan Robinson first');
    await page.locator('#content tbody [data-watch]').first().click();
    await page.waitForTimeout(100);
    const mobileFirstAfter = await page.locator('#content tbody .player-name').first().innerText();
    assert.equal(mobileFirstAfter.trim(), 'Bijan Robinson', 'A-004 (390): Starring keeps Bijan Robinson first (no jump to Josh Allen)');
    await page.locator('.op-filter-toggle').click();
    await page.locator('.pb-filter-sheet[open]').waitFor();
    const namePressed = await page.locator('.pb-filter-sheet [aria-label="Sort by"] button[data-v="name"]').getAttribute('aria-pressed');
    assert.equal(namePressed, 'true', 'A-004 (390): Filters sheet still shows Name pressed');
    await page.locator('.pb-filter-sheet [data-fs-close]').click();
    await page.waitForTimeout(80);
    console.log('PASS A-004 (390): Mobile Filters Name sort persists across watchlist star toggle');

    // A-003 (390x844): Compare bar AND watchlist toast must stay strictly above .m-tabbar and never intercept any of the 5 tab centers.
    await page.locator('[data-compare="allen"]').check();
    await page.locator('[data-compare="jackson"]').check();
    await page.locator('[data-watch="cook"]').click();
    await page.waitForTimeout(80);
    const hitCheck = await page.evaluate(() => {
      const tabbar = document.querySelector('.m-tabbar');
      const compare = document.querySelector('.compare-bar');
      const toast = document.querySelector('#toast');
      const tr = tabbar.getBoundingClientRect();
      const cr = compare.getBoundingClientRect();
      const toastr = toast.getBoundingClientRect();
      const toastStyle = getComputedStyle(toast);
      const tabHits = [...tabbar.querySelectorAll('a')].map(a => {
        const r = a.getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return {
          tab: a.dataset.mTab,
          ok: hit === a || a.contains(hit),
          hitTag: hit?.tagName,
          hitClass: hit?.className,
        };
      });
      return {
        tabTop: tr.top,
        compareBottom: cr.bottom,
        toastBottom: toastr.bottom,
        toastPointerEvents: toastStyle.pointerEvents,
        tabHits,
      };
    });
    assert.ok(hitCheck.compareBottom <= hitCheck.tabTop, `A-003: .compare-bar bottom (${hitCheck.compareBottom}) must be <= .m-tabbar top (${hitCheck.tabTop})`);
    assert.ok(hitCheck.toastBottom <= hitCheck.tabTop, `A-003: #toast bottom (${hitCheck.toastBottom}) must be <= .m-tabbar top (${hitCheck.tabTop})`);
    assert.equal(hitCheck.toastPointerEvents, 'none', 'A-003: Non-interactive #toast must have pointer-events: none');
    for (const h of hitCheck.tabHits) {
      assert.ok(h.ok, `A-003: Tab "${h.tab}" center was intercepted by <${h.hitTag} class="${h.hitClass}">`);
    }
    // Verify tapping League tab navigates even while .compare-bar is open.
    await page.locator('.m-tabbar a[data-m-tab="standings"]').click();
    await page.locator('.sample-workspace h1').filter({hasText: 'Standings'}).waitFor();
    console.log('PASS A-003 (390): .compare-bar & #toast sit cleanly above .m-tabbar; all 5 bottom tab centers hit cleanly');

    // A-005 (390x844): #team Undo toast visible, clickable, and positioned cleanly above .m-tabbar.
    await page.locator('.m-tabbar a[data-m-tab="team"]').click();
    await page.locator('[data-sample="swap"][data-slot="1"]').waitFor();
    const mobileRbBefore = await page.locator('[name="slot1"]').inputValue();
    await page.locator('[data-sample="swap"][data-slot="1"]').click();
    await page.waitForTimeout(120);
    const mobileUndo = await page.evaluate(() => {
      const toast = document.querySelector('.op-toast');
      const tabbar = document.querySelector('.m-tabbar');
      const s = toast ? getComputedStyle(toast) : null;
      const tr = toast?.getBoundingClientRect();
      const br = tabbar?.getBoundingClientRect();
      return {
        isOn: toast?.classList.contains('is-on'),
        opacity: s?.opacity,
        pointerEvents: s?.pointerEvents,
        toastBottom: tr?.bottom,
        tabTop: br?.top,
      };
    });
    assert.equal(mobileUndo.isOn, true, 'A-005 (390): Undo toast has .is-on');
    assert.equal(mobileUndo.opacity, '1', 'A-005 (390): Undo toast opacity is 1');
    assert.equal(mobileUndo.pointerEvents, 'auto', 'A-005 (390): Undo toast pointer-events is auto');
    assert.ok(mobileUndo.toastBottom <= mobileUndo.tabTop, `A-005/A-003 (390): .op-toast bottom (${mobileUndo.toastBottom}) must be <= .m-tabbar top (${mobileUndo.tabTop})`);
    await page.locator('.op-toast button').click();
    await page.waitForTimeout(80);
    assert.equal(await page.locator('[name="slot1"]').inputValue(), mobileRbBefore, 'A-005 (390): Undo restores starter');
    assert.deepEqual(portrait404s, [], `A-008 (390): Expected 0 portrait 404s, got: ${portrait404s.join(', ')}`);
    assert.deepEqual(pageErrors, [], `Mobile page errors: ${pageErrors.join(', ')}`);
    console.log('PASS A-005 (390): Undo toast is visible, clickable, above .m-tabbar, and restores starter');
    await context.close();
  }
} finally {
  await browser.close();
  await app.close();
}
