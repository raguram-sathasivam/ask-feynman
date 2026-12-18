import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Controller, STREAM_FLUSH_MS, type KV, type NativeSender } from '../src/background/controller';
import { NativeBridge } from '../src/background/native';
import { parseBlocks, renderMarkdown } from '../src/shared/markdown';
import { tabKey, type HostMessage, type StoredSelection, type TabState } from '../src/shared/protocol';

class MemKV implements KV {
  m = new Map<string, unknown>();
  writes = 0;
  async get(k: string) { return structuredClone(this.m.get(k)); }
  async set(k: string, v: unknown) { this.writes++; this.m.set(k, structuredClone(v)); }
  async remove(k: string) { this.m.delete(k); }
  async keys() { return [...this.m.keys()]; }
}

class FakeNative implements NativeSender {
  sent: { id: string; reply: (m: HostMessage) => void }[] = [];
  cancelled: string[] = [];
  explain(id: string, _s: unknown, onReply: (m: HostMessage) => void) { this.sent.push({ id, reply: onReply }); }
  cancel(id: string) { this.cancelled.push(id); }
}

const text = (t: string): StoredSelection => ({ kind: 'text', text: { target: t, format: 'prose' }, source: 'page' });

describe('streamed answers', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    let n = 0;
    let t = 1000;
    const kv = new MemKV();
    const native = new FakeNative();
    const c = new Controller(kv, native, () => t, () => `r${++n}`);
    const state = async (tab = 1) => (await kv.get(tabKey(tab))) as TabState;
    return { kv, native, c, state, advance: (ms: number) => (t += ms) };
  }
  const delta = (id: string, t: string): HostMessage => ({ type: 'delta', id, text: t });

  it('saves the answer as it grows, batched, then the full result', async () => {
    const { kv, native, c, state } = setup();
    await c.start(1, text('a'));
    const before = kv.writes;
    for (const piece of ['The ', 'total ', 'stayed ']) native.sent[0].reply(delta('r1', piece));
    expect(kv.writes).toBe(before); // nothing saved until the batch window ends
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS);
    expect(await state()).toMatchObject({ status: 'pending', answer: 'The total stayed ' });
    expect(kv.writes).toBe(before + 1);
    native.sent[0].reply(delta('r1', 'flat'));
    native.sent[0].reply({ type: 'result', id: 'r1', text: 'The total stayed flat.', model: 'm' });
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS * 3);
    // The final result wins over any unsaved delta.
    expect(await state()).toMatchObject({ status: 'done', answer: 'The total stayed flat.' });
  });

  it('never writes a partial answer over a cancellation or a newer request', async () => {
    const { native, c, state, advance } = setup();
    await c.start(1, text('first'));
    native.sent[0].reply(delta('r1', 'partial'));
    await c.cancel(1);
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS * 2);
    expect(await state()).toMatchObject({ status: 'cancelled' });
    expect((await state()).answer).toBeUndefined();

    advance(5000);
    await c.start(1, text('second'));
    native.sent[0].reply(delta('r1', ' late from the first'));
    native.sent[1].reply(delta('r2', 'new'));
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS * 2);
    expect(await state()).toMatchObject({ requestId: 'r2', status: 'pending', answer: 'new' });
  });

  it('drops the first reply on a retry and keeps the JSON and attempts of the result', async () => {
    const { native, c, state } = setup();
    await c.start(1, text('a'));
    native.sent[0].reply(delta('r1', 'Rejected text '));
    native.sent[0].reply({ type: 'retry', id: 'r1', problems: '$: unexpected field "quiz"' });
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS * 2);
    const retrying = await state();
    expect(retrying).toMatchObject({ status: 'pending', retried: '$: unexpected field "quiz"' });
    expect(retrying.answer).toBeUndefined(); // the unsaved first text never lands

    native.sent[0].reply(delta('r1', 'Second '));
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS);
    expect(await state()).toMatchObject({ status: 'pending', answer: 'Second ' });

    const json = { core_idea: 'Second try.', explanation: 'x', diagrams: [], reading_on: 'y' };
    native.sent[0].reply({ type: 'result', id: 'r1', text: 'Second try.', json, attempts: 2, model: 'm' });
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS);
    const done = await state();
    expect(done).toMatchObject({ status: 'done', answer: 'Second try.', attempts: 2, json: JSON.stringify(json, null, 2) });
    expect(done.retried).toBeUndefined();
  });

  it('ignores a retry for a request that was replaced', async () => {
    const { native, c, state, advance } = setup();
    await c.start(1, text('first'));
    advance(5000);
    await c.start(1, text('second'));
    native.sent[0].reply({ type: 'retry', id: 'r1', problems: 'late' });
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS);
    expect((await state()).retried).toBeUndefined();
  });

  it('keeps an error over a half-written answer', async () => {
    const { native, c, state } = setup();
    await c.start(1, text('a'));
    native.sent[0].reply(delta('r1', 'Half an '));
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS);
    native.sent[0].reply({ type: 'error', id: 'r1', code: 'upstream_error', message: 'failed' });
    await vi.advanceTimersByTimeAsync(STREAM_FLUSH_MS * 2);
    expect(await state()).toMatchObject({ status: 'error', error: { code: 'upstream_error' } });
  });
});

describe('native bridge with deltas', () => {
  it('passes deltas on and keeps waiting for the final reply', () => {
    let onMessage: (m: HostMessage) => void = () => {};
    const port = {
      onMessage: { addListener: (f: (m: HostMessage) => void) => (onMessage = f) },
      onDisconnect: { addListener: () => {} },
      postMessage: () => {},
      disconnect: () => {},
    } as unknown as chrome.runtime.Port;
    const bridge = new NativeBridge(() => port);
    const got: string[] = [];
    bridge.explain('x1', { kind: 'text', text: { target: 't', format: 'prose' } }, (m) => got.push(m.type));
    onMessage({ type: 'delta', id: 'x1', text: 'a' });
    onMessage({ type: 'retry', id: 'x1', problems: 'p' });
    onMessage({ type: 'delta', id: 'x1', text: 'b' });
    onMessage({ type: 'result', id: 'x1', text: 'ab', model: 'm' });
    onMessage({ type: 'delta', id: 'x1', text: 'after the end' });
    expect(got).toEqual(['delta', 'retry', 'delta', 'result']);
  });
});

describe('partial Markdown', () => {
  const diagram = '```diagram\n{"type":"bar","caption":"c","bars":[{"label":"a","value":1}]}\n```';

  it('shows a placeholder for a diagram still being written, then draws it', () => {
    const half = 'Intro.\n\n```diagram\n{"type":"bar","capt';
    expect(parseBlocks(half, true).map((b) => b.kind)).toEqual(['p', 'diagram-pending']);
    const frag = renderMarkdown(document, half, { partial: true });
    expect(frag.querySelector('.diagram-pending')?.textContent).toBe('Drawing a diagram…');
    expect(frag.querySelector('.diagram-missing')).toBeNull();
    const done = renderMarkdown(document, `Intro.\n\n${diagram}`, { partial: true });
    expect(done.querySelector('figure.diagram svg')).not.toBeNull();
  });

  it('treats an unclosed diagram in a finished answer as unusable, not pending', () => {
    expect(parseBlocks('```diagram\n{"type":"bar"', false).map((b) => b.kind)).toEqual(['diagram']);
    expect(renderMarkdown(document, '```diagram\n{"type":"bar"').querySelector('.diagram-missing')).not.toBeNull();
  });
});
