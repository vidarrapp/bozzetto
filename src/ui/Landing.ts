/**
 * Landing gallery. Lists the site's templates from `/api/projects` as cards
 * (docs/accounts.md §5), each badged Template: a model or a timelapse plays
 * in the viewer (`?tl=<id>`), and a scene opens in Sculpt as a copy
 * (`?sculpt=1&template=<id>`), belonging to no project, so saving it makes
 * something of your own. The bundled demo is always offered, even before
 * the db has any projects (or when the API isn't reachable, e.g. plain
 * `vite dev`).
 *
 * For the owner (the Access probe answers, or with accounts on the
 * owner's account) the list comes from `/admin/api/projects` instead: the
 * templates and the owner's own work.
 * Private projects show with a Private badge and a toggle, whose Public
 * makes a template, and the owner's own scenes saved to the library from
 * Sculpt sit beside the device's own shelf, opening in Sculpt as
 * themselves (`?sculpt=1&project=<id>`); a template opens as a copy for the
 * owner too, and is edited from Projects. An owner whose sign-in has
 * expired gets a guest's gallery and Log in, as that is what the server
 * will answer, told once that the sign-in expired.
 *
 * With accounts on (docs/accounts.md §7) the title strip (ui/pageNav) has the account at the right: Sign
 * in for a guest, which opens the sign-in dialog over the gallery; My
 * projects and the @handle menu signed in, and Owner tools for the owner
 * (ui/account/menu). Community, first in the row for everyone, leads to
 * members' shared work (`/?community`, §13). The foot links the legal pages.
 */

import { div } from './dom';
import {
  AuthExpiredError,
  api,
  checkSignIn,
  mediaPath,
  roleOf,
  setThumbSrc,
  takeExpiryNotice,
  uploadFailure,
  VISIBILITY_HINT,
  type ProjectSummary,
  type SignIn,
  type Visibility,
} from '../admin/api';
import { apiJson } from '../net/origin';
import { pageNav } from './pageNav';
import { DEVICE_ONLY_NOTE } from './deviceOnly';
import { importObj, inProject, startArmature, startSculpt } from './startWork';
import { replaceText, workAtRisk } from './workAtRisk';
import { signInButton } from './signIn';
import { failNotice } from '../sculpt/ui/statusToast';
import { openAfterAsking } from './openToken';
import { askWindow, tellWindow } from './askWindow';
import { legalFoot } from './legalFoot';
import { suspensionText } from '../net/account';
import { defaultSceneName } from './sceneState';

export async function renderLanding(app: HTMLElement): Promise<void> {
  document.documentElement.classList.add('is-page');
  app.classList.add('app--landing', 'page-scroll');
  app.innerHTML = `
    <div class="landing">
      <header class="landing__head">
        <div>
          <h1 class="landing__title"><img class="landing__logo" src="/assets/bozzetto-logotype.svg" alt="Bozzetto" /></h1>
          <p class="landing__tagline">Pose, sculpt &amp; present</p>
        </div>

      </header>
      <div class="landing__grid" id="landing-grid"></div>
    </div>`;

  const grid = app.querySelector<HTMLElement>('#landing-grid');
  if (!grid) return;

  // The title strip (ui/pageNav) is the page's one main menu, as in the
  // workspaces: File, View, Help, the page's name, and the account at the right.
  const nav = pageNav('gallery', 'Gallery');
  const signIn: SignIn = await checkSignIn().catch(() => ({ email: null, expired: false }));
  const admin = roleOf(signIn) === 'owner';
  // A sign-in from the gallery (the strip, the expiry line): the page draws
  // itself again for whoever it is for now.
  const again = (): void => void renderLanding(app);
  nav.fill(signIn, again);
  if (signIn.accounts) app.querySelector('.landing')?.appendChild(legalFoot());
  if (signIn.suspended) {
    // Every time, while it lasts: nothing of the account answers until the
    // owner lifts it, and no sign-in would.
    const note = document.createElement('p');
    note.className = 'landing__notice landing__notice--suspended';
    note.textContent = suspensionText(signIn.suspended.reason);
    app.querySelector('.landing__head > div')?.appendChild(note);
  }
  if (takeDeletedNotice()) {
    // Once, after Delete account finished: the gallery is a guest's now.
    const note = document.createElement('p');
    note.className = 'landing__notice';
    note.textContent = 'Your account has been deleted, with everything in it.';
    app.querySelector('.landing__head > div')?.appendChild(note);
  } else if (signIn.expired && takeExpiryNotice()) {
    // Once, in the heading's quiet voice: the chip says the rest. With
    // accounts on, Sign in again opens the dialog here.
    const note = document.createElement('p');
    note.className = 'landing__notice';
    note.append('Your sign-in has expired. ', signInButton('landing__signin', (ok) => (ok ? again() : undefined)));
    app.querySelector('.landing__head > div')?.appendChild(note);
  }

  // Published projects come from the site. The owner gets the full list,
  // private projects and scenes included; if it cannot be had (offline with
  // nothing cached) the public one stands in, and the page is a guest's.
  const owned = admin ? await apiJson<ProjectSummary[]>('/admin/api/projects') : null;
  const projects: ProjectSummary[] = owned ?? (await apiJson<ProjectSummary[]>('/api/projects')) ?? [];
  const owner = owned !== null;

  // The first tile starts new work, for everyone: it used to be a guest's
  // top-row "Sculpt" chip, and the tile read much clearer (owner call
  // before showing the app around). It doubles as the empty state - a
  // gallery with nothing in it still leads with the way to make
  // something. Armature mode is everyone's too now (owner call), so the
  // tile asks which of the two to start rather than going straight in.
  // Signed in, Create timelapse saves to the library rather than only
  // exporting a file (the uploader's signed-in mode, src/create/main.ts),
  // and its line in the menu says where. Suspended or expired, the uploader
  // is a guest's, so the menu is too.
  const role = roleOf(signIn);
  const signedIn = role === 'owner' || role === 'moderator' || role === 'member';
  grid.appendChild(createCard(signedIn ? (signIn.accounts ? 'My projects' : 'Projects') : null, admin));

  // Then work in progress: the sculpt autosave lives in this browser, so it
  // is not a project the API knows about, but it is the thing most worth
  // getting back to. An armature in progress sits beside it.
  //
  // A scene that is a project (saved to the library, or opened from it) is one thing on this page,
  // whichever copies hold it: the autosave on this device, the device's own copy of the project, the
  // project on the server. Its card is the project's, under the name it was saved with; when the
  // autosave has edits the project lacks, the card opens the autosave (the newer of the two) and
  // says so. The autosave gets a card of its own only when no project's card stands for it.
  const savesHere = admin || signIn.expired || (signIn.accounts === true && !!signIn.me && !signIn.suspended);
  const listed = new Set(projects.map((p) => p.id));
  const live = await liveScene(projects);
  const inProgress = live.alone ? await sculptCard() : null;
  if (inProgress) grid.appendChild(inProgress);
  // Saved to the library from its card, for whoever saves to a server here:
  // the owner, or anyone signed in with accounts on (docs/accounts.md §7).
  const armatureInProgress = await armatureCard({ uploads: savesHere, accounts: signIn.accounts === true, expired: signIn.expired, titles: live.titles });
  if (armatureInProgress) grid.appendChild(armatureInProgress);

  // Then the shelf: scenes explicitly saved on this device, newest first.
  // They sit before the published projects because they are yours and
  // one tap from being opened. A device copy of a scene the list already
  // shows is left out: the project's own card stands for it.
  // What opening a scene would replace: work in progress that exists nowhere else.
  const risk = await workAtRisk();
  const riskKeepingArmature = await workAtRisk(true);
  const asking = (projectId?: string): string | null => replaceText(projectId && live.project?.id === projectId ? riskKeepingArmature : risk, true);
  const libraryOpts = { owner, listed, expired: signIn.expired, accounts: signIn.accounts === true, signedIn: !!signIn.me, live, asking };
  for (const c of await libraryCards(() => void renderLanding(app), libraryOpts)) {
    grid.appendChild(c);
  }

  // Then scenes: the templates, which open as copies, and for the owner
  // the library kept on the server - and after them the models and
  // timelapses.
  for (const p of projects.filter((p) => p.mode === 'scene')) {
    grid.appendChild(sceneCard(p, { owner, ask: asking(p.id), live }));
  }
  // Armatures: a template opens in Armature mode as a copy, the owner's
  // own as itself. The viewer does not play them.
  const armatureHere = (await import('../armature/persist').then((m) => m.armatureSafe()).catch(() => null)) === false;
  for (const p of projects.filter((p) => p.mode === 'armature')) {
    grid.appendChild(armatureProjectCard(p, { owner, hasUnsavedWork: armatureHere }));
  }
  // Only projects with frames are shown publicly; empties live in the editor.
  for (const p of projects.filter((p) => p.mode !== 'scene' && p.mode !== 'armature' && p.frameCount > 0)) {
    grid.appendChild(owner ? ownerCard(p) : card(p));
  }
}

/**
 * The Create tile: a plus that opens the choice of how to start (owner
 * calls: the ways to start work sit here, and the uploader moved in from
 * the top row, which keeps to Install and the sign-in). `savesTo` is where
 * the signed-in uploader saves (My projects, or Projects with accounts
 * off), null for a guest's, which only exports.
 */
function createCard(savesTo: string | null, owner: boolean): HTMLElement {
  const a = document.createElement('a');
  a.className = 'card card--new';
  a.href = '/?sculpt=1';
  a.innerHTML =
    '<div><div class="card--new__plus" aria-hidden="true"></div>' +
    '<div class="card--new__label">Create</div></div>';
  a.addEventListener('click', (e) => {
    e.preventDefault();
    openCreateChooser(savesTo, owner);
  });
  return a;
}

/**
 * The ways to start, in a small dialog over the gallery, stacked buttons of
 * the same width: a new scene, a new armature, a model from another app
 * opened in Sculpt as a new scene, and the uploader for frames made
 * elsewhere (owner call). Import model is everyone's, as File > Import model
 * is in Sculpt: nothing about it needs an account. Create timelapse is
 * the owner's alone for now (timelapses are not offered to users, see
 * PRODUCT.md); everyone else sees the other three. New scene is the one
 * recommended choice, in lime.
 */
function openCreateChooser(savesTo: string | null, owner: boolean): void {
  const overlay = document.createElement('div');
  overlay.className = 'install-overlay create-overlay';
  const timelapseHint = savesTo
    ? `OBJ or GLB frames from another app, as a timelapse or a model, saved to ${savesTo}.`
    : 'OBJ or GLB frames from another app, played back as a timelapse or a model. Nothing is uploaded.';
  overlay.innerHTML = `
    <div class="install-card create-card" role="dialog" aria-modal="true" aria-label="Create">
      <button type="button" class="install-close" aria-label="Close">×</button>
      <h2>Create</h2>
      <div class="create-choices">
        <button type="button" class="create-choice create-choice--recommended" data-kind="sculpt">
          <span class="create-choice__title">New scene</span>
          <span class="create-choice__hint">Sculpt and paint, starting from a shape or a base mesh.</span>
        </button>
        <button type="button" class="create-choice" data-kind="armature">
          <span class="create-choice__title">New armature</span>
          <span class="create-choice__hint">A posable figure to reference, or to send to Sculpt as a base.</span>
        </button>
        <button type="button" class="create-choice" data-kind="obj">
          <span class="create-choice__title">Import model</span>
          <span class="create-choice__hint">One .obj, .glb, .stl or .ply file from another app, opened in Sculpt as a new scene.</span>
        </button>
        ${owner ? `<button type="button" class="create-choice" data-kind="timelapse">
          <span class="create-choice__title">Create timelapse</span>
          <span class="create-choice__hint"></span>
        </button>` : ''}
      </div>
      <input type="file" class="create-obj-input" accept=".obj,.glb,.gltf,.stl,.ply" hidden />
    </div>`;
  const tlHint = overlay.querySelector<HTMLElement>('[data-kind="timelapse"] .create-choice__hint');
  if (tlHint) tlHint.textContent = timelapseHint;
  const close = (): void => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') close();
  };
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  overlay.querySelector('.install-close')?.addEventListener('click', close);
  overlay.querySelector('[data-kind="sculpt"]')?.addEventListener('click', () => void startSculpt());
  overlay.querySelector('[data-kind="armature"]')?.addEventListener('click', () => void startArmature());
  const objInput = overlay.querySelector<HTMLInputElement>('.create-obj-input')!;
  overlay.querySelector('[data-kind="obj"]')?.addEventListener('click', () => objInput.click());
  objInput.addEventListener('change', () => {
    const file = objInput.files?.[0];
    objInput.value = '';
    if (file) void importObj(file);
  });
  overlay.querySelector('[data-kind="timelapse"]')?.addEventListener('click', () => {
    window.location.href = '/create/';
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(overlay);
}

/**
 * The armature in progress on this device, if there is one. For whoever
 * saves to a server here it offers Save to library (owner request: the
 * card's upload, as the mode's File menu has it), to the project it came
 * from or was last saved to, else a new one; for a guest, the .armature
 * file the mode's Save writes.
 */
async function armatureCard(opts: { uploads: boolean; accounts: boolean; expired: boolean; titles: Map<string, string> }): Promise<HTMLElement | null> {
  let file: Awaited<ReturnType<typeof import('../armature/persist').loadArmature>>;
  try {
    const store = await import('../armature/persist');
    file = await store.loadArmature();
  } catch {
    return null;
  }
  if (!file) return null;
  const rec = file;
  const card = div('card card--sculpt card--armature');
  // The picture is taken on the way out of the mode, as the sculpt card's
  // is; an armature not yet left that way has none.
  const url = file.thumb instanceof Blob ? URL.createObjectURL(file.thumb) : null;
  const picture = url
    ? `<img class="card__img-blur" aria-hidden="true" alt="" draggable="false" src="${url}" />
      <img class="card__img" alt="" draggable="false" src="${url}" />`
    : ''; // no picture: the gradient placeholder stands in
  card.innerHTML = `
    <a class="card__thumb" href="/?armature=1">
      ${picture}
      <span class="card__badge">In progress</span>
    </a>
    <div class="card__body">
      <a class="card__title card__link" href="/?armature=1"></a>
      <span class="card__meta"></span>
      <span class="card__note"></span>
    </div>`;
  // A saved armature is called what its project is called now, not what the autosave last heard.
  const named = (): string | null => (rec.project ? (opts.titles.get(rec.project.id) ?? rec.project.title) : null);
  card.querySelector<HTMLElement>('.card__title')!.textContent =
    named() ?? (rec.name && rec.name !== 'Armature' ? rec.name : rec.savedAt ? defaultSceneName(new Date(rec.savedAt)) : 'Your armature');
  const note = card.querySelector<HTMLElement>('.card__note')!;
  const where = (): string => (opts.accounts && rec.project?.scope !== 'admin' ? 'My projects' : 'Projects');
  // "Latest on this device" is said only when it is true: the record has edits its project lacks.
  const paintNote = (): void => {
    note.textContent = rec.project ? `In ${where()} as "${named()}"${rec.synced ? '.' : '; the latest pose is on this device.'}` : DEVICE_ONLY_NOTE;
  };
  paintNote();
  const meta = card.querySelector<HTMLElement>('.card__meta')!;
  const posed = Object.keys(file.state.pose ?? {}).length;
  meta.textContent = `${posed} joint${posed === 1 ? '' : 's'} posed · ${ago(file.savedAt)}`;
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'card__action card__upload';
  const label = (): string => (opts.uploads ? 'Save to library' : 'Save file');
  b.textContent = label();
  b.title = opts.uploads ? (rec.project ? `Updates "${rec.project.title}" in ${where()}` : `Saves it to ${where()}`) : 'Downloads a .armature file to keep';
  b.addEventListener('click', () => {
    b.disabled = true;
    void (async () => {
      const [project, files, store] = await Promise.all([import('../armature/project'), import('../armature/file'), import('../armature/persist')]);
      if (!opts.uploads) {
        const { downloadBlob } = await import('./download');
        downloadBlob(files.packArmature(rec), files.armatureStamp());
        return;
      }
      const link = await project.uploadKeptArmature(rec, (text) => {
        b.textContent = text;
      });
      rec.project = link;
      rec.synced = true;
      // The autosave learns its project, so the mode saves back to it too: it is the project's as saved.
      const now = await store.loadArmature();
      if (now) await store.saveArmature({ ...now, project: link, synced: true });
      paintNote();
      b.textContent = `Saved to ${where()}`;
    })()
      .catch((err: unknown) => {
        b.textContent = label();
        const reason = uploadFailure(err);
        const why = err instanceof Error ? err.message : String(err);
        if (reason === 'expired') {
          const retry = (ok: boolean): void => {
            if (ok && b.isConnected) b.click();
          };
          const via = opts.expired ? 'session' : err instanceof AuthExpiredError ? err.via : undefined;
          failNotice('Your sign-in has expired. The armature stays on this device.', signInButton('', retry, 'Sign in again', via));
        } else if (reason === 'offline') {
          failNotice(`No connection. The armature stays on this device; try again when you are online.`);
        } else {
          failNotice(`Not saved to ${where()}: ${why.replace(/\.$/, '')}. The armature stays on this device.`);
        }
      })
      .finally(() => {
        b.disabled = false;
      });
  });
  card.querySelector<HTMLElement>('.card__body')!.appendChild(b);
  return card;
}

/** What the page knows of the scene in progress on this device, and how it stands to the projects shown (see renderLanding). */
interface Live {
  /** The autosave's own status; null when the device keeps none. */
  status: Awaited<ReturnType<typeof import('../sculpt/bridge/ScenePersist').loadSceneStatus>>;
  /** The project a card on this page stands for the autosave of; null when it has none (it is its own card). */
  project: { id: string; title: string } | null;
  /** The autosave has edits that project does not: the project's card opens the autosave, the newer of the two. */
  newer: boolean;
  /** No project's card stands for the autosave, so it gets a card of its own. */
  alone: boolean;
  /** The current name of each project this page names, by id: the server's, or the device copy's. */
  titles: Map<string, string>;
}

const NO_LIVE: Live = { status: null, project: null, newer: false, alone: true, titles: new Map() };

/** The note on a project's card whose newest copy is the autosave. */
const newerNote = (where: string): string => `Latest on this device: edited since it was saved to ${where}.`;

/**
 * Relate the autosave to the cards. One project has one card whichever copies hold it: the server's
 * (for the owner's list), else this device's own copy of it. The autosave stands in a project's card
 * when it is linked to that project and no failed upload's copy is waiting (that has its own card).
 * Titles come from the project, never from the autosave's link, which is only as new as its last save:
 * a project renamed since (here or elsewhere) is called what it is called now.
 */
async function liveScene(projects: ProjectSummary[]): Promise<Live> {
  try {
    const store = await import('../sculpt/bridge/ScenePersist');
    const lib = await import('../sculpt/bridge/SceneLibrary');
    const entries = await lib.listLibrary().catch(() => []);
    const titles = new Map<string, string>();
    for (const e of entries) if (e.projectId) titles.set(e.projectId, e.name);
    for (const p of projects) if (p.title) titles.set(p.id, p.title);
    if (!(await store.hasSavedScene())) return { ...NO_LIVE, titles };
    const status = await store.loadSceneStatus();
    const link = status?.project;
    // A template is nobody's project card: the owner editing one as itself keeps the autosave's card.
    const card =
      !!link &&
      !status.unsent &&
      (projects.some((p) => p.id === link.id && p.mode === 'scene' && !p.template) || entries.some((e) => e.projectId === link.id && !e.unsent));
    if (!status || !link || !card) return { status, project: null, newer: false, alone: true, titles };
    return { status, project: { id: link.id, title: titles.get(link.id) ?? link.title }, newer: !status.synced, alone: false, titles };
  } catch {
    return NO_LIVE;
  }
}

/**
 * The unfinished sculpt sitting in this browser's storage, as a card.
 * Clicking goes straight back in, where the autosave restores the geometry.
 *
 * The SCENE decides whether there is a card; the snapshot only decides
 * whether it has a picture and a caption. The snapshot is written on the
 * way out through the gallery link, so every other exit - a reload, a
 * closed tab, iOS evicting the page - left work with no way back to it
 * from here.
 *
 * Work saved to the library and not touched since has no card: the
 * project's stands for it (inProject). Edited after that save, the card
 * comes back, named for what it is - unsaved changes to that project.
 */
async function sculptCard(): Promise<HTMLElement | null> {
  let snap: Awaited<ReturnType<typeof import('../sculpt/bridge/ScenePersist').loadSculptSnapshot>>;
  let status: Awaited<ReturnType<typeof import('../sculpt/bridge/ScenePersist').loadSceneStatus>>;
  try {
    // Imported lazily: the landing page should not pull in sculpt code just
    // to discover there is nothing saved.
    const store = await import('../sculpt/bridge/ScenePersist');
    if (!(await store.hasSavedScene())) return null;
    if (await inProject(store)) return null;
    status = await store.loadSceneStatus();
    snap = await store.loadSculptSnapshot();
  } catch {
    return null; // storage blocked, or the module failed to load
  }

  const a = document.createElement('a');
  a.className = 'card card--sculpt';
  a.href = '/?sculpt=1';
  const url = snap ? URL.createObjectURL(snap.thumb) : null;
  const picture = url
    ? `<img class="card__img-blur" aria-hidden="true" alt="" draggable="false" src="${url}" />
      <img class="card__img" alt="" draggable="false" src="${url}" />`
    : ''; // no snapshot: the gradient placeholder stands in
  a.innerHTML = `
    <div class="card__thumb">
      ${picture}
      <span class="card__badge">In progress</span>
    </div>
    <div class="card__body">
      <span class="card__title"></span>
      <span class="card__meta"></span>
      <span class="card__note"></span>
    </div>`;
  // The scene's own name, as the strip shows it; a record from before names is "Your sculpt".
  a.querySelector<HTMLElement>('.card__title')!.textContent = status?.name ?? (status?.savedAt ? defaultSceneName(new Date(status.savedAt)) : 'Your sculpt');
  // Changes made since the scene was saved to its project. Not for a save
  // that could not upload: that card is as it always was, beside the copy
  // the save kept.
  if (status?.project && !status.synced && !status.unsent) {
    a.querySelector<HTMLElement>('.card__title')!.textContent = `Unsaved changes to "${status.project.title}"`;
  }
  // The autosave is browser storage like the shelf, and goes the same way
  // with a reinstall - however often it is written.
  a.querySelector<HTMLElement>('.card__note')!.textContent = DEVICE_ONLY_NOTE;
  const meta = a.querySelector<HTMLElement>('.card__meta')!;
  if (snap) {
    const objects = `${snap.objects} object${snap.objects === 1 ? '' : 's'}`;
    meta.textContent = `${objects} · ${snap.tris.toLocaleString('en-US')} tris · ${ago(snap.savedAt)}`;
  } else {
    meta.textContent = 'Saved on this device';
  }
  return a;
}

/** Where Account's Delete account leaves its word for the gallery it ends on. */
const DELETED_KEY = 'bozzetto-account-deleted';

/** Say, once, on the next gallery, that the account was deleted (Account's Delete account). */
export function noteAccountDeleted(): void {
  try {
    sessionStorage.setItem(DELETED_KEY, '1');
  } catch {
    // Not said, then: the gallery is a guest's either way.
  }
}

function takeDeletedNotice(): boolean {
  try {
    const said = sessionStorage.getItem(DELETED_KEY) !== null;
    sessionStorage.removeItem(DELETED_KEY);
    return said;
  } catch {
    return false;
  }
}

/**
 * The local library: sculpts explicitly saved on this device. Unlike the
 * in-progress card these are a shelf you put things on, so each one can be
 * renamed and thrown away, which means the card cannot be a bare <a> - a
 * link with buttons inside it is neither valid nor operable.
 *
 * Two kinds sit on the shelf. A scene kept only here says so, in the words
 * every device-only copy uses, and for the owner offers Upload to Projects
 * - with accounts on, Upload to My projects, for anyone signed in. A
 * device copy of a project (projectId set) is the cache Save to library
 * keeps for offline opens; the owner's list shows the project itself, so
 * the copy appears only when that list could not be had, marked In
 * Projects (In My projects).
 */
async function libraryCards(
  onChange: () => void,
  opts: {
    owner: boolean;
    listed: Set<string>;
    expired: boolean;
    accounts: boolean;
    signedIn: boolean;
    live: Live;
    /** What opening a scene would replace, in words, or null when nothing would be lost (a project's id: its own armature stays). */
    asking: (projectId?: string) => string | null;
  },
): Promise<HTMLElement[]> {
  let lib: typeof import('../sculpt/bridge/SceneLibrary');
  let entries: Awaited<ReturnType<typeof import('../sculpt/bridge/SceneLibrary').listLibrary>>;
  try {
    lib = await import('../sculpt/bridge/SceneLibrary');
    entries = await lib.listLibrary();
  } catch {
    return []; // storage blocked, or the module failed to load
  }
  const seen = new Set<string>();
  const shown = entries.filter((e) => {
    if (!e.projectId) return true;
    // The project's own card is on the page: its copy here would be a twin.
    if (opts.listed.has(e.projectId)) return false;
    // One card per project, the newest copy, should an interrupted upload
    // ever have left two.
    if (seen.has(e.projectId)) return false;
    seen.add(e.projectId);
    return true;
  });
  return shown.map((e) => {
    // A project's copy reads as In Projects - unless the owner's full list
    // leaves it out, which means it was deleted elsewhere. Then the copy is
    // all there is, and it is offered as what it now is: a scene on this
    // device only. (Missing from the public list proves nothing: it may
    // simply be private.) A copy a failed save kept says that, and offers
    // the upload again to whoever has the gallery, since it was the
    // owner's save: an expired sign-in is told so when it is tapped.
    const inProjects = !!e.projectId && !opts.owner;
    // Where its project is, or where an upload sends it: with accounts on,
    // My projects, unless it is the owner tools' (a template edited from
    // Projects, SceneLink.scope).
    let scope = e.scope;
    const place = (): string => (opts.accounts && scope !== 'admin' ? 'My projects' : 'Projects');
    // The key changes when an upload turns this card into a project's copy.
    let key = e.id;
    const card = div('card card--library');
    const url = e.thumb ? URL.createObjectURL(e.thumb) : null;
    const picture = url
      ? `<img class="card__img-blur" aria-hidden="true" alt="" draggable="false" src="${url}" />
        <img class="card__img" alt="" draggable="false" src="${url}" />`
      : '';
    card.innerHTML = `
      <a class="card__thumb">
        ${picture}
        <span class="card__badge"></span>
      </a>
      <div class="card__body">
        <span class="card__title" tabindex="0" title="Double-click to rename"></span>
        <span class="card__meta"></span>
      </div>
      <button class="card__trash" type="button" aria-label="Delete this scene">Delete</button>`;
    const thumb = card.querySelector<HTMLAnchorElement>('.card__thumb')!;
    const badge = card.querySelector<HTMLElement>('.card__badge')!;
    const body = card.querySelector<HTMLElement>('.card__body')!;
    // A copy of a project opens as the project does, from the server with
    // this copy as the fallback; a device-only scene opens from here.
    const markInProjects = (projectId: string): void => {
      card.classList.add('card--uploaded');
      badge.textContent = `In ${place()}`;
      thumb.href = `/?sculpt=1&project=${encodeURIComponent(projectId)}${scope === 'admin' ? '&scope=admin' : ''}`;
    };
    // The autosave holds edits this project lacks: the card is the project's, and it opens that newer copy.
    const newer = !!e.projectId && opts.live.newer && opts.live.project?.id === e.projectId;
    if (inProjects) {
      markInProjects(e.projectId!);
      if (newer) {
        thumb.href = '/?sculpt=1';
        badge.textContent = 'In progress';
        const note = document.createElement('span');
        note.className = 'card__note';
        note.textContent = newerNote(place());
        body.appendChild(note);
      }
    } else {
      badge.textContent = e.unsent ? 'Not uploaded' : 'Saved';
      thumb.href = `/?sculpt=1&lib=${encodeURIComponent(e.id)}`;
      const note = document.createElement('span');
      note.className = 'card__note';
      note.textContent = DEVICE_ONLY_NOTE;
      body.appendChild(note);
      if (opts.owner || e.unsent || (opts.accounts && opts.signedIn)) body.appendChild(uploadButton());
    }

    /**
     * Upload to Projects (with accounts on, My projects): the stored bytes
     * as they are, then this card becomes the project's copy. An unsent
     * re-save updates its project. A failed upload leaves the card as it
     * was - the scene is still here - and says what to do next.
     */
    function uploadButton(): HTMLButtonElement {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'card__action card__upload';
      b.textContent = `Upload to ${place()}`;
      b.addEventListener('click', () => {
        b.disabled = true;
        void (async () => {
          const bytes = await lib.loadLibraryBytes(key);
          if (!bytes) throw new Error('This scene could not be read from the device');
          const { uploadScene } = await import('../sculpt/bridge/SceneProjects');
          const link = await uploadScene(
            { bytes, title: e.name, objects: e.objects, tris: e.tris, thumb: e.thumb, projectId: e.uploadTo, scope },
            (text) => {
              b.textContent = text;
            },
          );
          const moved = await lib.markUploaded(key, link.id, link.title, link.scope);
          key = moved?.id ?? key;
          scope = link.scope;
          body.querySelector('.card__note')?.remove();
          b.remove();
          markInProjects(link.id);
        })().catch((err: unknown) => {
          b.disabled = false;
          b.textContent = `Upload to ${place()}`;
          const reason = uploadFailure(err);
          if (reason === 'expired') {
            // Signed in again in the dialog (accounts on), the upload goes again.
            const retry = (ok: boolean): void => {
              if (ok && b.isConnected) b.click();
            };
            // A sign-in the probe found expired is the account's (with
            // accounts on), whatever the owner route answered.
            const via = opts.expired ? 'session' : err instanceof AuthExpiredError ? err.via : undefined;
            failNotice('Your sign-in has expired. The scene stays on this device.', signInButton('', retry, 'Sign in again', via));
          } else if (reason === 'suspended') {
            failNotice(`${err instanceof Error ? err.message : String(err)} The scene stays on this device.`);
          } else if (reason === 'full') {
            // The server's numbers: "Your storage is full (248 of 250 MB)".
            failNotice(`${err instanceof Error ? err.message : String(err)}. The scene stays on this device; make room in ${place()}, then try again.`);
          } else if (reason === 'offline') {
            failNotice(`No connection. The scene stays on this device; use Upload to ${place()} when you are online.`);
          } else {
            failNotice(`Upload failed: ${err instanceof Error ? err.message : String(err)}. Nothing changed on this device.`);
          }
        });
      });
      return b;
    }

    // Opening replaces whatever is in the autosave slot, and the autosave
    // overwrites it seconds later - the same trap Open file guards, so the
    // same guard: ask, but only when there is unsaved work to lose. Asked
    // (or with nothing to ask about), the tab says so for Sculpt, which
    // otherwise asks again: a link to the same address can come from
    // anywhere (ui/openToken).
    thumb.addEventListener('click', (ev) => {
      const words = newer && inProjects ? null : opts.asking(e.projectId);
      openAfterAsking(ev, thumb, words ? { title: `Open "${e.name}"?`, text: words, yes: 'Replace', danger: true } : null);
    });

    const title = card.querySelector<HTMLElement>('.card__title')!;
    title.textContent = e.name;
    const objects = `${e.objects} object${e.objects === 1 ? '' : 's'}`;
    card.querySelector<HTMLElement>('.card__meta')!.textContent =
      `${objects} · ${e.tris.toLocaleString('en-US')} tris · ${mb(e.bytes)} · ${ago(e.savedAt)}`;

    // Rename in place, the way the Scene panel renames an object.
    editableTitle(title, e.name, async (name) => {
      await lib.renameLibraryScene(key, name);
      if (e.projectId) await lib.renameLinkedWork(e.projectId, name);
    });

    card.querySelector<HTMLButtonElement>('.card__trash')!.addEventListener('click', () => {
      void askWindow({
        title: card.classList.contains('card--uploaded') ? `Delete this device's copy of ${e.name}?` : `Delete ${e.name}?`,
        text: card.classList.contains('card--uploaded') ? `The scene stays in ${place()}.` : 'This cannot be undone.',
        yes: 'Delete',
        danger: true,
      }).then((yes) => {
        if (!yes) return;
        void lib.deleteLibraryScene(key).then(() => {
          if (url) URL.revokeObjectURL(url);
          card.remove();
          onChange();
        });
      });
    });
    return card;
  });
}

/**
 * Double-click to rename, Enter to keep, Escape to drop: the Scene panel's
 * gesture. An empty name is a cancel, not a wipe; a rename that fails puts
 * the old name back.
 */
function editableTitle(title: HTMLElement, initial: string, save: (name: string) => Promise<unknown>): void {
  let current = initial;
  const commit = (): void => {
    title.contentEditable = 'false';
    const name = (title.textContent ?? '').trim();
    if (!name) {
      title.textContent = current;
      return;
    }
    if (name === current) return;
    const before = current;
    current = name;
    void save(name).catch((err: Error) => {
      current = before;
      title.textContent = before;
      actionFailed('Rename failed', err);
    });
  };
  title.addEventListener('dblclick', () => {
    title.contentEditable = 'true';
    title.focus();
    getSelection()?.selectAllChildren(title);
  });
  title.addEventListener('blur', commit);
  title.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      title.blur();
    } else if (ev.key === 'Escape') {
      title.textContent = current;
      title.blur();
    }
  });
}

/**
 * Where a scene's card opens it in Sculpt. A template opens as a copy, for
 * everyone, the owner included, so saving it makes a project of one's own
 * (docs/accounts.md §5); the owner edits the template itself from
 * Projects. The owner's own scene opens as itself, from the server, with
 * this device's copy as the offline fallback.
 */
const sceneHref = (p: ProjectSummary): string =>
  `/?sculpt=1&${p.template ? 'template' : 'project'}=${encodeURIComponent(p.id)}`;

/**
 * A scene from the server, as a card that opens it in Sculpt (sceneHref).
 * For the owner it carries what the device shelf's cards do - rename,
 * delete - and who may see it.
 */
function sceneCard(p: ProjectSummary, opts: { owner: boolean; ask: string | null; live: Live }): HTMLElement {
  const card = div('card card--library card--scene');
  card.dataset.project = p.id;
  card.innerHTML = `
    <a class="card__thumb">
      <span class="card__badges"></span>
    </a>
    <div class="card__body">
      <span class="card__title"></span>
      <span class="card__meta"></span>
    </div>`;
  const thumb = card.querySelector<HTMLAnchorElement>('.card__thumb')!;
  setPicture(thumb, mediaPath(p, `thumb.jpg?v=${p.updated_at}`));
  const badges = card.querySelector<HTMLElement>('.card__badges')!;
  // Made public, the owner's scene becomes a template (visibilityToggle),
  // and from then on opens as a copy: the link follows the badges.
  // The autosave holds edits this project lacks: this card is the project, and opens that newer copy.
  // Made a template it opens as a copy, and the autosave is no longer what the card stands for.
  const isNewer = (): boolean => !p.template && opts.live.newer && opts.live.project?.id === p.id;
  const newerLine = document.createElement('span');
  newerLine.className = 'card__note';
  newerLine.textContent = newerNote(opts.owner ? 'Projects' : 'My projects');
  const paintBadges = (): void => {
    thumb.href = isNewer() ? '/?sculpt=1' : sceneHref(p);
    setBadges(badges, ['Scene', ...kindBadges(p), ...(isNewer() ? ['In progress'] : [])]);
    if (isNewer()) card.querySelector<HTMLElement>('.card__body')!.appendChild(newerLine);
    else newerLine.remove();
  };
  paintBadges();
  const title = card.querySelector<HTMLElement>('.card__title')!;
  title.textContent = p.title || p.id;
  card.querySelector<HTMLElement>('.card__meta')!.textContent = p.scene
    ? `${p.scene.objects} object${p.scene.objects === 1 ? '' : 's'} · ` +
      `${p.scene.tris.toLocaleString('en-US')} tris · ${mb(p.scene.bytes)} · ${ago(p.updated_at)}`
    : 'Upload did not finish';
  thumb.addEventListener('click', (ev) => {
    const what = p.template ? `a copy of "${p.title}"` : `"${p.title}"`;
    openAfterAsking(
      ev,
      thumb,
      opts.ask && !isNewer() ? { title: `Open ${what}?`, text: opts.ask, yes: 'Replace', danger: true } : null,
    );
  });
  if (!opts.owner) return card;

  title.tabIndex = 0;
  title.title = 'Double-click to rename';
  editableTitle(title, p.title, async (name) => {
    const row = await api.rename(p.id, name);
    p.title = row.title;
    // The device copy goes by the same name, for the day it is all there is.
    const lib = await import('../sculpt/bridge/SceneLibrary');
    await lib.renameLibraryScene(p.id, row.title).catch(() => undefined);
    await lib.renameLinkedWork(p.id, row.title);
  });
  card.querySelector<HTMLElement>('.card__body')!.appendChild(visibilityToggle(p, paintBadges));
  const trash = document.createElement('button');
  trash.type = 'button';
  trash.className = 'card__trash';
  trash.setAttribute('aria-label', 'Delete this scene');
  trash.textContent = 'Delete';
  trash.addEventListener('click', () => {
    void askWindow({
      title: `Delete ${p.title}?`,
      text: 'It goes from Projects and from this device. This cannot be undone.',
      yes: 'Delete',
      danger: true,
    }).then((yes) => {
      if (yes) removeProject();
    });
  });
  const removeProject = (): void => {
    trash.disabled = true;
    void api
      .remove(p.id)
      .then(async () => {
        // Its device copy too: left behind it would come back as a
        // device-only card, which is not what deleting it meant.
        const lib = await import('../sculpt/bridge/SceneLibrary');
        await lib.deleteLibraryScene(p.id);
        card.remove();
      })
      .catch((err: Error) => {
        trash.disabled = false;
        actionFailed('Delete failed', err);
      });
  };
  card.appendChild(trash);
  return card;
}

/**
 * An armature project from the server, as a card that opens it in
 * Armature mode: a template as a copy (`&template=`, for everyone, so a
 * save makes one's own), the owner's own as itself (`&project=`). The
 * viewer does not play an armature, and the card says where it opens. For
 * the owner it carries who may see it, as every card of theirs does.
 */
function armatureProjectCard(p: ProjectSummary, opts: { owner: boolean; hasUnsavedWork: boolean }): HTMLElement {
  const card = div('card card--library card--armature-project');
  card.dataset.project = p.id;
  card.innerHTML = `
    <a class="card__thumb">
      <span class="card__badges"></span>
    </a>
    <div class="card__body">
      <a class="card__title card__link"></a>
      <span class="card__meta"></span>
    </div>`;
  const thumb = card.querySelector<HTMLAnchorElement>('.card__thumb')!;
  const title = card.querySelector<HTMLAnchorElement>('.card__title')!;
  setPicture(thumb, mediaPath(p, `thumb.jpg?v=${p.updated_at}`));
  const badges = card.querySelector<HTMLElement>('.card__badges')!;
  const paintBadges = (): void => {
    const href = `/?armature=1&${p.template ? 'template' : 'project'}=${encodeURIComponent(p.id)}`;
    thumb.href = href;
    title.href = href;
    setBadges(badges, ['Armature', ...kindBadges(p)]);
  };
  paintBadges();
  title.textContent = p.title || p.id;
  card.querySelector<HTMLElement>('.card__meta')!.textContent =
    `${p.template ? 'Opens a copy in Armature mode' : 'Opens in Armature mode'} · ${ago(p.updated_at)}`;
  for (const link of [thumb, title]) {
    link.addEventListener('click', (ev) => {
      const what = p.template ? `a copy of "${p.title}"` : `"${p.title}"`;
      openAfterAsking(
        ev,
        link,
        opts.hasUnsavedWork
          ? { title: `Open ${what}?`, text: 'The armature in progress on this device will be replaced.', yes: 'Replace', danger: true }
          : null,
      );
    });
  }
  if (opts.owner) card.querySelector<HTMLElement>('.card__body')!.appendChild(visibilityToggle(p, paintBadges));
  return card;
}

/**
 * The owner's Public/Private switch on a card: a checkbox labelled Private,
 * so which way it points is never in doubt. Made public, a project becomes
 * a template, as the server answers. The badges follow once the server has
 * agreed; a refusal puts the box back.
 */
function visibilityToggle(p: ProjectSummary, repaint: () => void): HTMLLabelElement {
  const label = document.createElement('label');
  label.className = 'card__vis';
  label.title = VISIBILITY_HINT;
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = p.visibility === 'private';
  label.append(box, document.createTextNode('Private'));
  box.addEventListener('change', () => {
    const want: Visibility = box.checked ? 'private' : 'public';
    box.disabled = true;
    void api
      .setVisibility(p.id, want)
      .then((row) => {
        p.visibility = row.visibility ?? want;
        if (typeof row.template === 'boolean') p.template = row.template;
        if (typeof row.media === 'string') p.media = row.media;
        box.checked = p.visibility === 'private';
        repaint();
      })
      .catch((err: Error) => {
        box.checked = p.visibility === 'private';
        actionFailed(`Could not change who sees "${p.title}"`, err);
      })
      .finally(() => {
        box.disabled = false;
      });
  });
  return label;
}

/**
 * An owner's action on a card that the server did not take. The session
 * having expired since the page drew is said as that, with the way back
 * in; anything else is the server's own words, as before.
 */
function actionFailed(what: string, err: Error): void {
  if (err instanceof AuthExpiredError) {
    failNotice(`${what}: your sign-in has expired.`, signInButton('', undefined, 'Sign in again', err.via));
    return;
  }
  void tellWindow({ title: what, text: err.message });
}

/** The badges that say what a project is to the gallery: a template, and private. */
const kindBadges = (p: ProjectSummary): string[] => [
  ...(p.template ? ['Template'] : []),
  ...(p.visibility === 'private' ? ['Private'] : []),
];

/** Badges that state a project's standing rather than its kind wear no fill. */
const QUIET_BADGES: Record<string, string> = { Private: 'card__badge--private', Template: 'card__badge--template' };

function setBadges(host: HTMLElement, labels: string[]): void {
  host.replaceChildren(
    ...labels.map((text) => {
      const b = document.createElement('span');
      b.className = `card__badge${QUIET_BADGES[text] ? ` ${QUIET_BADGES[text]}` : ''}`;
      b.textContent = text;
      return b;
    }),
  );
}

/**
 * A server thumbnail, as the two image layers every card draws; its path
 * is the source. No picture: the gradient placeholder stands in.
 */
export function setPicture(thumb: HTMLElement, path: string): void {
  void Promise.resolve(path).then((src) => {
    if (!src) return;
    const layer = (cls: string): HTMLImageElement => {
      const img = document.createElement('img');
      img.className = cls;
      img.alt = '';
      img.draggable = false;
      img.loading = 'lazy';
      // A template's picture on the files host is asked for with CORS.
      setThumbSrc(img, src);
      return img;
    };
    const blur = layer('card__img-blur');
    blur.setAttribute('aria-hidden', 'true');
    const sharp = layer('card__img');
    sharp.addEventListener('error', () => {
      blur.remove();
      sharp.remove();
    });
    thumb.prepend(blur, sharp);
  });
}

/** Packed size, at the precision the number is worth. */
function mb(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** "just now" / "3 hours ago" - enough to recognise which session it was. */
function ago(t: number): string {
  const mins = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

function card(p: ProjectSummary): HTMLElement {
  const a = document.createElement('a');
  a.className = 'card';
  a.href = `?tl=${encodeURIComponent(p.id)}`;

  // A number, made one: this goes into innerHTML, and the list is the
  // server's word, not the app's.
  const count = Number(p.frameCount) || 0;
  const frames = count > 0 ? `${count} frame${count === 1 ? '' : 's'}` : 'no frames yet';

  a.innerHTML = `
    <div class="card__thumb"><span class="card__badges"></span></div>
    <div class="card__body">
      <span class="card__title"></span>
      <span class="card__meta">
        <span class="badge">${p.mode === 'model' ? 'model' : 'timelapse'}</span>
        <span>${frames}</span>
      </span>
    </div>`;
  // textContent (not innerHTML) for the title — never trust stored strings.
  a.querySelector<HTMLElement>('.card__title')!.textContent = p.title || p.id;
  setBadges(a.querySelector<HTMLElement>('.card__badges')!, kindBadges(p));
  // No thumbnail yet: setPicture drops both layers, and the gradient shows.
  setPicture(a.querySelector<HTMLElement>('.card__thumb')!, mediaPath(p, `thumb.jpg?v=${p.updated_at}`));
  return a;
}

/**
 * A published project in the owner's gallery: the guest's card plus who may
 * see it - the Template and Private badges, and the switch. With a control
 * on it, the card is a div with links inside rather than a link around
 * everything.
 */
function ownerCard(p: ProjectSummary): HTMLElement {
  const card = div('card card--library card--owned');
  card.dataset.project = p.id;
  const href = `?tl=${encodeURIComponent(p.id)}`;
  // A number, made one: this goes into innerHTML (see card()).
  const count = Number(p.frameCount) || 0;
  const frames = `${count} frame${count === 1 ? '' : 's'}`;
  card.innerHTML = `
    <a class="card__thumb">
      <span class="card__badges"></span>
    </a>
    <div class="card__body">
      <a class="card__title card__link"></a>
      <span class="card__meta">
        <span class="badge">${p.mode === 'model' ? 'model' : 'timelapse'}</span>
        <span>${frames}</span>
      </span>
    </div>`;
  const thumb = card.querySelector<HTMLAnchorElement>('.card__thumb')!;
  thumb.href = href;
  setPicture(thumb, mediaPath(p, `thumb.jpg?v=${p.updated_at}`));
  const title = card.querySelector<HTMLAnchorElement>('.card__title')!;
  title.href = href;
  title.textContent = p.title || p.id;
  const badges = card.querySelector<HTMLElement>('.card__badges')!;
  const paintBadges = (): void => setBadges(badges, kindBadges(p));
  paintBadges();
  card.querySelector<HTMLElement>('.card__body')!.appendChild(visibilityToggle(p, paintBadges));
  return card;
}
