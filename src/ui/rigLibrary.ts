import { deviceStore } from './deviceStorage';
import { isHexColor } from '../viewer/color';
import { SPOT_IDS, SPOT_LIMITS, type LightId, type Point3, type RigLight, type RigSpot, type RigValues, type SpotId } from '../viewer/Lighting';

/**
 * The rig library: lights kept under a name, on this device (deviceStore, so
 * they follow the storage choice), and passed on as small `.bozzrig` files.
 *
 * A rig is the lights and the ambient and nothing else. The file lists its
 * lights, each with a type: the key, the fill and the rim are directional,
 * and up to two more are spot lights (type "spot", Spot 1 and Spot 2, with
 * a position and an aim in centimetres from the subject's floor centre, a
 * cone angle and a penumbra). A file without spots reads as it always did. Everything
 * read from a file is checked, each number held to the Lighting tab's slider
 * limits; a file that is not a rig, or has a value that is no number or no
 * colour, is refused with a plain sentence, never half applied.
 */

export interface SavedRig {
  id: string;
  name: string;
  rig: RigValues;
}

/** The limits of the Lighting tab's sliders, which a typed or imported value is held to. */
export const RIG_LIMITS = {
  intensity: [0, 5],
  azimuth: [-180, 180],
  elevation: [-20, 90],
  softness: [0, 16],
  ambient: [0, 2],
} as const;

export const RIG_EXT = '.bozzrig';
const FORMAT = 'bozzrig';
const VERSION = 1;
const KEY = 'bz.rigs';
const MAX_RIGS = 100;
const MAX_FILE_BYTES = 64 * 1024;
const MAX_NAME = 60;
const IDS: LightId[] = ['key', 'fill', 'rim'];

const clamp = (v: number, [lo, hi]: readonly [number, number]): number => Math.min(hi, Math.max(lo, v));

/** The name as kept: one line, trimmed, not too long. */
export function cleanRigName(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, MAX_NAME);
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };
const bad = (error: string): { ok: false; error: string } => ({ ok: false, error });

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** One light from a file: every field present and what it says it is, or why not. */
function readLight(raw: unknown): Parsed<RigLight | null> {
  if (!raw || typeof raw !== 'object') return bad('A light in this file is not a light.');
  const o = raw as Record<string, unknown>;
  // A kind this version does not know is left out, not an error: a later rig may carry more.
  if (o.type !== 'directional') return { ok: true, value: null };
  if (typeof o.id !== 'string' || !IDS.includes(o.id as LightId)) return bad('A light in this file has a name this version does not know.');
  if (typeof o.enabled !== 'boolean' || typeof o.castShadow !== 'boolean') return bad('A light in this file has a switch that is not on or off.');
  if (!num(o.intensity) || !num(o.azimuth) || !num(o.elevation) || !num(o.softness)) return bad('A light in this file has a value that is not a number.');
  if (!isHexColor(o.color)) return bad('A light in this file has a colour that is not a colour.');
  return {
    ok: true,
    value: {
      type: 'directional',
      id: o.id as LightId,
      enabled: o.enabled,
      intensity: clamp(o.intensity, RIG_LIMITS.intensity),
      color: o.color.toLowerCase(),
      azimuth: clamp(o.azimuth, RIG_LIMITS.azimuth),
      elevation: clamp(o.elevation, RIG_LIMITS.elevation),
      castShadow: o.castShadow,
      softness: clamp(o.softness, RIG_LIMITS.softness),
    },
  };
}

const NO_LIGHT = (id: LightId): RigLight => ({
  type: 'directional',
  id,
  enabled: false,
  intensity: 1,
  color: '#ffffff',
  azimuth: id === 'key' ? 35 : id === 'fill' ? -55 : 160,
  elevation: id === 'key' ? 38 : id === 'fill' ? 12 : 50,
  castShadow: false,
  softness: 5,
});

const isPoint = (v: unknown): v is Point3 => Array.isArray(v) && v.length === 3 && v.every(num);
const holdPoint = (p: Point3): Point3 => [clamp(p[0], SPOT_LIMITS.coordinate), clamp(p[1], SPOT_LIMITS.coordinate), clamp(p[2], SPOT_LIMITS.coordinate)];

/** One spot light from a file, every field present and what it says it is, or why not. */
function readSpot(o: Record<string, unknown>): Parsed<RigSpot> {
  if (typeof o.id !== 'string' || !SPOT_IDS.includes(o.id as SpotId)) return bad('A spot light in this file has a name this version does not know.');
  if (typeof o.enabled !== 'boolean' || typeof o.castShadow !== 'boolean') return bad('A light in this file has a switch that is not on or off.');
  if (!num(o.intensity) || !num(o.angle) || !num(o.penumbra) || !num(o.softness)) return bad('A light in this file has a value that is not a number.');
  if (!isPoint(o.position) || !(o.aim === null || isPoint(o.aim))) return bad('A spot light in this file has a place that is not a point.');
  if (!isHexColor(o.color)) return bad('A light in this file has a colour that is not a colour.');
  return {
    ok: true,
    value: {
      type: 'spot',
      id: o.id as SpotId,
      enabled: o.enabled,
      intensity: clamp(o.intensity, SPOT_LIMITS.intensity),
      color: o.color.toLowerCase(),
      position: holdPoint(o.position),
      aim: o.aim === null ? null : holdPoint(o.aim as Point3),
      angle: clamp(o.angle, SPOT_LIMITS.angle),
      penumbra: clamp(o.penumbra, SPOT_LIMITS.penumbra),
      castShadow: o.castShadow,
      softness: clamp(o.softness, SPOT_LIMITS.softness),
    },
  };
}

/** The lights and the ambient out of parsed JSON (a file's, or what the store holds). */
export function readRig(raw: unknown): Parsed<RigValues> {
  if (!raw || typeof raw !== 'object') return bad('This file is not a rig.');
  const o = raw as Record<string, unknown>;
  if (!Array.isArray(o.lights) || o.lights.length === 0 || o.lights.length > 32) return bad('This rig has no lights.');
  if (Array.isArray(o.spots) && o.spots.length > 8) return bad('This rig has too many lights.');
  const found = new Map<LightId, RigLight>();
  const spots = new Map<SpotId, RigSpot>();
  // A file lists its spots with the other lights; a rig kept on this device holds them under `spots`.
  const listed = [...o.lights, ...(Array.isArray(o.spots) ? o.spots : [])];
  for (const item of listed) {
    if (item && typeof item === 'object' && (item as Record<string, unknown>).type === 'spot') {
      const spot = readSpot(item as Record<string, unknown>);
      if (!spot.ok) return spot;
      if (spots.has(spot.value.id)) return bad('This rig names a light twice.');
      spots.set(spot.value.id, spot.value);
      continue;
    }
    const light = readLight(item);
    if (!light.ok) return light;
    if (!light.value) continue;
    if (found.has(light.value.id)) return bad('This rig names a light twice.');
    found.set(light.value.id, light.value);
  }
  if (found.size === 0 && spots.size === 0) return bad('This rig has no lights this version can use.');
  let ambient = { intensity: 0.35, sky: '#c4d4ff', ground: '#4a3b2f' };
  if (o.ambient !== undefined) {
    const a = o.ambient as Record<string, unknown> | null;
    if (!a || typeof a !== 'object' || !num(a.intensity) || !isHexColor(a.sky) || !isHexColor(a.ground)) {
      return bad('The ambient light in this rig is not valid.');
    }
    ambient = { intensity: clamp(a.intensity, RIG_LIMITS.ambient), sky: a.sky.toLowerCase(), ground: a.ground.toLowerCase() };
  }
  // A light the rig does not name is off, so a rig with a key alone is a key alone.
  const spotList = SPOT_IDS.filter((id) => spots.has(id)).map((id) => spots.get(id)!);
  return { ok: true, value: { lights: IDS.map((id) => found.get(id) ?? NO_LIGHT(id)), ...(spotList.length ? { spots: spotList } : {}), ambient } };
}

/** The text of a `.bozzrig` file. */
export function rigFileText(name: string, rig: RigValues): string {
  return JSON.stringify({ format: FORMAT, version: VERSION, name: cleanRigName(name), lights: [...rig.lights, ...(rig.spots ?? [])], ambient: rig.ambient }, null, 2);
}

/** A file name for a rig: the name, kept to letters, digits and dashes. */
export function rigFileName(name: string): string {
  const base = cleanRigName(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `${base || 'rig'}${RIG_EXT}`;
}

/** Read a `.bozzrig` file's text: the rig and its name, or a plain sentence on what is wrong. */
export function parseRigFile(text: string, fallbackName = 'Imported rig'): Parsed<{ name: string; rig: RigValues }> {
  if (text.length > MAX_FILE_BYTES) return bad('This file is too big to be a rig.');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return bad('This file is not a rig. It cannot be read.');
  }
  if (!json || typeof json !== 'object' || (json as Record<string, unknown>).format !== FORMAT) return bad('This file is not a Bozzetto rig.');
  const version = (json as Record<string, unknown>).version;
  if (!num(version) || version < 1 || version > VERSION) return bad('This rig was made by a newer version of Bozzetto.');
  const rig = readRig(json);
  if (!rig.ok) return rig;
  const named = (json as Record<string, unknown>).name;
  const name = cleanRigName(typeof named === 'string' ? named : '') || cleanRigName(fallbackName) || 'Imported rig';
  return { ok: true, value: { name, rig: rig.value } };
}

// --- the list on this device -------------------------------------------------

/** Tells the Lighting tabs that My rigs changed (another tab's list, or this one's). */
export const RIGS_CHANGED_EVENT = 'bozzetto:rigs-changed';

/** My rigs, in the order they were made. A store that cannot be read or holds rubbish is an empty list. */
export function myRigs(): SavedRig[] {
  let list: unknown = [];
  try {
    list = JSON.parse(deviceStore.get(KEY) ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: SavedRig[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const rig = readRig(o.rig);
    const name = typeof o.name === 'string' ? cleanRigName(o.name) : '';
    if (!rig.ok || !name || typeof o.id !== 'string') continue;
    out.push({ id: o.id, name, rig: rig.value });
  }
  return out.slice(0, MAX_RIGS);
}

// --- the thumbnails of my rigs ------------------------------------------------

const THUMB_KEY = 'bz.rigthumbs';
const THUMB_PREFIX = 'data:image/png;base64,';
const MAX_THUMB_CHARS = 60_000;

/** The pictures kept for my rigs, by rig id: a lit ball under the rig, as PNG data URLs (about 5 KB each). */
function readThumbs(): Record<string, string> {
  try {
    const raw: unknown = JSON.parse(deviceStore.get(THUMB_KEY) ?? '{}');
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    const out: Record<string, string> = {};
    for (const [id, url] of Object.entries(raw)) {
      if (typeof url === 'string' && url.startsWith(THUMB_PREFIX) && url.length <= MAX_THUMB_CHARS) out[id] = url;
    }
    return out;
  } catch {
    return {};
  }
}

function writeThumbs(all: Record<string, string>): boolean {
  try {
    deviceStore.set(THUMB_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}

/** The picture kept with a saved rig, or null when it has none yet. */
export function rigThumb(id: string): string | null {
  return readThumbs()[id] ?? null;
}

/** Keep a rig's picture with it (a rig that is not kept gets none). Tells the Lighting tabs. */
export function setRigThumb(id: string, url: string): boolean {
  if (!url.startsWith(THUMB_PREFIX) || url.length > MAX_THUMB_CHARS) return false;
  if (!myRigs().some((r) => r.id === id)) return false;
  const all = readThumbs();
  all[id] = url;
  if (!writeThumbs(all)) return false;
  window.dispatchEvent(new Event(RIGS_CHANGED_EVENT));
  return true;
}

/** A picture goes with its rig: when the rig is deleted, or replaced by a rig of other lights. */
function dropThumb(id: string): void {
  const all = readThumbs();
  if (!(id in all)) return;
  delete all[id];
  writeThumbs(all);
}

/** Write the list; false when this device is not keeping things (the choice) or the store refuses. */
function writeRigs(list: SavedRig[]): boolean {
  try {
    deviceStore.set(KEY, JSON.stringify(list));
  } catch {
    return false;
  }
  window.dispatchEvent(new Event(RIGS_CHANGED_EVENT));
  return true;
}

const freshId = (): string => `r${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

/** The rig with this name (case aside), if there is one. */
export function rigNamed(name: string): SavedRig | undefined {
  const n = cleanRigName(name).toLowerCase();
  return myRigs().find((r) => r.name.toLowerCase() === n);
}

/** Keep a rig under a name, replacing the one of that name. Null when it could not be kept. */
export function saveRig(name: string, rig: RigValues): SavedRig | null {
  const clean = cleanRigName(name);
  if (!clean) return null;
  const list = myRigs();
  const same = list.find((r) => r.name.toLowerCase() === clean.toLowerCase());
  const entry: SavedRig = { id: same?.id ?? freshId(), name: clean, rig };
  // The lights are new: the old picture is of other lights.
  if (same) dropThumb(same.id);
  const next = same ? list.map((r) => (r === same ? entry : r)) : [...list, entry];
  if (next.length > MAX_RIGS) return null;
  return writeRigs(next) ? entry : null;
}

export function renameRig(id: string, name: string): boolean {
  const clean = cleanRigName(name);
  if (!clean) return false;
  const list = myRigs();
  if (!list.some((r) => r.id === id)) return false;
  return writeRigs(list.map((r) => (r.id === id ? { ...r, name: clean } : r)));
}

export function deleteRig(id: string): boolean {
  dropThumb(id);
  const list = myRigs();
  return writeRigs(list.filter((r) => r.id !== id));
}
