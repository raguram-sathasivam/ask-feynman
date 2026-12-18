// A deliberately small Markdown renderer for model output. It builds DOM
// nodes with createElement/textContent only — never innerHTML — so any HTML,
// script or link in the model's answer is displayed as inert text.
// ```diagram blocks are handed to diagram.ts, which draws them the same way.

import { parseDiagram, renderDiagram, type Diagram } from './diagram';
import { texToText } from './mathtext';

type Inline = { kind: 'text' | 'code' | 'strong' | 'em'; text: string };

export function parseInline(src: string): Inline[] {
  const out: Inline[] = [];
  const re = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|(?<![\w*])\*([^*\s][^*\n]*?)(?<!\s)\*(?![\w*])|(?<![\w])_([^_\s][^_\n]*?)_(?![\w])/g;
  let last = 0;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m.index > last) out.push({ kind: 'text', text: src.slice(last, m.index) });
    if (m[2] !== undefined) out.push({ kind: 'code', text: m[2].trim() || m[2] });
    else if (m[3] !== undefined || m[4] !== undefined) out.push({ kind: 'strong', text: m[3] ?? m[4] });
    else out.push({ kind: 'em', text: m[5] ?? m[6] });
    last = re.lastIndex;
  }
  if (last < src.length) out.push({ kind: 'text', text: src.slice(last) });
  return out;
}

/** Inline TeX becomes readable symbols, except inside `code` spans. */
function readableMath(src: string): string {
  return src.split(/(`+[^`]*?`+)/).map((piece, i) => (i % 2 ? piece : texToText(piece))).join('');
}

function appendInline(doc: Document, parent: HTMLElement, src: string) {
  for (const part of parseInline(readableMath(src))) {
    if (part.kind === 'text') {
      parent.appendChild(doc.createTextNode(part.text));
      continue;
    }
    const el = doc.createElement(part.kind === 'code' ? 'code' : part.kind);
    el.textContent = part.text;
    parent.appendChild(el);
  }
}

export type Block =
  | { kind: 'p'; text: string }
  | { kind: 'h'; level: number; text: string }
  | { kind: 'ul' | 'ol'; items: string[]; start?: number }
  | { kind: 'code'; lang: string; text: string }
  | { kind: 'diagram'; diagram: Diagram | null }
  | { kind: 'diagram-pending' } // still being written
  | { kind: 'table'; head: string[]; align: ('left' | 'right' | 'center' | '')[]; rows: string[][] }
  | { kind: 'quote'; text: string }
  | { kind: 'hr' };

const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const isTableStart = (lines: string[], i: number) => lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-');

function cells(line: string): string[] {
  const t = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|')).slice(0, 20);
}

/** `partial`: the text is an answer still being written, so its last block may be unfinished. */
export function parseBlocks(src: string, partial = false): Block[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;
  const isBlank = (l: string) => l.trim() === '';
  while (i < lines.length) {
    const line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }
    const fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith(fence[1])) body.push(lines[i++]);
      const open = i >= lines.length;
      i++;
      if (fence[2].toLowerCase() === 'diagram' && open && partial) blocks.push({ kind: 'diagram-pending' });
      else if (fence[2].toLowerCase() === 'diagram') blocks.push({ kind: 'diagram', diagram: parseDiagram(body.join('\n')) });
      else blocks.push({ kind: 'code', lang: fence[2], text: body.join('\n') });
      continue;
    }
    if (isTableStart(lines, i)) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : /^:-/.test(c) ? 'left' : '') as 'left' | 'right' | 'center' | '');
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && !isBlank(lines[i]) && lines[i].includes('|') && rows.length < 60) rows.push(cells(lines[i++]));
      blocks.push({ kind: 'table', head, align, rows });
      continue;
    }
    const h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      blocks.push({ kind: 'h', level: h[1].length, text: h[2] });
      i++;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ kind: 'hr' });
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push({ kind: 'quote', text: body.join(' ') });
      continue;
    }
    const ul = /^\s*[-*+]\s+/;
    const ol = /^\s*(\d+)[.)]\s+/;
    if (ul.test(line) || ol.test(line)) {
      const ordered = ol.test(line);
      const re = ordered ? ol : ul;
      const items: string[] = [];
      const start = ordered ? Number(line.match(ol)![1]) : undefined;
      while (i < lines.length && !isBlank(lines[i])) {
        if (re.test(lines[i])) items.push(lines[i].replace(re, ''));
        else if (items.length && /^\s+/.test(lines[i])) items[items.length - 1] += ' ' + lines[i].trim();
        else break;
        i++;
      }
      blocks.push(ordered ? { kind: 'ol', items, start } : { kind: 'ul', items });
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && !isBlank(lines[i]) && !/^\s*(```|~~~|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[i]) && !isTableStart(lines, i)) para.push(lines[i++].trim());
    if (para.length === 0) para.push(lines[i++].trim());
    blocks.push({ kind: 'p', text: para.join(' ') });
  }
  return blocks;
}

/**
 * Render Markdown into a DocumentFragment of inert elements. Diagrams are
 * drawn `width` px wide; with `partial`, an unfinished diagram shows a placeholder.
 */
export function renderMarkdown(doc: Document, src: string, opts: { width?: number; partial?: boolean } = {}): DocumentFragment {
  const frag = doc.createDocumentFragment();
  for (const b of parseBlocks(src, opts.partial)) {
    switch (b.kind) {
      case 'diagram-pending': {
        const p = doc.createElement('p');
        p.className = 'diagram-pending';
        p.textContent = 'Drawing a diagram…';
        frag.appendChild(p);
        break;
      }
      case 'p': {
        const p = doc.createElement('p');
        appendInline(doc, p, b.text);
        frag.appendChild(p);
        break;
      }
      case 'h': {
        // Answers live under the panel's own h2, so model headings start at h3.
        const el = doc.createElement(`h${Math.min(6, b.level + 2)}`);
        appendInline(doc, el, b.text);
        if (/^reading on\b/i.test(b.text.trim())) el.className = 'reading-on';
        frag.appendChild(el);
        break;
      }
      case 'diagram': {
        if (b.diagram) {
          frag.appendChild(renderDiagram(doc, b.diagram, opts.width ?? 320));
        } else {
          const p = doc.createElement('p');
          p.className = 'diagram-missing';
          p.textContent = 'A diagram was suggested here but was not in a format the panel can draw.';
          frag.appendChild(p);
        }
        break;
      }
      case 'table': {
        const wrapEl = doc.createElement('div');
        wrapEl.className = 'table-wrap';
        wrapEl.tabIndex = 0;
        const table = doc.createElement('table');
        const row = (cellsIn: string[], tag: 'th' | 'td', n: number) => {
          const tr = doc.createElement('tr');
          for (let c = 0; c < n; c++) {
            const cell = doc.createElement(tag);
            if (b.align[c]) cell.className = `al-${b.align[c]}`;
            appendInline(doc, cell, cellsIn[c] ?? '');
            tr.appendChild(cell);
          }
          return tr;
        };
        const n = b.head.length;
        const thead = doc.createElement('thead');
        thead.appendChild(row(b.head, 'th', n));
        const tbody = doc.createElement('tbody');
        for (const r of b.rows) tbody.appendChild(row(r, 'td', n));
        table.append(thead, tbody);
        wrapEl.appendChild(table);
        frag.appendChild(wrapEl);
        break;
      }
      case 'ul':
      case 'ol': {
        const list = doc.createElement(b.kind);
        if (b.kind === 'ol' && b.start && b.start !== 1) list.setAttribute('start', String(b.start));
        for (const item of b.items) {
          const li = doc.createElement('li');
          appendInline(doc, li, item);
          list.appendChild(li);
        }
        frag.appendChild(list);
        break;
      }
      case 'code': {
        const pre = doc.createElement('pre');
        const code = doc.createElement('code');
        code.textContent = b.text;
        if (b.lang) pre.dataset.lang = b.lang;
        pre.tabIndex = 0;
        pre.appendChild(code);
        frag.appendChild(pre);
        break;
      }
      case 'quote': {
        const q = doc.createElement('blockquote');
        appendInline(doc, q, b.text);
        frag.appendChild(q);
        break;
      }
      case 'hr':
        frag.appendChild(doc.createElement('hr'));
        break;
    }
  }
  return frag;
}
