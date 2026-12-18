import { beforeEach, describe, expect, it } from 'vitest';
import { Controller, type KV, type NativeSender } from '../src/background/controller';
import { pageGate, EXCERPT_CHARS } from '../src/content/page';
import { allowSite, cleanPattern, DEFAULT_LISTS, matchLists, pageRules, readLists, siteEntry } from '../src/shared/gate';
import { boundGate, tabKey, toWire, type GateVerdict, type HostMessage, type PageSignals, type StoredSelection, type TabState } from '../src/shared/protocol';

const signals = (over: Partial<PageSignals> = {}): PageSignals => ({
  has_article: false, words: 0, paragraphs: 0, headings: 0, code_blocks: 0, math: 0, prices: 0, buy_buttons: 0, posts: 0, link_density: 0, ...over,
});

describe('site lists', () => {
  const m = (url: string) => matchLists(url, DEFAULT_LISTS);

  it('blocks shops and social sites by default, including subdomains and other country domains', () => {
    for (const url of [
      'https://www.amazon.com/dp/B0',
      'https://amazon.co.uk/gp/x',
      'https://smile.amazon.de/',
      'https://www.instagram.com/p/abc/',
      'https://m.facebook.com/story',
      'https://x.com/home',
      'https://x.com/someone/status/123',
      'https://twitter.com/someone',
      'https://www.linkedin.com/feed/',
      'https://old.reddit.com/r/golang/',
    ]) expect(m(url)?.list, url).toBe('never');
  });

  it('allows X and LinkedIn articles although the rest of those sites is blocked', () => {
    expect(m('https://x.com/someone/article/1890')).toEqual({ list: 'always', pattern: 'x.com/*/article/*' });
    expect(m('https://www.linkedin.com/pulse/how-caches-work-jane')).toEqual({ list: 'always', pattern: 'linkedin.com/pulse/*' });
    // "article" must be a whole path segment in the right place.
    expect(m('https://x.com/article')?.list).toBe('never');
    expect(m('https://x.com/a/b/article/1')?.list).toBe('never');
  });

  it('allows known blogging sites and leaves everything else to the page check', () => {
    expect(m('https://medium.com/@a/post-1')?.list).toBe('always');
    expect(m('https://someone.substack.com/p/x')?.list).toBe('always');
    expect(m('https://user.github.io/notes/')?.list).toBe('always');
    expect(m('https://blog.example.org/2024/05/how-x-works')).toBeNull();
    // Look-alike hosts do not match.
    expect(m('https://notmedium.com/x')).toBeNull();
    expect(m('https://medium.com.evil.example/')).toBeNull();
    expect(m('https://amazonaws-blog.example/')).toBeNull();
  });

  it('ignores addresses that are not web pages', () => {
    expect(matchLists('chrome://settings', DEFAULT_LISTS)).toBeNull();
    expect(matchLists('file:///Users/me/a.html', DEFAULT_LISTS)).toBeNull();
    expect(matchLists(undefined, DEFAULT_LISTS)).toBeNull();
  });

  it('lets the more specific entry win, and "never" on a tie', () => {
    const lists = { never: ['example.com'], always: ['docs.example.com', 'example.com'] };
    expect(matchLists('https://docs.example.com/a', lists)?.list).toBe('always');
    expect(matchLists('https://example.com/a', lists)?.list).toBe('never');
  });

  it('"Always allow this site" adds the host and removes the same entry from "never"', () => {
    const lists = allowSite(DEFAULT_LISTS, 'https://www.reddit.com/r/golang/comments/1/x');
    expect(siteEntry('https://www.reddit.com/r/x')).toBe('reddit.com');
    expect(lists.always).toContain('reddit.com');
    expect(lists.never).not.toContain('reddit.com');
    expect(matchLists('https://www.reddit.com/r/golang/', lists)?.list).toBe('always');
    expect(allowSite(lists, 'https://reddit.com/').always.filter((p) => p === 'reddit.com')).toHaveLength(1);
  });

  it('normalises entries and rejects ones that cannot match', () => {
    expect(cleanPattern(' https://www.Example.com/Path/ ')).toBe('example.com/path');
    expect(cleanPattern('*.substack.com')).toBe('substack.com');
    expect(cleanPattern('*')).toBe('');
    expect(cleanPattern('*.*')).toBe('');
    expect(cleanPattern('has space.com')).toBe('');
    expect(cleanPattern('')).toBe('');
    expect(readLists({ never: ['ok.com', 7, '*'], always: 'nope' })).toEqual({ never: ['ok.com'], always: DEFAULT_LISTS.always });
    expect(readLists(undefined)).toEqual(DEFAULT_LISTS);
  });
});

describe('page rules', () => {
  it('trusts what the page declares about itself', () => {
    expect(pageRules(signals({ og_type: 'article' }))).toBe('article');
    expect(pageRules(signals({ ld_types: ['WebPage', 'TechArticle'] }))).toBe('article');
    expect(pageRules(signals({ og_type: 'product', words: 3000, paragraphs: 30 }))).toBe('product_or_shop');
    expect(pageRules(signals({ ld_types: ['Product'], og_type: 'article' }))).toBe('product_or_shop');
  });

  it('recognises long prose, feeds and shops from their shape', () => {
    expect(pageRules(signals({ has_article: true, posts: 1, words: 900 }))).toBe('article');
    expect(pageRules(signals({ paragraphs: 12, words: 1400, link_density: 0.08 }))).toBe('article');
    expect(pageRules(signals({ has_article: true, posts: 30, words: 2000 }))).toBe('feed_or_social');
    expect(pageRules(signals({ words: 400, link_density: 0.7 }))).toBe('feed_or_social');
    expect(pageRules(signals({ buy_buttons: 2, prices: 5, words: 120 }))).toBe('product_or_shop');
  });

  it('is unsure about anything ambiguous, which lets the explanation through', () => {
    expect(pageRules(signals({ words: 200, paragraphs: 2 }))).toBe('unsure');
    expect(pageRules(signals())).toBe('unsure');
  });
});

describe('page measurements', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    document.body.innerHTML = '';
  });

  it('measures an article and reads its opening text, never navigation', () => {
    document.head.innerHTML = `
      <meta property="og:type" content="article">
      <meta name="generator" content="Ghost 5.8">
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebSite"},{"@type":["BlogPosting"]}]}</script>
      <script type="application/ld+json">{ not json</script>`;
    const para = 'Caches keep recently used data close to where it is needed, so the next read is fast. '.repeat(3);
    document.body.innerHTML = `
      <nav><a href="/">Home</a> <a href="/shop">Shop $5 deals</a></nav>
      <article>
        <h1>How caches work</h1>
        ${`<p>${para}</p>`.repeat(6)}
        <h2>Eviction</h2>
        <pre><code>cache.evict(lru)</code></pre>
        <p>See <a href="/lru">the LRU post</a> for details on eviction order and ${'more words here '.repeat(10)}</p>
      </article>`;
    const { signals: s, excerpt } = pageGate(document);
    expect(s).toMatchObject({ og_type: 'article', generator: 'Ghost 5.8', has_article: true, headings: 2, code_blocks: 1, paragraphs: 7, posts: 1, buy_buttons: 0 });
    expect(s.ld_types).toEqual(['WebSite', 'BlogPosting']);
    expect(s.words).toBeGreaterThan(300);
    expect(s.link_density).toBeGreaterThan(0);
    expect(s.link_density).toBeLessThan(0.1);
    expect(excerpt.startsWith('# How caches work\n\nCaches keep')).toBe(true);
    expect(excerpt).not.toContain('Home');
    expect(excerpt.length).toBeLessThanOrEqual(EXCERPT_CHARS);
    expect(pageRules(s)).toBe('article');
  });

  it('measures a shop page', () => {
    document.head.innerHTML = `<script type="application/ld+json">{"@type":"Product","offers":{"@type":"Offer"}}</script>`;
    document.body.innerHTML = `
      <main><h1>Noise-cancelling headphones</h1>
        <p>Price: <span itemprop="price">$199.00</span></p>
        <button>Add to cart</button> <a href="/buy">Buy now</a>
        <ul><li>Was ₹16,999</li><li>Ships free</li></ul></main>`;
    const { signals: s } = pageGate(document);
    expect(s.ld_types).toEqual(['Product']);
    expect(s.buy_buttons).toBe(2);
    expect(s.prices).toBeGreaterThanOrEqual(2);
    expect(pageRules(s)).toBe('product_or_shop');
  });

  it('measures a feed of many posts', () => {
    document.body.innerHTML = `<main>${'<article><p><a href="/u">@user</a> short post about lunch and the weather today</p></article>'.repeat(12)}</main>`;
    const { signals: s } = pageGate(document);
    expect(s.posts).toBe(12);
    expect(pageRules(s)).toBe('feed_or_social');
  });

  it('reads pages built from bare divs and spans', () => {
    const line = 'This long-form post is rendered with divs and spans instead of paragraphs, like many web apps. ';
    document.body.innerHTML = `
      <div role="main">
        <div dir="auto"><span>${line}</span></div>
        <div dir="auto"><span>${line}${line}</span></div>
        <div dir="auto"><span>${line}</span><span>${line}</span></div>
        <div><span>Like</span> <span>Share</span></div>
      </div>`;
    const { signals: s, excerpt } = pageGate(document);
    expect(s.words).toBeGreaterThan(60);
    expect(excerpt).toContain('This long-form post is rendered with divs');
    expect(excerpt).not.toContain('Share');
  });
});

describe('page-check wire input', () => {
  it('bounds what is sent and drops anything unknown', () => {
    const g = boundGate({
      rules: 'unsure',
      excerpt: 'x'.repeat(5000),
      signals: { words: -5, prices: 1e12, link_density: 3, og_type: 'a'.repeat(200), ld_types: Array(30).fill('BlogPosting'), page_text: 'smuggled', has_article: 'yes' },
    })!;
    expect(g.excerpt).toHaveLength(1500);
    expect(g.signals).toMatchObject({ words: 0, prices: 1_000_000, link_density: 0, has_article: false });
    expect(g.signals.og_type).toHaveLength(60);
    expect(g.signals.ld_types).toHaveLength(10);
    expect(g.signals).not.toHaveProperty('page_text');
    expect(boundGate({ rules: 'other', signals: {} })).toBeUndefined();
    expect(boundGate(null)).toBeUndefined();
  });

  it('is part of the wire selection only when set', () => {
    const sel: StoredSelection = { kind: 'text', text: { target: 'x', format: 'prose' }, source: 'page' };
    expect(toWire(sel)).not.toHaveProperty('gate');
    expect(toWire({ ...sel, gate: { rules: 'article', signals: signals({ words: 10 }) } }).gate).toMatchObject({ rules: 'article', signals: { words: 10 } });
  });
});

describe('controller and the page check', () => {
  class MemKV implements KV {
    m = new Map<string, unknown>();
    async get(k: string) { return structuredClone(this.m.get(k)); }
    async set(k: string, v: unknown) { this.m.set(k, structuredClone(v)); }
    async remove(k: string) { this.m.delete(k); }
    async keys() { return [...this.m.keys()]; }
  }
  class FakeNative implements NativeSender {
    sent: { id: string; selection: unknown; reply: (m: HostMessage) => void }[] = [];
    explain(id: string, selection: unknown, onReply: (m: HostMessage) => void) { this.sent.push({ id, selection, reply: onReply }); }
    cancel() {}
  }
  const flush = () => new Promise((r) => setTimeout(r, 0));
  const gated: StoredSelection = {
    kind: 'text', text: { target: 'x', format: 'prose' }, source: 'page',
    page: { url: 'https://shop.example/item' }, gate: { rules: 'unsure', signals: signals() },
  };

  it('stores and reports the verdict on a refusal, then "explain anyway" sends without the check', async () => {
    const kv = new MemKV();
    const native = new FakeNative();
    const seen: [GateVerdict, string | undefined][] = [];
    let n = 0;
    const c = new Controller(kv, native, () => 1000, () => `r${++n}`, (_s, v, err) => seen.push([v, err?.code]));
    await c.start(1, gated);
    const verdict: GateVerdict = { kind: 'product_or_shop', probability: 0.9, by: 'model' };
    native.sent[0].reply({ type: 'error', id: 'r1', code: 'not_an_article', message: 'shop', gate: verdict });
    await flush();
    const s = (await kv.get(tabKey(1))) as TabState;
    expect(s).toMatchObject({ status: 'error', error: { code: 'not_an_article' }, gate: verdict });
    expect(seen).toEqual([[verdict, 'not_an_article']]);

    const { gate: _g, ...ungated } = s.selection!;
    await c.retry(1, ungated as StoredSelection, { kind: 'listed', by: 'you' });
    expect(native.sent).toHaveLength(2);
    expect(native.sent[1].selection).not.toHaveProperty('gate');
    expect(((await kv.get(tabKey(1))) as TabState).gate).toEqual({ kind: 'listed', by: 'you' });
    native.sent[1].reply({ type: 'result', id: 'r2', text: 'ok', model: 'm' });
    await flush();
    expect((await kv.get(tabKey(1))) as TabState).toMatchObject({ status: 'done', gate: { by: 'you' } });
  });
});
