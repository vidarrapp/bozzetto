import Enums from '@sculpt-vendor/misc/Enums';
import type { SculptSession } from './SculptSession';
import type { LookState } from '../../viewer/Viewer';
import { formatMs, perfLog } from '../../viewer/perfLog';
import type { SculptMaterial } from './materials';
import type { BrushDynamics } from './dynamics';
import type { BrushSymmetry } from './symmetry';
import type { StoredCurve } from './profile';
import { sanitizeLook, sanitizeScene } from './sanitize';
import { UNITS, type UnitsMarker } from '../../viewer/units';
import type { ObjSource } from './objSource';
import type { SavedGroups } from './groupsRecord';
import type { SavedLayers } from './layers';
import type { SavedPaintLayers } from './paintLayersRecord';
import type { SavedMeasure } from './measure';
import type { SavedGuide } from './guide';
import type { SavedCameras } from './cameras';
import type { SavedToolTable } from '../tools/toolSettings';
import type { FileReferences } from '../../reference/board';
import type { ArmatureState } from '../../armature/Armature';
import { deviceStore, mayStore, onDeviceChoice, DeviceStorageOff } from '../../ui/deviceStorage';

/**
 * Workspace preferences that ride with a scene: how the brushes are set up,
 * not what the mesh looks like. Saved so a session (or a .bozz handed to
 * someone else) opens with the brushes behaving as they did when it was
 * made.
 */
export interface SculptSettings {
  /**
   * World-scale brush sizing, and the pinned radius when it is on. Since
   * sizes went per brush, that is the brush in hand's, still written so an
   * older build opens the scene at the size the work was left at; in a
   * scene from before (no `radius`), every brush takes it.
   */
  worldScale: boolean;
  worldRadius?: number;
  /**
   * Per-brush size, by vendor tool index: the pinned radius in world units
   * while worldScale is on, screen pixels otherwise.
   */
  radius?: Record<number, number>;
  /** Per-brush pressure dynamics, keyed by the vendor tool index. */
  dynamics?: Record<number, BrushDynamics>;
  /** The paint brush's colour, sRGB hex. */
  paintColor?: string;
  /** Per-tool dab spacing (fraction of the radius), by vendor tool index. */
  spacing?: Record<number, number>;
  /**
   * Which defaults `spacing` was written against (InputShell.SPACING_REV).
   * Absent before clay's spacing went to 0.1: such a record's clay 0.15 is
   * the old default, not a choice, and is not restored.
   */
  spacingRev?: number;
  /**
   * Per-tool profile curves (profile.ts), by vendor tool index. curvesRev
   * 2: each the curve's Bezier anchors, `{ anchors: [{ t, v, in: [t, v],
   * out: [t, v], corner }] }`. curvesRev 1 (the first build with curves)
   * held [t, v] point lists instead; one still reads, as its preset when
   * it is one, else fitted to at most six anchors. A tool left out is on
   * its default preset. Scenes from before the curves (and before the
   * brush alphas were retired) carried `alphas` and `rakeAlpha` instead:
   * those are dropped on read, without error.
   */
  curves?: Record<number, StoredCurve | [number, number][]>;
  /** The curves' format revision (profile.ts PROFILE_REV); a later one is not read. */
  curvesRev?: number;
  /**
   * Per-brush Strength, by vendor tool index (InputShell.serializeStrength):
   * in cm for Clay, Inflate, Crease and the Rake, 0..1 for the rest.
   */
  strength?: Record<number, number>;
  /**
   * The strength table's revision (InputShell.STRENGTH_REV): 1 since those
   * four went to cm (2026-10-31). A table without it is read as 0..1
   * fractions and converted; a later one is not read.
   */
  strengthRev?: number;
  /** The tine rake's knobs and the preset they came from (null once edited). */
  rake?: SavedRake;
  /** The Smooth brush's mode (Average or Surface), Surface's relax and its strength. */
  smooth?: SavedSmooth;
  /** The smooth record's revision (SMOOTH_REV); a later one is not read. */
  smoothRev?: number;
  /**
   * Per-brush mirror sculpting: on/off and the axis, by vendor tool index.
   * Absent in scenes from before symmetry went per-brush; the scene-wide
   * flag and the active object's axis seed every brush then.
   */
  symmetry?: Record<number, BrushSymmetry>;
  /**
   * The same settings by tool id (`bz.clay`), one entry per tool, with the
   * tool's own knobs (tools/toolSettings.ts). Written beside the numbered
   * tables above, which stay as they were so an older build reads a newer
   * scene; reading prefers this and falls back to them. Move's Falloff,
   * Crease's Pinch and Polish's Plane lock and Build-up are saved here only.
   */
  tools?: SavedToolTable;
  /** The table's revision (TOOLS_REV); a later one is not read. */
  toolsRev?: number;
}

/** The tine rake's settings in a scene record (RakeBrush.settings, its preset id). */
export interface SavedRake {
  tines?: number;
  width?: number;
  /** The groove one stroke cuts, cm (the Rake's Strength, since 2026-10-31). */
  strength?: number;
  /** A record from before the strength in cm: the groove as a fraction of the radius (RakeBrush.set). */
  depth?: number;
  scrape?: number;
  /** A record from before Scrape (2026-10-24): read as the scrape, at the same value. */
  plateau?: number;
  taper?: number;
  invert?: boolean;
  /** Stop at depth (2026-11-10); a record from before it has none and opens with it on. */
  level?: boolean;
  preset?: string | null;
}

/** The Smooth brush in a scene record (StableSmooth.smoothSettings). */
export interface SavedSmooth {
  mode?: 'average' | 'surface';
  /** Surface mode's tangential relax, 0 to 1. */
  relax?: number;
  /**
   * Smooth's strength, 0 to 1, shared by Shift from every brush (added
   * 2026-10-27 within revision 1: a record without it opens at 0.75).
   */
  strength?: number;
}
/** SculptSettings.smoothRev: 1 the first record of the mode and relax (2026-10-24). */
export const SMOOTH_REV = 1;

/**
 * Reload-safe sculpting: the active mesh autosaves to IndexedDB so a page
 * reload (or iOS evicting the home-screen app) never loses work. Upstream
 * SculptGL keeps sessions through its .sgl serialization, which Bozzetto cut
 * by plan decision (section 4.2); this is the same idea done natively, and
 * goes one step past .sgl: the WHOLE multiresolution stack survives (every
 * level's arrays plus its detail vectors, byte-faithful, including a stale
 * top when sculpting happened below it), where .sgl flattens to the current
 * level. Undo history is the one thing neither keeps.
 *
 * Performance contract (same spirit as the capture design, plan 6.6b):
 * nothing runs during a stroke. Edits only mark a dirty flag via wrapped
 * StateManager entry points; the actual serialize + write happens in idle
 * time, throttled to once a minute at most (see SAVE_INTERVAL_MS), plus a
 * best-effort flush when the tab goes hidden and when the mode is left. Big
 * meshes (past FAST_SAVE_TRIS at the top level) stretch the interval to
 * five minutes instead of skipping autosave, since their puts are tens of
 * megabytes.
 */

export interface SavedLevel {
  nbVertices: number;
  vertices: Float32Array;
  /**
   * Live vertex normals. Not derivable at restore time: incremental stroke
   * updates accumulate in a different float order than a full recompute,
   * and synthesis builds its tangent frames from these, so bit-faithful
   * level restoration requires the live values. Null only in upgraded v1
   * records (single level, recompute stands in).
   */
  normals: Float32Array | null;
  colors: Float32Array;
  materials: Float32Array;
  /** Detail vectors from the last analysis crossing, null if never crossed. */
  detailsXYZ: Float32Array | null;
  detailsRGB: Float32Array | null;
  detailsPBR: Float32Array | null;
}

/** One scene object: its multires stack, topology, transform and name. */
export interface SavedMesh {
  /** Display name (outliner); absent in upgraded older records. */
  name?: string;
  /** Base (lowest) level topology; higher levels re-derive by subdivision. */
  nbBaseFaces: number;
  baseFaces: Uint32Array;
  /** Level 0 = base ... last = top; the live selection is `sel`. */
  levels: SavedLevel[];
  sel: number;
  matrix: Float32Array;
  /** Mirror-plane normal (local space); absent in older records = X. */
  sym?: number[];
  /** Which material this object uses (v4); absent means the first one. */
  materialId?: string;
  /** Outliner eye/padlock; absent means visible and unlocked. */
  visible?: boolean;
  locked?: boolean;
  /**
   * Whether a paint stroke owns this object's colours. Persisted because it
   * decides whether editing a material may overwrite them, and getting that
   * wrong after a reload would silently eat someone's painting.
   */
  painted?: boolean;
  /**
   * The imported OBJ's own numbering, for an object whose level 0 is still
   * the file's (objSource.ts): what Export OBJ writes it back with
   * while the object is selected. Optional, with a version of its own, so the scene's
   * version stays 4: a scene without it opens as ever, and a build from
   * before it reads the scene and leaves the field behind (sanitize.ts
   * keeps known fields only).
   */
  source?: ObjSource;
  /**
   * The object's poly groups (polyGroups.ts): one u32 a face of its
   * level 0 (version 2; a version 1 record, one a face of the top level,
   * is rounded down to level 0 as it is read), the names they index, and a hidden flag a group where any is
   * hidden. Optional, with a version of its own, as `source` is: a scene
   * without it opens with every face in group 0, and a build from before
   * it leaves the field behind.
   */
  groups?: SavedGroups;
  /**
   * The object's sculpt layers (layers.ts): per layer its name, weight,
   * visibility and the sparse displacements of the object's highest
   * level. Optional, with a version of its own, as `source` and
   * `groups` are: a scene without it opens with no layers, and a build
   * from before it leaves the field behind (the surface already carries
   * every layer's effect, so such a build shows the layers flattened).
   */
  layers?: SavedLayers;
  /**
   * The object's paint layers (paintLayers.ts): per layer its name, blend
   * mode, opacity, visibility and the sparse colours of the object's highest
   * level, and the Base colour. Optional, with a version of its own, as
   * `layers` is: a scene without it opens with no paint layers, and a build
   * from before it leaves the field behind (the levels' colours already are
   * the composite of every layer).
   */
  paintLayers?: SavedPaintLayers;
  /**
   * The object's pinned calipers measurements (measure.ts): two points in
   * the object's local space, a name, and the mirror where one was asked
   * for. Plain numbers, so they go with the scene everywhere it goes. Optional:
   * a scene without it opens with none, and a build from before it leaves
   * the field behind.
   */
  measures?: SavedMeasure[];
}

/**
 * The scene's armature, carried inside the scene record and .bozz files so an
 * armature (with or without meshes) comes back when the scene opens.
 */
export interface SavedArmature {
  v: 1;
  name?: string;
  state: ArmatureState;
  symmetry?: boolean;
  units?: UnitsMarker;
  figured?: boolean;
  mannequin?: {
    hidden?: boolean;
    material?: { albedo: string; roughness: number; metalness: number };
  };
}

export interface SavedScene {
  /**
   * 4 adds the material library; 3 records load unchanged, without one. 5 is
   * the scene whose colours are paint alone: the object's albedo multiplies
   * them when it is drawn. In a record of 4 or earlier the albedo is in the
   * colours (MaterialLibrary.whitenOldPaint).
   */
  v: 3 | 4 | 5;
  savedAt: number;
  /** Every scene object (multi-mesh since WS4: extractions, added shapes). */
  meshes: SavedMesh[];
  /** Index of the selected mesh. */
  active: number;
  symmetry: boolean;
  /**
   * Look-dev settings, so a .bozz file opens under the lighting it was
   * saved in. Optional: records written before this, and the autosave
   * (which keeps the look under its own key, so a slider drag never
   * rewrites a multi-megabyte vertex payload), have none.
   */
  look?: LookState;
  /**
   * The scene's materials. Absent in v3, where every object simply takes
   * the default - the per-vertex colours were always saved, so an older
   * scene still LOOKS right; it just has no library behind it.
   */
  materials?: SculptMaterial[];
  /** Brush workspace settings (v4 addition; absent means the defaults). */
  settings?: SculptSettings;
  /**
   * The scene's units (src/viewer/units.ts): 'cm' in every scene made now,
   * whose objects are in centimetres and stand on the fixed floor; 'm' in
   * one saved while a unit was a metre, which is converted to centimetres
   * as it opens (sceneUnits.ts). Absent in one from before real units,
   * which opens exactly as it was - its old sizes, the floor following its
   * subject - and offers Set scale.
   */
  units?: UnitsMarker;
  /**
   * The Set scale offer was dismissed for this scene (an unmarked one
   * only), so it does not come back on the next open.
   */
  scaleDismissed?: boolean;
  /** The scene's armature (pose, proportions, mannequin state), carried inside the scene. */
  armature?: SavedArmature;
  /** The pinned calipers placed on the armature's mannequin (measure.ts): each end tied to a part. */
  armatureMeasures?: SavedMeasure[];
  /** The proportion guide (guide.ts): whether it is on, the head height in centimetres, the canon. */
  guide?: SavedGuide;
  /**
   * The scene's cameras (cameras.ts): per camera its name, place, target, lens, projection and lock, the
   * reference picture tied to it (by id only: pictures are never uploaded), and which one is looked through.
   * Optional, with a version of its own: a scene without it opens with none, and a build from before it
   * leaves the field behind.
   */
  cameras?: SavedCameras;
  /**
   * The server project this scene was opened from or last saved to, which
   * is where Save to library writes again. It rides the autosave record so
   * a reload still knows - and rides it IN the record, written in the same
   * put as the geometry, so the two can never disagree after a crash: a
   * link written on its own could outlive the scene it belonged to and send
   * an older scene over the project. packScene leaves it out, so a .bozz
   * file handed to someone never points at the owner's project.
   */
  project?: SceneLink;
  /**
   * The shelf entry a Save to library that could not upload left for this
   * scene (FileActions.unsentCopy), kept with the link and for the same
   * reasons: a sign-in round trip or a reload still knows which copy the
   * next save replaces. Never in a .bozz file either.
   */
  unsent?: string;
  /**
   * The record is the scene as it was last saved to `project`: written by
   * a Save to library that went up (or an open of the project), with no
   * edit since. Only the autosave writes it, and only beside a link; the
   * gallery's In progress card stands aside while it holds, as the
   * project's own card is then the same work (SceneStatus). Never in a
   * .bozz file either.
   */
  synced?: boolean;
  /**
   * The record is the scene as it was last written to a .bozz file (File > Save file), with no edit
   * since: the work exists off the browser, so replacing it loses nothing (ui/workAtRisk). Only the
   * autosave writes it; never in a .bozz file either.
   */
  filed?: boolean;
  /**
   * Beside `synced` or `filed`: the save they speak of was made with the scene's armature in it, or
   * the scene had none. Absent where the armature was left out (it stands on a model of its own) and in
   * every record from before armatures were saved with the scene, whose armature may then exist
   * nowhere else (ui/workAtRisk). Only the autosave writes it; never in a .bozz file either.
   */
  armatureKept?: boolean;
  /**
   * The scene's name, as the title strip shows it ("Study 14 Nov"). The
   * autosave keeps it; a .bozz file leaves it out, as it does the link.
   */
  name?: string;
  /**
   * The reference pictures, only in a .bozz file saved with Include
   * references (FileActions.packFile). Never in the autosave (they have
   * their own keys, reference/board.ts), and never in anything that is
   * uploaded: serializeScene does not write them, and only Save file adds
   * them, on the way into the file.
   */
  references?: FileReferences;
}

/**
 * What the gallery's In progress card needs to know of the autosave
 * record, kept beside it for the same reason the snapshot is: the card
 * must not inflate megabytes of vertex arrays to learn three fields. It is
 * written in the same transaction as the record, so the two never
 * disagree; a record from before it has none, and the card shows as ever.
 */
export interface SceneStatus {
  savedAt: number;
  project?: SceneLink;
  unsent?: string;
  synced: boolean;
  /** SavedScene.filed. */
  filed?: boolean;
  /** SavedScene.armatureKept. */
  armatureKept?: boolean;
  /** The scene's name, for the card's title; absent in a record from before names. */
  name?: string;
}

/** A scene project on the server, as the sculpt session refers to it. */
export interface SceneLink {
  id: string;
  title: string;
  /**
   * 'admin' when the scene was opened through the owner tools with
   * accounts on - Edit in Sculpt from Projects (`&scope=admin`,
   * docs/accounts.md §5), which is how a template is edited as itself - so
   * its saves go back there. Absent everywhere else: with accounts on, the
   * account's own project, saved to My projects; with them off, the
   * owner's, on the owner tools as everything then is.
   */
  scope?: 'admin';
}

/** The single-mesh v2 format, upgraded on read. */
interface SavedSceneV2 {
  v: 2;
  savedAt: number;
  name?: string;
  nbBaseFaces: number;
  baseFaces: Uint32Array;
  levels: SavedLevel[];
  sel: number;
  matrix: Float32Array;
  symmetry: boolean;
}

/** The pre-multires single-level format, upgraded on read. */
interface SavedSceneV1 {
  v: 1;
  savedAt: number;
  nbVertices: number;
  nbFaces: number;
  vertices: Float32Array;
  colors: Float32Array;
  materials: Float32Array;
  faces: Uint32Array;
  matrix: Float32Array;
  symmetry: boolean;
}

const DB_NAME = 'bozzetto-sculpt';
const STORE = 'scene';
/**
 * The stores the sculpt-side timelapse recorder kept its reel in (gzipped
 * GLB frames, and their metadata), before recording left Bozzetto Web for
 * Bozzetto Studio. Named only so the upgrade to v4 can delete them.
 */
const RETIRED_REEL_STORES = ['frames', 'frameMeta'];
/** The recorder's Record timelapse choice, in localStorage; removed with the stores. */
const RETIRED_RECORD_PREF = 'bozzetto-sculpt-record';
/**
 * The local scene library. Split in two for the same reason the autosave
 * splits its snapshot from its scene: the gallery lists every entry on
 * load, and metadata carrying its own vertex arrays would cost tens of
 * megabytes to draw a row of cards.
 */
export const LIBRARY_STORE = 'library';
export const LIBRARY_DATA_STORE = 'libraryData';
const KEY = 'current';
/**
 * Small companion record to the saved scene: a thumbnail plus the counts the
 * gallery card shows. Kept apart from the scene itself so the landing page
 * can read it without inflating a multi-megabyte vertex payload.
 */
const SNAPSHOT_KEY = 'currentSnapshot';
/**
 * The sculpt session's look-dev settings, kept beside the scene rather than
 * inside it: the look changes on its own rhythm (a slider drag, a light
 * rotation) and must not drag the whole vertex payload through a rewrite.
 */
const LOOK_KEY = 'currentLook';
/** The record's SceneStatus, written with it. */
const STATUS_KEY = 'currentStatus';

export interface SculptSnapshot {
  /** JPEG of the viewport as it was left. */
  thumb: Blob;
  savedAt: number;
  objects: number;
  tris: number;
}

/**
 * Keep the sculpt session's look. Without this, leaving sculpt mode and
 * coming back reset the lighting, AO, material and camera to the mount
 * defaults, losing whatever had been set up.
 */
export async function saveSculptLook(look: LookState): Promise<void> {
  try {
    // Marked with the units its camera and Floor offset are in, so a look
    // kept before centimetres can be told apart (loadSculptLook).
    await withStore('readwrite', (s) => s.put({ ...look, units: UNITS }, LOOK_KEY));
  } catch {
    // Private windows / blocked storage: the look is simply not remembered.
  }
}

/**
 * Forget the saved sculpt look, so the next entry falls back to the mount
 * defaults. Without this a look saved in a bad state - a light dragged flat,
 * say - restored faithfully on every entry with no way out of it.
 */
export async function clearSculptLook(): Promise<void> {
  try {
    await withStore('readwrite', (s) => s.delete(LOOK_KEY));
  } catch {
    // Nothing to clear (or storage unavailable); either way we are done.
  }
}

/**
 * The saved sculpt look, or null when there is none. `onCentimetres`
 * says whether its world numbers are in centimetres already: a look kept
 * before the unit was a centimetre has no marker, and was saved beside a
 * scene on whatever scale that scene had, which only the mount knows
 * (SculptSession.getOpenedFrom).
 */
export async function loadSculptLook(): Promise<{ look: LookState; onCentimetres: boolean } | null> {
  try {
    const raw = (await withStore('readonly', (s) => s.get(LOOK_KEY))) as { units?: unknown } | undefined;
    // Through the same reading a file's look gets: the record is only as
    // sound as the looks the session took in before writing it.
    const look = sanitizeLook(raw) as LookState | undefined;
    return look ? { look, onCentimetres: raw?.units === UNITS } : null;
  } catch {
    return null;
  }
}

/** Remember what the work looked like, for the gallery's "in progress" card. */
export async function saveSculptSnapshot(snap: SculptSnapshot): Promise<void> {
  try {
    await withStore('readwrite', (s) => s.put(snap, SNAPSHOT_KEY));
  } catch {
    // A missing snapshot only costs the card its picture.
  }
}

/**
 * Is there a saved scene at all? The snapshot beside it is only written on
 * the way out through the gallery link, so a reload, a closed tab or iOS
 * evicting the page leaves the scene with no picture - and gating on the
 * snapshot alone let "New sculpt" quietly resume that work instead of
 * replacing it. count(), not get(): the record is megabytes of vertex
 * arrays and this only needs to know it is there.
 */
export async function hasSavedScene(): Promise<boolean> {
  try {
    return (await withStore('readonly', (s) => s.count(KEY))) > 0;
  } catch {
    return false; // storage blocked: nothing to resume, nothing to clear
  }
}

/** The autosave record's status (SceneStatus), or null when there is none. */
export async function loadSceneStatus(): Promise<SceneStatus | null> {
  try {
    const rec = (await withStore('readonly', (s) => s.get(STATUS_KEY))) as SceneStatus | undefined;
    return rec && typeof rec === 'object' && typeof rec.synced === 'boolean' ? rec : null;
  } catch {
    return null;
  }
}

export async function loadSculptSnapshot(): Promise<SculptSnapshot | null> {
  try {
    const rec = (await withStore('readonly', (s) => s.get(SNAPSHOT_KEY))) as
      | SculptSnapshot
      | undefined;
    return rec?.thumb instanceof Blob ? rec : null;
  } catch {
    return null;
  }
}
/** Above this many top-level tris, saves run on the slow cadence instead. */
const FAST_SAVE_TRIS = 1600000;
/**
 * Above this, skip writes entirely (the ctrl+d ceiling allows 16M-tri tops
 * whose stack payload would reach hundreds of MB; a failed put would risk
 * the store). The last in-budget save stays in place for restore.
 */
const SKIP_SAVE_TRIS = 8000000;
/**
 * At most one write a minute while there are unsaved changes (owner call).
 * Every write serialises the whole scene on the main thread and hands it to
 * IndexedDB, whose larger puts Safari is known to block the page on, and
 * saving a second and a half after every burst of strokes was a suspect in
 * the iPad freezes. A crash now costs up to a minute of work, which the
 * owner accepts; leaving the page or the mode still flushes at once.
 */
const SAVE_INTERVAL_MS = 60 * 1000;
/**
 * The first change after a quiet spell (no write for a minute) waits only
 * this long, so a single edit made just before the tab is killed is kept
 * even where no hide event arrives to flush it.
 */
const FIRST_SAVE_GRACE_MS = 5000;
/** Big-mesh cadence: at most one multi-ten-MB put every five minutes. */
const SLOW_SAVE_INTERVAL_MS = 5 * 60 * 1000;
/** How long a due write may wait for an idle moment. */
const IDLE_TIMEOUT_MS = 3000;
/**
 * Consecutive failed writes before autosave gives up on the session. One
 * failure is usually weather, not climate: an iPad app switch freezes the
 * tab and aborts the put the hide flush just started, and a quota can be
 * tripped by something else writing at the same moment. Giving up on
 * the first one meant sculpting for hours with nothing being saved and
 * only a console line to show for it.
 */
const MAX_WRITE_FAILURES = 3;
/** First retry gap after a failed write; doubles per consecutive failure. */
const RETRY_GAP_MS = 5000;

/**
 * One DB for all sculpt persistence. v2 added the timelapse recorder's
 * frame stores, v3 the scene library, and v4 deletes the frame stores
 * again: recording left Bozzetto Web (Bozzetto Studio records now), and a
 * reel left on a tester's device was up to 500 MB that nothing could read
 * any more. Deleting a store is only possible in an upgrade, so this is the
 * one-time cleanup: it runs once per device, the first time anything opens
 * the DB on this build (the gallery's In progress card does, on load), and
 * takes the reel with it in the same step. Every version creates whatever
 * is missing rather than branching on oldVersion, so a browser arriving
 * from any earlier version ends up with the same set.
 */
export function openDb(): Promise<IDBDatabase> {
  // The one door to IndexedDB (the autosave, the library, the hand-offs):
  // shut until the person has said to keep things on this device
  // (ui/deviceStorage). Opening the database creates and upgrades it, which
  // is a write, so nothing is opened, and nothing already there is read.
  if (!mayStore()) return Promise.reject(new DeviceStorageOff());
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 4);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const store of RETIRED_REEL_STORES) {
        if (db.objectStoreNames.contains(store)) db.deleteObjectStore(store);
      }
      // The recorder's stored on/off choice goes with its reel.
      try {
        deviceStore.remove(RETIRED_RECORD_PREF);
      } catch {
        // Storage blocked: there is nothing stored to remove either.
      }
      for (const store of [STORE, LIBRARY_STORE, LIBRARY_DATA_STORE]) {
        if (!db.objectStoreNames.contains(store)) db.createObjectStore(store);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Run one request against a named store (the scene's, or the library's). */
export async function withNamedStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(storeName, mode);
      const req = op(tx.objectStore(storeName));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

const withStore = <T>(
  mode: IDBTransactionMode,
  op: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> => withNamedStore(STORE, mode, op);

// The checks below read records from files as well as from this app, so a
// level or an object that is not an object at all is a no, not a throw.
function validLevel(l: SavedLevel): boolean {
  if (!l || typeof l !== 'object') return false;
  const n = l.nbVertices * 3;
  return (
    l.vertices instanceof Float32Array &&
    l.vertices.length === n &&
    (l.normals === null || l.normals?.length === n) &&
    l.colors?.length === n &&
    l.materials?.length === n &&
    (l.detailsXYZ === null || l.detailsXYZ?.length === n) &&
    (l.detailsRGB === null || l.detailsRGB?.length === n) &&
    (l.detailsPBR === null || l.detailsPBR?.length === n)
  );
}

function validMesh(m: SavedMesh): boolean {
  return (
    !!m &&
    typeof m === 'object' &&
    m.baseFaces instanceof Uint32Array &&
    m.baseFaces.length === m.nbBaseFaces * 4 &&
    Array.isArray(m.levels) &&
    m.levels.length > 0 &&
    m.levels.every(validLevel) &&
    m.sel >= 0 &&
    m.sel < m.levels.length &&
    m.matrix?.length === 16
  );
}

/**
 * The autosave holds a record that cannot be read back: one that fails
 * the structural check, or that sanitizeScene cannot mend. The boot sets
 * it aside and says so, rather than restore half of it.
 */
export class UnreadableSceneError extends Error {}

/**
 * The saved scene, or null when there is none (or storage is unavailable).
 * Throws UnreadableSceneError for a record that is there but unusable.
 */
export async function loadSavedScene(): Promise<SavedScene | null> {
  let rec: SavedScene | SavedSceneV2 | SavedSceneV1 | undefined;
  try {
    rec = (await withStore('readonly', (s) => s.get(KEY))) as typeof rec;
  } catch {
    return null; // private windows / blocked storage: sculpt still works
  }
  if (!rec) return null;
  // Written by a newer build (another tab, say, on the next version): not
  // this build's to read, nor to set aside.
  if (typeof rec.v === 'number' && rec.v > 5) return null;
  const scene = upgradeSaved(rec);
  if (!scene) throw new UnreadableSceneError('the saved scene does not add up');
  try {
    return sanitizeScene(scene);
  } catch (err) {
    throw new UnreadableSceneError(err instanceof Error ? err.message : String(err));
  }
}

/** A stored record of any version as a v3/v4 one, or null when it does not check out. */
function upgradeSaved(rec: SavedScene | SavedSceneV2 | SavedSceneV1): SavedScene | null {
  if (rec.v === 1) {
    // Pre-multires format: one level whose faces are the base topology.
    if (
      !(rec.vertices instanceof Float32Array) ||
      !(rec.faces instanceof Uint32Array) ||
      rec.vertices.length !== rec.nbVertices * 3 ||
      rec.colors?.length !== rec.nbVertices * 3 ||
      rec.materials?.length !== rec.nbVertices * 3 ||
      rec.faces.length !== rec.nbFaces * 4 ||
      rec.matrix?.length !== 16
    ) {
      return null;
    }
    return {
      v: 3,
      savedAt: rec.savedAt,
      meshes: [
        {
          nbBaseFaces: rec.nbFaces,
          baseFaces: rec.faces,
          levels: [
            {
              nbVertices: rec.nbVertices,
              vertices: rec.vertices,
              normals: null,
              colors: rec.colors,
              materials: rec.materials,
              detailsXYZ: null,
              detailsRGB: null,
              detailsPBR: null,
            },
          ],
          sel: 0,
          matrix: rec.matrix,
        },
      ],
      active: 0,
      symmetry: rec.symmetry,
    };
  }
  if (rec.v === 2) {
    const mesh: SavedMesh = {
      name: rec.name,
      nbBaseFaces: rec.nbBaseFaces,
      baseFaces: rec.baseFaces,
      levels: rec.levels,
      sel: rec.sel,
      matrix: rec.matrix,
    };
    if (!validMesh(mesh)) return null;
    return { v: 3, savedAt: rec.savedAt, meshes: [mesh], active: 0, symmetry: rec.symmetry };
  }
  return validSavedScene(rec) ? rec : null;
}

/** Structural check for a v3/v4/v5 record (shared with the .bozz file loader). */
export function validSavedScene(rec: unknown): rec is SavedScene {
  const r = rec as SavedScene | undefined;
  return (
    !!r &&
    (r.v === 3 || r.v === 4 || r.v === 5) &&
    Array.isArray(r.meshes) &&
    r.meshes.every(validMesh) &&
    typeof r.active === 'number' &&
    Number.isInteger(r.active) &&
    (r.meshes.length === 0 ? r.active === 0 : r.active >= 0 && r.active < r.meshes.length)
  );
}

export async function clearSavedScene(withReferences = false): Promise<void> {
  try {
    // One transaction: the record, its status and its snapshot go together or not at all. Three
    // of them one after the other left a window in which a reload kept the record and lost what
    // says whose it is (a lone 'current' that came back as the scene just replaced).
    await withStore('readwrite', (s) => {
      // A new scene has no pictures either (reference/board.ts keeps them beside the autosave).
      if (withReferences) s.delete('refs:sculpt');
      s.delete(SNAPSHOT_KEY);
      s.delete(STATUS_KEY);
      return s.delete(KEY);
    });
  } catch {
    // Nothing to clear (or storage unavailable); either way we're done.
  }
}

/**
 * A library project was renamed (the gallery's card, My projects): the autosave, when it is that
 * project's, takes the new name too, so the strip, the card and the next save say what the library
 * says. The link's title is only as new as the last save otherwise, and a scene would go on being
 * called by the name the project had.
 */
export async function renameSceneLink(id: string, title: string): Promise<void> {
  try {
    await withStore('readwrite', (s) => {
      const scene = s.get(KEY);
      scene.onsuccess = () => {
        const rec = scene.result as SavedScene | undefined;
        if (rec?.project?.id !== id || (rec.project.title === title && rec.name === title)) return;
        s.put({ ...rec, name: title, project: { ...rec.project, title } }, KEY);
        const status = s.get(STATUS_KEY);
        status.onsuccess = () => {
          const st = status.result as SceneStatus | undefined;
          if (st?.project?.id === id) s.put({ ...st, name: title, project: { ...st.project, title } }, STATUS_KEY);
        };
      };
      return scene;
    });
  } catch {
    // Not remembered: the next save writes the name it has.
  }
}

export class ScenePersist {
  private dirty = false;
  /** When the oldest unsaved change was made (meaningful while dirty). */
  private dirtySince = 0;
  private disabled = false;
  private failures = 0;
  /** Earliest a retry may run, after a failed write backed off. */
  private retryAt = 0;
  /**
   * The write cadence. A field rather than the constants alone only so the
   * e2e suite can run the throttle in seconds instead of minutes; nothing in
   * the app changes it.
   */
  readonly cadence = {
    grace: FIRST_SAVE_GRACE_MS,
    interval: SAVE_INTERVAL_MS,
    bigInterval: SLOW_SAVE_INTERVAL_MS,
  };

  /** Autosave stopped ITSELF (a full store, or writes that kept failing). */
  onStopped: ((reason: 'quota' | 'error') => void) | null = null;
  /**
   * A write landed, with the scene as written.
   */
  onWrote: ((scene: SavedScene) => void) | null = null;
  /**
   * An edit happened - every source of one funnels through markDirty().
   * Fires before the throttle, so a listener learns about the change the
   * moment it is made rather than when the write lands up to a minute
   * later. Fires even
   * after the autosave has disabled itself: the edit is no less real for
   * that.
   */
  onDirty: (() => void) | null = null;
  private cancelScheduled: (() => void) | null = null;
  private lastSave = 0;
  private saving = false;
  /** The write in flight, for settle() to wait on. */
  private writing: Promise<void> | null = null;
  private readonly unwraps: Array<() => void> = [];
  /** Edits made so far this session: markDirty's count. */
  private edits = 0;
  /**
   * The edit count the scene was last saved to its project at, or -1:
   * while the two agree, the record is written as the project's own
   * (SavedScene.synced).
   */
  private syncedAt = -1;
  /** The edit count the scene was last written to a file at, or -1 (SavedScene.filed). */
  private filedAt = -1;
  /** Whether the save those two speak of held the scene's armature (SavedScene.armatureKept). */
  private armatureKept = false;

  /**
   * Last chance to add to a record before it is written - the material
   * library rides here, since the session that serialises the geometry
   * knows nothing about it.
   */
  decorate: ((scene: SavedScene) => void) | null = null;
  /** Whether the scene currently holds an armature (so a 0-mesh scene with one still autosaves). */
  hasArmature: (() => boolean) | null = null;

  constructor(private readonly session: SculptSession) {}

  install(): void {
    // Every undoable edit (stroke start, mask op, topology op) funnels
    // through pushState; undo/redo change geometry without pushing. Wrapping
    // the instance keeps the vendor untouched. Stroke END must re-mark too:
    // pushState fires at stroke start, so an idle save landing mid-stroke
    // would otherwise clear the flag while the stroke's tail goes unsaved
    // (found by the persistence suite as a partial-stroke restore).
    const sm = this.session.getStateManager();
    this.wrap(sm, 'pushState');
    this.wrap(sm, 'undo');
    this.wrap(sm, 'redo');
    this.wrap(this.session.getSculptManager(), 'end');
    // Symmetry is part of the saved scene but changes without a state push.
    this.wrap(this.session, 'toggleSymmetry');
    this.wrap(this.session, 'setSymmetryAxis');
    document.addEventListener('visibilitychange', this.onHidden);
    window.addEventListener('pagehide', this.onHidden);
    this.stopHearing = onDeviceChoice((c) => {
      if (c === 'keep' && !this.disabled) {
        // Autosave starts straight away, with the scene as it stands.
        this.markDirty(false);
      } else if (c !== 'keep') {
        // Off: nothing waiting is written.
        this.cancelScheduled?.();
        this.cancelScheduled = null;
        this.dirty = false;
      }
    });
  }
  private stopHearing: (() => void) | null = null;

  private wrap(target: object, method: string): void {
    const t = target as Record<string, (...a: unknown[]) => unknown>;
    const orig = t[method].bind(target);
    t[method] = (...args: unknown[]) => {
      const out = orig(...args);
      this.markDirty();
      return out;
    };
    this.unwraps.push(() => {
      t[method] = orig;
    });
  }

  /**
   * The minimum time between two writes for the current subject: a minute,
   * or five once the top level passes FAST_SAVE_TRIS (those puts are tens
   * of megabytes). Event flushes (hidden, pagehide, leaving the mode)
   * bypass it either way.
   */
  private intervalMs(): number {
    return this.session.topLevelTriangles() > FAST_SAVE_TRIS
      ? this.cadence.bigInterval
      : this.cadence.interval;
  }

  /**
   * Note an edit; the write happens later, in idle time. `edit` false is a
   * write the record needs that changes nothing in the scene - its project
   * link, its unsent copy, an opened scene to keep - and so does not undo
   * SavedScene.synced.
   */
  markDirty(edit = true): void {
    if (edit) this.edits++;
    this.onDirty?.();
    if (this.disabled) return;
    // Saving is off: nothing is scheduled. Turned on later, the scene as
    // it stands is written straight away (install()).
    if (!mayStore()) return;
    if (!this.dirty) {
      this.dirty = true;
      this.dirtySince = Date.now();
    }
    this.schedule();
  }

  /**
   * Arm the next write, unless one is armed already or in flight (that one
   * re-arms when it lands): an interval after the last write, but not
   * before the grace has passed since the oldest unsaved change, nor before
   * a failed write's back-off. A throttle, not a debounce - edits made
   * while it is armed ride along instead of pushing it back, so steady
   * sculpting still saves once a minute. When it comes due it waits for an
   * idle moment where the browser offers one, since the serialise runs on
   * the main thread.
   */
  private schedule(): void {
    if (this.cancelScheduled || this.saving) return;
    const due = Math.max(
      this.lastSave + this.intervalMs(),
      this.dirtySince + this.cadence.grace,
      this.retryAt,
    );
    const timer = window.setTimeout(() => {
      const w = window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
        cancelIdleCallback?: (id: number) => void;
      };
      if (w.requestIdleCallback && w.cancelIdleCallback) {
        const id = w.requestIdleCallback(this.runScheduled, { timeout: IDLE_TIMEOUT_MS });
        this.cancelScheduled = () => w.cancelIdleCallback?.(id);
      } else {
        this.runScheduled();
      }
    }, Math.max(0, due - Date.now()));
    this.cancelScheduled = () => clearTimeout(timer);
  }

  /** Where the edits stand now, for markSynced once a save that packed them lands. */
  editCount(): number {
    return this.edits;
  }

  /**
   * The scene as it stood at `at` (an editCount) is in its project now:
   * a Save to library went up. The record is written again to say so,
   * unless an edit has come since, which it then says instead.
   * `armature`: the save held the scene's armature, or it had none.
   */
  markSynced(at: number, armature: boolean): void {
    this.syncedAt = at;
    this.armatureKept = armature;
    this.markDirty(false);
  }

  /** The scene as it stood at `at` (an editCount) was written to a file: the record says so, unless an edit has come since. */
  markFiled(at: number, armature: boolean): void {
    this.filedAt = at;
    this.armatureKept = armature;
    this.markDirty(false);
  }

  /**
   * Let a write that is under way land, and drop one that was waiting: what a New scene does before it
   * clears the record, so a put of the scene it replaces (serialised before, opened its transaction
   * after) cannot land behind the clear and bring that scene back.
   */
  async idle(): Promise<void> {
    this.cancelScheduled?.();
    this.cancelScheduled = null;
    this.dirty = false;
    while (this.writing) await this.writing;
  }

  /** The boot scene is as it was when last written to a file (an autosave that said so). */
  adoptFiled(armature: boolean): void {
    this.filedAt = this.edits;
    this.armatureKept = armature;
  }

  /** Whether the scene is as it was when last saved to its project (what the strip calls Saved). */
  isSynced(): boolean {
    return this.syncedAt === this.edits;
  }

  /** The scene is not its project's as saved: a new link, or none. */
  unsync(): void {
    this.syncedAt = -1;
  }

  /** Forget any earlier file-save mark when another scene replaces this one. */
  clearFiled(): void {
    this.filedAt = -1;
  }

  /**
   * The boot scene is its project's as saved (a synced autosave, an opened
   * project): taken without a write, as the record already says so or the
   * open writes it anyway.
   */
  adoptSynced(armature: boolean): void {
    this.syncedAt = this.edits;
    this.armatureKept = armature;
  }

  private readonly runScheduled = (): void => {
    this.cancelScheduled = null;
    void this.flush();
  };

  /** Serialize and write now (used by the throttle, hide events, tests). */
  async flush(): Promise<void> {
    if (!this.dirty || this.saving || this.disabled || !mayStore()) return;
    // Never serialize a half-finished stroke: stay dirty and let the
    // stroke-end wrap reschedule. The change is overdue by then, so the
    // write follows the stroke rather than waiting out another grace.
    if (this.session._action === Enums.Action.SCULPT_EDIT) return;
    if (this.session.topLevelTriangles() > SKIP_SAVE_TRIS) return;
    // A truly empty scene (no objects and no armature) is not written: the record
    // keeps the last scene that had something in it, which a reload brings
    // back, and nothing here is at stake (owner call, 2026-11-01). The next
    // object or armature made is an edit, and saves as usual.
    if (this.session.getMeshes().length === 0 && !this.hasArmature?.()) {
      this.dirty = false;
      return;
    }
    const t0 = performance.now();
    const scene = this.session.serializeScene();
    if (!scene) return;
    this.decorate?.(scene);
    // Read with the serialise, before anything waits: an edit made while
    // the put runs is not in this record.
    if (scene.project && this.syncedAt === this.edits) scene.synced = true;
    if (this.filedAt === this.edits) scene.filed = true;
    if ((scene.synced || scene.filed) && this.armatureKept) scene.armatureKept = true;
    const status: SceneStatus = {
      savedAt: scene.savedAt,
      synced: scene.synced === true,
      ...(scene.filed ? { filed: true } : {}),
      ...(scene.armatureKept ? { armatureKept: true } : {}),
      ...(scene.project ? { project: { ...scene.project } } : {}),
      ...(scene.unsent ? { unsent: scene.unsent } : {}),
      ...(scene.name ? { name: scene.name } : {}),
    };
    perfLog.record('autosave serialise', performance.now() - t0);
    // This write takes everything there is. A write still armed (an event
    // flush got here first) would only repeat it inside the interval; the
    // next one is armed when this one lands, if anything changed meanwhile.
    this.cancelScheduled?.();
    this.cancelScheduled = null;
    const since = this.dirtySince;
    this.dirty = false;
    this.saving = true;
    let landed = (): void => {};
    this.writing = new Promise((resolve) => (landed = resolve));
    const w0 = performance.now();
    // put() clones the record synchronously, on the main thread; the rest
    // of the write is the browser's. The entry keeps the two apart.
    let put = 0;
    try {
      await withStore('readwrite', (s) => {
        const p0 = performance.now();
        const req = s.put(scene, KEY);
        put = performance.now() - p0;
        // The same transaction: the gallery's card never reads a status
        // that belongs to another record.
        s.put(status, STATUS_KEY);
        return req;
      });
      perfLog.record('autosave write', performance.now() - w0, `put ${formatMs(put)}`);
      this.lastSave = Date.now();
      this.failures = 0;
      this.onWrote?.(scene);
    } catch (err) {
      perfLog.record('autosave write', performance.now() - w0, 'failed');
      // The record never landed, so stay dirty and come back to it. A FULL
      // store is different - retrying a tens-of-MB put against one just
      // burns battery - so that stops at once, and either way the panel is
      // told, because silent loss of autosave is the worst outcome here.
      this.dirty = true;
      this.dirtySince = since; // the oldest change is still the oldest unsaved
      this.failures++;
      const quota = (err as DOMException | null)?.name === 'QuotaExceededError';
      if (quota || this.failures >= MAX_WRITE_FAILURES) {
        this.disabled = true;
        console.warn('sculpt autosave disabled:', err);
        this.onStopped?.(quota ? 'quota' : 'error');
      } else {
        this.retryAt = Date.now() + RETRY_GAP_MS * 2 ** (this.failures - 1);
        console.warn('sculpt autosave write failed, retrying:', err);
      }
    } finally {
      this.saving = false;
      this.writing = null;
      landed();
      // An edit that landed WHILE this put was in flight found nothing to
      // arm (the write in flight owns the next one), so the last stroke
      // before a pause would stay unsaved until some later edit happened
      // to re-arm the throttle (review finding). Re-arm here, now that
      // lastSave says when the interval runs from.
      if (this.dirty && !this.disabled) this.schedule();
    }
  }

  /**
   * Everything written that can be, before the page is left on purpose
   * (the sign-in round trip): a write in flight lands - a navigation would
   * cut it off - and whatever changed meanwhile follows it. Resolves false
   * when the store does not hold the scene as it stands: the autosave has
   * stopped, a write failed, or the model is past what it writes.
   */
  async settle(): Promise<boolean> {
    // Bounded: a write that keeps failing must not hold the page forever.
    for (let i = 0; i < 3 && (this.dirty || this.writing); i++) {
      if (this.writing) await this.writing;
      await this.flush();
      if (this.disabled) break;
    }
    return !this.dirty;
  }

  /**
   * Stop persisting for good (the start-fresh path): without this, the
   * reload's own pagehide flush would re-save the scene that was just
   * cleared.
   */
  disable(): void {
    this.disabled = true;
    this.dirty = false;
    this.cancelScheduled?.();
    this.cancelScheduled = null;
  }

  private readonly onHidden = (e: Event): void => {
    if (e.type === 'pagehide' || document.visibilityState === 'hidden') {
      void this.flush();
    }
  };

  dispose(): void {
    this.stopHearing?.();
    document.removeEventListener('visibilitychange', this.onHidden);
    window.removeEventListener('pagehide', this.onHidden);
    this.cancelScheduled?.();
    this.cancelScheduled = null;
    for (const undo of this.unwraps) undo();
    this.unwraps.length = 0;
    void this.flush();
  }
}
