// Motion system browser test:
// (a) emulated prefers-reduced-motion: reduce -> html[data-motion="off"] before first paint, 0 animations across routes, filter/sort/swap & real Bklit chart
// (b) localStorage pb-motion="off" -> html[data-motion="off"] before first paint, 0 animations across routes, filter/sort/swap & real Bklit chart; toggle persists + storage-denied fallback
// (c) motion ON -> sliding pill, sort FLIP (actual reordered <tr>), swap FLIP (actual .nfl-roster-row) & real Bklit chart strictly transform/opacity
// (d) honesty -> MutationObserver captures first populated score/projection text (no mount count-up), "Not supplied" static, S1 mid-rollup motion-off settles to final value
// (e) stability -> CLS via PerformanceObserver('layout-shift') < 0.02 across route changes
import assert from 'node:assert/strict';
import { launchBrowser, startApp } from './check-lib-browser.mjs';

async function inspectAnimations(page) {
  return page.evaluate(() => {
    return document.getAnimations().map((a) => {
      const target = a.effect && 'target' in a.effect ? a.effect.target : null;
      const keyframes = a.effect && typeof a.effect.getKeyframes === 'function' ? a.effect.getKeyframes() : [];
      const props = new Set();
      for (const kf of keyframes) {
        for (const k of Object.keys(kf)) {
          if (!['offset', 'computedOffset', 'easing', 'composite'].includes(k)) props.add(k);
        }
      }
      const cls = target ? (typeof target.className === 'string' ? target.className : target.getAttribute?.('class') || '') : '';
      return {
        playState: a.playState,
        tag: target ? target.tagName.toLowerCase() : 'unknown',
        target: target ? `${target.tagName.toLowerCase()}.${cls.slice(0, 40)}` : 'unknown',
        props: [...props],
      };
    });
  });
}

async function mountProbeCharts(page) {
  await page.evaluate(() => {
    const host = document.querySelector('#content');
    document.querySelector('#motion-probe-charts')?.remove();
    const wrap = document.createElement('div');
    wrap.id = 'motion-probe-charts';
    wrap.innerHTML = `
      <div class="bklit-slot" id="probe-line-chart" data-bklit-chart="line"
        data-values='${JSON.stringify([
          { label: 'W1', date: '2026-09-07T00:00:00.000Z', model: 18.2, baseline: 16.5 },
          { label: 'W2', date: '2026-09-14T00:00:00.000Z', model: 22.4, baseline: 19.1 },
          { label: 'W3', date: '2026-09-21T00:00:00.000Z', model: null, baseline: null },
          { label: 'W4', date: '2026-09-28T00:00:00.000Z', model: 24.8, baseline: 21.0 },
        ])}'
        data-labels='${JSON.stringify({ model: 'Playbook', baseline: 'Host', context: 'Probe line' })}'></div>
      <div class="bklit-slot" id="probe-bar-chart" data-bklit-chart="bars"
        data-values='${JSON.stringify([
          { label: 'QB', model: 24.6, baseline: 22.9 },
          { label: 'RB', model: 21.8, baseline: null },
          { label: 'WR', model: null, baseline: null },
        ])}'
        data-labels='${JSON.stringify({ model: 'Playbook', baseline: 'Host', context: 'Probe bars' })}'></div>`;
    host.append(wrap);
    document.dispatchEvent(new Event('gridiron:render'));
  });
  await page.waitForFunction(
    () =>
      !!document.querySelector('#probe-line-chart .gl-chart-visual svg path') &&
      !!document.querySelector('#probe-bar-chart .gl-chart-visual svg rect'),
    null,
    { timeout: 10000 }
  );
}

async function exerciseReducedSession(context, url, label) {
  await context.addInitScript(() => {
    window.__earlyMotionAttr = null;
    const obs = new MutationObserver(() => {
      if (window.__earlyMotionAttr === null && document.documentElement?.dataset?.motion) {
        window.__earlyMotionAttr = document.documentElement.dataset.motion;
      }
    });
    obs.observe(document, { childList: true, subtree: true, attributes: true });
    document.addEventListener('DOMContentLoaded', () => {
      if (window.__earlyMotionAttr === null) {
        window.__earlyMotionAttr = document.documentElement?.dataset?.motion || null;
      }
      obs.disconnect();
    });
  });

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await context.route('**/api/football/public', (r) =>
    r.fulfill({ contentType: 'application/json', body: JSON.stringify({ games: [], identities: [], actuals: [], projections: [] }) })
  );

  for (const route of ['home', 'overview', 'team', 'players', 'matchup', 'standings', 'lab']) {
    await page.goto(`${url}/#${route}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#content')?.textContent.trim().length > 30);
    if (route === 'home') {
      const early = await page.evaluate(() => ({
        early: window.__earlyMotionAttr,
        now: document.documentElement.dataset.motion,
      }));
      assert.equal(early.early, 'off', `${label}: html[data-motion="off"] must be seeded before first paint (got ${early.early})`);
      assert.equal(early.now, 'off', `${label}: html[data-motion] must remain off`);
    }
    const anims = await inspectAnimations(page);
    assert.equal(anims.length, 0, `${label} #${route}: expected 0 animations, got ${JSON.stringify(anims)}`);
  }

  // Exercise sort + position filter on Players
  await page.goto(`${url}/#players`, { waitUntil: 'networkidle' });
  await page.locator('button[data-position="WR"]').click();
  await page.locator('[data-sort="name"]').click();
  let anims = await inspectAnimations(page);
  assert.equal(anims.length, 0, `${label} players filter/sort: expected 0 animations, got ${JSON.stringify(anims)}`);

  // Exercise lineup swap on Team (RB1 <-> RB2 swap with empty bench)
  await page.goto(`${url}/#team`, { waitUntil: 'networkidle' });
  await page.locator('[data-sample="swap"][data-slot="1"]').waitFor();
  await page.locator('[data-sample="swap"][data-slot="1"]').click();
  anims = await inspectAnimations(page);
  assert.equal(anims.length, 0, `${label} team swap: expected 0 animations, got ${JSON.stringify(anims)}`);

  // O5: Mount real [data-bklit-chart] line + bar charts under reduced/off motion: 0 running animations, no animated <path>, no error fallback
  await mountProbeCharts(page);
  const chartCheck = await page.evaluate(async () => {
    const hasError = !!document.querySelector('#motion-probe-charts .gl-chart-error');
    const pathDsBefore = [...document.querySelectorAll('#motion-probe-charts svg path')].map((p) => p.getAttribute('d'));
    const animsImmediate = document.getAnimations().length;
    await new Promise((r) => setTimeout(r, 140));
    const pathDsAfter = [...document.querySelectorAll('#motion-probe-charts svg path')].map((p) => p.getAttribute('d'));
    const animsAfter = document.getAnimations().length;
    const tableText = document.querySelector('#probe-line-chart .gl-chart-data')?.textContent || '';
    return { hasError, pathDsBefore, pathDsAfter, animsImmediate, animsAfter, tableText };
  });
  assert.equal(chartCheck.hasError, false, `${label} chart: must mount .gl-chart-visual without .gl-chart-error`);
  assert.equal(chartCheck.animsImmediate, 0, `${label} chart: expected 0 running animations immediately`);
  assert.equal(chartCheck.animsAfter, 0, `${label} chart: expected 0 running animations after settle`);
  assert.deepEqual(chartCheck.pathDsBefore, chartCheck.pathDsAfter, `${label} chart: <path> geometry must stay static when motion is off`);
  assert.ok(chartCheck.tableText.includes('Not supplied'), `${label} chart: null point must render "Not supplied" in chart table`);

  assert.deepEqual(errors, [], `${label}: page errors ${errors.join('; ')}`);
  return page;
}

const browser = await launchBrowser();
const app = await startApp();
try {
  // (a) Emulated prefers-reduced-motion: reduce
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'reduce' });
    await ctx.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
    });
    await exerciseReducedSession(ctx, app.url, '(a) prefers-reduced-motion:reduce');
    await ctx.close();
  }

  // (b) localStorage pb-motion="off" + user toggle
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference' });
    await ctx.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
      localStorage.setItem('pb-motion', 'off');
    });
    const page = await exerciseReducedSession(ctx, app.url, '(b) localStorage pb-motion=off');
    // Toggle motion ON via account menu UI button, verify persistence & fixed aria-label="Motion", then toggle back OFF
    await page.locator('button.op-avatar').click();
    const toggle = page.locator('.op-menu [data-motion-toggle]').first();
    await toggle.waitFor({ state: 'visible', timeout: 5000 });
    await toggle.click();
    const afterOn = await page.evaluate(() => {
      const btn = document.querySelector('.op-menu [data-motion-toggle]');
      return {
        attr: document.documentElement.dataset.motion,
        stored: localStorage.getItem('pb-motion'),
        label: btn?.getAttribute('aria-label'),
        pressed: btn?.getAttribute('aria-pressed'),
      };
    });
    assert.equal(afterOn.attr, 'on', '(b) toggle should enable data-motion=on');
    assert.equal(afterOn.stored, 'on', '(b) toggle should persist pb-motion=on');
    assert.equal(afterOn.label, 'Motion', '(b) toggle accessible name must stay fixed at "Motion"');
    assert.equal(afterOn.pressed, 'true', '(b) aria-pressed should be true when motion is on');
    await toggle.click();
    const afterOff = await page.evaluate(() => {
      const btn = document.querySelector('.op-menu [data-motion-toggle]');
      return {
        attr: document.documentElement.dataset.motion,
        stored: localStorage.getItem('pb-motion'),
        label: btn?.getAttribute('aria-label'),
        pressed: btn?.getAttribute('aria-pressed'),
        anims: document.getAnimations().length,
      };
    });
    assert.equal(afterOff.attr, 'off', '(b) second toggle should disable data-motion=off');
    assert.equal(afterOff.stored, 'off', '(b) second toggle should persist pb-motion=off');
    assert.equal(afterOff.label, 'Motion', '(b) toggle accessible name must stay fixed at "Motion"');
    assert.equal(afterOff.pressed, 'false', '(b) aria-pressed should be false when motion is off');
    assert.equal(afterOff.anims, 0, '(b) toggling off must cancel running animations');

    // S3: storage-denied fallback retains in-memory preference across toggles
    const storageDenied = await page.evaluate(() => {
      const origSet = Storage.prototype.setItem;
      Storage.prototype.setItem = () => { throw new DOMException('QuotaExceededError'); };
      try {
        const btn = document.querySelector('.op-menu [data-motion-toggle]');
        btn.click(); // off -> on
        const onAttr = document.documentElement.dataset.motion;
        btn.click(); // on -> off
        const offAttr = document.documentElement.dataset.motion;
        return { onAttr, offAttr };
      } finally {
        Storage.prototype.setItem = origSet;
      }
    });
    assert.equal(storageDenied.onAttr, 'on', '(b) S3: motion toggle ON must work when localStorage.setItem throws');
    assert.equal(storageDenied.offAttr, 'off', '(b) S3: motion toggle OFF must work when localStorage.setItem throws');
    await ctx.close();
  }

  // (c) Motion ON: sliding pill & FLIP create animations using ONLY transform/opacity
  // (d) No count-up on first mount
  // (e) CLS < 0.02 across route changes
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: 'no-preference' });
    await ctx.addInitScript(() => {
      localStorage.setItem('pb-data-mode', JSON.stringify('sample'));
      localStorage.setItem('pb-motion', 'on');
      sessionStorage.setItem('playbook-opening-reveal', 'seen');
      window.__clsTotal = 0;
      window.__seenHistory = { playersModelPoints: [], matchupHomeScore: [], matchupAwayScore: [], frozen: false };
      const recordObs = () => {
        if (window.__seenHistory.frozen) return;
        const hash = location.hash || '';
        if (hash === '#players') {
          const cells = [...document.querySelectorAll('#content .model-points')].slice(0, 5).map((el) => el.textContent.trim()).filter(Boolean);
          if (cells.length >= 3) {
            const key = cells.join('|');
            const arr = window.__seenHistory.playersModelPoints;
            if (!arr.length || arr[arr.length - 1].join('|') !== key) arr.push(cells);
          }
        }
        if (hash === '#matchup') {
          const h = document.querySelector('#content .nfl-match-team.home .nfl-score')?.textContent?.trim();
          if (h && h !== 'Not supplied') {
            const arr = window.__seenHistory.matchupHomeScore;
            if (!arr.length || arr[arr.length - 1] !== h) arr.push(h);
          }
          const a = document.querySelector('#content .nfl-match-team.away .nfl-score')?.textContent?.trim();
          if (a) {
            const arr = window.__seenHistory.matchupAwayScore;
            if (!arr.length || arr[arr.length - 1] !== a) arr.push(a);
          }
        }
      };
      const firstObs = new MutationObserver(recordObs);
      firstObs.observe(document, { childList: true, subtree: true, characterData: true });
      if (typeof PerformanceObserver !== 'undefined') {
        try {
          const po = new PerformanceObserver((list) => {
            for (const entry of list.getEntries()) {
              if (!entry.hadRecentInput) window.__clsTotal += entry.value;
            }
          });
          po.observe({ type: 'layout-shift', buffered: true });
        } catch {}
      }
    });
    await ctx.route('**/api/football/public', async (route) => {
      const time = new Date().toISOString();
      await route.fulfill({
        json: {
          provider: 'ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)',
          season: 2026,
          week: 8,
          retrievedAt: time,
          identities: [],
          actuals: [],
          projections: [],
          games: [],
        },
      });
    });

    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));

    // (d) + S6: Check EVERY observed value through settlement on first mount (reject initial or post-population count-ups)
    await page.goto(`${app.url}/#players`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(450);
    const { ptsHistory, settledPts } = await page.evaluate(() => ({
      ptsHistory: window.__seenHistory.playersModelPoints || [],
      settledPts: [...document.querySelectorAll('#content .model-points')].slice(0, 5).map((el) => el.textContent.trim()),
    }));
    assert.ok(ptsHistory.length >= 1, '(d) S6: MutationObserver expected player projection cells');
    for (const snap of ptsHistory) {
      assert.deepEqual(snap, settledPts, `(d) S6: every observed projection snapshot on mount must equal final value (saw ${JSON.stringify(ptsHistory)} vs ${JSON.stringify(settledPts)})`);
    }

    // (d) + S6: Live matchup: supplied screenshot score equals final value across every observed mutation through settlement, "Not supplied" stays static
    await page.goto(`${app.url}/?demo=live#matchup`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => document.querySelector('#content .nfl-score')?.textContent.trim() === '124.2');
    await page.waitForTimeout(450);
    const matchupCheck = await page.evaluate(() => {
      window.__seenHistory.frozen = true;
      return {
        homeHistory: window.__seenHistory.matchupHomeScore,
        awayHistory: window.__seenHistory.matchupAwayScore,
        home: document.querySelector('#content .nfl-match-team.home .nfl-score')?.textContent.trim(),
        away: document.querySelector('#content .nfl-match-team.away .nfl-score')?.textContent.trim(),
      };
    });
    assert.ok(matchupCheck.homeHistory.length >= 1, '(d) S6: expected observed supplied home score');
    assert.deepEqual(matchupCheck.homeHistory, ['124.2'], `(d) S6: every observed supplied score through settlement must stay 124.2 (saw ${JSON.stringify(matchupCheck.homeHistory)})`);
    assert.deepEqual(matchupCheck.awayHistory, ['Not supplied'], `(d) S6: every observed missing score must stay "Not supplied" (saw ${JSON.stringify(matchupCheck.awayHistory)})`);
    assert.equal(matchupCheck.home, '124.2', '(d) settled home score must stay 124.2');
    assert.equal(matchupCheck.away, 'Not supplied', '(d) settled away score must stay "Not supplied"');

    // S1: Disabling motion mid-flight during a numeric roll-up must settle to the authoritative final value (NOT revert to old score)
    await page.locator('button.op-avatar').click();
    await page.locator('.op-menu [data-motion-toggle]').waitFor({ state: 'visible', timeout: 5000 });
    const s1Result = await page.evaluate(async () => {
      const el = document.querySelector('#content .nfl-match-team.home .nfl-score');
      el.textContent = '130.7';
      document.dispatchEvent(new Event('gridiron:render'));
      // Wait a couple frames so animate(124.2, 130.7) is in-flight
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const midText = el.textContent.trim();
      // Disable motion mid-flight via the UI toggle in the account menu
      document.querySelector('.op-menu [data-motion-toggle]').click();
      const immediateAfterOff = el.textContent.trim();
      const hasFlashAfterOff = el.classList.contains('pb-flash-up') || el.classList.contains('pb-flash-down');
      const animsAfterOff = document.getAnimations().length;
      await new Promise((r) => setTimeout(r, 450));
      const settledAfterOff = el.textContent.trim();
      // Restore motion ON for subsequent (c) checks
      document.querySelector('.op-menu [data-motion-toggle]').click();
      return { midText, immediateAfterOff, hasFlashAfterOff, animsAfterOff, settledAfterOff };
    });
    await page.keyboard.press('Escape');
    assert.equal(s1Result.immediateAfterOff, '130.7', `S1: disabling motion mid-rollup must settle immediately to final 130.7 (mid=${s1Result.midText}, got ${s1Result.immediateAfterOff})`);
    assert.equal(s1Result.settledAfterOff, '130.7', `S1: score must remain 130.7 after settle (got ${s1Result.settledAfterOff})`);
    assert.equal(s1Result.hasFlashAfterOff, false, 'S1: transient flash class must be cleared on motion-off');
    assert.equal(s1Result.animsAfterOff, 0, 'S1: 0 running animations after motion-off');

    // (c) Sliding segmented pill + table FLIP animations on #players
    await page.goto(`${app.url}/#players`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(350);

    // Click position filter tab to trigger sliding pill + row FLIP
    const pillAnims = await page.evaluate(async () => {
      document.querySelector('button[data-position="WR"]').click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return document.getAnimations().map((a) => {
        const kfs = a.effect?.getKeyframes?.() || [];
        const props = [...new Set(kfs.flatMap((kf) => Object.keys(kf).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k))))];
        return {
          target: a.effect?.target ? `${a.effect.target.tagName.toLowerCase()}.${a.effect.target.className}` : '',
          props,
        };
      });
    });
    assert.ok(pillAnims.length > 0, '(c) expected active animations during segmented pill click');
    assert.ok(
      pillAnims.some((a) => a.target.includes('pb-slide-pill')),
      `(c) expected sliding pill animation, got ${JSON.stringify(pillAnims)}`
    );
    for (const a of pillAnims) {
      for (const p of a.props) {
        assert.ok(p === 'transform' || p === 'opacity', `(c) non-compositor property "${p}" animated on ${a.target}`);
      }
    }

    await page.waitForTimeout(350);
    // S7: Reset to ALL and trigger table sort FLIP: verify rows actually reordered AND actual <tr> rows have transform keyframes
    await page.locator('button[data-position="ALL"]').click();
    await page.waitForTimeout(350);
    const sortCheck = await page.evaluate(async () => {
      const keys = () =>
        [...document.querySelectorAll('#content table tbody tr')].map(
          (tr) => tr.querySelector('[data-detail]')?.dataset.detail || tr.textContent.trim().slice(0, 32)
        );
      const before = keys();
      document.querySelector('[data-sort="name"]').click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const after = keys();
      const anims = document.getAnimations().map((a) => {
        const kfs = a.effect?.getKeyframes?.() || [];
        const props = [...new Set(kfs.flatMap((kf) => Object.keys(kf).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k))))];
        const t = a.effect?.target;
        return {
          tag: t ? t.tagName.toLowerCase() : '',
          target: t ? `${t.tagName.toLowerCase()}.${typeof t.className === 'string' ? t.className : ''}` : '',
          props,
        };
      });
      return { before, after, anims };
    });
    assert.notDeepEqual(sortCheck.after, sortCheck.before, '(c) S7: table sort must actually reorder row identities');
    assert.ok(sortCheck.anims.length > 0, '(c) expected FLIP animations during table sort');
    assert.ok(
      sortCheck.anims.some((a) => a.tag === 'tr' && a.props.includes('transform')),
      `(c) S7: expected transform FLIP keyframes on actual reordered <tr> rows, got ${JSON.stringify(sortCheck.anims)}`
    );
    for (const a of sortCheck.anims) {
      for (const p of a.props) {
        assert.ok(p === 'transform' || p === 'opacity', `(c) non-compositor property "${p}" animated on ${a.target} during sort FLIP`);
      }
    }

    // (c) + S7: Lineup swap FLIP + magnet-land on #team: verify starter identities changed AND actual .nfl-roster-row has transform keyframes
    await page.goto(`${app.url}/#team`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(350);
    const swapCheck = await page.evaluate(async () => {
      const keys = () =>
        [...document.querySelectorAll('#content .nfl-lineup-form .nfl-roster-row')].map(
          (row) => row.querySelector('[data-detail]')?.dataset.detail || row.textContent.trim().slice(0, 32)
        );
      const before = keys();
      document.querySelector('[data-sample="swap"][data-slot="1"]').click();
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const after = keys();
      const anims = document.getAnimations().map((a) => {
        const kfs = a.effect?.getKeyframes?.() || [];
        const props = [...new Set(kfs.flatMap((kf) => Object.keys(kf).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k))))];
        const t = a.effect?.target;
        return {
          tag: t ? t.tagName.toLowerCase() : '',
          target: t ? `${t.tagName.toLowerCase()}.${typeof t.className === 'string' ? t.className : ''}` : '',
          props,
        };
      });
      return { before, after, anims };
    });
    assert.notDeepEqual(swapCheck.after, swapCheck.before, '(c) S7: lineup swap must actually change starter roster identities');
    assert.ok(swapCheck.anims.length > 0, '(c) expected FLIP / magnet-land animations during lineup swap');
    assert.ok(
      swapCheck.anims.some((a) => a.target.includes('nfl-roster-row') && a.props.includes('transform')),
      `(c) S7: expected transform FLIP keyframes on actual .nfl-roster-row, got ${JSON.stringify(swapCheck.anims)}`
    );
    for (const a of swapCheck.anims) {
      for (const p of a.props) {
        assert.ok(p === 'transform' || p === 'opacity', `(c) non-compositor property "${p}" animated on ${a.target} during lineup swap`);
      }
    }

    // O5: Mount real [data-bklit-chart] (line + bars with null point) under motion ON: assert only transform/opacity in Web Animations & no error fallback
    await mountProbeCharts(page);
    const chartOnAnims = await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const hasError = !!document.querySelector('#motion-probe-charts .gl-chart-error');
      const tableText = document.querySelector('#probe-bar-chart .gl-chart-data')?.textContent || '';
      const anims = document.getAnimations().map((a) => {
        const kfs = a.effect?.getKeyframes?.() || [];
        const props = [...new Set(kfs.flatMap((kf) => Object.keys(kf).filter((k) => !['offset', 'computedOffset', 'easing', 'composite'].includes(k))))];
        const t = a.effect?.target;
        const cls = t ? (typeof t.className === 'string' ? t.className : t.getAttribute?.('class') || '') : '';
        return { target: t ? `${t.tagName.toLowerCase()}.${cls}` : '', props };
      });
      return { hasError, tableText, anims };
    });
    assert.equal(chartOnAnims.hasError, false, '(c) O5: Bklit charts must mount cleanly with motion ON');
    assert.ok(chartOnAnims.tableText.includes('Not supplied'), '(c) O4/O5: null bar point must render "Not supplied" in table');
    for (const a of chartOnAnims.anims) {
      for (const p of a.props) {
        assert.ok(p === 'transform' || p === 'opacity', `(c) O5: non-compositor property "${p}" animated on ${a.target} in chart`);
      }
    }

    // (e) Navigate several routes via real nav clicks + hashchange and measure CLS < 0.02
    await page.goto(`${app.url}/#overview`, { waitUntil: 'networkidle' });
    await page.waitForTimeout(300);
    await page.evaluate(() => { window.__clsTotal = 0; });
    for (const route of ['team', 'players', 'matchup', 'lab', 'overview']) {
      await page.locator(`#navigation a[data-nav="${route}"]`).click();
      await page.waitForFunction((r) => document.documentElement.dataset.page === r, route);
      await page.waitForTimeout(350);
    }
    // Also check League dropdown -> Standings
    await page.locator('#navigation [data-taskbar-group="league"] > summary').click();
    await page.locator('#navigation [data-taskbar-group="league"] a[href="#standings"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.page === 'standings');
    await page.waitForTimeout(350);
    const cls = await page.evaluate(() => Number(window.__clsTotal || 0));
    assert.ok(cls < 0.02, `(e) CLS across route changes must be < 0.02, got ${cls.toFixed(4)}`);
    assert.deepEqual(errors, [], `(c/d/e): page errors ${errors.join('; ')}`);

    console.log(
      `PASS motion browser check: (a) prefers-reduced-motion:reduce -> data-motion=off before paint + 0 animations + static Bklit charts; (b) pb-motion=off + UI toggle + storage-denied fallback -> data-motion=off before paint + 0 animations + fixed aria-label="Motion"; (c) sliding pill (${pillAnims.length}), sort FLIP (${sortCheck.anims.length} on reordered <tr>), swap FLIP (${swapCheck.anims.length} on .nfl-roster-row), Bklit charts all transform/opacity only; (d) MutationObserver mount honesty, static "Not supplied", & S1 mid-rollup motion-off -> 130.7; (e) CLS=${cls.toFixed(4)} (< 0.02)`
    );
    await ctx.close();
  }
} finally {
  await browser.close();
  await app.close();
}
