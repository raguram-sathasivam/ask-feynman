// Builds the unpacked extension.
//   node scripts/build.mjs          -> dist/       (production, load this in Chrome)
//   node scripts/build.mjs --test   -> dist-test/  (automation only: adds test hooks and
//                                      <all_urls> so headless Chromium can capture without a
//                                      real right-click gesture; never load it day to day)
import { build } from 'esbuild';
import { deflateSync } from 'node:zlib';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const test = process.argv.includes('--test');
const out = join(root, test ? 'dist-test' : 'dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(join(out, 'icons'), { recursive: true });

const common = {
  bundle: true,
  target: 'chrome116',
  minify: false,
  minifySyntax: true, // drops the __TEST_HOOKS__ block from production builds
  sourcemap: false,
  legalComments: 'none',
  define: { __TEST_HOOKS__: String(test) },
  logLevel: 'warning',
  absWorkingDir: root,
};
await build({ ...common, format: 'esm', entryPoints: { background: 'src/background/background.ts', sidepanel: 'src/sidepanel/sidepanel.ts', overlay: 'src/overlay/overlay.ts', options: 'src/options/options.ts' }, outdir: out });
await build({ ...common, format: 'iife', entryPoints: { 'content/extract': 'src/content/extract-entry.ts', 'content/overlay-host': 'src/content/overlay-host.ts' }, outdir: out });
for (const f of ['sidepanel/sidepanel.html', 'sidepanel/sidepanel.css', 'overlay/overlay.html', 'overlay/overlay.css', 'options/options.html', 'options/options.css']) {
  cpSync(join(root, 'src', f), join(out, f.split('/')[1]));
}

const manifest = {
  manifest_version: 3,
  name: 'Ask Feynman',
  version: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version,
  description: "Point at what you don't understand on a page and get a Feynman-style explanation in the side panel.",
  // Fixed public key: keeps the unpacked extension ID stable across rebuilds.
  key: readFileSync(join(root, 'manifest-key.txt'), 'utf8').trim(),
  minimum_chrome_version: '116',
  permissions: ['activeTab', 'contextMenus', 'nativeMessaging', 'scripting', 'sidePanel', 'storage'],
  background: { service_worker: 'background.js', type: 'module' },
  options_ui: { page: 'options.html', open_in_tab: true },
  action: { default_title: 'Ask Feynman', default_icon: { 16: 'icons/16.png', 32: 'icons/32.png' } },
  icons: { 16: 'icons/16.png', 32: 'icons/32.png', 48: 'icons/48.png', 128: 'icons/128.png' },
  commands: {
    'explain-selection': { suggested_key: { default: 'Alt+Shift+E' }, description: 'Explain the selected text' },
    'explain-region': { suggested_key: { default: 'Alt+Shift+F' }, description: 'Explain a region (drag a box)' },
  },
  web_accessible_resources: [{ resources: ['overlay.html', 'overlay.js', 'overlay.css'], matches: ['<all_urls>'] }],
  content_security_policy: {
    // connect-src 'none': no extension page or the service worker can make
    // any network request. All traffic goes through Native Messaging.
    extension_pages: "default-src 'self'; script-src 'self'; object-src 'none'; connect-src 'none'; img-src 'self' data: blob:; style-src 'self'; base-uri 'none'; form-action 'none'",
  },
};
if (test) manifest.host_permissions = ['<all_urls>'];
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// Icons: a filled circle with a lighter "spark" ring, drawn without any image library.
function crc32(buf) {
  let c, crc = 0xffffffff;
  for (const b of buf) {
    c = (crc ^ b) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function icon(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const c = size / 2, R = size / 2 - 0.5;
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - c, y + 0.5 - c);
      const o = y * (size * 4 + 1) + 1 + x * 4;
      const a = Math.max(0, Math.min(1, R - d + 0.5));
      const ring = Math.abs(d - R * 0.55) < Math.max(0.9, size * 0.07);
      const dot = d < R * 0.2;
      const [r, g, b] = ring || dot ? [255, 214, 102] : [29, 78, 216];
      raw.set([r, g, b, Math.round(a * 255)], o);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
for (const s of [16, 32, 48, 128]) writeFileSync(join(out, 'icons', `${s}.png`), icon(s));
console.log(`built ${out}`);
