// Text selection extraction, injected on demand into the frame where the
// reader selected text. It returns the exact selection as the target plus a
// bounded amount of context from the enclosing block, kept separate. The
// wider page around that block is read by page.ts.

export const CONTEXT_CHARS = 1200;
export const TARGET_CHARS = 8000;

export interface Extracted {
  target: string;
  before: string;
  after: string;
  format: 'prose' | 'code' | 'math';
  language?: string;
  notation?: string;
  truncated?: boolean;
  /** The blocks holding the start and end of the selection; not serializable, stripped before sending. */
  blocks?: [Element, Element];
}

const MATH_SELECTOR = '.katex, mjx-container, .MathJax, .MathJax_Display, .MathJax_SVG, math';
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'IFRAME', 'OBJECT', 'BUTTON', 'SELECT', 'CANVAS']);
const BLOCK_TAGS = new Set([
  'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION', 'FIGURE', 'FOOTER',
  'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION',
  'TABLE', 'TR', 'UL', 'CAPTION', 'DETAILS', 'SUMMARY',
]);
const CONTEXT_BLOCK = 'p, li, td, th, dd, dt, blockquote, figcaption, pre, h1, h2, h3, h4, h5, h6, caption, summary';

function el(n: Node | null): Element | null {
  return !n ? null : n.nodeType === Node.ELEMENT_NODE ? (n as Element) : n.parentElement;
}

/** The outermost math container around a node, if any. */
export function mathContainer(n: Node | null): Element | null {
  let found: Element | null = el(n)?.closest(MATH_SELECTOR) ?? null;
  while (found) {
    const outer: Element | null = found.parentElement?.closest(MATH_SELECTOR) ?? null;
    if (!outer) break;
    found = outer;
  }
  return found;
}

function linearizeMathML(math: Element): string {
  const parts: string[] = [];
  const walk = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      const t = n.textContent?.trim();
      if (t) parts.push(t);
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (n as Element).localName;
    if (tag === 'annotation' || tag === 'annotation-xml') return;
    n.childNodes.forEach(walk);
  };
  walk(math);
  return parts.join(' ');
}

/** Accessible notation for a math container: TeX when available, else MathML text. */
export function mathNotation(c: Element): string {
  const tex = c.querySelector('annotation[encoding="application/x-tex"], annotation[encoding="TeX"]');
  if (tex?.textContent?.trim()) return tex.textContent.trim();
  const dataLatex = c.getAttribute('data-latex') ?? c.querySelector('[data-latex]')?.getAttribute('data-latex');
  if (dataLatex) return dataLatex.trim();
  // MathJax v2 keeps the source in a sibling <script type="math/tex">.
  let sib = c.nextElementSibling;
  while (sib && /MathJax/.test(sib.className) && sib.tagName !== 'SCRIPT') sib = sib.nextElementSibling;
  if (sib?.tagName === 'SCRIPT' && /^math\/tex/.test(sib.getAttribute('type') ?? '')) return (sib.textContent ?? '').trim();
  const math = c.localName === 'math' ? c : c.querySelector('math');
  if (math) {
    const alt = math.getAttribute('alttext');
    if (alt?.trim()) return alt.trim();
    const lin = linearizeMathML(math);
    if (lin) return lin;
  }
  return (c.getAttribute('aria-label') ?? c.textContent ?? '').trim();
}

/** Visible text of math, excluding the accessibility copies, so nothing is duplicated. */
function isAssistive(e: Element): boolean {
  return e.matches('.katex-mathml, mjx-assistive-mml, annotation, annotation-xml, .MJX_Assistive_MathML, script');
}

function hidden(e: Element): boolean {
  if (e.hasAttribute('hidden')) return true;
  try {
    const cs = e.ownerDocument.defaultView?.getComputedStyle(e);
    return cs?.display === 'none' || cs?.visibility === 'hidden';
  } catch {
    return false; // some engines cannot style foreign (e.g. MathML) elements
  }
}

interface Walk {
  out: string[];
  mathChars: number;
}

/**
 * Serialize the part of the DOM covered by `range`. Math containers become
 * their notation once (wrapped in $…$); <pre> text keeps its whitespace;
 * other whitespace collapses as the browser renders it.
 */
export function serializeRange(range: Range, opts: { visibleMathOnly?: boolean } = {}): { text: string; mathChars: number } {
  const w: Walk = { out: [], mathChars: 0 };
  const clip = (t: Text) => {
    let s = t.data;
    if (t === range.endContainer) s = s.slice(0, range.endOffset);
    if (t === range.startContainer) s = s.slice(range.startOffset);
    return s;
  };
  const inPre = (n: Node) => !!el(n)?.closest('pre, textarea, code[style*="pre"]') || isPreStyled(el(n));
  const emitText = (t: Text) => {
    const s = clip(t);
    if (!s) return;
    w.out.push(inPre(t) ? s : s.replace(/[ \t\r\n\f]+/g, ' '));
  };
  const visit = (n: Node) => {
    if (n.nodeType === Node.TEXT_NODE) {
      emitText(n as Text);
      return;
    }
    if (n.nodeType !== Node.ELEMENT_NODE) return;
    const e = n as Element;
    if (SKIP_TAGS.has(e.tagName) || hidden(e)) return;
    if (opts.visibleMathOnly && isAssistive(e)) return;
    if (!opts.visibleMathOnly && e.matches(MATH_SELECTOR) && mathContainer(e) === e) {
      const tex = mathNotation(e);
      if (tex) {
        w.out.push(`${MARK}$${tex}$${MARK}`);
        w.mathChars += tex.length;
      }
      return;
    }
    if (e.tagName === 'BR') {
      w.out.push('\n');
      return;
    }
    if (e.tagName === 'TD' || e.tagName === 'TH') w.out.push('\t');
    const block = BLOCK_TAGS.has(e.tagName);
    if (block) w.out.push('\n');
    for (const c of Array.from(e.childNodes)) if (range.intersectsNode(c)) visit(c);
    if (block) w.out.push('\n');
  };
  const root = range.commonAncestorContainer;
  if (root.nodeType === Node.TEXT_NODE) emitText(root as Text);
  else for (const c of Array.from(root.childNodes)) if (range.intersectsNode(c)) visit(c);
  return { text: tidy(w.out.join('')), mathChars: w.mathChars };
}

function isPreStyled(e: Element | null): boolean {
  if (!e) return false;
  let ws = '';
  try {
    ws = e.ownerDocument.defaultView?.getComputedStyle(e).whiteSpace ?? '';
  } catch {
    /* ignore */
  }
  return ws === 'pre' || ws === 'pre-wrap' || ws === 'break-spaces';
}

// Flanks inline math so the spaces around it collapse to exactly one.
const MARK = '\u0001';

/** Normalise line structure without touching indentation inside lines. */
function tidy(s: string): string {
  return s
    .replace(/[ ]*\u0001+[ ]*/g, (m, off: number, all: string) => (off === 0 || off + m.length === all.length ? '' : ' '))
    .replace(/ ?\u0001+ ?/g, ' ')
    .replace(/[ \t]*\n[ \t]*(?=\n)/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '')
    .replace(/^ (?=\S)/, '')
    .replace(/(?<=\S) $/, '');
}

export function keepEnd(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(s.length - max);
  const sp = cut.search(/\s/);
  return '…' + (sp >= 0 && sp < 40 ? cut.slice(sp + 1) : cut);
}

export function keepStart(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.search(/\s\S*$/);
  return (sp > max - 40 ? cut.slice(0, sp) : cut) + '…';
}

function rangeText(doc: Document, startNode: Node, startOffset: number, endNode: Node, endOffset: number): string {
  const r = doc.createRange();
  try {
    r.setStart(startNode, startOffset);
    r.setEnd(endNode, endOffset);
  } catch {
    return '';
  }
  return serializeRange(r).text;
}

/** Text of `block` before (or after) node `n`, excluding `n` itself. */
function besideNode(doc: Document, block: Element, n: Node, side: 'before' | 'after'): string {
  const r = doc.createRange();
  try {
    if (side === 'before') {
      r.setStart(block, 0);
      r.setEndBefore(n);
    } else {
      r.setStartAfter(n);
      r.setEnd(block, block.childNodes.length);
    }
  } catch {
    return '';
  }
  return serializeRange(r).text;
}

function languageOf(e: Element | null): string | undefined {
  for (let cur = e; cur; cur = cur.parentElement) {
    const m = (cur.getAttribute('class') ?? '').match(/(?:^|\s)(?:language|lang)-([\w+#.-]+)/);
    if (m) return m[1].slice(0, 40);
    if (cur.tagName === 'PRE') break;
  }
  return undefined;
}

function fromTextControl(doc: Document): Extracted | null {
  const a = doc.activeElement as HTMLTextAreaElement | HTMLInputElement | null;
  if (!a || !(a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && /^(text|search|url)$/i.test((a as HTMLInputElement).type)))) return null;
  const s = a.selectionStart ?? 0;
  const e = a.selectionEnd ?? 0;
  if (e <= s) return null;
  const v = a.value;
  return {
    target: v.slice(s, e),
    before: keepEnd(v.slice(Math.max(0, s - CONTEXT_CHARS * 2), s), CONTEXT_CHARS),
    after: keepStart(v.slice(e, e + CONTEXT_CHARS * 2), CONTEXT_CHARS),
    format: a.tagName === 'TEXTAREA' && /^\s{2,}\S/m.test(v.slice(s, e)) ? 'code' : 'prose',
    blocks: [a, a],
  };
}

function limitTarget(x: Extracted): Extracted {
  if (x.target.length > TARGET_CHARS) {
    x.target = x.target.slice(0, TARGET_CHARS);
    x.truncated = true;
  }
  return x;
}

/** Extract the current selection in `doc`, or null if nothing is selected. */
export function extractSelection(doc: Document = document): Extracted | null {
  const control = fromTextControl(doc);
  if (control) return limitTarget(control);

  const sel = doc.getSelection();
  if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
  const range = sel.getRangeAt(0);

  // Case 1: the selection sits inside a single rendered expression.
  const mStart = mathContainer(range.startContainer);
  const mEnd = mathContainer(range.endContainer);
  if (mStart && mStart === mEnd) {
    const whole = mathNotation(mStart);
    const visible = serializeRange(range, { visibleMathOnly: true }).text.replace(/\s+/g, ' ').trim();
    const block = mStart.parentElement?.closest(CONTEXT_BLOCK) ?? mStart.parentElement;
    const before = block ? besideNode(doc, block, mStart, 'before') : '';
    const after = block ? besideNode(doc, block, mStart, 'after') : '';
    const wholeSelected = !visible || visible === serializeVisible(doc, mStart);
    return limitTarget({
      target: wholeSelected ? whole : visible,
      notation: wholeSelected ? undefined : whole,
      before: keepEnd(before, CONTEXT_CHARS),
      after: keepStart(after, CONTEXT_CHARS),
      format: 'math',
      blocks: [block ?? mStart, block ?? mStart],
    });
  }

  // Case 2: code.
  const pre = el(range.commonAncestorContainer)?.closest('pre') ?? null;
  const code = pre ?? el(range.commonAncestorContainer)?.closest('code') ?? null;
  if (code) {
    const target = range.toString();
    if (target.trim()) {
      const full = code.textContent ?? '';
      const before = rangeTextRaw(doc, code, 0, range.startContainer, range.startOffset);
      const after = rangeTextRaw(doc, range.endContainer, range.endOffset, code, code.childNodes.length);
      const isBlock = !!pre || full.includes('\n');
      if (isBlock) {
        return limitTarget({
          target: target.replace(/^\n+|\n+$/g, ''),
          before: keepLinesEnd(before, CONTEXT_CHARS),
          after: keepLinesStart(after, CONTEXT_CHARS),
          format: 'code',
          language: languageOf(el(range.startContainer) ?? code),
          blocks: [code, code],
        });
      }
    }
  }

  // Case 3: prose (may include inline math, rendered once as notation).
  const { text: target, mathChars } = serializeRange(range);
  if (!target.trim()) return null;
  const startEl = el(range.startContainer);
  const endEl = el(range.endContainer);
  const startBlock = mathContainer(startEl)?.parentElement?.closest(CONTEXT_BLOCK) ?? startEl?.closest(CONTEXT_BLOCK) ?? startEl?.parentElement;
  const endBlock = mathContainer(endEl)?.parentElement?.closest(CONTEXT_BLOCK) ?? endEl?.closest(CONTEXT_BLOCK) ?? endEl?.parentElement;
  const before = startBlock ? rangeText(doc, startBlock, 0, range.startContainer, range.startOffset) : '';
  const after = endBlock ? rangeText(doc, range.endContainer, range.endOffset, endBlock, endBlock.childNodes.length) : '';
  const anchorStart = startBlock ?? startEl;
  const anchorEnd = endBlock ?? endEl;
  return limitTarget({
    target,
    before: keepEnd(before.trim(), CONTEXT_CHARS),
    after: keepStart(after.trim(), CONTEXT_CHARS),
    format: mathChars > 0 && mathChars / target.length > 0.5 ? 'math' : 'prose',
    ...(anchorStart && anchorEnd ? { blocks: [anchorStart, anchorEnd] as [Element, Element] } : {}),
  });
}

function serializeVisible(doc: Document, c: Element): string {
  const r = doc.createRange();
  r.selectNodeContents(c);
  return serializeRange(r, { visibleMathOnly: true }).text.replace(/\s+/g, ' ').trim();
}

function rangeTextRaw(doc: Document, sn: Node, so: number, en: Node, eo: number): string {
  const r = doc.createRange();
  try {
    r.setStart(sn, so);
    r.setEnd(en, eo);
  } catch {
    return '';
  }
  return r.toString();
}

function keepLinesEnd(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(s.length - max);
  const nl = cut.indexOf('\n');
  return nl >= 0 ? cut.slice(nl + 1) : cut;
}

function keepLinesStart(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const nl = cut.lastIndexOf('\n');
  return nl >= 0 ? cut.slice(0, nl) : cut;
}
