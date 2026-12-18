// Encode a canvas as a crop the backend accepts: PNG when it fits, otherwise
// JPEG at decreasing quality.

import { LIMITS, type ImageCrop } from './protocol';

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result).split(',')[1] ?? '');
    fr.onerror = () => reject(fr.error);
    fr.readAsDataURL(blob);
  });
}

export async function encodeCanvas(c: HTMLCanvasElement): Promise<ImageCrop> {
  const blobOf = (type: string, q?: number) => new Promise<Blob | null>((res) => c.toBlob(res, type, q));
  let blob = await blobOf('image/png');
  let mime: ImageCrop['mime'] = 'image/png';
  if (!blob || blob.size > LIMITS.imageBytes * 0.8) {
    for (const q of [0.9, 0.8, 0.65]) {
      blob = await blobOf('image/jpeg', q);
      mime = 'image/jpeg';
      if (blob && blob.size <= LIMITS.imageBytes * 0.95) break;
    }
  }
  if (!blob || blob.size > LIMITS.imageBytes) throw new Error('image too large');
  return { mime, data: await toBase64(blob), width: c.width, height: c.height };
}
