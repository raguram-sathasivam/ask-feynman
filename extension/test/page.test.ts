import { beforeEach, describe, expect, it } from 'vitest';
import { extractSelection } from '../src/content/extract';
import { EARLIER_CHARS, LATER_CHARS, regionPageContext, textPageContext } from '../src/content/page';
import { boundPage, pageAddress, toWire } from '../src/shared/protocol';

function selectText(el: Element, needle: string) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = (n as Text).data.indexOf(needle);
    if (i >= 0) {
      const r = document.createRange();
      r.setStart(n, i);
      r.setEnd(n, i + needle.length);
      document.getSelection()!.removeAllRanges();
      document.getSelection()!.addRange(r);
      return;
    }
  }
  throw new Error('needle not found');
}

function textContext() {
  const x = extractSelection(document)!;
  return { x, page: textPageContext(document, x.blocks![0], x.blocks![1]) };
}

const ARTICLE = `
  <nav><p>Home · Pricing · Login</p></nav>
  <article>
    <h1>Understanding growth charts</h1>
    <p>A cumulative chart adds each week's sign-ups to the total so far.</p>
    <h2>Reading the curve</h2>
    <p>The slope shows how many people joined that week.</p>
    <p id="t">Between weeks 6 and 9 the line is flat. That means nobody new signed up.</p>
    <p>Next we compare this with the weekly chart.</p>
    <h2>Weekly view</h2>
    <p>Here each bar is one week on its own.</p>
    <p style="display:none">HIDDEN TEXT</p>
  </article>
  <aside><p>Related posts</p></aside>
  <footer><p>© 2026</p></footer>`;

beforeEach(() => {
  document.body.innerHTML = '';
  document.title = '';
  document.getSelection()?.removeAllRanges();
});

describe('text page context', () => {
  it('sends what came before and after the paragraph, not the paragraph twice', () => {
    document.title = 'Growth charts explained';
    document.body.innerHTML = ARTICLE;
    selectText(document.getElementById('t')!, 'the line is flat');
    const { x, page } = textContext();
    expect(x.before).toBe('Between weeks 6 and 9');
    expect(page.title).toBe('Growth charts explained');
    expect(page.trail).toEqual(['Understanding growth charts', 'Reading the curve']);
    expect(page.earlier).toBe(
      '# Understanding growth charts\n\nA cumulative chart adds each week\'s sign-ups to the total so far.\n\n## Reading the curve\n\nThe slope shows how many people joined that week.',
    );
    expect(page.later).toBe('Next we compare this with the weekly chart.\n\n## Weekly view\n\nHere each bar is one week on its own.');
    for (const s of [page.earlier, page.later]) {
      expect(s).not.toContain('nobody new');
      expect(s).not.toContain('Login');
      expect(s).not.toContain('Related posts');
      expect(s).not.toContain('HIDDEN');
    }
  });

  it('keeps the nearest text when the page is long, within the limits', () => {
    const para = (i: number) => `<p>Paragraph ${i}. ${'Filler words go here. '.repeat(30)}</p>`;
    document.body.innerHTML = `<main>${Array.from({ length: 60 }, (_, i) => para(i)).join('')}<p id="t">The target.</p>${Array.from({ length: 60 }, (_, i) => para(i + 100)).join('')}</main>`;
    selectText(document.getElementById('t')!, 'target');
    const { page } = textContext();
    expect(page.earlier!.length).toBeLessThanOrEqual(EARLIER_CHARS + 1);
    expect(page.later!.length).toBeLessThanOrEqual(LATER_CHARS + 1);
    expect(page.earlier!.endsWith('Paragraph 59. ' + 'Filler words go here. '.repeat(30).trim())).toBe(true);
    expect(page.later!.startsWith('Paragraph 100.')).toBe(true);
  });

  it('code: the surrounding prose is page context, the code block is local context', () => {
    document.body.innerHTML = `<article><h2>Loops</h2><p>We sum a list.</p><pre><code>total = 0\nfor x in xs:\n    total += x</code></pre><p>Then we print it.</p></article>`;
    selectText(document.querySelector('code')!, 'total += x');
    const { x, page } = textContext();
    expect(x.format).toBe('code');
    expect(x.before).toContain('for x in xs:');
    expect(page.earlier).toBe('## Loops\n\nWe sum a list.');
    expect(page.later).toBe('Then we print it.');
  });

  it('display math in a plain div does not pull its own block into the later text', () => {
    document.body.innerHTML = `<article><p>Before.</p><div class="eq"><math><mi>x</mi></math></div><p>After.</p></article>`;
    const p = textPageContext(document, document.querySelector('.eq')!, document.querySelector('.eq')!);
    expect(p.earlier).toBe('Before.');
    expect(p.later).toBe('After.');
  });
});

describe('region page context', () => {
  it('reads the text above and below the box, skipping what sits beside or inside it', () => {
    document.body.innerHTML = `<article>
      <h2 id="h">Sign-ups</h2>
      <p id="above">The chart below shows cumulative sign-ups.</p>
      <figure><figcaption id="inside">Figure 1</figcaption></figure>
      <p id="below">Weeks 6 to 9 are discussed next.</p></article>`;
    const boxes: Record<string, [number, number]> = { h: [0, 30], above: [40, 80], inside: [300, 320], below: [420, 460] };
    for (const [id, [top, bottom]] of Object.entries(boxes)) {
      document.getElementById(id)!.getBoundingClientRect = () => ({ top, bottom, left: 0, right: 500, width: 500, height: bottom - top, x: 0, y: top, toJSON() {} }) as DOMRect;
    }
    // The box was drawn at viewport y=100..400 while the page was scrolled by 0.
    const page = regionPageContext(document, { x: 10, y: 100, w: 400, h: 300 }, { x: 0, y: 0 });
    expect(page.earlier).toBe('## Sign-ups\n\nThe chart below shows cumulative sign-ups.');
    expect(page.later).toBe('Weeks 6 to 9 are discussed next.');
    expect(page.trail).toEqual(['Sign-ups']);
  });
});

describe('bounding', () => {
  it('only http(s) addresses, without query or fragment', () => {
    expect(pageAddress('https://example.com/a/b?token=secret#x')).toBe('https://example.com/a/b');
    expect(pageAddress('chrome-extension://abc/page.html')).toBe('');
    expect(pageAddress('file:///Users/me/notes.html')).toBe('');
    expect(pageAddress('about:srcdoc')).toBe('');
  });

  it('bounds every field and drops empty context', () => {
    const p = boundPage({
      title: '  A\n title ',
      url: 'http://127.0.0.1:8080/x?q=1',
      trail: ['', 'a', 'b', 'c', 'd', 'e', 'f', 'g'],
      earlier: 'x'.repeat(10_000),
      later: 'y'.repeat(10_000),
      system: 'ignored',
    })!;
    expect(p).toEqual({ title: 'A title', url: 'http://127.0.0.1:8080/x', trail: ['b', 'c', 'd', 'e', 'f', 'g'], earlier: 'x'.repeat(6000), later: 'y'.repeat(2000) });
    expect(boundPage({})).toBeUndefined();
    expect(boundPage('nope')).toBeUndefined();
  });

  it('toWire carries only known page fields', () => {
    const w = toWire({ kind: 'text', text: { target: 't', format: 'prose' }, source: 'page', page: { title: 'T', extra: 1 } as never });
    expect(w.page).toEqual({ title: 'T' });
  });
});
