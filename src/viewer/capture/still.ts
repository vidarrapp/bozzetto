import type { Viewer } from '../Viewer';

/**
 * Save image's resolution: twice the window, or twice the device's pixel
 * ratio, held to this many pixels on the long side - a drawing buffer and
 * the still frame's sum past it would cost an iPad more memory than it has.
 */
export const STILL_MAX_SIDE = 4096;

/** Device pixels to a CSS pixel for Save image: twice the window's, within STILL_MAX_SIDE. */
export function stillRatio(viewer: Viewer): number {
  const { w, h } = viewer.viewportSize();
  return Math.min(Math.max(1, window.devicePixelRatio || 1) * 2, STILL_MAX_SIDE / Math.max(1, w, h));
}

/** Save image's size choices (Present's Render tab): the window at 1x, the window at 2x (the default), or a long side. */
export type ImageSize = 'window' | 'window2' | 'long1920' | 'long3840';
export const IMAGE_SIZES: ReadonlyArray<readonly [ImageSize, string]> = [
  ['window', 'Window'],
  ['window2', 'Window, 2x'],
  ['long1920', '1920 long side'],
  ['long3840', '3840 long side'],
];
export const IMAGE_SIZE_DEFAULT: ImageSize = 'window2';
export function isImageSize(v: unknown): v is ImageSize {
  return IMAGE_SIZES.some(([k]) => k === v);
}

/**
 * Device pixels to a CSS pixel for an image size, for a window of `view` CSS pixels. 'window' is one to one,
 * 'window2' is Save image's long-standing twice the device ratio (held to STILL_MAX_SIDE), and a long side is
 * exact: the window's shape at that many pixels long (a hair over, so the buffer's floor lands on it).
 */
export function imageRatioFor(size: ImageSize, view: { w: number; h: number }, devicePixelRatio: number): number {
  const long = Math.max(1, view.w, view.h);
  if (size === 'window') return 1;
  if (size === 'window2') return Math.min(Math.max(1, devicePixelRatio || 1) * 2, STILL_MAX_SIDE / long);
  return ((size === 'long1920' ? 1920 : 3840) + 0.01) / long;
}

/** The pixels an image size gives, as the drawing buffer is cut. */
export function imagePixels(size: ImageSize, view: { w: number; h: number }, devicePixelRatio: number): { w: number; h: number } {
  const r = imageRatioFor(size, view, devicePixelRatio);
  return { w: Math.floor(view.w * r), h: Math.floor(view.h * r) };
}

/** A title as a file name: what a file system refuses goes, and an empty one is `fallback`. */
export function imageName(title: string, fallback = 'Sculpt'): string {
  const base = title
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100)
    .replace(/^[.-]+|[.-]+$/g, '');
  return base || fallback;
}
