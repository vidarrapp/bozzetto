import { materialKey, pixelsToDataUrl, type PreviewMaterial } from '../viewer/MaterialPreview';
import type { Viewer } from '../viewer/Viewer';

/**
 * The lit sphere pictures of scene materials, kept by the values they were drawn from. The Asset library's
 * tiles ask here; the Material panel draws its own, larger picture straight from the previewer.
 *
 * What it holds: at most MAX_PICTURES small PNG data URLs (a ball at TILE_SIZE is about 10 to 20 KB as
 * text), least recently used out first, so a scene of any number of materials keeps a bounded amount. A
 * picture stays until its values change (its key is the values), not until the library closes, so opening
 * the library again shows them at once.
 */

/** The size a library tile's picture is drawn at (the tile shows it at 48 px: sharp on a high density screen). */
export const TILE_SIZE = 128;
const MAX_PICTURES = 64;

const pictures = new Map<string, string>();

/** The picture of these values if one has been drawn, else null. */
export function cachedPicture(m: PreviewMaterial, size = TILE_SIZE): string | null {
  const key = materialKey(m, size);
  const hit = pictures.get(key);
  if (hit === undefined) return null;
  pictures.delete(key);
  pictures.set(key, hit);
  return hit;
}

/** Draw the picture of these values (waiting its turn: one per frame, none under a stroke), keep it and give it. Null when it could not be drawn. */
export async function bakePicture(viewer: Viewer, m: PreviewMaterial, size = TILE_SIZE): Promise<string | null> {
  const key = materialKey(m, size);
  const hit = cachedPicture(m, size);
  if (hit) return hit;
  const pixels = await viewer.preview.request(`tile:${key}`, { kind: 'material', material: m, size });
  if (!pixels) return null;
  const url = pixelsToDataUrl(pixels);
  if (!url) return null;
  pictures.set(key, url);
  while (pictures.size > MAX_PICTURES) pictures.delete(pictures.keys().next().value as string);
  return url;
}

/** How many pictures are kept (the tests read it). */
export function pictureCount(): number {
  return pictures.size;
}
