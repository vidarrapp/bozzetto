import { withNamedStore, type SavedArmature } from '../sculpt/bridge/ScenePersist';
import type { LookState } from '../viewer/Viewer';
import type { ArmatureState } from './Armature';
import { onCentimetres } from './units';
import { UNITS, type UnitsMarker } from '../viewer/units';

/**
 * What an armature keeps between sessions: its state (preset, root, pose,
 * proportions), the look it was lit with, and a name. Small - a few
 * kilobytes of JSON - so the autosave writes it whole on every change, and
 * the same record is the .armature file's content.
 */
export interface ArmatureFile {
  kind: 'bozzetto-armature';
  v: 1;
  name: string;
  state: ArmatureState;
  look?: LookState;
  savedAt: number;
  /**
   * A figure read from a rigged file keeps the file: its rig is derived
   * from the bones, so without the bytes there is nothing to derive from
   * on the next visit. Absent for the built-in presets, which are code.
   */
  model?: ArrayBuffer;
  modelName?: string;
  /**
   * The gallery card's picture: a small JPEG of the viewport, taken on the
   * way out. Only the autosave keeps it; the .armature file leaves it out.
   */
  thumb?: Blob;
  /**
   * The library project this armature was opened from or last saved to,
   * where Save to library writes again (project.ts). The autosave keeps
   * it, so a reload still knows; no file ever carries it.
   */
  project?: { id: string; title: string; scope?: 'admin' };
  /**
   * The record is the armature as it was last saved to `project`, with no
   * edit since: the title strip says Saved. Only the autosave writes it,
   * and only beside a link; no file ever carries it.
   */
  synced?: boolean;
  /**
   * Whether edits mirror, as it stood: what a library project saved from
   * the gallery card carries. The mode itself starts with it off.
   */
  symmetry?: boolean;
  /**
   * 'cm' when its positions and camera are in centimetres
   * (src/viewer/units.ts), as every record written now is; 'm' in one
   * written while a unit was a metre. One without it is on the old 50
   * units a metre. Both older kinds are read through armature/units.ts
   * onCentimetres.
   */
  units?: UnitsMarker;
  /**
   * Made from Sculpt's workspace path ("Make a new armature for this
   * scene?"): the figure it sends is for that scene, as a new object. The
   * autosave keeps it, so a reload still knows; no file ever carries it,
   * and a send consumes it.
   */
  forScene?: boolean;
  /**
   * A figure was made from this armature (Remesh to a figure) and stands in the scene, so the
   * mannequin stays away after a reload as it does in the visit. Absent in a record from before:
   * no figure. Cleared when the mannequin is chosen again or the figure's step is undone.
   */
  figured?: boolean;
  /**
   * The mannequin as a thing in the scene: hidden by its eye on the Scene
   * row, and its own material (the Material tab's Surface section). Absent
   * in a record from before: shown, with the scene's default material.
   */
  mannequin?: { hidden?: boolean; material?: { albedo: string; roughness: number; metalness: number } };
}

/**
 * The bridge into Sculpt mode: the posed figure baked to world-space
 * triangles, plus the voxel resolution to remesh it at. Sculpt mode takes
 * it on boot when the address carries ?handoff=1, and deletes it.
 */
export interface SculptHandoff {
  v: 1;
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  resolution: number;
  look?: LookState;
  savedAt: number;
  /**
   * 'cm' when the triangles are in centimetres, the figure at its own
   * height with its soles on the floor; 'm' from a build when a unit was a
   * metre; a handoff from an older build has none and is at 50 units a
   * metre (sculpt/mode.ts takes each).
   */
  units?: UnitsMarker;
  /**
   * The height of the floor the figure stood on in Armature (its base and
   * the Floor offset), in the handoff's own units: Sculpt stands the
   * figure on its own floor by the same measure, so what was on the floor
   * stays on it.
   */
  floor?: number;
  /**
   * Sent for the scene the person came from (Sculpt's path, Armature step):
   * the figure is added to it as a new object, replacing nothing, even
   * where the scene has had no work yet and a plain send would make way
   * for the figure.
   */
  addToScene?: boolean;
}

// The same IndexedDB store the sculpt autosave uses, under keys of its own.
const STORE = 'scene';
const KEY = 'currentArmature';
const HANDOFF_KEY = 'sculptHandoff';

export async function saveArmature(file: ArmatureFile): Promise<void> {
  try {
    await withNamedStore(STORE, 'readwrite', (s) => s.put(file, KEY));
  } catch {
    // Private windows / blocked storage: the figure is simply not remembered.
  }
}

/**
 * A record handed to the next load without going through the store: what Undo of a deleted
 * armature gives back (armature/workspace.ts remove, restore). With saving off nothing is
 * stored, and the armature must still come back.
 */
let handed: ArmatureFile | null = null;

export function handArmature(file: ArmatureFile | null): void {
  handed = file;
}

export async function loadArmature(): Promise<ArmatureFile | null> {
  if (handed) {
    const file = handed;
    handed = null;
    return file;
  }
  try {
    const rec = (await withNamedStore(STORE, 'readonly', (s) => s.get(KEY))) as ArmatureFile | undefined;
    return rec && rec.kind === 'bozzetto-armature' && rec.state ? rec : null;
  } catch {
    return null;
  }
}

/** The record this device keeps, read without taking one that was handed over (loadArmature's); null when it keeps none. */
export async function peekArmature(): Promise<ArmatureFile | null> {
  try {
    const rec = (await withNamedStore(STORE, 'readonly', (s) => s.get(KEY))) as ArmatureFile | undefined;
    return rec && rec.kind === 'bozzetto-armature' && rec.state ? rec : null;
  } catch {
    return null;
  }
}

/** The file an armature was made from, while its bytes are what the figure is built of; null for the built-in ones, which any device has. */
export function armatureModel(file: ArmatureFile | null): string | null {
  return file?.model ? (file.modelName ?? 'Model') : null;
}

/** Write the figured mark into the kept record (nothing when there is none). */
export async function markFigured(on: boolean): Promise<void> {
  try {
    await withNamedStore(STORE, 'readwrite', (s) => {
      const get = s.get(KEY);
      get.onsuccess = () => {
        const rec = get.result as ArmatureFile | undefined;
        if (!rec || (rec.figured === true) === on) return;
        if (on) rec.figured = true;
        else delete rec.figured;
        s.put(rec, KEY);
      };
      return get;
    });
  } catch {
    // Not remembered.
  }
}

export async function hasArmature(): Promise<boolean> {
  try {
    return (await withNamedStore(STORE, 'readonly', (s) => s.count(KEY))) > 0;
  } catch {
    return false;
  }
}

export async function clearArmature(): Promise<void> {
  try {
    await withNamedStore(STORE, 'readwrite', (s) => s.delete(KEY));
  } catch {
    // Nothing to clear.
  }
}

export async function saveHandoff(h: SculptHandoff): Promise<void> {
  await withNamedStore(STORE, 'readwrite', (s) => s.put(h, HANDOFF_KEY));
}

/** Read the handoff and remove it, so a reload does not add the figure twice. */
export async function takeHandoff(): Promise<SculptHandoff | null> {
  try {
    const rec = (await withNamedStore(STORE, 'readonly', (s) => s.get(HANDOFF_KEY))) as SculptHandoff | undefined;
    if (!rec) return null;
    await withNamedStore(STORE, 'readwrite', (s) => s.delete(HANDOFF_KEY));
    return rec.positions instanceof Float32Array && rec.indices instanceof Uint32Array ? rec : null;
  } catch {
    return null;
  }
}

/**
 * Is the kept armature safe to lose: it is a library project's as saved (a Save to library went
 * up, nothing edited since), so the project holds the same figure? null when the device keeps
 * none. A new scene replaces the armature, so it asks only about one that is not safe.
 */
export async function armatureSafe(): Promise<boolean | null> {
  const rec = await peekArmature();
  return rec ? !!rec.project && rec.synced === true : null;
}

/**
 * Pack an armature record into the portable form a .bozz scene carries (always on centimetres). Not for
 * one that stands on a loaded model (armatureModel): the form has no room for the model, and without it
 * the armature would come back as another figure.
 */
export function toSavedArmature(file: ArmatureFile): SavedArmature {
  const cm = onCentimetres(file);
  return {
    v: 1,
    ...(cm.name ? { name: cm.name } : {}),
    state: cm.state,
    ...(cm.symmetry !== undefined ? { symmetry: cm.symmetry } : {}),
    units: cm.units ?? UNITS,
    ...(cm.figured ? { figured: true } : {}),
    ...(cm.mannequin ? { mannequin: cm.mannequin } : {}),
  };
}

/** Unpack a scene's stored armature into the record Armature mode loads. */
export function fromSavedArmature(saved: SavedArmature, savedAt = Date.now()): ArmatureFile {
  return {
    kind: 'bozzetto-armature',
    v: 1,
    name: saved.name || 'Armature',
    state: saved.state,
    savedAt,
    ...(saved.symmetry !== undefined ? { symmetry: saved.symmetry } : {}),
    ...(saved.units ? { units: saved.units } : {}),
    ...(saved.figured ? { figured: true } : {}),
    ...(saved.mannequin ? { mannequin: saved.mannequin } : {}),
  };
}

/** A project of the library was renamed: the kept armature, if it is that project's, takes the new name. */
export async function renameArmatureProject(id: string, title: string): Promise<void> {
  try {
    await withNamedStore(STORE, 'readwrite', (s) => {
      const get = s.get(KEY);
      get.onsuccess = () => {
        const rec = get.result as ArmatureFile | undefined;
        if (!rec || rec.project?.id !== id || (rec.project.title === title && rec.name === title)) return;
        s.put({ ...rec, name: title, project: { ...rec.project, title } }, KEY);
      };
      return get;
    });
  } catch {
    // Not remembered.
  }
}
