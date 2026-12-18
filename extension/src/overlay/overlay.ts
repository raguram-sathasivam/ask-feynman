// Region selection against a frozen snapshot.
//
// 1. Wait until the viewport stops resizing (the side panel may be opening).
// 2. Ask the service worker to capture the visible tab, then show that frozen
//    image so motion on the page cannot change what is selected.
// 3. Shift-drag (or "Add context", or C) marks an optional context crop;
//    a normal drag marks the target and submits exactly once.
// 4. Crops are cut here, inside the extension, and only they are sent on.
//    Escape discards the snapshot and sends nothing.

import { dragRect, fitWithin, isTooSmall, looksBlank, toBitmapRect, type Rect } from '../shared/crop';
import { encodeCanvas } from '../shared/encode';
import { LIMITS, type ImageCrop } from '../shared/protocol';

const session = decodeURIComponent(location.hash.slice(1));
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const stage = $<HTMLDivElement>('stage');
const canvas = $<HTMLCanvasElement>('snapshot');
const bar = $<HTMLDivElement>('bar');
const hint = $<HTMLParagraphElement>('hint');
const ctxBtn = $<HTMLButtonElement>('ctx');
const cancelBtn = $<HTMLButtonElement>('cancel');
const live = $<HTMLDivElement>('live');

let snapshot: HTMLImageElement | null = null;
let contextMode = false;
let contextRect: Rect | null = null; // in displayed CSS px
let contextCrop: ImageCrop | null = null;
let submitted = false;
let drag: { x0: number; y0: number; x1: number; y1: number; box: HTMLDivElement; context: boolean } | null = null;

function send(msg: object): Promise<any> {
  return chrome.runtime.sendMessage(msg);
}

function say(text: string) {
  hint.textContent = text;
  live.textContent = text;
}

function cancel() {
  if (submitted) return;
  submitted = true;
  discard();
  send({ type: 'region-cancel', session }).catch(() => {});
}

function discard() {
  snapshot = null;
  canvas.width = canvas.height = 0;
}

async function waitForStableViewport() {
  let last = `${innerWidth}x${innerHeight}`;
  let stableFor = 0;
  for (let waited = 0; waited < 1500 && stableFor < 250; waited += 50) {
    await new Promise((r) => setTimeout(r, 50));
    const now = `${innerWidth}x${innerHeight}`;
    stableFor = now === last ? stableFor + 50 : 0;
    last = now;
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}

function displayedBox(): DOMRect {
  return canvas.getBoundingClientRect();
}

function placeBox(box: HTMLDivElement, r: Rect) {
  const b = displayedBox();
  Object.assign(box.style, { left: `${b.left + r.x}px`, top: `${b.top + r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
}

/** Cut a region (displayed CSS px) out of the frozen snapshot. */
async function crop(r: Rect): Promise<{ crop: ImageCrop; blank: boolean }> {
  if (!snapshot) throw new Error('no snapshot');
  const b = displayedBox();
  const src = toBitmapRect(r, { w: b.width, h: b.height }, { w: canvas.width, h: canvas.height });
  if (src.w < LIMITS.minImageSide || src.h < LIMITS.minImageSide) throw new Error('too small');
  const out = fitWithin({ w: src.w, h: src.h }, LIMITS.cropMaxSide, LIMITS.cropMaxPixels);
  const c = document.createElement('canvas');
  c.width = out.w;
  c.height = out.h;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.imageSmoothingQuality = 'high';
  g.drawImage(canvas, src.x, src.y, src.w, src.h, 0, 0, out.w, out.h);
  const blank = looksBlank(g.getImageData(0, 0, out.w, out.h).data);
  const result = await encodeCanvas(c);
  c.width = c.height = 0;
  return { crop: result, blank };
}

function setContextMode(on: boolean) {
  contextMode = on;
  ctxBtn.setAttribute('aria-pressed', String(on));
  stage.classList.toggle('context-mode', on);
  say(on ? 'Context mode: drag around a legend, axis or header that helps explain the target.' : contextRect ? 'Context added. Now drag around the target you want explained.' : 'Drag around what you want explained. Shift-drag first to add context such as a legend.');
}

async function finishDrag(r: Rect, asContext: boolean, box: HTMLDivElement) {
  if (isTooSmall(r)) {
    box.remove();
    say('That box is too small. Drag a larger area, or press Esc to cancel.');
    return;
  }
  if (asContext) {
    for (const old of document.querySelectorAll('.box.context')) if (old !== box) old.remove();
    box.classList.add('context');
    box.dataset.label = 'Context';
    try {
      const { crop: c } = await crop(r);
      contextRect = r;
      contextCrop = c;
      setContextMode(false);
    } catch {
      box.remove();
      say('Could not use that context area. Try a larger one.');
    }
    return;
  }
  if (submitted) return;
  submitted = true; // a normal drag submits exactly once
  box.dataset.label = 'Target';
  stage.classList.add('sending');
  say('Sending your selection…');
  try {
    const { crop: target, blank } = await crop(r);
    if (blank) {
      submitted = false;
      stage.classList.remove('sending');
      box.remove();
      say('That area captured as a blank frame. Protected (DRM) video cannot be captured by Chrome. Press Esc to cancel.');
      return;
    }
    // Where the box sits in the page's viewport, so the text around it can be read.
    const b = displayedBox();
    const rect = { x: b.left + r.x, y: b.top + r.y, w: r.w, h: r.h };
    discard();
    await send({ type: 'region-submit', session, target, rect, ...(contextCrop ? { context: contextCrop } : {}) });
  } catch (e) {
    discard();
    await send({ type: 'region-problem', session, code: 'crop_failed', message: 'The selected region could not be prepared. Try a smaller area.' }).catch(() => {});
  }
}

function onPointerDown(e: PointerEvent) {
  if (!snapshot || submitted || e.button !== 0 || (e.target as Element).closest('#bar')) return;
  e.preventDefault();
  stage.setPointerCapture(e.pointerId);
  const box = document.createElement('div');
  box.className = 'box';
  stage.appendChild(box);
  const b = displayedBox();
  const x0 = e.clientX - b.left;
  const y0 = e.clientY - b.top;
  drag = { x0, y0, x1: x0, y1: y0, box, context: contextMode || e.shiftKey };
  if (drag.context) box.classList.add('context');
  placeBox(box, { x: drag.x0, y: drag.y0, w: 0, h: 0 });
}

function onPointerMove(e: PointerEvent) {
  if (!drag) return;
  const b = displayedBox();
  drag.x1 = e.clientX - b.left;
  drag.y1 = e.clientY - b.top;
  placeBox(drag.box, dragRect(drag.x0, drag.y0, drag.x1, drag.y1));
}

function onPointerUp(e: PointerEvent) {
  if (!drag) return;
  const b = displayedBox();
  drag.x1 = e.clientX - b.left;
  drag.y1 = e.clientY - b.top;
  endDrag();
}

/** Completes the drag once, on pointerup or if pointer capture is lost. */
function endDrag() {
  if (!drag) return;
  const d = drag;
  drag = null;
  void finishDrag(dragRect(d.x0, d.y0, d.x1, d.y1), d.context, d.box);
}

async function main() {
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    } else if ((e.key === 'c' || e.key === 'C') && snapshot && !submitted) {
      setContextMode(!contextMode);
    }
  });
  cancelBtn.addEventListener('click', cancel);
  ctxBtn.addEventListener('click', () => setContextMode(!contextMode));
  stage.addEventListener('pointerdown', onPointerDown);
  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('lostpointercapture', endDrag);
  stage.addEventListener('pointercancel', () => {
    drag?.box.remove();
    drag = null;
  });
  // Keep the selection boxes aligned if the window is resized while frozen.
  addEventListener('resize', () => {
    if (contextRect) {
      const box = document.querySelector<HTMLDivElement>('.box.context');
      if (box) placeBox(box, contextRect);
    }
  });

  await waitForStableViewport();
  const reply = await send({ type: 'overlay-ready', session }).catch(() => null);
  if (!reply?.ok) {
    submitted = true;
    say(reply?.message ?? 'Could not capture this tab. Press Esc to close.');
    bar.classList.add('error');
    bar.hidden = false;
    ctxBtn.hidden = true;
    setTimeout(() => send({ type: 'region-cancel', session }).catch(() => {}), 4000);
    return;
  }
  const img = new Image();
  img.src = reply.dataUrl as string;
  await img.decode();
  snapshot = img;
  canvas.width = img.naturalWidth;
  canvas.height = img.naturalHeight;
  canvas.getContext('2d')!.drawImage(img, 0, 0);
  img.src = '';
  // Show the snapshot at its true CSS size. The capture scale (device pixels
  // per CSS px, including zoom) is measured from the bitmap itself: height is
  // used because a vertical scrollbar can widen the capture but never heighten it.
  const dpr = innerHeight > 0 ? canvas.height / innerHeight : devicePixelRatio || 1;
  canvas.style.width = `${canvas.width / dpr}px`;
  canvas.style.height = `${canvas.height / dpr}px`;
  stage.classList.add('frozen');
  bar.hidden = false;
  setContextMode(false);
  stage.focus();
}

void main();
