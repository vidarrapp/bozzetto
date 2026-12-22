import type { OriginalNumbering, SculptSession } from './SculptSession';
import type { SavedArmature, SavedScene, SceneLink } from './ScenePersist';
import type { FileReferences } from '../../reference/board';
import type { LookState } from '../../viewer/Viewer';
import { packScene, sceneToOBJ, unpackScene } from './SceneFile';
import { IMPORT_SIZE } from './SculptSession';
import { formatLength } from '../../viewer/units';
import {
  cacheProjectScene,
  defaultSceneName,
  deleteLibraryScene,
  findSentCopy,
  getLibraryEntry,
  keepUnsent,
  newSceneName,
  saveToLibrary,
  type LibraryEntry,
} from './SceneLibrary';
import { uploadScene } from './SceneProjects';
import type { ModelFormat } from './modelImport';
import { libraryProjects, uploadFailure, type UploadFailure } from '../../admin/api';

/** What a save says in an empty scene (owner call, 2026-11-01: saving refuses rather than write a scene with nothing in it). */
export const EMPTY_SCENE = 'The scene is empty: add an object (Scene panel, Create) before saving.';

/** How the file actions reach the viewer's look, so .bozz files carry it. */
export interface LookBridge {
  get(): LookState;
  /** Resolves once the look is on screen (the open path waits for it). */
  apply(look: LookState): Promise<void>;
}

/** What the sculpt mount lends the file actions. */
export interface FileActionHooks {
  look: LookBridge | null;
  /** Materials and workspace settings ride the record. */
  decorate(scene: SavedScene): void;
  /** Before the scene is replaced: the material library holds its fills. */
  prepare(): void;
  /** The replace threw after prepare(): undo what prepare() set up. */
  abandon(): void;
  /** After the scene is replaced: materials and settings, before anything reads them. */
  adopt(scene: SavedScene): void;
  /**
   * Is there work that exists nowhere else? A session restored from the
   * autosave, or edits since the last save or open.
   */
  hasWork(): boolean;
  /** Whether the scene currently holds an armature (so a 0-mesh scene with one is not empty). */
  hasArmature?(): boolean;
  /**
   * The scene's armature has changes that exist nowhere else (no Save to library has it as it
   * stands). A scene made or opened in place replaces it, so it counts with the work to lose.
   */
  armatureAtRisk?(): boolean;
  /**
   * The name of the file the scene's armature was made from, while it stands on a model of its own
   * (Armature > Load model). Its bytes do not travel in a scene yet, so a save leaves that armature
   * out: `decorate` writes none, the save says so, and the armature stays work that is only here.
   */
  armatureModel?(): string | null;
  /**
   * Resolves once the page knows what the scene holds: the armature this device keeps for it has
   * been read, whether or not Armature itself has loaded. A save waits for it.
   */
  known?(): Promise<void>;
  /**
   * A new scene or an opened file or project replaced the scene: when the opened scene carries
   * an armature it is restored; otherwise the old scene's armature goes, unless `sameProject`.
   */
  onSceneReplaced?(sameProject: boolean, armature?: SavedArmature, savedAt?: number): void | Promise<void>;
  /**
   * Clear the autosave slot (record, status and snapshot) after any in-flight write of the old
   * scene lands, so the next autosave writes the newly opened scene into a clean slot.
   */
  clearAutosave?(): Promise<void>;
  /** The scene as it stands, as a token onSceneClean can be handed later. */
  cleanPoint(): unknown;
  /**
   * What is on screen now matches a file: a save, a completed open, a fresh
   * start. `at` is a cleanPoint() taken earlier: an upload that took a
   * while marks clean only what it sent, not strokes made while it ran.
   */
  onSceneClean(at?: unknown): void;
  /** A new sculpt replaced the scene: the view goes to its sphere. */
  onNewScene?(): void | Promise<void>;
  /**
   * The reference pictures, for Save file's Include references; null with
   * none. Asked by packFile alone: no upload path calls it.
   */
  references?(): Promise<FileReferences | null>;
  /** After a .bozz file was opened: the pictures it carried, if any, become the board (an empty board when it had none). */
  adoptReferences?(refs: FileReferences | undefined): void;
  /** A picture of the viewport, for a library card. */
  captureThumb(): Promise<Blob>;
  /**
   * In Stage mode, the view and the look as a project's manifest blocks,
   * for Save to library to write beside the file; null otherwise.
   */
  presentation?(): Record<string, unknown> | null;
  /** The project link changed, so the autosave record has to learn it. */
  onLinkChange?(link: SceneLink | null): void;
  /** The scene was renamed (FileActions.rename): the autosave record carries the name, so it is written. */
  onNameChange?(): void;
  /** The scene's unsent copy changed (FileActions.unsentCopy): the same, for that. */
  onUnsentChange?(id: string | null): void;
  /**
   * Where the scene's edits stand, as a token onSynced can be handed
   * later: taken as a save packs the scene, as cleanPoint is.
   */
  syncPoint?(): number;
  /**
   * A Save to library went up: the scene as it stood at `at` is its
   * project's now, so the autosave record can say so (SavedScene.synced).
   * Called after onLinkChange, never for a save kept on the device.
   * `armature` false: the scene's armature was left out of it (armatureModel).
   */
  onSynced?(at: number, armature: boolean): void;
  /** A Save file wrote the scene as it stood at `at` (a syncPoint taken as it was packed): the autosave record says so (SavedScene.filed). `armature` as in onSynced. */
  onFiled?(at: number, armature: boolean): void;
}

/**
 * Save to library could not upload the scene, and kept it on this device
 * instead: `kept` is that copy, null when even that failed (`keepError`
 * says why). `reason` is which way the upload went wrong, since each wants
 * its own next step: sign in again, wait for a connection, make room, or
 * read what the server said (`why`). `place` is where it was going, as a
 * sentence names it: Projects, or My projects.
 */
export class NotUploadedError extends Error {
  constructor(
    readonly reason: UploadFailure,
    readonly why: Error,
    readonly kept: LibraryEntry | null,
    readonly keepError: Error | null = null,
    readonly place = 'Projects',
  ) {
    super(why.message);
  }
}

const asError = (err: unknown): Error => (err instanceof Error ? err : new Error(String(err)));

/** A link as the scene keeps it: its own copy, with the scope only where there is one. */
const copyLink = (link: SceneLink | null): SceneLink | null =>
  link ? { id: link.id, title: link.title, ...(link.scope ? { scope: link.scope } : {}) } : null;

/**
 * Everything File means, with no dialogs in it.
 *
 * One implementation behind two fronts: the web page's File menu and the
 * console handle the tests drive. Each front owns its own questions and
 * its own way of moving bytes; what happens to the scene is decided here,
 * once.
 */
export class FileActions {
  /**
   * The server project this scene was opened from or last saved to, which
   * is where Save to library writes when signed in. Kept in memory here and in the
   * autosave record (SavedScene.project), never in a .bozz file.
   */
  private linked: SceneLink | null = null;
  /**
   * The copy a failed Save to library left on the shelf for this scene
   * (SceneLibrary.keepUnsent), while it is this scene's: the next failure
   * replaces it rather than adding a card per attempt, and the next save
   * that does upload removes it, its place taken by the project's copy.
   * Rides the autosave record beside the link, so a sign-in round trip
   * comes back knowing it.
   */
  private unsent: string | null = null;
  private uploading = false;
  /**
   * The scene's name, as the strip shows it. A scene that is a project is
   * named by it (the link's title); this is the name of one that is not,
   * and what the project's title will be when it becomes one.
   */
  private name = '';
  /**
   * Bumped whenever the scene is replaced (New, Open). An upload started
   * before that must not, when it lands, link the scene now on screen to
   * the project it uploaded - the next save would overwrite that project
   * with unrelated work.
   */
  private generation = 0;
  /**
   * The scene being replaced (New, Open), from the moment the new geometry is on screen until the
   * rest of it is: the autosave's slot cleared, the armature loaded or gone. A save asked for
   * meanwhile waits for it, and so does another New or Open.
   */
  private replacing: Promise<void> | null = null;

  constructor(
    private readonly session: SculptSession,
    private readonly hooks: FileActionHooks,
  ) {}

  hasWork(): boolean {
    return this.hooks.hasWork();
  }

  /**
   * Would replacing the scene lose something that exists nowhere else: edits since the last save
   * or open (hasWork), or an armature no Save to library has as it stands. What the questions
   * before New scene, Open and Recent ask on.
   */
  atRisk(): boolean {
    return this.hooks.hasWork() || (this.hooks.armatureAtRisk?.() ?? false);
  }

  get link(): SceneLink | null {
    return this.linked;
  }

  /** The scene's name: its project's title, or the name it has on its own. */
  get sceneName(): string {
    return this.linked?.title ?? this.name;
  }

  /** The boot scene's name, taken without telling anyone (the record it came from has it). */
  adoptName(name: string): void {
    this.name = name;
  }

  /**
   * Give the scene a new name. A project's scene renames the link too, so
   * the next Save to library carries it; either way the autosave record is
   * written with it.
   */
  rename(name: string): void {
    const next = name.trim().slice(0, 80);
    if (!next || next === this.sceneName) return;
    this.name = next;
    if (this.linked) this.setLink({ ...this.linked, title: next });
    else this.hooks.onNameChange?.();
  }

  /** True while an upload to Projects is running. */
  isUploading(): boolean {
    return this.uploading;
  }

  /** Point the scene at a project (or at none), and tell the autosave. */
  setLink(link: SceneLink | null): void {
    if (link?.id === this.linked?.id && link?.title === this.linked?.title && link?.scope === this.linked?.scope) return;
    this.linked = copyLink(link);
    this.hooks.onLinkChange?.(this.linked);
  }

  /**
   * The link the boot scene came with (the autosave's, a library copy's, an
   * opened project's), taken without telling anyone: the record it came
   * from already says so.
   */
  adoptLink(link: SceneLink | null): void {
    this.linked = copyLink(link);
  }

  /** The id of this scene's unsent copy on the shelf, or null. */
  get unsentCopy(): string | null {
    return this.unsent;
  }

  /** Point the scene at its unsent copy (or at none), and tell the autosave. */
  private setUnsent(id: string | null): void {
    if (id === this.unsent) return;
    this.unsent = id;
    this.hooks.onUnsentChange?.(id);
  }

  /** The boot scene's unsent copy, taken as adoptLink takes its link. */
  adoptUnsent(id: string | null): void {
    this.unsent = id;
  }

  /** The scene was just written somewhere: it is no longer at risk, as of the moment it was packed. */
  markClean(): void {
    this.hooks.onSceneClean(this.packed?.clean);
    if (this.packed?.at !== undefined) this.hooks.onFiled?.(this.packed.at, this.packed.armature);
  }

  /** Where the scene stood as the last file was packed, and whether its armature went in (markClean's). */
  private packed: { at: number | undefined; clean: unknown; armature: boolean } | null = null;

  /** The scene as a record, with where it stood noted for markClean: one step, so the two agree. */
  private serializeForFile(): SavedScene {
    const scene = this.serialize();
    this.packed = { at: this.hooks.syncPoint?.(), clean: this.hooks.cleanPoint(), armature: this.wholeSave() };
    return scene;
  }

  /** Whether a save made now holds everything the scene has: false when its armature cannot travel (FileActionHooks.armatureModel). */
  private wholeSave(): boolean {
    return !this.hooks.armatureModel?.();
  }

  /** What a save of the scene leaves out, as a sentence for whoever saved it; null when it holds everything. */
  leftOut(): string | null {
    const model = this.hooks.armatureModel?.();
    return model ? `The armature made from "${model}" is not in it: a loaded model stays on this device. Keep the model's file.` : null;
  }

  /** Resolves when the scene on screen is all there to be saved: no open or new scene under way, its armature known. */
  private async whole(): Promise<void> {
    while (this.replacing) await this.replacing;
    await this.hooks.known?.();
    // An open may have begun meanwhile.
    if (this.replacing) await this.whole();
  }

  /** Run a replacement of the scene, one at a time (`replacing`). */
  private async replace(step: () => Promise<void>): Promise<void> {
    while (this.replacing) await this.replacing;
    let done = (): void => {};
    this.replacing = new Promise((resolve) => (done = resolve));
    try {
      await step();
    } finally {
      this.replacing = null;
      done();
    }
  }

  /**
   * The scene on screen is another one now: whose it is and what it is called change in the same step
   * as its geometry, with nothing awaited in between, so that no save and no autosave can pair the new
   * scene with the old one's project.
   */
  private become(link: SceneLink | null, name: string): void {
    this.generation++;
    this.name = name;
    this.setLink(link);
    // The old one's unsent copy is not the new one's own; it stays on the shelf.
    this.setUnsent(null);
  }

  /** Start over from an empty scene (`sphere`: from the default sphere, for the tests). */
  async newScene(opts: { sphere?: boolean } = {}): Promise<void> {
    await this.replace(async () => {
      this.session.newScene(opts);
      // A new scene is nobody's project: saving it must not overwrite one.
      const name = defaultSceneName(new Date());
      this.become(null, name);
      const clean = this.hooks.cleanPoint();
      // The armature of the scene before goes with it, without waiting for the autosave's record to be cleared.
      await this.hooks.onSceneReplaced?.(false);
      await this.hooks.clearAutosave?.();
      const free = await newSceneName();
      if (this.name === name) this.name = free;
      this.hooks.onNameChange?.();
      this.hooks.onSceneClean(clean);
      await this.hooks.onNewScene?.();
      this.hooks.adoptReferences?.(undefined);
    });
  }

  /** Whether the scene has neither objects nor an armature: nothing to save. */
  isEmpty(): boolean {
    return this.session.getMeshes().length === 0 && !(this.hooks.hasArmature?.() ?? false);
  }

  /** Whether the scene has at least one sculpt mesh (what OBJ export needs). */
  hasMeshes(): boolean {
    return this.session.getMeshes().length > 0;
  }

  /** The live scene as a record: objects, armature, look, materials, settings. */
  serialize(): SavedScene {
    if (this.isEmpty()) throw new Error(EMPTY_SCENE);
    const scene = this.session.serializeScene();
    if (!scene) throw new Error('Nothing to save');
    // The look travels with the file: reopening it puts the work back
    // under the lighting, material and camera it was saved in.
    if (this.hooks.look) scene.look = this.hooks.look.get();
    this.hooks.decorate(scene);
    // An armature that cannot travel, and nothing beside it: there is nothing to write.
    if (!scene.meshes.length && !scene.armature) {
      throw new Error(`There is nothing in this scene a file can hold. ${this.leftOut() ?? EMPTY_SCENE}`);
    }
    return scene;
  }

  /** The scene as .bozz bytes: the scene alone, with no reference pictures. */
  async pack(): Promise<Blob> {
    await this.whole();
    return packScene(this.serializeForFile());
  }

  /**
   * Save file's bytes: the scene, and with `references` its reference
   * pictures too. A file stays with the person, which is why only this
   * path may carry them; Save to library and Publish use pack().
   */
  async packFile(references: boolean): Promise<Blob> {
    await this.whole();
    const scene = this.serializeForFile();
    if (references && this.hooks.references) {
      const refs = await this.hooks.references();
      if (refs) scene.references = refs;
    }
    return packScene(scene, true);
  }

  /** Read a .bozz file without applying it (tests inspect records this way). */
  unpack(bytes: ArrayBuffer): Promise<SavedScene> {
    return unpackScene(bytes);
  }

  /**
   * Replace the scene with a .bozz file's bytes. The file is unpacked
   * FIRST, so a corrupt one costs nothing, not even the question. `ask` runs after that and before anything is touched: the
   * front's "are you sure?", when it has one. Resolves false when it said
   * no. `link` is the project the bytes came from; a file has none, so it
   * is saved as a project of its own rather than over the last one.
   */
  async replaceWith(
    bytes: ArrayBuffer,
    ask?: () => boolean | Promise<boolean>,
    link: SceneLink | null = null,
  ): Promise<boolean> {
    const scene = await unpackScene(bytes);
    // A project is named by itself; a file has no name of its own to keep.
    const name = link?.title ?? (await newSceneName());
    if (ask && !(await ask())) return false;
    await this.replace(async () => {
      this.hooks.prepare();
      try {
        this.session.replaceScene(scene);
      } catch (err) {
        this.hooks.abandon(); // the session rolled the old scene back; so do we
        throw err;
      }
      this.hooks.adopt(scene);
      const sameProject = !!link && link.id === this.linked?.id && link.scope === this.linked?.scope;
      this.become(link, name);
      // Where the opened scene stands: what is edited while the rest of the open runs is not in its file.
      const clean = this.hooks.cleanPoint();
      const at = this.hooks.syncPoint?.();
      this.hooks.adoptReferences?.(scene.references);
      // The old scene's record goes first: it is the one thing left that says the old scene is here.
      await this.hooks.clearAutosave?.();
      await this.hooks.onSceneReplaced?.(sameProject, scene.armature, scene.savedAt);
      this.hooks.onNameChange?.();
      if (scene.look && this.hooks.look) await this.hooks.look.apply(scene.look);
      this.hooks.onSceneClean(clean);
      if (link && at !== undefined) this.hooks.onSynced?.(at, this.wholeSave());
    });
    return true;
  }

  /** Objects and triangles, as a library card or a scene project counts them. */
  private counts(): { objects: number; tris: number } {
    const meshes = this.session.getMeshes();
    return { objects: meshes.length, tris: meshes.reduce((n, m) => n + m.getNbTriangles(), 0) };
  }

  /** The card's picture; a card without one beats no entry. */
  private async thumb(): Promise<Blob | undefined> {
    try {
      return await this.hooks.captureThumb();
    } catch {
      return undefined;
    }
  }

  /**
   * Put the scene on the device's shelf. Same bytes as a saved file, so a
   * library entry can be exported later without converting anything.
   * Unlike a save this does NOT mark the scene clean: the work is still
   * live in the browser, and the autosave still owns it.
   */
  async keepOnDevice(): Promise<LibraryEntry> {
    await this.whole();
    const scene = this.serialize();
    const counts = this.counts();
    return saveToLibrary(scene, { name: this.sceneName, thumb: await this.thumb(), ...counts });
  }

  /**
   * Save to library for whoever is signed in: upload the scene as a project
   * (or re-save the one it came from, in place) - to the owner's Projects
   * with accounts off, to the account's own My projects with them on
   * (SceneProjects) - then keep a device copy under the project's id: what
   * an offline open falls back to. The scene now exists off the device, so
   * like a saved file it is marked clean, as of the moment it was packed.
   *
   * An upload that fails never loses the save: the same bytes are kept on
   * the shelf, marked unsent so the card offers the upload again, and a
   * NotUploadedError says why - an expired sign-in, no connection, a full
   * quota, or the server's refusal - and what was kept. That copy is not a
   * save: the scene still counts as unsaved, and the autosave still owns it.
   */
  async uploadToProjects(onProgress?: (text: string) => void): Promise<SceneLink> {
    if (this.uploading) throw new Error('Already saving to Projects');
    this.uploading = true;
    try {
      await this.whole();
      const generation = this.generation;
      const at = this.hooks.cleanPoint();
      const synced = this.hooks.syncPoint?.();
      // Where the scene goes, read before anything waits: a scene opened
      // while this one packs must not send these bytes to its project.
      let target = this.linked;
      const unsent = this.unsent;
      const scene = this.serialize();
      const armature = this.wholeSave();
      const presentation = this.hooks.presentation?.() ?? undefined;
      const counts = this.counts();
      const thumb = await this.thumb();
      onProgress?.('Packing the scene...');
      const bytes = await (await packScene(scene)).arrayBuffer();
      // The copy a failed save kept may have gone up from its card since:
      // then this scene is that project's, and re-saves it.
      if (!target && unsent) {
        const sent = await findSentCopy(unsent);
        if (sent?.projectId) {
          target = { id: sent.projectId, title: sent.name, ...(sent.scope ? { scope: sent.scope } : {}) };
          if (generation === this.generation) this.setLink(target);
        }
      }
      // A scene that waited on the shelf may have been renamed there; a new
      // project takes that name rather than a fresh "Sculpt <date>".
      const waiting = !target && unsent ? await getLibraryEntry(unsent) : null;
      const title = target?.title ?? waiting?.name ?? this.sceneName;
      const scope = target?.scope;
      let link: SceneLink;
      try {
        link = await uploadScene({ bytes, thumb, title, projectId: target?.id, scope, presentation, ...counts }, onProgress);
      } catch (err) {
        const why = asError(err);
        let kept: LibraryEntry | null = null;
        let keepError: Error | null = null;
        try {
          kept = await keepUnsent({ id: unsent, name: title, bytes, thumb, uploadTo: target?.id, scope, ...counts });
          if (generation === this.generation) this.setUnsent(kept.id);
        } catch (keepErr) {
          keepError = asError(keepErr);
        }
        const place = await this.place(scope).catch(() => 'Projects');
        throw new NotUploadedError(uploadFailure(err), why, kept, keepError, place);
      }
      // A full device is no reason to report a save the server has as failed.
      await cacheProjectScene(link.id, { name: link.title, bytes, thumb, scope: link.scope, ...counts }).catch(() => undefined);
      // The copy an earlier failure kept is in Projects now, newer than it was.
      if (unsent && unsent !== link.id) await deleteLibraryScene(unsent);
      if (generation === this.generation) {
        this.name = link.title;
        this.setLink(link);
        this.setUnsent(null);
        this.hooks.onSceneClean(at);
        if (synced !== undefined) this.hooks.onSynced?.(synced, armature);
      }
      return link;
    } finally {
      this.uploading = false;
    }
  }

  /**
   * Where Save to library puts this scene, as a sentence names it: My
   * projects with accounts on, Projects with them off or for a scene opened
   * through the owner tools (SceneLink.scope).
   */
  async place(scope = this.linked?.scope): Promise<string> {
    return (await libraryProjects(scope)).place;
  }

  /** The visible scene as Wavefront OBJ text. */
  objText(): string {
    return sceneToOBJ(this.session);
  }

  /** Where the active object's OBJ numbering stands (SculptSession.originalNumbering). */
  originalStatus(): OriginalNumbering {
    return this.session.originalNumbering();
  }

  /**
   * The active object's level 0 in the imported OBJ's own numbering, and
   * the file name it downloads as: `<object>.obj`. Throws, saying why,
   * when the object has no record or its topology has changed.
   */
  originalObj(): { name: string; text: string } {
    const mesh = this.session.getMesh();
    const text = this.session.exportOriginalOBJ(mesh);
    // The object's name as a file name: nothing a file system refuses.
    const base = (mesh ? this.session.getMeshName(mesh) : '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim() || 'Imported';
    return { name: `${base}.obj`, text };
  }

  /** The active object's name, as the outliner shows it ('' with none). */
  activeName(): string {
    const mesh = this.session.getMesh();
    return mesh ? this.session.getMeshName(mesh) : '';
  }

  /**
   * What File > Export OBJ writes (owner decision): the active object's
   * level 0 in the imported file's numbering when it has that record
   * (originalObj); otherwise the triangles of every object at the level
   * on screen, under a stamped name, with `stale` set when the record was
   * there but the topology has changed since the import.
   */
  exportObj(stampedName: string): { name: string; text: string; numbered: boolean; stale: boolean } {
    const status = this.originalStatus();
    if (status === 'valid') return { ...this.originalObj(), numbered: true, stale: false };
    return { name: stampedName, text: this.objText(), numbered: false, stale: status === 'stale' };
  }

  /**
   * Bring an OBJ in as a new sculptable object. `zUp` rotates DCC exports
   * (Blender and friends) to Y-up on the way in. Returns what to tell the
   * user when the file was not taken at its own size (SculptSession
   * importOBJ: a largest side past 1 cm to 10 m is fitted to 25 cm), or
   * null when it was.
   */
  async importObj(text: string, zUp: boolean, name: string): Promise<string | null> {
    return this.fitNote(await this.session.importOBJ(text, zUp, name), name);
  }

  /** Import model: any format modelImport reads, as importObj does an OBJ. */
  async importModel(format: ModelFormat, data: ArrayBuffer, zUp: boolean, name: string): Promise<string | null> {
    return this.fitNote(await this.session.importModel(format, data, zUp, name), name);
  }

  private fitNote({ fitted, largest }: { fitted: boolean; largest: number }, name: string): string | null {
    if (!fitted || !this.session.getUnits()) return null;
    return `"${name}" is ${formatLength(largest)} across read as centimetres, outside 1 cm to 10 m, so it was fitted to ${formatLength(IMPORT_SIZE)}.`;
  }
}
