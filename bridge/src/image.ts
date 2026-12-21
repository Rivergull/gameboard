import { imageSize } from 'image-size';
import type { Asset } from '@gameboard/shared';

export const MAX_IMAGE = 32 * 1024 * 1024;

/** Identify an image by content, never by name, so nothing but images can enter the asset folder. */
export function sniff(b: Buffer): Asset['ext'] | null {
  if (b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return 'png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.toString('latin1', 0, 4) === 'GIF8') return 'gif';
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  const head = b.toString('utf8', 0, 4096).replace(/^\uFEFF/, '').replace(/<\?xml[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>]*>/gi, '').trimStart();
  return /^<svg[\s>]/i.test(head) ? 'svg' : null;
}

export function readImage(b: Buffer): { ext: Asset['ext']; w: number; h: number } {
  const ext = sniff(b);
  if (!ext) throw new Error('Not a supported image. Use PNG, WebP, JPG, GIF or SVG.');
  if (b.length > MAX_IMAGE) throw new Error('Image is larger than 32 MB.');
  try {
    const d = imageSize(b);
    // EXIF orientations 5-8 are rotated a quarter turn when displayed.
    const turned = (d.orientation ?? 1) >= 5;
    if (d.width && d.height) return turned ? { ext, w: d.height, h: d.width } : { ext, w: d.width, h: d.height };
  } catch (e) { if (ext !== 'svg') throw new Error(`Could not read image size: ${(e as Error).message}`); }
  return { ext, w: 300, h: 300 };
}
