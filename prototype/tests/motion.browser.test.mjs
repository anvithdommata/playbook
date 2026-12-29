// Runs the real motion bundle in Chrome on a small page. MOTION_SRC can point at another copy of src/.
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { after, before, describe, test as it } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const src = path.resolve(process.env.MOTION_SRC || 'src');
const HOME = `
  <div id="content"><section class="ld-hero"><svg class="ld-routes" style="position:absolute;width:10px;height:10px"></svg>
    <a href="#players" id="link" style="display:block;width:600px;height:400px"><canvas id="playbook-particles" style="width:600px;height:400px"></canvas></a>
    <canvas id="playbook-signal" style="width:600px;height:300px"></canvas>
    <div class="op-hero-copy"><span class="pb-rotator" data-lines='["one","two"]'><span class="pb-rotator-text">one</span></span></div></section>
    <div style="height:1500px"></div><section class="ld-section" style="height:200px">below</section></div>`;
const TABLE = names => `<div id="content"><div class="panel" style="width:300px;height:80px">panel</div>
  <button data-sort="x">sort</button><table><tbody>${names.map(n => `<tr><td><strong>${n}</strong></td></tr>`).join('')}</tbody></table></div>`;

let browser, server, origin;
before(async () => {
  const { outputFiles } = await build({
    entryPoints: [path.join(src, 'motion.ts')], bundle: true, write: false, format: 'esm', target: 'es2022',
    nodePaths: [path.resolve('node_modules')],
    plugins: [{ name: 'fake-charts', setup(b) {
      b.onResolve({ filter: /^\.\/charts$/ }, () => ({ path: '/charts.js', external: true }));
    } }],
  });
  server = http.createServer((req, res) => {
    const script = body => res.writeHead(200, { 'content-type': 'text/javascript' }).end(body);
    if (req.url === '/motion.js') return script(outputFiles[0].text);
    if (req.url.startsWith('/charts.js')) return script('window.chartsLoaded = (window.chartsLoaded || 0) + 1;');
    res.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><html data-motion="on"><body style="margin:0"></body></html>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch({ channel: 'chrome' });
});
after(async () => { await browser?.close(); server?.close(); });

/** A page that counts everything the bundle holds on to and every canvas dot it paints. */
async function open(t, html, motion = 'on') {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(() => {
    const held = { listeners: 0, observers: 0, intervals: 0 };
    window.held = held; window.dots = 0;
    for (const target of [Document.prototype, Window.prototype, HTMLElement.prototype, EventTarget.prototype]) {
      if (!Object.hasOwn(target, 'addEventListener')) continue;
      const { addEventListener: add, removeEventListener: remove } = target;
      const seen = new WeakMap();
      const key = (type, fn) => { if (!fn) return null; if (!seen.has(fn)) seen.set(fn, new Set()); return seen.get(fn); };
      target.addEventListener = function (type, fn, o) { const s = key(type, fn); if (s && this === document && !s.has(type)) { s.add(type); held.listeners++; } return add.call(this, type, fn, o); };
      target.removeEventListener = function (type, fn, o) { const s = key(type, fn); if (s && this === document && s.delete(type)) held.listeners--; return remove.call(this, type, fn, o); };
    }
    for (const name of ['IntersectionObserver', 'ResizeObserver', 'MutationObserver']) {
      const Real = window[name];
      window[name] = class extends Real {
        observe(...a) { if (!this.live) { this.live = true; held.observers++; } super.observe(...a); }
        disconnect() { if (this.live) { this.live = false; held.observers--; } super.disconnect(); }
      };
    }
    const { setInterval: every, clearInterval: stop } = window, running = new Set();
    window.setInterval = (...a) => { const id = every(...a); running.add(id); held.intervals = running.size; return id; };
    window.clearInterval = id => { stop(id); running.delete(id); held.intervals = running.size; };
    // The signal's picture as its draw calls. Reading pixels back would change how Chrome rasterizes text.
    const { clearRect, fillText } = CanvasRenderingContext2D.prototype;
    CanvasRenderingContext2D.prototype.clearRect = function (...a) { this.canvas.glyphs = []; return clearRect.apply(this, a); };
    CanvasRenderingContext2D.prototype.fillText = function (...a) { this.canvas.glyphs.push([a.join(), Number(this.fillStyle.split(',')[3]?.slice(0, -1) ?? 1)]); return fillText.apply(this, a); };
    const fill = CanvasRenderingContext2D.prototype.fillRect;
    CanvasRenderingContext2D.prototype.fillRect = function (...a) { window.dots++; return fill.apply(this, a); };
  });
  await page.goto(origin);
  await page.evaluate(([html, motion]) => {
    document.documentElement.dataset.motion = motion;
    document.body.innerHTML = html;
    window.show = (html, hash) => { if (hash) history.replaceState(null, '', hash); document.body.innerHTML = html; document.dispatchEvent(new Event('gridiron:render')); };
  }, [html, motion]);
  await page.addScriptTag({ type: 'module', url: '/motion.js' });
  await page.waitForFunction(() => document.querySelector('.pb-spot, #playbook-particles') && window.dots >= 0);
  return page;
}
const painting = async page => {
  const a = await page.evaluate(() => window.dots);
  await page.waitForTimeout(250);
  return (await page.evaluate(() => window.dots)) > a;
};
const setMotion = (page, value) => page.evaluate(v => { document.documentElement.dataset.motion = v; }, value);

describe('motion', { concurrency: 4 }, () => {

it('leaving and re-entering home releases everything it started', async t => {
  const page = await open(t, HOME);
  await page.waitForTimeout(100);
  const held = () => page.evaluate(() => ({ ...window.held }));
  const cycle = () => page.evaluate(([home, table]) => { window.show(table, '#players'); window.show(home, '#home'); }, [HOME, TABLE(['A'])]);
  await cycle();
  await page.waitForTimeout(100);
  const first = await held();
  for (let i = 0; i < 5; i++) await cycle();
  await page.waitForTimeout(100);
  assert.deepEqual(await held(), first);
  assert.equal(first.intervals, 1);
  await page.evaluate(table => window.show(table, '#players'), TABLE(['A']));
  assert.equal((await held()).intervals, 0);
  assert.equal(await painting(page), false);
});

it('particles spin only while motion is on and the canvas is on screen', async t => {
  const page = await open(t, HOME);
  assert.equal(await painting(page), true);
  await setMotion(page, 'off');
  await page.waitForTimeout(60);
  assert.equal(await painting(page), false);
  await setMotion(page, 'on');
  await page.waitForTimeout(60);
  assert.equal(await painting(page), true);
  await page.evaluate(() => scrollTo(0, 1500));
  await page.waitForTimeout(150);
  assert.equal(await painting(page), false);
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(150);
  assert.equal(await painting(page), true);
});

it('a drag on the football does not open its link, a click does', async t => {
  const page = await open(t, HOME, 'off');
  await page.mouse.move(100, 100);
  await page.mouse.down();
  await page.mouse.move(200, 160, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(() => location.hash), '');
  await page.mouse.click(300, 200);
  await page.waitForFunction(() => location.hash === '#players', null, { timeout: 2000 });
});

it('the signal reveal settles at once with motion off and replays on request', async t => {
  const page = await open(t, HOME, 'off');
  // The last animated frame can fall just short of the end, which flips a few faint background glyphs.
  const same = expected => page.waitForFunction(e => {
    const now = window.image(), then = window.settled;
    const off = now.filter(([glyph, alpha], i) => glyph !== then[i]?.[0] || Math.abs(alpha - then[i][1]) >= 0.01).length;
    return (now.length === then.length && off <= then.length / 100) === e;
  }, expected, { timeout: 8000 });
  await page.evaluate(() => { window.image = () => document.querySelector('#playbook-signal').glyphs; window.settled = window.image(); });
  await setMotion(page, 'on');
  await same(false);
  await setMotion(page, 'off');
  await page.waitForTimeout(60);
  await same(true);
  await setMotion(page, 'on');
  await same(false);
  await same(true); // The reveal ends on the settled picture by itself.
  await page.evaluate(async () => { // Replay must work after the last frame, not only just before it.
    for (let last; last !== window.image();) { last = window.image(); await new Promise(done => setTimeout(done, 400)); }
  });
  await page.evaluate(() => { const b = document.createElement('button'); b.dataset.replayIntro = ''; document.body.append(b); b.click(); });
  await same(false);
});

it('the headline rotates, and turning motion off puts the first line back', async t => {
  const page = await open(t, HOME);
  const line = () => page.locator('.pb-rotator-text').textContent();
  assert.equal(await line(), 'one');
  await page.waitForFunction(() => document.querySelector('.pb-rotator-text').textContent === 'two', null, { timeout: 7000 });
  await setMotion(page, 'off');
  await page.waitForTimeout(60);
  assert.equal(await line(), 'one');
  assert.equal(await page.evaluate(() => window.held.intervals), 0);
  await setMotion(page, 'on');
  await page.waitForTimeout(60);
  assert.equal(await page.evaluate(() => window.held.intervals), 1);
});

it('a sort plays the captured rows once and old captures expire', async t => {
  const page = await open(t, TABLE(['A', 'B', 'C']));
  await page.waitForTimeout(500);
  const rowsMoving = () => page.evaluate(() => [...document.querySelectorAll('tbody tr')].filter(r => r.getAnimations().length).length);
  const reorder = wait => page.evaluate(async ([html, wait]) => {
    document.querySelector('[data-sort]').click();
    if (wait) await new Promise(done => setTimeout(done, wait));
    window.show(html);
  }, [TABLE(['C', 'B', 'A']), wait]);
  await reorder(0);
  assert.equal(await rowsMoving(), 2, 'A and C trade places, B stays');
  await page.evaluate(html => window.show(html), TABLE(['A', 'B', 'C']));
  assert.equal(await rowsMoving(), 0, 'a capture is used once');
  await reorder(950);
  assert.equal(await rowsMoving(), 0, 'a capture lasts 900 ms');
  await setMotion(page, 'off');
  await reorder(0);
  assert.equal(await rowsMoving(), 0);
});

it('the spotlight follows the pointer and lets go of a removed panel', async t => {
  const page = await open(t, TABLE(['A']));
  const spot = () => page.evaluate(() => document.querySelector('.panel').style.getPropertyValue('--pb-mx'));
  await page.mouse.move(50, 40);
  await page.mouse.move(70, 40);
  await page.waitForTimeout(60);
  assert.equal(await spot(), '70.0px');
  await page.evaluate(html => window.show(html), TABLE(['A']));
  assert.equal(await spot(), '');
  await page.mouse.move(90, 40);
  await page.mouse.move(95, 40);
  await page.waitForTimeout(60);
  assert.equal(await spot(), '95.0px');
  await setMotion(page, 'off');
  await page.mouse.move(30, 40);
  await page.waitForTimeout(60);
  assert.equal(await spot(), '95.0px');
});

it('charts load once, when a chart slot first appears', async t => {
  const page = await open(t, TABLE(['A']));
  assert.equal(await page.evaluate(() => window.chartsLoaded), undefined);
  await page.evaluate(() => { for (let i = 0; i < 3; i++) window.show('<div class="panel" data-bklit-chart></div>'); });
  await page.waitForFunction(() => window.chartsLoaded === 1);
});

});
