import { TopMenu, type MenuItem } from './TopMenu';
import { fileMenuItems } from './menuShape';
import { keyFor } from './viewMenu';
import { recentMenuItem } from './recentMenu';
import { recordRecent } from '../../ui/recent';
import { FAIL_MS, statusToast, type StatusToast } from './statusToast';
import { downloadBlob, stampName } from '../bridge/SceneFile';
import { NotUploadedError, type FileActions } from '../bridge/FileActions';
import { AuthExpiredError, type Role, type SignInVia } from '../../admin/api';
import { DEVICE_ONLY_NOTE } from '../../ui/deviceOnly';
import { signInAgain, signInButton } from '../../ui/signIn';
import { mayStore } from '../../ui/deviceStorage';
import { askText, askWindow, tellWindow } from '../../ui/askWindow';
import { MODEL_ACCEPT, modelFormat, modelUsesZUp } from '../bridge/modelImport';

/** What a disabled device action says while the person has turned saving off. */
const SAVING_OFF = 'Saving is off. Turn it on in Edit > Preferences.';

/** How long a save waits on the sign-in probe before treating the visit as a guest's. */
const ROLE_WAIT_MS = 5000;

/**
 * The File menu: its name in the title strip, with the file commands
 * under it, and FileActions behind them. New and Open, then saving, then
 * OBJ in and out, Publish, and Close, which returns to the gallery.
 *
 * Questions are asked here, not in FileActions: a plain question box, and
 * the scene logic underneath is the same whoever asks.
 */
export class FileMenu {
  private readonly openInput: HTMLInputElement;
  private readonly importInput: HTMLInputElement;
  private zUp = false;
  /** Save file carries the reference pictures (on by default); Save to library and Publish never do. */
  private includeReferences = true;
  /** Who the page is for, by the sign-in probe; null until it has answered. */
  private role: Role | null = null;
  /** A suspended account's sentence, said when it tries to save to it. */
  private suspension = '';
  /** Whether the site has accounts: then Save to library is My projects, for anyone signed in. */
  private accounts = false;
  private resolveRole: (role: Role) => void = () => {};
  private readonly roleKnown = new Promise<Role>((resolve) => {
    this.resolveRole = resolve;
  });
  /**
   * A save found the sign-in expired. The mount asks the probe again, so
   * the forms and this menu all say so. Resolves once the probe has answered.
   */
  onSignInChange: (() => Promise<unknown> | void) | null = null;

  /** Told when the rows changed (the role became known): the shell reads them again (Studio.refreshMenus). */
  onItemsChange: (() => void) | null = null;

  constructor(
    private readonly actions: FileActions,
    /** The shell's File menu: its name in the strip; the rows are `items()`, read by the shell. */
    private readonly menu: TopMenu,
    private readonly hooks: {
      /** Close: leave for the gallery (the mode flushes the autosave and its picture first). */
      close: () => void | Promise<void>;
      /** Publish…: open the Publish window. */
      publish: () => void;
      /** Whether publishing is reachable (a sign-in has been found). */
      canPublish: () => boolean;
      /** Whether the board has pictures, for the Include references switch. */
      hasReferences?: () => boolean;
      /** Write the copy on this device now (the autosave, without its wait); false when saving on this device is off. */
      keepNow?: () => Promise<boolean>;
    },
  ) {
    // Hidden inputs are how a web page asks for a file.
    this.openInput = fileInput('.bozz', (file) => void this.openFile(file));
    this.importInput = fileInput(MODEL_ACCEPT, (file) => void this.importFile(file));
    // They stand outside the list, which the shell rebuilds.
    document.body.append(this.openInput, this.importInput);
  }

  /**
   * The File menu's rows. Save to library is for whoever can save to a
   * library; a guest has Save file, and with accounts on a way to sign in
   * to the library instead of a second item that only downloads.
   */
  items(): MenuItem[] {
    // An empty scene (no objects and no armature) has nothing to save; OBJ export needs sculpt objects.
    const full = (): boolean => !this.actions.isEmpty();
    const hasMeshes = (): boolean => this.actions.hasMeshes();
    return fileMenuItems({
      start: [
        {
          label: 'New scene',
          action: async () => {
            if (
              this.actions.atRisk() &&
              !(await askWindow({
                title: 'Start a new scene?',
                text: 'The current objects will be lost.',
                yes: 'Start new',
                danger: true,
              }))
            ) {
              return;
            }
            await this.actions.newScene();
          },
        },
        { label: 'Open…', action: () => this.openInput.click() },
        recentMenuItem(() => this.actions.atRisk()),
      ],
      save: [
        { label: 'Rename…', action: () => this.rename() },
        {
          label: 'Save file',
          enabled: full,
          action: async () => {
            const blob = await this.actions.packFile(this.includeReferences);
            downloadBlob(blob, stampName('bozz'));
            this.actions.markClean(); // this scene now exists outside the browser
            this.sayLeftOut();
          },
        },
        // The pictures stay with the person's own file; the library and Publish never get them.
        {
          label: 'Include references',
          enabled: () => this.hooks.hasReferences?.() ?? false,
          checked: () => this.includeReferences,
          toggle: (on) => (this.includeReferences = on),
        },
        // Signed in, the library is Projects on the server. Signed out it is
        // a file (owner call): browser storage does not survive a
        // reinstall, and a .bozz download - the share sheet, on an iPad -
        // does. The device shelf stays one item down, so a guest keeps
        // every way of saving they had.
        ...this.libraryItems(full),
        {
          label: 'Keep on this device',
          enabled: () => full() && mayStore(),
          hint: () => (mayStore() ? DEVICE_ONLY_NOTE : SAVING_OFF),
          action: async () => {
            const kept = await this.actions.keepOnDevice();
            recordRecent({ id: kept.id, kind: 'lib', name: kept.name, place: 'This device' });
            this.menu.note('Kept on this device');
            this.sayLeftOut();
          },
        },
      ],
      transfer: [
        { label: 'Import model…', action: () => this.importInput.click() },
        { label: 'Z-up OBJ import', checked: () => this.zUp, toggle: (on) => (this.zUp = on) },
        {
          // The active object's level 0 in the imported file's own vertex
          // and face order when it has that record (objSource.ts), else
          // the triangles of every object as before (owner decision). The
          // hint says which, before the click.
          label: 'Export OBJ',
          enabled: hasMeshes,
          hint: () => this.exportHint(),
          action: () => {
            const out = this.actions.exportObj(stampName('obj'));
            downloadBlob(new Blob([out.text], { type: 'text/plain' }), out.name);
            if (out.stale) this.menu.note('Exported without the original numbering: the topology has changed since the import.');
          },
        },
      ],
      publish: [
        {
          label: 'Publish…',
          enabled: () => this.hooks.canPublish(),
          hint: () => (this.hooks.canPublish() ? '' : 'Needs a sign-in'),
          action: () => this.hooks.publish(),
        },
      ],
      close: () => this.hooks.close(),
    });
  }

  /** Save to library for anyone who has an account or the owner's access; for a guest, the way in where the site has accounts, and nothing where it has none. */
  private libraryItems(full: () => boolean): MenuItem[] {
    // Until the sign-in has answered, nobody is known to be here: the menu shows what a guest's does.
    if (this.role === null || this.role === 'guest') {
      if (!this.accounts) return [];
      return [
        {
          label: 'Sign in to save to library',
          action: async () => {
            if (await signInAgain(undefined, 'Sign in to save to the library.')) await this.onSignInChange?.();
          },
        },
      ];
    }
    return [{ label: 'Save to library', enabled: full, hint: () => this.libraryHint(), key: keyFor('file.save'), action: () => this.saveToLibrary() }];
  }

  /**
   * The Save key (Ctrl+S). For whoever saves to a library it is Save to
   * library, as the menu's row. A guest has no library: the copy on this
   * device is written at once (it is otherwise written at most once a
   * minute), and a note says so, or says that saving on this device is off.
   */
  async save(): Promise<void> {
    if (this.actions.isEmpty()) return;
    if (this.role !== null && this.role !== 'guest') return this.saveToLibrary();
    const kept = (await this.hooks.keepNow?.()) ?? false;
    this.menu.note(kept ? 'Kept on this device' : 'Saving on this device is off. File, Save file keeps this work.');
  }

  /** After a save as a file or on this device: what of the scene it does not hold, if anything. */
  private sayLeftOut(): void {
    const left = this.actions.leftOut();
    if (left) statusToast('').fail(`The scene is saved. ${left}`);
  }

  /** File > Rename…: ask for the name, and give it to the scene. */
  private async rename(): Promise<void> {
    const name = await askText({ title: 'Rename', label: 'Name', value: this.actions.sceneName, yes: 'Rename' });
    if (name !== null) this.actions.rename(name);
  }

  get chip(): HTMLButtonElement {
    return this.menu.chip;
  }

  /**
   * The sign-in probe's answer, which decides what Save to library does;
   * with `suspension`, what a suspended account is told when it saves, and
   * `accounts`, whether the site has accounts (docs/accounts.md §7).
   */
  setRole(role: Role, suspension = '', accounts = false): void {
    this.role = role;
    this.suspension = suspension;
    this.accounts = accounts;
    this.onItemsChange?.();
    this.resolveRole(role);
    this.noteOpened();
  }

  /** The project this scene is, if it is one, goes to the top of the recent list: opened, or saved to. */
  private noteOpened(): void {
    const link = this.actions.link;
    if (link) recordRecent({ id: link.id, kind: 'scene', name: link.title, place: this.place(), ...(link.scope ? { scope: link.scope } : {}) });
  }

  /**
   * Where Save to library puts the scene, as a sentence names it: with
   * accounts on, My projects - unless the scene was opened through the
   * owner tools (a template edited from Projects), which it goes back to;
   * with them off, the owner's Projects.
   */
  private place(): string {
    return this.accounts && this.actions.link?.scope !== 'admin' ? 'My projects' : 'Projects';
  }

  /**
   * Whether Save to library sends the scene to a server for `role`: the
   * owner (with accounts off, whoever Access vouches for) or, with accounts
   * on, anyone signed in; and someone whose sign-in expired, whose save is
   * tried and kept here when it cannot go.
   */
  private uploads(role: Role): boolean {
    if (role === 'owner' || role === 'expired') return true;
    return this.accounts && (role === 'member' || role === 'moderator');
  }

  private exportHint(): string {
    if (this.actions.isEmpty()) return 'The scene is empty';
    if (!this.actions.hasMeshes()) return 'No objects to export: remesh the armature to a figure first';
    const status = this.actions.originalStatus();
    if (status === 'valid') return `Level 0 of "${this.actions.activeName()}", numbered as the imported file`;
    if (status === 'stale') return 'Every object as triangles: the topology has changed since the import';
    return 'Every object as triangles, at the level on screen';
  }

  private libraryHint(): string {
    if (this.actions.isEmpty()) return 'The scene is empty: add an object first';
    if (this.role === 'expired') return 'Your sign-in has expired: keeps it on this device until you sign in again';
    if (this.role === 'suspended') return 'Your account is suspended: downloads a .bozz file to keep';
    if (!this.role || !this.uploads(this.role)) return 'Downloads a .bozz file to keep';
    const link = this.actions.link;
    if (link) return `Updates "${link.title}" in ${this.place()}`;
    return this.accounts ? 'Saves to My projects, where only you see it' : 'Uploads to Projects, as a private scene';
  }

  /**
   * Save to library: an upload for whoever saves to a server here - the
   * owner's Projects with accounts off, the account's own My projects with
   * them on - with its progress shown until it ends; a .bozz download for
   * everyone else, a suspended account told why it gets one. Someone whose
   * sign-in expired is still signed in on this device: the upload is tried
   * (the session may have been renewed meanwhile), and when it cannot go
   * the scene is kept on this device and the notice offers Sign in again,
   * as it says a full quota. A failed upload never ends at an error alone.
   * Signed in again in the dialog, the save goes again by itself, once the
   * probe has said who the page is for now.
   */
  async saveToLibrary(): Promise<void> {
    const role =
      this.role ??
      (await Promise.race([
        this.roleKnown,
        new Promise<Role>((resolve) => window.setTimeout(() => resolve('guest'), ROLE_WAIT_MS)),
      ]));
    if (!this.uploads(role)) {
      downloadBlob(await this.actions.pack(), stampName('bozz'));
      this.actions.markClean(); // this scene now exists outside the browser
      // A suspended account keeps nothing new, and is told why, with no
      // sign-in offered: signing in again would not lift it.
      if (role === 'suspended') statusToast('').fail(`${this.suspension} The scene was saved as a .bozz file instead.`);
      else this.menu.note('Saved as a .bozz file');
      this.sayLeftOut();
      return;
    }
    const place = this.place();
    if (this.actions.isUploading()) {
      this.menu.note(`Already saving to ${place}`);
      return;
    }
    const status = statusToast(`Saving to ${place}...`);
    try {
      const link = await this.actions.uploadToProjects((text) => status.set(text));
      const left = this.actions.leftOut();
      status.done(`Saved to ${place}: ${link.title}${left ? `. ${left}` : ''}`, left ? FAIL_MS : undefined);
      this.noteOpened();
      if (role === 'expired') void this.onSignInChange?.();
    } catch (err) {
      // A sign-in the probe already found expired is the account's (with
      // accounts on), whatever the owner route answered: the dialog first.
      reportNotUploaded(
        status,
        err,
        async () => {
          await this.onSignInChange?.();
          await this.saveToLibrary();
        },
        role === 'expired' ? 'session' : undefined,
      );
      if (err instanceof NotUploadedError && err.reason === 'expired') void this.onSignInChange?.();
    }
  }

  isOpen(): boolean {
    return this.menu.isOpen();
  }

  open(): void {
    this.menu.open();
  }

  close(): void {
    this.menu.close();
  }

  /**
   * Open a .bozz file the user picked (also the path the tests drive). The
   * question comes after the unpack - a corrupt file costs no dialog - and
   * only when there is something to lose.
   */
  async openFile(file: File): Promise<boolean> {
    try {
      return await this.actions.replaceWith(
        await file.arrayBuffer(),
        () =>
          !this.actions.atRisk() ||
          askWindow({
            title: `Open ${file.name}?`,
            text: 'The current objects will be replaced.',
            yes: 'Replace',
            danger: true,
          }),
      );
    } catch (err) {
      void tellWindow({ title: 'That file did not open', text: err instanceof Error ? err.message : String(err) });
      return false;
    }
  }

  /** Import a model (.obj, .glb, .gltf, .stl, .ply) as a new object, named after the file. */
  async importFile(file: File): Promise<void> {
    try {
      const format = modelFormat(file.name);
      if (!format) throw new Error(`"${file.name}" is not a model Sculpt reads. Use .obj, .glb, .stl or .ply.`);
      const name = file.name.replace(/\.(obj|glb|gltf|stl|ply)$/i, '').trim() || 'Imported';
      const zUp = this.zUp && modelUsesZUp(format);
      const note =
        format === 'obj'
          ? await this.actions.importObj(await file.text(), zUp, name)
          : await this.actions.importModel(format, await file.arrayBuffer(), zUp, name);
      if (note) statusToast('').done(note);
    } catch (err) {
      void tellWindow({ title: 'That file did not import', text: err instanceof Error ? err.message : String(err) });
    }
  }

  /** Whether OBJ imports are rotated from Z-up (the menu's toggle). */
  importsZUp(): boolean {
    return this.zUp;
  }

  dispose(): void {
    this.openInput.remove();
    this.importInput.remove();
  }
}

/**
 * How a Save to library that did not upload ended, on its notice: what was
 * kept and where, and the next step - Sign in again, a connection, or the
 * server's own words. `signedIn` hears a sign-in that ended well in the
 * sign-in dialog; `viaOverride` says which sign-in to renew when
 * the caller knows better than the error (ui/signIn).
 */
export function reportNotUploaded(
  status: StatusToast,
  err: unknown,
  signedIn?: () => unknown,
  viaOverride?: SignInVia,
): void {
  if (!(err instanceof NotUploadedError)) {
    const why = err instanceof Error ? err.message : String(err);
    status.fail(`Not saved to Projects: ${why}. The scene is still here; Save file or Keep on this device keeps a copy.`);
    return;
  }
  const place = err.place;
  // Which sign-in ran out decides how it is renewed: the account's in the
  // dialog, here; Access's through its login and back (ui/signIn).
  const via = viaOverride ?? (err.why instanceof AuthExpiredError ? err.why.via : undefined);
  const signIn =
    err.reason === 'expired'
      ? signInButton('', (ok) => (ok ? void signedIn?.() : undefined), 'Sign in again', via)
      : undefined;
  if (!err.kept) {
    // Nothing on the shelf either: the autosave still holds the scene, and
    // a file is the copy that does not depend on this device's storage.
    const lost = `this device could not keep a copy (${err.keepError?.message ?? 'storage refused'}). Save file keeps one`;
    const head =
      err.reason === 'expired'
        ? 'Your sign-in has expired'
        : err.reason === 'offline'
          ? 'No connection'
          : err.reason === 'suspended' || err.reason === 'full'
            ? err.why.message.replace(/\.$/, '')
            : `Not saved to ${place}: ${err.why.message}`;
    status.fail(`${head}, and ${lost}.`, signIn);
    return;
  }
  if (err.reason === 'expired') {
    status.fail('Your sign-in has expired. Saved on this device.', signIn);
  } else if (err.reason === 'suspended') {
    // Said as the server's refusal is: no sign-in would lift it.
    status.fail(`${err.why.message} Saved on this device.`);
  } else if (err.reason === 'full') {
    // The server's numbers (docs/accounts.md §7): "Your storage is full (248 of 250 MB)".
    status.fail(`${err.why.message}. Saved on this device; make room in ${place}, then use Upload to ${place} on its card.`);
  } else if (err.reason === 'offline') {
    status.fail(`No connection. Saved on this device; use Upload to ${place} when you are online.`);
  } else {
    status.fail(`Not saved to ${place}: ${err.why.message}. Saved on this device; Upload to ${place} tries again.`);
  }
}

function fileInput(accept: string, onFile: (file: File) => void): HTMLInputElement {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = accept;
  input.hidden = true;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    input.value = '';
    if (file) onFile(file);
  });
  return input;
}
