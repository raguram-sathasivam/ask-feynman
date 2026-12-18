// Diagrams in model answers. The model may write a ```diagram block holding
// one JSON object in a small fixed format (see backend/internal/feynman). It is
// parsed strictly into the types below and drawn as SVG with createElementNS
// and textContent only: no markup, links, styles or ids come from the model.
// Anything that does not fit the format is refused, never drawn approximately.

export interface FlowDiagram {
  type: 'flow';
  caption: string;
  direction: 'down' | 'right';
  nodes: { id: string; label: string }[];
  edges: { from: string; to: string; label: string }[];
}
export interface LineDiagram {
  type: 'line';
  caption: string;
  x: string;
  y: string;
  series: { name: string; points: [number, number][] }[];
  marks: { x: number; label: string }[];
  spans: { from: number; to: number; label: string }[];
}
export interface BarDiagram {
  type: 'bar';
  caption: string;
  y: string;
  bars: { label: string; value: number }[];
}
export interface ScaleDiagram {
  type: 'scale';
  caption: string;
  min: number;
  max: number;
  points: { value: number; label: string }[];
  spans: { from: number; to: number; label: string }[];
}
export type Diagram = FlowDiagram | LineDiagram | BarDiagram | ScaleDiagram;

export const DIAGRAM_LIMITS = { label: 60, caption: 160, nodes: 10, edges: 14, series: 4, points: 50, bars: 12, scalePoints: 10, marks: 6, spans: 4 };

// ---------- parsing ----------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) < 1e15 ? v : null);
function label(v: unknown, max: number = DIAGRAM_LIMITS.label): string {
  if (typeof v !== 'string' && typeof v !== 'number') return '';
  const s = String(v).replace(/\s+/g, ' ').trim();
  const chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : s;
}
const list = (v: unknown, max: number): unknown[] => (Array.isArray(v) ? v.slice(0, max) : []);

function ranges(v: unknown): { from: number; to: number; label: string }[] {
  return list(v, DIAGRAM_LIMITS.spans)
    .filter(isObj)
    .map((s) => ({ from: num(s.from), to: num(s.to), label: label(s.label) }))
    .filter((s): s is { from: number; to: number; label: string } => s.from !== null && s.to !== null && s.from !== s.to)
    .map((s) => ({ ...s, from: Math.min(s.from, s.to), to: Math.max(s.from, s.to) }));
}

/** Parse a diagram block; null when it is not exactly one supported diagram. */
export function parseDiagram(src: string): Diagram | null {
  if (src.length > 20_000) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(src);
  } catch {
    return null;
  }
  if (!isObj(raw)) return null;
  const caption = label(raw.caption, DIAGRAM_LIMITS.caption);
  switch (raw.type) {
    case 'flow': {
      const nodes: FlowDiagram['nodes'] = [];
      for (const n of list(raw.nodes, DIAGRAM_LIMITS.nodes)) {
        if (!isObj(n)) continue;
        const id = label(n.id, 40);
        const text = label(n.label) || id;
        if (id && !nodes.some((m) => m.id === id)) nodes.push({ id, label: text });
      }
      const ids = new Set(nodes.map((n) => n.id));
      const edges = list(raw.edges, DIAGRAM_LIMITS.edges)
        .filter(isObj)
        .map((e) => ({ from: label(e.from, 40), to: label(e.to, 40), label: label(e.label) }))
        .filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
      if (nodes.length < 2 || edges.length === 0) return null;
      return { type: 'flow', caption, direction: raw.direction === 'right' ? 'right' : 'down', nodes, edges };
    }
    case 'line': {
      const series = list(raw.series, DIAGRAM_LIMITS.series)
        .filter(isObj)
        .map((s) => ({
          name: label(s.name),
          points: list(s.points, DIAGRAM_LIMITS.points)
            .map((p) => (Array.isArray(p) && p.length === 2 ? [num(p[0]), num(p[1])] : [null, null]))
            .filter((p): p is [number, number] => p[0] !== null && p[1] !== null)
            .sort((a, b) => a[0] - b[0]),
        }))
        .filter((s) => s.points.length >= 2);
      if (series.length === 0) return null;
      const marks = list(raw.marks, DIAGRAM_LIMITS.marks)
        .filter(isObj)
        .map((m) => ({ x: num(m.x), label: label(m.label) }))
        .filter((m): m is { x: number; label: string } => m.x !== null);
      return { type: 'line', caption, x: label(raw.x), y: label(raw.y), series, marks, spans: ranges(raw.spans) };
    }
    case 'bar': {
      const bars = list(raw.bars, DIAGRAM_LIMITS.bars)
        .filter(isObj)
        .map((b) => ({ label: label(b.label), value: num(b.value) }))
        .filter((b): b is { label: string; value: number } => b.value !== null);
      if (bars.length === 0) return null;
      return { type: 'bar', caption, y: label(raw.y), bars };
    }
    case 'scale': {
      const min = num(raw.min);
      const max = num(raw.max);
      if (min === null || max === null || !(max > min)) return null;
      const inside = (v: number) => v >= min && v <= max;
      const points = list(raw.points, DIAGRAM_LIMITS.scalePoints)
        .filter(isObj)
        .map((p) => ({ value: num(p.value), label: label(p.label) }))
        .filter((p): p is { value: number; label: string } => p.value !== null && inside(p.value));
      const spans = ranges(raw.spans).filter((s) => inside(s.from) && inside(s.to));
      if (points.length === 0 && spans.length === 0) return null;
      return { type: 'scale', caption, min, max, points, spans };
    }
    default:
      return null;
  }
}

// ---------- drawing helpers ----------

const SVG = 'http://www.w3.org/2000/svg';
const FONT = 12;
const CHAR_W = FONT * 0.6; // generous average glyph width for system-ui
let uid = 0;

type Attrs = Record<string, string | number>;

class Canvas {
  readonly svg: SVGSVGElement;
  constructor(
    readonly doc: Document,
    readonly width: number,
  ) {
    this.svg = doc.createElementNS(SVG, 'svg');
  }
  el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Attrs, parent: Element = this.svg): SVGElementTagNameMap[K] {
    const e = this.doc.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(typeof v === 'number' ? round(v) : v));
    parent.appendChild(e);
    return e;
  }
  text(x: number, y: number, s: string, cls: string, anchor: 'start' | 'middle' | 'end' = 'start', parent?: Element) {
    const t = this.el('text', { x, y, class: cls, 'text-anchor': anchor }, parent);
    t.textContent = s;
    return t;
  }
  /** Multi-line text centred on (x, yTop + lines). */
  lines(x: number, yTop: number, rows: string[], cls: string, anchor: 'start' | 'middle' | 'end' = 'middle') {
    const t = this.el('text', { x, y: yTop, class: cls, 'text-anchor': anchor });
    rows.forEach((r, i) => {
      const span = this.el('tspan', { x, dy: i === 0 ? FONT : FONT * 1.25 }, t);
      span.textContent = r;
    });
    return t;
  }
  arrowMarker(): string {
    const id = `af-arrow-${++uid}`;
    const defs = this.el('defs', {});
    const m = this.el('marker', { id, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' }, defs);
    this.el('path', { d: 'M0,0 L10,5 L0,10 z', class: 'dg-arrow' }, m);
    return id;
  }
  finish(height: number): SVGSVGElement {
    this.svg.setAttribute('viewBox', `0 0 ${round(this.width)} ${round(height)}`);
    this.svg.setAttribute('width', String(round(this.width)));
    this.svg.setAttribute('height', String(round(height)));
    return this.svg;
  }
}

const round = (n: number) => Math.round(n * 10) / 10;

/** Greedy word wrap to at most `maxRows` rows of `maxChars`. */
export function wrap(s: string, maxChars: number, maxRows = 3): string[] {
  const width = Math.max(4, Math.floor(maxChars));
  const rows: string[] = [];
  let cur = '';
  for (const word of s.split(' ')) {
    let w = word;
    while (w.length > width) {
      if (cur) rows.push(cur);
      rows.push(w.slice(0, width - 1) + '-');
      w = w.slice(width - 1);
      cur = '';
    }
    if (!cur) cur = w;
    else if ((cur + ' ' + w).length <= width) cur += ' ' + w;
    else {
      rows.push(cur);
      cur = w;
    }
  }
  if (cur) rows.push(cur);
  if (rows.length > maxRows) {
    rows.length = maxRows;
    rows[maxRows - 1] = rows[maxRows - 1].replace(/.?$/, '…');
  }
  return rows;
}

export function niceTicks(lo: number, hi: number, count = 5): number[] {
  if (lo === hi) {
    lo -= 1;
    hi += 1;
  }
  const raw = (hi - lo) / Math.max(1, count - 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw * (1 - 1e-9)) ?? 10 * mag;
  const start = Math.floor(lo / step) * step;
  const out: number[] = [];
  for (let v = start; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  if (out[out.length - 1] < hi) out.push(Number((out[out.length - 1] + step).toPrecision(12)));
  return out;
}

const fmt = (n: number) => new Intl.NumberFormat('en', { maximumFractionDigits: 2, notation: Math.abs(n) >= 1e5 ? 'compact' : 'standard' }).format(n);

// ---------- flow ----------

function layers(d: FlowDiagram): Map<string, number> {
  const ids = d.nodes.map((n) => n.id);
  const indeg = new Map(ids.map((id) => [id, 0]));
  for (const e of d.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  const layer = new Map<string, number>();
  const done = new Set<string>();
  while (done.size < ids.length) {
    // Next node: one whose predecessors are all placed; on a cycle, the least-blocked one.
    const pending = ids.filter((id) => !done.has(id));
    const blocked = (id: string) => d.edges.filter((e) => e.to === id && !done.has(e.from)).length;
    const next = pending.reduce((a, b) => (blocked(b) < blocked(a) ? b : a));
    const preds = d.edges.filter((e) => e.to === next && done.has(e.from)).map((e) => layer.get(e.from)! + 1);
    layer.set(next, Math.max(0, ...preds));
    done.add(next);
  }
  return layer;
}

function drawFlow(c: Canvas, d: FlowDiagram): number {
  const layer = layers(d);
  const depth = Math.max(...layer.values()) + 1;
  const byLayer: string[][] = Array.from({ length: depth }, () => []);
  for (const n of d.nodes) byLayer[layer.get(n.id)!].push(n.id);
  const across = d.direction === 'right' && depth <= 4 && c.width >= 360;
  const label = new Map(d.nodes.map((n) => [n.id, n.label]));
  const box = new Map<string, { x: number; y: number; w: number; h: number }>();
  const hasEdgeLabels = d.edges.some((e) => e.label);
  const gap = 10;
  const pad = 8;
  // Edges that loop back, or skip over a row or column, would cross the boxes
  // between their ends, so they go around the outside instead.
  const outside = new Set(d.edges.filter((e) => layer.get(e.to)! <= layer.get(e.from)! || layer.get(e.to)! - layer.get(e.from)! > 1));

  if (!across) {
    const rowGap = hasEdgeLabels ? 40 : 30;
    // The outside edges run in a gutter on the right, with their labels.
    const back = [...outside];
    const backLabel = Math.max(0, ...back.map((e) => e.label.length * CHAR_W * 0.9));
    const gutter = back.length ? Math.min(c.width * 0.35, 14 + 6 * back.length + (backLabel ? backLabel + 8 : 0)) : 0;
    const layoutW = c.width - gutter;
    let y = 4;
    for (const row of byLayer) {
      const n = row.length;
      const w = Math.min(180, (layoutW - gap * (n + 1)) / n);
      const rows = row.map((id) => wrap(label.get(id)!, (w - pad * 2) / CHAR_W, 4));
      const h = Math.max(...rows.map((r) => r.length)) * FONT * 1.25 + pad * 2;
      const total = n * w + (n - 1) * gap;
      row.forEach((id, i) => box.set(id, { x: (layoutW - total) / 2 + i * (w + gap), y, w, h }));
      y += h + rowGap;
    }
    return drawFlowParts(c, d, box, label, outside, false, y - (hasEdgeLabels ? 40 : 30) + 4);
  }
  const colGap = hasEdgeLabels ? 56 : 34;
  const w = (c.width - colGap * (depth - 1) - 4) / depth;
  const heights = byLayer.map((col) => col.map((id) => wrap(label.get(id)!, (w - pad * 2) / CHAR_W).length * FONT * 1.25 + pad * 2));
  const colHeight = heights.map((hs) => hs.reduce((a, b) => a + b, 0) + gap * (hs.length - 1));
  const H = Math.max(...colHeight) + 8;
  byLayer.forEach((col, ci) => {
    let y = (H - colHeight[ci]) / 2;
    col.forEach((id, i) => {
      box.set(id, { x: 2 + ci * (w + colGap), y, w, h: heights[ci][i] });
      y += heights[ci][i] + gap;
    });
  });
  return drawFlowParts(c, d, box, label, outside, true, H);
}

function drawFlowParts(
  c: Canvas,
  d: FlowDiagram,
  box: Map<string, { x: number; y: number; w: number; h: number }>,
  label: Map<string, string>,
  outside: Set<FlowDiagram['edges'][number]>,
  across: boolean,
  height: number,
): number {
  const arrow = c.arrowMarker();
  const edgeLayer = c.el('g', { class: 'dg-edges' });
  // [x, y, text, beside]: "beside" labels sit next to a vertical line instead of on it.
  const labels: [number, number, string, boolean][] = [];
  const right = Math.max(...Array.from(box.values(), (b) => b.x + b.w));
  const bottom = Math.max(...Array.from(box.values(), (b) => b.y + b.h));
  let loops = 0;
  for (const e of d.edges) {
    const a = box.get(e.from)!;
    const b = box.get(e.to)!;
    const forward = !outside.has(e) && (across ? b.x > a.x + a.w : b.y > a.y + a.h);
    let path: string;
    let mid: [number, number];
    if (forward && !across) {
      const [x1, y1, x2, y2] = [a.x + a.w / 2, a.y + a.h, b.x + b.w / 2, b.y];
      path = `M${round(x1)},${round(y1)} C${round(x1)},${round((y1 + y2) / 2)} ${round(x2)},${round((y1 + y2) / 2)} ${round(x2)},${round(y2 - 1)}`;
      mid = [(x1 + x2) / 2, (y1 + y2) / 2 + 4];
      if (e.label) labels.push([mid[0], mid[1], e.label, true]);
    } else if (forward) {
      const [x1, y1, x2, y2] = [a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2];
      path = `M${round(x1)},${round(y1)} C${round((x1 + x2) / 2)},${round(y1)} ${round((x1 + x2) / 2)},${round(y2)} ${round(x2 - 1)},${round(y2)}`;
      mid = [(x1 + x2) / 2, (y1 + y2) / 2 - 4];
      if (e.label) labels.push([mid[0], mid[1], e.label, false]);
    } else {
      // Backward, sideways or skipping: around the outside, clear of every box.
      const out = across ? bottom + 14 + 10 * loops++ : Math.min(c.width - 2, right + 14 + 6 * loops++);
      path = across
        ? `M${round(a.x + a.w / 2)},${round(a.y + a.h)} C${round(a.x + a.w / 2)},${round(out)} ${round(b.x + b.w / 2)},${round(out)} ${round(b.x + b.w / 2)},${round(b.y + b.h + 1)}`
        : `M${round(a.x + a.w)},${round(a.y + a.h / 2)} C${round(out)},${round(a.y + a.h / 2)} ${round(out)},${round(b.y + b.h / 2)} ${round(b.x + b.w + 1)},${round(b.y + b.h / 2)}`;
      mid = across ? [(a.x + b.x + a.w) / 2, out + 14] : [out, (a.y + b.y + a.h) / 2 + 4];
      if (e.label) labels.push([mid[0], mid[1], e.label, !across]);
    }
    c.el('path', { d: path, class: 'dg-edge', 'marker-end': `url(#${arrow})` }, edgeLayer);
  }
  for (const n of d.nodes) {
    const b = box.get(n.id)!;
    c.el('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: 6, class: 'dg-node' });
    const rows = wrap(label.get(n.id)!, (b.w - 16) / CHAR_W, 4);
    const textH = rows.length * FONT * 1.25;
    c.lines(b.x + b.w / 2, b.y + (b.h - textH) / 2 - 2, rows, 'dg-label');
  }
  for (const [x, y, s, beside] of labels) {
    const maxChars = Math.max(8, Math.floor((c.width * 0.45) / (CHAR_W * 0.9)));
    const text = wrap(s, maxChars, 1)[0];
    const w = text.length * CHAR_W * 0.9;
    if (beside) {
      // Right of the line: on one line when it fits, else wrapped into the
      // room there (a narrow gutter); left of the line only as a last resort.
      const room = c.width - x - 6;
      if (x + 6 + w <= c.width) c.text(x + 6, y, text, 'dg-edge-label', 'start');
      else if (room >= 5 * CHAR_W) {
        const rows = wrap(s, Math.floor(room / (CHAR_W * 0.9)), 3);
        rows.forEach((r, i) => c.text(x + 6, y + (i - (rows.length - 1) / 2) * FONT * 1.1, r, 'dg-edge-label', 'start'));
      } else c.text(Math.max(w, x - 6), y, text, 'dg-edge-label', 'end');
    } else {
      const cx = Math.min(c.width - w / 2, Math.max(w / 2, x));
      c.text(cx, y, text, 'dg-edge-label', 'middle');
    }
  }
  // Below the boxes in the side-by-side layout: the outside edges and their labels.
  return across && loops ? Math.max(height, bottom + 14 + 10 * (loops - 1) + 20) : height;
}

// ---------- line ----------

function drawLine(c: Canvas, d: LineDiagram): number {
  const xs = d.series.flatMap((s) => s.points.map((p) => p[0])).concat(d.marks.map((m) => m.x), d.spans.flatMap((s) => [s.from, s.to]));
  const ys = d.series.flatMap((s) => s.points.map((p) => p[1]));
  let [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  if (x0 === x1) [x0, x1] = [x0 - 1, x1 + 1];
  let [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  if (y0 > 0 && y0 < y1 * 0.4) y0 = 0; // anchor at zero when it costs little
  const yt = niceTicks(y0, y1, 5);
  [y0, y1] = [yt[0], yt[yt.length - 1]];
  const yLabelW = Math.max(...yt.map((v) => fmt(v).length)) * CHAR_W * 0.9 + 8;
  const top = (d.y ? 18 : 6) + (d.marks.length || d.spans.some((s) => s.label) ? 16 : 0);
  const left = Math.max(28, yLabelW);
  const right = 10;
  const plotH = 150;
  const X = (v: number) => left + ((v - x0) / (x1 - x0)) * (c.width - left - right);
  const Y = (v: number) => top + plotH - ((v - y0) / (y1 - y0)) * plotH;

  if (d.y) c.text(2, 12, d.y, 'dg-axis-label');
  for (const s of d.spans) {
    c.el('rect', { x: X(s.from), y: top, width: Math.max(1, X(s.to) - X(s.from)), height: plotH, class: 'dg-span' });
    if (s.label) c.text((X(s.from) + X(s.to)) / 2, top - 4, s.label, 'dg-span-label', 'middle');
  }
  for (const v of yt) {
    c.el('line', { x1: left, x2: c.width - right, y1: Y(v), y2: Y(v), class: 'dg-grid' });
    c.text(left - 6, Y(v) + 4, fmt(v), 'dg-tick', 'end');
  }
  const xt = niceTicks(x0, x1, Math.max(3, Math.min(7, Math.floor((c.width - left) / 60)))).filter((v) => v >= x0 - 1e-9 && v <= x1 + 1e-9);
  c.el('line', { x1: left, x2: c.width - right, y1: top + plotH, y2: top + plotH, class: 'dg-axis' });
  for (const v of xt) c.text(X(v), top + plotH + 15, fmt(v), 'dg-tick', 'middle');
  for (const m of d.marks) {
    c.el('line', { x1: X(m.x), x2: X(m.x), y1: top, y2: top + plotH, class: 'dg-mark' });
    if (m.label) c.text(X(m.x), top - 4, m.label, 'dg-span-label', X(m.x) > c.width * 0.7 ? 'end' : X(m.x) < c.width * 0.3 ? 'start' : 'middle');
  }
  d.series.forEach((s, i) => {
    const pts = s.points.map(([x, y]) => `${round(X(x))},${round(Y(y))}`).join(' ');
    c.el('polyline', { points: pts, class: `dg-series s${i}` });
    if (s.points.length <= 20) for (const [x, y] of s.points) c.el('circle', { cx: X(x), cy: Y(y), r: 2.5, class: `dg-dot s${i}` });
  });
  let h = top + plotH + 20;
  if (d.x) {
    c.text((left + c.width - right) / 2, h + 10, d.x, 'dg-axis-label', 'middle');
    h += 16;
  }
  if (d.series.length > 1 || d.series[0].name) h = legend(c, d.series.map((s) => s.name || 'series'), h + 4);
  return h + 4;
}

function legend(c: Canvas, names: string[], y: number): number {
  let x = 2;
  for (const [i, n] of names.entries()) {
    const w = 16 + n.length * CHAR_W + 14;
    if (x > 2 && x + w > c.width) {
      x = 2;
      y += 18;
    }
    c.el('line', { x1: x, x2: x + 12, y1: y + 8, y2: y + 8, class: `dg-series s${i}` });
    c.text(x + 16, y + 12, n, 'dg-tick');
    x += w;
  }
  return y + 18;
}

// ---------- bar ----------

function drawBar(c: Canvas, d: BarDiagram): number {
  const labelW = Math.min(c.width * 0.4, Math.max(...d.bars.map((b) => b.label.length)) * CHAR_W + 6);
  const values = d.bars.map((b) => b.value);
  const lo = Math.min(0, ...values);
  const hi = Math.max(0, ...values);
  const valueW = Math.max(...values.map((v) => fmt(v).length)) * CHAR_W + 6;
  // Negative values print left of their bar, so they need room before the axis too.
  const left = labelW + 6 + (lo < 0 ? valueW : 0);
  const span = c.width - left - (hi > 0 ? valueW : 0) - 4;
  const X = (v: number) => left + ((v - lo) / (hi - lo || 1)) * span;
  const barH = 18;
  const gap = 8;
  let y = 4;
  for (const b of d.bars) {
    const rows = wrap(b.label, labelW / CHAR_W, 1);
    c.text(labelW, y + 13, rows[0], 'dg-tick', 'end');
    const [a, z] = [X(Math.min(0, b.value)), X(Math.max(0, b.value))];
    c.el('rect', { x: a, y, width: Math.max(1, z - a), height: barH, rx: 3, class: b.value < 0 ? 'dg-bar neg' : 'dg-bar' });
    c.text(b.value < 0 ? a - 4 : z + 4, y + 13, fmt(b.value), 'dg-tick', b.value < 0 ? 'end' : 'start');
    y += barH + gap;
  }
  c.el('line', { x1: X(0), x2: X(0), y1: 0, y2: y - gap + 4, class: 'dg-axis' });
  if (d.y) {
    c.text(left, y + 10, d.y, 'dg-axis-label');
    y += 16;
  }
  return y + 2;
}

// ---------- scale ----------

function drawScale(c: Canvas, d: ScaleDiagram): number {
  const left = 14;
  const right = 14;
  const X = (v: number) => left + ((v - d.min) / (d.max - d.min)) * (c.width - left - right);
  // Labels are stacked on levels above and below the line so they never overlap.
  const levels = [-1, 1, -2, 2, -3, 3];
  const ends: number[] = levels.map(() => -Infinity);
  const placed = [...d.points]
    .sort((a, b) => a.value - b.value)
    .map((p) => {
      const w = p.label.length * CHAR_W;
      const x = X(p.value);
      let li = ends.findIndex((end) => end + 6 < x - w / 2);
      if (li < 0) li = levels.length - 1;
      ends[li] = x + w / 2;
      return { p, x, level: levels[li] };
    });
  const maxUp = Math.max(1, ...placed.filter((q) => q.level < 0).map((q) => -q.level));
  const lineY = 10 + maxUp * 18 + (d.spans.length ? 6 : 0);
  for (const s of d.spans) {
    c.el('rect', { x: X(s.from), y: lineY - 6, width: Math.max(2, X(s.to) - X(s.from)), height: 12, rx: 6, class: 'dg-span-band' });
  }
  c.el('line', { x1: left, x2: c.width - right, y1: lineY, y2: lineY, class: 'dg-axis' });
  for (const v of [d.min, d.max]) {
    c.el('line', { x1: X(v), x2: X(v), y1: lineY - 5, y2: lineY + 5, class: 'dg-axis' });
  }
  let bottom = lineY + 8;
  const placeLabel = (x: number, y: number, s: string, cls: string) => {
    const w = s.length * CHAR_W;
    const anchor = x - w / 2 < 0 ? 'start' : x + w / 2 > c.width ? 'end' : 'middle';
    c.text(anchor === 'start' ? 0 : anchor === 'end' ? c.width : x, y, s, cls, anchor);
  };
  for (const q of placed) {
    c.el('circle', { cx: q.x, cy: lineY, r: 4, class: 'dg-point' });
    const y = q.level < 0 ? lineY - 8 - (-q.level - 1) * 18 : lineY + 20 + (q.level - 1) * 18;
    if (q.p.label) placeLabel(q.x, y, q.p.label, 'dg-label');
    bottom = Math.max(bottom, y + 4);
  }
  bottom = Math.max(bottom, lineY + 20 + 18 * Math.max(0, ...placed.filter((q) => q.level > 0).map((q) => q.level)) - 18 + 4);
  const tickY = bottom + 12;
  placeLabel(X(d.min), tickY, fmt(d.min), 'dg-tick');
  placeLabel(X(d.max), tickY, fmt(d.max), 'dg-tick');
  let y = tickY + 6;
  for (const s of d.spans) {
    if (!s.label) continue;
    y += 16;
    placeLabel((X(s.from) + X(s.to)) / 2, y, `${s.label} (${fmt(s.from)}–${fmt(s.to)})`, 'dg-span-label');
  }
  return y + 6;
}

// ---------- description for screen readers ----------

export function describe(d: Diagram): string {
  switch (d.type) {
    case 'flow': {
      const name = new Map(d.nodes.map((n) => [n.id, n.label]));
      return 'Diagram: ' + d.edges.map((e) => `${name.get(e.from)} → ${name.get(e.to)}${e.label ? ` (${e.label})` : ''}`).join('; ') + '.';
    }
    case 'line':
      return (
        `Line chart${d.y ? ` of ${d.y}` : ''}${d.x ? ` against ${d.x}` : ''}. ` +
        d.series.map((s) => `${s.name || 'Series'}: ${s.points.map(([x, y]) => `(${fmt(x)}, ${fmt(y)})`).join(', ')}.`).join(' ') +
        d.spans.map((s) => ` Highlighted ${fmt(s.from)}–${fmt(s.to)}${s.label ? `: ${s.label}` : ''}.`).join('') +
        d.marks.map((m) => ` Marked at ${fmt(m.x)}${m.label ? `: ${m.label}` : ''}.`).join('')
      );
    case 'bar':
      return `Bar chart${d.y ? ` of ${d.y}` : ''}: ` + d.bars.map((b) => `${b.label} ${fmt(b.value)}`).join('; ') + '.';
    case 'scale':
      return (
        `Scale from ${fmt(d.min)} to ${fmt(d.max)}. ` +
        d.points.map((p) => `${p.label || 'point'} at ${fmt(p.value)}`).join('; ') +
        (d.spans.length ? '. ' + d.spans.map((s) => `${s.label || 'range'} from ${fmt(s.from)} to ${fmt(s.to)}`).join('; ') : '') +
        '.'
      );
  }
}

/** Draw a parsed diagram as a <figure> sized for `width` CSS px. */
export function renderDiagram(doc: Document, d: Diagram, width: number): HTMLElement {
  const c = new Canvas(doc, Math.max(200, Math.min(720, Math.floor(width))));
  const height = d.type === 'flow' ? drawFlow(c, d) : d.type === 'line' ? drawLine(c, d) : d.type === 'bar' ? drawBar(c, d) : drawScale(c, d);
  const svg = c.finish(height);
  const fig = doc.createElement('figure');
  fig.className = `diagram dg-${d.type}`;
  const id = `af-dg-${++uid}`;
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-labelledby', `${id}-cap`);
  svg.setAttribute('aria-describedby', `${id}-desc`);
  const desc = doc.createElement('p');
  desc.className = 'sr-only';
  desc.id = `${id}-desc`;
  desc.textContent = describe(d);
  const cap = doc.createElement('figcaption');
  cap.id = `${id}-cap`;
  cap.textContent = d.caption || 'Diagram';
  fig.append(svg, cap, desc);
  return fig;
}
