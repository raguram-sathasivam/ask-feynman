import { describe, expect, it } from 'vitest';
import { clampRect, dragRect, fitWithin, isTooSmall, looksBlank, toBitmapRect } from '../src/shared/crop';

describe('crop geometry', () => {
  it('normalizes drags in any direction', () => {
    expect(dragRect(50, 40, 10, 5)).toEqual({ x: 10, y: 5, w: 40, h: 35 });
  });

  it('maps CSS px to bitmap px at device pixel ratio 2', () => {
    // 800x600 CSS viewport captured at 2x -> 1600x1200 bitmap
    const r = toBitmapRect({ x: 100, y: 50, w: 200, h: 100 }, { w: 800, h: 600 }, { w: 1600, h: 1200 });
    expect(r).toEqual({ x: 200, y: 100, w: 400, h: 200 });
  });

  it('handles browser zoom (non-integer ratios) by rounding outward', () => {
    // 125% zoom on a 1x display: 1000 CSS px displayed, 1250 bitmap px
    const r = toBitmapRect({ x: 10.3, y: 10.3, w: 20.2, h: 20.2 }, { w: 1000, h: 800 }, { w: 1250, h: 1000 });
    expect(r.x).toBe(12);
    expect(r.y).toBe(12);
    expect(r.x + r.w).toBe(Math.ceil(30.5 * 1.25));
  });

  it('clamps selections that leave the snapshot', () => {
    expect(clampRect({ x: -20, y: 590, w: 100, h: 50 }, { w: 800, h: 600 })).toEqual({ x: 0, y: 590, w: 80, h: 10 });
    const r = toBitmapRect({ x: 700, y: 500, w: 500, h: 500 }, { w: 800, h: 600 }, { w: 1600, h: 1200 });
    expect(r).toEqual({ x: 1400, y: 1000, w: 200, h: 200 });
  });

  it('fits within side and pixel limits without upscaling', () => {
    expect(fitWithin({ w: 300, h: 200 }, 1600, 2_400_000)).toEqual({ w: 300, h: 200 });
    expect(fitWithin({ w: 3200, h: 800 }, 1600, 2_400_000)).toEqual({ w: 1600, h: 400 });
    const big = fitWithin({ w: 1600, h: 1600 }, 1600, 2_400_000);
    expect(big.w * big.h).toBeLessThanOrEqual(2_400_000);
  });

  it('treats tiny drags as clicks', () => {
    expect(isTooSmall({ x: 0, y: 0, w: 3, h: 40 })).toBe(true);
    expect(isTooSmall({ x: 0, y: 0, w: 30, h: 40 })).toBe(false);
  });

  it('detects blank protected-video frames', () => {
    const black = new Uint8ClampedArray(4 * 100).fill(0);
    expect(looksBlank(black)).toBe(true);
    const chart = new Uint8ClampedArray(4 * 100).map((_, i) => (i % 8 < 4 ? 255 : 20));
    expect(looksBlank(chart)).toBe(false);
  });
});
