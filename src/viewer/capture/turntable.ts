import type { Vector3 } from 'three';
import type { Viewer } from '../Viewer';
import { canEncodeMp4, createMp4Sink } from './mp4';
import { createGifSink } from './gif';
import type { ReelFormat, VideoSink } from './types';

/**
 * Present mode's Save turntable: one full turn of the camera about the
 * subject's vertical axis, from the view as it stands, at the turntable's
 * own speed (so 36°/s is a ten-second clip), rendered offline frame by
 * frame - never grabbed from the live loop. Each frame sets the camera's
 * angle from one mark (Viewer.placeCameraTurned), is drawn with the still
 * frame's smoothing finished (Viewer.drawStill, at TURNTABLE_SAMPLES) and
 * goes straight to the encoder, which keeps only encoded bytes: the MP4
 * encoder streams frames through WebCodecs with backpressure, and each GIF
 * frame is quantised as it comes. The camera is put back exactly at the
 * end, finished or cancelled, and the live loop resumes.
 */

/** Frames a second to start from: smooth for MP4, half that for a GIF's size. The person can choose another (CLIP_FPS). */
export const TURNTABLE_FPS: Record<ReelFormat, number> = { mp4: 30, gif: 15 };
/** The frame rates offered. */
export const CLIP_FPS: readonly number[] = [12, 15, 24, 25, 30, 60];
/** A GIF's frame delay is whole hundredths of a second and browsers draw anything under 20 ms at 100 ms or 50 ms, so it stops at 30. */
export const GIF_MAX_FPS = 30;
/** The frame rates a format offers. */
export function fpsChoices(format: ReelFormat): number[] {
  return CLIP_FPS.filter((f) => format !== 'gif' || f <= GIF_MAX_FPS);
}
/** The clip's size: the window at 1x or 2x, or 1920 on the long side (MP4 only). */
export type ClipSize = '1x' | '2x' | 'long1920';
export const CLIP_SIZES: ReadonlyArray<readonly [ClipSize, string]> = [
  ['1x', 'Window, 1x'],
  ['2x', 'Window, 2x'],
  ['long1920', '1920 long side'],
];
export function isClipSize(v: unknown): v is ClipSize {
  return CLIP_SIZES.some(([k]) => k === v);
}
/** The clip's long side at most, in pixels. */
export const TURNTABLE_LONG_SIDE: Record<ReelFormat, number> = { mp4: 1920, gif: 1080 };
/**
 * Smoothing samples a frame. Eight costs well under half the still
 * image's sixteen, and in motion the difference does not show: measured
 * in the test harness (software WebGL), a 1920x1080 frame took 2.1 s at
 * eight and 4.8 s at sixteen.
 */
export const TURNTABLE_SAMPLES = 8;
/** H.264 first; a browser without it (Chromium's own builds) falls back to VP9 or AV1 in the MP4. */
export const MP4_CODECS = ['avc', 'vp9', 'av1'] as const;

export interface TurntablePlan {
  fps: number;
  /** Frames in the clip: one turn, the last a step short of where the first is. */
  frames: number;
  /** Its length, frames over fps. */
  seconds: number;
  /** Device pixels to the viewport's CSS pixel while it renders. */
  ratio: number;
  /** The clip's size in pixels (an even number of each, as the encoders want). */
  width: number;
  height: number;
}

/** What a clip will be, for a viewport, format, size, frame rate and speed. */
export function turntablePlan(
  view: { w: number; h: number },
  format: ReelFormat,
  size: ClipSize,
  fps: number,
  degPerSecond: number,
): TurntablePlan {
  const frames = Math.max(2, Math.round((360 / Math.max(1e-3, degPerSecond)) * fps));
  const long = Math.max(1, view.w, view.h);
  // A hair over the exact ratio, so the drawing buffer's floor lands on the whole pixel.
  const want = size === 'long1920' ? (1920 + 0.01) / long : size === '2x' ? 2 : 1;
  const ratio = Math.min(Math.max(1, want), (TURNTABLE_LONG_SIDE[format] + 0.01) / long);
  return { fps, frames, seconds: frames / fps, ratio, width: even(view.w * ratio), height: even(view.h * ratio) };
}

export interface TurntableClipOptions {
  format: ReelFormat;
  size: ClipSize;
  /** Frames a second. */
  fps: number;
  /** The turntable's speed: the clip turns at it. */
  degPerSecond: number;
  /** A point on the vertical axis it turns about. */
  centre: Vector3;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
}

/** Render and encode the clip; null when it was cancelled (the signal). */
export async function recordTurntable(viewer: Viewer, opts: TurntableClipOptions): Promise<Blob | null> {
  const plan = turntablePlan(viewer.viewportSize(), opts.format, opts.size, opts.fps, opts.degPerSecond);
  const mark = viewer.cameraMark();
  const buffer = viewer.beginStills(plan.ratio);
  let sink: VideoSink | null = null;
  let finished = false;
  try {
    const out = document.createElement('canvas');
    // H.264 wants even sides; drawStill crops the odd pixel about the centre.
    out.width = even(buffer.width);
    out.height = even(buffer.height);
    const ctx = out.getContext('2d', { willReadFrequently: opts.format === 'gif' });
    if (!ctx) throw new Error('2D context unavailable for capture.');
    sink = opts.format === 'mp4' ? await createMp4Sink(out, plan.fps, [...MP4_CODECS]) : createGifSink(out, plan.fps);
    const step = 360 / plan.frames;
    for (let n = 0; n < plan.frames; n++) {
      if (opts.signal?.aborted) return null;
      viewer.placeCameraTurned(mark, opts.centre, n * step);
      await viewer.drawStill(ctx, TURNTABLE_SAMPLES);
      await sink.addFrame(n);
      opts.onProgress?.(n + 1, plan.frames);
      // The progress bar paints, and a Cancel press is heard.
      await new Promise((resolve) => setTimeout(resolve));
    }
    if (opts.signal?.aborted) return null;
    const blob = await sink.finalize();
    finished = true;
    return blob;
  } finally {
    if (!finished) await sink?.cancel?.().catch(() => {});
    viewer.placeCameraTurned(mark, opts.centre, 0);
    viewer.endStills();
  }
}

/** The largest even integer ≤ n, at least 2. */
function even(n: number): number {
  const v = Math.max(2, Math.floor(n));
  return v - (v % 2);
}

/** Whether this browser can encode an MP4 clip of this size (H.264 first, then VP9 or AV1, as recordTurntable does). */
export function canEncodeClip(width: number, height: number): Promise<boolean> {
  return canEncodeMp4(width, height, [...MP4_CODECS]);
}
