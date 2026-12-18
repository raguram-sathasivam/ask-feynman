// Static checks on the production build (extension/dist):
//   - no credential or key material, no OpenRouter reference
//   - no network API usage (fetch, XHR, WebSocket, EventSource, sendBeacon)
//   - CSP forbids all connections; no host permissions; no test hooks
//   - the manifest key yields the documented extension ID
// Exit code 1 on any failure.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = join(root, 'dist');
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); };

const files = [];
(function walk(d) { for (const f of readdirSync(d)) { const p = join(d, f); statSync(p).isDirectory() ? walk(p) : files.push(p); } })(dist);

for (const f of files.filter((f) => /\.(js|html|css|json)$/.test(f))) {
  const src = readFileSync(f, 'utf8');
  const rel = relative(dist, f);
  check(!/https?:\/\/[^\s'"`]*openrouter/i.test(src), `${rel}: contains an OpenRouter URL`);
  check(!/sk-or-[A-Za-z0-9-]{8,}/.test(src), `${rel}: contains an OpenRouter-style key`);
  check(!/Authorization|Bearer /.test(src), `${rel}: contains credential plumbing`);
  if (f.endsWith('.js')) {
    for (const api of ['fetch(', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon', 'importScripts', 'eval(', 'new Function', 'innerHTML', 'outerHTML', 'insertAdjacentHTML', 'document.write']) {
      check(!src.includes(api), `${rel}: uses ${api}`);
    }
    check(!src.includes('__askFeynmanTest'), `${rel}: test hooks present in production build`);
  }
}

const m = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
check(!m.host_permissions && !m.optional_host_permissions, 'manifest: host permissions present');
check(JSON.stringify(m.permissions.sort()) === JSON.stringify(['activeTab', 'contextMenus', 'nativeMessaging', 'scripting', 'sidePanel', 'storage']), `manifest: unexpected permissions ${m.permissions}`);
check(/connect-src 'none'/.test(m.content_security_policy?.extension_pages ?? ''), "manifest: CSP must set connect-src 'none'");
check(!m.content_scripts, 'manifest: no always-on content scripts expected');
const id = createHash('sha256').update(Buffer.from(m.key, 'base64')).digest('hex').slice(0, 32).replace(/[0-9a-f]/g, (c) => 'abcdefghijklmnop'[parseInt(c, 16)]);
check(id === readFileSync(join(root, 'extension-id.txt'), 'utf8').trim(), `manifest key gives ID ${id}, not extension-id.txt`);

if (failures.length) {
  console.error('verify-dist FAILED:\n  ' + failures.join('\n  '));
  process.exit(1);
}
console.log(`verify-dist OK: ${files.length} files, ID ${id}, permissions ${m.permissions.join(', ')}, no network APIs, no credentials`);
