// The page around a selection: where the reader is (title, address, section
// path) and what they read just before and just after. Text selections get
// the blocks around the one holding the selection (extract.ts already sends
// that block's own text); regions get the blocks above and below the box.
// Navigation, sidebars, footers and hidden text are skipped.
//
// pageGate() measures the page for the page check: counts and metadata
// labels, plus its opening text.

import type { PageContext, PageSignals, ViewportRect } from '../shared/protocol';
import { keepEnd, keepStart, serializeRange } from './extract';

export const EARLIER_CHARS = 6000;
export const LATER_CHARS = 2000;

const TEXT_BLOCK = 'p, li, dd, dt, blockquote, figcaption, pre, table, h1, h2, h3, h4, h5, h6, summary';
const HEADING = 'h1, h2, h3, h4, h5, h6';
const BOILERPLATE = 'nav, aside, footer, [role="navigation"], [role="complementary"], [role="contentinfo"], [aria-hidden="true"]';
const MAIN = 'article, main, [role="main"]';

function visible(e: Element): boolean {
  if (e.closest(BOILERPLATE)) return false;
  const check = (e as Element & { checkVisibility?: () => boolean }).checkVisibility;
  return typeof check === 'function' ? check.call(e) : true;
}

function blockText(doc: Document, b: Element): string {
  const r = doc.createRange();
  r.selectNode(b);
  const text = serializeRange(r).text.trim();
  // Keep the page's structure readable: headings stay recognisable as headings.
  return text && /^H[1-6]$/.test(b.tagName) ? `${'#'.repeat(Number(b.tagName[1]))} ${text.replace(/\s+/g, ' ')}` : text;
}

/** The main content element holding `e`, or the body. */
function contentRoot(doc: Document, e: Element | null): Element {
  return e?.closest(MAIN) ?? doc.querySelector(MAIN) ?? doc.body ?? doc.documentElement;
}

/** Outermost visible text blocks under root, in document order (no text counted twice). */
function textBlocks(root: Element): Element[] {
  const blocks = Array.from(root.querySelectorAll(TEXT_BLOCK)).filter((b) => {
    const outer = b.parentElement?.closest(TEXT_BLOCK);
    return !(outer && root.contains(outer)) && visible(b);
  });
  return blocks.length >= 3 ? blocks : divBlocks(root, blocks);
}

const ownText = (e: Element) =>
  Array.from(e.childNodes).reduce((n, c) => n + (c.nodeType === Node.TEXT_NODE ? (c.textContent ?? '').trim().length : 0), 0);

/**
 * Pages built from bare divs and spans (many web apps, X among them) have
 * almost no paragraphs. There, an element that holds a sentence or more of
 * its own text counts as a block, outermost first.
 */
function divBlocks(root: Element, found: Element[]): Element[] {
  const candidates = new Set<Element>(found);
  for (const e of Array.from(root.querySelectorAll('div, span, section'))) {
    if (ownText(e) >= 30 && visible(e)) candidates.add(e);
  }
  const all = Array.from(candidates);
  return all
    .filter((e) => !all.some((o) => o !== e && o.contains(e)))
    .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
}

function joinBackward(doc: Document, blocks: Element[], max: number): string {
  const parts: string[] = [];
  let n = 0;
  for (let i = blocks.length - 1; i >= 0 && n < max; i--) {
    const t = blockText(doc, blocks[i]);
    if (!t) continue;
    parts.unshift(t);
    n += t.length + 2;
  }
  return keepEnd(parts.join('\n\n'), max);
}

function joinForward(doc: Document, blocks: Element[], max: number): string {
  const parts: string[] = [];
  let n = 0;
  for (const b of blocks) {
    if (n >= max) break;
    const t = blockText(doc, b);
    if (!t) continue;
    parts.push(t);
    n += t.length + 2;
  }
  return keepStart(parts.join('\n\n'), max);
}

/** Section headings that enclose a position, outermost first. */
function trailOf(headings: Element[]): string[] {
  const stack: { level: number; text: string }[] = [];
  for (const h of headings) {
    const text = (h.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!text) continue;
    const level = Number(h.tagName[1]);
    while (stack.length && stack[stack.length - 1].level >= level) stack.pop();
    stack.push({ level, text: text.slice(0, 200) });
  }
  return stack.slice(-6).map((s) => s.text);
}

function headingsBefore(doc: Document, node: Node): Element[] {
  return Array.from(doc.querySelectorAll(HEADING)).filter(
    (h) => !h.contains(node) && !!(h.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) && visible(h),
  );
}

/** Title and address of the document. */
export function pageMeta(doc: Document): PageContext {
  const og = doc.querySelector('meta[property="og:title"]')?.getAttribute('content');
  const h1 = doc.querySelector('h1')?.textContent;
  const title = (doc.title || og || h1 || '').replace(/\s+/g, ' ').trim();
  const out: PageContext = {};
  if (title) out.title = title;
  const href = doc.location?.href;
  if (href && /^https?:/.test(href)) out.url = href;
  return out;
}

// Whether block `b` lies wholly before / after `anchor` (neither contains the other).
const apart = (b: Element, anchor: Element) => !b.contains(anchor) && !anchor.contains(b);
const precedes = (b: Element, anchor: Element) => apart(b, anchor) && !!(b.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING);
const follows = (b: Element, anchor: Element) => apart(b, anchor) && !!(b.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_PRECEDING);

/** Page context for a text selection whose own blocks are `start`..`end`. */
export function textPageContext(doc: Document, start: Element, end: Element): PageContext {
  const blocks = textBlocks(contentRoot(doc, start));
  const earlier = joinBackward(doc, blocks.filter((b) => precedes(b, start)), EARLIER_CHARS);
  const later = joinForward(doc, blocks.filter((b) => follows(b, end)), LATER_CHARS);
  const trail = trailOf(headingsBefore(doc, start));
  return { ...pageMeta(doc), ...(trail.length ? { trail } : {}), ...(earlier ? { earlier } : {}), ...(later ? { later } : {}) };
}

/**
 * Page context for a region. `rect` is in viewport CSS px as it was when the
 * page was frozen, and `scroll` the page's scroll offset at that moment.
 * Blocks that sit beside or inside the box are left out: the box shows them.
 */
export function regionPageContext(doc: Document, rect: ViewportRect, scroll: { x: number; y: number }): PageContext {
  const win = doc.defaultView;
  const sy = win?.scrollY ?? 0;
  const top = rect.y + scroll.y;
  const bottom = top + rect.h;
  const slack = 4;
  const docBox = (e: Element) => {
    const r = e.getBoundingClientRect();
    return { top: r.top + sy, bottom: r.bottom + sy, empty: r.width === 0 && r.height === 0 };
  };
  const above: Element[] = [];
  const below: Element[] = [];
  for (const b of textBlocks(contentRoot(doc, null))) {
    const box = docBox(b);
    if (box.empty) continue;
    if (box.bottom <= top + slack) above.push(b);
    else if (box.top >= bottom - slack) below.push(b);
  }
  const heads = Array.from(doc.querySelectorAll(HEADING)).filter((h) => visible(h) && !docBox(h).empty && docBox(h).bottom <= top + slack);
  const earlier = joinBackward(doc, above, EARLIER_CHARS);
  const later = joinForward(doc, below, LATER_CHARS);
  const trail = trailOf(heads);
  return { ...pageMeta(doc), ...(trail.length ? { trail } : {}), ...(earlier ? { earlier } : {}), ...(later ? { later } : {}) };
}

// ---------- page check ----------

export const EXCERPT_CHARS = 1500;

const BUY = /\b(add to (cart|bag|basket|trolley)|buy now|buy it now|checkout|pre-?order)\b/i;
const PRICE = /(?:[$€£₹¥]\s?\d)|(?:\d[\d,.]*\s?(?:USD|EUR|GBP|INR|Rs\.?))/;

/** Schema.org types declared in JSON-LD, including inside @graph. */
function ldTypes(doc: Document): string[] {
  const out = new Set<string>();
  const visit = (v: unknown, depth: number) => {
    if (!v || typeof v !== 'object' || depth > 3 || out.size >= 10) return;
    if (Array.isArray(v)) return v.slice(0, 20).forEach((x) => visit(x, depth + 1));
    const o = v as Record<string, unknown>;
    for (const t of Array.isArray(o['@type']) ? o['@type'] : [o['@type']]) if (typeof t === 'string') out.add(t.slice(0, 60));
    if (o['@graph']) visit(o['@graph'], depth + 1);
  };
  for (const s of Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).slice(0, 10)) {
    const text = s.textContent ?? '';
    if (text.length > 200_000) continue;
    try {
      visit(JSON.parse(text), 0);
    } catch {
      // malformed JSON-LD is common; skip it
    }
  }
  return Array.from(out);
}

function countMatches(root: Element, re: RegExp, cap: number): number {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let n = 0;
  for (let node = walker.nextNode(); node && n < cap; node = walker.nextNode()) {
    const t = node.textContent ?? '';
    if (t.length < 200 && re.test(t) && node.parentElement && !node.parentElement.closest('script, style')) n++;
  }
  return n;
}

/** Measurements of the page and its opening text, for the page check. */
export function pageGate(doc: Document): { signals: PageSignals; excerpt: string } {
  const meta = (sel: string) => doc.querySelector(sel)?.getAttribute('content')?.trim() ?? '';
  const root = contentRoot(doc, null);
  const blocks = textBlocks(root);
  let words = 0;
  let chars = 0;
  for (const b of blocks) {
    const t = b.textContent ?? '';
    words += t.split(/\s+/).filter(Boolean).length;
    chars += t.replace(/\s+/g, '').length;
  }
  let linkChars = 0;
  for (const a of Array.from(root.querySelectorAll('a[href]'))) if (visible(a)) linkChars += (a.textContent ?? '').replace(/\s+/g, '').length;
  const all = (sel: string) => Array.from(root.querySelectorAll(sel)).filter(visible);
  const body = doc.body ?? doc.documentElement;
  const signals: PageSignals = {
    has_article: !!doc.querySelector('article'),
    words,
    paragraphs: all('p').filter((p) => (p.textContent ?? '').trim().length >= 80).length,
    headings: all(HEADING).length,
    code_blocks: all('pre').length,
    math: all('math, .katex, .MathJax, mjx-container').length,
    prices: doc.querySelectorAll('[itemprop="price"]').length + countMatches(body, PRICE, 200),
    buy_buttons: Array.from(body.querySelectorAll('button, a, input[type="submit"]')).filter((e) =>
      BUY.test((e as HTMLInputElement).value || e.textContent || ''),
    ).length,
    posts: doc.querySelectorAll('article, [role="article"]').length,
    link_density: chars ? Math.min(1, Math.round((linkChars / chars) * 100) / 100) : 0,
  };
  const og = meta('meta[property="og:type"]');
  const generator = meta('meta[name="generator"]');
  const ld = ldTypes(doc);
  if (og) signals.og_type = og;
  if (generator) signals.generator = generator;
  if (ld.length) signals.ld_types = ld;
  return { signals, excerpt: joinForward(doc, blocks, EXCERPT_CHARS) };
}
