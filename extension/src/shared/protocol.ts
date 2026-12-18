// Wire types shared with the Go backend (backend/internal/protocol) and the
// state the service worker keeps per tab. Limits mirror the backend's.

export const NATIVE_HOST = 'com.askfeynman.host';

export const LIMITS = {
  targetChars: 8000,
  contextChars: 1200, // backend accepts up to 2000 per side
  titleChars: 300,
  urlChars: 2048,
  trailItems: 6,
  trailChars: 200,
  earlierChars: 6000, // page text before the selection
  laterChars: 2000, // page text after the selection
  excerptChars: 1500, // opening text of the page, for the page check
  signalChars: 60,
  ldTypes: 10,
  imageBytes: 1536 * 1024,
  imageSide: 2048,
  imagePixels: 4 * 1024 * 1024,
  minImageSide: 4,
  // Crops are scaled to fit this before encoding.
  cropMaxSide: 1600,
  cropMaxPixels: 2_400_000,
  maxFrameBytes: 7 * 1024 * 1024,
} as const;

export type TextFormat = 'prose' | 'code' | 'math';

export interface TextSelection {
  target: string;
  before?: string;
  after?: string;
  format: TextFormat;
  language?: string;
  notation?: string;
}

/** Where the selection sits on its page, and what the reader read around it. */
export interface PageContext {
  title?: string;
  url?: string;
  trail?: string[]; // section headings, outermost first
  earlier?: string;
  later?: string;
}

/** Counts and labels measured on the page (never its text), for the page check. */
export interface PageSignals {
  og_type?: string;
  ld_types?: string[];
  generator?: string;
  has_article: boolean;
  words: number;
  paragraphs: number;
  headings: number;
  code_blocks: number;
  math: number;
  prices: number;
  buy_buttons: number;
  posts: number; // repeated article/post elements
  link_density: number; // link text / all text, 0..1
}

/** What the page rules say. They never claim "other": that is the model's call. */
export type RulesKind = 'article' | 'product_or_shop' | 'feed_or_social' | 'unsure';
export type PageKind = RulesKind | 'other';

/** Asks the backend to check the page before explaining. */
export interface GateInput {
  signals: PageSignals;
  excerpt?: string;
  rules: RulesKind;
}

/**
 * How the page check decided. "model" and "rules" come from the backend;
 * "list" means one of your site lists, "you" an Explain-anyway click.
 */
export interface GateVerdict {
  kind: PageKind | 'listed';
  probability?: number;
  by: 'model' | 'rules' | 'list' | 'you';
  pattern?: string; // the matching site-list entry, for "list"
}

export interface ImageCrop {
  mime: 'image/png' | 'image/jpeg';
  data: string; // base64, no data: prefix
  width: number;
  height: number;
}

export type WireSelection = (
  | { kind: 'text'; text: TextSelection }
  | { kind: 'image'; target: ImageCrop; context?: ImageCrop }
) & { page?: PageContext; gate?: GateInput };

/** How the selection was obtained; shown in the panel, never sent upstream. */
export type SelectionSource = 'page' | 'menu' | 'region' | 'manual';

export type StoredSelection = WireSelection & { source: SelectionSource; truncated?: boolean };

export type HostMessage =
  | { type: 'status'; id: string; ready: boolean; model: string; credentials: 'present' | 'missing'; gate?: 'present' | 'missing'; version: string }
  | { type: 'delta'; id: string; text: string } // the next piece of an answer still being written
  // The reply failed the backend's answer check and is being asked for again: text so far is void.
  | { type: 'retry'; id: string; problems: string }
  // A validated answer: text is its Markdown, json the reply itself, attempts 1 or 2 (after a retry).
  | { type: 'result'; id: string; text: string; json?: unknown; attempts?: number; model: string; truncated?: boolean; gate?: GateVerdict }
  | { type: 'error'; id?: string; code: string; message: string; gate?: GateVerdict }
  | { type: 'cancelled'; id: string }
  | { type: 'host_error'; code: string; message: string };

export type RequestStatus = 'pending' | 'done' | 'error' | 'cancelled';

export interface PanelError {
  code: string;
  message: string;
}

/** Everything the side panel needs for one tab. Stored in storage.session. */
export interface TabState {
  requestId: string;
  selection: StoredSelection | null;
  status: RequestStatus;
  startedAt: number;
  answer?: string; // while pending: the part written so far
  json?: string; // the validated reply, pretty-printed
  attempts?: number; // replies it took: 1, or 2 after a retry
  retried?: string; // while pending: why the first reply was rejected
  model?: string;
  truncated?: boolean;
  error?: PanelError;
  gate?: GateVerdict;
}

export interface BackendStatus {
  state: 'ok' | 'problem' | 'checking';
  credentials?: 'present' | 'missing';
  gateKey?: 'present' | 'missing';
  model?: string;
  error?: PanelError;
  checkedAt: number;
}

export const tabKey = (tabId: number) => `tab:${tabId}`;
export const BACKEND_KEY = 'backend';

/** Messages from extension pages (side panel, overlay) to the service worker. */
export type PanelRequest =
  | { type: 'cancel'; tabId: number }
  | { type: 'retry'; tabId: number }
  | { type: 'check-backend' }
  | { type: 'start-region'; tabId: number }
  | { type: 'manual-explain'; tabId: number; selection: { kind: 'text'; text: TextSelection } }
  // After the page check refused: explain this once, or always on this site.
  | { type: 'page-override'; tabId: number; remember: boolean };

/** A rectangle in the page's viewport, in CSS pixels. */
export interface ViewportRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type OverlayRequest =
  | { type: 'overlay-ready'; session: string }
  | { type: 'region-submit'; session: string; target: ImageCrop; context?: ImageCrop; rect?: ViewportRect }
  | { type: 'region-cancel'; session: string }
  | { type: 'region-problem'; session: string; code: string; message: string };

const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** Validates a crop before it is stored or sent. Returns an error string or null. */
export function checkCrop(c: unknown): string | null {
  if (!c || typeof c !== 'object') return 'missing image';
  const i = c as ImageCrop;
  if (i.mime !== 'image/png' && i.mime !== 'image/jpeg') return 'unsupported image type';
  if (typeof i.data !== 'string' || i.data.length === 0 || i.data.length % 4 !== 0 || !B64.test(i.data)) return 'invalid image data';
  if (Math.floor((i.data.length * 3) / 4) > LIMITS.imageBytes + 2) return 'image too large';
  for (const n of [i.width, i.height]) {
    if (!Number.isInteger(n) || n < LIMITS.minImageSide || n > LIMITS.imageSide) return 'image dimensions out of range';
  }
  if (i.width * i.height > LIMITS.imagePixels) return 'image dimensions out of range';
  return null;
}

function str(v: unknown, max: number, fromEnd = false): string {
  if (typeof v !== 'string') return '';
  const chars = Array.from(v);
  if (chars.length <= max) return v;
  return (fromEnd ? chars.slice(chars.length - max) : chars.slice(0, max)).join('');
}

/** Only http(s) pages, and only origin + path: query strings and fragments often carry tokens. */
export function pageAddress(u: unknown): string {
  if (typeof u !== 'string') return '';
  try {
    const url = new URL(u);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return '';
    const out = url.origin + url.pathname;
    return out.length <= LIMITS.urlChars ? out : '';
  } catch {
    return '';
  }
}

/** Validates and bounds page context; returns undefined when nothing is usable. */
export function boundPage(p: unknown): PageContext | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const s = p as Record<string, unknown>;
  const flat = (v: unknown, max: number) => str(typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '', max);
  const out: PageContext = {};
  const title = flat(s.title, LIMITS.titleChars);
  const url = pageAddress(s.url);
  const trail = (Array.isArray(s.trail) ? s.trail : [])
    .map((h) => flat(h, LIMITS.trailChars))
    .filter(Boolean)
    .slice(-LIMITS.trailItems);
  const earlier = str(s.earlier, LIMITS.earlierChars, true).trim();
  const later = str(s.later, LIMITS.laterChars).trim();
  if (title) out.title = title;
  if (url) out.url = url;
  if (trail.length) out.trail = trail;
  if (earlier) out.earlier = earlier;
  if (later) out.later = later;
  return Object.keys(out).length ? out : undefined;
}

const RULES: readonly RulesKind[] = ['article', 'product_or_shop', 'feed_or_social', 'unsure'];
const COUNTS = ['words', 'paragraphs', 'headings', 'code_blocks', 'math', 'prices', 'buy_buttons', 'posts'] as const;

/** Validates and bounds the page-check input; returns undefined when unusable. */
export function boundGate(g: unknown): GateInput | undefined {
  if (!g || typeof g !== 'object') return undefined;
  const s = g as Record<string, unknown>;
  if (!RULES.includes(s.rules as RulesKind)) return undefined;
  const sig = (s.signals && typeof s.signals === 'object' ? s.signals : {}) as Record<string, unknown>;
  const label = (v: unknown) => str(typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '', LIMITS.signalChars);
  const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1_000_000, Math.max(0, Math.round(v))) : 0);
  const signals: PageSignals = {
    has_article: sig.has_article === true,
    words: 0, paragraphs: 0, headings: 0, code_blocks: 0, math: 0, prices: 0, buy_buttons: 0, posts: 0,
    link_density: typeof sig.link_density === 'number' && sig.link_density >= 0 && sig.link_density <= 1 ? Math.round(sig.link_density * 100) / 100 : 0,
  };
  for (const k of COUNTS) signals[k] = count(sig[k]);
  const og = label(sig.og_type);
  const generator = label(sig.generator);
  const ld = (Array.isArray(sig.ld_types) ? sig.ld_types : []).map(label).filter(Boolean).slice(0, LIMITS.ldTypes);
  if (og) signals.og_type = og;
  if (generator) signals.generator = generator;
  if (ld.length) signals.ld_types = ld;
  const out: GateInput = { signals, rules: s.rules as RulesKind };
  const excerpt = str(typeof s.excerpt === 'string' ? s.excerpt.trim() : '', LIMITS.excerptChars);
  if (excerpt) out.excerpt = excerpt;
  return out;
}

/** Validates and bounds a text selection; returns null if unusable. */
export function boundText(t: unknown): { text: TextSelection; truncated: boolean } | null {
  if (!t || typeof t !== 'object') return null;
  const s = t as Record<string, unknown>;
  const rawTarget = typeof s.target === 'string' ? s.target : '';
  if (!rawTarget.trim()) return null;
  const target = str(rawTarget, LIMITS.targetChars);
  const format: TextFormat = s.format === 'code' || s.format === 'math' ? s.format : 'prose';
  const text: TextSelection = { target, format };
  const before = str(s.before, LIMITS.contextChars, true);
  const after = str(s.after, LIMITS.contextChars);
  const notation = str(s.notation, LIMITS.contextChars);
  const language = typeof s.language === 'string' && /^[A-Za-z0-9+#._-]{1,40}$/.test(s.language) ? s.language : '';
  if (before) text.before = before;
  if (after) text.after = after;
  if (notation) text.notation = notation;
  if (language) text.language = language;
  return { text, truncated: target.length < rawTarget.length || s.truncated === true };
}

/** Converts a stored selection into exactly the fields the backend accepts. */
export function toWire(sel: StoredSelection): WireSelection {
  const out: WireSelection =
    sel.kind === 'text' ? { kind: 'text', text: { ...sel.text } } : { kind: 'image', target: { ...sel.target } };
  if (sel.kind === 'image' && sel.context && out.kind === 'image') out.context = { ...sel.context };
  const page = boundPage(sel.page);
  if (page) out.page = page;
  const gate = boundGate(sel.gate);
  if (gate) out.gate = gate;
  return out;
}

/** Cheap fingerprint used to collapse duplicate events for the same selection. */
export function fingerprint(sel: WireSelection): string {
  const s = sel.kind === 'text' ? 't:' + sel.text.target : `i:${sel.target.width}x${sel.target.height}:${sel.target.data.length}:${sel.target.data.slice(-64)}:${sel.context?.data.length ?? 0}`;
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0).toString(36) + ':' + s.length;
}
