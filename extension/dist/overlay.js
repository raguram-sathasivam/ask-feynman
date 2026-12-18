// src/shared/crop.ts
function dragRect(x0, y0, x1, y1) {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}
function clampRect(r, size) {
  let x0 = Math.max(0, Math.min(size.w, r.x)), y0 = Math.max(0, Math.min(size.h, r.y)), x1 = Math.max(0, Math.min(size.w, r.x + r.w)), y1 = Math.max(0, Math.min(size.h, r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
function toBitmapRect(sel, displayed, bitmap) {
  let sx = bitmap.w / displayed.w, sy = bitmap.h / displayed.h, c = clampRect(sel, displayed), x0 = Math.max(0, Math.floor(c.x * sx)), y0 = Math.max(0, Math.floor(c.y * sy)), x1 = Math.min(bitmap.w, Math.ceil((c.x + c.w) * sx)), y1 = Math.min(bitmap.h, Math.ceil((c.y + c.h) * sy));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}
function fitWithin(src, maxSide, maxPixels) {
  let scale = Math.min(1, maxSide / src.w, maxSide / src.h);
  return src.w * src.h * scale * scale > maxPixels && (scale = Math.sqrt(maxPixels / (src.w * src.h))), { w: Math.max(1, Math.floor(src.w * scale)), h: Math.max(1, Math.floor(src.h * scale)) };
}
function isTooSmall(r, min = 6) {
  return r.w < min || r.h < min;
}
function looksBlank(rgba, step = 4) {
  let n = 0, sum = 0, sumSq = 0;
  for (let i = 0; i < rgba.length; i += 4 * step) {
    let l = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    sum += l, sumSq += l * l, n++;
  }
  if (n === 0) return !0;
  let mean = sum / n, variance = sumSq / n - mean * mean;
  return mean < 12 && variance < 9;
}

// src/shared/protocol.ts
var LIMITS = {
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
};

// src/shared/encode.ts
function toBase64(blob) {
  return new Promise((resolve, reject) => {
    let fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(",")[1] ?? ""), fr.onerror = () => reject(fr.error), fr.readAsDataURL(blob);
  });
}
async function encodeCanvas(c) {
  let blobOf = (type, q) => new Promise((res) => c.toBlob(res, type, q)), blob = await blobOf("image/png"), mime = "image/png";
  if (!blob || blob.size > LIMITS.imageBytes * 0.8) {
    for (let q of [0.9, 0.8, 0.65])
      if (blob = await blobOf("image/jpeg", q), mime = "image/jpeg", blob && blob.size <= LIMITS.imageBytes * 0.95) break;
  }
  if (!blob || blob.size > LIMITS.imageBytes) throw new Error("image too large");
  return { mime, data: await toBase64(blob), width: c.width, height: c.height };
}

// src/overlay/overlay.ts
var session = decodeURIComponent(location.hash.slice(1)), $ = (id) => document.getElementById(id), stage = $("stage"), canvas = $("snapshot"), bar = $("bar"), hint = $("hint"), ctxBtn = $("ctx"), cancelBtn = $("cancel"), live = $("live"), snapshot = null, contextMode = !1, contextRect = null, contextCrop = null, submitted = !1, drag = null;
function send(msg) {
  return chrome.runtime.sendMessage(msg);
}
function say(text) {
  hint.textContent = text, live.textContent = text;
}
function cancel() {
  submitted || (submitted = !0, discard(), send({ type: "region-cancel", session }).catch(() => {
  }));
}
function discard() {
  snapshot = null, canvas.width = canvas.height = 0;
}
async function waitForStableViewport() {
  let last = `${innerWidth}x${innerHeight}`, stableFor = 0;
  for (let waited = 0; waited < 1500 && stableFor < 250; waited += 50) {
    await new Promise((r) => setTimeout(r, 50));
    let now = `${innerWidth}x${innerHeight}`;
    stableFor = now === last ? stableFor + 50 : 0, last = now;
  }
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
}
function displayedBox() {
  return canvas.getBoundingClientRect();
}
function placeBox(box, r) {
  let b = displayedBox();
  Object.assign(box.style, { left: `${b.left + r.x}px`, top: `${b.top + r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
}
async function crop(r) {
  if (!snapshot) throw new Error("no snapshot");
  let b = displayedBox(), src = toBitmapRect(r, { w: b.width, h: b.height }, { w: canvas.width, h: canvas.height });
  if (src.w < LIMITS.minImageSide || src.h < LIMITS.minImageSide) throw new Error("too small");
  let out = fitWithin({ w: src.w, h: src.h }, LIMITS.cropMaxSide, LIMITS.cropMaxPixels), c = document.createElement("canvas");
  c.width = out.w, c.height = out.h;
  let g = c.getContext("2d", { willReadFrequently: !0 });
  g.imageSmoothingQuality = "high", g.drawImage(canvas, src.x, src.y, src.w, src.h, 0, 0, out.w, out.h);
  let blank = looksBlank(g.getImageData(0, 0, out.w, out.h).data), result = await encodeCanvas(c);
  return c.width = c.height = 0, { crop: result, blank };
}
function setContextMode(on) {
  contextMode = on, ctxBtn.setAttribute("aria-pressed", String(on)), stage.classList.toggle("context-mode", on), say(on ? "Context mode: drag around a legend, axis or header that helps explain the target." : contextRect ? "Context added. Now drag around the target you want explained." : "Drag around what you want explained. Shift-drag first to add context such as a legend.");
}
async function finishDrag(r, asContext, box) {
  if (isTooSmall(r)) {
    box.remove(), say("That box is too small. Drag a larger area, or press Esc to cancel.");
    return;
  }
  if (asContext) {
    for (let old of document.querySelectorAll(".box.context")) old !== box && old.remove();
    box.classList.add("context"), box.dataset.label = "Context";
    try {
      let { crop: c } = await crop(r);
      contextRect = r, contextCrop = c, setContextMode(!1);
    } catch {
      box.remove(), say("Could not use that context area. Try a larger one.");
    }
    return;
  }
  if (!submitted) {
    submitted = !0, box.dataset.label = "Target", stage.classList.add("sending"), say("Sending your selection\u2026");
    try {
      let { crop: target, blank } = await crop(r);
      if (blank) {
        submitted = !1, stage.classList.remove("sending"), box.remove(), say("That area captured as a blank frame. Protected (DRM) video cannot be captured by Chrome. Press Esc to cancel.");
        return;
      }
      let b = displayedBox(), rect = { x: b.left + r.x, y: b.top + r.y, w: r.w, h: r.h };
      discard(), await send({ type: "region-submit", session, target, rect, ...contextCrop ? { context: contextCrop } : {} });
    } catch {
      discard(), await send({ type: "region-problem", session, code: "crop_failed", message: "The selected region could not be prepared. Try a smaller area." }).catch(() => {
      });
    }
  }
}
function onPointerDown(e) {
  if (!snapshot || submitted || e.button !== 0 || e.target.closest("#bar")) return;
  e.preventDefault(), stage.setPointerCapture(e.pointerId);
  let box = document.createElement("div");
  box.className = "box", stage.appendChild(box);
  let b = displayedBox(), x0 = e.clientX - b.left, y0 = e.clientY - b.top;
  drag = { x0, y0, x1: x0, y1: y0, box, context: contextMode || e.shiftKey }, drag.context && box.classList.add("context"), placeBox(box, { x: drag.x0, y: drag.y0, w: 0, h: 0 });
}
function onPointerMove(e) {
  if (!drag) return;
  let b = displayedBox();
  drag.x1 = e.clientX - b.left, drag.y1 = e.clientY - b.top, placeBox(drag.box, dragRect(drag.x0, drag.y0, drag.x1, drag.y1));
}
function onPointerUp(e) {
  if (!drag) return;
  let b = displayedBox();
  drag.x1 = e.clientX - b.left, drag.y1 = e.clientY - b.top, endDrag();
}
function endDrag() {
  if (!drag) return;
  let d = drag;
  drag = null, finishDrag(dragRect(d.x0, d.y0, d.x1, d.y1), d.context, d.box);
}
async function main() {
  addEventListener("keydown", (e) => {
    e.key === "Escape" ? (e.preventDefault(), cancel()) : (e.key === "c" || e.key === "C") && snapshot && !submitted && setContextMode(!contextMode);
  }), cancelBtn.addEventListener("click", cancel), ctxBtn.addEventListener("click", () => setContextMode(!contextMode)), stage.addEventListener("pointerdown", onPointerDown), stage.addEventListener("pointermove", onPointerMove), stage.addEventListener("pointerup", onPointerUp), stage.addEventListener("lostpointercapture", endDrag), stage.addEventListener("pointercancel", () => {
    drag?.box.remove(), drag = null;
  }), addEventListener("resize", () => {
    if (contextRect) {
      let box = document.querySelector(".box.context");
      box && placeBox(box, contextRect);
    }
  }), await waitForStableViewport();
  let reply = await send({ type: "overlay-ready", session }).catch(() => null);
  if (!reply?.ok) {
    submitted = !0, say(reply?.message ?? "Could not capture this tab. Press Esc to close."), bar.classList.add("error"), bar.hidden = !1, ctxBtn.hidden = !0, setTimeout(() => send({ type: "region-cancel", session }).catch(() => {
    }), 4e3);
    return;
  }
  let img = new Image();
  img.src = reply.dataUrl, await img.decode(), snapshot = img, canvas.width = img.naturalWidth, canvas.height = img.naturalHeight, canvas.getContext("2d").drawImage(img, 0, 0), img.src = "";
  let dpr = innerHeight > 0 ? canvas.height / innerHeight : devicePixelRatio || 1;
  canvas.style.width = `${canvas.width / dpr}px`, canvas.style.height = `${canvas.height / dpr}px`, stage.classList.add("frozen"), bar.hidden = !1, setContextMode(!1), stage.focus();
}
main();
