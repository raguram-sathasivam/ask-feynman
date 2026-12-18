// The single Native Messaging connection to the launcher. Requests are
// matched to replies by id; an explanation may get delta messages before
// its one final reply. The port is closed after a quiet period so the
// docker exec session (and this service worker) can exit.

import { LIMITS, NATIVE_HOST, type HostMessage, type WireSelection } from '../shared/protocol';
import type { NativeSender } from './controller';

type Handler = (m: HostMessage) => void;

export const IDLE_CLOSE_MS = 30_000;

/** Map Chrome's disconnect reason to an actionable code. */
export function disconnectError(lastError: string | undefined, hostError: HostMessage | null): { code: string; message: string } {
  if (hostError && hostError.type === 'host_error') return { code: hostError.code, message: hostError.message };
  const e = lastError ?? '';
  if (/not found/i.test(e)) {
    return { code: 'native_host_missing', message: 'Chrome cannot find the Ask Feynman native host. Run ./scripts/install.sh, then reload the extension.' };
  }
  if (/forbidden/i.test(e)) {
    return { code: 'native_host_forbidden', message: 'The native host is registered for a different extension ID. Run ./scripts/install.sh and load extension/dist again.' };
  }
  return { code: 'host_exited', message: 'The backend connection closed unexpectedly. Run ./scripts/status.sh to see which part is not working.' };
}

export class NativeBridge implements NativeSender {
  private port: chrome.runtime.Port | null = null;
  private handlers = new Map<string, Handler>();
  private idle: ReturnType<typeof setTimeout> | undefined;
  private hostError: HostMessage | null = null;

  constructor(private connect: () => chrome.runtime.Port = () => chrome.runtime.connectNative(NATIVE_HOST)) {}

  private ensure(): chrome.runtime.Port {
    if (this.port) return this.port;
    this.hostError = null;
    const port = this.connect();
    port.onMessage.addListener((m: HostMessage) => this.dispatch(m));
    port.onDisconnect.addListener(() => {
      const err = disconnectError(chrome.runtime.lastError?.message, this.hostError);
      if (this.port === port) this.port = null;
      const pending = [...this.handlers.values()];
      this.handlers.clear();
      for (const h of pending) h({ type: 'error', code: err.code, message: err.message });
    });
    this.port = port;
    return port;
  }

  private dispatch(m: HostMessage) {
    if (!m || typeof m !== 'object') return;
    if (m.type === 'host_error') {
      this.hostError = m; // delivered to everyone when the port closes
      return;
    }
    const id = 'id' in m ? m.id : undefined;
    if (!id) return;
    const h = this.handlers.get(id);
    if (!h) return;
    if (m.type === 'delta' || m.type === 'retry') return h(m); // more is coming for this id
    this.handlers.delete(id);
    h(m);
    this.scheduleIdle();
  }

  private scheduleIdle() {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => {
      if (this.handlers.size === 0 && this.port) {
        this.port.disconnect();
        this.port = null;
      }
    }, IDLE_CLOSE_MS);
  }

  private post(msg: object, id: string, onReply: Handler) {
    const size = JSON.stringify(msg).length;
    if (size > LIMITS.maxFrameBytes) {
      onReply({ type: 'error', id, code: 'message_too_large', message: 'The selection is too large to send.' });
      return;
    }
    this.handlers.set(id, onReply);
    clearTimeout(this.idle);
    try {
      this.ensure().postMessage(msg);
    } catch {
      this.handlers.delete(id);
      onReply({ type: 'error', id, ...disconnectError(chrome.runtime.lastError?.message, this.hostError) });
    }
  }

  explain(id: string, selection: WireSelection, onReply: Handler) {
    this.post({ type: 'explain', id, selection }, id, onReply);
  }

  status(onReply: Handler) {
    const id = 'status' + Math.random().toString(36).slice(2, 10);
    this.post({ type: 'status', id }, id, onReply);
  }

  cancel(id: string) {
    this.handlers.delete(id);
    if (this.port) {
      try {
        this.port.postMessage({ type: 'cancel', id });
      } catch {
        /* port already gone */
      }
    }
    this.scheduleIdle();
  }
}
