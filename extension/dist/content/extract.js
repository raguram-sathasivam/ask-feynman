"use strict";
(() => {
  // src/content/extract.ts
  var MATH_SELECTOR = ".katex, mjx-container, .MathJax, .MathJax_Display, .MathJax_SVG, math", SKIP_TAGS = /* @__PURE__ */ new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "IFRAME", "OBJECT", "BUTTON", "SELECT", "CANVAS"]), BLOCK_TAGS = /* @__PURE__ */ new Set([
    "ADDRESS",
    "ARTICLE",
    "ASIDE",
    "BLOCKQUOTE",
    "DD",
    "DIV",
    "DL",
    "DT",
    "FIELDSET",
    "FIGCAPTION",
    "FIGURE",
    "FOOTER",
    "FORM",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "HEADER",
    "HR",
    "LI",
    "MAIN",
    "NAV",
    "OL",
    "P",
    "PRE",
    "SECTION",
    "TABLE",
    "TR",
    "UL",
    "CAPTION",
    "DETAILS",
    "SUMMARY"
  ]), CONTEXT_BLOCK = "p, li, td, th, dd, dt, blockquote, figcaption, pre, h1, h2, h3, h4, h5, h6, caption, summary";
  function el(n) {
    return n ? n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement : null;
  }
  function mathContainer(n) {
    let found = el(n)?.closest(MATH_SELECTOR) ?? null;
    for (; found; ) {
      let outer = found.parentElement?.closest(MATH_SELECTOR) ?? null;
      if (!outer) break;
      found = outer;
    }
    return found;
  }
  function linearizeMathML(math) {
    let parts = [], walk = (n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        let t = n.textContent?.trim();
        t && parts.push(t);
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      let tag = n.localName;
      tag === "annotation" || tag === "annotation-xml" || n.childNodes.forEach(walk);
    };
    return walk(math), parts.join(" ");
  }
  function mathNotation(c) {
    let tex = c.querySelector('annotation[encoding="application/x-tex"], annotation[encoding="TeX"]');
    if (tex?.textContent?.trim()) return tex.textContent.trim();
    let dataLatex = c.getAttribute("data-latex") ?? c.querySelector("[data-latex]")?.getAttribute("data-latex");
    if (dataLatex) return dataLatex.trim();
    let sib = c.nextElementSibling;
    for (; sib && /MathJax/.test(sib.className) && sib.tagName !== "SCRIPT"; ) sib = sib.nextElementSibling;
    if (sib?.tagName === "SCRIPT" && /^math\/tex/.test(sib.getAttribute("type") ?? "")) return (sib.textContent ?? "").trim();
    let math = c.localName === "math" ? c : c.querySelector("math");
    if (math) {
      let alt = math.getAttribute("alttext");
      if (alt?.trim()) return alt.trim();
      let lin = linearizeMathML(math);
      if (lin) return lin;
    }
    return (c.getAttribute("aria-label") ?? c.textContent ?? "").trim();
  }
  function isAssistive(e) {
    return e.matches(".katex-mathml, mjx-assistive-mml, annotation, annotation-xml, .MJX_Assistive_MathML, script");
  }
  function hidden(e) {
    if (e.hasAttribute("hidden")) return !0;
    try {
      let cs = e.ownerDocument.defaultView?.getComputedStyle(e);
      return cs?.display === "none" || cs?.visibility === "hidden";
    } catch {
      return !1;
    }
  }
  function serializeRange(range, opts = {}) {
    let w = { out: [], mathChars: 0 }, clip = (t) => {
      let s = t.data;
      return t === range.endContainer && (s = s.slice(0, range.endOffset)), t === range.startContainer && (s = s.slice(range.startOffset)), s;
    }, inPre = (n) => !!el(n)?.closest('pre, textarea, code[style*="pre"]') || isPreStyled(el(n)), emitText = (t) => {
      let s = clip(t);
      s && w.out.push(inPre(t) ? s : s.replace(/[ \t\r\n\f]+/g, " "));
    }, visit = (n) => {
      if (n.nodeType === Node.TEXT_NODE) {
        emitText(n);
        return;
      }
      if (n.nodeType !== Node.ELEMENT_NODE) return;
      let e = n;
      if (SKIP_TAGS.has(e.tagName) || hidden(e) || opts.visibleMathOnly && isAssistive(e)) return;
      if (!opts.visibleMathOnly && e.matches(MATH_SELECTOR) && mathContainer(e) === e) {
        let tex = mathNotation(e);
        tex && (w.out.push(`${MARK}$${tex}$${MARK}`), w.mathChars += tex.length);
        return;
      }
      if (e.tagName === "BR") {
        w.out.push(`
`);
        return;
      }
      (e.tagName === "TD" || e.tagName === "TH") && w.out.push("	");
      let block = BLOCK_TAGS.has(e.tagName);
      block && w.out.push(`
`);
      for (let c of Array.from(e.childNodes)) range.intersectsNode(c) && visit(c);
      block && w.out.push(`
`);
    }, root = range.commonAncestorContainer;
    if (root.nodeType === Node.TEXT_NODE) emitText(root);
    else for (let c of Array.from(root.childNodes)) range.intersectsNode(c) && visit(c);
    return { text: tidy(w.out.join("")), mathChars: w.mathChars };
  }
  function isPreStyled(e) {
    if (!e) return !1;
    let ws = "";
    try {
      ws = e.ownerDocument.defaultView?.getComputedStyle(e).whiteSpace ?? "";
    } catch {
    }
    return ws === "pre" || ws === "pre-wrap" || ws === "break-spaces";
  }
  var MARK = "";
  function tidy(s) {
    return s.replace(/[ ]*\u0001+[ ]*/g, (m, off, all) => off === 0 || off + m.length === all.length ? "" : " ").replace(/ ?\u0001+ ?/g, " ").replace(/[ \t]*\n[ \t]*(?=\n)/g, `
`).replace(/\n{3,}/g, `

`).replace(/^\n+|\n+$/g, "").replace(/^ (?=\S)/, "").replace(/(?<=\S) $/, "");
  }
  function keepEnd(s, max) {
    if (s.length <= max) return s;
    let cut = s.slice(s.length - max), sp = cut.search(/\s/);
    return "\u2026" + (sp >= 0 && sp < 40 ? cut.slice(sp + 1) : cut);
  }
  function keepStart(s, max) {
    if (s.length <= max) return s;
    let cut = s.slice(0, max), sp = cut.search(/\s\S*$/);
    return (sp > max - 40 ? cut.slice(0, sp) : cut) + "\u2026";
  }
  function rangeText(doc, startNode, startOffset, endNode, endOffset) {
    let r = doc.createRange();
    try {
      r.setStart(startNode, startOffset), r.setEnd(endNode, endOffset);
    } catch {
      return "";
    }
    return serializeRange(r).text;
  }
  function besideNode(doc, block, n, side) {
    let r = doc.createRange();
    try {
      side === "before" ? (r.setStart(block, 0), r.setEndBefore(n)) : (r.setStartAfter(n), r.setEnd(block, block.childNodes.length));
    } catch {
      return "";
    }
    return serializeRange(r).text;
  }
  function languageOf(e) {
    for (let cur = e; cur; cur = cur.parentElement) {
      let m = (cur.getAttribute("class") ?? "").match(/(?:^|\s)(?:language|lang)-([\w+#.-]+)/);
      if (m) return m[1].slice(0, 40);
      if (cur.tagName === "PRE") break;
    }
  }
  function fromTextControl(doc) {
    let a = doc.activeElement;
    if (!a || !(a.tagName === "TEXTAREA" || a.tagName === "INPUT" && /^(text|search|url)$/i.test(a.type))) return null;
    let s = a.selectionStart ?? 0, e = a.selectionEnd ?? 0;
    if (e <= s) return null;
    let v = a.value;
    return {
      target: v.slice(s, e),
      before: keepEnd(v.slice(Math.max(0, s - 1200 * 2), s), 1200),
      after: keepStart(v.slice(e, e + 1200 * 2), 1200),
      format: a.tagName === "TEXTAREA" && /^\s{2,}\S/m.test(v.slice(s, e)) ? "code" : "prose",
      blocks: [a, a]
    };
  }
  function limitTarget(x) {
    return x.target.length > 8e3 && (x.target = x.target.slice(0, 8e3), x.truncated = !0), x;
  }
  function extractSelection(doc = document) {
    let control = fromTextControl(doc);
    if (control) return limitTarget(control);
    let sel = doc.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    let range = sel.getRangeAt(0), mStart = mathContainer(range.startContainer), mEnd = mathContainer(range.endContainer);
    if (mStart && mStart === mEnd) {
      let whole = mathNotation(mStart), visible2 = serializeRange(range, { visibleMathOnly: !0 }).text.replace(/\s+/g, " ").trim(), block = mStart.parentElement?.closest(CONTEXT_BLOCK) ?? mStart.parentElement, before2 = block ? besideNode(doc, block, mStart, "before") : "", after2 = block ? besideNode(doc, block, mStart, "after") : "", wholeSelected = !visible2 || visible2 === serializeVisible(doc, mStart);
      return limitTarget({
        target: wholeSelected ? whole : visible2,
        notation: wholeSelected ? void 0 : whole,
        before: keepEnd(before2, 1200),
        after: keepStart(after2, 1200),
        format: "math",
        blocks: [block ?? mStart, block ?? mStart]
      });
    }
    let pre = el(range.commonAncestorContainer)?.closest("pre") ?? null, code = pre ?? el(range.commonAncestorContainer)?.closest("code") ?? null;
    if (code) {
      let target2 = range.toString();
      if (target2.trim()) {
        let full = code.textContent ?? "", before2 = rangeTextRaw(doc, code, 0, range.startContainer, range.startOffset), after2 = rangeTextRaw(doc, range.endContainer, range.endOffset, code, code.childNodes.length);
        if (!!pre || full.includes(`
`))
          return limitTarget({
            target: target2.replace(/^\n+|\n+$/g, ""),
            before: keepLinesEnd(before2, 1200),
            after: keepLinesStart(after2, 1200),
            format: "code",
            language: languageOf(el(range.startContainer) ?? code),
            blocks: [code, code]
          });
      }
    }
    let { text: target, mathChars } = serializeRange(range);
    if (!target.trim()) return null;
    let startEl = el(range.startContainer), endEl = el(range.endContainer), startBlock = mathContainer(startEl)?.parentElement?.closest(CONTEXT_BLOCK) ?? startEl?.closest(CONTEXT_BLOCK) ?? startEl?.parentElement, endBlock = mathContainer(endEl)?.parentElement?.closest(CONTEXT_BLOCK) ?? endEl?.closest(CONTEXT_BLOCK) ?? endEl?.parentElement, before = startBlock ? rangeText(doc, startBlock, 0, range.startContainer, range.startOffset) : "", after = endBlock ? rangeText(doc, range.endContainer, range.endOffset, endBlock, endBlock.childNodes.length) : "", anchorStart = startBlock ?? startEl, anchorEnd = endBlock ?? endEl;
    return limitTarget({
      target,
      before: keepEnd(before.trim(), 1200),
      after: keepStart(after.trim(), 1200),
      format: mathChars > 0 && mathChars / target.length > 0.5 ? "math" : "prose",
      ...anchorStart && anchorEnd ? { blocks: [anchorStart, anchorEnd] } : {}
    });
  }
  function serializeVisible(doc, c) {
    let r = doc.createRange();
    return r.selectNodeContents(c), serializeRange(r, { visibleMathOnly: !0 }).text.replace(/\s+/g, " ").trim();
  }
  function rangeTextRaw(doc, sn, so, en, eo) {
    let r = doc.createRange();
    try {
      r.setStart(sn, so), r.setEnd(en, eo);
    } catch {
      return "";
    }
    return r.toString();
  }
  function keepLinesEnd(s, max) {
    if (s.length <= max) return s;
    let cut = s.slice(s.length - max), nl = cut.indexOf(`
`);
    return nl >= 0 ? cut.slice(nl + 1) : cut;
  }
  function keepLinesStart(s, max) {
    if (s.length <= max) return s;
    let cut = s.slice(0, max), nl = cut.lastIndexOf(`
`);
    return nl >= 0 ? cut.slice(0, nl) : cut;
  }

  // src/content/page.ts
  var EARLIER_CHARS = 6e3, LATER_CHARS = 2e3, TEXT_BLOCK = "p, li, dd, dt, blockquote, figcaption, pre, table, h1, h2, h3, h4, h5, h6, summary", HEADING = "h1, h2, h3, h4, h5, h6", BOILERPLATE = 'nav, aside, footer, [role="navigation"], [role="complementary"], [role="contentinfo"], [aria-hidden="true"]', MAIN = 'article, main, [role="main"]';
  function visible(e) {
    if (e.closest(BOILERPLATE)) return !1;
    let check = e.checkVisibility;
    return typeof check == "function" ? check.call(e) : !0;
  }
  function blockText(doc, b) {
    let r = doc.createRange();
    r.selectNode(b);
    let text = serializeRange(r).text.trim();
    return text && /^H[1-6]$/.test(b.tagName) ? `${"#".repeat(Number(b.tagName[1]))} ${text.replace(/\s+/g, " ")}` : text;
  }
  function contentRoot(doc, e) {
    return e?.closest(MAIN) ?? doc.querySelector(MAIN) ?? doc.body ?? doc.documentElement;
  }
  function textBlocks(root) {
    let blocks = Array.from(root.querySelectorAll(TEXT_BLOCK)).filter((b) => {
      let outer = b.parentElement?.closest(TEXT_BLOCK);
      return !(outer && root.contains(outer)) && visible(b);
    });
    return blocks.length >= 3 ? blocks : divBlocks(root, blocks);
  }
  var ownText = (e) => Array.from(e.childNodes).reduce((n, c) => n + (c.nodeType === Node.TEXT_NODE ? (c.textContent ?? "").trim().length : 0), 0);
  function divBlocks(root, found) {
    let candidates = new Set(found);
    for (let e of Array.from(root.querySelectorAll("div, span, section")))
      ownText(e) >= 30 && visible(e) && candidates.add(e);
    let all = Array.from(candidates);
    return all.filter((e) => !all.some((o) => o !== e && o.contains(e))).sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);
  }
  function joinBackward(doc, blocks, max) {
    let parts = [], n = 0;
    for (let i = blocks.length - 1; i >= 0 && n < max; i--) {
      let t = blockText(doc, blocks[i]);
      t && (parts.unshift(t), n += t.length + 2);
    }
    return keepEnd(parts.join(`

`), max);
  }
  function joinForward(doc, blocks, max) {
    let parts = [], n = 0;
    for (let b of blocks) {
      if (n >= max) break;
      let t = blockText(doc, b);
      t && (parts.push(t), n += t.length + 2);
    }
    return keepStart(parts.join(`

`), max);
  }
  function trailOf(headings) {
    let stack = [];
    for (let h of headings) {
      let text = (h.textContent ?? "").replace(/\s+/g, " ").trim();
      if (!text) continue;
      let level = Number(h.tagName[1]);
      for (; stack.length && stack[stack.length - 1].level >= level; ) stack.pop();
      stack.push({ level, text: text.slice(0, 200) });
    }
    return stack.slice(-6).map((s) => s.text);
  }
  function headingsBefore(doc, node) {
    return Array.from(doc.querySelectorAll(HEADING)).filter(
      (h) => !h.contains(node) && !!(h.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING) && visible(h)
    );
  }
  function pageMeta(doc) {
    let og = doc.querySelector('meta[property="og:title"]')?.getAttribute("content"), h1 = doc.querySelector("h1")?.textContent, title = (doc.title || og || h1 || "").replace(/\s+/g, " ").trim(), out = {};
    title && (out.title = title);
    let href = doc.location?.href;
    return href && /^https?:/.test(href) && (out.url = href), out;
  }
  var apart = (b, anchor) => !b.contains(anchor) && !anchor.contains(b), precedes = (b, anchor) => apart(b, anchor) && !!(b.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_FOLLOWING), follows = (b, anchor) => apart(b, anchor) && !!(b.compareDocumentPosition(anchor) & Node.DOCUMENT_POSITION_PRECEDING);
  function textPageContext(doc, start, end) {
    let blocks = textBlocks(contentRoot(doc, start)), earlier = joinBackward(doc, blocks.filter((b) => precedes(b, start)), EARLIER_CHARS), later = joinForward(doc, blocks.filter((b) => follows(b, end)), LATER_CHARS), trail = trailOf(headingsBefore(doc, start));
    return { ...pageMeta(doc), ...trail.length ? { trail } : {}, ...earlier ? { earlier } : {}, ...later ? { later } : {} };
  }
  function regionPageContext(doc, rect, scroll) {
    let sy = doc.defaultView?.scrollY ?? 0, top = rect.y + scroll.y, bottom = top + rect.h, slack = 4, docBox = (e) => {
      let r = e.getBoundingClientRect();
      return { top: r.top + sy, bottom: r.bottom + sy, empty: r.width === 0 && r.height === 0 };
    }, above = [], below = [];
    for (let b of textBlocks(contentRoot(doc, null))) {
      let box = docBox(b);
      box.empty || (box.bottom <= top + slack ? above.push(b) : box.top >= bottom - slack && below.push(b));
    }
    let heads = Array.from(doc.querySelectorAll(HEADING)).filter((h) => visible(h) && !docBox(h).empty && docBox(h).bottom <= top + slack), earlier = joinBackward(doc, above, EARLIER_CHARS), later = joinForward(doc, below, LATER_CHARS), trail = trailOf(heads);
    return { ...pageMeta(doc), ...trail.length ? { trail } : {}, ...earlier ? { earlier } : {}, ...later ? { later } : {} };
  }
  var EXCERPT_CHARS = 1500, BUY = /\b(add to (cart|bag|basket|trolley)|buy now|buy it now|checkout|pre-?order)\b/i, PRICE = /(?:[$€£₹¥]\s?\d)|(?:\d[\d,.]*\s?(?:USD|EUR|GBP|INR|Rs\.?))/;
  function ldTypes(doc) {
    let out = /* @__PURE__ */ new Set(), visit = (v, depth) => {
      if (!v || typeof v != "object" || depth > 3 || out.size >= 10) return;
      if (Array.isArray(v)) return v.slice(0, 20).forEach((x) => visit(x, depth + 1));
      let o = v;
      for (let t of Array.isArray(o["@type"]) ? o["@type"] : [o["@type"]]) typeof t == "string" && out.add(t.slice(0, 60));
      o["@graph"] && visit(o["@graph"], depth + 1);
    };
    for (let s of Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).slice(0, 10)) {
      let text = s.textContent ?? "";
      if (!(text.length > 2e5))
        try {
          visit(JSON.parse(text), 0);
        } catch {
        }
    }
    return Array.from(out);
  }
  function countMatches(root, re, cap) {
    let walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT), n = 0;
    for (let node = walker.nextNode(); node && n < cap; node = walker.nextNode()) {
      let t = node.textContent ?? "";
      t.length < 200 && re.test(t) && node.parentElement && !node.parentElement.closest("script, style") && n++;
    }
    return n;
  }
  function pageGate(doc) {
    let meta = (sel) => doc.querySelector(sel)?.getAttribute("content")?.trim() ?? "", root = contentRoot(doc, null), blocks = textBlocks(root), words = 0, chars = 0;
    for (let b of blocks) {
      let t = b.textContent ?? "";
      words += t.split(/\s+/).filter(Boolean).length, chars += t.replace(/\s+/g, "").length;
    }
    let linkChars = 0;
    for (let a of Array.from(root.querySelectorAll("a[href]"))) visible(a) && (linkChars += (a.textContent ?? "").replace(/\s+/g, "").length);
    let all = (sel) => Array.from(root.querySelectorAll(sel)).filter(visible), body = doc.body ?? doc.documentElement, signals = {
      has_article: !!doc.querySelector("article"),
      words,
      paragraphs: all("p").filter((p) => (p.textContent ?? "").trim().length >= 80).length,
      headings: all(HEADING).length,
      code_blocks: all("pre").length,
      math: all("math, .katex, .MathJax, mjx-container").length,
      prices: doc.querySelectorAll('[itemprop="price"]').length + countMatches(body, PRICE, 200),
      buy_buttons: Array.from(body.querySelectorAll('button, a, input[type="submit"]')).filter(
        (e) => BUY.test(e.value || e.textContent || "")
      ).length,
      posts: doc.querySelectorAll('article, [role="article"]').length,
      link_density: chars ? Math.min(1, Math.round(linkChars / chars * 100) / 100) : 0
    }, og = meta('meta[property="og:type"]'), generator = meta('meta[name="generator"]'), ld = ldTypes(doc);
    return og && (signals.og_type = og), generator && (signals.generator = generator), ld.length && (signals.ld_types = ld), { signals, excerpt: joinForward(doc, blocks, EXCERPT_CHARS) };
  }

  // src/content/extract-entry.ts
  var g = globalThis;
  g.__askFeynmanExtract = () => {
    try {
      let x = extractSelection(document);
      if (!x) return null;
      let { blocks, ...rest } = x, page;
      try {
        page = blocks ? textPageContext(document, blocks[0], blocks[1]) : void 0;
      } catch {
        page = void 0;
      }
      return { ...rest, page, gate: safeGate() };
    } catch (e) {
      return { error: String(e) };
    }
  };
  g.__askFeynmanRegionPage = (rect) => {
    try {
      return { page: regionPageContext(document, rect, g.__askFeynmanOverlayScroll ?? { x: scrollX, y: scrollY }), gate: safeGate() };
    } catch {
      return { gate: safeGate() };
    }
  };
  function safeGate() {
    try {
      return pageGate(document);
    } catch {
      return;
    }
  }
})();
