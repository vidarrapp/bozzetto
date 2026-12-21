/**
 * The .bozz scene container, as both sides read it: the app, which packs
 * and opens scenes (src/sculpt/bridge/SceneFile.ts), and the server, which
 * holds an upload's first part to it before R2 sees a byte
 * (functions/_shared/content.ts, docs/accounts.md §4). Layout before
 * compression, all little-endian:
 *
 *   u32 magic 'BOZ1' | u32 headerLen | header JSON | pad4 | blob region
 *
 * The header is the SavedScene with every typed array swapped for
 * {"__buf": n} against a buffers table of {t: 'f32'|'u32'|'u8', off, len}:
 * `len` counts elements (four bytes each for f32 and u32, one for u8), and
 * every array starts on a multiple of four. u8 arrives with the poly
 * groups (2026-10-31), for their per-group hidden flags.
 *
 * readLayout() and what it throws are SceneFile.ts's own, moved here
 * unchanged. checkHeader() is what validSavedScene (ScenePersist.ts) and
 * sanitize.ts ask of a scene that can be answered without its arrays'
 * contents, so the server can refuse a scene the app would refuse from
 * its header alone.
 *
 * This file is compiled by both tsconfig.json and tsconfig.functions.json,
 * so it may use nothing a browser or a Worker lacks: no DOM, no streams.
 */

export const MAGIC = 0x315a4f42; // "BOZ1"

/**
 * The most a scene file may unpack to. The largest scene Sculpt makes is
 * one object at the subdivision ceiling (SculptSession: 16M triangles at
 * the top level, about 8M vertices). Its top level is 84 bytes a vertex -
 * positions, normals, colours and materials, and three detail vectors, 12
 * bytes each - and the levels below add a third again: about 900 MB, a
 * size the autosave already declines to write (ScenePersist). 1 GiB is
 * above that and is reached by nothing legitimate; a file that claims more,
 * or inflates past it, is refused before it is held.
 */
export const MAX_SCENE_BYTES = 1024 * 1024 * 1024;

/** The header is the look, materials, settings and a few fields an object: kilobytes in practice. */
const MAX_HEADER_BYTES = 16 * 1024 * 1024;

/** How deep the header may nest. A scene's goes six levels down. */
export const MAX_DEPTH = 32;

/** A refusal of the file itself, as against the stream failing under it. */
export class SceneFileError extends Error {}

export const notAScene = (): SceneFileError => new SceneFileError('This file is not a Bozzetto scene');
const tooLarge = (): SceneFileError => new SceneFileError('This scene is too large to open');
export const damaged = (why: string): SceneFileError => new SceneFileError(`This scene file is damaged (${why})`);

/** Up to a multiple of four. Not `(n + 3) & ~3`, which is 32-bit and goes negative past 2^31. */
export const pad4 = (n: number): number => Math.ceil(n / 4) * 4;

export interface BufferEntry {
  t: 'f32' | 'u32' | 'u8';
  off: number;
  len: number;
}

/** Bytes an element of a buffer kind takes. */
export const elementBytes = (t: BufferEntry['t']): number => (t === 'u8' ? 1 : 4);

/** What a container's header says: the scene with its arrays as references, and where they are. */
export interface Layout {
  scene: unknown;
  buffers: BufferEntry[];
  /** Where the blob region starts. */
  blobBase: number;
  /** Where the file ends, header and every array included. */
  size: number;
}

/**
 * The layout from a container's first bytes - or, until the header is all
 * there, how many bytes it takes to say. Everything the header claims is
 * checked against everything else before a byte is set aside for it: its
 * own length, each array's place and size, and what they come to together.
 */
export function readLayout(head: Uint8Array): Layout | number {
  if (head.length < 8) return 8;
  const dv = new DataView(head.buffer, head.byteOffset, 8);
  // The magic alone settles most files that are not scenes, early.
  if (dv.getUint32(0, true) !== MAGIC) throw notAScene();
  const headerLen = dv.getUint32(4, true);
  if (headerLen === 0 || headerLen > MAX_HEADER_BYTES) throw notAScene();
  if (head.length < 8 + headerLen) return 8 + headerLen;
  let parsed: { scene?: unknown; buffers?: unknown } | null;
  try {
    parsed = JSON.parse(new TextDecoder().decode(head.subarray(8, 8 + headerLen))) as typeof parsed;
  } catch {
    throw notAScene();
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.buffers)) throw notAScene();
  const buffers = parsed.buffers as BufferEntry[];
  let end = 0;
  let declared = 0;
  for (const e of buffers) {
    if (
      !e ||
      (e.t !== 'f32' && e.t !== 'u32' && e.t !== 'u8') ||
      !Number.isSafeInteger(e.off) ||
      !Number.isSafeInteger(e.len) ||
      e.off < 0 ||
      e.len < 0
    ) {
      throw damaged('a bad buffer entry');
    }
    end = Math.max(end, e.off + e.len * elementBytes(e.t));
    declared += e.len * elementBytes(e.t);
  }
  const blobBase = 8 + pad4(headerLen);
  const size = blobBase + pad4(end);
  if (size > MAX_SCENE_BYTES) throw tooLarge();
  // Each array comes out as a copy, so the copies together may be no
  // bigger than the region they come out of. Otherwise a few kilobytes of
  // header could point a thousand entries at one region and ask for a
  // thousand copies of it.
  if (declared > size - blobBase) throw damaged('arrays that overlap');
  return { scene: parsed.scene, buffers, blobBase, size };
}

// --- the header, held to what the app will open -----------------------------------

/** Long enough for any name a person types, as sanitize.ts cuts one (its MAX_NAME). */
export const MAX_NAME = 200;
/** More materials than anyone makes, as sanitize.ts keeps (its MAX_MATERIALS). */
export const MAX_MATERIALS = 1024;

/**
 * The ceilings of the record an OBJ import keeps of the file's numbering
 * (SavedMesh.source, src/sculpt/bridge/objSource.ts), which sanitize.ts
 * holds a scene to as well: as many file vertices as the largest level
 * Sculpt makes has, four corners a face for four times that, and the vt
 * and naming lines of a file a browser could have read.
 */
export const MAX_SOURCE_VERTICES = 8_000_000;
export const MAX_SOURCE_CORNERS = 4 * MAX_SOURCE_VERTICES;
export const MAX_SOURCE_TEXT_BYTES = 256 * 1024 * 1024;
export const MAX_SOURCE_LINES = 1_000_000;

/**
 * The most poly groups an object may have (SavedMesh.groups): more than a
 * split by angle or by UV islands makes of any model worth grouping, and
 * few enough that their names stay a small part of the header.
 */
export const MAX_GROUPS = 4096;
/** The most cameras a scene keeps, and the longest lens one may have, in millimetres (src/sculpt/bridge/cameras.ts holds the app to the same). */
export const MAX_CAMERAS = 64;
const MAX_LENS = 10000;
/**
 * The poly groups record's version (SavedMesh.groups.v): 2 since
 * 2026-11-01, one group a face of level 0. Version 1 (2026-10-31), one a
 * face of the top level, is still read.
 */
export const GROUPS_V = 2;
export const GROUPS_V1 = 1;
/**
 * A group's colour in the poly groups record (SavedMesh.groups.colors,
 * 2026-11-01, optional): one u32 a group, 0xRRGGBB (sRGB, as the colour
 * picker gives it), or this value for the group's default hue. An older
 * build leaves the field behind; the record stays at version 2.
 */
export const GROUP_COLOR_DEFAULT = 0xffffffff;
/** Whether a stored group colour is one: a 24-bit 0xRRGGBB or the default. */
export const isGroupColor = (c: number): boolean => c === GROUP_COLOR_DEFAULT || (c >= 0 && c <= 0xffffff);
type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Whether the scene a layout describes is one the app would open, as far
 * as its header can say: what validSavedScene and sanitize.ts check that
 * needs no array's contents, and what revive() refuses on its walk. Throws
 * a SceneFileError naming the first thing wrong:
 *
 * - every value at most MAX_DEPTH deep, and no field called `__proto__`;
 * - every array reference an integer naming an entry of the table, and no
 *   entry named twice;
 * - a version the app reads (3, 4 or 5), zero or more objects, and a selected
 *   object among them (0 when there are no objects);
 * - an armature (`armature`), where the scene has one: version 1, a pose
 *   state of version 1 with a preset name, optional name up to MAX_NAME
 *   characters, optional units ('cm' or 'm'), symmetry, figured flag and
 *   mannequin display settings;
 * - per object: its faces a u32 array of four a face, at least one level
 *   and a selected level among them, a matrix of 16; per level: at least
 *   one vertex, positions, colours and materials f32 arrays of three a
 *   vertex, and normals and the three detail vectors the same or null;
 * - an OBJ numbering record (`source`), where an object has one: version
 *   1, a file vertex count within MAX_SOURCE_VERTICES and a u32 map of
 *   that many, level 0 as imported the size of the object's, loose positions an f32 array of three a vertex, face sizes
 *   and corners u32 arrays (at least three corners a face, at most
 *   MAX_SOURCE_CORNERS), texture corners null or as many as the corners,
 *   text that is there when its byte count says so, kept-line places null
 *   or at most MAX_SOURCE_LINES, and a transform of 16 numbers;
 * - poly groups (`groups`), where an object has them: version 2 with one
 *   u32 a face of level 0 (`nbBaseFaces`), or version 1 with one a face
 *   of its top level (the base faces times four a level above the
 *   first), one to MAX_GROUPS names of at most MAX_NAME characters,
 *   hidden flags, where there are any, a u8 array of one a name, and
 *   colours, where there are any, a u32 array of one a name. That every
 *   face names a group there is, and every colour is 0xRRGGBB or
 *   GROUP_COLOR_DEFAULT, is the app's to check;
 * - names of at most MAX_NAME characters, at most MAX_MATERIALS materials;
 * - a units marker, where there is one, that is 'cm' or 'm'
 *   (src/viewer/units.ts): the scales the app reads a scene on, an 'm'
 *   one converted to centimetres as it opens;
 * - at most MAX_SCENE_BYTES unpacked, as readLayout already holds it to.
 *
 * What it cannot see - a face naming a vertex past the last, a matrix that
 * is not finite - the app checks or mends when it opens the file.
 */
export function checkHeader(layout: Layout): void {
  const { buffers } = layout;
  if (layout.size > MAX_SCENE_BYTES) throw tooLarge();
  const used = new Set<number>();
  // revive()'s walk, without the copies: what it would refuse, refused.
  const walk = (v: unknown, depth: number): void => {
    if (depth > MAX_DEPTH) throw damaged('it nests too deeply');
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    if (!v || typeof v !== 'object') return;
    const ref = (v as { __buf?: unknown }).__buf;
    if (ref !== undefined) {
      if (typeof ref !== 'number' || !Number.isInteger(ref)) throw damaged('a bad array reference');
      if (!buffers[ref]) throw damaged('a missing array');
      if (used.has(ref)) throw damaged('an array used twice');
      used.add(ref);
      return;
    }
    for (const [k, val] of Object.entries(v)) {
      if (k === '__proto__') throw damaged('a field called __proto__');
      walk(val, depth + 1);
    }
  };
  walk(layout.scene, 0);

  /** The table entry a field refers to, or null when it is not a reference. */
  const entry = (v: unknown): BufferEntry | null => {
    const ref = isRec(v) ? v.__buf : undefined;
    return typeof ref === 'number' ? (buffers[ref] ?? null) : null;
  };
  /** An array of `kind` and `len` numbers, where the walk has already checked the reference itself. */
  const array = (v: unknown, kind: BufferEntry['t'], len: number): boolean => {
    const e = entry(v);
    return !!e && e.t === kind && e.len === len;
  };
  /** Whole numbers from `min` to `max`. */
  const count = (v: unknown, min: number, max: number): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max;
  /**
   * The record an OBJ import keeps (SavedMesh.source), as far as its header
   * says: what objSource.ts's sanitizeSource asks of it without reading an
   * array. The arrays' contents (indices within counts, the text's lines)
   * are the app's to check when it opens the file.
   */
  const checkSource = (src: unknown, object: string, nbLevel0: number): void => {
    const bad = (what: string): never => {
      throw damaged(`${object} has a bad OBJ numbering record (${what})`);
    };
    if (!isRec(src) || src.v !== 1) bad('a version this app does not read');
    const r = src as Rec;
    const nbFile = r.nbFileVertices;
    if (!count(nbFile, 1, MAX_SOURCE_VERTICES)) bad('its vertex count');
    if (!array(r.toEngine, 'u32', nbFile as number)) bad('its vertex map');
    if (!array(r.base, 'f32', nbLevel0 * 3)) bad('its level 0');
    const loose = entry(r.loose);
    if (!loose || loose.t !== 'f32' || loose.len % 3 !== 0 || loose.len > (nbFile as number) * 3) bad('its loose vertices');
    const sizes = entry(r.faceSizes);
    if (!sizes || sizes.t !== 'u32' || sizes.len < 1) bad('its face sizes');
    const corners = entry(r.faceVerts);
    if (!corners || corners.t !== 'u32' || corners.len < sizes!.len * 3 || corners.len > MAX_SOURCE_CORNERS) bad('its faces');
    if (r.faceUVs !== null && !array(r.faceUVs, 'u32', corners!.len)) bad('its texture corners');
    if (!count(r.nbUVs, 0, MAX_SOURCE_LINES)) bad('its texture coordinate count');
    if (!count(r.textBytes, 0, MAX_SOURCE_TEXT_BYTES)) bad('its text size');
    const textBytes = r.textBytes as number;
    if (textBytes === 0 ? r.text !== null : !array(r.text, 'u32', Math.ceil(textBytes / 4))) bad('its text');
    const extra = entry(r.extraAt);
    if (r.extraAt !== null && (!extra || extra.t !== 'u32' || extra.len > MAX_SOURCE_LINES)) bad('its kept lines');
    const m = r.fileToLocal;
    if (!Array.isArray(m) || m.length !== 16 || !m.every((x) => typeof x === 'number' && Number.isFinite(x))) bad('its transform');
  };
  const name = (v: unknown, what: string): void => {
    if (typeof v === 'string' && v.length > MAX_NAME) throw damaged(`${what} has a name over ${MAX_NAME} characters`);
  };
  /**
   * The poly groups (SavedMesh.groups), as far as the header says: what
   * polyGroups.ts's sanitizeGroups asks of them without reading an array.
   */
  const checkGroups = (g: unknown, object: string, baseFaces: number, topFaces: number): void => {
    const bad = (what: string): never => {
      throw damaged(`${object} has bad poly groups (${what})`);
    };
    if (!isRec(g) || (g.v !== GROUPS_V && g.v !== GROUPS_V1)) bad('a version this app does not read');
    const r = g as Rec;
    if (r.v === GROUPS_V1 ? !array(r.faces, 'u32', topFaces) : !array(r.faces, 'u32', baseFaces)) {
      bad(r.v === GROUPS_V1 ? 'not one group a face of its top level' : 'not one group a face of its level 0');
    }
    const names = r.names;
    if (!Array.isArray(names) || names.length < 1 || names.length > MAX_GROUPS) bad(`not 1 to ${MAX_GROUPS} names`);
    for (const n of names as unknown[]) if (typeof n !== 'string' || n.length > MAX_NAME) bad('a name that is not one');
    if (r.hidden !== undefined && !array(r.hidden, 'u8', (names as unknown[]).length)) bad('hidden flags that are not one a group');
    if (r.colors !== undefined && !array(r.colors, 'u32', (names as unknown[]).length)) bad('colours that are not one a group');
  };

  /**
   * The sculpt layers (SavedMesh.layers), as far as the header says: at
   * most 32 layers, a name each, and u32 ids and f32 displacements,
   * three a vertex id; a layer's mask, where it has one, as u8 values and
   * u32 run lengths, one of each a run. Which vertices, and that they
   * exist, is the app's to check (layersRecord.ts).
   *
   * Versions 1 and 2, as the app's own reader takes (layersRecord.ts): the
   * app has written version 2 since layers got groups and masks, and this
   * check, which the upload goes through, still took only version 1, so a
   * scene with sculpt layers was refused as damaged (found 2026-11-24).
   */
  const checkLayers = (g: unknown, object: string): void => {
    const bad = (what: string): never => {
      throw damaged(`${object} has bad layers (${what})`);
    };
    if (!isRec(g) || (g.v !== 1 && g.v !== 2) || !Array.isArray(g.items) || g.items.length > 32) bad('not a record this app reads');
    for (const it of (g as Rec).items as unknown[]) {
      if (!isRec(it)) bad('a layer that is not one');
      const l = it as Rec;
      name(l.name, object);
      if (l.maskVals !== undefined || l.maskLens !== undefined) {
        const runs = entry(l.maskVals);
        if (!runs || runs.t !== 'u8' || !array(l.maskLens, 'u32', runs.len)) bad('a mask of the wrong kind or size');
      }
      if (l.ids === undefined && l.vals === undefined) continue;
      const ids = entry(l.ids);
      if (!ids || ids.t !== 'u32' || !array(l.vals, 'f32', ids.len * 3)) bad('data of the wrong kind or size');
    }
  };

  /**
   * The scene's cameras (SavedScene.cameras, src/sculpt/bridge/cameras.ts; docs/ui-spec.md, "Cameras"): version 1,
   * at most MAX_CAMERAS of them, each with an id, a name, a place and a target that differ, an up
   * vector, a lens, a projection, the orthographic size, a lock and the id of the picture tied to
   * it or null; the one in use is none or one of them. A reference picture is only ever named by
   * its id: the picture never rides the scene.
   */
  const checkCameras = (c: unknown): void => {
    const bad = (what: string): never => {
      throw damaged(`the scene has bad cameras (${what})`);
    };
    const vec = (v: unknown): boolean => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
    const view = (v: Rec, who: string): void => {
      if (!vec(v.position) || !vec(v.target) || !vec(v.up)) bad(`${who} has a place, target or up that is not three numbers`);
      const p = v.position as number[];
      const t = v.target as number[];
      if (p[0] === t[0] && p[1] === t[1] && p[2] === t[2]) bad(`${who} looks from where it looks at`);
      if (typeof v.lens !== 'number' || !Number.isFinite(v.lens) || v.lens <= 0 || v.lens > MAX_LENS) bad(`${who} has a lens that is not a length in millimetres`);
      if (v.projection !== 'perspective' && v.projection !== 'orthographic') bad(`${who} has a projection that is neither perspective nor orthographic`);
      if (typeof v.orthoSize !== 'number' || !Number.isFinite(v.orthoSize) || v.orthoSize < 0) bad(`${who} has a size that is not a length`);
    };
    if (!isRec(c) || c.v !== 1) bad('a version this app does not read');
    const r = c as Rec;
    if (!Array.isArray(r.items) || r.items.length === 0 || r.items.length > MAX_CAMERAS) bad(`not 1 to ${MAX_CAMERAS} cameras`);
    const ids = new Set<string>();
    for (const it of r.items as unknown[]) {
      if (!isRec(it)) bad('a camera that is not one');
      const cam = it as Rec;
      if (typeof cam.id !== 'string' || cam.id.length < 1 || cam.id.length > 64) bad('a camera with no id');
      if (ids.has(cam.id as string)) bad('two cameras with one id');
      ids.add(cam.id as string);
      if (typeof cam.name !== 'string' || cam.name.length > MAX_NAME) bad(`a name that is not text of up to ${MAX_NAME} characters`);
      view(cam, 'a camera');
      if (typeof cam.locked !== 'boolean') bad('a camera whose lock is neither on nor off');
      if (cam.reference !== null && (typeof cam.reference !== 'string' || cam.reference.length < 1 || cam.reference.length > 64)) {
        bad('a tied picture that is neither an id nor null');
      }
    }
    if (r.active !== null && (typeof r.active !== 'string' || !ids.has(r.active))) bad('a camera in use that is not in the list');
    if (r.working !== undefined) {
      if (!isRec(r.working)) bad('a working view that is not one');
      view(r.working as Rec, 'the working view');
    }
  };

  /**
   * The scene's armature (SavedScene.armature): version 1, a pose state of version 1 with a
   * figure preset name, an optional name up to MAX_NAME characters, optional units ('cm' or 'm'),
   * symmetry and figured flags, and optional mannequin settings (hidden flag and surface values).
   */
  const checkArmature = (a: unknown): void => {
    const bad = (what: string): never => {
      throw damaged(`the scene has a bad armature (${what})`);
    };
    if (!isRec(a) || a.v !== 1) bad('a version this app does not read');
    const r = a as Rec;
    if (r.name !== undefined && (typeof r.name !== 'string' || r.name.length > MAX_NAME)) {
      bad(`a name that is not text of up to ${MAX_NAME} characters`);
    }
    if (!isRec(r.state)) bad('no pose state');
    const st = r.state as Rec;
    if (st.v !== 1) bad('a pose version this app does not read');
    if (typeof st.preset !== 'string' || st.preset.length < 1 || st.preset.length > 64) {
      bad('no figure preset');
    }
    if (r.units !== undefined && r.units !== 'cm' && r.units !== 'm') {
      bad('units this app does not read');
    }
    if (r.symmetry !== undefined && typeof r.symmetry !== 'boolean') {
      bad('a symmetry flag that is neither on nor off');
    }
    if (r.figured !== undefined && typeof r.figured !== 'boolean') {
      bad('a figured flag that is neither on nor off');
    }
    if (r.mannequin !== undefined) {
      if (!isRec(r.mannequin)) bad('mannequin settings that are not an object');
      const mq = r.mannequin as Rec;
      if (mq.hidden !== undefined && typeof mq.hidden !== 'boolean') bad('a hidden flag that is neither on nor off');
      if (mq.material !== undefined) {
        if (!isRec(mq.material)) bad('a mannequin material that is not an object');
        const mat = mq.material as Rec;
        if (typeof mat.albedo !== 'string' || mat.albedo.length > 32) bad('a mannequin albedo that is not a colour');
        if (typeof mat.roughness !== 'number' || !Number.isFinite(mat.roughness) || mat.roughness < 0 || mat.roughness > 1) {
          bad('a mannequin roughness outside 0 to 1');
        }
        if (typeof mat.metalness !== 'number' || !Number.isFinite(mat.metalness) || mat.metalness < 0 || mat.metalness > 1) {
          bad('a mannequin metalness outside 0 to 1');
        }
      }
    }
  };

  const scene = layout.scene;
  if (!isRec(scene)) throw damaged('it holds no scene');
  if (scene.v !== 3 && scene.v !== 4 && scene.v !== 5) throw damaged('a version this app does not read');
  const meshes = scene.meshes;
  if (!Array.isArray(meshes)) throw damaged('it has no objects');
  if (
    typeof scene.active !== 'number' ||
    !Number.isInteger(scene.active) ||
    (meshes.length > 0 ? scene.active < 0 || scene.active >= meshes.length : scene.active !== 0)
  ) {
    throw damaged('no object is selected');
  }
  meshes.forEach((m: unknown, i: number) => {
    const object = `object ${i + 1}`;
    if (!isRec(m)) throw damaged(`${object} is not one`);
    const faces = m.nbBaseFaces;
    if (typeof faces !== 'number' || !Number.isSafeInteger(faces) || faces <= 0) throw damaged(`${object} has no faces`);
    if (!array(m.baseFaces, 'u32', faces * 4)) throw damaged(`${object} has faces of the wrong kind or size`);
    const levels = m.levels;
    if (!Array.isArray(levels) || levels.length === 0) throw damaged(`${object} has no levels`);
    if (typeof m.sel !== 'number' || !Number.isInteger(m.sel) || m.sel < 0 || m.sel >= levels.length) {
      throw damaged(`${object} selects no level`);
    }
    const matrix = entry(m.matrix);
    if (!(matrix ? matrix.len === 16 : Array.isArray(m.matrix) && m.matrix.length === 16)) {
      throw damaged(`${object} has no matrix`);
    }
    name(m.name, object);
    levels.forEach((l: unknown, j: number) => {
      const level = `${object}, level ${j}`;
      if (!isRec(l)) throw damaged(`${level} is not one`);
      const n = l.nbVertices;
      if (typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) throw damaged(`${level} has no vertices`);
      const fits = (v: unknown) => array(v, 'f32', n * 3);
      const fitsOrNull = (v: unknown) => v === null || fits(v);
      if (
        !fits(l.vertices) ||
        !fits(l.colors) ||
        !fits(l.materials) ||
        !fitsOrNull(l.normals) ||
        !fitsOrNull(l.detailsXYZ) ||
        !fitsOrNull(l.detailsRGB) ||
        !fitsOrNull(l.detailsPBR)
      ) {
        throw damaged(`${level} has arrays of the wrong kind or size`);
      }
    });
    if (m.source !== undefined) checkSource(m.source, object, (levels[0] as Rec).nbVertices as number);
    // Version 2 is one a base face; version 1 one a top-level face, each
    // level above the base having four faces for each one below.
    if (m.groups !== undefined) checkGroups(m.groups, object, faces, faces * 4 ** (levels.length - 1));
    if (m.layers !== undefined) checkLayers(m.layers, object);
  });
  if (scene.units !== undefined && scene.units !== 'cm' && scene.units !== 'm') throw damaged('units this app does not read');
  if (scene.cameras !== undefined) checkCameras(scene.cameras);
  if (scene.armature !== undefined) checkArmature(scene.armature);
  const materials = scene.materials;
  if (Array.isArray(materials)) {
    if (materials.length > MAX_MATERIALS) throw damaged(`more than ${MAX_MATERIALS} materials`);
    for (const m of materials) if (isRec(m)) name(m.name, 'a material');
  }
}
