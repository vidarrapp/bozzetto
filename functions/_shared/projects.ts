import type { Env } from './env';
import type { ProjectData, ProjectMode, ProjectRow, SceneMeta, SharedState, Visibility } from './types';
import { type Actor, auditStatement } from './auth/audit';
import { MEMBER_LIMITS } from './config';
import { randomId } from './crypto';
import { accountsOn, filesOrigin } from './env';
import { HttpError } from './http';
import { weighUnweighed } from './quota';

const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_TITLE = 200;
/**
 * Frames in a project, and so one past the highest index a frame may be
 * stored under. The /create/ uploader stops at this many (src/create);
 * a timelapse at 4 fps is over 40 minutes of it.
 */
export const MAX_FRAMES = 10000;
const MAX_STAGES = 500;
/**
 * The serialised `data` column. D1 refuses a row past 2,000,000 bytes with
 * a bare 500; this refuses earlier, with a reason, and leaves room for
 * the other columns. 10,000 frames and 500 full-length stages fit.
 */
export const MAX_DATA_BYTES = 1_500_000;
const MAX_FPS = 240;

/** Who may see a project; absent means the caller's default, anything else is refused. */
function validVisibility(v: unknown, fallback: Visibility): Visibility {
  if (v === undefined || v === null) return fallback;
  if (v === 'public' || v === 'private') return v;
  throw new HttpError("visibility: expected 'public' or 'private'");
}

/** Playback rate: the viewer refuses a manifest whose fps is not positive. */
function validFps(v: unknown, fallback: number): number {
  if (v === undefined || v === null || v === '') return fallback;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n <= 0 || n > MAX_FPS) {
    throw new HttpError(`fps: expected a number between 0 and ${MAX_FPS}`);
  }
  return n;
}

// --- where the files are ---------------------------------------------------

/**
 * Where a project's files are in R2: every key is this plus one of the
 * names PROJECT_FILE allows, and nothing in it comes from a URL. The row
 * says - a pre-0.6 row (storage_prefix NULL) has its files where 0.5 put
 * them, under projects/<id>/, and a template keeps whatever prefix it was
 * made with, since moving one is a copy and a delete per object, for up to
 * 10,000 frames (docs/accounts.md §4).
 */
export function prefixFor(row: Pick<ProjectRow, 'id' | 'storage_prefix'>): string {
  return row.storage_prefix ?? `projects/${row.id}/`;
}

/** The files a project can have, as they follow its prefix. Nothing else is stored or served. */
export const PROJECT_FILE = /^(scene\.bozz|armature\.json|thumb\.jpg|frames\/sd\/\d{4}\.glb)$/;
export const SCENE_FILE = 'scene.bozz';
export const THUMB_FILE = 'thumb.jpg';
/** Where a project's frames are, under its prefix. */
export const FRAMES_DIR = 'frames/sd/';
export const frameFile = (index: number): string => `${FRAMES_DIR}${String(index).padStart(4, '0')}.glb`;

// --- armature projects: the fourth mode -------------------------------------
//
// A posed figure saved from Armature mode: one file, armature.json
// (shared/armature.ts; stored by functions/_shared/armatureFile.ts), and no
// frames. Like a scene it stays what it was made as, starts private, and
// gets an id from the server when none is given.

/** The modes a create or a patch may name. */
export const PROJECT_MODES: readonly ProjectMode[] = ['timelapse', 'model', 'scene', 'armature'];
/** Modes whose project is a file of its own rather than frames: made as one, a project stays one. */
export const isFileMode = (mode: unknown): mode is 'scene' | 'armature' => mode === 'scene' || mode === 'armature';

/**
 * The prefix a new project's files go under: its creator's folder,
 * users/<uid>/projects/<id>/, once the creator is an account. Owner tools
 * with no owner account yet use the legacy one, beside the 0.5 projects.
 */
function newPrefix(owner: string | null, id: string): string | null {
  return owner ? `users/${owner}/projects/${id}/` : null;
}

// --- who may see what ----------------------------------------------------

/**
 * Owner tools reach every template and the owner's own projects: those the
 * owner's account owns, or, before the bootstrap has made one, those no
 * account owns (docs/accounts.md §1). `IS` rather than `=`, so a null
 * owner matches the rows with none. A member's project is outside it.
 */
export type OwnerScope = { owner: string | null };

/**
 * An account on /api/me reaches its own projects and nothing else: `WHERE
 * id = ? AND owner_id = ?` (docs/accounts.md §1). A template is no one's,
 * so it is never in one; neither is anyone else's, the owner's included.
 */
export type MemberScope = { member: string };

/**
 * A reviewer on /api/mod reaches the projects members have shared, in any
 * state but 'none' (docs/accounts.md §13): never a template, never a
 * project its member has not offered.
 */
export type ReviewerScope = { reviewer: true };

/**
 * 'public' is the templates the gallery lists. 'open' is what anyone may
 * read: those, and with accounts on the members' work approved for the
 * community gallery (OPEN) - the public manifest and the open file routes
 * take it, the template list does not.
 */
export type Scope = 'public' | 'open' | OwnerScope | MemberScope | ReviewerScope;

/** A listed template: the landing's gallery. */
const LISTED_TEMPLATE = "template = 1 AND visibility = 'public'";

/**
 * Anyone's to read (docs/accounts.md §13): a listed template, or a member's
 * project a reviewer approved for the community gallery while its author's
 * account is active. A suspended or departing author's work leaves the
 * public at once and comes back with the account; the row is untouched.
 */
export const OPEN = `((${LISTED_TEMPLATE}) OR (shared = 'public' AND template = 0 AND owner_id IN (SELECT id FROM users WHERE status = 'active')))`;

/**
 * What a member's write to a project's content or title does to its place
 * in the community gallery (§13): a listed project goes back for review,
 * off the list at once, keeping its shared_at. Every member write path
 * puts this in the statement that writes, so the two land together. The
 * owner's own work is approved as it is shared, so it stays public through
 * the owner's edits (the owner reviews everything, their own included).
 */
export const UNLIST =
  "shared = CASE WHEN shared = 'public' AND NOT EXISTS (SELECT 1 FROM users WHERE users.id = projects.owner_id AND users.role = 'owner') THEN 'pending' ELSE shared END";

/**
 * A scope as SQL. It goes into the query rather than being checked on the
 * row afterwards, so a row outside it never reaches a route's code at all,
 * and a later edit there cannot leak one.
 */
function where(scope: Scope): { sql: string; binds: (string | null)[] } {
  if (scope === 'public') return { sql: LISTED_TEMPLATE, binds: [] };
  if (scope === 'open') return { sql: OPEN, binds: [] };
  if ('member' in scope) return { sql: 'owner_id = ?', binds: [scope.member] };
  if ('reviewer' in scope) return { sql: "template = 0 AND shared <> 'none'", binds: [] };
  return { sql: '(template = 1 OR owner_id IS ?)', binds: [scope.owner] };
}

/**
 * Listed in a gallery, and so anyone's to read: a listed template, or with
 * accounts on a member's project approved for the community gallery (§13).
 */
const listed = (row: Pick<ProjectRow, 'template' | 'visibility' | 'shared'>, env: Env): boolean =>
  (row.template === 1 && row.visibility === 'public') || (row.template === 0 && row.shared === 'public' && accountsOn(env));

const defaultData = (): ProjectData => ({
  defaults: { frame: 0, playing: true, material: 'lit', lightingPreset: 'three_point' },
  camera: { autoFrame: true },
  stages: [],
  frames: [],
});

/** One gallery card's worth of a project. */
export interface ProjectSummary {
  id: string;
  title: string;
  mode: ProjectMode;
  fps: number;
  updated_at: number;
  frameCount: number;
  visibility: Visibility;
  /** A scene's counts and size; null for other modes and for a scene still uploading. */
  scene: SceneMeta | null;
  /** The site's template rather than someone's own: always so on the public list. */
  template: boolean;
  /** Where its files are read from: the base of every frame, scene and thumbnail path. */
  media: string;
}

/**
 * A list of projects: the gallery's ('public', the templates listed there)
 * or what owner tools reach. The filter is in the query, not the page: a
 * private project is never sent to a guest's browser to be hidden there.
 */
export async function listProjects(env: Env, scope: 'public' | OwnerScope): Promise<ProjectSummary[]> {
  const { sql, binds } = where(scope);
  const { results } = await env.DB.prepare(
    // Sort by creation date so the gallery order is stable — editing a project
    // (which bumps updated_at) no longer reshuffles the grid. updated_at is still
    // selected for the thumbnail cache-buster.
    `SELECT id, title, mode, fps, updated_at, visibility, template, shared,
            COALESCE(json_array_length(data, '$.frames'), 0) AS frameCount,
            json_extract(data, '$.scene') AS scene
     FROM projects WHERE ${sql}
     ORDER BY created_at DESC`,
  )
    .bind(...binds)
    .all<Omit<ProjectSummary, 'scene' | 'template' | 'media'> & { scene: string | null; template: 0 | 1; shared: SharedState }>();
  return results.map(({ shared, ...r }) => ({
    ...r,
    scene: parseScene(r.scene),
    template: r.template === 1,
    media: mediaBase({ ...r, shared }, env),
  }));
}

/**
 * One card of My projects: a gallery card, what its files weigh against the
 * quota, and where it stands in the community gallery (§13) - the reason a
 * reviewer gave only while it is rejected or hidden.
 */
export interface MemberSummary extends ProjectSummary {
  bytes: number;
  shared: SharedState;
  shared_at: number | null;
  review_reason: string | null;
  /** Its views and stars in the Community (stats.ts), on a shared one alone: the author sees them, the public never. */
  views?: number;
  stars?: number;
}

/**
 * An account's own projects, newest first, for My projects: each as the
 * gallery lists one, with its files on the private route and its size.
 */
export async function listMemberProjects(env: Env, userId: string): Promise<MemberSummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, title, mode, fps, updated_at, visibility, bytes, shared, shared_at,
            CASE WHEN shared IN ('rejected', 'hidden') THEN review_reason END AS review_reason,
            COALESCE(json_array_length(data, '$.frames'), 0) AS frameCount,
            json_extract(data, '$.scene') AS scene, views, stars
     FROM projects WHERE owner_id = ?
     ORDER BY created_at DESC, id`,
  )
    .bind(userId)
    .all<Omit<MemberSummary, 'scene' | 'template' | 'media'> & { scene: string | null; views: number; stars: number }>();
  return results.map(({ views, stars, ...r }) => ({
    ...r,
    scene: parseScene(r.scene),
    template: false,
    media: memberMediaBase(r.id),
    // The counts of a shared one (§13), for its author's eyes.
    ...(r.shared !== 'none' ? { views, stars } : {}),
  }));
}

/** json_extract hands an object back as JSON text. */
function parseScene(raw: string | null): SceneMeta | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as SceneMeta;
  } catch {
    return null;
  }
}

/** A project in `scope`, or null: one outside it is not found, exactly as a missing one is. */
export function getProjectRow(env: Env, id: string, scope: Scope): Promise<ProjectRow | null> {
  const { sql, binds } = where(scope);
  return env.DB.prepare(`SELECT * FROM projects WHERE id = ? AND ${sql}`)
    .bind(id, ...binds)
    .first<ProjectRow>();
}

/** What serving one of a project's files needs of its row. */
export type FileRow = Pick<ProjectRow, 'id' | 'storage_prefix' | 'title' | 'updated_at'>;

/**
 * What serving one of a project's files needs of its row - that it is in
 * scope, its prefix, the title a downloaded scene is named after and the
 * version its URLs carry - and nothing more: `data` runs to megabytes on a
 * long timelapse, and the viewer asks for hundreds of frames.
 */
export function getFileRow(env: Env, id: string, scope: Scope): Promise<FileRow | null> {
  const { sql, binds } = where(scope);
  return env.DB.prepare(`SELECT id, storage_prefix, title, updated_at FROM projects WHERE id = ? AND ${sql}`)
    .bind(id, ...binds)
    .first<FileRow>();
}

/**
 * Where a project's files are read from. A listed template's, and a
 * member's project approved for the community gallery (§13), come off the
 * open routes, cacheable by anyone: /m/ on the files host (MEDIA_ORIGIN)
 * once there is one, else /media on this origin - the same handler as /m/
 * under the name installed 0.5 desktop apps can reach, whose proxy passes
 * /api, /admin/api and /media alone, until desktop 0.6 is out. Anything
 * else's come only through /admin/api/media, which Cloudflare Access
 * fronts, so its manifest points there - and only the owner is ever handed
 * that manifest.
 */
export function mediaBase(row: Pick<ProjectRow, 'id' | 'template' | 'visibility' | 'shared'>, env: Env): string {
  const id = encodeURIComponent(row.id);
  if (!listed(row, env)) return `/admin/api/media/${id}`;
  const files = filesOrigin(env);
  return files ? `${files}/m/${id}` : `/media/${id}`;
}

/**
 * Where an account's own project's files are read from on /api/me: the
 * private route, which serves them to the row's owner alone (§4).
 */
export const memberMediaBase = (id: string): string => `/api/me/media/${encodeURIComponent(id)}`;

/**
 * A row as owner tools answer a create or an update with it: every column
 * 0.5 sent as it is stored, whether it is a template, and the base its
 * files are now read from. Who owns it and where in R2 its files are stay
 * on the server.
 */
export function toOwnerRow(row: ProjectRow, env: Env, base: string = mediaBase(row, env)): unknown {
  const { id, title, mode, fps, data, visibility, created_at, updated_at } = row;
  return {
    id,
    title,
    mode,
    fps,
    data,
    visibility,
    template: row.template === 1,
    media: base,
    created_at,
    updated_at,
  };
}

/**
 * The same on /api/me: the files on the private route, what they weigh, and
 * where the project stands in the community gallery (§13), as My projects
 * lists it.
 */
export function toMemberRow(row: ProjectRow, env: Env): unknown {
  return { ...(toOwnerRow(row, env, memberMediaBase(row.id)) as object), bytes: row.bytes, ...sharedOf(row) };
}

/** A project's community status as its author sees it: the reason only while it is rejected or hidden. */
export function sharedOf(row: Pick<ProjectRow, 'shared' | 'shared_at' | 'review_reason'>): {
  shared: SharedState;
  shared_at: number | null;
  review_reason: string | null;
} {
  const reason = row.shared === 'rejected' || row.shared === 'hidden' ? row.review_reason : null;
  return { shared: row.shared, shared_at: row.shared_at, review_reason: reason };
}

/**
 * Shape a row into the manifest the viewer consumes (design doc §11), its
 * files under `base`: where its scope serves them.
 */
export function toManifest(row: ProjectRow, env: Env, base: string = mediaBase(row, env)): unknown {
  const data = JSON.parse(row.data) as ProjectData;
  const frames = [...data.frames].sort((a, b) => a.index - b.index);
  return {
    id: row.id,
    title: row.title,
    mode: row.mode,
    visibility: row.visibility,
    template: row.template === 1,
    media: base,
    updated_at: row.updated_at,
    config: { frameCount: frames.length, fps: row.fps, ext: 'glb', tiers: ['sd'], frameStartIndex: 0 },
    defaults: data.defaults,
    camera: data.camera,
    lighting: data.lighting ?? null,
    material: data.material ?? null,
    environment: data.environment ?? null,
    ao: data.ao ?? null,
    presentation: data.presentation ?? null,
    units: data.units ?? null,
    frames: frames.map((f) => ({
      index: f.index,
      // ?v busts the immutable CDN cache when the project is re-saved/re-uploaded.
      sd: `${base}/frames/sd/${String(f.index).padStart(4, '0')}.glb?v=${row.updated_at}`,
      hd: null,
      tris: f.tris,
    })),
    stages: data.stages,
    // A scene is a file to open in Sculpt, not frames to play: what is in
    // it and where it is. Null until its first upload has completed.
    ...(row.mode === 'scene'
      ? {
          scene: data.scene
            ? { ...data.scene, file: `${base}/scene.bozz?v=${row.updated_at}` }
            : null,
        }
      : {}),
  };
}

export interface CreateInput {
  id?: string;
  title?: string;
  mode?: ProjectMode;
  fps?: number;
  visibility?: Visibility;
}

/**
 * An id for a scene. Nobody types one: a scene is saved from a menu, not
 * published under a chosen slug, so the server picks it.
 */
function newSceneId(mode: 'scene' | 'armature' = 'scene'): string {
  const rand = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => (b % 36).toString(36)).join('');
  return `${mode}-${Date.now().toString(36)}-${rand}`;
}

/**
 * A row owner tools may touch, or a 404: one outside their scope (a
 * member's) is not found, exactly as a missing one is. Asked again after a
 * write too, so a row deleted meanwhile is a 404 rather than a null.
 */
async function ownedRow(env: Env, id: string, scope: OwnerScope): Promise<ProjectRow> {
  const row = await getProjectRow(env, id, scope);
  if (!row) throw new HttpError('Not found', 404);
  return row;
}

export async function createProject(env: Env, input: CreateInput, scope: OwnerScope): Promise<ProjectRow> {
  const mode: ProjectMode = PROJECT_MODES.includes(input.mode as ProjectMode) ? (input.mode as ProjectMode) : 'timelapse';
  const given = String(input.id ?? '').trim().toLowerCase();
  const id = isFileMode(mode) && !given ? newSceneId(mode) : given;
  if (!SLUG.test(id)) throw new HttpError('Invalid id (use a-z, 0-9, hyphen; max 63 chars)');
  // Ids are one namespace whoever owns the row, so this asks of all of them.
  if (await env.DB.prepare('SELECT 1 FROM projects WHERE id = ?').bind(id).first()) {
    throw new HttpError('A project with that id already exists', 409);
  }

  const now = Date.now();
  const fps = validFps(input.fps, 4);
  // Publishing has always been public and stays so by default; a scene is
  // work kept for yourself, so it starts private.
  const visibility = validVisibility(input.visibility, isFileMode(mode) ? 'private' : 'public');
  // Only a template is ever public (docs/accounts.md §1), so what owner
  // tools publish is one - nobody's, on the gallery as before. Anything
  // private is the owner's own.
  const template = visibility === 'public' ? 1 : 0;
  const title = (typeof input.title === 'string' && input.title.trim()) || id;
  await env.DB.prepare(
    `INSERT INTO projects (id, title, mode, fps, data, visibility, template, owner_id, storage_prefix, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(
      id,
      title.slice(0, MAX_TITLE),
      mode,
      fps,
      JSON.stringify(defaultData()),
      visibility,
      template,
      template ? null : scope.owner,
      newPrefix(scope.owner, id),
      now,
      now,
    )
    .run();
  return ownedRow(env, id, scope);
}

/** A title as given, trimmed and cut to 200 characters; null for none. */
function cleanTitle(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim().slice(0, MAX_TITLE) : null;
}

/** A visibility on /api/me: every account's own project is private, and asking for anything else is refused. */
function memberVisibility(v: unknown): void {
  if (v === undefined || v === null || v === 'private') return;
  if (v === 'public') throw new HttpError('Your projects are private', 400, 'bad_request', { reason: 'public' });
  validVisibility(v, 'private');
}

/**
 * A new project of an account's own (POST /api/me/projects): its id the
 * server's (`p-` and 26 base32 characters), private, under the account's
 * folder, and no more than MEMBER_LIMITS.projects of them - counted as the
 * row goes in, so two creates at once cannot both take the last place.
 * An id in the input is ignored; `visibility: 'public'` is refused.
 */
export async function createMemberProject(
  env: Env,
  userId: string,
  input: Record<string, unknown>,
  now: number,
): Promise<ProjectRow> {
  memberVisibility(input.visibility);
  const mode = input.mode ?? 'timelapse';
  if (!PROJECT_MODES.includes(mode as ProjectMode)) {
    throw new HttpError("mode: expected 'timelapse', 'model', 'scene' or 'armature'", 400, 'bad_request');
  }
  const fps = validFps(input.fps, 4);
  const title = cleanTitle(input.title) ?? 'Untitled';
  const id = randomId('p');
  const max = MEMBER_LIMITS.projects;
  const { meta } = await env.DB.prepare(
    `INSERT INTO projects (id, title, mode, fps, data, visibility, template, owner_id, storage_prefix, created_at, updated_at)
     SELECT ?, ?, ?, ?, ?, 'private', 0, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM projects WHERE owner_id = ?) < ?`,
  )
    .bind(id, title, mode, fps, JSON.stringify(defaultData()), userId, newPrefix(userId, id), now, now, userId, max)
    .run();
  if (!meta.changes) throw new HttpError(`An account holds at most ${max} projects`, 400, 'bad_request', { limit: max });
  const row = await getProjectRow(env, id, { member: userId });
  if (!row) throw new HttpError('Not found', 404, 'not_found');
  return row;
}

/**
 * The pieces of a patch that the viewer later reads back through
 * validateManifest: a bad shape stored here would make the project
 * unloadable, so it is refused at the door instead.
 */
function validFrames(v: unknown): ProjectData['frames'] {
  if (!Array.isArray(v)) throw new HttpError('frames: expected an array');
  if (v.length > MAX_FRAMES) throw new HttpError(`frames: at most ${MAX_FRAMES} frames`);
  const seen = new Set<number>();
  return v.map((f) => {
    const o = f as { index?: unknown; tris?: unknown };
    const index = o?.index;
    const tris = o?.tris ?? 0;
    // Numbers, not things Number() would coerce: null, [] and true all
    // became a valid-looking 0 or 1 and pointed the manifest at a frame
    // that was never uploaded.
    if (
      typeof index !== 'number' ||
      !Number.isInteger(index) ||
      index < 0 ||
      // An index no upload can be stored under would point the manifest
      // at a frame that can never exist (frames.ts has the same bound).
      index >= MAX_FRAMES ||
      typeof tris !== 'number' ||
      !Number.isFinite(tris) ||
      tris < 0
    ) {
      throw new HttpError(`frames: each entry needs an integer index below ${MAX_FRAMES} and non-negative tris`);
    }
    // Two entries for one index would make frameCount overstate the reel
    // and the viewer fetch the same file twice under different positions.
    if (seen.has(index)) throw new HttpError(`frames: index ${index} appears twice`);
    seen.add(index);
    return { index, tris };
  });
}

function validStages(v: unknown): ProjectData['stages'] {
  if (!Array.isArray(v) || v.length > MAX_STAGES) throw new HttpError('stages: expected an array');
  return v.map((s) => {
    const o = s as { name?: unknown; frame?: unknown; desc?: unknown };
    const frame = Number(o?.frame);
    if (!Number.isInteger(frame) || frame < 0) throw new HttpError('stages: frame must be a non-negative integer');
    return {
      name: String(o?.name ?? '').slice(0, MAX_TITLE),
      frame,
      desc: String(o?.desc ?? '').slice(0, 2000),
    };
  });
}

/**
 * The units marker a patch sets (src/viewer/units.ts): 'cm', what every
 * publish writes now; 'm', from a client of the weeks a unit was a metre;
 * or null to take it away again (a project republished from a scene from
 * before real units). Anything else is refused rather than stored, since
 * the viewer reads those values and would treat any other as none.
 */
function validUnits(v: unknown): 'cm' | 'm' | undefined {
  if (v === null || v === undefined) return undefined;
  if (v === 'cm' || v === 'm') return v;
  throw new HttpError("units: expected 'cm', 'm' or null");
}

/** The marker as the stored data carries it: there when set, absent otherwise. */
const unitsOf = (u: 'cm' | 'm' | undefined): { units?: 'cm' | 'm' } => (u ? { units: u } : {});

/** What a patch makes of a row: its data, title, mode and fps, each validated. */
export interface Patched {
  /** The data as it was, and as it will be. */
  data: ProjectData;
  next: ProjectData;
  /** `next` as stored, measured against MAX_DATA_BYTES already. */
  serialised: string;
  title: string;
  mode: ProjectMode;
  fps: number;
}

/**
 * What a whole camera says by leaving it out: Viewer.getCameraState names
 * the projection only when it is orthographic. A whole camera is known by
 * its focal length, which it always has; undefined is not written to the
 * row. A patch of single fields keeps the projection there is.
 */
const unsaid = (camera: unknown): object =>
  camera && typeof camera === 'object' && 'focalLength' in camera ? { projection: undefined } : {};

/**
 * A patch applied to a row, as PUT takes one on either side: fields left
 * out are kept; frames, stages, fps and the row's size are validated; a
 * scene's counts are a completed upload's alone. The same for owner tools
 * and for an account's own projects, so the two cannot drift apart.
 */
export function patched(row: ProjectRow, patch: Record<string, unknown>): Patched {
  const data = JSON.parse(row.data) as ProjectData;
  const next: ProjectData = {
    defaults: { ...data.defaults, ...((patch.defaults as object) ?? {}) },
    camera: { ...data.camera, ...unsaid(patch.camera), ...((patch.camera as object) ?? {}) },
    lighting: 'lighting' in patch ? patch.lighting : data.lighting,
    material: 'material' in patch ? patch.material : data.material,
    environment: 'environment' in patch ? patch.environment : data.environment,
    ao: 'ao' in patch ? patch.ao : data.ao,
    presentation: 'presentation' in patch ? patch.presentation : data.presentation,
    ...unitsOf('units' in patch ? validUnits(patch.units) : data.units),
    stages: 'stages' in patch ? validStages(patch.stages) : data.stages,
    frames: 'frames' in patch ? validFrames(patch.frames) : data.frames,
    // Written by a completed upload only, never by a patch.
    ...(data.scene ? { scene: data.scene } : {}),
  };
  const title = cleanTitle(patch.title) ?? row.title;
  // A scene stays a scene and nothing else becomes one: the one has a
  // file and no frames, the others frames and no file, and the editor's
  // mode switch must not turn either into a project nothing can open.
  const mode: ProjectMode =
    !isFileMode(row.mode) && (patch.mode === 'model' || patch.mode === 'timelapse') ? patch.mode : row.mode;
  const fps = validFps(patch.fps, row.fps);
  // The look blocks (lighting, environment, ...) are stored as sent, so
  // the row as a whole is what gets bounded - in bytes, as D1 counts it: a
  // string's length counts UTF-16 units, and a title or stage note in
  // another script is two or three bytes to each of them.
  const serialised = JSON.stringify(next);
  if (new TextEncoder().encode(serialised).byteLength > MAX_DATA_BYTES) {
    throw new HttpError('project data too large', 413);
  }
  return { data, next, serialised, title, mode, fps };
}

/**
 * The frames a patch's frame list leaves out that the stored list had: the
 * files a re-upload with fewer frames orphans. Empty when the patch says
 * nothing of frames.
 */
export function orphanedFrames(patch: Record<string, unknown>, p: Patched): number[] {
  if (!('frames' in patch)) return [];
  const keep = new Set(p.next.frames.map((f) => f.index));
  return p.data.frames.filter((f) => !keep.has(f.index)).map((f) => f.index);
}

/**
 * The same patch on an account's own project (PUT /api/me/projects/:id),
 * once its orphaned frames are gone: everything a patch is on owner tools
 * but the visibility, which stays private (`public` is refused), and the
 * template flag, which a member's project never has. `freed` bytes come
 * off the project and its owner's usage in the same batch.
 */
export async function updateMemberProject(
  env: Env,
  row: ProjectRow,
  p: Patched,
  freed: number,
  now: number,
): Promise<ProjectRow> {
  const owner = row.owner_id;
  if (!owner) throw new HttpError('Not found', 404, 'not_found');
  const mine = 'SELECT 1 FROM projects WHERE id = ? AND owner_id = ?';
  await env.DB.batch([
    env.DB.prepare(`UPDATE users SET bytes_used = MAX(0, bytes_used - ?) WHERE id = ? AND EXISTS (${mine})`).bind(
      freed,
      owner,
      row.id,
      owner,
    ),
    env.DB.prepare(
      `UPDATE projects SET title = ?, mode = ?, fps = ?, data = ?, bytes = MAX(0, bytes - ?), updated_at = ?, ${UNLIST}
       WHERE id = ? AND owner_id = ?`,
    ).bind(p.title, p.mode, p.fps, p.serialised, freed, now, row.id, owner),
  ]);
  const after = await getProjectRow(env, row.id, { member: owner });
  if (!after) throw new HttpError('Not found', 404, 'not_found');
  return after;
}

/** A patch's visibility on /api/me, checked: anything but private is refused. */
export const checkMemberPatch = (patch: Record<string, unknown>): void => memberVisibility(patch.visibility);

export async function updateProject(
  env: Env,
  id: string,
  patch: Record<string, unknown>,
  scope: OwnerScope,
  by: Actor,
): Promise<ProjectRow> {
  let row = await ownedRow(env, id, scope);
  const visibility = validVisibility(patch.visibility, row.visibility);
  const { data, next, serialised, title, mode, fps } = patched(row, patch);
  // A public project is a template, for the reason createProject gives, so
  // one made public becomes one, as the Template switch would make it:
  // nobody's, its bytes off its owner's usage, and audited (handOver).
  // Made private, a template stays one, privatised: off the gallery until
  // it is made public again (docs/accounts.md §5).
  const template = visibility === 'public' ? 1 : row.template;
  const owner = template ? null : row.owner_id;
  const becomes = template === 1 && row.template === 0;
  // Its bytes leave its owner's usage: a row from before the counting is
  // weighed first, so what leaves is what it holds.
  if (becomes && row.owner_id) row = await weighUnweighed(env, row);

  // Re-upload with fewer frames? Drop the now-orphaned meshes from R2.
  if ('frames' in patch) {
    const keep = new Set(next.frames.map((f) => f.index));
    const orphans = data.frames.filter((f) => !keep.has(f.index)).map((f) => prefixFor(row) + frameFile(f.index));
    if (orphans.length > 0) {
      try {
        await env.BUCKET.delete(orphans);
      } catch {
        /* best-effort; the metadata save still proceeds */
      }
    }
  }

  // Becoming a template, the row must still be as it was read, as the
  // statements moving its bytes require; otherwise anything in scope.
  const { sql, binds } = becomes ? { sql: STILL, binds: still(row) } : where(scope);
  // A template is never shared (§13), so one made here leaves the community
  // gallery; the owner's own shared project, edited here, stays as it is
  // (UNLIST: the owner's public work is not sent back for review).
  const shared = template ? "shared = 'none'" : UNLIST;
  const update = env.DB.prepare(
    `UPDATE projects SET title = ?, mode = ?, fps = ?, data = ?, visibility = ?, template = ?, owner_id = ?, updated_at = ?, ${shared}
     WHERE ${becomes ? '' : 'id = ? AND '}${sql}`,
  ).bind(title, mode, fps, serialised, visibility, template, owner, Date.now(), ...(becomes ? [] : [id]), ...binds);
  if (becomes) {
    const done = await env.DB.batch([
      ...handOver(env, row, true, null, by),
      update,
      closeReports(env, id, Date.now(), by.actor, 'SELECT 1 FROM projects WHERE id = ? AND template = 1', [id]),
    ]);
    if (!done.at(-2)?.meta.changes) throw new HttpError('The project changed meanwhile; try again', 409);
  } else {
    await update.run();
  }
  return ownedRow(env, id, scope);
}

// --- templates ---------------------------------------------------------------

/** A project's row as it was read: who owned it, what it weighed, and whether it was a template. */
const STILL = 'id = ? AND template = ? AND owner_id IS ? AND bytes = ?';
const still = (row: ProjectRow): unknown[] => [row.id, row.template, row.owner_id, row.bytes];

/**
 * What goes with a project changing hands between an account and the site:
 * its bytes leave the usage of whoever owned it and join the new owner's
 * (none, for a template), and the audit log says so. Each statement holds
 * only while the row is still as it was read (STILL), so in the batch that
 * changes the row, ahead of that change, they apply exactly when it does.
 * Usage is never taken below nothing: a count gone astray is the Recount
 * tool's to put right, not a reason to refuse the change.
 */
function handOver(env: Env, row: ProjectRow, template: boolean, to: string | null, by: Actor): D1PreparedStatement[] {
  const guard = { sql: `SELECT 1 FROM projects WHERE ${STILL}`, binds: still(row) };
  const out: D1PreparedStatement[] = [];
  if (row.bytes > 0 && row.owner_id !== to) {
    if (row.owner_id) {
      out.push(
        env.DB.prepare(`UPDATE users SET bytes_used = MAX(0, bytes_used - ?) WHERE id = ? AND EXISTS (${guard.sql})`).bind(
          row.bytes,
          row.owner_id,
          ...guard.binds,
        ),
      );
    }
    if (to) {
      out.push(
        env.DB.prepare(`UPDATE users SET bytes_used = bytes_used + ? WHERE id = ? AND EXISTS (${guard.sql})`).bind(
          row.bytes,
          to,
          ...guard.binds,
        ),
      );
    }
  }
  const detail = { template, from: row.owner_id, to, bytes: row.bytes };
  out.push(auditStatement(env, { ...by, action: 'project.template', subject: row.id, detail }, guard));
  return out;
}

/**
 * The Template switch (docs/accounts.md §5). On, the project becomes the
 * site's: nobody's, its bytes off its owner's usage, and as listed or not
 * as it already was - Public/Private on a template says whether the
 * gallery lists it. Off, it goes back to the owner, private: to the
 * owner's account once there is one, else to nobody, which is how the
 * owner's own projects are kept until the bootstrap claims them. Asking
 * for what already holds changes nothing and records nothing. Either way
 * updated_at moves, so every ?v= its files were served under is retired.
 *
 * While accounts are off, owner tools act as no account (scope.owner
 * null) even once the bootstrap has made one, so a project handed to an
 * existing owner account leaves their reach until accounts are on again;
 * it is read back as that account's.
 */
export async function setTemplate(
  env: Env,
  id: string,
  on: boolean,
  scope: OwnerScope,
  by: Actor,
): Promise<ProjectRow> {
  let row = await ownedRow(env, id, scope);
  if ((row.template === 1) === on) return row;
  const owner = on
    ? null
    : ((await env.DB.prepare("SELECT id FROM users WHERE role = 'owner'").first<{ id: string }>())?.id ?? null);
  // Where an account's usage is to move, a row from before the counting
  // (bytes 0, its files still in R2) is weighed first, so the hand-over
  // moves what it holds (weighUnweighed).
  if (row.owner_id !== owner && (row.owner_id ?? owner) !== null) row = await weighUnweighed(env, row);
  const visibility: Visibility = on ? row.visibility : 'private';
  // A template is never shared (§13): switched on, the project leaves the
  // community gallery, and what members reported of it is closed. Off, it
  // starts unshared, as every project does.
  const done = await env.DB.batch([
    ...handOver(env, row, on, owner, by),
    env.DB.prepare(
      `UPDATE projects SET template = ?, owner_id = ?, visibility = ?, updated_at = ?, shared = 'none', shared_at = NULL WHERE ${STILL}`,
    ).bind(on ? 1 : 0, owner, visibility, Date.now(), ...still(row)),
    closeReports(env, id, Date.now(), by.actor, "SELECT 1 FROM projects WHERE id = ? AND template = ? AND shared = 'none'", [
      id,
      on ? 1 : 0,
    ]),
  ]);
  const after = (await getProjectRow(env, id, scope)) ?? (await getProjectRow(env, id, { owner }));
  if (!after) throw new HttpError('Not found', 404);
  // Nothing applied: the row changed between the read and the batch. If
  // that change was this one, made by another request, it is done.
  if (!done.at(-2)?.meta.changes && (after.template === 1) !== on) {
    throw new HttpError('The project changed meanwhile; try again', 409);
  }
  return after;
}

export async function deleteProject(env: Env, id: string, scope: OwnerScope): Promise<void> {
  const row = await ownedRow(env, id, scope);

  // Remove all of the project's R2 objects, then the row.
  const prefix = prefixFor(row);
  let cursor: string | undefined;
  do {
    const listing = await env.BUCKET.list({ prefix, cursor });
    if (listing.objects.length > 0) {
      await env.BUCKET.delete(listing.objects.map((o) => o.key));
    }
    cursor = listing.truncated ? listing.cursor : undefined;
  } while (cursor);

  const { sql, binds } = where(scope);
  await env.DB.prepare(`DELETE FROM projects WHERE id = ? AND ${sql}`)
    .bind(id, ...binds)
    .run();
}

export async function putFrame(
  env: Env,
  id: string,
  index: number,
  body: ArrayBuffer,
  scope: OwnerScope,
): Promise<string> {
  const row = await ownedRow(env, id, scope);
  const key = prefixFor(row) + frameFile(index);
  await env.BUCKET.put(key, body, { httpMetadata: { contentType: 'model/gltf-binary' } });
  // The owner's own project, listed in the community gallery: new content
  // goes back for review (UNLIST), as a member's frame would send it.
  if (row.shared === 'public') {
    await env.DB.prepare(`UPDATE projects SET ${UNLIST}, updated_at = ? WHERE id = ? AND shared = 'public'`).bind(Date.now(), id).run();
  }
  return key;
}

/**
 * Store a project's gallery thumbnail. Every client encodes it as a JPEG
 * (Viewer.captureThumbnail), and it is served back as image/jpeg, so
 * anything that does not start like one is refused: the stored type is
 * then always true of the bytes behind it.
 */
export async function putThumb(env: Env, id: string, body: ArrayBuffer, scope: OwnerScope): Promise<void> {
  const head = new Uint8Array(body, 0, Math.min(3, body.byteLength));
  if (head.length < 3 || head[0] !== 0xff || head[1] !== 0xd8 || head[2] !== 0xff) {
    throw new HttpError('thumbnail: expected a JPEG', 415);
  }
  const row = await ownedRow(env, id, scope);
  await env.BUCKET.put(prefixFor(row) + THUMB_FILE, body, {
    httpMetadata: { contentType: 'image/jpeg' },
  });
  // Bump updated_at so the gallery's ?v cache-buster picks up the new thumbnail.
  const { sql, binds } = where(scope);
  await env.DB.prepare(`UPDATE projects SET updated_at = ?, ${UNLIST} WHERE id = ? AND ${sql}`)
    .bind(Date.now(), id, ...binds)
    .run();
}

/**
 * Close the open reports of a project that has left the community gallery
 * (§13): resolved now, by `by`, as `outcome`. With `onlyIf`, only while
 * that holds when the statement runs, so in a batch it applies exactly
 * when the change it follows did.
 */
export function closeReports(
  env: Env,
  id: string,
  now: number,
  by: string,
  onlyIf?: string,
  binds: unknown[] = [],
  outcome: 'dismissed' | 'hidden' | 'removed' = 'removed',
): D1PreparedStatement {
  return env.DB.prepare(
    `UPDATE reports SET resolved_at = ?, resolved_by = ?, outcome = ?
     WHERE project_id = ? AND resolved_at IS NULL${onlyIf ? ` AND EXISTS (${onlyIf})` : ''}`,
  ).bind(now, by, outcome, id, ...binds);
}

// --- scene files --------------------------------------------------------
//
// A scene's file is uploaded in parts, checked and counted as it comes:
// functions/_shared/uploads.ts, for owner tools and accounts alike.
