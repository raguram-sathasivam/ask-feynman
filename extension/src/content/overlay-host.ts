// Injected into the top frame when region selection starts. It only places a
// transparent, full-viewport iframe of the extension's overlay page over the
// page. The frozen snapshot lives inside that extension-origin iframe, where
// page scripts cannot read it. The service worker removes the iframe when the
// selection is submitted or cancelled.

type Host = {
  __askFeynmanOverlay?: (session: string) => void;
  __askFeynmanOverlayReady?: boolean;
  // Read by extract-entry.ts to place the selected region on the page.
  __askFeynmanOverlayScroll?: { x: number; y: number };
};
const g = globalThis as unknown as Host;

if (!g.__askFeynmanOverlayReady) {
  g.__askFeynmanOverlayReady = true;
  let current: { session: string; frame: HTMLIFrameElement; host: HTMLElement } | null = null;

  const remove = () => {
    current?.host.remove();
    current = null;
    window.removeEventListener('keydown', onKey, true);
  };

  // Escape pressed before the iframe takes focus still cancels.
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape' && current) {
      e.stopPropagation();
      e.preventDefault();
      chrome.runtime.sendMessage({ type: 'region-cancel', session: current.session }).catch(() => {});
      remove();
    }
  };

  g.__askFeynmanOverlay = (session: string) => {
    remove();
    g.__askFeynmanOverlayScroll = { x: scrollX, y: scrollY };
    const host = document.createElement('div');
    host.setAttribute('style', 'all: initial; position: fixed; inset: 0; z-index: 2147483647;');
    const root = host.attachShadow({ mode: 'closed' });
    const frame = document.createElement('iframe');
    frame.src = chrome.runtime.getURL('overlay.html') + '#' + encodeURIComponent(session);
    frame.title = 'Ask Feynman region selection';
    frame.setAttribute('allowtransparency', 'true');
    frame.setAttribute(
      'style',
      'position: fixed; inset: 0; width: 100%; height: 100%; border: 0; margin: 0; padding: 0; background: transparent; color-scheme: normal;',
    );
    root.appendChild(frame);
    (document.documentElement || document.body).appendChild(host);
    current = { session, frame, host };
    window.addEventListener('keydown', onKey, true);
    frame.addEventListener('load', () => frame.focus());
  };

  chrome.runtime.onMessage.addListener((msg: { type?: string; session?: string }) => {
    if (msg?.type === 'af-overlay-close' && current && msg.session === current.session) remove();
  });
}
