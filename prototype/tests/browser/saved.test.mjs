// Saved leagues end to end: two people in two browser profiles against one real server.
import assert from 'node:assert/strict';
import { after, before, describe, test as it } from 'node:test';
import { PASSWORD, held, launch, openPage, startServer, totp, trackResources, visit } from './harness.mjs';

const MANAGER = 'manager@test.example';
const MEMBER = 'member@test.example';
/** The week the saved pages open on. */
const WEEK = 8;
let server, browser, manager, member, league;
/** The member's draft connections, oldest first. */
const sockets = [];

before(async () => {
  [server, browser] = await Promise.all([startServer(), launch()]);
  [manager, member] = await Promise.all([openPage(browser, server.url), openPage(browser, server.url, { init: trackResources })]);
  // Has to be in place before the first page load.
  await member.routeWebSocket(/\/ws\?/, ws => { ws.connectToServer(); sockets.push(ws); });
});
after(async () => { await browser?.close(); await server?.stop(); });

const message = (page, text) => page.locator('#platform-message').filter({ hasText: text }).waitFor();
const go = (page, route) => visit(page, server.url, route);
const get = (page, path) => page.evaluate(p => fetch(p).then(r => r.json()), `/api${path}`);
/** `datetime-local` text, in the browser's time zone. */
const localTime = (page, hours) => page.evaluate(h => {
  const at = new Date(Date.now() + h * 3_600_000);
  return new Date(at - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}, hours);

async function submit(form, values = {}) {
  for (const [name, value] of Object.entries(values)) await form.locator(`[name="${name}"]`).fill(value);
  await form.locator('button:not([type=button])').click();
}
async function register(page, email) {
  await go(page, 'account');
  await submit(page.locator('[data-platform-form=register]'), { email, password: PASSWORD });
  await message(page, 'Registration received');
}
async function login(page, email, code) {
  await submit(page.locator('[data-platform-form=login]'), { email, password: PASSWORD, ...(code && { code }) });
  await page.getByRole('heading', { name: 'Account security' }).waitFor();
}

describe('saved leagues', () => {
  it('registers, waits for verification, then signs in', async () => {
    await Promise.all([register(manager, MANAGER), register(member, MEMBER)]);
    await submit(manager.locator('[data-platform-form=login]'), { email: MANAGER, password: PASSWORD });
    await message(manager, /verif/i);
    server.sql('UPDATE users SET verified=1');
    await Promise.all([login(manager, MANAGER), login(member, MEMBER)]);
  });

  it('turns on an authenticator, which signs everyone out and is then required', async () => {
    await submit(manager.locator('[data-security="mfa/start"]'), { currentPassword: PASSWORD });
    const key = await manager.locator('#mfa-setup code').first().innerText();
    await submit(manager.locator('[data-security="mfa/enable"]'), { currentPassword: PASSWORD, code: totp(key) });
    await manager.locator('[data-platform-form=login]').waitFor();
    await submit(manager.locator('[data-platform-form=login]'), { email: MANAGER, password: PASSWORD });
    await message(manager, /authenticator/i);
    // A code works once, so use the next one.
    await login(manager, MANAGER, totp(key, Date.now() + 30_000));
    await manager.getByText('Authenticator MFA: Enabled').waitFor();
  });

  it('creates a league in the guided setup and joins it by code', async () => {
    await manager.goto(`${server.url}/#setup`);
    const guide = manager.locator('#pb-onboard');
    const next = guide.locator('[data-ob-next]');
    assert.equal(await next.isDisabled(), true, 'nothing chosen yet');
    await guide.getByRole('radio', { name: /Start a new league/ }).click();
    await next.click();
    await guide.locator('[name=ob-name]').fill('Browser <b>League</b>');
    await next.click();
    await guide.getByRole('radio', { name: /\$200/ }).click();
    await next.click();
    await guide.locator('.ob-review').getByText('Browser <b>League</b>').waitFor();
    await next.click();
    await guide.getByText(`Signed in as ${MANAGER}`).waitFor();
    await next.click();
    const code = await guide.locator('.ob-code code').innerText();
    await next.click();
    await guide.waitFor({ state: 'hidden' });

    await go(member, 'leagues');
    await submit(member.locator('[data-platform-form=join-league]'), { code });
    await member.locator('#league-workspace').waitFor();
    league = await member.evaluate(() => localStorage.getItem('pb-selected-league'));
    assert.ok(league);
    await go(manager, 'leagues');
    await manager.locator('#league-workspace').waitFor();
  });

  it('drafts live for both people and catches up after a dropped connection', async () => {
    await Promise.all([go(manager, 'draft'), go(member, 'draft')]);
    await submit(manager.locator('[data-engine-form=draft-start]'), { rounds: '2' });
    await member.locator('.engine-draft-clock').waitFor();
    const pages = { [(await get(manager, '/auth/me')).user.id]: manager, [(await get(member, '/auth/me')).user.id]: member };
    const picks = (page, count) => page.locator('.engine-draft-meta').getByText(`${count}/4 picks`).waitFor();
    for (let n = 0; n < 4; n++) {
      if (n === 2) {
        const opened = sockets.length;
        assert.ok(opened > 0, 'the draft opened a socket');
        await sockets.at(-1).close({ code: 1001 });
        await assert.doesNotReject(async () => {
          for (let i = 0; sockets.length === opened; i++) {
            if (i > 50) throw Error('no new draft socket');
            await member.waitForTimeout(100);
          }
        });
      }
      const { onClock } = await get(manager, `/leagues/${league}/draft-state`);
      const form = pages[onClock.id ?? onClock.owner ?? onClock].locator('[data-engine-form=draft-pick]');
      const select = form.locator('[name=player]');
      await select.selectOption(await select.locator('option').nth(n).getAttribute('value'));
      await form.locator('button').click();
      await Promise.all([picks(manager, n + 1), picks(member, n + 1)]);
    }
    await Promise.all([manager, member].map(p => p.getByText('Draft complete.').waitFor()));
    const rosters = (await get(manager, `/leagues/${league}/workspace?week=${WEEK}`)).members.map(m => m.roster.length);
    assert.deepEqual(rosters, [2, 2]);
  });

  it('sets a week lock and saves a lineup', async () => {
    await go(manager, 'leagues');
    const lock = manager.locator('[data-workspace=week-lock]');
    await submit(lock, { locksAt: await localTime(manager, 24) });
    await lock.waitFor({ state: 'detached' });
    await go(manager, 'team');
    await manager.getByRole('button', { name: 'Quick lineup' }).click();
    const form = manager.locator('[data-native-form=quick-lineup]');
    const filled = await form.locator('select').evaluateAll(all => {
      for (const select of all) if (select.options.length > 1) { select.selectedIndex = 1; return { slot: select.name.slice(5), player: select.value }; }
    });
    await form.locator('button').click();
    await form.waitFor({ state: 'detached' });
    const { lineup } = await get(manager, `/leagues/${league}/workspace?week=${WEEK}`);
    assert.deepEqual(lineup.map(r => ({ slot: r.slot, player: r.player })), [filled]);
  });

  it('claims a free agent, edits the bid, and awards it', async () => {
    await go(member, 'players');
    await member.locator('[data-native-claim]').first().click();
    await submit(member.locator('[data-native-form=claim]'), { bid: '7' });
    await member.locator('[data-native-form=claim]').waitFor({ state: 'detached' });
    await go(member, 'transactions');
    await member.getByText('$7 bid').waitFor();
    await member.locator('[data-native-edit-claim]').click();
    await submit(member.locator('[data-native-form=claim]'), { bid: '9' });
    await member.getByText('$9 bid').waitFor();
    // The other person's bid is private.
    await go(manager, 'transactions');
    assert.equal(await manager.getByText('$9 bid').count(), 0);
    await go(manager, 'leagues');
    await manager.getByRole('button', { name: 'Process pending claims now' }).click();
    await message(manager, /./);
    await member.reload();
    await go(member, 'transactions');
    await member.locator('.saved-data-table').getByText('Waiver add').waitFor();
    assert.equal((await get(member, '/leagues')).find(l => l.id === league).faab, 191);
  });

  it('offers a trade that the other person accepts', async () => {
    const rosters = async () => Object.fromEntries((await get(manager, `/leagues/${league}/workspace?week=${WEEK}`)).members.map(m => [m.label, m.roster]));
    const old = await rosters();
    const { lineup } = await get(manager, `/leagues/${league}/workspace?week=${WEEK}`);
    await go(manager, 'transactions');
    await manager.getByRole('button', { name: 'Propose trade' }).click();
    const form = manager.locator('[data-native-form=trade]');
    const give = await form.locator('[name=give]').evaluateAll((all, starters) => all.map(i => i.value).find(v => !starters.includes(v)), lineup.map(r => r.player));
    const take = await form.locator('[name=take]').first().getAttribute('value');
    await form.locator(`[name=give][value="${give}"]`).check();
    await form.locator(`[name=take][value="${take}"]`).check();
    await form.locator('button').click();
    await submit(manager.locator('[data-native-form=trade-confirm]'));
    await manager.locator('[data-native-trade-action=cancel]').waitFor();
    await member.reload();
    await go(member, 'transactions');
    await member.locator('[data-native-trade-action=accept]').click();
    await submit(member.locator('[data-native-form=trade-action]'));
    await member.locator('.saved-data-table').getByText('Trade', { exact: true }).waitFor();
    const now = await rosters();
    for (const label of Object.keys(old)) assert.notDeepEqual(now[label].toSorted(), old[label].toSorted());
    assert.equal(Object.values(now).filter(r => r.includes(give) && !r.includes(take)).length, 1);
  });

  it('suggests free agents with recorded points only, including a real zero', async () => {
    await go(member, 'players');
    const [free, unscored] = await member.locator('#saved-player-results [data-native-claim]').evaluateAll(all => all.map(b => b.dataset.nativeClaim));
    const [owned] = (await get(member, `/leagues/${league}/workspace?week=${WEEK}`)).roster;
    const season = { year: 2026, status: 'REGULAR', imports: [], matches: [], standings: [], playerScores: { [WEEK]: { [free]: 0, [owned]: 99, [unscored]: null } } };
    await member.route(`**/api/leagues/${league}/season`, r => r.fulfill({ json: season }));
    await member.reload();
    const claims = member.locator('.saved-recommendations [data-native-claim]');
    await claims.first().waitFor();
    assert.deepEqual(await claims.evaluateAll(all => all.map(b => b.dataset.nativeClaim)), [free]);
    await member.unroute(`**/api/leagues/${league}/season`);
  });

  it('shows chat to both people as plain text, and lists notifications', async () => {
    await Promise.all([go(manager, 'leagues'), go(member, 'leagues')]);
    await submit(member.locator('[data-workspace=messages]'), { text: 'Hello <img src=x onerror=alert(1)>' });
    await member.locator('#league-messages').getByText('Hello <img').waitFor();
    await manager.locator('[data-workspace-action=refresh-messages]').click();
    await manager.locator('#league-messages').getByText('Hello <img').waitFor();
    assert.equal(await manager.locator('#league-messages img').count(), 0);
    const panel = manager.locator('details', { has: manager.locator('summary', { hasText: /^Notifications/ }) }).last();
    await panel.locator('summary').click();
    const unread = async () => Number((await panel.locator('summary').innerText()).match(/\d+/)[0]);
    assert.ok(await unread() > 0, 'the accepted trade notified the sender');
    await panel.getByRole('button', { name: 'Mark all read' }).click();
    await manager.locator('summary', { hasText: 'Notifications (0 unread)' }).waitFor();
  });

  it('changes a lineup from the assistant only after confirmation', async () => {
    const roster = async () => (await get(member, `/leagues/${league}/workspace?week=${WEEK}`));
    const start = await roster();
    const [slot, player] = Object.entries(start.slots).flatMap(([s, ok]) =>
      start.roster.filter(id => ok.includes(start.catalog[id])).map(id => [s, id]))[0];
    await member.route('**/api/assistant', route => route.fulfill({ json: {
      answer: 'Start this player.', mode: 'local', actions: [{
        id: 'a1', kind: 'lineup', title: 'Set the lineup', lines: [`${slot}: ${player}`],
        expiresAt: new Date(Date.now() + 600_000).toISOString(),
        request: { method: 'POST', path: `/leagues/${league}/lineup`, body: { week: WEEK, lineup: [{ slot, player }] } },
      }],
    } }));
    await member.locator('#assistant-trigger, [data-action=assistant-trigger]').first().click();
    await member.locator('#assistant-question').fill('Who should I start?');
    await member.locator('#assistant-form button').click();
    await member.locator('[data-assistant-confirm=a1]').waitFor();
    assert.deepEqual((await roster()).lineup, [], 'nothing saved before the click');
    await member.locator('[data-assistant-confirm=a1]').click();
    await member.getByText('Lineup saved.').waitFor();
    assert.deepEqual((await roster()).lineup.map(r => r.player), [player]);
  });

  it('keeps admin tools to admins', async () => {
    await go(member, 'admin');
    await member.getByText('Restricted to the platform owner.').waitFor();
    server.sql("UPDATE users SET role='ADMIN' WHERE email=?", MANAGER);
    await manager.reload();
    await go(manager, 'admin');
    await submit(manager.locator('[data-platform-form=model-config]'), { version: 'browser-1', notes: 'From the browser test' });
    await manager.locator('#content').getByText(/browser-1/).first().waitFor();
  });

  it('keeps nothing behind when saved pages change', async () => {
    const lap = async () => {
      for (const route of ['overview', 'team', 'players', 'matchup', 'standings', 'transactions', 'draft', 'commish', 'leagues', 'account']) await go(member, route);
      await member.waitForFunction(() => __live.sockets.size === 0);
      return held(member);
    };
    await member.keyboard.press('Escape');
    await lap();
    const second = await lap();
    await lap();
    assert.deepEqual(await lap(), second);
  });

  it('raised no script errors', () => {
    assert.deepEqual([...manager.problems, ...member.problems], []);
  });
});

describe('local preview roles', () => {
  it('keeps the new role when the account cannot be read back', async t => {
    const preview = await startServer({ PLAYBOOK_DEV_PREVIEW_AUTH: 'true' });
    t.after(() => preview.stop());
    const page = await openPage(browser, preview.url);
    t.after(() => page.context().close());
    await visit(page, preview.url, 'account');
    let fail = false;
    await page.route('**/api/auth/me', route => {
      if (!fail) return route.continue();
      fail = false;
      return route.fulfill({ status: 500, json: { error: 'Session check failed', code: 'UNAVAILABLE' } });
    });
    await page.click('.op-avatar');
    fail = true;
    const admin = page.locator('.op-menu [data-dev-role=ADMIN]');
    await admin.click();
    await page.locator('.op-menu').getByText('Session check failed').waitFor();
    assert.equal(await admin.getAttribute('aria-pressed'), 'true');
    assert.equal(await admin.isEnabled(), true);
    assert.equal(await page.locator('#admin-link').getAttribute('hidden'), null);
  });
});
