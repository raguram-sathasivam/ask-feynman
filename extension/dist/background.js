// src/shared/gate.ts
var LISTS_KEY = "site-lists", DEFAULT_LISTS = {
  never: [
    "amazon.*",
    "flipkart.com",
    "ebay.*",
    "walmart.com",
    "aliexpress.com",
    "etsy.com",
    "myntra.com",
    "facebook.com",
    "instagram.com",
    "threads.net",
    "x.com",
    "twitter.com",
    "tiktok.com",
    "linkedin.com",
    "reddit.com",
    "pinterest.com",
    "youtube.com"
  ],
  always: [
    "medium.com",
    "substack.com",
    "dev.to",
    "hashnode.dev",
    "github.io",
    "arxiv.org",
    "developer.mozilla.org",
    "wikipedia.org",
    "x.com/*/article/*",
    "twitter.com/*/article/*",
    "linkedin.com/pulse/*"
  ]
}, esc = (s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
function cleanPattern(raw) {
  let p = raw.trim().toLowerCase().replace(/^[a-z]+:\/\//, "").replace(/^\*\./, "").replace(/^www\./, "");
  if (p = p.replace(/[?#].*$/, "").replace(/\/+$/, ""), !p || /\s/.test(p)) return "";
  let host = p.split("/")[0];
  return /^[a-z0-9*][a-z0-9*.-]*$/.test(host) && host.replace(/\*/g, "").replace(/\./g, "") !== "" ? p : "";
}
function compile(pattern) {
  let slash = pattern.indexOf("/"), host = slash < 0 ? pattern : pattern.slice(0, slash), path = slash < 0 ? "" : pattern.slice(slash), hostRe = host.split("*").map(esc).join("[^/]+"), pathRe = "(?:/.*)?";
  if (path) {
    let trailing = path.endsWith("/*");
    pathRe = (trailing ? path.slice(0, -2) : path).split("*").map(esc).join("[^/]+") + (trailing ? "(?:/.*)?" : "/?");
  }
  return new RegExp(`^(?:[^/]+\\.)?${hostRe}${pathRe}$`);
}
var specificity = (p) => p.replace(/\*/g, "").length;
function siteAddress(url) {
  if (!url) return "";
  try {
    let u = new URL(url);
    return u.protocol !== "https:" && u.protocol !== "http:" ? "" : u.hostname.toLowerCase().replace(/^www\./, "") + u.pathname;
  } catch {
    return "";
  }
}
function matchLists(url, lists) {
  let addr = siteAddress(url);
  if (!addr) return null;
  let best = null;
  for (let list of ["never", "always"])
    for (let raw of lists[list]) {
      let pattern = cleanPattern(raw);
      if (!pattern || !compile(pattern).test(addr)) continue;
      let score = specificity(pattern);
      (!best || score > best.score) && (best = { list, pattern, score });
    }
  return best && { list: best.list, pattern: best.pattern };
}
function siteEntry(url) {
  return siteAddress(url).split("/")[0];
}
function allowSite(lists, url) {
  let host = siteEntry(url);
  return host ? {
    never: lists.never.filter((p) => cleanPattern(p) !== host),
    always: lists.always.some((p) => cleanPattern(p) === host) ? lists.always : [...lists.always, host]
  } : lists;
}
function readLists(v) {
  let o = v && typeof v == "object" ? v : {}, list = (x, d) => Array.isArray(x) ? x.filter((p) => typeof p == "string" && cleanPattern(p) !== "").slice(0, 500) : d;
  return { never: list(o.never, DEFAULT_LISTS.never), always: list(o.always, DEFAULT_LISTS.always) };
}
var ARTICLE_LD = /^(Article|BlogPosting|TechArticle|NewsArticle|ScholarlyArticle|Report|HowTo|LiveBlogPosting|SocialMediaPosting)$/i, PRODUCT_LD = /^(Product|ProductGroup|Offer|AggregateOffer|IndividualProduct)$/i;
function pageRules(s) {
  let og = (s.og_type ?? "").toLowerCase(), ld = s.ld_types ?? [];
  return ld.some((t) => PRODUCT_LD.test(t)) || og.startsWith("product") ? "product_or_shop" : ld.some((t) => ARTICLE_LD.test(t)) || og === "article" || s.has_article && s.posts <= 2 && s.words >= 300 || s.paragraphs >= 5 && s.words >= 500 && s.link_density < 0.3 ? "article" : s.posts >= 5 || s.link_density > 0.5 && s.words >= 100 ? "feed_or_social" : s.buy_buttons >= 1 && s.prices >= 1 ? "product_or_shop" : "unsure";
}

// src/shared/protocol.ts
var NATIVE_HOST = "com.askfeynman.host", LIMITS = {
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
}, tabKey = (tabId) => `tab:${tabId}`, BACKEND_KEY = "backend", B64 = /^[A-Za-z0-9+/]*={0,2}$/;
function checkCrop(c) {
  if (!c || typeof c != "object") return "missing image";
  let i = c;
  if (i.mime !== "image/png" && i.mime !== "image/jpeg") return "unsupported image type";
  if (typeof i.data != "string" || i.data.length === 0 || i.data.length % 4 !== 0 || !B64.test(i.data)) return "invalid image data";
  if (Math.floor(i.data.length * 3 / 4) > LIMITS.imageBytes + 2) return "image too large";
  for (let n of [i.width, i.height])
    if (!Number.isInteger(n) || n < LIMITS.minImageSide || n > LIMITS.imageSide) return "image dimensions out of range";
  return i.width * i.height > LIMITS.imagePixels ? "image dimensions out of range" : null;
}
function str(v, max, fromEnd = !1) {
  if (typeof v != "string") return "";
  let chars = Array.from(v);
  return chars.length <= max ? v : (fromEnd ? chars.slice(chars.length - max) : chars.slice(0, max)).join("");
}
function pageAddress(u) {
  if (typeof u != "string") return "";
  try {
    let url = new URL(u);
    if (url.protocol !== "https:" && url.protocol !== "http:") return "";
    let out = url.origin + url.pathname;
    return out.length <= LIMITS.urlChars ? out : "";
  } catch {
    return "";
  }
}
function boundPage(p) {
  if (!p || typeof p != "object") return;
  let s = p, flat = (v, max) => str(typeof v == "string" ? v.replace(/\s+/g, " ").trim() : "", max), out = {}, title = flat(s.title, LIMITS.titleChars), url = pageAddress(s.url), trail = (Array.isArray(s.trail) ? s.trail : []).map((h) => flat(h, LIMITS.trailChars)).filter(Boolean).slice(-LIMITS.trailItems), earlier = str(s.earlier, LIMITS.earlierChars, !0).trim(), later = str(s.later, LIMITS.laterChars).trim();
  return title && (out.title = title), url && (out.url = url), trail.length && (out.trail = trail), earlier && (out.earlier = earlier), later && (out.later = later), Object.keys(out).length ? out : void 0;
}
var RULES = ["article", "product_or_shop", "feed_or_social", "unsure"], COUNTS = ["words", "paragraphs", "headings", "code_blocks", "math", "prices", "buy_buttons", "posts"];
function boundGate(g) {
  if (!g || typeof g != "object") return;
  let s = g;
  if (!RULES.includes(s.rules)) return;
  let sig = s.signals && typeof s.signals == "object" ? s.signals : {}, label = (v) => str(typeof v == "string" ? v.replace(/\s+/g, " ").trim() : "", LIMITS.signalChars), count = (v) => typeof v == "number" && Number.isFinite(v) ? Math.min(1e6, Math.max(0, Math.round(v))) : 0, signals = {
    has_article: sig.has_article === !0,
    words: 0,
    paragraphs: 0,
    headings: 0,
    code_blocks: 0,
    math: 0,
    prices: 0,
    buy_buttons: 0,
    posts: 0,
    link_density: typeof sig.link_density == "number" && sig.link_density >= 0 && sig.link_density <= 1 ? Math.round(sig.link_density * 100) / 100 : 0
  };
  for (let k of COUNTS) signals[k] = count(sig[k]);
  let og = label(sig.og_type), generator = label(sig.generator), ld = (Array.isArray(sig.ld_types) ? sig.ld_types : []).map(label).filter(Boolean).slice(0, LIMITS.ldTypes);
  og && (signals.og_type = og), generator && (signals.generator = generator), ld.length && (signals.ld_types = ld);
  let out = { signals, rules: s.rules }, excerpt = str(typeof s.excerpt == "string" ? s.excerpt.trim() : "", LIMITS.excerptChars);
  return excerpt && (out.excerpt = excerpt), out;
}
function boundText(t) {
  if (!t || typeof t != "object") return null;
  let s = t, rawTarget = typeof s.target == "string" ? s.target : "";
  if (!rawTarget.trim()) return null;
  let target = str(rawTarget, LIMITS.targetChars), format = s.format === "code" || s.format === "math" ? s.format : "prose", text = { target, format }, before = str(s.before, LIMITS.contextChars, !0), after = str(s.after, LIMITS.contextChars), notation = str(s.notation, LIMITS.contextChars), language = typeof s.language == "string" && /^[A-Za-z0-9+#._-]{1,40}$/.test(s.language) ? s.language : "";
  return before && (text.before = before), after && (text.after = after), notation && (text.notation = notation), language && (text.language = language), { text, truncated: target.length < rawTarget.length || s.truncated === !0 };
}
function toWire(sel) {
  let out = sel.kind === "text" ? { kind: "text", text: { ...sel.text } } : { kind: "image", target: { ...sel.target } };
  sel.kind === "image" && sel.context && out.kind === "image" && (out.context = { ...sel.context });
  let page = boundPage(sel.page);
  page && (out.page = page);
  let gate = boundGate(sel.gate);
  return gate && (out.gate = gate), out;
}
function fingerprint(sel) {
  let s = sel.kind === "text" ? "t:" + sel.text.target : `i:${sel.target.width}x${sel.target.height}:${sel.target.data.length}:${sel.target.data.slice(-64)}:${sel.context?.data.length ?? 0}`, h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36) + ":" + s.length;
}

// src/background/controller.ts
var DUPLICATE_WINDOW_MS = 1500, STREAM_FLUSH_MS = 150, CONNECTION_LOST = {
  code: "connection_lost",
  message: "The connection to the backend closed before an answer arrived. Nothing was retried automatically."
}, Controller = class {
  // requestId -> answer so far
  constructor(kv2, native2, now = Date.now, newId = () => crypto.randomUUID().replace(/-/g, ""), onVerdict) {
    this.kv = kv2;
    this.native = native2;
    this.now = now;
    this.newId = newId;
    this.onVerdict = onVerdict;
  }
  live = /* @__PURE__ */ new Map();
  // requestId -> tabId
  recent = /* @__PURE__ */ new Map();
  partial = /* @__PURE__ */ new Map();
  async get(tabId) {
    return await this.kv.get(tabKey(tabId)) ?? null;
  }
  async put(tabId, state) {
    try {
      await this.kv.set(tabKey(tabId), state);
    } catch {
      for (let k of await this.kv.keys()) k.startsWith("tab:") && k !== tabKey(tabId) && await this.kv.remove(k);
      await this.kv.set(tabKey(tabId), state);
    }
  }
  /** Mark requests left pending by a previous service-worker instance as failed. */
  async recover() {
    for (let k of await this.kv.keys()) {
      if (!k.startsWith("tab:")) continue;
      let s = await this.kv.get(k);
      s?.status === "pending" && !this.live.has(s.requestId) && await this.kv.set(k, { ...s, status: "error", error: CONNECTION_LOST });
    }
  }
  /**
   * Start an explanation for an explicit user action. Returns the request id,
   * or null when this was a duplicate of a request started moments ago.
   */
  async start(tabId, selection) {
    let wire = toWire(selection), fp = fingerprint(wire), prev = this.recent.get(tabId);
    if (prev && prev.fp === fp && this.now() - prev.at < DUPLICATE_WINDOW_MS) return null;
    let id = this.newId();
    this.recent.set(tabId, { fp, at: this.now(), id }), this.live.set(id, tabId);
    let current = await this.get(tabId);
    return current?.status === "pending" && current.requestId !== id && (this.native.cancel(current.requestId), this.drop(current.requestId)), await this.put(tabId, { requestId: id, selection, status: "pending", startedAt: this.now() }), this.native.explain(id, wire, (m) => void this.onReply(tabId, id, m)), id;
  }
  /** Show a problem for a tab without making any request. */
  async showProblem(tabId, error, selection = null, gate) {
    let current = await this.get(tabId);
    current?.status === "pending" && (this.native.cancel(current.requestId), this.drop(current.requestId));
    let state = { requestId: this.newId(), selection: selection ?? current?.selection ?? null, status: "error", startedAt: this.now(), error };
    gate && (state.gate = gate), await this.put(tabId, state);
  }
  async onReply(tabId, id, m) {
    if (m.type === "delta") return this.onDelta(tabId, id, m.text);
    if (m.type === "retry") return this.onRetry(tabId, id, m.problems);
    this.drop(id);
    let s = await this.get(tabId);
    if (!s || s.requestId !== id || s.status !== "pending") return;
    let next;
    switch (m.type) {
      case "result":
        next = { ...s, status: "done", answer: m.text, model: m.model, truncated: !!m.truncated }, delete next.retried, m.json && typeof m.json == "object" && (next.json = JSON.stringify(m.json, null, 2)), typeof m.attempts == "number" && (next.attempts = m.attempts), m.gate && (next.gate = m.gate);
        break;
      case "cancelled":
        next = { ...s, status: "cancelled" };
        break;
      case "error":
      case "host_error":
        next = { ...s, status: "error", error: { code: m.code, message: m.message } }, m.type === "error" && m.gate && (next.gate = m.gate);
        break;
      default:
        return;
    }
    await this.put(tabId, next), next.gate && s.selection && this.onVerdict?.(s.selection, next.gate, next.status === "error" ? next.error : void 0);
  }
  /** Forgets a request that has ended or been replaced, with any unsaved part of its answer. */
  drop(id) {
    this.live.delete(id), clearTimeout(this.partial.get(id)?.timer), this.partial.delete(id);
  }
  onDelta(tabId, id, text) {
    if (!this.live.has(id) || typeof text != "string") return;
    let p = this.partial.get(id) ?? { text: "" };
    p.text += text, this.partial.set(id, p), p.timer ??= setTimeout(() => void this.flush(tabId, id), STREAM_FLUSH_MS);
  }
  /** The first reply failed the answer check: forget its text and say a second one is coming. */
  async onRetry(tabId, id, problems) {
    if (!this.live.has(id)) return;
    let p = this.partial.get(id);
    clearTimeout(p?.timer), this.partial.delete(id);
    let s = await this.get(tabId);
    if (!this.live.has(id) || !s || s.requestId !== id || s.status !== "pending") return;
    let next = { ...s, retried: typeof problems == "string" ? problems.slice(0, 600) : "" };
    delete next.answer, await this.put(tabId, next);
  }
  /** Saves the answer so far, unless the request has since ended or been replaced. */
  async flush(tabId, id) {
    let p = this.partial.get(id);
    if (!p) return;
    p.timer = void 0;
    let s = await this.get(tabId);
    !this.live.has(id) || !s || s.requestId !== id || s.status !== "pending" || await this.put(tabId, { ...s, answer: p.text });
  }
  async cancel(tabId) {
    let s = await this.get(tabId);
    !s || s.status !== "pending" || (this.native.cancel(s.requestId), this.drop(s.requestId), await this.put(tabId, { ...s, status: "cancelled" }));
  }
  /**
   * Explicit "Try again" after a failure or cancellation. `selection` replaces
   * the stored one (e.g. without the page check after "Explain anyway"), and
   * `gate` records why the page check was skipped.
   */
  async retry(tabId, selection, gate) {
    let s = await this.get(tabId);
    if (!s?.selection || s.status === "pending" || s.status === "done") return null;
    this.recent.delete(tabId);
    let id = await this.start(tabId, selection ?? s.selection);
    if (id && gate) {
      let now = await this.get(tabId);
      now?.requestId === id && now.status === "pending" && await this.put(tabId, { ...now, gate });
    }
    return id;
  }
  async forget(tabId) {
    let s = await this.get(tabId);
    s?.status === "pending" && this.native.cancel(s.requestId), s && this.drop(s.requestId), this.recent.delete(tabId), await this.kv.remove(tabKey(tabId));
  }
};

// src/background/native.ts
var IDLE_CLOSE_MS = 3e4;
function disconnectError(lastError, hostError) {
  if (hostError && hostError.type === "host_error") return { code: hostError.code, message: hostError.message };
  let e = lastError ?? "";
  return /not found/i.test(e) ? { code: "native_host_missing", message: "Chrome cannot find the Ask Feynman native host. Run ./scripts/install.sh, then reload the extension." } : /forbidden/i.test(e) ? { code: "native_host_forbidden", message: "The native host is registered for a different extension ID. Run ./scripts/install.sh and load extension/dist again." } : { code: "host_exited", message: "The backend connection closed unexpectedly. Run ./scripts/status.sh to see which part is not working." };
}
var NativeBridge = class {
  constructor(connect = () => chrome.runtime.connectNative(NATIVE_HOST)) {
    this.connect = connect;
  }
  port = null;
  handlers = /* @__PURE__ */ new Map();
  idle;
  hostError = null;
  ensure() {
    if (this.port) return this.port;
    this.hostError = null;
    let port = this.connect();
    return port.onMessage.addListener((m) => this.dispatch(m)), port.onDisconnect.addListener(() => {
      let err = disconnectError(chrome.runtime.lastError?.message, this.hostError);
      this.port === port && (this.port = null);
      let pending = [...this.handlers.values()];
      this.handlers.clear();
      for (let h of pending) h({ type: "error", code: err.code, message: err.message });
    }), this.port = port, port;
  }
  dispatch(m) {
    if (!m || typeof m != "object") return;
    if (m.type === "host_error") {
      this.hostError = m;
      return;
    }
    let id = "id" in m ? m.id : void 0;
    if (!id) return;
    let h = this.handlers.get(id);
    if (h) {
      if (m.type === "delta" || m.type === "retry") return h(m);
      this.handlers.delete(id), h(m), this.scheduleIdle();
    }
  }
  scheduleIdle() {
    clearTimeout(this.idle), this.idle = setTimeout(() => {
      this.handlers.size === 0 && this.port && (this.port.disconnect(), this.port = null);
    }, IDLE_CLOSE_MS);
  }
  post(msg, id, onReply) {
    if (JSON.stringify(msg).length > LIMITS.maxFrameBytes) {
      onReply({ type: "error", id, code: "message_too_large", message: "The selection is too large to send." });
      return;
    }
    this.handlers.set(id, onReply), clearTimeout(this.idle);
    try {
      this.ensure().postMessage(msg);
    } catch {
      this.handlers.delete(id), onReply({ type: "error", id, ...disconnectError(chrome.runtime.lastError?.message, this.hostError) });
    }
  }
  explain(id, selection, onReply) {
    this.post({ type: "explain", id, selection }, id, onReply);
  }
  status(onReply) {
    let id = "status" + Math.random().toString(36).slice(2, 10);
    this.post({ type: "status", id }, id, onReply);
  }
  cancel(id) {
    if (this.handlers.delete(id), this.port)
      try {
        this.port.postMessage({ type: "cancel", id });
      } catch {
      }
    this.scheduleIdle();
  }
};

// src/background/background.ts
var MENU_TEXT = "ask-feynman-text", MENU_REGION = "ask-feynman-region", kv = {
  get: async (k) => (await chrome.storage.session.get(k))[k],
  set: (k, v) => chrome.storage.session.set({ [k]: v }),
  remove: (k) => chrome.storage.session.remove(k),
  keys: async () => Object.keys(await chrome.storage.session.get(null))
}, native = new NativeBridge(), controller = new Controller(kv, native, void 0, void 0, (sel, verdict, error) => void remember(sel, verdict, error)), ready = controller.recover(), VERDICT = "verdict:";
async function siteLists() {
  try {
    return readLists((await chrome.storage.local.get(LISTS_KEY))[LISTS_KEY]);
  } catch {
    return readLists(void 0);
  }
}
async function remember(sel, gate, error) {
  let addr = sel.page?.url;
  if (!addr || !sel.gate || gate.by !== "model") return;
  let v = { gate, ...error ? { refused: error } : {} };
  await chrome.storage.session.set({ [VERDICT + addr]: v }).catch(() => {
  });
}
async function explainChecked(tabId, selection, url, measured) {
  let match = matchLists(url, await siteLists());
  if (match?.list === "never") {
    await controller.showProblem(
      tabId,
      { code: "not_an_article", message: `${siteEntry(url)} is on your "never" list (${match.pattern}), so nothing was sent for explanation.` },
      selection,
      { kind: "listed", by: "list", pattern: match.pattern }
    );
    return;
  }
  let addr = selection.page?.url;
  if (match?.list === "always" || !addr) {
    await controller.start(tabId, selection);
    return;
  }
  let cached = (await chrome.storage.session.get(VERDICT + addr).catch(() => ({})))[VERDICT + addr];
  if (cached?.refused) {
    await controller.showProblem(tabId, cached.refused, selection, cached.gate);
    return;
  }
  if (cached) {
    await controller.start(tabId, selection);
    return;
  }
  let m = measured && typeof measured == "object" ? measured : {}, gate = boundGate({ signals: m.signals, excerpt: m.excerpt, rules: "unsure" });
  gate && (gate.rules = pageRules(gate.signals), selection.gate = gate), await controller.start(tabId, selection);
}
async function override(tabId, rememberSite) {
  let s = await controller.get(tabId);
  if (!s?.selection || s.error?.code !== "not_an_article") return !1;
  let { gate: _skip, ...selection } = s.selection;
  return rememberSite && await chrome.storage.local.set({ [LISTS_KEY]: allowSite(await siteLists(), selection.page?.url) }), selection.page?.url && await chrome.storage.session.remove(VERDICT + selection.page.url).catch(() => {
  }), await controller.retry(tabId, selection, { kind: "listed", by: rememberSite ? "list" : "you" }) !== null;
}
function openPanel(tabId) {
  chrome.sidePanel.setOptions({ tabId, path: `sidepanel.html?tab=${tabId}`, enabled: !0 }), chrome.sidePanel.open({ tabId }).catch((e) => console.debug("sidePanel.open:", e?.message));
}
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_TEXT, title: "ask feynman", contexts: ["selection"] }), chrome.contextMenus.create({
      id: MENU_REGION,
      title: "ask feynman: explain a region",
      contexts: ["page", "image", "video", "audio", "frame", "link", "editable", "selection"]
    });
  }), chrome.sidePanel.setOptions({ enabled: !1 }), chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: !1 });
});
async function extractIn(tabId, frameId) {
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ["content/extract.js"] });
  let [res] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: () => globalThis.__askFeynmanExtract?.() ?? null
  });
  return res?.result ?? null;
}
function withTab(page, tab) {
  let p = page && typeof page == "object" ? page : {};
  return boundPage({ ...p, title: tab?.title || p.title, url: tab?.url || p.url });
}
async function explainText(tabId, frameId, menuText, tab) {
  await ready, tab ??= await chrome.tabs.get(tabId).catch(() => {
  });
  let selection = null, measured;
  try {
    let raw = await extractIn(tabId, frameId);
    measured = frameId === 0 ? raw?.gate : void 0;
    let bounded = boundText(raw);
    if (bounded) {
      selection = { kind: "text", text: bounded.text, source: "page", truncated: bounded.truncated };
      let page = withTab(raw?.page, tab);
      page && (selection.page = page);
    }
  } catch (e) {
    console.debug("extraction unavailable, using menu text:", e?.message);
  }
  if (!selection && menuText?.trim()) {
    let bounded = boundText({ target: menuText, format: "prose" });
    if (bounded) {
      selection = { kind: "text", text: bounded.text, source: "menu", truncated: bounded.truncated };
      let page = withTab(void 0, tab);
      page && (selection.page = page);
    }
  }
  if (!selection) {
    await controller.showProblem(tabId, {
      code: "no_selection",
      message: "No selected text could be read on this page. Select text first, or paste it into the box below."
    });
    return;
  }
  await explainChecked(tabId, selection, tab?.url, measured);
}
async function regionPage(tabId, rect) {
  let r = rect, ok = (n) => typeof n == "number" && Number.isFinite(n), tab = await chrome.tabs.get(tabId).catch(() => {
  }), page, measured;
  if (r && ok(r.x) && ok(r.y) && ok(r.w) && ok(r.h))
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["content/extract.js"] });
      let [res] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        func: (box) => globalThis.__askFeynmanRegionPage?.(box) ?? null,
        args: [{ x: r.x, y: r.y, w: r.w, h: r.h }]
      }), out = res?.result;
      page = out?.page, measured = out?.gate;
    } catch (e) {
      console.debug("page text around the region unavailable:", e?.message);
    }
  return { page: withTab(page, tab), url: tab?.url, measured };
}
var sessions = /* @__PURE__ */ new Map(), SESSION_TTL_MS = 10 * 6e4;
async function startRegion(tab) {
  if (tab.id === void 0) return;
  let tabId = tab.id;
  await ready;
  for (let [id, s] of sessions) (s.tabId === tabId || Date.now() - s.createdAt > SESSION_TTL_MS) && sessions.delete(id);
  let session = crypto.randomUUID();
  sessions.set(session, { tabId, windowId: tab.windowId, captured: !1, createdAt: Date.now() });
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ["content/overlay-host.js"] }), await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (s) => globalThis.__askFeynmanOverlay?.(s),
      args: [session]
    });
  } catch {
    sessions.delete(session), await controller.showProblem(tabId, {
      code: "capture_blocked",
      message: 'Chrome does not let extensions capture this page (for example chrome:// pages, the Chrome Web Store, or the PDF viewer), or region selection was not started from the page. Start it with right-click \u2192 "ask feynman: explain a region" or \u2325\u21E7F, or paste the text below.'
    });
  }
}
function closeOverlay(tabId, session) {
  chrome.tabs.sendMessage(tabId, { type: "af-overlay-close", session }, { frameId: 0 }).catch(() => {
  });
}
function overlaySender(sender, msg) {
  let s = sessions.get(msg.session);
  return !s || sender.id !== chrome.runtime.id || sender.tab?.id !== s.tabId ? null : sender.url?.startsWith(chrome.runtime.getURL("overlay.html")) || msg.type === "region-cancel" && sender.frameId === 0 ? s : null;
}
async function onOverlay(msg, sender) {
  let s = overlaySender(sender, msg);
  if (!s) return { ok: !1, message: "This selection session is no longer valid. Press Esc and start again." };
  switch (msg.type) {
    case "overlay-ready": {
      if (s.captured) return { ok: !1, message: "This selection was already captured." };
      s.captured = !0;
      try {
        let before = await chrome.tabs.get(s.tabId);
        if (!before.active || before.windowId !== s.windowId) throw new Error("tab not active");
        let dataUrl = await chrome.tabs.captureVisibleTab(s.windowId, { format: "png" }), after = await chrome.tabs.get(s.tabId);
        if (!after.active || after.windowId !== s.windowId) throw new Error("tab changed during capture");
        return { ok: !0, dataUrl };
      } catch (e) {
        sessions.delete(msg.session);
        let blocked = /permission|activeTab|cannot be scripted|Cannot access/i.test(String(e?.message));
        return await controller.showProblem(s.tabId, {
          code: "capture_blocked",
          message: blocked ? 'Chrome did not allow capturing this tab. Start region selection from the page (right-click \u2192 "ask feynman: explain a region" or \u2325\u21E7F).' : "The tab changed while it was being captured. Start region selection again."
        }), { ok: !1, message: "Chrome did not allow capturing this tab. See the side panel." };
      }
    }
    case "region-cancel":
      return sessions.delete(msg.session), closeOverlay(s.tabId, msg.session), { ok: !0 };
    case "region-problem":
      return sessions.delete(msg.session), closeOverlay(s.tabId, msg.session), await controller.showProblem(s.tabId, { code: "crop_failed", message: "The selected region could not be prepared. Try a smaller area." }), { ok: !0 };
    case "region-submit": {
      if (!s.captured) return { ok: !1 };
      sessions.delete(msg.session), closeOverlay(s.tabId, msg.session);
      let bad = checkCrop(msg.target) ?? (msg.context ? checkCrop(msg.context) : null);
      if (bad)
        return await controller.showProblem(s.tabId, { code: "invalid_crop", message: `The selected region could not be used (${bad}).` }), { ok: !1 };
      let selection = { kind: "image", target: msg.target, source: "region" };
      msg.context && (selection.context = msg.context);
      let around = await regionPage(s.tabId, msg.rect);
      return around.page && (selection.page = around.page), await explainChecked(s.tabId, selection, around.url, around.measured), { ok: !0 };
    }
  }
}
async function checkBackend() {
  await chrome.storage.session.set({ [BACKEND_KEY]: { state: "checking", checkedAt: Date.now() } }), native.status((m) => {
    let status;
    if (m.type === "status") status = { state: "ok", credentials: m.credentials, gateKey: m.gate, model: m.model, checkedAt: Date.now() };
    else if (m.type === "error" || m.type === "host_error") status = { state: "problem", error: { code: m.code, message: m.message }, checkedAt: Date.now() };
    else return;
    chrome.storage.session.set({ [BACKEND_KEY]: status });
  });
}
async function onPanel(msg, sender) {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL("sidepanel.html"))) return { ok: !1 };
  switch (await ready, msg.type) {
    case "check-backend":
      return await checkBackend(), { ok: !0 };
    case "cancel":
      return await controller.cancel(msg.tabId), { ok: !0 };
    case "retry":
      return { ok: await controller.retry(msg.tabId) !== null };
    case "page-override":
      return { ok: await override(msg.tabId, msg.remember === !0) };
    case "start-region": {
      let tab = await chrome.tabs.get(msg.tabId).catch(() => null);
      return tab?.active ? (await startRegion(tab), { ok: !0 }) : { ok: !1 };
    }
    case "manual-explain": {
      let sel = msg.selection;
      if (sel?.kind === "text") {
        let bounded = boundText({ ...sel.text, before: "", after: "" });
        return bounded ? (await controller.start(msg.tabId, { kind: "text", text: bounded.text, source: "manual", truncated: bounded.truncated }), { ok: !0 }) : { ok: !1, message: "Paste some text first." };
      }
      return { ok: !1 };
    }
  }
}
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  let type = msg?.type, handler = type && ["overlay-ready", "region-submit", "region-cancel", "region-problem"].includes(type) ? onOverlay(msg, sender) : type && ["cancel", "retry", "check-backend", "start-region", "manual-explain", "page-override"].includes(type) ? onPanel(msg, sender) : null;
  return handler ? (handler.then(sendResponse, (e) => sendResponse({ ok: !1, message: String(e?.message ?? e) })), !0) : !1;
});
chrome.contextMenus.onClicked.addListener((info, tab) => {
  tab?.id === void 0 || tab.id < 0 || (openPanel(tab.id), info.menuItemId === MENU_TEXT ? explainText(tab.id, info.frameId ?? 0, info.selectionText, tab) : info.menuItemId === MENU_REGION && startRegion(tab));
});
chrome.commands.onCommand.addListener((command, tab) => {
  tab?.id === void 0 || tab.id < 0 || (openPanel(tab.id), command === "explain-region" ? startRegion(tab) : command === "explain-selection" && explainText(tab.id, 0, void 0, tab));
});
chrome.action.onClicked.addListener((tab) => {
  tab.id !== void 0 && tab.id >= 0 && openPanel(tab.id);
});
chrome.tabs.onRemoved.addListener((tabId) => {
  controller.forget(tabId);
  for (let [id, s] of sessions) s.tabId === tabId && sessions.delete(id);
});
