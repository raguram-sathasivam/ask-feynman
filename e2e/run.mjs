// End-to-end test: Chromium + the extension (dist-test build) + the production
// launcher + the containerised Go backend built with the mock upstream
// (network_mode: none, fake key). Nothing touches the real Chrome profile,
// ~/.ask-feynman, the real native-host registration, or OpenRouter.
//
//   cd e2e && npm install && node run.mjs
//
// Env: AF_E2E_CHROMIUM=/path/to/chromium (defaults to Playwright's cache),
//      AF_E2E_HEADED=1 to watch, AF_KEEP=1 to keep the temp dir and container.

import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'e2e', '.out');
const EXT = join(ROOT, 'extension', 'dist-test');
const EXT_ID = readFileSync(join(ROOT, 'extension', 'extension-id.txt'), 'utf8').trim();
const CONTAINER = 'ask-feynman-e2e';
const PROJECT = 'ask-feynman-e2e';
const TMP = mkdtempSync(join(tmpdir(), 'af-e2e-'));
const results = [];

function sh(cmd, args, opts = {}) {
  return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}
const docker = sh('/bin/sh', ['-c', 'command -v docker']).trim();
const composeEnv = { ...process.env, AF_TEST_DIR: TMP, AF_TEST_CONTAINER: CONTAINER, AF_FAKE_OPENROUTER_KEY: 'sk-or-v1-FAKE-E2E-KEY', AF_FAKE_JEV_KEY: 'sk-or-v1-FAKE-E2E-JEV-KEY' };
const compose = (...a) => sh(docker, ['compose', '-p', PROJECT, '--env-file', '/dev/null', '-f', join(ROOT, 'compose.test.yaml'), ...a], { env: composeEnv });

function findChromium() {
  if (process.env.AF_E2E_CHROMIUM) return process.env.AF_E2E_CHROMIUM;
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  for (const d of readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
    const app = join(cache, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
    if (existsSync(app)) return app;
  }
  return undefined;
}

async function step(name, fn) {
  const t = Date.now();
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name} (${Date.now() - t} ms)`);
  } catch (e) {
    results.push({ name, ok: false, err: e });
    console.log(`  ✗ ${name}\n      ${String(e?.stack ?? e).split('\n').slice(0, 6).join('\n      ')}`);
  }
}

const allCalls = () => {
  const f = join(TMP, 'mocklog', 'calls.jsonl');
  return existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};
// Explanation calls (the paid ones) and page-check calls, kept apart.
const mockCalls = () => allCalls().filter((c) => c.kind === 'explain');
const decisions = () => allCalls().filter((c) => c.kind === 'decision');

// ---------- setup ----------
console.log('setup');
mkdirSync(OUT, { recursive: true });
mkdirSync(join(TMP, 'mocklog'), { recursive: true, mode: 0o777 });
spawnSync('chmod', ['777', join(TMP, 'mocklog')]);
sh('node', [join(ROOT, 'extension', 'scripts', 'build.mjs'), '--test']);
sh('node', [join(ROOT, 'extension', 'scripts', 'build-fixture.mjs')], { cwd: join(ROOT, 'extension') });
compose('up', '-d', '--build', '--wait');
console.log(`  container ${CONTAINER} up (network_mode: none)`);

// Production launcher, built for this Mac, configured for the test container.
const AF_HOME = join(TMP, 'af-home');
mkdirSync(join(AF_HOME, 'bin'), { recursive: true });
mkdirSync(join(AF_HOME, 'docker-config'), { recursive: true });
writeFileSync(join(AF_HOME, 'docker-config', 'config.json'), '{}');
const launcher = join(AF_HOME, 'bin', 'ask-feynman-host');
sh('go', ['build', '-o', launcher, './cmd/ask-feynman-host'], { cwd: join(ROOT, 'backend'), env: { ...process.env, CGO_ENABLED: '0' } });
const dockerHost = sh(docker, ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).trim();
writeFileSync(join(AF_HOME, 'bin', 'launcher.json'), JSON.stringify({
  docker, docker_host: dockerHost, docker_config: join(AF_HOME, 'docker-config'), container: CONTAINER, home: homedir(), project_dir: ROOT,
}));

// Native host manifest inside the throwaway profile only.
const profile = join(TMP, 'profile');
mkdirSync(join(profile, 'NativeMessagingHosts'), { recursive: true });
writeFileSync(join(profile, 'NativeMessagingHosts', 'com.askfeynman.host.json'), JSON.stringify({
  name: 'com.askfeynman.host', description: 'e2e', path: launcher, type: 'stdio', allowed_origins: [`chrome-extension://${EXT_ID}/`],
}));

// Fixture server.
const types = { '.html': 'text/html', '.css': 'text/css', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf' };
const server = createServer((req, res) => {
  const p = join(ROOT, 'fixtures', decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/$/, '/index.html'));
  if (!p.startsWith(join(ROOT, 'fixtures')) || !existsSync(p)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': types[extname(p)] ?? 'application/octet-stream' }).end(readFileSync(p));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const FIXTURE = `http://127.0.0.1:${server.address().port}/index.html`;

const executablePath = findChromium();
const context = await chromium.launchPersistentContext(profile, {
  executablePath,
  headless: !process.env.AF_E2E_HEADED,
  viewport: { width: 1100, height: 800 },
  deviceScaleFactor: 2,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
const external = [];
context.on('request', (r) => {
  const u = r.url();
  if (!u.startsWith(FIXTURE.slice(0, FIXTURE.lastIndexOf('/'))) && !u.startsWith('chrome-extension://') && !u.startsWith('data:')) external.push(u);
});
let [sw] = context.serviceWorkers();
sw ??= await context.waitForEvent('serviceworker');
const page = context.pages()[0] ?? (await context.newPage());

await page.goto(FIXTURE);
await page.waitForFunction(() => document.querySelector('.katex'));
const tabId = await sw.evaluate(async (url) => (await chrome.tabs.query({ url }))[0].id, FIXTURE);

const swCall = (fn, ...args) => sw.evaluate(fn, ...args);
const state = () => swCall(async (id) => (await chrome.storage.session.get(`tab:${id}`))[`tab:${id}`] ?? null, tabId);
let lastSeen = null;
async function settled(timeout = 20000) {
  const t = Date.now();
  for (;;) {
    const s = await state();
    if (s && s.status !== 'pending' && s.requestId !== lastSeen) {
      lastSeen = s.requestId;
      return s;
    }
    if (Date.now() - t > timeout) throw new Error('timeout waiting for answer; last state ' + JSON.stringify(s)?.slice(0, 300));
    await new Promise((r) => setTimeout(r, 100));
  }
}
const explainSelection = (frameId = 0) =>
  swCall(async ([id, f]) => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: id, frameIds: [f] }, func: () => String(getSelection()) });
    await globalThis.__askFeynmanTest.explainText(id, f, r.result);
  }, [tabId, frameId]);
async function selectIn(selector, needle) {
  await page.evaluate(([sel, n]) => {
    const root = document.querySelector(sel);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let t = w.nextNode(); t; t = w.nextNode()) {
      const i = t.data.indexOf(n);
      if (i >= 0) {
        const r = document.createRange();
        r.setStart(t, i);
        r.setEnd(t, i + n.length);
        getSelection().removeAllRanges();
        getSelection().addRange(r);
        return;
      }
    }
    throw new Error('not found ' + n);
  }, [selector, needle]);
}

// ---------- tests ----------
console.log('tests');

await step('stable extension ID from the manifest key', async () => {
  assert.equal(new URL(sw.url()).host, EXT_ID);
});

await step('prose: exact sentence + bounded context reach the backend once', async () => {
  const before = mockCalls().length;
  const checksBefore = decisions().length;
  const sentence = 'Between week 6 and week 9 the cumulative total stayed flat, so the chart shows no net increase over that stretch.';
  await selectIn('#prose', sentence);
  await explainSelection();
  const s = await settled();
  assert.equal(s.status, 'done', JSON.stringify(s.error));
  assert.equal(s.selection.text.target, sentence);
  assert.equal(s.selection.text.before, 'Sign-ups climbed steadily through March.');
  assert.equal(s.selection.text.after, 'Growth resumed after the referral launch.');
  assert.match(s.answer, /\[mock\] target=/);
  const calls = mockCalls().slice(before);
  assert.equal(calls.length, 1, 'exactly one upstream call');
  assert.equal(calls[0].target, sentence);
  assert.equal(calls[0].model, 'test-vendor/configured-model', 'the model set in compose.test.yaml');
  // The page check ran once first, on the page's measurements and opening text.
  const checks = decisions().slice(checksBefore);
  assert.equal(checks.length, 1);
  assert.ok(checks[0].auth_ok, 'page check uses its own key');
  assert.equal(checks[0].page_title, 'Ask Feynman fixture');
  assert.equal(checks[0].page_url, FIXTURE);
  assert.ok(checks[0].excerpt.startsWith('# How sign-ups grew'), checks[0].excerpt.slice(0, 60));
  assert.ok(checks[0].excerpt.length <= 1500);
  assert.ok(checks[0].signals.words > 50 && checks[0].signals.code_blocks >= 1, JSON.stringify(checks[0].signals));
  assert.deepEqual(s.gate, { kind: 'article', probability: 0.95, by: 'model' });
  assert.ok(calls[0].auth_ok && calls[0].system_ok);
  // Page context: where the reader is and what they read around the paragraph.
  assert.equal(calls[0].page_title, 'Ask Feynman fixture');
  assert.equal(calls[0].page_url, FIXTURE);
  assert.equal(calls[0].trail, 'How sign-ups grew > Prose');
  assert.equal(calls[0].earlier, '# How sign-ups grew\n\n## Prose');
  assert.ok(calls[0].later.startsWith('## Code\n\ndef cumulative(daily):\n    total = 0'), calls[0].later.slice(0, 80));
  assert.ok(!calls[0].earlier.includes(sentence) && !calls[0].later.includes(sentence), 'the selected paragraph is not repeated as page context');
  assert.ok(calls[0].later.length <= 2000 && calls[0].earlier.length <= 6000);
  assert.match(s.answer, /## Reading on/);
});

await step('code: indentation and line breaks preserved', async () => {
  await selectIn('#code', '    for n in daily:\n        total += n');
  await explainSelection();
  const s = await settled();
  assert.equal(s.selection.text.format, 'code');
  assert.equal(s.selection.text.language, 'python');
  assert.equal(s.selection.text.target, '    for n in daily:\n        total += n');
  assert.equal(mockCalls().at(-1).target, '    for n in daily:\n        total += n');
});

await step('math: KaTeX term is target, enclosing TeX is context, no duplicate text', async () => {
  await page.evaluate(() => {
    const html = document.querySelector('#katex-p .katex-html');
    const w = document.createTreeWalker(html, NodeFilter.SHOW_TEXT);
    let last;
    for (let t = w.nextNode(); t; t = w.nextNode()) if (t.data === 'a') last = t;
    const r = document.createRange();
    r.setStart(last, 0);
    r.setEnd(last, 1);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  });
  await explainSelection();
  const s = await settled();
  assert.equal(s.selection.text.format, 'math');
  assert.equal(s.selection.text.target, 'a');
  assert.equal(s.selection.text.notation, 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}');
  // whole paragraph incl. MathML: TeX once, no visual duplicate
  await page.evaluate(() => {
    const p = document.getElementById('mathml-p');
    const r = document.createRange();
    r.selectNodeContents(p);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  });
  await explainSelection();
  const s2 = await settled();
  assert.equal(s2.selection.text.target, 'In MathML the growth rate is $\\frac{dN}{dt} = 0$ on the plateau.');
});

await step('embedded frame: selection inside an iframe', async () => {
  const frameId = await swCall(async (id) => {
    const res = await chrome.scripting.executeScript({ target: { tabId: id, allFrames: true }, func: () => location.href });
    return res.find((r) => r.result === 'about:srcdoc').frameId;
  }, tabId);
  const f = page.frames().find((fr) => fr.url() === 'about:srcdoc');
  await f.evaluate(() => {
    const r = document.createRange();
    r.selectNodeContents(document.getElementById('inner'));
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  });
  await explainSelection(frameId);
  const s = await settled();
  assert.equal(s.selection.text.target, 'retention is the share of users still active after 30 days');
});

await step('duplicate trigger events produce one request', async () => {
  await selectIn('#prose', 'Growth resumed after the referral launch.');
  const before = mockCalls().length;
  await Promise.all([explainSelection(), explainSelection(), explainSelection()]);
  await settled();
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(mockCalls().length - before, 1);
});

await step('cancel stops a slow request and its late answer never appears', async () => {
  await page.evaluate(() => { document.getElementById('prose').insertAdjacentHTML('afterend', '<p id="slow">MOCK_SLOW sentence for cancellation.</p>'); });
  await selectIn('#slow', 'MOCK_SLOW sentence for cancellation.');
  await explainSelection();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal((await state()).status, 'pending');
  await swCall((id) => globalThis.__askFeynmanTest.controller.cancel(id), tabId);
  assert.equal((await state()).status, 'cancelled');
  await new Promise((r) => setTimeout(r, 800));
  assert.equal((await state()).status, 'cancelled');
});

await step('stale response never appears under a newer selection', async () => {
  await selectIn('#slow', 'MOCK_SLOW sentence for cancellation.');
  await explainSelection();
  await new Promise((r) => setTimeout(r, 300));
  await selectIn('#prose', 'Sign-ups climbed steadily through March.');
  await explainSelection();
  const s = await settled();
  assert.equal(s.selection.text.target, 'Sign-ups climbed steadily through March.');
  assert.match(s.answer, /Sign-ups climbed steadily/);
});

async function chartRects() {
  return page.evaluate(() => {
    document.getElementById('chart').scrollIntoView({ block: 'center' });
    const r = (id) => { const b = document.getElementById(id).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; };
    return { chart: r('chart'), legend: r('legend'), marker: r('marker') };
  });
}

async function startRegionAndWait() {
  await swCall(async (id) => globalThis.__askFeynmanTest.startRegion(await chrome.tabs.get(id)), tabId);
  for (let i = 0; i < 100; i++) {
    const f = page.frames().find((fr) => fr.url().startsWith(`chrome-extension://${EXT_ID}/overlay.html`));
    if (f && (await f.$('#stage.frozen').catch(() => null))) return f;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('overlay never froze');
}

// Device px per CSS px of the actual capture (headless may differ from the emulated DPR).
async function captureScale() {
  return swCall(async (id) => {
    const tab = await chrome.tabs.get(id);
    const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const bin = atob(url.split(',')[1].slice(0, 64));
    const h = ((bin.charCodeAt(20) << 24) | (bin.charCodeAt(21) << 16) | (bin.charCodeAt(22) << 8) | bin.charCodeAt(23)) >>> 0;
    const [{ result: inner }] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => innerHeight });
    return h / inner;
  }, tabId);
}

// Opens the side panel page in a separate, unfocused window so the reading tab
// stays the active tab, as it does with Chrome's real side panel.
async function openPanelView(width, height, scheme = 'light', tab = tabId) {
  const url = `chrome-extension://${EXT_ID}/sidepanel.html?tab=${tab}`;
  const [p] = await Promise.all([
    context.waitForEvent('page', (pg) => pg.url().startsWith(url)),
    swCall((u) => chrome.windows.create({ url: u, type: 'popup', focused: false, width: 400, height: 800 }), url),
  ]);
  await p.setViewportSize({ width, height });
  await p.emulateMedia({ colorScheme: scheme });
  await p.waitForLoadState();
  return p;
}

async function drag(x0, y0, x1, y1, shift = false) {
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  await page.mouse.move((x0 + x1) / 2, (y0 + y1) / 2, { steps: 4 });
  await page.mouse.move(x1, y1, { steps: 4 });
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
}

await step('region: target + context crops, marker outside never leaves the browser, crop size matches capture scale', async () => {
  const before = mockCalls().length;
  const { chart, legend } = await chartRects();
  await startRegionAndWait();
  // Context: shift-drag around the legend.
  await drag(legend.x - 4, legend.y - 4, legend.x + 300, legend.y + legend.h + 4, true);
  await new Promise((r) => setTimeout(r, 300));
  // Target: the flat stretch between weeks 6 and 9 (marker is to the right of the chart).
  await drag(chart.x + 240, chart.y + 80, chart.x + 370, chart.y + 135);
  const s = await settled();
  assert.equal(s.status, 'done', JSON.stringify(s.error));
  assert.equal(s.selection.kind, 'image');
  const calls = mockCalls().slice(before);
  assert.equal(calls.length, 1);
  const [target, ctxImage] = calls[0].images;
  assert.equal(target.label, 'target');
  assert.equal(ctxImage.label, 'context');
  assert.equal(target.marker_px, 0, 'marker pixels leaked into target');
  assert.equal(ctxImage.marker_px, 0, 'marker pixels leaked into context');
  // 130x55 CSS px times the capture scale (device pixels per CSS px)
  const k = await captureScale();
  assert.ok(Math.abs(target.width - 130 * k) <= 2 && Math.abs(target.height - 55 * k) <= 2, `target ${target.width}x${target.height} at scale ${k}`);
  // only crops travel: nothing near the 2200x1600 full snapshot
  for (const im of calls[0].images) assert.ok(im.width < 1000 && im.height < 1000, 'full snapshot must never be sent');
  assert.match(s.answer, new RegExp(`target image ${target.width}x${target.height} marker_px=0`));
  // Page text around the region: what is above and below it, not what is beside it.
  assert.equal(calls[0].trail, 'How sign-ups grew > Chart');
  assert.ok(calls[0].earlier.endsWith('## Chart\n\nThe chart below plots the running total of sign-ups for each week since launch.'), calls[0].earlier.slice(-120));
  assert.ok(calls[0].later.startsWith('After week 9 the referral launch pushed the total toward the target line.'), calls[0].later.slice(0, 120));
  assert.ok(!calls[0].earlier.includes('After week 9') && !calls[0].later.includes('plots the running total'));
  // overlay removed after the single submission
  assert.equal(await page.evaluate(() => document.querySelectorAll('div[style*="2147483647"]').length), 0);
  // panel: labelled target and context crops above the answer
  const p = await openPanelView(360, 900);
  await p.waitForSelector('#body p');
  assert.deepEqual(await p.$$eval('#preview figcaption', (els) => els.map((e) => e.textContent.split(' ·')[0])), ['Target', 'Context']);
  await p.screenshot({ path: join(OUT, 'panel-region-360.png'), fullPage: true });
  await p.close();
});

await step('region positive control: a crop that includes the marker contains it', async () => {
  const before = mockCalls().length;
  const { marker } = await chartRects();
  await startRegionAndWait();
  await drag(marker.x - 30, marker.y - 10, marker.x + marker.w + 10, marker.y + marker.h + 10);
  await settled();
  const call = mockCalls().slice(before)[0];
  assert.ok(call.images[0].marker_px > 1000, `marker_px=${call.images[0].marker_px}`);
});

await step('region in dark mode: the snapshot shows the page, not a dark backdrop', async () => {
  await page.emulateMedia({ colorScheme: 'dark' });
  // The fixture has no dark styles, so this crop matches the previous step's:
  // wait out the duplicate window so it counts as a new request.
  await new Promise((r) => setTimeout(r, 1600));
  try {
    const before = mockCalls().length;
    const { marker } = await chartRects();
    await startRegionAndWait();
    await page.screenshot({ path: join(OUT, 'overlay-dark.png') });
    await drag(marker.x - 30, marker.y - 10, marker.x + marker.w + 10, marker.y + marker.h + 10);
    await settled();
    const call = mockCalls().slice(before)[0];
    assert.ok(call.images[0].marker_px > 1000, `marker_px=${call.images[0].marker_px}`);
  } finally {
    await page.emulateMedia({ colorScheme: 'light' });
  }
});

await step('region on a moving graphic submits once from the frozen snapshot', async () => {
  const before = mockCalls().length;
  const box = await page.evaluate(() => {
    document.getElementById('mover').scrollIntoView({ block: 'center' });
    const b = document.getElementById('mover').getBoundingClientRect();
    return { x: b.x, y: b.y, w: b.width, h: b.height };
  });
  await startRegionAndWait();
  await drag(box.x + 5, box.y + 5, box.x + box.w - 5, box.y + box.h - 5);
  const s = await settled();
  assert.equal(s.status, 'done');
  assert.equal(mockCalls().length - before, 1);
});

await step('Escape discards the snapshot and sends nothing', async () => {
  const before = mockCalls().length;
  const prior = await state();
  const f = await startRegionAndWait();
  await f.press('#stage', 'Escape');
  lastSeen = prior.requestId;
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(await page.evaluate(() => document.querySelectorAll('div[style*="2147483647"]').length), 0);
  assert.equal(mockCalls().length, before);
  assert.equal((await state()).requestId, prior.requestId);
});

await step('browser zoom 150%: crop still excludes the marker', async () => {
  await swCall((id) => chrome.tabs.setZoom(id, 1.5), tabId);
  await new Promise((r) => setTimeout(r, 500));
  const before = mockCalls().length;
  const { chart } = await chartRects();
  const k = await captureScale(); // includes the 1.5 zoom
  await startRegionAndWait();
  await drag(chart.x + 240, chart.y + 80, chart.x + 370, chart.y + 135);
  await settled();
  await swCall((id) => chrome.tabs.setZoom(id, 1), tabId);
  const call = mockCalls().slice(before)[0];
  assert.equal(call.images[0].marker_px, 0);
  assert.ok(Math.abs(call.images[0].width - 130 * k) <= 3, `width ${call.images[0].width} at scale ${k}`);
});

await step('panel renders selection then answer; reopening makes no request', async () => {
  const before = mockCalls().length;
  await selectIn('#prose', 'Between week 6 and week 9 the cumulative total stayed flat');
  await explainSelection();
  await settled();
  const after = mockCalls().length;
  for (const [w, scheme] of [[360, 'light'], [280, 'dark'], [480, 'light']]) {
    const p = await openPanelView(w, 760, scheme);
    await p.waitForSelector('#body p');
    assert.equal((await p.textContent('#preview')).trim(), 'Between week 6 and week 9 the cumulative total stayed flat');
    assert.equal(await p.textContent('#source-page .where'), 'Ask Feynman fixture › How sign-ups grew › Prose');
    assert.equal(await p.$('#intro'), null);
    assert.equal(await p.$('input[type=file]'), null);
    assert.equal(await p.getAttribute('#answer', 'aria-busy'), 'false');
    const order = await p.evaluate(() => document.getElementById('source').compareDocumentPosition(document.getElementById('answer')) & Node.DOCUMENT_POSITION_FOLLOWING);
    assert.ok(order, 'selection is shown above the answer');
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    assert.ok(!overflow, `horizontal overflow at ${w}px`);
    await p.screenshot({ path: join(OUT, `panel-text-${w}-${scheme}.png`), fullPage: true });
    await p.close();
  }
  assert.equal(mockCalls().length - after, 0, 'reopening the panel must not call upstream');
  assert.equal(after - before, 1);
});

await step('diagrams, tables and the reading-on section render safely at every width', async () => {
  const p = await openPanelView(360, 900);
  await p.click('#manual summary');
  await p.fill('#manual-text', 'MOCK_DIAGRAM what does the flat part of a cumulative chart mean?');
  await p.click('#manual-go');
  await p.waitForSelector('figure.diagram svg');
  await settled();
  assert.equal(await p.$$eval('figure.diagram', (f) => f.length), 2);
  assert.deepEqual(await p.$$eval('figure.diagram figcaption', (f) => f.map((e) => e.textContent)), ['How a sign-up moves the total', 'Cumulative sign-ups (illustrative)']);
  // Diagrams come from the validated JSON, so none is ever refused here (the backend rejects bad ones).
  assert.equal(await p.$$eval('.diagram-missing', (f) => f.length), 0);
  assert.equal(await p.textContent('#meta .chip'), 'Valid JSON');
  assert.ok(await p.isVisible('#json summary'), 'the validated JSON can be shown');
  assert.equal(await p.isVisible('#json-text'), false, 'the JSON starts collapsed');
  await p.click('#json summary');
  const shownJson = JSON.parse(await p.textContent('#json-text'));
  assert.deepEqual(Object.keys(shownJson), ['core_idea', 'explanation', 'diagrams', 'reading_on']);
  assert.equal(shownJson.diagrams.length, 2);
  assert.equal(await p.$$eval('#body script, #body foreignObject, #body [onload], #body [onerror]', (f) => f.length), 0);
  assert.equal(await p.$$eval('#body table th', (f) => f.map((e) => e.textContent).join(',')), 'Week,New,Total');
  assert.equal(await p.textContent('#body .reading-on'), 'Reading on');
  await p.close();
  for (const [w, scheme] of [[280, 'dark'], [360, 'light'], [480, 'dark']]) {
    const v = await openPanelView(w, 1100, scheme);
    await v.waitForSelector('figure.diagram svg');
    const fit = await v.evaluate(() => {
      const body = document.getElementById('body').getBoundingClientRect();
      const svgs = Array.from(document.querySelectorAll('figure.diagram svg')).map((s) => s.getBoundingClientRect());
      return { overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth, inside: svgs.every((r) => r.left >= body.left - 1 && r.right <= body.right + 1) };
    });
    assert.ok(!fit.overflow && fit.inside, `diagram overflow at ${w}px: ${JSON.stringify(fit)}`);
    await v.screenshot({ path: join(OUT, `panel-diagram-${w}-${scheme}.png`), fullPage: true });
    // Narrowing the panel redraws the diagrams for the new width.
    await v.setViewportSize({ width: Math.max(260, w - 80), height: 1100 });
    await new Promise((r) => setTimeout(r, 400));
    const fits = await v.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
    assert.ok(fits, `overflow after resizing from ${w}px`);
    await v.close();
  }
});

await step('the answer streams into the panel as it is written', async () => {
  const p = await openPanelView(360, 1000, 'dark');
  await p.click('#manual summary');
  await p.fill('#manual-text', 'MOCK_STREAM_SLOW MOCK_DIAGRAM what does the flat part mean?');
  await p.click('#manual-go');
  // Part of the answer is on screen while the request is still pending.
  await p.waitForFunction(() => document.getElementById('loading-text')?.textContent === 'Writing…' && document.querySelector('#body p'), null, { timeout: 8000 });
  assert.equal(await p.getAttribute('#answer', 'aria-busy'), 'true', 'screen readers wait for the whole answer');
  assert.ok(await p.isVisible('#cancel'), 'cancel stays available while writing');
  const partial = (await p.textContent('#body')).length;
  await p.screenshot({ path: join(OUT, 'panel-streaming-360-dark.png'), fullPage: true });
  // Only the text fields stream: raw JSON never reaches the panel, and diagrams arrive with the result.
  assert.equal(await p.$$eval('#body', (b) => /"(type|core_idea|explanation)"/.test(b[0].textContent)), false);
  assert.equal(await p.$$eval('figure.diagram', (f) => f.length), 0);
  await settled(30000);
  await p.waitForFunction(() => document.getElementById('loading').hidden);
  assert.ok((await p.textContent('#body')).length > partial);
  assert.equal(await p.$$eval('figure.diagram', (f) => f.length), 2);
  assert.equal(await p.$$eval('.diagram-pending', (f) => f.length), 0);
  assert.equal(await p.getAttribute('#answer', 'aria-busy'), 'false');
  await p.close();
});

await step('a reply that fails the answer check is asked for again, once', async () => {
  const before = mockCalls().length;
  const p = await openPanelView(360, 900);
  await p.click('#manual summary');
  await p.fill('#manual-text', 'MOCK_INVALID_ONCE what does a running total do?');
  await p.click('#manual-go');
  await settled();
  await p.waitForFunction(() => document.getElementById('loading').hidden);
  assert.equal(await p.textContent('#meta .chip'), 'Valid JSON after 1 retry');
  assert.match(await p.textContent('#body'), /Reading on/);
  const calls = mockCalls().slice(before);
  assert.deepEqual(calls.map((c) => c.attempt), [1, 2]);
  assert.match(calls[1].retry, /unexpected field "quiz"/);
  await p.screenshot({ path: join(OUT, 'panel-after-retry-360.png'), fullPage: true });

  await p.click('#manual summary').catch(() => {});
  await p.fill('#manual-text', 'MOCK_INVALID_ALWAYS what does a running total do?');
  await p.click('#manual-go');
  await p.waitForSelector('#problem:not([hidden])', { timeout: 15000 });
  assert.equal(await p.textContent('#problem-title'), 'The answer did not follow the format');
  assert.equal(mockCalls().length - before, 4, 'one retry per request, never more');
  await p.close();
});

// ---------- page check ----------

const LISTS_KEY = 'site-lists';
async function openTab(path) {
  const p = await context.newPage();
  const url = FIXTURE.replace('index.html', path);
  await p.goto(url);
  const id = await swCall(async (u) => (await chrome.tabs.query({ url: u }))[0].id, url);
  return { p, id };
}
async function explainIn(t, selector, needle) {
  await t.p.bringToFront();
  await t.p.evaluate(([sel, n]) => {
    const root = document.querySelector(sel);
    const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let x = w.nextNode(); x; x = w.nextNode()) {
      const i = x.data.indexOf(n);
      if (i < 0) continue;
      const r = document.createRange();
      r.setStart(x, i);
      r.setEnd(x, i + n.length);
      getSelection().removeAllRanges();
      getSelection().addRange(r);
      return;
    }
    throw new Error('not found ' + n);
  }, [selector, needle]);
  await swCall(async (id) => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId: id }, func: () => String(getSelection()) });
    await globalThis.__askFeynmanTest.explainText(id, 0, r.result);
  }, t.id);
}
async function settledIn(t, after, timeout = 15000) {
  const start = Date.now();
  for (;;) {
    const s = await swCall(async (id) => (await chrome.storage.session.get(`tab:${id}`))[`tab:${id}`] ?? null, t.id);
    if (s && s.status !== 'pending' && s.requestId !== after) return s;
    if (Date.now() - start > timeout) throw new Error('timeout; last state ' + JSON.stringify(s)?.slice(0, 300));
    await new Promise((r) => setTimeout(r, 100));
  }
}
const tabState = (t) => swCall(async (id) => (await chrome.storage.session.get(`tab:${id}`))[`tab:${id}`] ?? null, t.id);

let shop;
await step('page check: a shop page is refused before any explanation is paid for', async () => {
  shop = await openTab('shop.html');
  const [paid, checks] = [mockCalls().length, decisions().length];
  await explainIn(shop, '#desc', 'Adaptive noise cancelling adjusts to your surroundings');
  const s = await settledIn(shop, null);
  assert.equal(s.status, 'error');
  assert.equal(s.error.code, 'not_an_article', JSON.stringify(s.error));
  assert.match(s.error.message, /shop or product page \(90% sure\)/);
  assert.deepEqual(s.gate, { kind: 'product_or_shop', probability: 0.9, by: 'model' });
  assert.equal(mockCalls().length, paid, 'no explanation call for a refused page');
  const c = decisions().slice(checks);
  assert.equal(c.length, 1);
  assert.equal(c[0].page_title, 'Gadget store MOCK_GATE_SHOP');
  assert.ok(c[0].signals.ld_types.includes('Product') && c[0].signals.buy_buttons === 2, JSON.stringify(c[0].signals));

  // The refusal is remembered for this address: asking again sends nothing at all.
  const prev = s.requestId;
  await explainIn(shop, '#battery', 'Battery life reaches thirty hours');
  const again = await settledIn(shop, prev);
  assert.equal(again.error.code, 'not_an_article');
  assert.equal(decisions().length - checks, 1, 'cached verdict: no second page check');
  assert.equal(mockCalls().length, paid);

  for (const [w, scheme] of [[360, 'light'], [280, 'dark']]) {
    const v = await openPanelView(w, 700, scheme, shop.id);
    await v.waitForSelector('#override:not([hidden])');
    assert.equal(await v.textContent('#problem-title'), 'Off for this page');
    assert.ok(await v.isVisible('#anyway'));
    assert.ok(await v.isVisible('#allow-site'));
    assert.ok(!(await v.isVisible('#retry')));
    assert.equal(await v.$('#source-page .sent'), null, 'nothing was sent, so no "page text sent" line');
    const overflow = await v.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
    assert.ok(!overflow, `horizontal overflow at ${w}px`);
    await v.screenshot({ path: join(OUT, `panel-refused-${w}-${scheme}.png`), fullPage: true });
    await v.close();
  }
});

await step('page check: "Explain anyway" sends once, without the check', async () => {
  const [paid, checks] = [mockCalls().length, decisions().length];
  const prev = (await tabState(shop)).requestId;
  const v = await openPanelView(360, 800, 'light', shop.id);
  await v.click('#anyway');
  const s = await settledIn(shop, prev);
  assert.equal(s.status, 'done', JSON.stringify(s.error));
  assert.deepEqual(s.gate, { kind: 'listed', by: 'you' });
  assert.equal(mockCalls().length - paid, 1);
  assert.equal(decisions().length, checks);
  await v.waitForSelector('#meta:not([hidden])');
  assert.match(await v.textContent('#meta'), /Page check skipped: you chose to explain it/);
  await v.close();
});

await step('page check: "Always allow this site" saves the site and skips the check from then on', async () => {
  try {
    let prev = (await tabState(shop)).requestId;
    await explainIn(shop, '#desc', 'forty times per second');
    let s = await settledIn(shop, prev);
    assert.equal(s.error?.code, 'not_an_article');
    const [paid, checks] = [mockCalls().length, decisions().length];
    const v = await openPanelView(360, 800, 'light', shop.id);
    await v.click('#allow-site');
    s = await settledIn(shop, s.requestId);
    assert.equal(s.status, 'done');
    await v.close();
    const lists = await swCall(async (k) => (await chrome.storage.local.get(k))[k], LISTS_KEY);
    assert.ok(lists.always.includes('127.0.0.1'), JSON.stringify(lists.always.slice(-3)));
    prev = s.requestId;
    await explainIn(shop, '#battery', 'thirty hours');
    s = await settledIn(shop, prev);
    assert.equal(s.status, 'done');
    assert.equal(mockCalls().length - paid, 2);
    assert.equal(decisions().length, checks, 'an allowed site is never checked');
  } finally {
    await swCall((k) => chrome.storage.local.remove(k), LISTS_KEY);
  }
});

await step('page check: the "never" list refuses without contacting the backend', async () => {
  try {
    await swCall((k) => chrome.storage.local.set({ [k]: { never: ['127.0.0.1/index.html'], always: [] } }), LISTS_KEY);
    const before = allCalls().length;
    await selectIn('#prose', 'Growth resumed after the referral launch.');
    await explainSelection();
    const s = await settled();
    assert.equal(s.error?.code, 'not_an_article');
    assert.deepEqual(s.gate, { kind: 'listed', by: 'list', pattern: '127.0.0.1/index.html' });
    assert.match(s.error.message, /"never" list/);
    assert.equal(allCalls().length, before, 'nothing reached the backend');
  } finally {
    await swCall((k) => chrome.storage.local.remove(k), LISTS_KEY);
  }
});

await step('site lists page edits both lists and rejects entries that cannot match', async () => {
  const o = await context.newPage();
  try {
    await o.goto(`chrome-extension://${EXT_ID}/options.html`);
    await o.waitForFunction(() => document.getElementById('never').value.length > 0);
    assert.match(await o.inputValue('#never'), /^amazon\.\*$/m);
    assert.match(await o.inputValue('#always'), /^x\.com\/\*\/article\/\*$/m);
    await o.fill('#never', 'example.com\nhas space');
    await o.click('#save');
    assert.match(await o.textContent('#status'), /Not saved.*has space/);
    assert.equal(await swCall(async (k) => (await chrome.storage.local.get(k))[k] ?? null, LISTS_KEY), null);
    await o.fill('#never', 'https://www.Example.com/\nexample.com');
    await o.click('#save');
    assert.equal(await o.textContent('#status'), 'Saved.');
    const saved = await swCall(async (k) => (await chrome.storage.local.get(k))[k], LISTS_KEY);
    assert.deepEqual(saved.never, ['example.com']);
    assert.ok(saved.always.includes('medium.com'));
    for (const scheme of ['light', 'dark']) {
      await o.emulateMedia({ colorScheme: scheme });
      await o.setViewportSize({ width: 390, height: 900 });
      const overflow = await o.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
      assert.ok(!overflow, 'horizontal overflow at 390px');
      await o.screenshot({ path: join(OUT, `options-390-${scheme}.png`), fullPage: true });
    }
  } finally {
    await o.close();
    await swCall((k) => chrome.storage.local.remove(k), LISTS_KEY);
  }
});

await step('page check: when the decision model is down, page rules decide', async () => {
  const feed = await openTab('feed.html');
  const [paid, checks] = [mockCalls().length, decisions().length];
  await explainIn(feed, 'article:nth-of-type(3)', 'Quick update number 2');
  const s = await settledIn(feed, null);
  assert.equal(s.error?.code, 'not_an_article', JSON.stringify(s));
  assert.deepEqual(s.gate, { kind: 'feed_or_social', by: 'rules' });
  assert.match(s.error.message, /By the page rules this looks like a feed/);
  const c = decisions().slice(checks);
  assert.equal(c.length, 1);
  assert.equal(c[0].verdict, 'http 503');
  assert.equal(c[0].signals.posts, 12);
  assert.equal(mockCalls().length, paid);
  await feed.p.close();
  await shop.p.close();
  await page.bringToFront();
});

await step('upstream errors are reported without exposing details', async () => {
  await page.evaluate(() => { document.getElementById('prose').insertAdjacentHTML('afterend', '<p id="e402">MOCK_402 credits case.</p>'); });
  await selectIn('#e402', 'MOCK_402 credits case.');
  await explainSelection();
  const s = await settled();
  assert.equal(s.error.code, 'insufficient_credits');
  assert.ok(!/Insufficient credits"|sk-or/.test(s.error.message));
  const p = await openPanelView(360, 700);
  await p.waitForSelector('#problem:not([hidden])');
  assert.equal(await p.getAttribute('#problem', 'role'), 'alert');
  await p.screenshot({ path: join(OUT, 'panel-error-credits.png'), fullPage: true });
  await p.close();
});

await step('stopped container: actionable error, no automatic retry', async () => {
  sh(docker, ['stop', '-t', '1', CONTAINER]);
  try {
    await new Promise((r) => setTimeout(r, 500));
    await selectIn('#prose', 'Sign-ups climbed steadily through March.');
    await swCall(() => new Promise((r) => setTimeout(r, 1600))); // outside duplicate window
    await explainSelection();
    const s = await settled();
    assert.equal(s.status, 'error');
    assert.equal(s.error.code, 'container_stopped', JSON.stringify(s.error));
    assert.match(s.error.message, /docker compose up -d|start\.sh|Start it/i);
  } finally {
    sh(docker, ['start', CONTAINER]);
  }
  const before = mockCalls().length;
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(mockCalls().length, before, 'no automatic retry after Docker comes back');
});

await step('extension made no network request outside the fixture', async () => {
  assert.deepEqual(external, []);
});

// ---------- teardown ----------
await context.close();
server.close();
if (!process.env.AF_KEEP) {
  compose('down', '--remove-orphans');
  rmSync(TMP, { recursive: true, force: true });
} else console.log('kept', TMP);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed${failed.length ? '; failed: ' + failed.map((f) => f.name).join(', ') : ''}`);
console.log(`screenshots: ${OUT}`);
process.exit(failed.length ? 1 : 0);
