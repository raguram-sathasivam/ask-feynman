// Renders fixtures/template.html into fixtures/index.html with real KaTeX
// markup and vendors KaTeX's stylesheet and fonts, so the fixture works offline.
import katex from 'katex';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const fx = join(root, 'fixtures');
const html = readFileSync(join(fx, 'template.html'), 'utf8').replace(/\[\[katex:(.+?):katex\]\]/g, (_, tex) => katex.renderToString(tex, { throwOnError: true }));
writeFileSync(join(fx, 'index.html'), html);
const dist = join(dirname(createRequire(import.meta.url).resolve('katex')), '');
mkdirSync(join(fx, 'vendor', 'katex'), { recursive: true });
cpSync(join(dist, 'katex.min.css'), join(fx, 'vendor', 'katex', 'katex.min.css'));
cpSync(join(dist, 'fonts'), join(fx, 'vendor', 'katex', 'fonts'), { recursive: true });
console.log('fixture written to', join(fx, 'index.html'));
