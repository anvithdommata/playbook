// The public sample league: every route at desktop and phone width, table and filter controls, live injury notes.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, describe, test as it } from 'node:test';
import { held, launch, openPage, startServer, trackResources, visit } from './harness.mjs';

const ROUTES = ['overview', 'team', 'players', 'matchup', 'standings', 'transactions', 'draft', 'commish', 'account', 'lab', 'leagues', 'admin'];
let server, browser;
before(async () => { [server, browser] = await Promise.all([startServer(), launch()]); });
after(async () => { await browser?.close(); await server?.stop(); });

/** A page showing the sample league. `replies` maps an API path to its JSON. */
async function open(t, options = {}, replies = {}) {
  const page = await openPage(browser, server.url, options);
  t.after(() => page.context().close());
  await page.addInitScript(() => localStorage.setItem('pb-data-mode', '"sample"'));
  for (const [path, json] of Object.entries(replies)) await page.route(`**/api${path}`, r => r.fulfill({ json }));
  return page;
}
const go = (page, route) => visit(page, server.url, route);
const names = page => page.locator('#content table tbody tr').evaluateAll(rows => rows.filter(r => r.offsetParent).map(r => r.innerText));

describe('sample league', { concurrency: 4 }, () => {
  for (const width of [1440, 390]) {
    it(`shows every route at ${width} px without errors or sideways scrolling`, async t => {
      const page = await open(t, { width });
      for (const route of ROUTES) {
        await go(page, route);
        const seen = await page.evaluate(() => ({
          heading: document.querySelectorAll('#content h1').length,
          overflow: document.documentElement.scrollWidth - innerWidth,
          unnamed: [...document.querySelectorAll('button')].filter(b => b.checkVisibility() && !(b.textContent.trim() || b.ariaLabel || b.title)).length,
        }));
        assert.equal(seen.heading, 1, `${route}: one main heading`);
        assert.ok(seen.overflow <= 0, `${route}: ${seen.overflow}px too wide`);
        assert.equal(seen.unnamed, 0, `${route}: every button has a name`);
      }
      assert.deepEqual(page.problems, []);
    });
  }

  it('filters players from the sheet and removes a filter from its chip', async t => {
    const page = await open(t);
    await go(page, 'players');
    const all = await names(page);
    await page.click('.op-filter-toggle');
    await page.click('.pb-filter-sheet [data-v="QB"]');
    await page.click('[data-fs-show]');
    await page.locator('.pb-filter-sheet').waitFor({ state: 'detached' });
    const quarterbacks = await names(page);
    assert.ok(quarterbacks.length > 0);
    assert.ok(quarterbacks.every(row => /\bQB\b/.test(row)));
    await page.click('#content [data-position="ALL"]');
    await page.click('.op-filter-toggle');
    await page.click('.pb-filter-sheet [data-v="questionable"]');
    await page.click('[data-fs-show]');
    const chip = page.locator('[data-chip="0"]');
    await chip.waitFor();
    assert.notDeepEqual(await names(page), all);
    await chip.click();
    await chip.waitFor({ state: 'detached' });
    assert.deepEqual(await names(page), all);
  });

  it('sorts, filters, pages and hides table columns', async t => {
    const page = await open(t);
    await go(page, 'standings');
    const header = page.locator('#content th button').first();
    await header.click();
    const up = await names(page);
    await header.click();
    assert.notDeepEqual(await names(page), up);
    await go(page, 'players');
    await page.click('.table-tools-toggle > summary');
    await page.selectOption('[aria-label="Rows per page"]', '10');
    const first = await names(page);
    assert.equal(first.length, 10);
    await page.click('[data-next]');
    assert.notDeepEqual(await names(page), first);
    const columns = await page.locator('#content th:visible').count();
    await page.click('.column-options > summary');
    await page.click('[data-visible="1"]');
    assert.equal(await page.locator('#content th:visible').count(), columns - 1);
    await page.click('[data-reset]');
    assert.equal(await page.locator('#content th:visible').count(), columns);
  });

  it('opens a player card and search from the keyboard and returns focus', async t => {
    const page = await open(t);
    await go(page, 'players');
    const opener = page.locator('#content [data-detail]').first();
    await opener.focus();
    await page.keyboard.press('Enter');
    await page.locator('dialog[open] [role=tab]').first().waitFor();
    await page.keyboard.press('Escape');
    await page.locator('dialog[open]').waitFor({ state: 'detached' }).catch(() => {});
    assert.equal(await page.locator('dialog[open]').count(), 0);
    assert.equal(await opener.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Standings');
    await page.keyboard.press('Enter');
    await page.waitForURL(/#standings/);
    assert.deepEqual(page.problems, []);
  });

  it('shows the supplied facts and leaves missing ones missing', async t => {
    const page = await open(t);
    await go(page, 'team');
    const stats = page.locator('.op-stats');
    assert.match(await stats.innerText(), /124\.2/);
    assert.match(await stats.innerText(), /Also not available: .*Win probability \(no win model connected\)/);
    const text = await page.locator('#content').innerText();
    for (const label of [/From your screenshot/i, /Host proj\. \(screenshot\)/i, /Week not stated/i, /Not supplied/i, /Chiefs D\/ST/, /Will Reichard/]) assert.match(text, label);
    assert.doesNotMatch(text, /NaN|undefined/);
  });

  it('swaps two starters, keeps the change after a reload, and can undo it', async t => {
    const page = await open(t);
    await go(page, 'team');
    const slot = page.locator('[name=slot1]');
    const start = await slot.inputValue();
    await page.click('[data-sample=swap][data-slot="1"]');
    const swapped = await slot.inputValue();
    assert.notEqual(swapped, start);
    await page.reload();
    await slot.waitFor({ state: 'attached' });
    assert.equal(await slot.inputValue(), swapped);
    await page.click('[data-sample=swap][data-slot="1"]');
    await page.locator('.op-toast button').first().click();
    await page.waitForFunction(v => document.querySelector('[name=slot1]').value === v, swapped);
  });

  it('plays the opening mark once per tab, and never with reduced motion', async t => {
    const count = () => {
      const { appendChild } = Node.prototype;
      Node.prototype.appendChild = function (node) {
        if (node.className === 'brand-reveal') window.__reveals = (window.__reveals || 0) + 1;
        return appendChild.call(this, node);
      };
    };
    const plays = async page => { await page.locator('#content h1').waitFor(); return page.evaluate(() => window.__reveals || 0); };
    const page = await open(t, { init: count });
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto(server.url);
    assert.equal(await plays(page), 1);
    await page.locator('.brand-reveal').waitFor({ state: 'detached' });
    await page.goto('about:blank');
    await page.goto(server.url);
    assert.equal(await plays(page), 0);
    const calm = await open(t, { init: count });
    await calm.goto(server.url);
    assert.equal(await plays(calm), 0);
  });

  it('shows trending players as text', async t => {
    const page = await open(t, {}, { '/trending*': {
      adds: [{ name: 'Josh <img src=x>', position: 'QB', count: 12345 }], drops: [], provider: 'Sleeper',
      retrievedAt: '2026-10-25T17:00:00Z', note: 'Counts only.',
    } });
    await go(page, 'players');
    await page.getByText('Josh <img src=x>').first().waitFor();
    await page.getByText('12,345').first().waitFor();
  });

  it('warns about starters who are listed out or ruled out during a game', async t => {
    const page = await open(t);
    await go(page, 'team');
    const check = page.locator('.pb-lineup-check');
    const issues = async () => Number((await check.locator('strong').innerText()).match(/\d+/)?.[0] ?? 0);
    const start = await issues();
    const catalog = JSON.parse(await readFile(new URL('../../crates/playbook-core/data/sample-catalog.json', import.meta.url), 'utf8'));
    const shown = await page.locator('#content [data-detail]').evaluateAll(all => all.map(el => el.dataset.detail));
    const told = (await check.innerText());
    const starters = [...new Set(shown)].map(id => catalog.find(p => p.id === id)).filter(p => p && !told.includes(p.name)).slice(0, 2);
    assert.equal(starters.length, 2);
    const [listed, ruledOut] = starters;
    const row = (p, extra) => ({ id: `s-${p.id}`, season: 2026, week: 8, team: p.team, position: p.pos, ...extra });
    await page.route('**/api/football/public', r => r.fulfill({ json: {
      provider: 'ESPN schedule/news; Sleeper PPR stats/projections (unofficial endpoints)', season: 2026, week: 8,
      retrievedAt: '2026-10-25T18:00:00Z',
      games: [{ id: 'g', state: 'in', kickoff: '2026-10-25T17:00:00Z', period: 2, clock: '5:00', teams: [{ team: ruledOut.team }] }],
      identities: starters.map(p => ({ id: p.id, sleeperId: `s-${p.id}`, team: p.team, position: p.pos })),
      actuals: [row(ruledOut, { points: 3, injury: 'Out', updatedAt: '2026-10-25T17:30:00Z' })],
      projections: [row(listed, { injury: 'Out' })],
    } }));
    await page.reload();
    await check.getByText(`${ruledOut.name} is out for this game (live source)`).waitFor();
    await check.getByText(`${listed.name} is listed Out`).waitFor();
    assert.equal(await issues(), start + 2);
    assert.match(await check.getAttribute('class'), /is-bad/);
  });

  it('keeps nothing behind when routes change', async t => {
    const page = await open(t, { init: trackResources });
    const lap = async () => { for (const route of [...ROUTES, 'overview']) await go(page, route); return held(page); };
    await lap();
    const second = await lap();
    await lap(); await lap();
    const fifth = await lap();
    assert.deepEqual(fifth, second);
  });
});
