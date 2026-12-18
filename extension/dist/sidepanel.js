// src/shared/diagram.ts
var DIAGRAM_LIMITS = { label: 60, caption: 160, nodes: 10, edges: 14, series: 4, points: 50, bars: 12, scalePoints: 10, marks: 6, spans: 4 }, isObj = (v) => !!v && typeof v == "object" && !Array.isArray(v), num = (v) => typeof v == "number" && Number.isFinite(v) && Math.abs(v) < 1e15 ? v : null;
function label(v, max = DIAGRAM_LIMITS.label) {
  if (typeof v != "string" && typeof v != "number") return "";
  let s = String(v).replace(/\s+/g, " ").trim(), chars = Array.from(s);
  return chars.length > max ? chars.slice(0, max - 1).join("") + "\u2026" : s;
}
var list = (v, max) => Array.isArray(v) ? v.slice(0, max) : [];
function ranges(v) {
  return list(v, DIAGRAM_LIMITS.spans).filter(isObj).map((s) => ({ from: num(s.from), to: num(s.to), label: label(s.label) })).filter((s) => s.from !== null && s.to !== null && s.from !== s.to).map((s) => ({ ...s, from: Math.min(s.from, s.to), to: Math.max(s.from, s.to) }));
}
function parseDiagram(src) {
  if (src.length > 2e4) return null;
  let raw;
  try {
    raw = JSON.parse(src);
  } catch {
    return null;
  }
  if (!isObj(raw)) return null;
  let caption = label(raw.caption, DIAGRAM_LIMITS.caption);
  switch (raw.type) {
    case "flow": {
      let nodes = [];
      for (let n of list(raw.nodes, DIAGRAM_LIMITS.nodes)) {
        if (!isObj(n)) continue;
        let id = label(n.id, 40), text = label(n.label) || id;
        id && !nodes.some((m) => m.id === id) && nodes.push({ id, label: text });
      }
      let ids = new Set(nodes.map((n) => n.id)), edges = list(raw.edges, DIAGRAM_LIMITS.edges).filter(isObj).map((e) => ({ from: label(e.from, 40), to: label(e.to, 40), label: label(e.label) })).filter((e) => ids.has(e.from) && ids.has(e.to) && e.from !== e.to);
      return nodes.length < 2 || edges.length === 0 ? null : { type: "flow", caption, direction: raw.direction === "right" ? "right" : "down", nodes, edges };
    }
    case "line": {
      let series = list(raw.series, DIAGRAM_LIMITS.series).filter(isObj).map((s) => ({
        name: label(s.name),
        points: list(s.points, DIAGRAM_LIMITS.points).map((p) => Array.isArray(p) && p.length === 2 ? [num(p[0]), num(p[1])] : [null, null]).filter((p) => p[0] !== null && p[1] !== null).sort((a, b) => a[0] - b[0])
      })).filter((s) => s.points.length >= 2);
      if (series.length === 0) return null;
      let marks = list(raw.marks, DIAGRAM_LIMITS.marks).filter(isObj).map((m) => ({ x: num(m.x), label: label(m.label) })).filter((m) => m.x !== null);
      return { type: "line", caption, x: label(raw.x), y: label(raw.y), series, marks, spans: ranges(raw.spans) };
    }
    case "bar": {
      let bars = list(raw.bars, DIAGRAM_LIMITS.bars).filter(isObj).map((b) => ({ label: label(b.label), value: num(b.value) })).filter((b) => b.value !== null);
      return bars.length === 0 ? null : { type: "bar", caption, y: label(raw.y), bars };
    }
    case "scale": {
      let min = num(raw.min), max = num(raw.max);
      if (min === null || max === null || !(max > min)) return null;
      let inside = (v) => v >= min && v <= max, points = list(raw.points, DIAGRAM_LIMITS.scalePoints).filter(isObj).map((p) => ({ value: num(p.value), label: label(p.label) })).filter((p) => p.value !== null && inside(p.value)), spans = ranges(raw.spans).filter((s) => inside(s.from) && inside(s.to));
      return points.length === 0 && spans.length === 0 ? null : { type: "scale", caption, min, max, points, spans };
    }
    default:
      return null;
  }
}
var SVG = "http://www.w3.org/2000/svg", FONT = 12, CHAR_W = FONT * 0.6, uid = 0, Canvas = class {
  constructor(doc, width) {
    this.doc = doc;
    this.width = width;
    this.svg = doc.createElementNS(SVG, "svg");
  }
  svg;
  el(tag, attrs, parent = this.svg) {
    let e = this.doc.createElementNS(SVG, tag);
    for (let [k, v] of Object.entries(attrs)) e.setAttribute(k, String(typeof v == "number" ? round(v) : v));
    return parent.appendChild(e), e;
  }
  text(x, y, s, cls, anchor = "start", parent) {
    let t = this.el("text", { x, y, class: cls, "text-anchor": anchor }, parent);
    return t.textContent = s, t;
  }
  /** Multi-line text centred on (x, yTop + lines). */
  lines(x, yTop, rows, cls, anchor = "middle") {
    let t = this.el("text", { x, y: yTop, class: cls, "text-anchor": anchor });
    return rows.forEach((r, i) => {
      let span = this.el("tspan", { x, dy: i === 0 ? FONT : FONT * 1.25 }, t);
      span.textContent = r;
    }), t;
  }
  arrowMarker() {
    let id = `af-arrow-${++uid}`, defs = this.el("defs", {}), m = this.el("marker", { id, viewBox: "0 0 10 10", refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: "auto-start-reverse" }, defs);
    return this.el("path", { d: "M0,0 L10,5 L0,10 z", class: "dg-arrow" }, m), id;
  }
  finish(height) {
    return this.svg.setAttribute("viewBox", `0 0 ${round(this.width)} ${round(height)}`), this.svg.setAttribute("width", String(round(this.width))), this.svg.setAttribute("height", String(round(height))), this.svg;
  }
}, round = (n) => Math.round(n * 10) / 10;
function wrap(s, maxChars, maxRows = 3) {
  let width = Math.max(4, Math.floor(maxChars)), rows = [], cur = "";
  for (let word of s.split(" ")) {
    let w = word;
    for (; w.length > width; )
      cur && rows.push(cur), rows.push(w.slice(0, width - 1) + "-"), w = w.slice(width - 1), cur = "";
    cur ? (cur + " " + w).length <= width ? cur += " " + w : (rows.push(cur), cur = w) : cur = w;
  }
  return cur && rows.push(cur), rows.length > maxRows && (rows.length = maxRows, rows[maxRows - 1] = rows[maxRows - 1].replace(/.?$/, "\u2026")), rows;
}
function niceTicks(lo, hi, count = 5) {
  lo === hi && (lo -= 1, hi += 1);
  let raw = (hi - lo) / Math.max(1, count - 1), mag = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw * (1 - 1e-9)) ?? 10 * mag, start = Math.floor(lo / step) * step, out = [];
  for (let v = start; v <= hi + step * 1e-9; v += step) out.push(Number(v.toPrecision(12)));
  return out[out.length - 1] < hi && out.push(Number((out[out.length - 1] + step).toPrecision(12))), out;
}
var fmt = (n) => new Intl.NumberFormat("en", { maximumFractionDigits: 2, notation: Math.abs(n) >= 1e5 ? "compact" : "standard" }).format(n);
function layers(d) {
  let ids = d.nodes.map((n) => n.id), indeg = new Map(ids.map((id) => [id, 0]));
  for (let e of d.edges) indeg.set(e.to, (indeg.get(e.to) ?? 0) + 1);
  let layer = /* @__PURE__ */ new Map(), done = /* @__PURE__ */ new Set();
  for (; done.size < ids.length; ) {
    let pending = ids.filter((id) => !done.has(id)), blocked = (id) => d.edges.filter((e) => e.to === id && !done.has(e.from)).length, next = pending.reduce((a, b) => blocked(b) < blocked(a) ? b : a), preds = d.edges.filter((e) => e.to === next && done.has(e.from)).map((e) => layer.get(e.from) + 1);
    layer.set(next, Math.max(0, ...preds)), done.add(next);
  }
  return layer;
}
function drawFlow(c, d) {
  let layer = layers(d), depth = Math.max(...layer.values()) + 1, byLayer = Array.from({ length: depth }, () => []);
  for (let n of d.nodes) byLayer[layer.get(n.id)].push(n.id);
  let across = d.direction === "right" && depth <= 4 && c.width >= 360, label2 = new Map(d.nodes.map((n) => [n.id, n.label])), box = /* @__PURE__ */ new Map(), hasEdgeLabels = d.edges.some((e) => e.label), gap = 10, pad = 8, outside = new Set(d.edges.filter((e) => layer.get(e.to) <= layer.get(e.from) || layer.get(e.to) - layer.get(e.from) > 1));
  if (!across) {
    let rowGap = hasEdgeLabels ? 40 : 30, back = [...outside], backLabel = Math.max(0, ...back.map((e) => e.label.length * CHAR_W * 0.9)), gutter = back.length ? Math.min(c.width * 0.35, 14 + 6 * back.length + (backLabel ? backLabel + 8 : 0)) : 0, layoutW = c.width - gutter, y = 4;
    for (let row of byLayer) {
      let n = row.length, w2 = Math.min(180, (layoutW - gap * (n + 1)) / n), rows = row.map((id) => wrap(label2.get(id), (w2 - pad * 2) / CHAR_W, 4)), h = Math.max(...rows.map((r) => r.length)) * FONT * 1.25 + pad * 2, total = n * w2 + (n - 1) * gap;
      row.forEach((id, i) => box.set(id, { x: (layoutW - total) / 2 + i * (w2 + gap), y, w: w2, h })), y += h + rowGap;
    }
    return drawFlowParts(c, d, box, label2, outside, !1, y - (hasEdgeLabels ? 40 : 30) + 4);
  }
  let colGap = hasEdgeLabels ? 56 : 34, w = (c.width - colGap * (depth - 1) - 4) / depth, heights = byLayer.map((col) => col.map((id) => wrap(label2.get(id), (w - pad * 2) / CHAR_W).length * FONT * 1.25 + pad * 2)), colHeight = heights.map((hs) => hs.reduce((a, b) => a + b, 0) + gap * (hs.length - 1)), H = Math.max(...colHeight) + 8;
  return byLayer.forEach((col, ci) => {
    let y = (H - colHeight[ci]) / 2;
    col.forEach((id, i) => {
      box.set(id, { x: 2 + ci * (w + colGap), y, w, h: heights[ci][i] }), y += heights[ci][i] + gap;
    });
  }), drawFlowParts(c, d, box, label2, outside, !0, H);
}
function drawFlowParts(c, d, box, label2, outside, across, height) {
  let arrow = c.arrowMarker(), edgeLayer = c.el("g", { class: "dg-edges" }), labels = [], right = Math.max(...Array.from(box.values(), (b) => b.x + b.w)), bottom = Math.max(...Array.from(box.values(), (b) => b.y + b.h)), loops = 0;
  for (let e of d.edges) {
    let a = box.get(e.from), b = box.get(e.to), forward = !outside.has(e) && (across ? b.x > a.x + a.w : b.y > a.y + a.h), path, mid;
    if (forward && !across) {
      let [x1, y1, x2, y2] = [a.x + a.w / 2, a.y + a.h, b.x + b.w / 2, b.y];
      path = `M${round(x1)},${round(y1)} C${round(x1)},${round((y1 + y2) / 2)} ${round(x2)},${round((y1 + y2) / 2)} ${round(x2)},${round(y2 - 1)}`, mid = [(x1 + x2) / 2, (y1 + y2) / 2 + 4], e.label && labels.push([mid[0], mid[1], e.label, !0]);
    } else if (forward) {
      let [x1, y1, x2, y2] = [a.x + a.w, a.y + a.h / 2, b.x, b.y + b.h / 2];
      path = `M${round(x1)},${round(y1)} C${round((x1 + x2) / 2)},${round(y1)} ${round((x1 + x2) / 2)},${round(y2)} ${round(x2 - 1)},${round(y2)}`, mid = [(x1 + x2) / 2, (y1 + y2) / 2 - 4], e.label && labels.push([mid[0], mid[1], e.label, !1]);
    } else {
      let out = across ? bottom + 14 + 10 * loops++ : Math.min(c.width - 2, right + 14 + 6 * loops++);
      path = across ? `M${round(a.x + a.w / 2)},${round(a.y + a.h)} C${round(a.x + a.w / 2)},${round(out)} ${round(b.x + b.w / 2)},${round(out)} ${round(b.x + b.w / 2)},${round(b.y + b.h + 1)}` : `M${round(a.x + a.w)},${round(a.y + a.h / 2)} C${round(out)},${round(a.y + a.h / 2)} ${round(out)},${round(b.y + b.h / 2)} ${round(b.x + b.w + 1)},${round(b.y + b.h / 2)}`, mid = across ? [(a.x + b.x + a.w) / 2, out + 14] : [out, (a.y + b.y + a.h) / 2 + 4], e.label && labels.push([mid[0], mid[1], e.label, !across]);
    }
    c.el("path", { d: path, class: "dg-edge", "marker-end": `url(#${arrow})` }, edgeLayer);
  }
  for (let n of d.nodes) {
    let b = box.get(n.id);
    c.el("rect", { x: b.x, y: b.y, width: b.w, height: b.h, rx: 6, class: "dg-node" });
    let rows = wrap(label2.get(n.id), (b.w - 16) / CHAR_W, 4), textH = rows.length * FONT * 1.25;
    c.lines(b.x + b.w / 2, b.y + (b.h - textH) / 2 - 2, rows, "dg-label");
  }
  for (let [x, y, s, beside] of labels) {
    let maxChars = Math.max(8, Math.floor(c.width * 0.45 / (CHAR_W * 0.9))), text = wrap(s, maxChars, 1)[0], w = text.length * CHAR_W * 0.9;
    if (beside) {
      let room = c.width - x - 6;
      if (x + 6 + w <= c.width) c.text(x + 6, y, text, "dg-edge-label", "start");
      else if (room >= 5 * CHAR_W) {
        let rows = wrap(s, Math.floor(room / (CHAR_W * 0.9)), 3);
        rows.forEach((r, i) => c.text(x + 6, y + (i - (rows.length - 1) / 2) * FONT * 1.1, r, "dg-edge-label", "start"));
      } else c.text(Math.max(w, x - 6), y, text, "dg-edge-label", "end");
    } else {
      let cx = Math.min(c.width - w / 2, Math.max(w / 2, x));
      c.text(cx, y, text, "dg-edge-label", "middle");
    }
  }
  return across && loops ? Math.max(height, bottom + 14 + 10 * (loops - 1) + 20) : height;
}
function drawLine(c, d) {
  let xs = d.series.flatMap((s) => s.points.map((p) => p[0])).concat(d.marks.map((m) => m.x), d.spans.flatMap((s) => [s.from, s.to])), ys = d.series.flatMap((s) => s.points.map((p) => p[1])), [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  x0 === x1 && ([x0, x1] = [x0 - 1, x1 + 1]);
  let [y0, y1] = [Math.min(...ys), Math.max(...ys)];
  y0 > 0 && y0 < y1 * 0.4 && (y0 = 0);
  let yt = niceTicks(y0, y1, 5);
  [y0, y1] = [yt[0], yt[yt.length - 1]];
  let yLabelW = Math.max(...yt.map((v) => fmt(v).length)) * CHAR_W * 0.9 + 8, top = (d.y ? 18 : 6) + (d.marks.length || d.spans.some((s) => s.label) ? 16 : 0), left = Math.max(28, yLabelW), right = 10, plotH = 150, X = (v) => left + (v - x0) / (x1 - x0) * (c.width - left - right), Y = (v) => top + plotH - (v - y0) / (y1 - y0) * plotH;
  d.y && c.text(2, 12, d.y, "dg-axis-label");
  for (let s of d.spans)
    c.el("rect", { x: X(s.from), y: top, width: Math.max(1, X(s.to) - X(s.from)), height: plotH, class: "dg-span" }), s.label && c.text((X(s.from) + X(s.to)) / 2, top - 4, s.label, "dg-span-label", "middle");
  for (let v of yt)
    c.el("line", { x1: left, x2: c.width - right, y1: Y(v), y2: Y(v), class: "dg-grid" }), c.text(left - 6, Y(v) + 4, fmt(v), "dg-tick", "end");
  let xt = niceTicks(x0, x1, Math.max(3, Math.min(7, Math.floor((c.width - left) / 60)))).filter((v) => v >= x0 - 1e-9 && v <= x1 + 1e-9);
  c.el("line", { x1: left, x2: c.width - right, y1: top + plotH, y2: top + plotH, class: "dg-axis" });
  for (let v of xt) c.text(X(v), top + plotH + 15, fmt(v), "dg-tick", "middle");
  for (let m of d.marks)
    c.el("line", { x1: X(m.x), x2: X(m.x), y1: top, y2: top + plotH, class: "dg-mark" }), m.label && c.text(X(m.x), top - 4, m.label, "dg-span-label", X(m.x) > c.width * 0.7 ? "end" : X(m.x) < c.width * 0.3 ? "start" : "middle");
  d.series.forEach((s, i) => {
    let pts = s.points.map(([x, y]) => `${round(X(x))},${round(Y(y))}`).join(" ");
    if (c.el("polyline", { points: pts, class: `dg-series s${i}` }), s.points.length <= 20) for (let [x, y] of s.points) c.el("circle", { cx: X(x), cy: Y(y), r: 2.5, class: `dg-dot s${i}` });
  });
  let h = top + plotH + 20;
  return d.x && (c.text((left + c.width - right) / 2, h + 10, d.x, "dg-axis-label", "middle"), h += 16), (d.series.length > 1 || d.series[0].name) && (h = legend(c, d.series.map((s) => s.name || "series"), h + 4)), h + 4;
}
function legend(c, names, y) {
  let x = 2;
  for (let [i, n] of names.entries()) {
    let w = 16 + n.length * CHAR_W + 14;
    x > 2 && x + w > c.width && (x = 2, y += 18), c.el("line", { x1: x, x2: x + 12, y1: y + 8, y2: y + 8, class: `dg-series s${i}` }), c.text(x + 16, y + 12, n, "dg-tick"), x += w;
  }
  return y + 18;
}
function drawBar(c, d) {
  let labelW = Math.min(c.width * 0.4, Math.max(...d.bars.map((b) => b.label.length)) * CHAR_W + 6), values = d.bars.map((b) => b.value), lo = Math.min(0, ...values), hi = Math.max(0, ...values), valueW = Math.max(...values.map((v) => fmt(v).length)) * CHAR_W + 6, left = labelW + 6 + (lo < 0 ? valueW : 0), span = c.width - left - (hi > 0 ? valueW : 0) - 4, X = (v) => left + (v - lo) / (hi - lo || 1) * span, barH = 18, gap = 8, y = 4;
  for (let b of d.bars) {
    let rows = wrap(b.label, labelW / CHAR_W, 1);
    c.text(labelW, y + 13, rows[0], "dg-tick", "end");
    let [a, z] = [X(Math.min(0, b.value)), X(Math.max(0, b.value))];
    c.el("rect", { x: a, y, width: Math.max(1, z - a), height: barH, rx: 3, class: b.value < 0 ? "dg-bar neg" : "dg-bar" }), c.text(b.value < 0 ? a - 4 : z + 4, y + 13, fmt(b.value), "dg-tick", b.value < 0 ? "end" : "start"), y += barH + gap;
  }
  return c.el("line", { x1: X(0), x2: X(0), y1: 0, y2: y - gap + 4, class: "dg-axis" }), d.y && (c.text(left, y + 10, d.y, "dg-axis-label"), y += 16), y + 2;
}
function drawScale(c, d) {
  let X = (v) => 14 + (v - d.min) / (d.max - d.min) * (c.width - 14 - 14), levels = [-1, 1, -2, 2, -3, 3], ends = levels.map(() => -1 / 0), placed = [...d.points].sort((a, b) => a.value - b.value).map((p) => {
    let w = p.label.length * CHAR_W, x = X(p.value), li = ends.findIndex((end) => end + 6 < x - w / 2);
    return li < 0 && (li = levels.length - 1), ends[li] = x + w / 2, { p, x, level: levels[li] };
  }), lineY = 10 + Math.max(1, ...placed.filter((q) => q.level < 0).map((q) => -q.level)) * 18 + (d.spans.length ? 6 : 0);
  for (let s of d.spans)
    c.el("rect", { x: X(s.from), y: lineY - 6, width: Math.max(2, X(s.to) - X(s.from)), height: 12, rx: 6, class: "dg-span-band" });
  c.el("line", { x1: 14, x2: c.width - 14, y1: lineY, y2: lineY, class: "dg-axis" });
  for (let v of [d.min, d.max])
    c.el("line", { x1: X(v), x2: X(v), y1: lineY - 5, y2: lineY + 5, class: "dg-axis" });
  let bottom = lineY + 8, placeLabel = (x, y2, s, cls) => {
    let w = s.length * CHAR_W, anchor = x - w / 2 < 0 ? "start" : x + w / 2 > c.width ? "end" : "middle";
    c.text(anchor === "start" ? 0 : anchor === "end" ? c.width : x, y2, s, cls, anchor);
  };
  for (let q of placed) {
    c.el("circle", { cx: q.x, cy: lineY, r: 4, class: "dg-point" });
    let y2 = q.level < 0 ? lineY - 8 - (-q.level - 1) * 18 : lineY + 20 + (q.level - 1) * 18;
    q.p.label && placeLabel(q.x, y2, q.p.label, "dg-label"), bottom = Math.max(bottom, y2 + 4);
  }
  bottom = Math.max(bottom, lineY + 20 + 18 * Math.max(0, ...placed.filter((q) => q.level > 0).map((q) => q.level)) - 18 + 4);
  let tickY = bottom + 12;
  placeLabel(X(d.min), tickY, fmt(d.min), "dg-tick"), placeLabel(X(d.max), tickY, fmt(d.max), "dg-tick");
  let y = tickY + 6;
  for (let s of d.spans)
    s.label && (y += 16, placeLabel((X(s.from) + X(s.to)) / 2, y, `${s.label} (${fmt(s.from)}\u2013${fmt(s.to)})`, "dg-span-label"));
  return y + 6;
}
function describe(d) {
  switch (d.type) {
    case "flow": {
      let name = new Map(d.nodes.map((n) => [n.id, n.label]));
      return "Diagram: " + d.edges.map((e) => `${name.get(e.from)} \u2192 ${name.get(e.to)}${e.label ? ` (${e.label})` : ""}`).join("; ") + ".";
    }
    case "line":
      return `Line chart${d.y ? ` of ${d.y}` : ""}${d.x ? ` against ${d.x}` : ""}. ` + d.series.map((s) => `${s.name || "Series"}: ${s.points.map(([x, y]) => `(${fmt(x)}, ${fmt(y)})`).join(", ")}.`).join(" ") + d.spans.map((s) => ` Highlighted ${fmt(s.from)}\u2013${fmt(s.to)}${s.label ? `: ${s.label}` : ""}.`).join("") + d.marks.map((m) => ` Marked at ${fmt(m.x)}${m.label ? `: ${m.label}` : ""}.`).join("");
    case "bar":
      return `Bar chart${d.y ? ` of ${d.y}` : ""}: ` + d.bars.map((b) => `${b.label} ${fmt(b.value)}`).join("; ") + ".";
    case "scale":
      return `Scale from ${fmt(d.min)} to ${fmt(d.max)}. ` + d.points.map((p) => `${p.label || "point"} at ${fmt(p.value)}`).join("; ") + (d.spans.length ? ". " + d.spans.map((s) => `${s.label || "range"} from ${fmt(s.from)} to ${fmt(s.to)}`).join("; ") : "") + ".";
  }
}
function renderDiagram(doc, d, width) {
  let c = new Canvas(doc, Math.max(200, Math.min(720, Math.floor(width)))), height = d.type === "flow" ? drawFlow(c, d) : d.type === "line" ? drawLine(c, d) : d.type === "bar" ? drawBar(c, d) : drawScale(c, d), svg = c.finish(height), fig = doc.createElement("figure");
  fig.className = `diagram dg-${d.type}`;
  let id = `af-dg-${++uid}`;
  svg.setAttribute("role", "img"), svg.setAttribute("aria-labelledby", `${id}-cap`), svg.setAttribute("aria-describedby", `${id}-desc`);
  let desc = doc.createElement("p");
  desc.className = "sr-only", desc.id = `${id}-desc`, desc.textContent = describe(d);
  let cap = doc.createElement("figcaption");
  return cap.id = `${id}-cap`, cap.textContent = d.caption || "Diagram", fig.append(svg, cap, desc), fig;
}

// src/shared/mathtext.ts
var SYMBOLS = {
  cdot: "\xB7",
  times: "\xD7",
  div: "\xF7",
  pm: "\xB1",
  mp: "\u2213",
  leq: "\u2264",
  le: "\u2264",
  geq: "\u2265",
  ge: "\u2265",
  neq: "\u2260",
  ne: "\u2260",
  approx: "\u2248",
  sim: "\u223C",
  equiv: "\u2261",
  propto: "\u221D",
  infty: "\u221E",
  to: "\u2192",
  rightarrow: "\u2192",
  leftarrow: "\u2190",
  Rightarrow: "\u21D2",
  mapsto: "\u21A6",
  sum: "\u03A3",
  prod: "\u03A0",
  int: "\u222B",
  partial: "\u2202",
  nabla: "\u2207",
  in: "\u2208",
  notin: "\u2209",
  subset: "\u2282",
  subseteq: "\u2286",
  cup: "\u222A",
  cap: "\u2229",
  forall: "\u2200",
  exists: "\u2203",
  neg: "\xAC",
  land: "\u2227",
  lor: "\u2228",
  ldots: "\u2026",
  dots: "\u2026",
  cdots: "\u22EF",
  top: "\u1D40",
  circ: "\u2218",
  odot: "\u2299",
  oplus: "\u2295",
  otimes: "\u2297",
  prime: "\u2032",
  langle: "\u27E8",
  rangle: "\u27E9",
  lfloor: "\u230A",
  rfloor: "\u230B",
  lceil: "\u2308",
  rceil: "\u2309",
  mid: "|",
  vert: "|",
  Vert: "\u2016",
  log: "log",
  exp: "exp",
  max: "max",
  min: "min",
  arg: "arg",
  argmax: "argmax",
  argmin: "argmin",
  softmax: "softmax",
  sin: "sin",
  cos: "cos",
  tanh: "tanh",
  lim: "lim"
}, GREEK = "alpha \u03B1 beta \u03B2 gamma \u03B3 delta \u03B4 epsilon \u03B5 varepsilon \u03B5 zeta \u03B6 eta \u03B7 theta \u03B8 vartheta \u03D1 iota \u03B9 kappa \u03BA lambda \u03BB mu \u03BC nu \u03BD xi \u03BE pi \u03C0 rho \u03C1 sigma \u03C3 tau \u03C4 upsilon \u03C5 phi \u03C6 varphi \u03C6 chi \u03C7 psi \u03C8 omega \u03C9 Gamma \u0393 Delta \u0394 Theta \u0398 Lambda \u039B Xi \u039E Pi \u03A0 Sigma \u03A3 Phi \u03A6 Psi \u03A8 Omega \u03A9".split(" ");
for (let i = 0; i < GREEK.length; i += 2) SYMBOLS[GREEK[i]] = GREEK[i + 1];
var SUB = Object.fromEntries(
  [..."0123456789+-=()aehijklmnoprstuvx"].map((c, i) => [c, "\u2080\u2081\u2082\u2083\u2084\u2085\u2086\u2087\u2088\u2089\u208A\u208B\u208C\u208D\u208E\u2090\u2091\u2095\u1D62\u2C7C\u2096\u2097\u2098\u2099\u2092\u209A\u1D63\u209B\u209C\u1D64\u1D65\u2093"[i]])
), SUP = Object.fromEntries(
  [..."0123456789+-=()abcdefghijklmnoprstuvwxyzTV"].map((c, i) => [c, "\u2070\xB9\xB2\xB3\u2074\u2075\u2076\u2077\u2078\u2079\u207A\u207B\u207C\u207D\u207E\u1D43\u1D47\u1D9C\u1D48\u1D49\u1DA0\u1D4D\u02B0\u2071\u02B2\u1D4F\u02E1\u1D50\u207F\u1D52\u1D56\u02B3\u02E2\u1D57\u1D58\u1D5B\u02B7\u02E3\u02B8\u1DBB\u1D40\u2C7D"[i]])
), BLACKBOARD = { R: "\u211D", N: "\u2115", Z: "\u2124", Q: "\u211A", C: "\u2102", E: "\u{1D53C}", P: "\u2119" };
SUP["\u2217"] = "*";
SUP["*"] = "*";
SUP["\u2032"] = "\u2032";
function arg(s, i) {
  for (; s[i] === " "; ) i++;
  if (s[i] === "{") {
    let depth = 0;
    for (let j = i; j < s.length; j++)
      if (s[j] === "{") depth++;
      else if (s[j] === "}" && --depth === 0) return [s.slice(i + 1, j), j + 1];
    return [s.slice(i + 1), s.length];
  }
  if (s[i] === "\\") {
    let m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
    if (m) return [m[0], i + m[0].length];
  }
  return [s[i] ?? "", i + 1];
}
var simple = (t) => /^√?[\p{L}\p{N}.′]+$/u.test(t), SPACED = /* @__PURE__ */ new Set(["leq", "le", "geq", "ge", "neq", "ne", "approx", "equiv", "sim", "propto", "to", "rightarrow", "leftarrow", "Rightarrow", "mapsto", "in", "notin", "subset", "subseteq", "times"]), wrapIf = (t) => simple(t) ? t : `(${t})`;
function script(t, map, mark) {
  let chars = [...t];
  return chars.length && chars.every((c) => map[c] !== void 0) ? chars.map((c) => map[c]).join("") : mark === "_" && simple(t) ? `_${t}` : `${mark}${wrapIf(t)}`;
}
function texBody(src) {
  let out = "", i = 0;
  for (; i < src.length; ) {
    let c = src[i];
    if (c === "\\") {
      let m = /^\\([A-Za-z]+|.)/.exec(src.slice(i));
      if (!m) {
        i++;
        continue;
      }
      let name = m[1];
      if (i += m[0].length, /^[A-Za-z]/.test(name)) for (; src[i] === " "; ) i++;
      if (name === "frac" || name === "dfrac" || name === "tfrac") {
        let [a, j] = arg(src, i), [b, k] = arg(src, j);
        i = k, out += `${wrapIf(texBody(a))}/${wrapIf(texBody(b))}`;
      } else if (name === "mathbb") {
        let [a, j] = arg(src, i);
        i = j, out += [...a].map((ch) => BLACKBOARD[ch] ?? ch).join("");
      } else if (name === "sqrt") {
        let [a, j] = arg(src, i);
        i = j, out += `\u221A${wrapIf(texBody(a))}`;
      } else if (/^(mathrm|text|textrm|mathbf|mathit|mathsf|mathtt|mathcal|mathfrak|mathscr|operatorname|boldsymbol|bm|hat|bar|tilde|vec|overline|widetilde|widehat)$/.test(name)) {
        let [a, j] = arg(src, i);
        i = j, out += texBody(a);
      } else /^(left|right|big|Big|bigg|Bigg|displaystyle|textstyle|limits|nolimits)$/.test(name) || (/^[,;:! ]$/.test(name) || name === "quad" || name === "qquad" ? out += " " : /^[{}$%&#_|]$/.test(name) ? out += name : SPACED.has(name) ? out += ` ${SYMBOLS[name]} ` : out += SYMBOLS[name] ?? name);
    } else if (c === "_" || c === "^") {
      let [a, j] = arg(src, i + 1);
      i = j, out += script(texBody(a), c === "_" ? SUB : SUP, c);
    } else c === "{" || c === "}" ? i++ : c === "~" ? (out += " ", i++) : (out += c === "-" ? "\u2212" : c === "*" ? "\u2217" : c, i++);
  }
  return out.replace(/\s+/g, " ").trim();
}
var INLINE = /\$\$([^$]+?)\$\$|(?<![\\$\w])\$(?![\s$])([^$\n]*?[^\s$\\])\$(?![\w$])|\\\((.+?)\\\)/g;
function looksLikeTex(body) {
  return /^\s|\s$/.test(body) ? !1 : /[\\^_{}]/.test(body) || /^[\p{L}\p{N}.,+\-=()\s′*]{1,12}$/u.test(body);
}
function texToText(s) {
  return s.replace(INLINE, (whole, display, inline, paren) => {
    let body = display ?? inline ?? paren ?? "";
    return inline !== void 0 && !looksLikeTex(body) ? whole : texBody(body);
  });
}

// src/shared/markdown.ts
function parseInline(src) {
  let out = [], re = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|\*\*([^*\n]+?)\*\*|__([^_\n]+?)__|(?<![\w*])\*([^*\s][^*\n]*?)(?<!\s)\*(?![\w*])|(?<![\w])_([^_\s][^_\n]*?)_(?![\w])/g, last = 0;
  for (let m = re.exec(src); m; m = re.exec(src))
    m.index > last && out.push({ kind: "text", text: src.slice(last, m.index) }), m[2] !== void 0 ? out.push({ kind: "code", text: m[2].trim() || m[2] }) : m[3] !== void 0 || m[4] !== void 0 ? out.push({ kind: "strong", text: m[3] ?? m[4] }) : out.push({ kind: "em", text: m[5] ?? m[6] }), last = re.lastIndex;
  return last < src.length && out.push({ kind: "text", text: src.slice(last) }), out;
}
function readableMath(src) {
  return src.split(/(`+[^`]*?`+)/).map((piece, i) => i % 2 ? piece : texToText(piece)).join("");
}
function appendInline(doc, parent, src) {
  for (let part of parseInline(readableMath(src))) {
    if (part.kind === "text") {
      parent.appendChild(doc.createTextNode(part.text));
      continue;
    }
    let el = doc.createElement(part.kind === "code" ? "code" : part.kind);
    el.textContent = part.text, parent.appendChild(el);
  }
}
var TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/, isTableStart = (lines, i) => lines[i].includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-");
function cells(line) {
  return line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|")).slice(0, 20);
}
function parseBlocks(src, partial = !1) {
  let lines = src.replace(/\r\n?/g, `
`).split(`
`), blocks = [], i = 0, isBlank = (l) => l.trim() === "";
  for (; i < lines.length; ) {
    let line = lines[i];
    if (isBlank(line)) {
      i++;
      continue;
    }
    let fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
    if (fence) {
      let body = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith(fence[1]); ) body.push(lines[i++]);
      let open = i >= lines.length;
      i++, fence[2].toLowerCase() === "diagram" && open && partial ? blocks.push({ kind: "diagram-pending" }) : fence[2].toLowerCase() === "diagram" ? blocks.push({ kind: "diagram", diagram: parseDiagram(body.join(`
`)) }) : blocks.push({ kind: "code", lang: fence[2], text: body.join(`
`) });
      continue;
    }
    if (isTableStart(lines, i)) {
      let head = cells(line), align = cells(lines[i + 1]).map((c) => /^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : /^:-/.test(c) ? "left" : ""), rows = [];
      for (i += 2; i < lines.length && !isBlank(lines[i]) && lines[i].includes("|") && rows.length < 60; ) rows.push(cells(lines[i++]));
      blocks.push({ kind: "table", head, align, rows });
      continue;
    }
    let h = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/);
    if (h) {
      blocks.push({ kind: "h", level: h[1].length, text: h[2] }), i++;
      continue;
    }
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      blocks.push({ kind: "hr" }), i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      let body = [];
      for (; i < lines.length && /^\s*>/.test(lines[i]); ) body.push(lines[i++].replace(/^\s*>\s?/, ""));
      blocks.push({ kind: "quote", text: body.join(" ") });
      continue;
    }
    let ul = /^\s*[-*+]\s+/, ol = /^\s*(\d+)[.)]\s+/;
    if (ul.test(line) || ol.test(line)) {
      let ordered = ol.test(line), re = ordered ? ol : ul, items = [], start = ordered ? Number(line.match(ol)[1]) : void 0;
      for (; i < lines.length && !isBlank(lines[i]); ) {
        if (re.test(lines[i])) items.push(lines[i].replace(re, ""));
        else if (items.length && /^\s+/.test(lines[i])) items[items.length - 1] += " " + lines[i].trim();
        else break;
        i++;
      }
      blocks.push(ordered ? { kind: "ol", items, start } : { kind: "ul", items });
      continue;
    }
    let para = [];
    for (; i < lines.length && !isBlank(lines[i]) && !/^\s*(```|~~~|#{1,6}\s|>|[-*+]\s|\d+[.)]\s)/.test(lines[i]) && !isTableStart(lines, i); ) para.push(lines[i++].trim());
    para.length === 0 && para.push(lines[i++].trim()), blocks.push({ kind: "p", text: para.join(" ") });
  }
  return blocks;
}
function renderMarkdown(doc, src, opts = {}) {
  let frag = doc.createDocumentFragment();
  for (let b of parseBlocks(src, opts.partial))
    switch (b.kind) {
      case "diagram-pending": {
        let p = doc.createElement("p");
        p.className = "diagram-pending", p.textContent = "Drawing a diagram\u2026", frag.appendChild(p);
        break;
      }
      case "p": {
        let p = doc.createElement("p");
        appendInline(doc, p, b.text), frag.appendChild(p);
        break;
      }
      case "h": {
        let el = doc.createElement(`h${Math.min(6, b.level + 2)}`);
        appendInline(doc, el, b.text), /^reading on\b/i.test(b.text.trim()) && (el.className = "reading-on"), frag.appendChild(el);
        break;
      }
      case "diagram": {
        if (b.diagram)
          frag.appendChild(renderDiagram(doc, b.diagram, opts.width ?? 320));
        else {
          let p = doc.createElement("p");
          p.className = "diagram-missing", p.textContent = "A diagram was suggested here but was not in a format the panel can draw.", frag.appendChild(p);
        }
        break;
      }
      case "table": {
        let wrapEl = doc.createElement("div");
        wrapEl.className = "table-wrap", wrapEl.tabIndex = 0;
        let table = doc.createElement("table"), row = (cellsIn, tag, n2) => {
          let tr = doc.createElement("tr");
          for (let c = 0; c < n2; c++) {
            let cell = doc.createElement(tag);
            b.align[c] && (cell.className = `al-${b.align[c]}`), appendInline(doc, cell, cellsIn[c] ?? ""), tr.appendChild(cell);
          }
          return tr;
        }, n = b.head.length, thead = doc.createElement("thead");
        thead.appendChild(row(b.head, "th", n));
        let tbody = doc.createElement("tbody");
        for (let r of b.rows) tbody.appendChild(row(r, "td", n));
        table.append(thead, tbody), wrapEl.appendChild(table), frag.appendChild(wrapEl);
        break;
      }
      case "ul":
      case "ol": {
        let list2 = doc.createElement(b.kind);
        b.kind === "ol" && b.start && b.start !== 1 && list2.setAttribute("start", String(b.start));
        for (let item of b.items) {
          let li = doc.createElement("li");
          appendInline(doc, li, item), list2.appendChild(li);
        }
        frag.appendChild(list2);
        break;
      }
      case "code": {
        let pre = doc.createElement("pre"), code = doc.createElement("code");
        code.textContent = b.text, b.lang && (pre.dataset.lang = b.lang), pre.tabIndex = 0, pre.appendChild(code), frag.appendChild(pre);
        break;
      }
      case "quote": {
        let q = doc.createElement("blockquote");
        appendInline(doc, q, b.text), frag.appendChild(q);
        break;
      }
      case "hr":
        frag.appendChild(doc.createElement("hr"));
        break;
    }
  return frag;
}

// src/shared/protocol.ts
var LIMITS = {
  targetChars: 8e3,
  contextChars: 1200,
  // backend accepts up to 2000 per side
  titleChars: 300,
  urlChars: 2048,
  trailItems: 6,
  trailChars: 200,
  earlierChars: 6e3,
  // page text before the selection
  laterChars: 2e3,
  // page text after the selection
  excerptChars: 1500,
  // opening text of the page, for the page check
  signalChars: 60,
  ldTypes: 10,
  imageBytes: 1572864,
  imageSide: 2048,
  imagePixels: 4194304,
  minImageSide: 4,
  // Crops are scaled to fit this before encoding.
  cropMaxSide: 1600,
  cropMaxPixels: 24e5,
  maxFrameBytes: 7340032
}, tabKey = (tabId2) => `tab:${tabId2}`, BACKEND_KEY = "backend";

// src/sidepanel/problems.ts
var STATUS = "Run ./scripts/status.sh in the ask-feynman folder to check every part.", GUIDANCE = {
  docker_not_running: { title: "Docker is not running", steps: ["Start OrbStack or Docker Desktop and wait until it is ready.", "Click Try again."], retry: !0 },
  docker_cli_missing: { title: "Docker was not found", steps: ["Install or start OrbStack or Docker Desktop.", "Run ./scripts/install.sh again."], retry: !0 },
  container_missing: { title: "The backend container does not exist", steps: ["In the ask-feynman folder run: docker compose up -d", "Click Try again."], retry: !0 },
  container_stopped: { title: "The backend container is stopped", steps: ["In the ask-feynman folder run: docker compose up -d", "Click Try again."], retry: !0 },
  launcher_config_missing: { title: "The launcher is not set up", steps: ["Run ./scripts/install.sh."], retry: !0 },
  native_host_missing: { title: "The native host is not registered", steps: ["Run ./scripts/install.sh.", "Reload Ask Feynman in chrome://extensions."], retry: !0 },
  native_host_forbidden: { title: "Extension ID does not match the native host", steps: ["Load the extension from extension/dist (its ID must match extension/extension-id.txt).", "Run ./scripts/install.sh."], retry: !0 },
  host_exited: { title: "The backend connection closed", steps: [STATUS], retry: !0 },
  connection_lost: { title: "The answer did not arrive", steps: ["Click Try again to send it once more."], retry: !0 },
  missing_credentials: {
    title: "No OpenRouter key is set",
    steps: ["Put OPENROUTER_API_KEY=\u2026 in the .env file in the ask-feynman folder.", "Run: docker compose up -d --force-recreate", "Click Try again."],
    retry: !0
  },
  invalid_credentials: {
    title: "OpenRouter rejected the key",
    steps: ["Replace OPENROUTER_API_KEY in .env with a valid key from openrouter.ai/keys.", "Run: docker compose up -d --force-recreate"],
    retry: !0
  },
  insufficient_credits: { title: "Not enough OpenRouter credits", steps: ["Add credits at openrouter.ai/credits, then click Try again."], retry: !0 },
  rate_limited: { title: "Rate limited", steps: ["Wait a minute, then click Try again."], retry: !0 },
  model_unavailable: {
    title: "The model is unavailable",
    steps: ["Your selection is kept; try again later.", "If the model was retired or mistyped, change OPENROUTER_MODEL in compose.yaml, then run: docker compose up -d"],
    retry: !0
  },
  image_unsupported: { title: "The image could not be processed", steps: ["Your selection is kept. Try again later, or select a smaller region."], retry: !0 },
  content_rejected: { title: "The request was declined", steps: ["The provider declined this content."], retry: !1 },
  upstream_timeout: { title: "OpenRouter took too long", steps: ["Click Try again."], retry: !0 },
  upstream_error: { title: "OpenRouter had a problem", steps: ["Click Try again in a moment."], retry: !0 },
  connection_failed: { title: "Could not reach OpenRouter", steps: ["Check your internet connection, then click Try again."], retry: !0 },
  bad_upstream_response: { title: "Unexpected response from OpenRouter", steps: ["Click Try again."], retry: !0 },
  empty_answer: { title: "The model returned no answer", steps: ["Click Try again, or select a shorter passage."], retry: !0 },
  invalid_reply: {
    title: "The answer did not follow the format",
    steps: ["The model sent a reply that failed the answer check twice, so nothing is shown.", "Click Try again, or select a shorter passage."],
    retry: !0
  },
  message_too_large: { title: "The selection is too large", steps: ["Select a smaller passage or region."], retry: !1 },
  invalid_request: { title: "The request was rejected", steps: ["Reload the extension and run ./scripts/install.sh so both sides match."], retry: !1 },
  busy: { title: "Too many explanations at once", steps: ["Wait for the others to finish, then click Try again."], retry: !0 },
  not_an_article: {
    title: "Off for this page",
    steps: ["Ask Feynman runs on articles. If this page is one, explain it anyway or always allow the site. Site lists edits both lists."],
    retry: !1
  },
  no_selection: { title: "No selection found", steps: ["Select text on the page first, or paste it below."], retry: !1 },
  capture_blocked: { title: "This page cannot be captured", steps: ["Paste the text into the box below instead."], retry: !1 },
  crop_failed: { title: "The region could not be prepared", steps: ["Start region selection again and drag a smaller area."], retry: !1 },
  invalid_crop: { title: "The region could not be used", steps: ["Start region selection again."], retry: !1 }
};
function guidanceFor(code) {
  return GUIDANCE[code] ?? { title: "Something went wrong", steps: [STATUS], retry: !0 };
}

// src/sidepanel/sidepanel.ts
var $ = (id) => document.getElementById(id), ui = {
  backend: $("backend"),
  source: $("source"),
  sourceKind: $("source-kind"),
  preview: $("preview"),
  toggle: $("toggle"),
  sourceNote: $("source-note"),
  sourcePage: $("source-page"),
  answer: $("answer"),
  loading: $("loading"),
  loadingText: $("loading-text"),
  cancel: $("cancel"),
  body: $("body"),
  problem: $("problem"),
  problemTitle: $("problem-title"),
  problemMessage: $("problem-message"),
  problemSteps: $("problem-steps"),
  retry: $("retry"),
  override: $("override"),
  anyway: $("anyway"),
  allowSite: $("allow-site"),
  meta: $("meta"),
  json: $("json"),
  jsonText: $("json-text"),
  region: $("region"),
  lists: $("lists"),
  manual: $("manual"),
  manualText: $("manual-text"),
  manualGo: $("manual-go"),
  manualClear: $("manual-clear"),
  manualError: $("manual-error")
}, tabId = -1, renderedRequest = "", shown = null, answerWidth = 0, configuredModel = "";
function send(msg) {
  return chrome.runtime.sendMessage(msg).catch(() => {
  });
}
function renderSource(sel, sent) {
  ui.preview.replaceChildren();
  let long = !1;
  if (sel.kind === "text") {
    let t = sel.text;
    if (ui.sourceKind.textContent = t.format === "code" ? `Code${t.language ? ` \xB7 ${t.language}` : ""}` : t.format === "math" ? "Math" : "Text", t.format === "code") {
      let pre = document.createElement("pre");
      pre.tabIndex = 0, pre.textContent = t.target, ui.preview.appendChild(pre);
    } else {
      let q = document.createElement("blockquote");
      q.className = t.format === "math" ? "quote math" : "quote", q.textContent = texToText(t.target), ui.preview.appendChild(q);
    }
    if (t.notation) {
      let p = document.createElement("p");
      p.className = "note", p.textContent = `In the expression: ${texBody(t.notation)}`, ui.preview.appendChild(p);
    }
    long = t.target.split(`
`).length > 7 || t.target.length > 500;
  } else {
    ui.sourceKind.textContent = sel.context ? "Region + context" : "Region";
    let fig = (crop, label2, cls) => {
      let f = document.createElement("figure");
      f.className = cls;
      let img = document.createElement("img");
      img.src = `data:${crop.mime};base64,${crop.data}`, img.alt = label2, img.width = crop.width, img.height = crop.height;
      let cap = document.createElement("figcaption");
      return cap.textContent = `${label2} \xB7 ${crop.width}\xD7${crop.height}`, f.append(img, cap), f;
    };
    ui.preview.appendChild(fig(sel.target, "Target", "target")), sel.context && ui.preview.appendChild(fig(sel.context, "Context", "context"));
    let shown2 = (c) => c.height * Math.min(1, (ui.preview.clientWidth || 320) / c.width);
    long = shown2(sel.target) + (sel.context ? shown2(sel.context) : 0) > 260;
  }
  renderPage(sel.page, sent);
  let notes = [];
  sel.truncated && notes.push(`Only the first ${LIMITS.targetChars.toLocaleString()} characters were sent.`), sel.source === "menu" && notes.push("Read from Chrome's selection text; line breaks may be lost."), ui.sourceNote.textContent = notes.join(" "), ui.sourceNote.hidden = notes.length === 0, setCollapsed(long), ui.toggle.hidden = !long, ui.source.hidden = !1;
}
function renderPage(page, sent) {
  let p = ui.sourcePage;
  if (p.replaceChildren(), !page?.title && !page?.trail?.length) {
    p.hidden = !0;
    return;
  }
  let where = document.createElement("span");
  where.className = "where", where.textContent = [page.title, ...page.trail ?? []].filter(Boolean).join(" \u203A "), p.appendChild(where);
  let words = (s) => s ? s.split(/\s+/).filter(Boolean).length : 0, [before, after] = [words(page.earlier), words(page.later)];
  if (sent && (before || after)) {
    let note = document.createElement("span");
    note.className = "sent", note.textContent = `Page text sent with it: ${before.toLocaleString()} words before, ${after.toLocaleString()} after.`, p.appendChild(note);
  }
  p.hidden = !1;
}
function setCollapsed(collapsed) {
  ui.preview.classList.toggle("collapsed", collapsed), ui.toggle.setAttribute("aria-expanded", String(!collapsed)), ui.toggle.textContent = collapsed ? "Show all" : "Collapse";
}
function renderProblem(code, message, canRetry) {
  let g = guidanceFor(code);
  ui.problemTitle.textContent = g.title, ui.problemMessage.textContent = message, ui.problemSteps.replaceChildren(
    ...g.steps.map((s) => {
      let li = document.createElement("li");
      return li.textContent = s, li;
    })
  ), ui.retry.hidden = !(g.retry && canRetry), ui.override.hidden = !(code === "not_an_article" && canRetry), ui.allowSite.hidden = !shown?.selection?.page?.url, ui.anyway.disabled = ui.allowSite.disabled = !1, ui.problem.hidden = !1, ["capture_blocked", "no_selection"].includes(code) && (ui.manual.open = !0);
}
function renderAnswer(answer, partial = !1) {
  answerWidth = ui.body.clientWidth, ui.body.replaceChildren(renderMarkdown(document, answer, { width: answerWidth || 320, partial }));
}
function renderStreaming(answer) {
  ui.loadingText.textContent = shown?.retried ? "Writing (second try)\u2026" : "Writing\u2026", renderAnswer(answer, !0);
}
function showRetrying() {
  ui.body.replaceChildren(), ui.loadingText.textContent = "The reply did not match the answer format. Asking again\u2026";
}
var KIND_NAMES = {
  article: "an article",
  product_or_shop: "a shop or product page",
  feed_or_social: "a feed or social page",
  other: "not an article",
  unsure: "unclear"
};
function gateNote(g) {
  if (!g) return "";
  if (g.by === "you") return "Page check skipped: you chose to explain it.";
  if (g.by === "list") return g.pattern ? `Page check skipped: ${g.pattern} is on your "always" list.` : 'Page check skipped: this site is on your "always" list.';
  let what = KIND_NAMES[g.kind] ?? g.kind;
  return g.by === "model" ? `Page check: ${what} (${Math.round((g.probability ?? 0) * 100)}%).` : `Page check by page rules: ${what}.`;
}
function render(state) {
  if (shown = state, !state) {
    ui.source.hidden = !0, ui.answer.hidden = !0, renderedRequest = "";
    return;
  }
  let key = `${state.requestId}:${state.status}`;
  if (key === renderedRequest) {
    state.status === "pending" && (state.answer ? renderStreaming(state.answer) : state.retried && showRetrying());
    return;
  }
  switch (renderedRequest = key, state.selection ? renderSource(state.selection, state.error?.code !== "not_an_article") : ui.source.hidden = !0, ui.answer.hidden = !1, ui.loading.hidden = state.status !== "pending", ui.loadingText.textContent = "Working out an explanation\u2026", ui.answer.setAttribute("aria-busy", String(state.status === "pending")), ui.body.replaceChildren(), ui.problem.hidden = !0, ui.override.hidden = !0, ui.meta.hidden = !0, ui.meta.className = "meta", ui.json.hidden = !0, ui.json.open = !1, state.status) {
    case "pending":
      ui.cancel.disabled = !1, state.answer ? renderStreaming(state.answer) : state.retried && showRetrying();
      break;
    case "done": {
      renderAnswer(state.answer ?? "");
      let notes = [];
      state.model && notes.push(`Model: ${state.model}`);
      let gate = gateNote(state.gate);
      if (gate && notes.push(gate), state.truncated && notes.push("The answer was cut off at the length limit."), state.model && configuredModel && !configuredModel.startsWith("~") && !state.model.startsWith(configuredModel) && (notes.push(`Note: OpenRouter reported a different model than ${configuredModel}.`), ui.meta.classList.add("warn")), ui.meta.replaceChildren(), state.attempts) {
        let chip = document.createElement("span");
        chip.className = state.attempts > 1 ? "chip retried" : "chip", chip.textContent = state.attempts > 1 ? "Valid JSON after 1 retry" : "Valid JSON", ui.meta.append(chip, notes.length ? " \xB7 " : "");
      }
      ui.meta.append(notes.join(" \xB7 ")), ui.meta.hidden = notes.length === 0 && !state.attempts, state.json && (ui.jsonText.textContent = state.json, ui.json.hidden = !1);
      break;
    }
    case "cancelled":
      renderProblem("cancelled", "You cancelled this explanation.", !!state.selection), ui.problemTitle.textContent = "Cancelled", ui.problemSteps.replaceChildren(), ui.retry.hidden = !state.selection;
      break;
    case "error":
      renderProblem(state.error?.code ?? "internal", state.error?.message ?? "Unknown problem.", !!state.selection);
      break;
  }
}
function renderBackend(b) {
  let chip = ui.backend;
  if (chip.className = "chip", b?.model && (configuredModel = b.model), !b || b.state === "checking") {
    chip.textContent = "Checking backend\u2026";
    return;
  }
  b.state === "ok" && b.credentials === "present" ? (chip.textContent = "Backend ready", chip.classList.add("ok"), chip.title = [b.model ? `Model: ${b.model}` : "", b.gateKey === "missing" ? "No page-check key (OPENROUTER_JEV_API_KEY): page rules decide alone." : ""].filter(Boolean).join(`
`)) : b.state === "ok" ? (chip.textContent = "Key missing", chip.classList.add("warn"), chip.title = "Add OPENROUTER_API_KEY to .env, then docker compose up -d --force-recreate") : (chip.textContent = guidanceFor(b.error?.code ?? "").title, chip.classList.add("bad"), chip.title = b.error?.message ?? "");
}
function showManualError(msg) {
  ui.manualError.textContent = msg, ui.manualError.hidden = !msg;
}
function clearManual() {
  ui.manualText.value = "", showManualError("");
}
async function submitManual() {
  let text = ui.manualText.value;
  if (!text.trim()) return showManualError("Paste some text first.");
  let looksLikeCode = /^( {2,}|\t)\S/m.test(text) || /[;{}]\s*$/m.test(text), r = await send({ type: "manual-explain", tabId, selection: { kind: "text", text: { target: text, format: looksLikeCode ? "code" : "prose" } } });
  if (!r?.ok) return showManualError(r?.message ?? "Could not send the text.");
  clearManual(), ui.manual.open = !1;
}
async function resolveTab() {
  let fromUrl = Number(new URLSearchParams(location.search).get("tab"));
  if (Number.isInteger(fromUrl) && fromUrl >= 0) return fromUrl;
  let [active] = await chrome.tabs.query({ active: !0, currentWindow: !0 });
  return active?.id ?? -1;
}
async function main() {
  tabId = await resolveTab(), ui.toggle.addEventListener("click", () => setCollapsed(ui.toggle.getAttribute("aria-expanded") === "true")), ui.cancel.addEventListener("click", () => {
    ui.cancel.disabled = !0, send({ type: "cancel", tabId });
  }), ui.retry.addEventListener("click", () => {
    ui.retry.hidden = !0, send({ type: "retry", tabId });
  });
  let override = (remember) => {
    ui.anyway.disabled = ui.allowSite.disabled = !0, send({ type: "page-override", tabId, remember });
  };
  ui.anyway.addEventListener("click", () => override(!1)), ui.allowSite.addEventListener("click", () => override(!0)), ui.lists.addEventListener("click", () => void chrome.runtime.openOptionsPage()), ui.region.addEventListener("click", async () => {
    (await send({ type: "start-region", tabId }))?.ok || ui.region.blur();
  }), ui.manualGo.addEventListener("click", () => void submitManual()), ui.manualClear.addEventListener("click", clearManual), ui.manualText.addEventListener("keydown", (e) => {
    e.key === "Enter" && (e.metaKey || e.ctrlKey) && submitManual();
  });
  let key = tabKey(tabId), initial = await chrome.storage.session.get([key, BACKEND_KEY]);
  render(initial[key] ?? null), renderBackend(initial[BACKEND_KEY]), chrome.storage.session.onChanged.addListener((changes) => {
    changes[key] && render(changes[key].newValue ?? null), changes[BACKEND_KEY] && renderBackend(changes[BACKEND_KEY].newValue);
  });
  let resizeTimer = 0;
  new ResizeObserver(() => {
    clearTimeout(resizeTimer), resizeTimer = window.setTimeout(() => {
      shown?.status === "done" && Math.abs(ui.body.clientWidth - answerWidth) > 8 && renderAnswer(shown.answer ?? "");
    }, 120);
  }).observe(ui.body), send({ type: "check-backend" });
}
main();
