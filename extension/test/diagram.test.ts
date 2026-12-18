import { describe, expect, it } from 'vitest';
import { describe as describeDiagram, niceTicks, parseDiagram, renderDiagram, wrap } from '../src/shared/diagram';
import { renderMarkdown } from '../src/shared/markdown';

const flow = { type: 'flow', caption: 'How a sign-up moves the total', nodes: [{ id: 's', label: 'New sign-up' }, { id: 'w', label: 'Weekly count' }, { id: 't', label: 'Running total' }], edges: [{ from: 's', to: 'w', label: 'adds 1' }, { from: 'w', to: 't' }] };
const line = { type: 'line', caption: 'Cumulative (illustrative)', x: 'week', y: 'total', series: [{ name: 'total', points: [[1, 2], [6, 10], [9, 10], [11, 14]] }], spans: [{ from: 6, to: 9, label: 'flat' }], marks: [{ x: 6, label: 'stops' }] };
const bar = { type: 'bar', caption: 'Per week', y: 'sign-ups', bars: [{ label: 'Week 5', value: 3 }, { label: 'Week 6', value: 0 }, { label: 'Refunds', value: -1 }] };
const scale = { type: 'scale', caption: 'pH', min: 0, max: 14, points: [{ value: 7, label: 'neutral' }, { value: 7.4, label: 'blood' }, { value: 2, label: 'lemon' }], spans: [{ from: 0, to: 7, label: 'acidic' }] };

const svgText = (el: Element) => Array.from(el.querySelectorAll('text')).map((t) => t.textContent).join('|');

describe('parseDiagram', () => {
  it('accepts the four supported shapes', () => {
    for (const d of [flow, line, bar, scale]) expect(parseDiagram(JSON.stringify(d))?.type).toBe(d.type);
  });

  it('refuses anything else', () => {
    for (const bad of [
      'not json',
      '[]',
      '{"type":"svg","caption":"<script>"}',
      '{"type":"flow","nodes":[{"id":"a"}],"edges":[]}',
      '{"type":"line","series":[{"points":[[1,"x"]]}]}',
      '{"type":"scale","min":5,"max":1,"points":[{"value":3}]}',
      '{"type":"bar","bars":[{"label":"a","value":"NaN"}]}',
      JSON.stringify({ ...flow, nodes: flow.nodes, edges: [{ from: 's', to: 'nowhere' }] }),
    ]) {
      expect(parseDiagram(bad), bad).toBeNull();
    }
  });

  it('caps sizes and label lengths', () => {
    const many = { type: 'bar', bars: Array.from({ length: 50 }, (_, i) => ({ label: 'x'.repeat(200) + i, value: i })) };
    const d = parseDiagram(JSON.stringify(many));
    expect(d?.type === 'bar' && d.bars.length).toBe(12);
    expect(d?.type === 'bar' && Array.from(d.bars[0].label).length).toBe(60);
  });

  it('drops points outside a scale and sorts line points', () => {
    const d = parseDiagram(JSON.stringify({ ...scale, points: [{ value: 20, label: 'off' }, { value: 3, label: 'on' }] }));
    expect(d?.type === 'scale' && d.points.map((p) => p.label)).toEqual(['on']);
    const l = parseDiagram(JSON.stringify({ type: 'line', series: [{ points: [[3, 1], [1, 2]] }] }));
    expect(l?.type === 'line' && l.series[0].points).toEqual([[1, 2], [3, 1]]);
  });
});

describe('renderDiagram', () => {
  for (const [name, d] of Object.entries({ flow, line, bar, scale })) {
    it(`${name}: draws inert SVG within the given width, with caption and description`, () => {
      for (const width of [240, 320, 460]) {
        const fig = renderDiagram(document, parseDiagram(JSON.stringify(d))!, width);
        const svg = fig.querySelector('svg')!;
        expect(svg.getAttribute('viewBox')).toMatch(new RegExp(`^0 0 ${width} \\d`));
        expect(svg.getAttribute('role')).toBe('img');
        expect(fig.querySelector('figcaption')!.textContent).toBe(d.caption);
        expect(fig.querySelector('.sr-only')!.textContent!.length).toBeGreaterThan(10);
        // Only a fixed set of drawing elements, never foreign content or links.
        const tags = new Set(Array.from(svg.querySelectorAll('*')).map((e) => e.localName));
        for (const t of tags) expect(['defs', 'marker', 'path', 'rect', 'text', 'tspan', 'line', 'polyline', 'circle', 'g']).toContain(t);
        for (const e of Array.from(svg.querySelectorAll('*'))) {
          for (const a of Array.from(e.attributes)) expect(a.name).not.toMatch(/^on|href|style/i);
          for (const attr of ['x', 'y', 'x1', 'x2', 'cx', 'width']) {
            const v = e.getAttribute(attr);
            if (v !== null && !Number.isNaN(Number(v)) && e.localName !== 'marker') {
              expect(Number(v)).toBeGreaterThanOrEqual(-1);
              expect(Number(v)).toBeLessThanOrEqual(width + 1);
            }
          }
        }
      }
    });
  }

  it('labels end up as text, never as markup', () => {
    const d = parseDiagram(JSON.stringify({ ...flow, nodes: [{ id: 'a', label: '<img src=x onerror=alert(1)>' }, { id: 'b', label: 'b' }], edges: [{ from: 'a', to: 'b' }] }))!;
    const fig = renderDiagram(document, d, 320);
    expect(fig.querySelector('img')).toBeNull();
    expect(svgText(fig)).toContain('<img src=x');
  });

  it('the flat stretch is drawn and described', () => {
    const fig = renderDiagram(document, parseDiagram(JSON.stringify(line))!, 320);
    expect(fig.querySelector('.dg-span')).not.toBeNull();
    expect(svgText(fig)).toContain('flat');
    expect(describeDiagram(parseDiagram(JSON.stringify(line))!)).toContain('Highlighted 6–9: flat');
  });

  it('cycles in a flow still lay out', () => {
    const d = parseDiagram(JSON.stringify({ type: 'flow', nodes: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }], edges: [{ from: 'a', to: 'b' }, { from: 'b', to: 'c' }, { from: 'c', to: 'a', label: 'repeat' }] }))!;
    const fig = renderDiagram(document, d, 300);
    expect(fig.querySelectorAll('.dg-node')).toHaveLength(3);
    expect(fig.querySelectorAll('.dg-edge')).toHaveLength(3);
  });
});

describe('flow edges never run over boxes', () => {
  // The encoder layer as a model drew it: two "skip connection" arrows jump over a box.
  const encoder = parseDiagram(JSON.stringify({
    type: 'flow', caption: 'One encoder layer', direction: 'down',
    nodes: [
      { id: 'e', label: 'Word embeddings + position' }, { id: 'm', label: 'Multi-Head Attention' },
      { id: 'a1', label: 'Add & Norm' }, { id: 'f', label: 'Feed Forward' }, { id: 'a2', label: 'Add & Norm' },
      { id: 'n', label: 'Next layer (repeat N times)' },
    ],
    edges: [
      { from: 'e', to: 'm' }, { from: 'm', to: 'a1' }, { from: 'a1', to: 'f' }, { from: 'f', to: 'a2' }, { from: 'a2', to: 'n' },
      { from: 'e', to: 'a1', label: 'skip connection' }, { from: 'a1', to: 'a2', label: 'skip connection' },
    ],
  }))!;
  const CHAR = 12 * 0.6 * 0.9;
  const boxes = (svg: SVGElement) => Array.from(svg.querySelectorAll('rect.dg-node'), (r) => ({
    x: +r.getAttribute('x')!, y: +r.getAttribute('y')!, w: +r.getAttribute('width')!, h: +r.getAttribute('height')!,
  }));
  const labelBox = (t: Element) => {
    const w = t.textContent!.length * CHAR;
    const x = +t.getAttribute('x')!;
    const anchor = t.getAttribute('text-anchor') ?? 'start';
    const left = anchor === 'end' ? x - w : anchor === 'middle' ? x - w / 2 : x;
    return { x: left, y: +t.getAttribute('y')! - 10, w, h: 12 };
  };
  const overlap = (a: { x: number; y: number; w: number; h: number }, b: typeof a) =>
    a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

  for (const dir of ['down', 'right'] as const) {
    for (const width of [280, 360, 480]) {
      it(`${dir} at ${width}px: skip labels sit clear of every box, inside the drawing`, () => {
        const fig = renderDiagram(document, { ...encoder, direction: dir } as typeof encoder, width);
        const svg = fig.querySelector('svg')!;
        const [, , vw, vh] = svg.getAttribute('viewBox')!.split(' ').map(Number);
        const labels = Array.from(svg.querySelectorAll('.dg-edge-label'));
        // Labels may wrap onto several lines in a narrow gutter.
        expect(labels.map((l) => l.textContent).join(' ')).toBe('skip connection skip connection');
        for (const l of labels) {
          const lb = labelBox(l);
          for (const b of boxes(svg)) expect(overlap(lb, b), `"${l.textContent}" over a box`).toBe(false);
          expect(lb.x).toBeGreaterThanOrEqual(-1);
          expect(lb.x + lb.w).toBeLessThanOrEqual(vw + 1);
          expect(lb.y + lb.h).toBeLessThanOrEqual(vh + 1);
        }
      });
    }
  }
});

describe('helpers', () => {
  it('wrap splits on words and cuts long words', () => {
    expect(wrap('Running total of sign-ups', 10)).toEqual(['Running', 'total of', 'sign-ups']);
    expect(wrap('Supercalifragilistic', 8, 5)).toEqual(['Superca-', 'lifragi-', 'listic']);
    expect(wrap('a b c d e f g h', 1, 2)).toHaveLength(2);
  });
  it('niceTicks covers the range with round steps', () => {
    expect(niceTicks(0, 14)).toEqual([0, 5, 10, 15]);
    expect(niceTicks(2, 2.6, 4)).toEqual([2, 2.2, 2.4, 2.6]);
  });
});

describe('in Markdown', () => {
  it('draws diagram blocks, refuses unknown ones, and renders tables', () => {
    const md = [
      'Text first.',
      '',
      '```diagram',
      JSON.stringify(flow),
      '```',
      '',
      '```diagram',
      '{"type":"svg","caption":"<script>alert(1)</script>"}',
      '```',
      '',
      '| Week | New | Total |',
      '|---|---:|---:|',
      '| 6 | 0 | **10** |',
      '| 7 | 0 | 10 |',
      '',
      '## Reading on',
      '',
      'Next the page compares weekly bars.',
    ].join('\n');
    const root = document.createElement('div');
    root.appendChild(renderMarkdown(document, md, { width: 300 }));
    expect(root.querySelectorAll('figure.diagram')).toHaveLength(1);
    expect(root.querySelector('.diagram-missing')).not.toBeNull();
    expect(root.querySelector('script')).toBeNull();
    expect(root.textContent).not.toContain('alert(1)');
    const table = root.querySelector('table')!;
    expect(Array.from(table.querySelectorAll('th')).map((t) => t.textContent)).toEqual(['Week', 'New', 'Total']);
    expect(table.querySelectorAll('tbody tr')).toHaveLength(2);
    expect(table.querySelector('tbody td.al-right strong')?.textContent).toBe('10');
    expect(root.querySelector('h4.reading-on')?.textContent).toBe('Reading on');
  });

  it('a line with a pipe but no separator stays a paragraph', () => {
    const root = document.createElement('div');
    root.appendChild(renderMarkdown(document, 'Use a | b for union.\nNext line.'));
    expect(root.querySelector('table')).toBeNull();
    expect(root.querySelector('p')!.textContent).toBe('Use a | b for union. Next line.');
  });
});
