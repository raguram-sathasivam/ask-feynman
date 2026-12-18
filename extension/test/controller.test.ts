import { describe, expect, it } from 'vitest';
import { CONNECTION_LOST, Controller, DUPLICATE_WINDOW_MS, type KV, type NativeSender } from '../src/background/controller';
import { disconnectError } from '../src/background/native';
import { boundText, checkCrop, tabKey, toWire, type HostMessage, type StoredSelection, type TabState } from '../src/shared/protocol';

class MemKV implements KV {
  m = new Map<string, unknown>();
  async get(k: string) { return structuredClone(this.m.get(k)); }
  async set(k: string, v: unknown) { this.m.set(k, structuredClone(v)); }
  async remove(k: string) { this.m.delete(k); }
  async keys() { return [...this.m.keys()]; }
}

class FakeNative implements NativeSender {
  sent: { id: string; selection: unknown; reply: (m: HostMessage) => void }[] = [];
  cancelled: string[] = [];
  explain(id: string, selection: unknown, onReply: (m: HostMessage) => void) { this.sent.push({ id, selection, reply: onReply }); }
  cancel(id: string) { this.cancelled.push(id); }
}

const text = (t: string): StoredSelection => ({ kind: 'text', text: { target: t, format: 'prose' }, source: 'page' });
const flush = () => new Promise((r) => setTimeout(r, 0));

function setup() {
  let t = 1000;
  let n = 0;
  const kv = new MemKV();
  const native = new FakeNative();
  const c = new Controller(kv, native, () => t, () => `req${++n}`);
  return { kv, native, c, advance: (ms: number) => (t += ms), state: async (tab = 1) => (await kv.get(tabKey(tab))) as TabState };
}

describe('controller', () => {
  it('sends once and stores the result for the originating tab', async () => {
    const { native, c, state } = setup();
    await c.start(1, text('a'));
    expect(native.sent).toHaveLength(1);
    expect((await state()).status).toBe('pending');
    native.sent[0].reply({ type: 'result', id: 'req1', text: 'answer', model: 'deepseek/deepseek-v4.1-flash' });
    await flush();
    expect(await state()).toMatchObject({ status: 'done', answer: 'answer', requestId: 'req1' });
  });

  it('never shows an older response under a newer selection', async () => {
    const { native, c, state, advance } = setup();
    await c.start(1, text('first'));
    advance(5000);
    await c.start(1, text('second'));
    expect(native.cancelled).toEqual(['req1']);
    native.sent[0].reply({ type: 'result', id: 'req1', text: 'OLD', model: 'm' });
    await flush();
    expect((await state()).status).toBe('pending');
    native.sent[1].reply({ type: 'result', id: 'req2', text: 'NEW', model: 'm' });
    await flush();
    const s = await state();
    expect(s.answer).toBe('NEW');
    expect(s.selection).toMatchObject({ text: { target: 'second' } });
  });

  it('keeps results scoped per tab', async () => {
    const { native, c, state } = setup();
    await c.start(1, text('one'));
    await c.start(2, text('two'));
    native.sent[1].reply({ type: 'result', id: 'req2', text: 'for tab 2', model: 'm' });
    await flush();
    expect((await state(1)).status).toBe('pending');
    expect((await state(2)).answer).toBe('for tab 2');
  });

  it('collapses duplicate trigger events', async () => {
    const { native, c, advance } = setup();
    expect(await c.start(1, text('same'))).toBe('req1');
    advance(100);
    expect(await c.start(1, text('same'))).toBeNull();
    expect(native.sent).toHaveLength(1);
    advance(DUPLICATE_WINDOW_MS + 1);
    expect(await c.start(1, text('same'))).not.toBeNull();
    expect(native.sent).toHaveLength(2);
  });

  it('cancels, ignores the late answer, and retries only on request', async () => {
    const { native, c, state } = setup();
    await c.start(1, text('slow'));
    await c.cancel(1);
    expect(native.cancelled).toEqual(['req1']);
    native.sent[0].reply({ type: 'result', id: 'req1', text: 'late', model: 'm' });
    await flush();
    expect((await state()).status).toBe('cancelled');
    expect(native.sent).toHaveLength(1);
    await c.retry(1);
    expect(native.sent).toHaveLength(2);
    expect((await state()).status).toBe('pending');
  });

  it('does not retry a finished answer', async () => {
    const { native, c } = setup();
    await c.start(1, text('x'));
    native.sent[0].reply({ type: 'result', id: 'req1', text: 'ok', model: 'm' });
    await flush();
    expect(await c.retry(1)).toBeNull();
    expect(native.sent).toHaveLength(1);
  });

  it('marks orphaned requests after a service-worker restart without re-sending', async () => {
    const { kv, native } = setup();
    await kv.set(tabKey(7), { requestId: 'old', selection: text('x'), status: 'pending', startedAt: 1 });
    await kv.set(tabKey(8), { requestId: 'done1', selection: text('y'), status: 'done', answer: 'kept', startedAt: 1 });
    const fresh = new Controller(kv, native);
    await fresh.recover();
    expect(await kv.get(tabKey(7))).toMatchObject({ status: 'error', error: CONNECTION_LOST });
    expect(await kv.get(tabKey(8))).toMatchObject({ status: 'done', answer: 'kept' });
    expect(native.sent).toHaveLength(0);
  });

  it('maps backend errors and disconnects to actionable codes', async () => {
    const { native, c, state } = setup();
    await c.start(1, text('x'));
    native.sent[0].reply({ type: 'error', code: 'docker_not_running', message: 'Docker is not running' });
    await flush();
    expect((await state()).error?.code).toBe('docker_not_running');
    expect(disconnectError('Specified native messaging host not found.', null).code).toBe('native_host_missing');
    expect(disconnectError('Access to the specified native messaging host is forbidden.', null).code).toBe('native_host_forbidden');
    expect(disconnectError('Native host has exited.', null).code).toBe('host_exited');
    expect(disconnectError('Native host has exited.', { type: 'host_error', code: 'container_stopped', message: 'm' }).code).toBe('container_stopped');
  });
});

describe('payload construction', () => {
  it('sends only backend fields, never display-only metadata', () => {
    const w = toWire({ kind: 'text', text: { target: 't', format: 'code' }, source: 'menu', truncated: true });
    expect(w).toEqual({ kind: 'text', text: { target: 't', format: 'code' } });
    const png = { mime: 'image/png' as const, data: 'AAAA', width: 10, height: 10 };
    expect(toWire({ kind: 'image', target: png, source: 'region' })).toEqual({ kind: 'image', target: png });
  });

  it('bounds text and validates crops', () => {
    const b = boundText({ target: 'x'.repeat(9000), before: 'b'.repeat(5000), format: 'html', language: 'rm -rf' })!;
    expect(b.text.target.length).toBe(8000);
    expect(b.text.before!.length).toBe(1200);
    expect(b.text.format).toBe('prose');
    expect(b.text.language).toBeUndefined();
    expect(b.truncated).toBe(true);
    expect(boundText({ target: '   ' })).toBeNull();
    expect(checkCrop({ mime: 'image/png', data: 'AAAA', width: 10, height: 10 })).toBeNull();
    expect(checkCrop({ mime: 'image/svg+xml', data: 'AAAA', width: 10, height: 10 })).not.toBeNull();
    expect(checkCrop({ mime: 'image/png', data: 'A'.repeat(3_000_000), width: 10, height: 10 })).toBe('image too large');
    expect(checkCrop({ mime: 'image/png', data: 'AAAA', width: 5000, height: 10 })).not.toBeNull();
  });
});
