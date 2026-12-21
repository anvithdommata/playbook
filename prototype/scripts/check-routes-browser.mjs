// Route sweep: every main route x 1280/390 x light/dark against the real server (sample workspace).
// Fails on page errors, console errors, horizontal overflow, unnamed controls, unlabeled inputs or a missing/duplicate h1.
// SHOTS_DIR=<folder> also saves one viewport screenshot per route/width/theme.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {launchBrowser, startApp} from './check-lib-browser.mjs';

const routes = ['home', 'overview', 'team', 'players', 'matchup', 'standings', 'transactions', 'leagues', 'draft', 'lab', 'account'];
const views = [['desk', 1280, 800], ['mob', 390, 844]];
const shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, {recursive: true});
// Chrome logs every non-2xx fetch as a console error. Expected statuses (401 signed-out probe before the backend
// contract change, 503 when git-ignored data/ snapshots are absent) are checked through responses instead: only 5xx other than 503 fail.
const tolerated = text => /^Failed to load resource/.test(text);

const browser = await launchBrowser(), app = await startApp(), failures = [];
let chartRoutes = 0;
try {
  for (const theme of ['dark', 'light']) for (const [label, width, height] of views) {
    const mobile = width < 500;
    const context = await browser.newContext({viewport: {width, height}, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce'});
    await context.addInitScript(t => { localStorage.setItem('pb-data-mode', JSON.stringify('sample')); localStorage.setItem('playbook-theme', t); }, theme);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error' && !tolerated(m.text())) errors.push('console: ' + m.text()); });
    page.on('response', r => { const s = r.status(), u = new URL(r.url()); if ((s >= 500 && s !== 503) || (s >= 400 && s < 500 && u.origin === new URL(app.url).origin && !u.pathname.startsWith('/api/'))) errors.push(`HTTP ${s} ${r.url()}`); });
    let chartBundle = false;
    page.on('request', q => { if (/\/charts\.js$/.test(q.url())) chartBundle = true; });
    for (const route of routes) {
      await page.goto(`${app.url}/#${route}`, {waitUntil: 'networkidle'});
      await page.waitForFunction(() => document.querySelector('#content')?.textContent.trim().length > 40);
      const slots = await page.locator('#content [data-bklit-chart]').count();
      if (route === 'home' && chartBundle) failures.push(`${theme} ${width}px #home: chart bundle loaded without a chart slot`);
      if (slots) { chartRoutes++; await page.waitForFunction(() => [...document.querySelectorAll('#content [data-bklit-chart]')].every(n => n.querySelector('.gl-chart-visual') && !n.querySelector('.gl-chart-error') && !n.querySelector('.chart-loading-note')), null, {timeout: 10000}).catch(() => failures.push(`${theme} ${width}px #${route}: ${slots} chart slot(s) failed to mount .gl-chart-visual`)); }
      const r = await page.evaluate(({mobile, route}) => {
        const closedDetailChild = e => {
          const d = e.closest('details:not([open])');
          return d && d.querySelector(':scope > summary') !== e;
        };
        const visible = e => {
          if (!e || !e.offsetParent || !e.getClientRects().length || closedDetailChild(e)) return false;
          const st = getComputedStyle(e);
          return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity) > 0;
        };
        const desktopExpected = {
          home: '.dashboard-brand',
          overview: '#navigation a[data-nav="overview"]',
          team: '#navigation a[data-nav="team"]',
          matchup: '#navigation a[data-nav="matchup"]',
          players: '#navigation a[data-nav="players"]',
          lab: '#navigation a[data-nav="lab"]',
          standings: '#navigation [data-taskbar-group="league"] > summary',
          transactions: '#navigation [data-taskbar-group="league"] > summary',
          leagues: '#navigation [data-taskbar-group="league"] > summary',
          draft: '#navigation [data-taskbar-group="league"] > summary',
          account: '.op-avatar',
        };
        const mobileExpected = {
          home: '.dashboard-brand',
          matchup: '.m-tabbar a[data-m-tab="matchup"]',
          team: '.m-tabbar a[data-m-tab="team"]',
          players: '.m-tabbar a[data-m-tab="players"]',
          standings: '.m-tabbar a[data-m-tab="standings"]',
          transactions: '.m-tabbar a[data-m-tab="standings"]',
          leagues: '.m-tabbar a[data-m-tab="standings"]',
          draft: '.m-tabbar a[data-m-tab="standings"]',
          overview: '.m-tabbar a[data-m-tab="account"]',
          lab: '.m-tabbar a[data-m-tab="account"]',
          account: '.m-tabbar a[data-m-tab="account"]',
        };
        const navCurrent = [...document.querySelectorAll('[aria-current="page"]')];
        const expectedSel = (mobile ? mobileExpected : desktopExpected)[route];
        const expectedEl = expectedSel ? document.querySelector(expectedSel) : null;
        const navMatch = navCurrent.length === 1 && expectedEl && navCurrent[0] === expectedEl && visible(navCurrent[0]);
        const smallTargets = [];
        if (mobile) {
          const controls = document.querySelectorAll('#content button, #content a[href], #content summary, #content input:not([type=hidden]), #content select, #content textarea, #content [role=button], header button, header a[href], header summary, nav.m-tabbar a[href]');
          for (const e of controls) {
            if (!visible(e)) continue;
            if (e.tagName === 'A' && e.closest('p') && !e.classList.contains('button') && !e.classList.contains('pb-link') && !e.closest('nav')) continue;
            const rect = e.getBoundingClientRect();
            if (Math.min(rect.width, rect.height) < 39.5) {
              smallTargets.push(`${e.tagName.toLowerCase()}.${e.className || '-'}(${Math.round(rect.width)}x${Math.round(rect.height)} "${(e.textContent.trim() || e.getAttribute('aria-label') || e.name || '').slice(0, 24)}")`);
            }
          }
        }
        const missingScores = [...document.querySelectorAll('#content .nfl-score, #content .nfl-points > strong')];
        const badMissing = missingScores.filter(e => e.classList.contains('is-missing') ? e.textContent.trim() !== 'Not supplied' : /^[—\-–]$/.test(e.textContent.trim())).map(e => e.textContent.trim() || '(empty)');
        const hasNotSupplied = ['overview', 'team', 'matchup'].includes(route) ? missingScores.some(e => e.classList.contains('is-missing') && e.textContent.trim() === 'Not supplied') : true;
        return {
          overflow: document.documentElement.scrollWidth - innerWidth,
          h1: document.querySelectorAll('#content h1').length,
          unnamed: [...document.querySelectorAll('button,a[href],[role=button]')].filter(e => visible(e) && !(e.getAttribute('aria-label') || e.textContent.trim() || e.title)).map(e => e.outerHTML.slice(0, 80)),
          unlabeled: [...document.querySelectorAll('input,select,textarea')].filter(e => visible(e) && e.type !== 'hidden' && !(e.labels?.length || e.getAttribute('aria-label') || e.getAttribute('aria-labelledby'))).map(e => e.outerHTML.slice(0, 80)),
          navCurrentCount: navCurrent.length,
          navCurrentDesc: navCurrent.map(e => `${e.tagName.toLowerCase()}[${e.textContent.trim().slice(0, 20) || e.className}]`),
          navMatch,
          expectedSel,
          smallTargets,
          badMissing,
          hasNotSupplied,
        };
      }, {mobile, route});
      const where = `${theme} ${width}px #${route}`;
      if (r.overflow > 1) failures.push(`${where}: horizontal overflow ${r.overflow}px`);
      if (r.h1 !== 1) failures.push(`${where}: ${r.h1} h1 elements`);
      if (r.unnamed.length) failures.push(`${where}: unnamed controls ${r.unnamed.join(' | ')}`);
      if (r.unlabeled.length) failures.push(`${where}: unlabeled inputs ${r.unlabeled.join(' | ')}`);
      if (!r.navMatch) failures.push(`${where}: aria-current="page" mismatch (count=${r.navCurrentCount} got=[${r.navCurrentDesc.join(', ')}] expected=${r.expectedSel})`);
      if (r.smallTargets.length) failures.push(`${where}: controls <40px at 390: ${r.smallTargets.slice(0, 6).join(' | ')}${r.smallTargets.length > 6 ? ` (+${r.smallTargets.length - 6} more)` : ''}`);
      if (r.badMissing.length) failures.push(`${where}: missing score used bar/dash instead of "Not supplied": ${r.badMissing.join(', ')}`);
      if (!r.hasNotSupplied) failures.push(`${where}: expected explicit "Not supplied" text where scores are missing`);
      if (shots) await page.screenshot({path: `${shots}/${label}-${theme}-${route}.png`});
    }
    // Signed-out account menu reads as signed out (old servers answered /api/auth/me with 401, which used to show "unavailable").
    if (!mobile) {
      await page.locator('.op-avatar').click();
      await page.locator('.op-menu').filter({hasText: 'Not signed in'}).waitFor({timeout: 5000}).catch(() => failures.push(`${theme} ${width}px: signed-out account menu did not say "Not signed in"`));
      await page.keyboard.press('Escape');
    }
    // Loader contract: a slot added by any renderer + gridiron:render pulls in the chart bundle and mounts .gl-chart-visual (not error fallback).
    if (!chartBundle) {
      await page.evaluate(() => { document.querySelector('#content').insertAdjacentHTML('beforeend', '<div class="bklit-slot" id="probe-chart" data-bklit-chart="bars" data-values=\'[{"label":"W1","model":3,"baseline":2}]\'></div>'); document.dispatchEvent(new Event('gridiron:render')); });
      await page.waitForFunction(() => !!document.querySelector('#probe-chart .gl-chart-visual') && !document.querySelector('#probe-chart .gl-chart-error'), null, {timeout: 10000}).catch(() => failures.push(`${theme} ${width}px: injected chart slot never mounted .gl-chart-visual`));
      if (!chartBundle) failures.push(`${theme} ${width}px: chart bundle not requested for injected slot`);
    }
    for (const e of new Set(errors)) failures.push(`${theme} ${width}px: ${e}`);
    await context.close();
  }

  // O6: Saved-league mode sweep (including matchup/duel board Option E styling, tap targets, aria-current, overflow, and "Not supplied").
  const savedRoutes = ['overview', 'team', 'players', 'matchup', 'standings', 'transactions'];
  for (const theme of ['dark', 'light']) for (const [label, width, height] of views) {
    const mobile = width < 500;
    const context = await browser.newContext({viewport: {width, height}, isMobile: mobile, hasTouch: mobile, reducedMotion: 'reduce'});
    await context.addInitScript(t => {
      localStorage.setItem('pb-data-mode', JSON.stringify('saved'));
      localStorage.setItem('pb-selected-league', 'lg1');
      localStorage.setItem('playbook-theme', t);
    }, theme);
    await context.route('**/api/**', routeReq => {
      const u = new URL(routeReq.request().url());
      const p = u.pathname;
      const json = body => routeReq.fulfill({contentType: 'application/json', body: JSON.stringify(body)});
      if (p.endsWith('/auth/me')) return json({user: {id: 'u1', email: 'mgr@example.test', role: 'USER'}});
      if (p === '/api/leagues') return json([{id: 'lg1', name: 'Option E Saved League', manager: true, faab: 100, code: 'INVITE1'}]);
      if (p.includes('/leagues/lg1/workspace')) return json({
        members: [
          {id: 'u1', label: 'Alpha Squad', roster: ['allen', 'bijan'], faab: 100},
          {id: 'u2', label: 'Bravo Club', roster: ['jackson', 'gibbs'], faab: 85},
        ],
        roster: ['allen', 'bijan'],
        catalog: {allen: 'QB', bijan: 'RB', jackson: 'QB', gibbs: 'RB'},
        startingSlots: {QB: ['QB'], RB: ['RB']},
        slots: {QB: ['QB'], RB: ['RB']},
        reserveSlots: {},
        lineup: [{slot: 'QB', player: 'allen'}],
        teamLineups: [{owner: 'u1', slot: 'QB', player: 'allen'}, {owner: 'u2', slot: 'QB', player: 'jackson'}],
        trades: [],
        movements: [],
        lock: Date.now() + 86400000,
      });
      if (p.endsWith('/leagues/lg1/season')) return json({
        year: 2026,
        weeks: 14,
        schedule: [{week: 8, home: 'u1', away: 'u2', homeScore: null, awayScore: null, stage: 'REGULAR'}],
        standings: [
          {owner: 'u1', wins: 4, losses: 3, ties: 0, pointsFor: 780.5, pointsAgainst: 742.0},
          {owner: 'u2', wins: 3, losses: 4, ties: 0, pointsFor: 730.2, pointsAgainst: 760.1},
        ],
        playerScores: {8: {}},
      });
      if (p.endsWith('/catalog')) return json({
        players: [
          {id: 'allen', name: 'Josh Allen', position: 'QB', team: 'BUF'},
          {id: 'bijan', name: 'Bijan Robinson', position: 'RB', team: 'ATL'},
          {id: 'jackson', name: 'Lamar Jackson', position: 'QB', team: 'BAL'},
          {id: 'gibbs', name: 'Jahmyr Gibbs', position: 'RB', team: 'DET'},
        ],
      });
      if (p.endsWith('/football')) return json({games: [], articles: [], projections: [], season: 2026, week: 8});
      if (p.endsWith('/football/trending')) return json({adds: [], drops: []});
      return json([]);
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', e => errors.push('pageerror: ' + e.message));
    page.on('console', m => { if (m.type() === 'error' && !tolerated(m.text())) errors.push('console: ' + m.text()); });
    for (const route of savedRoutes) {
      await page.goto(`${app.url}/#${route}`, {waitUntil: 'networkidle'});
      await page.waitForFunction(() => !!document.querySelector('#saved-fantasy-page'));
      const r = await page.evaluate(({mobile, route}) => {
        const closedDetailChild = e => {
          const d = e.closest('details:not([open])');
          return d && d.querySelector(':scope > summary') !== e;
        };
        const visible = e => {
          if (!e || !e.offsetParent || !e.getClientRects().length || closedDetailChild(e)) return false;
          const st = getComputedStyle(e);
          return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity) > 0;
        };
        const desktopExpected = {
          overview: '#navigation a[data-nav="overview"]',
          team: '#navigation a[data-nav="team"]',
          matchup: '#navigation a[data-nav="matchup"]',
          players: '#navigation a[data-nav="players"]',
          standings: '#navigation [data-taskbar-group="league"] > summary',
          transactions: '#navigation [data-taskbar-group="league"] > summary',
        };
        const mobileExpected = {
          matchup: '.m-tabbar a[data-m-tab="matchup"]',
          team: '.m-tabbar a[data-m-tab="team"]',
          players: '.m-tabbar a[data-m-tab="players"]',
          standings: '.m-tabbar a[data-m-tab="standings"]',
          transactions: '.m-tabbar a[data-m-tab="standings"]',
          overview: '.m-tabbar a[data-m-tab="account"]',
        };
        const navCurrent = [...document.querySelectorAll('[aria-current="page"]')];
        const expectedSel = (mobile ? mobileExpected : desktopExpected)[route];
        const expectedEl = expectedSel ? document.querySelector(expectedSel) : null;
        const navMatch = navCurrent.length === 1 && expectedEl && navCurrent[0] === expectedEl && visible(navCurrent[0]);
        const smallTargets = [];
        if (mobile) {
          const controls = document.querySelectorAll('#content button, #content a[href], #content summary, #content input:not([type=hidden]), #content select, #content textarea, #content [role=button], header button, header a[href], header summary, nav.m-tabbar a[href]');
          for (const e of controls) {
            if (!visible(e)) continue;
            if (e.tagName === 'A' && e.closest('p') && !e.classList.contains('button') && !e.classList.contains('pb-link') && !e.closest('nav')) continue;
            const rect = e.getBoundingClientRect();
            if (Math.min(rect.width, rect.height) < 39.5) {
              smallTargets.push(`${e.tagName.toLowerCase()}.${e.className || '-'}(${Math.round(rect.width)}x${Math.round(rect.height)} "${(e.textContent.trim() || e.getAttribute('aria-label') || e.name || '').slice(0, 24)}")`);
            }
          }
        }
        const duelCheck = ['overview', 'matchup'].includes(route) ? (() => {
          const board = document.querySelector('#content .duel-board');
          const revTeam = board?.querySelector('.duel-team.reverse');
          const revPlayer = board?.querySelector('.duel-player.reverse');
          const emptySlot = board?.querySelector('.duel-empty');
          const portrait = board?.querySelector('.duel-portrait');
          const boardText = board?.textContent || '';
          const missingScores = [...document.querySelectorAll('#content .nfl-score, #content .nfl-points > strong')];
          const badMissing = missingScores.filter(e => e.classList.contains('is-missing') ? e.textContent.trim() !== 'Not supplied' : /^[—\-–]$/.test(e.textContent.trim())).map(e => e.textContent.trim() || '(empty)');
          return {
            present: !!board,
            revTeamDir: revTeam ? getComputedStyle(revTeam).flexDirection : '',
            revPlayerDir: revPlayer ? getComputedStyle(revPlayer).flexDirection : '',
            hasEmpty: !!emptySlot,
            portraitSize: portrait ? [Math.round(portrait.getBoundingClientRect().width), Math.round(portrait.getBoundingClientRect().height)] : null,
            hasMissingDisclosure: /Actual score unavailable|Empty lineup slot|Not supplied|Not available/.test(boardText) && !/0\.0/.test(board?.querySelector('.duel-scoreline')?.textContent || ''),
            badMissing,
          };
        })() : null;
        return {
          overflow: document.documentElement.scrollWidth - innerWidth,
          h1: document.querySelectorAll('#content h1').length,
          navCurrentCount: navCurrent.length,
          navMatch,
          expectedSel,
          smallTargets,
          duelCheck,
        };
      }, {mobile, route});
      const where = `saved ${theme} ${width}px #${route}`;
      if (r.overflow > 1) failures.push(`${where}: horizontal overflow ${r.overflow}px`);
      if (r.h1 !== 1) failures.push(`${where}: ${r.h1} h1 elements`);
      if (!r.navMatch) failures.push(`${where}: aria-current="page" mismatch (count=${r.navCurrentCount} expected=${r.expectedSel})`);
      if (r.smallTargets.length) failures.push(`${where}: controls <40px at 390: ${r.smallTargets.slice(0, 6).join(' | ')}`);
      if (r.duelCheck) {
        if (!r.duelCheck.present) failures.push(`${where}: expected .duel-board`);
        if (r.duelCheck.revTeamDir !== 'row-reverse') failures.push(`${where}: .duel-team.reverse must be row-reverse (got ${r.duelCheck.revTeamDir})`);
        if (!mobile && r.duelCheck.revPlayerDir !== 'row-reverse') failures.push(`${where}: .duel-player.reverse must be row-reverse on desktop (got ${r.duelCheck.revPlayerDir})`);
        if (!r.duelCheck.hasEmpty) failures.push(`${where}: expected .duel-empty slot`);
        if (!mobile && (!r.duelCheck.portraitSize || r.duelCheck.portraitSize[0] !== 32 || r.duelCheck.portraitSize[1] !== 32)) failures.push(`${where}: .duel-portrait must be 32x32 (got ${JSON.stringify(r.duelCheck.portraitSize)})`);
        if (!r.duelCheck.hasMissingDisclosure) failures.push(`${where}: expected explicit missing-score disclosure without invented 0.0`);
        if (r.duelCheck.badMissing.length) failures.push(`${where}: missing score used dash instead of "Not supplied": ${r.duelCheck.badMissing.join(', ')}`);
      }
      if (shots && route === 'matchup') await page.screenshot({path: `${shots}/${label}-${theme}-saved-${route}.png`});
    }
    for (const e of new Set(errors)) failures.push(`saved ${theme} ${width}px: ${e}`);
    await context.close();
  }

  assert.deepEqual(failures, [], failures.join('\n'));
  console.log(`PASS route sweep: ${routes.length} sample routes + ${savedRoutes.length} saved-league routes x 1280/390 x dark/light; no overflow, page/console errors, unnamed controls or unlabeled inputs; one h1 each; >=40px tap targets at 390; single matching aria-current="page" across document; explicit "Not supplied" text; Option E duel board verified; lazy .gl-chart-visual mounted on ${chartRoutes} route views, never on home`);
} finally { await browser.close(); await app.close(); }
