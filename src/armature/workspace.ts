import type { Box3, Mesh, Raycaster } from 'three';
import type { BoneFrames } from '../sculpt/bridge/measure';
import type { Workspace, WorkspaceId } from '../studio/Studio';
import type { SidePanel } from '../sculpt/ui/SidePanel';
import { statusToast, type StatusToast } from '../sculpt/ui/statusToast';
import type { ArmatureHost } from './host';
import type { ArmatureMount } from './mode';
import { clearArmature, handArmature, peekArmature, saveArmature, type ArmatureFile } from './persist';
import { mayStore } from '../ui/deviceStorage';

/**
 * Armature as a workspace of the Sculpt page, loaded when it is first entered
 * (docs/plans/armature-workspace.md, step C).
 *
 * This file is the only part of Armature the page carries from its start: a
 * few hundred bytes of facade the shell registers beside Sculpt, Paint and
 * Stage. Its code (armature/mode.ts and what it pulls in: the rigs, the
 * handles, the mannequin loader) and the four mannequin files are fetched by
 * the first `enter`, and the switch is not held up by it: the path shows
 * Armature as current at once, a quiet notice says "Loading Armature…", and a
 * way back to another workspace is as open as ever. Left before the load ends,
 * the workspace finishes loading put away.
 *
 * A scene whose device keeps an armature record loads Armature by itself once the first frame is on
 * screen (ArmatureSlot.preload), put away; one without loads nothing. Until loaded, the page has no
 * armature and nothing of it is drawn. From then on the mannequin is part of the scene: shown with its
 * handles in Armature, and as it stands in the other workspaces until a figure
 * has been made from it (ArmatureHost.figureMade).
 */

/** What the page does for the workspace in front, besides what the shell does. */
export interface ArmaturePage {
  host: ArmatureHost;
  /**
   * Put Sculpt away for Armature (`true`): its tools and its ring, its keys and its pointer, the
   * Paint workspace if that is what it was in. Back (`false`): what Sculpt had.
   */
  hold(on: boolean, from: WorkspaceId | null): void;
  /** The armature's state changed in a way the page's panels show (the Scene row, the Model tab's Figure section). */
  changed(): void;
  /** The device's record says whether a figure was made from the armature: known before the load, for the page's own bookkeeping. */
  figured(on: boolean): void;
}

/** What the page asks of the armature, whether or not its code has been loaded. */
export interface ArmatureSlot {
  /** The workspace to register with the shell. */
  workspace: Workspace;
  /** Armature has been loaded into this page: the scene has an armature, and its mannequin is drawn. */
  present(): boolean;
  /**
   * The page has started: when the device keeps an armature record (or the opened scene carried
   * one), load Armature now, put away, so the mannequin stands in the scene without the workspace
   * having been entered. Nothing is fetched when there is no record.
   */
  preload(fromScene?: ArmatureFile | null): Promise<void>;
  /** Mark an armature from the opened scene as pending before preload begins, so saves keep it immediately. */
  seed(file: ArmatureFile): void;
  /**
   * The armature's current record, or the one waiting to load - which it stays when the load fails, so
   * that no save made without Armature's code leaves the armature out. Null when the scene has none;
   * complete once `known` has resolved.
   */
  record(): ArmatureFile | null;
  /** Resolves once the record this device keeps for the scene has been read: soon after the page starts, whatever becomes of the load. */
  known(): Promise<void>;
  /** A start-up load found a record and has not ended: the scene is not empty, it is waiting for its armature. */
  pending(): boolean;
  /** Resolves once the load a first entry began has ended (at once when none began). */
  ready(): Promise<void>;
  /** The loaded workspace's own handle, or null before the first entry. */
  mount(): ArmatureMount | null;
  /** The armature's name, for the Scene tab. */
  name(): string;
  /** What the mannequin is called (the label of the Armature tab's Preset select), for the Scene row. */
  label(): string;
  /** The Scene row's eye: whether the mannequin is shown outside Armature. */
  shown(): boolean;
  setShown(shown: boolean): void;
  /** The mannequin's own material (the Material tab's Surface section); null before the load. */
  surface(): { albedo: string; roughness: number; metalness: number } | null;
  setSurface(patch: Partial<{ albedo: string; roughness: number; metalness: number }>): void;
  /** The mannequin's mesh while it is drawn outside Armature (no figure yet), for a press that may land on it; null otherwise. */
  mannequin(): Mesh | null;
  /** What the proportion guide stands beside while the mannequin is the subject; null before the load. */
  guideSubject(): ReturnType<ArmatureMount['guideSubject']> | null;
  /** The mannequin's head part's height, in centimetres (the guide's From the head); null without one. */
  headHeight(): number | null;
  /** The posed mannequin's parts, for the calipers; null before the load. */
  frames(): BoneFrames | null;
  /** The part of the shown mannequin a ray lands on (calipers), or null. */
  partHit(ray: Raycaster): ReturnType<ArmatureMount['partHit']> | null;
  /** The posed mannequin's world box added into `out`, while it is drawn; false when it is not. */
  shadowBox(out: Box3): boolean;
  /** A figure was made, or the step that made it undone: the mannequin goes or comes back, and the panels follow. */
  figureChanged(): void;
  /** The posed mannequin as world triangles (Remesh to a figure); null before the load. */
  bake(): { positions: Float32Array; indices: Uint32Array } | null;
  /**
   * Take the armature out of the scene (the Scene row's Delete, a new scene): its mount goes and the
   * device's record with it, nothing else of the library's or the gallery's. Resolves to the record it
   * was, for Undo (`restore`); null when there was none. A later entry to Armature makes a new one.
   */
  remove(): Promise<ArmatureFile | null>;
  /** Put a removed armature back as it was (Undo of Delete); one that has been made since is let go. */
  restore(file: ArmatureFile): Promise<void>;
  /** The armature has been changed and exists nowhere else: no Save to library has it as it stands. */
  atRisk(): boolean;
}

export function armatureWorkspace(page: ArmaturePage): ArmatureSlot {
  const { host } = page;
  let mount: ArmatureMount | null = null;
  let loading: Promise<void> | null = null;
  /** The workspace is in front, or on its way there. */
  let wanted = false;
  let notice: StatusToast | null = null;
  const none: Workspace['panels'] = { left: [], right: [] };
  const panels = (): Workspace['panels'] => mount?.workspace.panels ?? none;

  /** The device's record being cleared by a remove: the one thing a restore waits for. */
  let clearing: Promise<void> = Promise.resolve();
  /** The scene's armature while it is not mounted: the device's record, an opened scene's or an Undo's, held until a mount has it so that saves never drop it. */
  let pendingFile: ArmatureFile | null = null;
  /** The device's record is read at once, and held as the scene's: a save can come before the load, or without one. */
  const known = peekArmature().then((file) => {
    if (file && !mount) pendingFile ??= file;
  });
  const posed = (file: ArmatureFile): boolean => Object.keys(file.state.pose ?? {}).length > 0 || Object.keys(file.state.proportions ?? {}).length > 0;
  let quietTimer = 0;
  let waiting = false;
  const showNotice = (): void => {
    window.clearTimeout(quietTimer);
    notice ??= statusToast('Loading Armature…');
  };
  const load = async (quiet = false): Promise<void> => {
    // A load the page began by itself says so only if it takes over half a second.
    if (quiet) quietTimer = window.setTimeout(showNotice, 500);
    else showNotice();
    try {
      await known;
      const { mountArmatureMode } = await import('./mode');
      mount = await mountArmatureMode(host.viewer, host);
      pendingFile = null;
      window.clearTimeout(quietTimer);
      waiting = false;
      notice?.clear();
      notice = null;
      if (!wanted) {
        // Left before it was ready: it stands put away, as any visit's end leaves it.
        for (const p of panels().left.concat(panels().right) as SidePanel[]) p.setSuspended(true);
        mount.workspace.leave('sculpt');
      } else {
        // The panels it had open last time open now that they exist.
        host.studio.panels?.reapply();
      }
      host.studio.refresh();
      page.changed();
    } catch (err) {
      console.error(err);
      // The armature is still the scene's: pendingFile stays, for the saves and for the next try.
      if (pendingFile) handArmature({ ...pendingFile, state: { ...pendingFile.state } });
      window.clearTimeout(quietTimer);
      waiting = false;
      page.changed();
      (notice ?? statusToast('Loading Armature…')).fail('Armature could not be loaded. Check the connection and try again.');
      notice = null;
      loading = null;
      if (wanted) host.studio.go('sculpt');
    }
  };

  const workspace: Workspace = {
    id: 'armature',
    keyMode: 'armature',
    // Until it is loaded there is nothing of Armature's to offer: the menus are empty, the path is the shell's.
    menus: () => mount?.workspace.menus() ?? { file: [], edit: [], view: [] },
    path: () => mount?.workspace.path() ?? {},
    get panels() {
      return panels();
    },
    readout: () => mount?.workspace.readout() ?? { name: null, state: null },
    details: () => mount?.workspace.details() ?? null,
    history: {
      undo: () => mount?.workspace.history.undo(),
      redo: () => mount?.workspace.history.redo(),
      canUndo: () => mount?.workspace.history.canUndo() ?? false,
      canRedo: () => mount?.workspace.history.canRedo() ?? false,
    },
    mayLeave: (to) => mount?.workspace.mayLeave?.(to) ?? true,
    enter: (from) => {
      wanted = true;
      page.hold(true, from);
      if (mount) mount.workspace.enter(from);
      else if (loading) showNotice();
      else loading = load();
    },
    leave: (to) => {
      wanted = false;
      mount?.workspace.leave(to);
      page.hold(false, to);
    },
    beforeLeavingPage: () => mount?.workspace.beforeLeavingPage() ?? true,
  };

  return {
    workspace,
    present: () => mount !== null,
    seed: (file) => {
      pendingFile = file;
      waiting = true;
      page.figured(file.figured === true);
    },
    // A record that waits is newer than the mount it is to replace (restore).
    record: () => pendingFile ?? mount?.record() ?? null,
    known: () => known,
    preload: async (fromScene) => {
      if (loading) return;
      if (fromScene) {
        pendingFile = fromScene;
        handArmature(fromScene);
        page.figured(fromScene.figured === true);
        waiting = true;
        page.changed();
        loading = load(true);
        return;
      }
      await known;
      if (!pendingFile || loading) return;
      page.figured(pendingFile.figured === true);
      waiting = true;
      page.changed();
      loading = load(true);
    },
    pending: () => waiting,
    ready: () => loading ?? Promise.resolve(),
    mount: () => mount,
    name: () => mount?.armatureName() ?? 'Armature',
    label: () => mount?.label() ?? 'Armature',
    shown: () => mount?.shown() ?? true,
    setShown: (shown) => {
      mount?.setShown(shown);
      page.changed();
    },
    surface: () => mount?.surface() ?? null,
    setSurface: (patch) => mount?.setSurface(patch),
    mannequin: () => mount?.outside() ?? null,
    shadowBox: (out) => mount?.shadowBox(out) ?? false,
    frames: () => mount?.frames() ?? null,
    guideSubject: () => mount?.guideSubject() ?? null,
    headHeight: () => mount?.headHeight() ?? null,
    partHit: (ray) => (mount?.outside() ? mount.partHit(ray) : null),
    figureChanged: () => {
      if (!mount) return;
      mount.showOutside(!host.figureMade());
      mount.figureChanged();
      page.changed();
    },
    bake: () => mount?.bake() ?? null,
    remove: async () => {
      // A load still running finishes first: its mount is what goes.
      await known;
      if (loading) await loading.catch(() => undefined);
      const gone = mount;
      pendingFile = null;
      waiting = false;
      handArmature(null);
      if (!gone) {
        clearing = clearArmature();
        await clearing;
        return null;
      }
      const file = gone.record();
      wanted = false;
      gone.discard();
      mount = null;
      loading = null;
      // The panels follow at once: the store is the autosave's too, and a write of the scene in it can
      // take seconds. The record goes before this resolves, so a reload cannot find it again.
      host.studio.refresh();
      page.changed();
      clearing = clearArmature();
      await clearing;
      return file;
    },
    restore: async (file) => {
      await known;
      pendingFile = file;
      await clearing;
      if (loading) await loading.catch(() => undefined);
      if (mount) {
        wanted = false;
        mount.discard();
        mount = null;
        loading = null;
      }
      // The next load reads this one; the store keeps it for a reload when saving is on.
      handArmature(file);
      if (mayStore()) await saveArmature(file);
      page.figured(file.figured === true);
      waiting = true;
      page.changed();
      loading = load(true);
      await loading;
    },
    atRisk: () => {
      const file = pendingFile ?? mount?.record() ?? null;
      if (!file) return false;
      // A model read from a file is in no library and in no scene: this is the only copy the app has.
      if (file.model) return true;
      if (!(pendingFile ? posed(pendingFile) : mount?.altered())) return false;
      return !(file.project && file.synced);
    },
  };
}
