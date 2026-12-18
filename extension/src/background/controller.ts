// Per-tab request bookkeeping. Pure logic with injected storage and native
// transport so the rules can be unit-tested:
//   - one paid request per explicit user action, never retried automatically;
//   - a reply is applied only if it matches the tab's current request id, so an
//     older answer can never appear under a newer selection;
//   - duplicate trigger events for the same selection are collapsed;
//   - a restart of the service worker marks orphaned requests as failed
//     instead of re-sending them;
//   - a streamed answer is saved as it grows, at most every STREAM_FLUSH_MS,
//     and never over a newer state.

import {
  fingerprint,
  tabKey,
  toWire,
  type GateVerdict,
  type HostMessage,
  type PanelError,
  type StoredSelection,
  type TabState,
} from '../shared/protocol';

export interface KV {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  remove(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export interface NativeSender {
  /** Send an explain request; `onReply` gets the single final reply for this id. */
  explain(id: string, selection: ReturnType<typeof toWire>, onReply: (m: HostMessage) => void): void;
  cancel(id: string): void;
}

export const DUPLICATE_WINDOW_MS = 1500;
export const STREAM_FLUSH_MS = 150;

export const CONNECTION_LOST: PanelError = {
  code: 'connection_lost',
  message: 'The connection to the backend closed before an answer arrived. Nothing was retried automatically.',
};

export class Controller {
  private live = new Map<string, number>(); // requestId -> tabId
  private recent = new Map<number, { fp: string; at: number; id: string }>();
  private partial = new Map<string, { text: string; timer?: ReturnType<typeof setTimeout> }>(); // requestId -> answer so far

  constructor(
    private kv: KV,
    private native: NativeSender,
    private now: () => number = Date.now,
    private newId: () => string = () => crypto.randomUUID().replace(/-/g, ''),
    /** Called with every page-check verdict the backend returns. */
    private onVerdict?: (selection: StoredSelection, verdict: GateVerdict, refused?: PanelError) => void,
  ) {}

  async get(tabId: number): Promise<TabState | null> {
    return ((await this.kv.get(tabKey(tabId))) as TabState | undefined) ?? null;
  }

  private async put(tabId: number, state: TabState) {
    try {
      await this.kv.set(tabKey(tabId), state);
    } catch {
      // storage.session is bounded; drop other tabs' finished results and retry once.
      for (const k of await this.kv.keys()) if (k.startsWith('tab:') && k !== tabKey(tabId)) await this.kv.remove(k);
      await this.kv.set(tabKey(tabId), state);
    }
  }

  /** Mark requests left pending by a previous service-worker instance as failed. */
  async recover(): Promise<void> {
    for (const k of await this.kv.keys()) {
      if (!k.startsWith('tab:')) continue;
      const s = (await this.kv.get(k)) as TabState | undefined;
      if (s?.status === 'pending' && !this.live.has(s.requestId)) {
        await this.kv.set(k, { ...s, status: 'error', error: CONNECTION_LOST });
      }
    }
  }

  /**
   * Start an explanation for an explicit user action. Returns the request id,
   * or null when this was a duplicate of a request started moments ago.
   */
  async start(tabId: number, selection: StoredSelection): Promise<string | null> {
    const wire = toWire(selection);
    const fp = fingerprint(wire);
    // Checked and recorded synchronously, before any await, so concurrent
    // duplicate events cannot all slip through.
    const prev = this.recent.get(tabId);
    if (prev && prev.fp === fp && this.now() - prev.at < DUPLICATE_WINDOW_MS) return null;
    const id = this.newId();
    this.recent.set(tabId, { fp, at: this.now(), id });
    this.live.set(id, tabId);

    const current = await this.get(tabId);
    if (current?.status === 'pending' && current.requestId !== id) {
      this.native.cancel(current.requestId);
      this.drop(current.requestId);
    }
    await this.put(tabId, { requestId: id, selection, status: 'pending', startedAt: this.now() });
    this.native.explain(id, wire, (m) => void this.onReply(tabId, id, m));
    return id;
  }

  /** Show a problem for a tab without making any request. */
  async showProblem(tabId: number, error: PanelError, selection: StoredSelection | null = null, gate?: GateVerdict) {
    const current = await this.get(tabId);
    if (current?.status === 'pending') {
      this.native.cancel(current.requestId);
      this.drop(current.requestId);
    }
    const state: TabState = { requestId: this.newId(), selection: selection ?? current?.selection ?? null, status: 'error', startedAt: this.now(), error };
    if (gate) state.gate = gate;
    await this.put(tabId, state);
  }

  async onReply(tabId: number, id: string, m: HostMessage): Promise<void> {
    if (m.type === 'delta') return this.onDelta(tabId, id, m.text);
    if (m.type === 'retry') return this.onRetry(tabId, id, m.problems);
    this.drop(id);
    const s = await this.get(tabId);
    if (!s || s.requestId !== id || s.status !== 'pending') return; // stale or cancelled
    let next: TabState;
    switch (m.type) {
      case 'result':
        next = { ...s, status: 'done', answer: m.text, model: m.model, truncated: !!m.truncated };
        delete next.retried;
        if (m.json && typeof m.json === 'object') next.json = JSON.stringify(m.json, null, 2);
        if (typeof m.attempts === 'number') next.attempts = m.attempts;
        if (m.gate) next.gate = m.gate;
        break;
      case 'cancelled':
        next = { ...s, status: 'cancelled' };
        break;
      case 'error':
      case 'host_error':
        next = { ...s, status: 'error', error: { code: m.code, message: m.message } };
        if (m.type === 'error' && m.gate) next.gate = m.gate;
        break;
      default:
        return;
    }
    await this.put(tabId, next);
    if (next.gate && s.selection) this.onVerdict?.(s.selection, next.gate, next.status === 'error' ? next.error : undefined);
  }

  /** Forgets a request that has ended or been replaced, with any unsaved part of its answer. */
  private drop(id: string) {
    this.live.delete(id);
    clearTimeout(this.partial.get(id)?.timer);
    this.partial.delete(id);
  }

  private onDelta(tabId: number, id: string, text: string) {
    if (!this.live.has(id) || typeof text !== 'string') return;
    const p = this.partial.get(id) ?? { text: '' };
    p.text += text;
    this.partial.set(id, p);
    p.timer ??= setTimeout(() => void this.flush(tabId, id), STREAM_FLUSH_MS);
  }

  /** The first reply failed the answer check: forget its text and say a second one is coming. */
  private async onRetry(tabId: number, id: string, problems: string) {
    if (!this.live.has(id)) return;
    const p = this.partial.get(id);
    clearTimeout(p?.timer);
    this.partial.delete(id);
    const s = await this.get(tabId);
    if (!this.live.has(id) || !s || s.requestId !== id || s.status !== 'pending') return;
    const next: TabState = { ...s, retried: typeof problems === 'string' ? problems.slice(0, 600) : '' };
    delete next.answer;
    await this.put(tabId, next);
  }

  /** Saves the answer so far, unless the request has since ended or been replaced. */
  private async flush(tabId: number, id: string) {
    const p = this.partial.get(id);
    if (!p) return;
    p.timer = undefined;
    const s = await this.get(tabId);
    // Checked after the read, right before the write: a final reply, a
    // cancel or a newer request removes the id from `live` first.
    if (!this.live.has(id) || !s || s.requestId !== id || s.status !== 'pending') return;
    await this.put(tabId, { ...s, answer: p.text });
  }

  async cancel(tabId: number): Promise<void> {
    const s = await this.get(tabId);
    if (!s || s.status !== 'pending') return;
    this.native.cancel(s.requestId);
    this.drop(s.requestId);
    await this.put(tabId, { ...s, status: 'cancelled' });
  }

  /**
   * Explicit "Try again" after a failure or cancellation. `selection` replaces
   * the stored one (e.g. without the page check after "Explain anyway"), and
   * `gate` records why the page check was skipped.
   */
  async retry(tabId: number, selection?: StoredSelection, gate?: GateVerdict): Promise<string | null> {
    const s = await this.get(tabId);
    if (!s?.selection || s.status === 'pending' || s.status === 'done') return null;
    this.recent.delete(tabId);
    const id = await this.start(tabId, selection ?? s.selection);
    if (id && gate) {
      const now = await this.get(tabId);
      if (now?.requestId === id && now.status === 'pending') await this.put(tabId, { ...now, gate });
    }
    return id;
  }

  async forget(tabId: number): Promise<void> {
    const s = await this.get(tabId);
    if (s?.status === 'pending') this.native.cancel(s.requestId);
    if (s) this.drop(s.requestId);
    this.recent.delete(tabId);
    await this.kv.remove(tabKey(tabId));
  }
}
