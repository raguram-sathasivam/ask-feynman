// Renders the image task's crop (eval/images/*.png) from small HTML pages,
// the way a reader would see them on an article. Run once; the PNGs are kept
// in the repository so every run sends identical images.
//
//   node eval/make-images.mjs
//
// Uses the Playwright install from e2e/ (cd e2e && npm ci).
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const { chromium } = await import(join(HERE, '..', 'e2e', 'node_modules', 'playwright', 'index.mjs'));

function findChromium() {
  if (process.env.AF_E2E_CHROMIUM) return process.env.AF_E2E_CHROMIUM;
  const cache = join(homedir(), 'Library', 'Caches', 'ms-playwright');
  if (!existsSync(cache)) return undefined;
  for (const d of readdirSync(cache).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
    const app = join(cache, d, 'chrome-mac-arm64', 'Google Chrome for Testing.app', 'Contents', 'MacOS', 'Google Chrome for Testing');
    if (existsSync(app)) return app;
  }
  return undefined;
}

const page = (body) => `<!doctype html><html><head><meta charset="utf-8"><style>
  body { margin: 0; background: #fff; color: #1c1d1f; font: 15px/1.4 -apple-system, "Helvetica Neue", Arial, sans-serif; }
  #crop { display: inline-block; padding: 16px 20px; background: #fff; }
  .t { font-size: 13px; fill: #5d6168; } .h { font-weight: 600; font-size: 14px; fill: #1c1d1f; }
</style></head><body><div id="crop">${body}</div></body></html>`;

// Cumulative sign-ups with a flat stretch from week 6 to 9.
const weeks = [[0, 0], [1, 2], [2, 4], [3, 6], [4, 7], [5, 9], [6, 10], [7, 10], [8, 10], [9, 10], [10, 13], [11, 17], [12, 22]];
const X = (w) => 50 + w * 32;
const Y = (v) => 210 - v * 8;
const plateau = `<svg width="460" height="250" xmlns="http://www.w3.org/2000/svg">
  <text x="50" y="18" class="h">Cumulative sign-ups</text>
  <line x1="50" y1="210" x2="440" y2="210" stroke="#999"/><line x1="50" y1="30" x2="50" y2="210" stroke="#999"/>
  ${[0, 5, 10, 15, 20].map((v) => `<text x="40" y="${Y(v) + 4}" class="t" text-anchor="end">${v}</text><line x1="50" x2="440" y1="${Y(v)}" y2="${Y(v)}" stroke="#eee"/>`).join('')}
  ${[0, 2, 4, 6, 8, 10, 12].map((w) => `<text x="${X(w)}" y="228" class="t" text-anchor="middle">${w}</text>`).join('')}
  <text x="245" y="246" class="t" text-anchor="middle">week</text>
  <polyline fill="none" stroke="#1d4ed8" stroke-width="3" points="${weeks.map(([w, v]) => `${X(w)},${Y(v)}`).join(' ')}"/>
  ${weeks.map(([w, v]) => `<circle cx="${X(w)}" cy="${Y(v)}" r="3.5" fill="#1d4ed8"/>`).join('')}
</svg>`;

const shots = { 'plateau-chart': plateau };

const out = join(HERE, 'images');
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ executablePath: findChromium() });
const tab = await browser.newPage({ deviceScaleFactor: 2 });
for (const [name, body] of Object.entries(shots)) {
  await tab.setContent(page(body));
  await tab.locator('#crop').screenshot({ path: join(out, `${name}.png`) });
  console.log(`eval/images/${name}.png`);
}
await browser.close();
