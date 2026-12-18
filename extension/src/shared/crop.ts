// Pure geometry for region selection. The overlay displays the frozen
// snapshot in a box; selections are made in that box's CSS pixels and mapped
// to snapshot pixels here, so zoom, device pixel ratio, scroll and resizes
// all reduce to one ratio between the displayed box and the bitmap.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Size {
  w: number;
  h: number;
}

/** Rectangle spanned by a drag from (x0,y0) to (x1,y1), any direction. */
export function dragRect(x0: number, y0: number, x1: number, y1: number): Rect {
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

/** Clamp a rect to [0,0,size]. */
export function clampRect(r: Rect, size: Size): Rect {
  const x0 = Math.max(0, Math.min(size.w, r.x));
  const y0 = Math.max(0, Math.min(size.h, r.y));
  const x1 = Math.max(0, Math.min(size.w, r.x + r.w));
  const y1 = Math.max(0, Math.min(size.h, r.y + r.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Map a selection made on the displayed snapshot (CSS px relative to the
 * displayed box) to integer bitmap pixels. Edges are rounded outward so the
 * crop always contains everything the user boxed.
 */
export function toBitmapRect(sel: Rect, displayed: Size, bitmap: Size): Rect {
  const sx = bitmap.w / displayed.w;
  const sy = bitmap.h / displayed.h;
  const c = clampRect(sel, displayed);
  const x0 = Math.max(0, Math.floor(c.x * sx));
  const y0 = Math.max(0, Math.floor(c.y * sy));
  const x1 = Math.min(bitmap.w, Math.ceil((c.x + c.w) * sx));
  const y1 = Math.min(bitmap.h, Math.ceil((c.y + c.h) * sy));
  return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
}

/** Output size that fits within maxSide and maxPixels, never upscaling. */
export function fitWithin(src: Size, maxSide: number, maxPixels: number): Size {
  let scale = Math.min(1, maxSide / src.w, maxSide / src.h);
  if (src.w * src.h * scale * scale > maxPixels) scale = Math.sqrt(maxPixels / (src.w * src.h));
  return { w: Math.max(1, Math.floor(src.w * scale)), h: Math.max(1, Math.floor(src.h * scale)) };
}

/** True when the drag is too small to be an intentional region. */
export function isTooSmall(r: Rect, min = 6): boolean {
  return r.w < min || r.h < min;
}

/**
 * Detects an unusable captured frame (protected video renders as solid
 * black). `rgba` is raw pixel data. Returns true when the pixels are nearly
 * uniform and dark.
 */
export function looksBlank(rgba: Uint8ClampedArray, step = 4): boolean {
  let n = 0;
  let sum = 0;
  let sumSq = 0;
  for (let i = 0; i < rgba.length; i += 4 * step) {
    const l = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    sum += l;
    sumSq += l * l;
    n++;
  }
  if (n === 0) return true;
  const mean = sum / n;
  const variance = sumSq / n - mean * mean;
  return mean < 12 && variance < 9;
}
