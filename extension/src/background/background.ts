// Ask Feynman service worker.
//
// Entry points (all explicit user actions):
//   - context menu "ask feynman" on selected text
//   - context menu "ask feynman: explain a region"
//   - keyboard commands explain-selection / explain-region
//   - toolbar button (opens the panel; pasting text lives there)
//   - side panel buttons (region, pasted text, cancel, try again, explain anyway)
//
// Before a page's selection is sent, the page check runs: your site lists
// decide first, then a verdict cached for that address, and otherwise the
// backend asks its decision model (falling back to the page rules computed
// here). Pasted text is never checked.
//
// The side panel is opened synchronously inside the gesture handler, before
// any await, because Chrome only allows sidePanel.open() during a gesture.

import { allowSite, LISTS_KEY, matchLists, pageRules, readLists, siteEntry, type SiteLists } from '../shared/gate';
import {
  BACKEND_KEY,
  boundGate,
  boundPage,
  boundText,
  checkCrop,
  type BackendStatus,
  type GateVerdict,
  type ImageCrop,
  type OverlayRequest,
  type PageContext,
  type PanelError,
  type PanelRequest,
  type StoredSelection,
  type ViewportRect,
} from '../shared/protocol';
import { Controller, type KV } from './controller';
import { NativeBridge } from './native';

declare const __TEST_HOOKS__: boolean;

const MENU_TEXT = 'ask-feynman-text';
const MENU_REGION = 'ask-feynman-region';

const kv: KV = {
  get: async (k) => (await chrome.storage.session.get(k))[k],
  set: (k, v) => chrome.storage.session.set({ [k]: v }),
  remove: (k) => chrome.storage.session.remove(k),
  keys: async () => Object.keys(await chrome.storage.session.get(null)),
};
const native = new NativeBridge();
const controller = new Controller(kv, native, undefined, undefined, (sel, verdict, error) => void remember(sel, verdict, error));
const ready = controller.recover();

// ---------- page check ----------

/** Backend verdicts are kept per address until the browser closes. */
const VERDICT = 'verdict:';
interface CachedVerdict {
  gate: GateVerdict;
  refused?: PanelError; // set when the page was refused
}

async function siteLists(): Promise<SiteLists> {
  try {
    return readLists((await chrome.storage.local.get(LISTS_KEY))[LISTS_KEY]);
  } catch {
    return readLists(undefined);
  }
}

async function remember(sel: StoredSelection, gate: GateVerdict, error?: PanelError) {
  const addr = sel.page?.url;
  // Only the model's verdicts are kept: after a rules-only verdict the model may be back next time.
  if (!addr || !sel.gate || gate.by !== 'model') return;
  const v: CachedVerdict = { gate, ...(error ? { refused: error } : {}) };
  await chrome.storage.session.set({ [VERDICT + addr]: v }).catch(() => {});
}

/**
 * Sends a page selection through the page check. `url` is the tab's address;
 * `measured` is what pageGate() returned in the page (if it could run).
 */
async function explainChecked(tabId: number, selection: StoredSelection, url: string | undefined, measured: unknown) {
  const match = matchLists(url, await siteLists());
  if (match?.list === 'never') {
    await controller.showProblem(
      tabId,
      { code: 'not_an_article', message: `${siteEntry(url)} is on your "never" list (${match.pattern}), so nothing was sent for explanation.` },
      selection,
      { kind: 'listed', by: 'list', pattern: match.pattern },
    );
    return;
  }
  const addr = selection.page?.url;
  if (match?.list === 'always' || !addr) {
    await controller.start(tabId, selection);
    return;
  }
  const stored: Record<string, unknown> = await chrome.storage.session.get(VERDICT + addr).catch(() => ({}));
  const cached = stored[VERDICT + addr] as CachedVerdict | undefined;
  if (cached?.refused) {
    await controller.showProblem(tabId, cached.refused, selection, cached.gate);
    return;
  }
  if (cached) {
    await controller.start(tabId, selection);
    return;
  }
  const m = (measured && typeof measured === 'object' ? measured : {}) as { signals?: unknown; excerpt?: unknown };
  const gate = boundGate({ signals: m.signals, excerpt: m.excerpt, rules: 'unsure' });
  if (gate) {
    gate.rules = pageRules(gate.signals);
    selection.gate = gate;
  }
  await controller.start(tabId, selection);
}

/** "Explain anyway" (once) or "Always allow this site" after a refusal. */
async function override(tabId: number, rememberSite: boolean): Promise<boolean> {
  const s = await controller.get(tabId);
  if (!s?.selection || s.error?.code !== 'not_an_article') return false;
  const { gate: _skip, ...selection } = s.selection;
  if (rememberSite) {
    await chrome.storage.local.set({ [LISTS_KEY]: allowSite(await siteLists(), selection.page?.url) });
  }
  if (selection.page?.url) await chrome.storage.session.remove(VERDICT + selection.page.url).catch(() => {});
  return (await controller.retry(tabId, selection as StoredSelection, { kind: 'listed', by: rememberSite ? 'list' : 'you' })) !== null;
}

// ---------- side panel ----------

function openPanel(tabId: number) {
  // Both calls are issued synchronously so they stay inside the user gesture.
  void chrome.sidePanel.setOptions({ tabId, path: `sidepanel.html?tab=${tabId}`, enabled: true });
  chrome.sidePanel.open({ tabId }).catch((e) => console.debug('sidePanel.open:', e?.message));
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU_TEXT, title: 'ask feynman', contexts: ['selection'] });
    chrome.contextMenus.create({
      id: MENU_REGION,
      title: 'ask feynman: explain a region',
      contexts: ['page', 'image', 'video', 'audio', 'frame', 'link', 'editable', 'selection'],
    });
  });
  // No global panel: it is enabled per tab so each tab shows only its own result.
  void chrome.sidePanel.setOptions({ enabled: false });
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
});

// ---------- text ----------

async function extractIn(tabId: number, frameId: number): Promise<unknown> {
  await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: ['content/extract.js'] });
  const [res] = await chrome.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    func: () => (globalThis as unknown as { __askFeynmanExtract?: () => unknown }).__askFeynmanExtract?.() ?? null,
  });
  return res?.result ?? null;
}

/**
 * The reader is on the tab's page, so its title and address describe what they
 * are reading even when the selection sits in an embedded frame.
 */
function withTab(page: unknown, tab?: { title?: string; url?: string }): PageContext | undefined {
  const p = (page && typeof page === 'object' ? page : {}) as PageContext;
  return boundPage({ ...p, title: tab?.title || p.title, url: tab?.url || p.url });
}

async function explainText(tabId: number, frameId: number, menuText?: string, tab?: chrome.tabs.Tab) {
  await ready;
  tab ??= await chrome.tabs.get(tabId).catch(() => undefined);
  let selection: StoredSelection | null = null;
  let measured: unknown;
  try {
    const raw = (await extractIn(tabId, frameId)) as { page?: unknown; gate?: unknown } | null;
    // The page check is about the page the reader is on, so measure the top frame.
    measured = frameId === 0 ? raw?.gate : undefined;
    const bounded = boundText(raw);
    if (bounded) {
      selection = { kind: 'text', text: bounded.text, source: 'page', truncated: bounded.truncated };
      const page = withTab(raw?.page, tab);
      if (page) selection.page = page;
    }
  } catch (e) {
    console.debug('extraction unavailable, using menu text:', (e as Error)?.message);
  }
  if (!selection && menuText?.trim()) {
    // Chrome's own selection text: whitespace is collapsed, but it always works.
    const bounded = boundText({ target: menuText, format: 'prose' });
    if (bounded) {
      selection = { kind: 'text', text: bounded.text, source: 'menu', truncated: bounded.truncated };
      const page = withTab(undefined, tab);
      if (page) selection.page = page;
    }
  }
  if (!selection) {
    await controller.showProblem(tabId, {
      code: 'no_selection',
      message: 'No selected text could be read on this page. Select text first, or paste it into the box below.',
    });
    return;
  }
  await explainChecked(tabId, selection, tab?.url, measured);
}

/** Text around a region of the frozen top frame, and the page's measurements; never blocks the explanation. */
async function regionPage(tabId: number, rect: unknown): Promise<{ page?: PageContext; url?: string; measured?: unknown }> {
  const r = rect as ViewportRect | undefined;
  const ok = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
  const tab = await chrome.tabs.get(tabId).catch(() => undefined);
  let page: unknown;
  let measured: unknown;
  if (r && ok(r.x) && ok(r.y) && ok(r.w) && ok(r.h)) {
    try {
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content/extract.js'] });
      const [res] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [0] },
        func: (box: ViewportRect) =>
          (globalThis as unknown as { __askFeynmanRegionPage?: (b: ViewportRect) => unknown }).__askFeynmanRegionPage?.(box) ?? null,
        args: [{ x: r.x, y: r.y, w: r.w, h: r.h }],
      });
      const out = res?.result as { page?: unknown; gate?: unknown } | null | undefined;
      page = out?.page;
      measured = out?.gate;
    } catch (e) {
      console.debug('page text around the region unavailable:', (e as Error)?.message);
    }
  }
  return { page: withTab(page, tab), url: tab?.url, measured };
}

// ---------- region ----------

interface RegionSession {
  tabId: number;
  windowId: number;
  captured: boolean;
  createdAt: number;
}
const sessions = new Map<string, RegionSession>();
const SESSION_TTL_MS = 10 * 60_000;

async function startRegion(tab: chrome.tabs.Tab) {
  if (tab.id === undefined) return;
  const tabId = tab.id;
  await ready;
  for (const [id, s] of sessions) if (s.tabId === tabId || Date.now() - s.createdAt > SESSION_TTL_MS) sessions.delete(id);
  const session = crypto.randomUUID();
  sessions.set(session, { tabId, windowId: tab.windowId, captured: false, createdAt: Date.now() });
  try {
    await chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['content/overlay-host.js'] });
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      func: (s: string) => (globalThis as unknown as { __askFeynmanOverlay?: (s: string) => void }).__askFeynmanOverlay?.(s),
      args: [session],
    });
  } catch {
    sessions.delete(session);
    await controller.showProblem(tabId, {
      code: 'capture_blocked',
      message:
        'Chrome does not let extensions capture this page (for example chrome:// pages, the Chrome Web Store, or the PDF viewer), or region selection was not started from the page. Start it with right-click → "ask feynman: explain a region" or ⌥⇧F, or paste the text below.',
    });
  }
}

function closeOverlay(tabId: number, session: string) {
  chrome.tabs.sendMessage(tabId, { type: 'af-overlay-close', session }, { frameId: 0 }).catch(() => {});
}

function overlaySender(sender: chrome.runtime.MessageSender, msg: OverlayRequest): RegionSession | null {
  const s = sessions.get(msg.session);
  if (!s || sender.id !== chrome.runtime.id || sender.tab?.id !== s.tabId) return null;
  if (sender.url?.startsWith(chrome.runtime.getURL('overlay.html'))) return s;
  // The page-side host script may only cancel (Escape before the frame has focus).
  if (msg.type === 'region-cancel' && sender.frameId === 0) return s;
  return null;
}

async function onOverlay(msg: OverlayRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const s = overlaySender(sender, msg);
  if (!s) return { ok: false, message: 'This selection session is no longer valid. Press Esc and start again.' };

  switch (msg.type) {
    case 'overlay-ready': {
      if (s.captured) return { ok: false, message: 'This selection was already captured.' };
      s.captured = true;
      try {
        // Tab identity: the capture must come from the same, still-active tab.
        const before = await chrome.tabs.get(s.tabId);
        if (!before.active || before.windowId !== s.windowId) throw new Error('tab not active');
        const dataUrl = await chrome.tabs.captureVisibleTab(s.windowId, { format: 'png' });
        const after = await chrome.tabs.get(s.tabId);
        if (!after.active || after.windowId !== s.windowId) throw new Error('tab changed during capture');
        // The full snapshot goes only to the overlay frame in this tab and is never stored.
        return { ok: true, dataUrl };
      } catch (e) {
        sessions.delete(msg.session);
        const blocked = /permission|activeTab|cannot be scripted|Cannot access/i.test(String((e as Error)?.message));
        await controller.showProblem(s.tabId, {
          code: 'capture_blocked',
          message: blocked
            ? 'Chrome did not allow capturing this tab. Start region selection from the page (right-click → "ask feynman: explain a region" or ⌥⇧F).'
            : 'The tab changed while it was being captured. Start region selection again.',
        });
        return { ok: false, message: 'Chrome did not allow capturing this tab. See the side panel.' };
      }
    }
    case 'region-cancel':
      sessions.delete(msg.session);
      closeOverlay(s.tabId, msg.session);
      return { ok: true };
    case 'region-problem':
      sessions.delete(msg.session);
      closeOverlay(s.tabId, msg.session);
      await controller.showProblem(s.tabId, { code: 'crop_failed', message: 'The selected region could not be prepared. Try a smaller area.' });
      return { ok: true };
    case 'region-submit': {
      if (!s.captured) return { ok: false };
      sessions.delete(msg.session); // single use: a second submit is ignored
      closeOverlay(s.tabId, msg.session);
      const bad = checkCrop(msg.target) ?? (msg.context ? checkCrop(msg.context) : null);
      if (bad) {
        await controller.showProblem(s.tabId, { code: 'invalid_crop', message: `The selected region could not be used (${bad}).` });
        return { ok: false };
      }
      const selection: StoredSelection = { kind: 'image', target: msg.target as ImageCrop, source: 'region' };
      if (msg.context) selection.context = msg.context as ImageCrop;
      const around = await regionPage(s.tabId, msg.rect);
      if (around.page) selection.page = around.page;
      await explainChecked(s.tabId, selection, around.url, around.measured);
      return { ok: true };
    }
  }
}

// ---------- panel ----------

async function checkBackend() {
  await chrome.storage.session.set({ [BACKEND_KEY]: { state: 'checking', checkedAt: Date.now() } satisfies BackendStatus });
  native.status((m) => {
    let status: BackendStatus;
    if (m.type === 'status') status = { state: 'ok', credentials: m.credentials, gateKey: m.gate, model: m.model, checkedAt: Date.now() };
    else if (m.type === 'error' || m.type === 'host_error') status = { state: 'problem', error: { code: m.code, message: m.message }, checkedAt: Date.now() };
    else return;
    void chrome.storage.session.set({ [BACKEND_KEY]: status });
  });
}

async function onPanel(msg: PanelRequest, sender: chrome.runtime.MessageSender): Promise<unknown> {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('sidepanel.html'))) return { ok: false };
  await ready;
  switch (msg.type) {
    case 'check-backend':
      await checkBackend();
      return { ok: true };
    case 'cancel':
      await controller.cancel(msg.tabId);
      return { ok: true };
    case 'retry':
      return { ok: (await controller.retry(msg.tabId)) !== null };
    case 'page-override':
      return { ok: await override(msg.tabId, msg.remember === true) };
    case 'start-region': {
      const tab = await chrome.tabs.get(msg.tabId).catch(() => null);
      if (!tab?.active) return { ok: false };
      await startRegion(tab);
      return { ok: true };
    }
    case 'manual-explain': {
      const sel = msg.selection;
      if (sel?.kind === 'text') {
        const bounded = boundText({ ...sel.text, before: '', after: '' });
        if (!bounded) return { ok: false, message: 'Paste some text first.' };
        await controller.start(msg.tabId, { kind: 'text', text: bounded.text, source: 'manual', truncated: bounded.truncated });
        return { ok: true };
      }
      return { ok: false };
    }
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const type = msg?.type as string | undefined;
  const handler =
    type && ['overlay-ready', 'region-submit', 'region-cancel', 'region-problem'].includes(type)
      ? onOverlay(msg as OverlayRequest, sender)
      : type && ['cancel', 'retry', 'check-backend', 'start-region', 'manual-explain', 'page-override'].includes(type)
        ? onPanel(msg as PanelRequest, sender)
        : null;
  if (!handler) return false;
  handler.then(sendResponse, (e) => sendResponse({ ok: false, message: String(e?.message ?? e) }));
  return true;
});

// ---------- triggers ----------

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab?.id === undefined || tab.id < 0) return;
  openPanel(tab.id);
  if (info.menuItemId === MENU_TEXT) void explainText(tab.id, info.frameId ?? 0, info.selectionText, tab);
  else if (info.menuItemId === MENU_REGION) void startRegion(tab);
});

chrome.commands.onCommand.addListener((command, tab) => {
  if (tab?.id === undefined || tab.id < 0) return;
  openPanel(tab.id);
  if (command === 'explain-region') void startRegion(tab);
  else if (command === 'explain-selection') void explainText(tab.id, 0, undefined, tab);
});

chrome.action.onClicked.addListener((tab) => {
  if (tab.id !== undefined && tab.id >= 0) openPanel(tab.id);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void controller.forget(tabId);
  for (const [id, s] of sessions) if (s.tabId === tabId) sessions.delete(id);
});

// Test builds only (dist-test): lets browser automation reach the same code
// paths that a real right-click would. Absent from the production build.
if (__TEST_HOOKS__) {
  (globalThis as unknown as Record<string, unknown>).__askFeynmanTest = { explainText, startRegion, controller };
}
