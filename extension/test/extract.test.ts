import katex from 'katex';
import { beforeEach, describe, expect, it } from 'vitest';
import { CONTEXT_CHARS, extractSelection } from '../src/content/extract';

function select(startNode: Node, startOffset: number, endNode: Node, endOffset: number) {
  const r = document.createRange();
  r.setStart(startNode, startOffset);
  r.setEnd(endNode, endOffset);
  const s = document.getSelection()!;
  s.removeAllRanges();
  s.addRange(r);
}

function selectText(el: Element, needle: string) {
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const i = (n as Text).data.indexOf(needle);
    if (i >= 0) return select(n, i, n, i + needle.length);
  }
  throw new Error('needle not found: ' + needle);
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.getSelection()?.removeAllRanges();
});

describe('prose', () => {
  it('keeps the exact target separate from nearby context', () => {
    document.body.innerHTML = `<article><h2>Growth</h2><p>Sign-ups rose in March. The curve then went flat for two weeks. After that it rose again.</p></article>`;
    selectText(document.querySelector('p')!, 'The curve then went flat for two weeks.');
    const x = extractSelection(document)!;
    expect(x.target).toBe('The curve then went flat for two weeks.');
    expect(x.before).toBe('Sign-ups rose in March.');
    expect(x.after).toBe('After that it rose again.');
    expect(x.format).toBe('prose');
    expect(x.blocks?.[0]).toBe(document.querySelector('p'));
  });

  it('never sends the whole article as context', () => {
    const para = (i: number) => `<p>${`Paragraph ${i} filler sentence. `.repeat(60)}</p>`;
    document.body.innerHTML = `<article>${Array.from({ length: 40 }, (_, i) => para(i)).join('')}<p id="t">Short target phrase here.</p>${Array.from({ length: 40 }, (_, i) => para(i + 50)).join('')}</article>`;
    selectText(document.getElementById('t')!, 'target phrase');
    const x = extractSelection(document)!;
    expect(x.target).toBe('target phrase');
    expect(x.before.length).toBeLessThanOrEqual(CONTEXT_CHARS + 1);
    expect(x.after.length).toBeLessThanOrEqual(CONTEXT_CHARS + 1);
    expect(document.body.textContent!.length).toBeGreaterThan(100_000);
  });

  it('skips script, style and hidden text', () => {
    document.body.innerHTML = `<p id="p">Visible <script>evil()</script><span style="display:none">HIDDEN</span>words here</p>`;
    const p = document.getElementById('p')!;
    select(p, 0, p, p.childNodes.length);
    expect(extractSelection(document)!.target).toBe('Visible words here');
  });

  it('returns null with no selection', () => {
    document.body.innerHTML = '<p>text</p>';
    expect(extractSelection(document)).toBeNull();
  });

  it('reads selections inside a textarea', () => {
    document.body.innerHTML = '<textarea id="t">alpha beta gamma</textarea>';
    const t = document.getElementById('t') as HTMLTextAreaElement;
    t.focus();
    t.setSelectionRange(6, 10);
    const x = extractSelection(document)!;
    expect(x.target).toBe('beta');
    expect(x.before).toBe('alpha ');
  });
});

describe('code', () => {
  const src = 'def total(xs):\n    acc = 0\n    for x in xs:\n        acc += x\n    return acc\n';
  it('preserves indentation and line breaks, with surrounding lines as context', () => {
    document.body.innerHTML = `<pre><code class="language-python"></code></pre>`;
    const code = document.querySelector('code')!;
    code.textContent = src;
    const text = code.firstChild as Text;
    const start = src.indexOf('    for x');
    const end = src.indexOf('    return');
    select(text, start, text, end);
    const x = extractSelection(document)!;
    expect(x.target).toBe('    for x in xs:\n        acc += x');
    expect(x.format).toBe('code');
    expect(x.language).toBe('python');
    expect(x.before).toBe('def total(xs):\n    acc = 0\n');
    expect(x.after).toBe('    return acc\n');
  });

  it('handles syntax-highlighted spans', () => {
    document.body.innerHTML = `<pre class="lang-js"><span class="kw">if</span> (n &gt; 0) {\n  <span class="fn">step</span>(n);\n}</pre>`;
    const pre = document.querySelector('pre')!;
    select(pre, 0, pre, pre.childNodes.length);
    const x = extractSelection(document)!;
    expect(x.target).toBe('if (n > 0) {\n  step(n);\n}');
    expect(x.language).toBe('js');
  });
});

describe('math', () => {
  it('KaTeX: a selected term is the target, the enclosing TeX is context, no duplication', () => {
    document.body.innerHTML = `<p id="p">We get ${katex.renderToString('E = mc^2')} for any mass.</p>`;
    const html = document.querySelector('.katex-html')!;
    // select the visible "m" glyph
    const walker = document.createTreeWalker(html, NodeFilter.SHOW_TEXT);
    let m: Text | null = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data === 'm') m = n as Text;
    select(m!, 0, m!, 1);
    const x = extractSelection(document)!;
    expect(x.format).toBe('math');
    expect(x.target).toBe('m');
    expect(x.notation).toBe('E = mc^2');
    expect(x.before).toBe('We get');
    expect(x.after).toBe('for any mass.');
  });

  it('KaTeX: selecting across prose and math uses TeX once', () => {
    document.body.innerHTML = `<p id="p">Energy is ${katex.renderToString('E = mc^2')} always.</p>`;
    const p = document.getElementById('p')!;
    select(p, 0, p, p.childNodes.length);
    const x = extractSelection(document)!;
    expect(x.target).toBe('Energy is $E = mc^2$ always.');
    expect(x.target.match(/mc/g)!.length).toBe(1);
  });

  it('MathJax v3 assistive MathML', () => {
    document.body.innerHTML = `<p>Then <mjx-container class="MathJax" jax="CHTML"><mjx-math aria-hidden="true"><mjx-mi>a</mjx-mi><mjx-mo>+</mjx-mo><mjx-mi>b</mjx-mi></mjx-math><mjx-assistive-mml><math><mi>a</mi><mo>+</mo><mi>b</mi></math></mjx-assistive-mml></mjx-container> holds.</p>`;
    const p = document.querySelector('p')!;
    select(p, 0, p, p.childNodes.length);
    const x = extractSelection(document)!;
    expect(x.target).toBe('Then $a + b$ holds.');
  });

  it('native MathML with TeX annotation', () => {
    document.body.innerHTML = `<p>So <math><semantics><mrow><msup><mi>x</mi><mn>2</mn></msup></mrow><annotation encoding="application/x-tex">x^2</annotation></semantics></math> grows.</p>`;
    const p = document.querySelector('p')!;
    select(p, 0, p, p.childNodes.length);
    expect(extractSelection(document)!.target).toBe('So $x^2$ grows.');
  });

  it('MathJax v2 script source', () => {
    document.body.innerHTML = `<p>Use <span class="MathJax" id="MathJax-Element-1-Frame">∫f</span><script type="math/tex" id="MathJax-Element-1">\\int f\\,dx</script> here.</p>`;
    const p = document.querySelector('p')!;
    select(p, 0, p, p.childNodes.length);
    expect(extractSelection(document)!.target).toBe('Use $\\int f\\,dx$ here.');
  });
});
