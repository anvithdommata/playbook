// Playwright acceptance suite for Top Bar BLOCKER fix.
// Tests:
//  1) Every 40px from 901..1920 (plus key widths): 0 overlap, 0 overflow, single line,
//     longest league name, ADMIN account, motion ON & OFF, light & dark.
//  2) Real mouse.down (80ms) -> mouse.up on EVERY header control at 920, 1024, 1280,
//     1366, 1440, 1536, 1920 (motion ON & OFF, light & dark): ZERO header item width/pos
//     change on press, ZERO ripple/transform lift/scale, and every click does its job.
//  3) Rapid real clicks across all nav items end on the last clicked item with the pill under it.
//  4) Motion & Theme toggles live in the Account menu and work at both desktop (1440) and mobile (390).
//  5) Optional SHOTS_DIR captures bar at 1024, 1440, 1920, light, and mid-slide.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { launchBrowser, startApp } from './check-lib-browser.mjs';

const shotsDir = process.env.SHOTS_DIR || '';
if (shotsDir) await mkdir(shotsDir, { recursive: true });

const LONG_LEAGUE_NAME = 'Championship Dynasty Superflex Invitational League 2026';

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

async function measureHeaderItems(page) {
  return page.evaluate(() => {
    const nav = document.querySelector('.dashboard-nav');
    const nr = nav.getBoundingClientRect();
    const sel = [
      '.dashboard-brand',
      '.league-dropdown > summary',
      '#navigation > a',
      '#navigation > .taskbar-menu > summary',
      '#global-search',
      '#assistant-trigger',
      '.assistant-caret',
      '.op-avatar',
    ].join(',');
    const items = [...nav.querySelectorAll(sel)]
      .filter((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0)
      .map((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          key: el.id || el.dataset?.nav || el.className.split(/\s+/)[0] || el.tagName,
          label: (el.getAttribute('aria-label') || el.textContent || el.className).trim().slice(0, 32),
          left: r.left,
          right: r.right,
          top: r.top,
          bottom: r.bottom,
          width: r.width,
          height: r.height,
          offsetWidth: el.offsetWidth,
          offsetHeight: el.offsetHeight,
          offsetLeft: el.offsetLeft,
          offsetTop: el.offsetTop,
          overflow: cs.overflow,
          hasRippleLayer: Boolean(el.querySelector(':scope > .pb-ripple-layer')),
          hasRippleHost: el.classList.contains('pb-ripple-host'),
        };
      });
    const barToggles = [...nav.querySelectorAll(':scope > .taskbar-actions > [data-motion-toggle], :scope > .taskbar-actions > [data-theme-toggle]')].length;
    const rippleLayers = document.querySelectorAll('.pb-ripple-layer').length;
    const rippleHostOverflowHidden = [...document.querySelectorAll('.pb-ripple-host')].filter((el) => getComputedStyle(el).overflow === 'hidden').length;
    return {
      navLeft: nr.left,
      navRight: nr.right,
      navTop: nr.top,
      navBottom: nr.bottom,
      navScrollW: nav.scrollWidth,
      navClientW: nav.clientWidth,
      barToggles,
      rippleLayers,
      rippleHostOverflowHidden,
      items,
    };
  });
}

function assertCleanBarGeometry(geo, label) {
  assert.equal(geo.barToggles, 0, `${label}: Motion/Theme toggles must not sit directly in the top bar`);
  assert.equal(geo.rippleHostOverflowHidden, 0, `${label}: .pb-ripple-host must NEVER set overflow:hidden on the host`);
  assert.ok(
    geo.navScrollW <= geo.navClientW + 1,
    `${label}: .dashboard-nav overflows horizontally (scrollWidth=${geo.navScrollW} > clientWidth=${geo.navClientW})`,
  );
  assert.ok(geo.items.length >= 11, `${label}: expected >=11 desktop bar items, found ${geo.items.length}`);
  const midY = (geo.navTop + geo.navBottom) / 2;
  for (const it of geo.items) {
    assert.ok(it.left >= geo.navLeft - 0.5, `${label}: "${it.label}" overflows left (${it.left.toFixed(1)} < ${geo.navLeft.toFixed(1)})`);
    assert.ok(it.right <= geo.navRight + 0.5, `${label}: "${it.label}" overflows right (${it.right.toFixed(1)} > ${geo.navRight.toFixed(1)})`);
    const itemMid = (it.top + it.bottom) / 2;
    assert.ok(Math.abs(itemMid - midY) <= 3.5, `${label}: "${it.label}" wrapped off single line (mid=${itemMid.toFixed(1)} vs barMid=${midY.toFixed(1)})`);
    assert.ok(it.height <= 44, `${label}: "${it.label}" taller than single line (${it.height.toFixed(1)}px)`);
  }
  const sorted = [...geo.items].sort((a, b) => a.left - b.left);
  for (let i = 0; i < sorted.length - 1; i++) {
    const a = sorted[i], b = sorted[i + 1];
    const overlap = a.right - b.left;
    assert.ok(
      overlap <= 0.5,
      `${label}: "${a.label}" (right=${a.right.toFixed(1)}) overlaps "${b.label}" (left=${b.left.toFixed(1)}) by ${overlap.toFixed(1)}px`,
    );
  }
}

async function realPressAndVerify(page, selector, contextLabel, motionOn, verifyAction) {
  // Let any previous button's :active transform release transition settle before taking baseline
  await page.waitForTimeout(160);
  const before = await measureHeaderItems(page);
  const targetIdx = await page.evaluate((sel) => {
    const nav = document.querySelector('.dashboard-nav');
    const allSel = [
      '.dashboard-brand',
      '.league-dropdown > summary',
      '#navigation > a',
      '#navigation > .taskbar-menu > summary',
      '#global-search',
      '#assistant-trigger',
      '.assistant-caret',
      '.op-avatar',
    ].join(',');
    const items = [...nav.querySelectorAll(allSel)].filter((el) => getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0);
    const target = nav.querySelector(sel);
    return items.indexOf(target);
  }, selector);
  assert.ok(targetIdx >= 0, `${contextLabel}: target "${selector}" not found in header items`);

  const box = await page.locator(selector).first().boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, `${contextLabel}: target "${selector}" not visible`);

  // Move to right-of-center (70% width, like Coordinator's click.mjs) so any squash immediately exposes missed clicks
  const x = box.x + box.width * 0.7;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.waitForTimeout(25);
  await page.mouse.down();
  await page.waitForTimeout(80);
  const during = await measureHeaderItems(page);
  const hitDuringPress = await page.evaluate(({ sel, x, y }) => {
    const target = document.querySelector(sel);
    const hit = document.elementFromPoint(x, y);
    const layer = target?.querySelector(':scope > .pb-ripple-layer');
    const ripple = layer?.querySelector('.pb-ripple');
    const layerStyle = layer ? getComputedStyle(layer) : null;
    const rippleRunning = Boolean(ripple && ripple.getAnimations().some((a) => a.playState === 'running'));
    return {
      stillHitsTarget: Boolean(target && hit && (hit === target || target.contains(hit))),
      hitDesc: hit ? `${hit.tagName}.${hit.className}` : 'null',
      hasLayer: Boolean(layer),
      layerVisible: Boolean(layerStyle && layerStyle.display !== 'none' && layerStyle.visibility !== 'hidden'),
      rippleRunning,
    };
  }, { sel: selector, x, y });
  await page.mouse.up();

  // Verify ZERO host layout shift, ZERO neighbor movement, ZERO overflow:hidden on host, and pointer stayed on target
  assert.equal(during.items.length, before.items.length, `${contextLabel}: header item count changed on press of ${selector}`);
  assert.equal(during.rippleHostOverflowHidden, 0, `${contextLabel}: .pb-ripple-host set overflow:hidden on press of ${selector}`);
  assert.equal(hitDuringPress.stillHitsTarget, true, `${contextLabel}: pointer moved off "${selector}" during press (hit=${hitDuringPress.hitDesc})`);
  if (motionOn) {
    assert.equal(hitDuringPress.hasLayer, true, `${contextLabel}: expected clipped .pb-ripple-layer during press with motion on`);
    assert.equal(hitDuringPress.layerVisible, true, `${contextLabel}: .pb-ripple-layer was hidden (display:none) during press with motion on`);
    assert.equal(hitDuringPress.rippleRunning, true, `${contextLabel}: .pb-ripple animation was not running during press with motion on`);
  }
  for (let i = 0; i < before.items.length; i++) {
    const a = before.items[i], b = during.items[i];
    // Layout box (offsetWidth/Height/Left/Top) must NEVER change for ANY header item (including pressed target)
    assert.equal(b.offsetWidth, a.offsetWidth, `${contextLabel}: "${a.label}" offsetWidth changed on press (${a.offsetWidth}->${b.offsetWidth})`);
    assert.equal(b.offsetHeight, a.offsetHeight, `${contextLabel}: "${a.label}" offsetHeight changed on press (${a.offsetHeight}->${b.offsetHeight})`);
    assert.equal(b.offsetLeft, a.offsetLeft, `${contextLabel}: "${a.label}" offsetLeft changed on press (${a.offsetLeft}->${b.offsetLeft})`);
    assert.equal(b.offsetTop, a.offsetTop, `${contextLabel}: "${a.label}" offsetTop changed on press (${a.offsetTop}->${b.offsetTop})`);
    // All neighbours must also have identical visual bounding rects (<=0.5px)
    if (i !== targetIdx) {
      const dw = Math.abs(b.width - a.width);
      const dx = Math.abs(b.left - a.left);
      const dy = Math.abs(b.top - a.top);
      assert.ok(
        dw <= 0.5 && dx <= 0.5 && dy <= 0.5,
        `${contextLabel}: pressing "${selector}" shifted neighbour "${a.label}" (w ${a.width.toFixed(1)}->${b.width.toFixed(1)}, x ${a.left.toFixed(1)}->${b.left.toFixed(1)}, y ${a.top.toFixed(1)}->${b.top.toFixed(1)})`,
      );
    }
  }

  await verifyAction();
}

const browser = await launchBrowser();
const pageErrors = [];

const prevDevAuth = process.env.PLAYBOOK_DEV_PREVIEW_AUTH;
process.env.PLAYBOOK_DEV_PREVIEW_AUTH = 'true';
const app = await startApp();
if (prevDevAuth === undefined) delete process.env.PLAYBOOK_DEV_PREVIEW_AUTH;
else process.env.PLAYBOOK_DEV_PREVIEW_AUTH = prevDevAuth;

try {
  // Setup ADMIN account + longest league name once via API
  const setupCtx = await browser.newContext({ viewport: { width: 1440, height: 860 } });
  const setupPage = await setupCtx.newPage();
  await setupPage.goto(`${app.url}/#leagues`, { waitUntil: 'networkidle' });
  const switched = await apiJson(setupPage, '/auth/dev-switch', { role: 'ADMIN' });
  assert.equal(switched.status, 200, `Failed to switch to ADMIN: ${JSON.stringify(switched)}`);
  const created = await apiJson(setupPage, '/leagues', { name: LONG_LEAGUE_NAME, faab: 100 });
  assert.equal(created.status, 201, `Failed to create long-named league: ${JSON.stringify(created)}`);
  const longLeagueId = created.body.id;
  await setupCtx.close();

  // ============================================================================
  // 1. Every 40px from 901 to 1920 (motion ON & OFF, light & dark, ADMIN + longest league)
  // ============================================================================
  const widths40 = [];
  for (let w = 901; w <= 1920; w += 40) widths40.push(w);
  for (const extra of [920, 1024, 1240, 1280, 1320, 1366, 1440, 1536, 1920]) {
    if (!widths40.includes(extra)) widths40.push(extra);
  }
  widths40.sort((a, b) => a - b);

  for (const [theme, motion] of [
    ['dark', 'on'],
    ['light', 'on'],
    ['dark', 'off'],
    ['light', 'off'],
  ]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 840 }, reducedMotion: 'no-preference' });
    await ctx.addInitScript(({ t, m, id }) => {
      sessionStorage.setItem('playbook-opening-reveal', 'seen');
      localStorage.setItem('playbook-theme', t);
      localStorage.setItem('pb-motion', m);
      localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
      localStorage.setItem('pb-selected-league', id);
    }, { t: theme, m: motion, id: longLeagueId });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(`sweep(${theme}/${motion}): ${e.message}`));
    await page.goto(`${app.url}/#overview`, { waitUntil: 'networkidle' });
    const sw = await apiJson(page, '/auth/dev-switch', { role: 'ADMIN' });
    assert.equal(sw.status, 200, `Failed to switch context to ADMIN: ${JSON.stringify(sw)}`);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#league-current')?.textContent?.includes('Championship'), undefined, { timeout: 8000 });
    const roleCheck = await apiJson(page, '/auth/me');
    assert.equal(roleCheck.body?.user?.role, 'ADMIN', 'Must be testing with ADMIN account');

    for (const w of widths40) {
      await page.setViewportSize({ width: w, height: 840 });
      await page.waitForTimeout(30);
      const geo = await measureHeaderItems(page);
      assertCleanBarGeometry(geo, `w=${w} ${theme} motion=${motion}`);

      if (shotsDir && motion === 'on' && theme === 'dark' && [1024, 1440, 1920].includes(w)) {
        await page.screenshot({
          path: path.join(shotsDir, `bar-${w}-dark.png`),
          clip: { x: 0, y: 0, width: w, height: 112 },
        });
      }
      if (shotsDir && motion === 'on' && theme === 'light' && w === 1440) {
        await page.screenshot({
          path: path.join(shotsDir, `bar-1440-light.png`),
          clip: { x: 0, y: 0, width: w, height: 112 },
        });
      }
    }
    await ctx.close();
  }
  console.log(`PASS width sweep: ${widths40.length} widths (901..1920 every 40px + key widths) x dark/light x motion on/off — 0 overlap, 0 overflow, single line, ADMIN + 55-char league`);

  // ============================================================================
  // 2. Real mouse down (80ms) -> mouse up on EVERY header control at all 7 widths
  //    (fresh throwaway server per [theme, motion] avoids hitting the 240/min rate limit)
  // ============================================================================
  const pressWidths = [920, 1024, 1280, 1366, 1440, 1536, 1920];
  for (const [theme, motion] of [
    ['dark', 'on'],
    ['light', 'off'],
    ['light', 'on'],
    ['dark', 'off'],
  ]) {
    const motionOn = motion === 'on';
    const prevFlag = process.env.PLAYBOOK_DEV_PREVIEW_AUTH;
    process.env.PLAYBOOK_DEV_PREVIEW_AUTH = 'true';
    const pressApp = await startApp();
    if (prevFlag === undefined) delete process.env.PLAYBOOK_DEV_PREVIEW_AUTH;
    else process.env.PLAYBOOK_DEV_PREVIEW_AUTH = prevFlag;
    try {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 840 }, reducedMotion: 'no-preference' });
      await ctx.addInitScript(({ t, m }) => {
        sessionStorage.setItem('playbook-opening-reveal', 'seen');
        localStorage.setItem('playbook-theme', t);
        localStorage.setItem('pb-motion', m);
        localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
      }, { t: theme, m: motion });
      const page = await ctx.newPage();
      page.on('pageerror', (e) => pageErrors.push(`press(${theme}/${motion}): ${e.message}`));
      await page.goto(`${pressApp.url}/#overview`, { waitUntil: 'networkidle' });
      const sw = await apiJson(page, '/auth/dev-switch', { role: 'ADMIN' });
      assert.equal(sw.status, 200, `Failed to switch press context to ADMIN: ${JSON.stringify(sw)}`);
      const mk = await apiJson(page, '/leagues', { name: LONG_LEAGUE_NAME, faab: 100 });
      assert.equal(mk.status, 201, `Failed to create league for press context: ${JSON.stringify(mk)}`);
      await page.evaluate((id) => localStorage.setItem('pb-selected-league', id), mk.body.id);
      await page.reload({ waitUntil: 'networkidle' });
      await page.waitForFunction(() => document.querySelector('#league-current')?.textContent?.includes('Championship'), undefined, { timeout: 8000 });

      for (const w of pressWidths) {
        await page.setViewportSize({ width: w, height: 840 });
        await page.evaluate(() => { location.hash = 'overview'; });
        await page.waitForFunction(() => location.hash === '#overview', undefined, { timeout: 4000 });
        await page.waitForTimeout(100);

        const tag = `w=${w} ${theme} motion=${motion}`;

        // Nav links: team, matchup, players, lab, overview
        for (const navId of ['team', 'matchup', 'players', 'lab', 'overview']) {
          await realPressAndVerify(page, `#navigation > a[data-nav="${navId}"]`, `${tag} nav:${navId}`, motionOn, async () => {
            await page.waitForFunction((h) => location.hash === h, `#${navId}`, { timeout: 4000 });
          });
        }

        // League menu summary -> opens popover
        await realPressAndVerify(page, '#navigation > .taskbar-menu > summary', `${tag} League`, motionOn, async () => {
          await page.waitForFunction(() => document.querySelector('#navigation > .taskbar-menu')?.open === true, undefined, { timeout: 3000 });
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => document.querySelector('#navigation > .taskbar-menu')?.open === false, undefined, { timeout: 3000 });
        });

        // League dropdown summary -> opens league-popover
        await realPressAndVerify(page, '.league-dropdown > summary', `${tag} league-dropdown`, motionOn, async () => {
          await page.waitForFunction(() => document.querySelector('.league-dropdown')?.open === true, undefined, { timeout: 3000 });
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => document.querySelector('.league-dropdown')?.open === false, undefined, { timeout: 3000 });
        });

        // Search button -> opens command palette
        await realPressAndVerify(page, '#global-search', `${tag} Search`, motionOn, async () => {
          await page.locator('dialog.command-palette[open]').waitFor({ timeout: 3000 });
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => !document.querySelector('dialog.command-palette[open]'), undefined, { timeout: 3000 });
        });

        // Assistant button -> opens assistant drawer
        await realPressAndVerify(page, '#assistant-trigger', `${tag} Assistant`, motionOn, async () => {
          await page.locator('#drawer-root .drawer').waitFor({ timeout: 3000 });
          await page.keyboard.press('Escape');
          await page.waitForFunction(() => !document.querySelector('#drawer-root .drawer'), undefined, { timeout: 3000 });
        });

        // Assistant caret -> navigates to #account
        await realPressAndVerify(page, '.assistant-caret', `${tag} caret`, motionOn, async () => {
          await page.waitForFunction(() => location.hash === '#account', undefined, { timeout: 4000 });
        });

        // Account button -> opens .op-menu with Motion & Theme reachable
        await realPressAndVerify(page, '.op-avatar', `${tag} account`, motionOn, async () => {
          await page.locator('.op-menu:not([hidden])').waitFor({ timeout: 3000 });
          const hasToggles = await page.evaluate(() => ({
            theme: Boolean(document.querySelector('.op-menu [data-theme-toggle]')),
            motion: Boolean(document.querySelector('.op-menu [data-motion-toggle]')),
          }));
          assert.equal(hasToggles.theme, true, `${tag}: Theme toggle missing from account menu`);
          assert.equal(hasToggles.motion, true, `${tag}: Motion toggle missing from account menu`);
          await page.keyboard.press('Escape');
        });
      }

      // Verify ripple layers & temporary .pb-ripple-host classes clean up completely after ripples finish
      if (motionOn) {
        await page.waitForTimeout(580);
        const leftovers = await page.evaluate(() => ({
          layers: document.querySelectorAll('.pb-ripple-layer').length,
          ripples: document.querySelectorAll('.pb-ripple').length,
          hosts: document.querySelectorAll('.pb-ripple-host').length,
        }));
        assert.deepEqual(leftovers, { layers: 0, ripples: 0, hosts: 0 }, `${theme}/${motion}: ripple state leaked after animation end: ${JSON.stringify(leftovers)}`);
      }

      await ctx.close();
    } finally {
      await pressApp.close();
    }
  }
  console.log(`PASS real mouse-press matrix: 7 widths (${pressWidths.join(',')}) x dark/light x motion on/off x all 11 header controls — 0 width/pos shifts, 0 lost clicks`);

  // ============================================================================
  // 3. Rapid clicks across all nav items + mid-slide capture + Ctrl+K + mobile account menu
  // ============================================================================
  {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 840 }, reducedMotion: 'no-preference' });
    await ctx.addInitScript(({ id }) => {
      sessionStorage.setItem('playbook-opening-reveal', 'seen');
      localStorage.setItem('playbook-theme', 'dark');
      localStorage.setItem('pb-motion', 'on');
      localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
      localStorage.setItem('pb-selected-league', id);
    }, { id: longLeagueId });
    const page = await ctx.newPage();
    page.on('pageerror', (e) => pageErrors.push(`rapid: ${e.message}`));
    await page.goto(`${app.url}/#overview`, { waitUntil: 'networkidle' });
    const sw = await apiJson(page, '/auth/dev-switch', { role: 'ADMIN' });
    assert.equal(sw.status, 200, `Failed to switch rapid context to ADMIN: ${JSON.stringify(sw)}`);
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#league-current')?.textContent?.includes('Championship'), undefined, { timeout: 8000 });
    await page.waitForTimeout(200);

    // Mid-slide capture: click Projections from Overview, wait ~75ms (mid 200ms slide), snap bar!
    const labBox = await page.locator('#navigation > a[data-nav="lab"]').boundingBox();
    await page.mouse.move(labBox.x + labBox.width / 2, labBox.y + labBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(20);
    await page.mouse.up();
    await page.waitForTimeout(75);
    const midSlideInfo = await page.evaluate(() => {
      const pill = document.querySelector('#navigation > .pb-slide-pill');
      const anims = pill ? pill.getAnimations() : [];
      const active = document.querySelector('#navigation > a[data-nav="lab"]');
      const pr = pill?.getBoundingClientRect();
      const ar = active?.getBoundingClientRect();
      return {
        runningCount: anims.filter((a) => a.playState === 'running').length,
        pillLeft: pr ? Math.round(pr.left) : null,
        targetLeft: ar ? Math.round(ar.left) : null,
      };
    });
    if (shotsDir) {
      await page.screenshot({
        path: path.join(shotsDir, 'bar-mid-slide-1440.png'),
        clip: { x: 0, y: 0, width: 1440, height: 112 },
      });
    }
    assert.ok(midSlideInfo.runningCount >= 1, `Expected running sliding-pill animation on #navigation (got ${JSON.stringify(midSlideInfo)})`);
    await page.waitForTimeout(260);

    // Outermost 1px edge click check on Search & Assistant with motion ON (verifies :active scale hit-area)
    for (const [sel, edge, verify] of [
      ['#global-search', 'left', async () => { await page.locator('dialog.command-palette[open]').waitFor({ timeout: 3000 }); await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('dialog.command-palette[open]'), undefined, { timeout: 3000 }); }],
      ['#global-search', 'right', async () => { await page.locator('dialog.command-palette[open]').waitFor({ timeout: 3000 }); await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('dialog.command-palette[open]'), undefined, { timeout: 3000 }); }],
      ['#assistant-trigger', 'left', async () => { await page.locator('#drawer-root .drawer').waitFor({ timeout: 3000 }); await page.keyboard.press('Escape'); await page.waitForFunction(() => !document.querySelector('#drawer-root .drawer'), undefined, { timeout: 3000 }); }],
    ]) {
      await page.waitForTimeout(160);
      const b = await page.locator(sel).boundingBox();
      const ex = edge === 'left' ? b.x + 1 : b.x + b.width - 1;
      const ey = b.y + b.height / 2;
      await page.mouse.move(ex, ey);
      await page.mouse.down();
      await page.waitForTimeout(80);
      await page.mouse.up();
      await verify();
    }

    // Rapid clicks across all nav items: overview -> team -> matchup -> players -> lab
    for (const navId of ['overview', 'team', 'matchup', 'players', 'lab']) {
      const b = await page.locator(`#navigation > a[data-nav="${navId}"]`).boundingBox();
      await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
      await page.waitForTimeout(35);
    }
    await page.waitForTimeout(320);

    const rapidEnd = await page.evaluate(() => {
      const hash = location.hash;
      const cur = document.querySelector('#navigation > a[aria-current="page"]');
      const pill = document.querySelector('#navigation > .pb-slide-pill');
      const cr = cur?.getBoundingClientRect();
      const pr = pill?.getBoundingClientRect();
      return {
        hash,
        curNav: cur?.dataset.nav,
        curLeft: cr ? cr.left : null,
        curWidth: cr ? cr.width : null,
        pillLeft: pr ? pr.left : null,
        pillWidth: pr ? pr.width : null,
      };
    });
    assert.equal(rapidEnd.hash, '#lab', `Rapid clicks must end on #lab (got ${rapidEnd.hash})`);
    assert.equal(rapidEnd.curNav, 'lab', `Rapid clicks must mark Projections active (got ${rapidEnd.curNav})`);
    assert.ok(
      Math.abs(rapidEnd.pillLeft - rapidEnd.curLeft) <= 1 && Math.abs(rapidEnd.pillWidth - rapidEnd.curWidth) <= 1,
      `Rapid clicks pill must align within 1px of Projections (pill ${rapidEnd.pillLeft?.toFixed(1)}/${rapidEnd.pillWidth?.toFixed(1)} vs target ${rapidEnd.curLeft?.toFixed(1)}/${rapidEnd.curWidth?.toFixed(1)})`,
    );

    // Verify Ctrl+K still opens Search even when Search is icon-only at 1024px
    await page.setViewportSize({ width: 1024, height: 840 });
    await page.waitForTimeout(100);
    await page.keyboard.press('Control+k');
    await page.locator('dialog.command-palette[open]').waitFor({ timeout: 3000 });
    await page.keyboard.press('Escape');

    // Verify Account menu keyboard focus, ArrowDown, Escape, and Theme click across delayed /api/auth/me (150ms)
    await page.route('**/api/auth/me', async (route) => {
      await new Promise((r) => setTimeout(r, 150));
      await route.continue();
    });
    await page.locator('button.op-avatar').click();
    await page.locator('.op-menu:not([hidden])').waitFor({ timeout: 3000 });
    await page.waitForTimeout(260); // after delayed /auth/me resolves
    const menuFocusState = await page.evaluate(() => ({
      inMenu: Boolean(document.querySelector('.op-menu')?.contains(document.activeElement)),
      tag: document.activeElement?.tagName,
      text: document.activeElement?.textContent?.trim(),
    }));
    assert.equal(menuFocusState.inMenu, true, `Account menu focus dropped after delayed /auth/me (active=${menuFocusState.tag} "${menuFocusState.text}")`);
    await page.keyboard.press('ArrowDown');
    const afterArrow = await page.evaluate(() => ({
      inMenu: Boolean(document.querySelector('.op-menu')?.contains(document.activeElement)),
      text: document.activeElement?.textContent?.trim(),
    }));
    assert.equal(afterArrow.inMenu, true, 'ArrowDown inside account menu must keep focus in menu');
    assert.notEqual(afterArrow.text, menuFocusState.text, 'ArrowDown inside account menu must move focus to next item');
    await page.keyboard.press('Escape');
    const afterEsc = await page.evaluate(() => ({
      hidden: document.querySelector('.op-menu')?.hidden,
      focusOnAvatar: document.activeElement?.matches?.('button.op-avatar'),
    }));
    assert.equal(afterEsc.hidden, true, 'Escape must close account menu after delayed /auth/me');
    assert.equal(afterEsc.focusOnAvatar, true, 'Escape must return focus to account avatar button');

    // Theme 80ms real mouse press spanning a 150ms delayed /api/auth/me must NOT be swallowed
    const themeBeforeDelayed = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.locator('button.op-avatar').click();
    await page.locator('.op-menu [data-theme-toggle]').waitFor({ state: 'visible', timeout: 3000 });
    const tBox = await page.locator('.op-menu [data-theme-toggle]').boundingBox();
    await page.waitForTimeout(100); // press starts at 100ms, /auth/me arrives at ~150ms mid-press, release at 180ms!
    await page.mouse.move(tBox.x + tBox.width / 2, tBox.y + tBox.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(90);
    await page.mouse.up();
    await page.waitForTimeout(120);
    const themeAfterDelayed = await page.evaluate(() => document.documentElement.dataset.theme);
    assert.notEqual(themeAfterDelayed, themeBeforeDelayed, 'Theme click spanning delayed /api/auth/me was swallowed!');
    await page.keyboard.press('Escape');
    await page.unroute('**/api/auth/me');

    // Verify Motion & Theme work inside Account menu at 1024px and 390px
    for (const vw of [1024, 390]) {
      await page.setViewportSize({ width: vw, height: 840 });
      await page.waitForTimeout(100);
      await page.locator('button.op-avatar').click();
      await page.locator('.op-menu [data-theme-toggle]').waitFor({ state: 'visible', timeout: 3000 });
      await page.locator('.op-menu [data-motion-toggle]').waitFor({ state: 'visible', timeout: 3000 });
      const beforeTheme = await page.evaluate(() => document.documentElement.dataset.theme);
      await page.locator('.op-menu [data-theme-toggle]').click();
      const afterTheme = await page.evaluate(() => document.documentElement.dataset.theme);
      assert.notEqual(afterTheme, beforeTheme, `Account menu theme toggle failed at ${vw}px`);
      const beforeMotion = await page.evaluate(() => document.documentElement.dataset.motion);
      await page.locator('.op-menu [data-motion-toggle]').click();
      const afterMotion = await page.evaluate(() => document.documentElement.dataset.motion);
      assert.notEqual(afterMotion, beforeMotion, `Account menu motion toggle failed at ${vw}px`);
      await page.keyboard.press('Escape');
    }

    await ctx.close();
    console.log(`PASS rapid clicks (ended on #lab, pill aligned ${rapidEnd.pillLeft.toFixed(1)}/${rapidEnd.curLeft.toFixed(1)}), mid-slide (running=${midSlideInfo.runningCount}, pillLeft=${midSlideInfo.pillLeft} -> targetLeft=${midSlideInfo.targetLeft}), Ctrl+K at 1024, and Account menu Motion/Theme toggles at 1024 & 390`);
  }

  assert.equal(pageErrors.length, 0, `Unexpected page errors:\n${pageErrors.join('\n')}`);
  console.log('PASS Top Bar BLOCKER acceptance suite (0 page errors).');
} finally {
  await app.close();
  await browser.close();
}
