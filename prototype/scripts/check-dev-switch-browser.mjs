// Playwright browser verification for local dev preview Admin/User role switch:
// 1. Live server.mjs with PLAYBOOK_DEV_PREVIEW_AUTH=true:
//    - Initial load on #overview syncs #admin-link hidden before visiting #account/#admin.
//    - #account auto-signed-in as user@local.playbook (USER), hides login/register/password/MFA/sign-out forms,
//      shows local preview account card with Admin view / User view switch.
//    - Header dropdown shows user@local.playbook, role badge, "Admin view / User view" segmented switch
//      (role="group" aria-label="Preview role"), NO "Admin console", NO "Sign out", NO "Sign in or create account".
//    - Click "Admin view": POST /api/auth/dev-switch {role:"ADMIN"} + GET /api/auth/me, zero page reload,
//      dropdown updates to admin@local.playbook + "Admin console", focus preserved, #admin-link visible,
//      navigating to #admin renders Admin console (Accounts/Leagues stats).
//    - While on #admin, open dropdown and click "User view": POST /api/auth/dev-switch {role:"USER"} +
//      GET /api/auth/me, zero page reload, #admin-link hidden, "Admin console" removed, #admin immediately
//      re-renders "ADMIN access required" gate.
//    - Account page inline switch works live without reload, keyboard ArrowLeft/ArrowRight roving works,
//      and switch errors surface inline via role="alert" instead of failing silently.
// 2. Matrix across 1280 & 390 x dark & light x USER & ADMIN with dropdown open:
//    - >=40px tap targets at 390px, 0 horizontal overflow, 0 console/page errors, 0 animations under reduced motion.
//    - Optional 8 screenshots saved when SHOTS_DIR is set.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {launchBrowser, startApp} from './check-lib-browser.mjs';

process.env.PLAYBOOK_DEV_PREVIEW_AUTH = 'true';

const shotsDir = process.env.SHOTS_DIR || '';
if (shotsDir) await mkdir(shotsDir, {recursive: true});

async function auditMenu(page, {mobile, label}) {
  return page.evaluate(({mobile, label}) => {
    const menu = document.querySelector('.op-menu');
    if (!menu || menu.hidden) return {missing: true, label};
    const visible = (e) => {
      if (!e || !e.offsetParent || !e.getClientRects().length) return false;
      const st = getComputedStyle(e);
      return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity) > 0;
    };
    const controls = menu.querySelectorAll('button, a[href], [role=menuitem]');
    const smallTargets = [];
    const unnamed = [];
    for (const e of controls) {
      if (!visible(e)) continue;
      if (!(e.getAttribute('aria-label') || e.textContent.trim() || e.title)) unnamed.push(e.outerHTML.slice(0, 80));
      if (mobile) {
        const rect = e.getBoundingClientRect();
        if (Math.min(rect.width, rect.height) < 39.5) {
          smallTargets.push(`${e.tagName.toLowerCase()}.${e.className || '-'}(${Math.round(rect.width)}x${Math.round(rect.height)} "${e.textContent.trim()}")`);
        }
      }
    }
    const menuRect = menu.getBoundingClientRect();
    const sw = menu.querySelector('.op-role-switch');
    const swRect = sw ? sw.getBoundingClientRect() : null;
    const roleBtns = [...menu.querySelectorAll('.op-role-btn')].map((b) => ({
      role: b.dataset.devRole,
      pressed: b.getAttribute('aria-pressed'),
      w: Math.round(b.getBoundingClientRect().width),
      h: Math.round(b.getBoundingClientRect().height),
    }));
    return {
      missing: false,
      label,
      pageOverflow: document.documentElement.scrollWidth - innerWidth,
      menuOverflow: menu.scrollWidth - menu.clientWidth,
      menuExceedsViewport: menuRect.right > innerWidth + 1 || menuRect.left < -1,
      switchOverflow: sw ? sw.scrollWidth - sw.clientWidth : 0,
      switchExceedsMenu: swRect ? swRect.right > menuRect.right + 1 : false,
      roleBtns,
      smallTargets,
      unnamed,
      animCount: document.getAnimations().length,
    };
  }, {mobile, label});
}

const browser = await launchBrowser();
try {
  // 1. Live end-to-end flow against real server.mjs (no API mocks)
  const app1 = await startApp();
  try {
    const app = app1;
    const ctx = await browser.newContext({viewport: {width: 1280, height: 800}, reducedMotion: 'reduce'});
    await ctx.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
      localStorage.setItem('playbook-theme', 'dark');
    });
    const page = await ctx.newPage();
    const errors = [];
    const apiLog = [];
    let expectedReadiness503 = false;
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('response', (res) => {
      if (new URL(res.url()).pathname === '/api/admin/model-readiness' && res.status() === 503) {
        expectedReadiness503 = true;
      }
    });
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      if (expectedReadiness503 && /status of 503/.test(m.text())) {
        expectedReadiness503 = false;
        return;
      }
      errors.push(`console: ${m.text()}`);
    });
    page.on('request', (req) => {
      const u = new URL(req.url());
      if (u.pathname.startsWith('/api/auth/')) {
        apiLog.push({method: req.method(), path: u.pathname, body: req.postData() || ''});
      }
    });

    // Initial load on #overview: #admin-link must be hidden before #account or #admin is ever visited
    await page.goto(`${app.url}/#overview`, {waitUntil: 'networkidle'});
    await page.waitForFunction(() => document.querySelector('#admin-link')?.hidden === true);
    assert.ok(apiLog.some((r) => r.method === 'GET' && r.path === '/api/auth/me'), 'Expected initial GET /api/auth/me on menu init');

    // Set reload sentinel
    await page.evaluate(() => { window.__noReloadMarker = 'intact-dev-switch'; });

    // Navigate to #account (SPA hash nav, no reload)
    await page.evaluate(() => { location.hash = '#account'; });
    await page.locator('[data-dev-account]').waitFor({timeout: 5000});

    // Verify auto-signed-in as user@local.playbook (USER) and NO login/register/password/MFA/sign-out forms
    const acctText = await page.locator('#platform-page').textContent();
    assert.match(acctText || '', /user@local\.playbook/);
    assert.match(acctText || '', /User view/);
    assert.equal(await page.locator('[data-platform-form="login"]').count(), 0, 'Login form must be hidden in dev preview');
    assert.equal(await page.locator('[data-platform-form="register"]').count(), 0, 'Register form must be hidden in dev preview');
    assert.equal(await page.locator('[data-security]').count(), 0, 'Security/password/MFA forms must be hidden in dev preview');
    assert.equal(await page.locator('[data-platform="logout"], [data-platform="logout-all"]').count(), 0, 'Sign out buttons must be hidden in dev preview');
    assert.equal(await page.locator('#admin-link').evaluate((el) => el.hidden), true, '#admin-link must be hidden in USER view');

    // Open header dropdown and inspect USER view state
    await page.locator('button.op-avatar').click();
    await page.locator('.op-menu .op-role-switch[role="group"][aria-label="Preview role"]').waitFor({timeout: 5000});
    const userMenuText = await page.locator('.op-menu').textContent();
    assert.match(userMenuText || '', /user@local\.playbook/);
    assert.match(userMenuText || '', /Admin view/);
    assert.match(userMenuText || '', /User view/);
    assert.equal(await page.locator('.op-menu a[href="#admin"]').count(), 0, 'Dropdown must NOT show Admin console in USER view');
    assert.equal(await page.locator('.op-menu [data-op-logout]').count(), 0, 'Dropdown must NOT show Sign out in dev preview');
    assert.ok(!(userMenuText || '').includes('Sign in or create account'), 'Dropdown must NOT show Sign in in dev preview');
    assert.equal(await page.locator('.op-menu [data-dev-role="USER"]').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.locator('.op-menu [data-dev-role="ADMIN"]').getAttribute('aria-pressed'), 'false');

    // Keyboard navigation check: ArrowRight moves between Admin view and User view
    await page.locator('.op-menu [data-dev-role="ADMIN"]').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.devRole), 'USER', 'ArrowRight should move focus to User view');
    await page.keyboard.press('ArrowLeft');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.devRole), 'ADMIN', 'ArrowLeft should move focus back to Admin view');

    // Click Admin view -> POST /api/auth/dev-switch {role:"ADMIN"} + GET /api/auth/me, NO reload
    const logBeforeAdmin = apiLog.length;
    await page.locator('.op-menu [data-dev-role="ADMIN"]').click();
    await page.waitForFunction(() =>
      document.querySelector('.op-menu [data-dev-role="ADMIN"]')?.getAttribute('aria-pressed') === 'true' &&
      !document.querySelector('.op-menu [data-dev-role="ADMIN"]')?.disabled &&
      document.querySelector('#admin-link')?.hidden === false
    , {timeout: 5000});

    const adminSlice = apiLog.slice(logBeforeAdmin);
    const adminPostIdx = adminSlice.findIndex((r) => r.method === 'POST' && r.path === '/api/auth/dev-switch' && r.body === '{"role":"ADMIN"}');
    assert.ok(adminPostIdx >= 0, `Expected POST /api/auth/dev-switch {"role":"ADMIN"}, got: ${JSON.stringify(adminSlice)}`);
    assert.ok(adminSlice.slice(adminPostIdx + 1).some((r) => r.method === 'GET' && r.path === '/api/auth/me'), 'Expected GET /api/auth/me re-fetch after ADMIN switch');
    assert.equal(await page.evaluate(() => window.__noReloadMarker), 'intact-dev-switch', 'ADMIN switch must NOT trigger full page reload');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.devRole), 'ADMIN', 'Focus must stay on Admin view button after switch');
    assert.match(await page.locator('.op-menu').textContent() || '', /admin@local\.playbook/);
    assert.equal(await page.locator('.op-menu a[href="#admin"]').count(), 1, 'Dropdown must show Admin console in ADMIN view');
    assert.equal(await page.locator('#admin-link').evaluate((el) => el.hidden), false, '#admin-link must be visible in ADMIN view');
    // Account page behind dropdown must also have re-rendered to admin@local.playbook live
    assert.match(await page.locator('[data-dev-account]').textContent() || '', /admin@local\.playbook/);

    // Click "Admin console" in dropdown to navigate to #admin -> renders Accounts/Leagues stats + diagnostics panels
    await page.locator('.op-menu a[href="#admin"]').click();
    await page.waitForFunction(() => {
      const text = document.querySelector('#platform-page')?.textContent || '';
      return /Accounts/.test(text) && /Leagues/.test(text)
        && document.querySelectorAll('#platform-page .stat-card').length >= 2
        && document.querySelector('[data-admin-panel="live-status"]')
        && document.querySelector('[data-admin-panel="model-readiness"]')
        && document.querySelector('[data-admin-panel="prediction-inputs"]');
    }, {timeout: 5000});
    assert.equal(await page.evaluate(() => window.__noReloadMarker), 'intact-dev-switch', 'Navigating to #admin must not reload');

    // While on #admin, open dropdown and click User view -> #admin immediately re-renders ADMIN access required gate
    await page.locator('button.op-avatar').click();
    await page.locator('.op-menu [data-dev-role="USER"]').waitFor({timeout: 5000});
    const logBeforeUser = apiLog.length;
    await page.locator('.op-menu [data-dev-role="USER"]').click();
    await page.waitForFunction(() =>
      document.querySelector('.op-menu [data-dev-role="USER"]')?.getAttribute('aria-pressed') === 'true' &&
      !document.querySelector('.op-menu [data-dev-role="USER"]')?.disabled &&
      document.querySelector('#admin-link')?.hidden === true &&
      /ADMIN access required/i.test(document.querySelector('#platform-page')?.textContent || '')
    , {timeout: 5000});

    const userSlice = apiLog.slice(logBeforeUser);
    const userPostIdx = userSlice.findIndex((r) => r.method === 'POST' && r.path === '/api/auth/dev-switch' && r.body === '{"role":"USER"}');
    assert.ok(userPostIdx >= 0, `Expected POST /api/auth/dev-switch {"role":"USER"}, got: ${JSON.stringify(userSlice)}`);
    assert.ok(userSlice.slice(userPostIdx + 1).some((r) => r.method === 'GET' && r.path === '/api/auth/me'), 'Expected GET /api/auth/me re-fetch after USER switch');
    assert.equal(await page.evaluate(() => window.__noReloadMarker), 'intact-dev-switch', 'USER switch must NOT trigger full page reload');
    assert.equal(await page.locator('#admin-link').evaluate((el) => el.hidden), true, '#admin-link must be hidden after switching back to USER');
    assert.equal(await page.locator('.op-menu a[href="#admin"]').count(), 0, 'Admin console must be removed from dropdown in USER view');
    assert.match(await page.locator('.op-menu').textContent() || '', /user@local\.playbook/);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.devRole), 'USER', 'Focus must stay on User view button after switch');

    // Close dropdown via Escape and test Account page inline switch
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('.op-menu').evaluate((el) => el.hidden), true, 'Escape must close dropdown');
    await page.evaluate(() => { location.hash = '#account'; });
    await page.locator('[data-platform-dev-role="ADMIN"]').waitFor({timeout: 5000});
    await page.locator('[data-platform-dev-role="ADMIN"]').click();
    await page.waitForFunction(() =>
      document.querySelector('[data-platform-dev-role="ADMIN"]')?.getAttribute('aria-pressed') === 'true' &&
      document.querySelector('#admin-link')?.hidden === false &&
      /admin@local\.playbook/.test(document.querySelector('[data-dev-account]')?.textContent || '')
    , {timeout: 5000});
    assert.equal(await page.evaluate(() => window.__noReloadMarker), 'intact-dev-switch', 'Account inline switch must NOT reload');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.platformDevRole), 'ADMIN', 'Focus must stay on Account Admin view button');

    // Switch back to USER via Account inline switch so session resets cleanly
    await page.locator('[data-platform-dev-role="USER"]').click();
    await page.waitForFunction(() =>
      document.querySelector('[data-platform-dev-role="USER"]')?.getAttribute('aria-pressed') === 'true' &&
      document.querySelector('#admin-link')?.hidden === true
    , {timeout: 5000});

    assert.deepEqual(errors, [], `Live dev-switch flow had console/page errors: ${errors.join(' | ')}`);

    // Failure path 1: failed POST /api/auth/dev-switch surfaces inline error (never silently swallows)
    await ctx.route('**/api/auth/dev-switch', (route) => route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({error: 'Preview switch failed', code: 'UNAVAILABLE'}),
    }));
    await page.locator('button.op-avatar').click();
    await page.locator('.op-menu [data-dev-role="ADMIN"]').waitFor({timeout: 5000});
    await page.locator('.op-menu [data-dev-role="ADMIN"]').click();
    await page.locator('.op-menu .op-role-feedback.is-error[role="alert"]').waitFor({timeout: 5000});
    assert.match(await page.locator('.op-menu .op-role-feedback.is-error').textContent() || '', /Preview switch failed/);
    assert.equal(await page.locator('.op-menu [data-dev-role="ADMIN"]').isDisabled(), false, 'Button must re-enable after switch failure');

    // Failure path 2 (S6): POST /api/auth/dev-switch succeeds (200 ADMIN), then follow-up GET /api/auth/me fails (500) ->
    // UI reconciles to ADMIN from the switch response (never stuck on stale USER) and re-enables actions.
    await ctx.unroute('**/api/auth/dev-switch');
    let failNextMe = true;
    await ctx.route('**/api/auth/me', (route) => {
      if (failNextMe) {
        failNextMe = false;
        return route.fulfill({status: 500, contentType: 'application/json', body: JSON.stringify({error: 'Session check failed', code: 'UNAVAILABLE'})});
      }
      return route.continue();
    });
    await page.locator('.op-menu [data-dev-role="ADMIN"]').click();
    await page.waitForFunction(() =>
      document.querySelector('.op-menu [data-dev-role="ADMIN"]')?.getAttribute('aria-pressed') === 'true' &&
      !document.querySelector('.op-menu [data-dev-role="ADMIN"]')?.disabled &&
      document.querySelector('#admin-link')?.hidden === false
    , {timeout: 5000});
    assert.match(await page.locator('.op-menu .op-role-feedback.is-error').textContent() || '', /Session check failed/);
    assert.match(await page.locator('.op-menu').textContent() || '', /admin@local\.playbook/, 'S6: UI must reconcile to ADMIN even when follow-up /auth/me fails');
    await ctx.close();
  } finally {
    await app1.close();
  }

  // 2. Viewport & theme matrix (1280 & 390 x dark & light x USER & ADMIN) + 8 screenshots
  const app2 = await startApp();
  try {
    const app = app2;
    for (const theme of ['dark', 'light']) {
    for (const [vwLabel, width, height] of [['desk', 1280, 800], ['mob', 390, 844]]) {
      const mobile = width < 500;
      const ctx = await browser.newContext({
        viewport: {width, height},
        isMobile: mobile,
        hasTouch: mobile,
        reducedMotion: 'reduce',
      });
      await ctx.addInitScript((t) => {
        localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
        localStorage.setItem('playbook-theme', t);
      }, theme);
      const page = await ctx.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });

      await page.goto(`${app.url}/#account`, {waitUntil: 'networkidle'});
      await page.locator('[data-dev-account]').waitFor({timeout: 5000});

      // Open dropdown in USER role
      await page.locator('button.op-avatar').click();
      await page.locator('.op-menu .op-role-switch').waitFor({timeout: 5000});
      await page.waitForFunction(() => document.querySelector('.op-menu [data-dev-role="USER"]')?.getAttribute('aria-pressed') === 'true');

      const userAudit = await auditMenu(page, {mobile, label: `user ${vwLabel} ${theme}`});
      assert.equal(userAudit.missing, false, `Menu missing on ${userAudit.label}`);
      assert.ok(userAudit.pageOverflow <= 1, `${userAudit.label}: page overflow ${userAudit.pageOverflow}px`);
      assert.ok(userAudit.menuOverflow <= 1, `${userAudit.label}: menu overflow ${userAudit.menuOverflow}px`);
      assert.equal(userAudit.menuExceedsViewport, false, `${userAudit.label}: menu exceeds viewport`);
      assert.ok(userAudit.switchOverflow <= 1, `${userAudit.label}: switch overflow ${userAudit.switchOverflow}px`);
      assert.equal(userAudit.switchExceedsMenu, false, `${userAudit.label}: switch exceeds menu`);
      assert.deepEqual(userAudit.unnamed, [], `${userAudit.label}: unnamed controls ${userAudit.unnamed.join(', ')}`);
      assert.deepEqual(userAudit.smallTargets, [], `${userAudit.label}: controls <40px at 390: ${userAudit.smallTargets.join(', ')}`);
      assert.equal(userAudit.animCount, 0, `${userAudit.label}: expected 0 running animations under reducedMotion`);
      for (const b of userAudit.roleBtns) {
        assert.ok(b.h >= 40, `${userAudit.label}: role button ${b.role} height ${b.h}px < 40px`);
      }
      if (shotsDir) {
        await page.screenshot({path: `${shotsDir}/dropdown-user-${vwLabel}-${theme}.png`, fullPage: false});
      }

      // Switch to ADMIN role with dropdown open
      await page.locator('.op-menu [data-dev-role="ADMIN"]').click();
      await page.waitForFunction(() =>
        document.querySelector('.op-menu [data-dev-role="ADMIN"]')?.getAttribute('aria-pressed') === 'true' &&
        !document.querySelector('.op-menu [data-dev-role="ADMIN"]')?.disabled &&
        document.querySelector('.op-menu a[href="#admin"]') !== null
      , {timeout: 5000});

      const adminAudit = await auditMenu(page, {mobile, label: `admin ${vwLabel} ${theme}`});
      assert.equal(adminAudit.missing, false, `Menu missing on ${adminAudit.label}`);
      assert.ok(adminAudit.pageOverflow <= 1, `${adminAudit.label}: page overflow ${adminAudit.pageOverflow}px`);
      assert.ok(adminAudit.menuOverflow <= 1, `${adminAudit.label}: menu overflow ${adminAudit.menuOverflow}px`);
      assert.equal(adminAudit.menuExceedsViewport, false, `${adminAudit.label}: menu exceeds viewport`);
      assert.ok(adminAudit.switchOverflow <= 1, `${adminAudit.label}: switch overflow ${adminAudit.switchOverflow}px`);
      assert.equal(adminAudit.switchExceedsMenu, false, `${adminAudit.label}: switch exceeds menu`);
      assert.deepEqual(adminAudit.unnamed, [], `${adminAudit.label}: unnamed controls ${adminAudit.unnamed.join(', ')}`);
      assert.deepEqual(adminAudit.smallTargets, [], `${adminAudit.label}: controls <40px at 390: ${adminAudit.smallTargets.join(', ')}`);
      assert.equal(adminAudit.animCount, 0, `${adminAudit.label}: expected 0 running animations under reducedMotion`);
      for (const b of adminAudit.roleBtns) {
        assert.ok(b.h >= 40, `${adminAudit.label}: role button ${b.role} height ${b.h}px < 40px`);
      }
      if (shotsDir) {
        await page.screenshot({path: `${shotsDir}/dropdown-admin-${vwLabel}-${theme}.png`, fullPage: false});
      }

      assert.deepEqual(errors, [], `${vwLabel} ${theme}: console/page errors: ${errors.join(' | ')}`);
      await ctx.close();
    }
    }
  } finally {
    await app2.close();
  }

  console.log(
    `PASS dev-switch browser check: live server.mjs PLAYBOOK_DEV_PREVIEW_AUTH=true auto-signed-in as user@local.playbook (USER); login/register/password/MFA/sign-out hidden; switch USER->ADMIN->USER via dropdown & Account page with POST /api/auth/dev-switch + GET /api/auth/me, zero reload, focus preserved, live #admin-link & #admin console/gate updates, inline error surfaced on failure; 1280/390 x dark/light x USER/ADMIN 0 overflow, >=40px tap targets, 0 console/page errors${shotsDir ? `; 8 shots saved to ${shotsDir}` : ''}`,
  );
} finally {
  await browser.close();
}
