// What an upload must be before R2 sees it (docs/accounts.md §4): a
// scene's first part gzip or the bare container, its header read and held
// to what the app opens, one thing wrong at a time (422 bad_scene with the
// reason; 415 bad_type for what is no scene at all); the last part's gzip
// trailer held to the header; thumbnails JPEGs, polyglots served inert;
// frames glTF 2.0, raw or gzipped. Owner tools' scene uploads are checked
// the same, since templates reach every visitor. And shared/bozz.ts, the
// one reader both sides use.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  Browser,
  MiB,
  asOwner,
  bozz,
  bozzOf,
  concat,
  container,
  glb,
  jpeg,
  parts,
  same,
  sceneHeader,
  seedSession,
  seedUser,
  seededToken,
} from '../lib.mjs';

export const needs = ['on', 'off'];

const T = 2_800_000_000_000;
const MEMBER = 'u-cnmember000000000000000000';

export const seed = {
  sql: [seedUser({ id: MEMBER, handle: 'cnmember' }), seedSession({ name: 'cn-member', id: 's-cnmember', user: MEMBER, created: T })].join('\n'),
};

const text = (s) => new TextEncoder().encode(s);

/**
 * Give the scene's object the record an OBJ import keeps of the file's
 * numbering (SavedMesh.source), its arrays added to the table: four file
 * vertices (one no face uses) on the object's three, level 0 as imported,
 * one triangle with texture coordinates, the
 * vt lines and one kept line as text, and Z-up's turn. `edit` then has
 * its way with the record.
 */
const withSource = (h, edit) => {
  const add = (t, len) => {
    const off = h.buffers.reduce((end, b) => Math.max(end, b.off + b.len * 4), 0);
    h.buffers.push({ t, off, len });
    return { __buf: h.buffers.length - 1 };
  };
  const source = {
    v: 1,
    nbFileVertices: 4,
    toEngine: add('u32', 4),
    loose: add('f32', 3),
    base: add('f32', 9),
    faceSizes: add('u32', 1),
    faceVerts: add('u32', 3),
    faceUVs: add('u32', 3),
    nbUVs: 3,
    textBytes: 23,
    text: add('u32', 6),
    extraAt: add('u32', 1),
    fileToLocal: [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1],
  };
  h.scene.meshes[0].source = source;
  edit?.(source, h);
};

/**
 * Give the scene's object poly groups (SavedMesh.groups, polyGroups.ts):
 * version 2 by default, one u32 a face of level 0 (one face here); with
 * `v: 1`, one a face of the top level. `levels: 2` adds a level above the
 * base first, so the top has four faces to level 0's one. Two names, and a
 * u8 hidden flag a name; with `colors`, a u32 colour a name (2026-11-01,
 * 0xRRGGBB or 0xFFFFFFFF for the default hue). `edit` then has its way
 * with them.
 */
const withGroups = (h, edit, { v = 2, levels = 1, len, colors = false } = {}) => {
  const add = (t, n) => {
    const end = h.buffers.reduce((e, b) => Math.max(e, b.off + b.len * (b.t === 'u8' ? 1 : 4)), 0);
    h.buffers.push({ t, off: Math.ceil(end / 4) * 4, len: n });
    return { __buf: h.buffers.length - 1 };
  };
  const mesh = h.scene.meshes[0];
  for (let k = 1; k < levels; k++) {
    const n = mesh.levels[0].nbVertices * 2;
    mesh.levels.push({ nbVertices: n, vertices: add('f32', n * 3), normals: null, colors: add('f32', n * 3), materials: add('f32', n * 3), detailsXYZ: null, detailsRGB: null, detailsPBR: null });
  }
  const faces = len ?? (v === 1 ? mesh.nbBaseFaces * 4 ** (levels - 1) : mesh.nbBaseFaces);
  const groups = { v, faces: add('u32', faces), names: ['Group 1', 'Top'], hidden: add('u8', 2) };
  if (colors) groups.colors = add('u32', 2);
  mesh.groups = groups;
  edit?.(groups, h);
};

/**
 * Give the scene's object sculpt layers (SavedMesh.layers, layersRecord.ts):
 * version 2 by default, as the app writes them. One layer that moved two
 * vertices (u32 ids, f32 displacements, three a vertex), and with `full` a
 * group and a layer inside it with a mask (u8 values and u32 run lengths,
 * one of each a run). `edit` then has its way with them.
 */
const withLayers = (h, edit, { v = 2, full = false } = {}) => {
  const add = (t, n) => {
    const end = h.buffers.reduce((e, b) => Math.max(e, b.off + b.len * (b.t === 'u8' ? 1 : 4)), 0);
    h.buffers.push({ t, off: Math.ceil(end / 4) * 4, len: n });
    return { __buf: h.buffers.length - 1 };
  };
  const items = [{ name: 'Layer 1', weight: 1, visible: true, ids: add('u32', 2), vals: add('f32', 6) }];
  if (full) {
    items.push({ name: 'Group 1', weight: 1, visible: true, kind: 'group' });
    items.push({ name: 'Layer 2', weight: 0.5, visible: true, parent: 1, ids: add('u32', 1), vals: add('f32', 3), maskVals: add('u8', 3), maskLens: add('u32', 3) });
  }
  const layers = { v, active: 0, items };
  h.scene.meshes[0].layers = layers;
  edit?.(layers, h);
};

/**
 * Give the scene its cameras (SavedScene.cameras, cameras.ts; docs/ui-spec.md, "Cameras"): version 1, as the app
 * writes them. Two cameras, the second locked and tied to a picture's id, the first in use, and the working view
 * kept while it is. `edit` then has its way with the record.
 */
const withCameras = (h, edit) => {
  const cam = (id, name, extra = {}) => ({ id, name, position: [30, 20, 40], target: [0, 10, 0], up: [0, 1, 0], lens: 50, projection: 'perspective', orthoSize: 31.2, locked: false, reference: null, ...extra });
  const cameras = {
    v: 1,
    active: 'c1',
    working: { position: [10, 10, 10], target: [0, 0, 0], up: [0, 1, 0], lens: 35, projection: 'orthographic', orthoSize: 18.5 },
    items: [cam('c1', 'Camera 1'), cam('c2', 'Camera 2', { locked: true, reference: 'r1abc' })],
  };
  h.scene.cameras = cameras;
  edit?.(cameras, h);
};

/** Give the scene an armature (SavedScene.armature): version 1, posed mannequin on centimetres. */
const withArmature = (h, edit) => {
  const armature = {
    v: 1,
    name: 'Armature',
    state: {
      v: 1,
      preset: 'mannequin-male-realistic',
      root: { position: [0, 95, 0], quaternion: [0, 0, 0, 1] },
      pose: { 'upperarm.L': [30, 0, -40] },
      proportions: {},
    },
    symmetry: false,
    units: 'cm',
    mannequin: { hidden: false, material: { albedo: '#8b917c', roughness: 0.55, metalness: 0 } },
  };
  h.scene.armature = armature;
  edit?.(armature, h);
};

export async function run({ checks, on, off, compileShared, repo }) {
  const member = new Browser(on, { ip: '198.51.100.60', clock: { now: T + 60_000 } });
  member.jar.set('__Host-bz_session', seededToken('cn-member'));
  const create = async (mode, title) => (await member.call('POST', '/api/me/projects', { json: { title, mode } })).json?.id;
  const sc = await create('scene', 'Checked scene');
  const tl = await create('timelapse', 'Checked frames');
  const scene = `/api/me/projects/${sc}/scene`;
  /** A whole file sent as one upload's part 1, its size declared as `size`: the answer to the part. */
  const send = async (file, size = file.length) => {
    const up = (await member.call('POST', scene, { json: { size } })).json;
    return { up, r: await member.call('PUT', `${scene}?upload=${encodeURIComponent(up?.uploadId)}&part=1`, { bytes: file }) };
  };

  // --- not a scene at all ----------------------------------------------------------------------
  let t = checks('functions: content, not a scene');
  for (const [bytes, what] of [
    [concat(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), new Uint8Array(64)), 'a PNG'],
    [text('<!doctype html><script>alert(1)</script>'), 'an HTML page'],
    [concat(text('PK'), new Uint8Array([3, 4]), new Uint8Array(60)), 'a zip'],
    [new Uint8Array([0x1f, 0x8b]), 'two bytes of gzip magic and nothing after'],
  ]) {
    const { r } = await send(bytes);
    t.ok(r.status === 415 && r.json?.code === 'bad_type', `${what} as a scene: 415 bad_type (${r.status} ${r.json?.code})`);
  }
  const { r: plain } = await send(new Uint8Array(gzipSync(text('hello, not a scene at all, just some words'))));
  t.ok(plain.status === 422 && plain.json?.code === 'bad_scene' && plain.json?.reason === 'This file is not a Bozzetto scene', `gzip of something else: 422 bad_scene, with the reason (${plain.status} ${JSON.stringify(plain.json)})`);
  t.report();

  // --- the header, one thing at a time -----------------------------------------------------------------
  t = checks('functions: content, a bad header');
  const deep = (h) => {
    let o = (h.scene.look = {});
    for (let i = 0; i < 40; i++) o = o.a = {};
  };
  const cases = [
    [container('', 0), /not a Bozzetto scene/, 'a header of no length'],
    [container('{"scene": ', 0), /not a Bozzetto scene/, 'a header that is not JSON'],
    [container(JSON.stringify({ scene: sceneHeader().scene }), 0), /not a Bozzetto scene/, 'no buffers table'],
    [bozz({ edit: (h) => (h.buffers[0].t = 'f64') }), /a bad buffer entry/, 'a buffer of a kind there is not'],
    [bozz({ edit: (h) => h.buffers.push({ ...h.buffers[1] }) }), /arrays that overlap/, 'two arrays in one place'],
    [container(JSON.stringify({ ...sceneHeader(), buffers: [{ t: 'f32', off: 0, len: 300_000_000 }] }), 0), /too large to open/, 'over 1 GiB unpacked'],
    [bozz({ edit: (h) => (h.scene.look = { pad: 'x'.repeat(MiB + 10) }) }), /over the 1 MiB/, 'a header over the 1 MiB the server reads'],
    [bozz({ raw: true }).subarray(0, 40), /cut short/, 'a header cut short'],
    [bozz({ edit: (h) => (h.scene.v = 6) }), /version/, 'a version the app does not read'],
    [bozz({ edit: (h) => (h.scene.meshes = null) }), /no objects/, 'meshes is not a list'],
    [bozz({ edit: (h) => { h.scene.meshes = []; h.buffers = []; h.scene.active = 1; } }), /no object is selected/, 'an empty scene selecting object 1'],
    [bozz({ edit: (h) => (h.scene.active = 1) }), /no object is selected/, 'a selected object past the last'],
    [bozz({ edit: (h) => (h.buffers[0].t = 'f32') }), /faces of the wrong kind or size/, 'faces that are floats'],
    [bozz({ edit: (h) => (h.scene.meshes[0].nbBaseFaces = 2) }), /faces of the wrong kind or size/, 'fewer faces than it says'],
    [bozz({ edit: (h) => (h.scene.meshes[0].baseFaces = { __buf: 99 }) }), /a missing array/, 'a reference past the table'],
    [bozz({ edit: (h) => (h.scene.meshes[0].baseFaces = { __buf: 0.5 }) }), /a bad array reference/, 'a reference that is not a whole number'],
    [bozz({ edit: (h) => (h.scene.meshes[0].levels[0].colors = { __buf: 1 }) }), /an array used twice/, 'one array used twice'],
    [bozz({ edit: (h) => (h.scene.meshes[0].levels = []) }), /no levels/, 'an object with no levels'],
    [bozz({ edit: (h) => (h.scene.meshes[0].sel = 1) }), /selects no level/, 'a selected level past the last'],
    [bozz({ edit: (h) => (h.scene.meshes[0].levels[0].nbVertices = 0) }), /no vertices/, 'a level with no vertices'],
    [bozz({ edit: (h) => (h.buffers[2].t = 'u32') }), /arrays of the wrong kind or size/, 'colours that are not floats'],
    [bozz({ edit: (h) => (h.buffers[1].len = 8) }), /arrays of the wrong kind or size/, 'positions short of three a vertex'],
    [bozz({ edit: (h) => delete h.scene.meshes[0].levels[0].normals }), /arrays of the wrong kind or size/, 'normals neither there nor null'],
    [bozz({ edit: (h) => (h.buffers[4].len = 15) }), /no matrix/, 'a matrix of 15'],
    [bozz({ edit: deep }), /nests too deeply/, 'nesting 40 deep'],
    [bozz({ edit: (h) => (h.scene.look = JSON.parse('{"__proto__": {"polluted": true}}')) }), /__proto__/, 'a field called __proto__'],
    [bozz({ edit: (h) => (h.scene.meshes[0].name = 'n'.repeat(201)) }), /object 1 has a name over 200/, 'an object named in 201 characters'],
    [bozz({ edit: (h) => (h.scene.materials[0].name = 'm'.repeat(201)) }), /a material has a name over 200/, 'a material named in 201 characters'],
    [bozz({ edit: (h) => (h.scene.materials = Array.from({ length: 1025 }, (_, i) => ({ id: `m${i}`, name: 'M' }))) }), /more than 1024 materials/, '1,025 materials'],
    [bozz({ edit: (h) => (h.scene.units = 'ft') }), /units this app does not read/, 'a units marker that is neither centimetres nor metres'],
    // The OBJ numbering record (SavedMesh.source), one thing wrong at a time.
    [bozz({ edit: (h) => withSource(h, (src) => (src.v = 2)) }), /OBJ numbering record/, 'an OBJ record of a version there is not'],
    [bozz({ edit: (h) => withSource(h, (src) => (h.buffers[src.toEngine.__buf].len = 3)) }), /OBJ numbering record/, 'an OBJ record mapping fewer vertices than the file had'],
    [bozz({ edit: (h) => withSource(h, (src) => (h.buffers[src.base.__buf].len = 6)) }), /OBJ numbering record/, "an OBJ record whose level 0 is not the object's"],
    [bozz({ edit: (h) => withSource(h, (src) => (h.buffers[src.faceVerts.__buf].t = 'f32')) }), /OBJ numbering record/, 'an OBJ record whose faces are floats'],
    [bozz({ edit: (h) => withSource(h, (src) => (h.buffers[src.faceUVs.__buf].len = 2)) }), /OBJ numbering record/, 'an OBJ record with texture corners short of its faces'],
    [bozz({ edit: (h) => withSource(h, (src) => (src.text = null)) }), /OBJ numbering record/, 'an OBJ record that says it has text and has none'],
    [bozz({ edit: (h) => withSource(h, (src) => (src.fileToLocal = src.fileToLocal.slice(0, 15))) }), /OBJ numbering record/, 'an OBJ record with a transform of 15'],
    [bozz({ edit: (h) => withSource(h, (src) => (src.nbFileVertices = 4 + 8_000_000)) }), /OBJ numbering record/, 'an OBJ record past the vertex ceiling'],
    [bozz({ edit: (h) => withSource(h, (src) => (src.faceSizes = [3])) }), /OBJ numbering record/, 'an OBJ record whose face sizes are no array'],
    // The poly groups (SavedMesh.groups), one thing wrong at a time.
    [bozz({ edit: (h) => withGroups(h, (g) => (g.v = 3)) }), /bad poly groups \(a version/, 'poly groups of a version there is not'],
    [bozz({ edit: (h) => withLayers(h, (l) => (l.v = 3)) }), /bad layers \(not a record this app reads/, 'sculpt layers of a version there is not'],
    [bozz({ edit: (h) => withLayers(h, (l, hh) => (hh.buffers[l.items[0].vals.__buf].len = 5)) }), /bad layers \(data of the wrong kind or size/, 'a layer whose displacements are not three a vertex'],
    [bozz({ edit: (h) => withLayers(h, (l, hh) => (hh.buffers[l.items[2].maskLens.__buf].len = 2), { full: true }) }), /bad layers \(a mask of the wrong kind or size/, 'a layer mask with fewer run lengths than values'],
    [bozz({ edit: (h) => withLayers(h, (l, hh) => (hh.buffers[l.items[2].maskLens.__buf].t = 'f32'), { full: true }) }), /bad layers \(a mask of the wrong kind or size/, 'a layer mask whose run lengths are floats'],
    [bozz({ edit: (h) => withLayers(h, (l) => delete l.items[2].maskLens, { full: true }) }), /bad layers \(a mask of the wrong kind or size/, 'a layer mask with no run lengths'],
    [bozz({ edit: (h) => withGroups(h, (g, hh) => (hh.buffers[g.faces.__buf].len = 0)) }), /bad poly groups \(not one group a face of its level 0/, 'poly groups (version 2) for fewer faces than level 0 has'],
    [bozz({ edit: (h) => withGroups(h, null, { levels: 2, len: 4 }) }), /bad poly groups \(not one group a face of its level 0/, 'poly groups (version 2) sized to the top level of two'],
    [bozz({ edit: (h) => withGroups(h, null, { v: 1, levels: 2, len: 1 }) }), /bad poly groups \(not one group a face of its top level/, 'poly groups (version 1) sized to level 0 of two'],
    [bozz({ edit: (h) => withGroups(h, (g, hh) => (hh.buffers[g.faces.__buf].t = 'f32')) }), /bad poly groups \(not one group a face/, 'poly groups that are floats'],
    [bozz({ edit: (h) => withGroups(h, (g) => (g.faces = [0])) }), /bad poly groups \(not one group a face/, 'poly groups as a plain list'],
    [bozz({ edit: (h) => withGroups(h, (g) => (g.names = [])) }), /bad poly groups \(not 1 to 4096 names/, 'poly groups with no names'],
    [bozz({ edit: (h) => withGroups(h, (g) => (g.names = Array.from({ length: 4097 }, (_, i) => `G${i}`))) }), /bad poly groups \(not 1 to 4096 names/, '4,097 poly groups'],
    [bozz({ edit: (h) => withGroups(h, (g) => (g.names[1] = 'n'.repeat(201))) }), /bad poly groups \(a name that is not one/, 'a poly group named in 201 characters'],
    [bozz({ edit: (h) => withGroups(h, (g) => (g.names[1] = 7)) }), /bad poly groups \(a name that is not one/, 'a poly group named by a number'],
    [bozz({ edit: (h) => withGroups(h, (g, hh) => (hh.buffers[g.hidden.__buf].len = 1)) }), /bad poly groups \(hidden flags/, 'hidden flags short of the groups'],
    [bozz({ edit: (h) => withGroups(h, (g, hh) => (hh.buffers[g.hidden.__buf].t = 'u32')) }), /bad poly groups \(hidden flags/, 'hidden flags of four bytes each'],
    [bozz({ edit: (h) => withGroups(h, (g, hh) => (hh.buffers[g.colors.__buf].len = 1), { colors: true }) }), /bad poly groups \(colours that are not one a group/, 'group colours short of the groups'],
    [bozz({ edit: (h) => withGroups(h, (g, hh) => (hh.buffers[g.colors.__buf].len = 3), { colors: true }) }), /bad poly groups \(colours that are not one a group/, 'group colours past the groups'],
    [bozz({ edit: (h) => withGroups(h, (g, hh) => (hh.buffers[g.colors.__buf].t = 'f32'), { colors: true }) }), /bad poly groups \(colours that are not one a group/, 'group colours that are floats'],
    [bozz({ edit: (h) => withGroups(h, (g, hh) => (hh.buffers[g.colors.__buf].t = 'u8'), { colors: true }) }), /bad poly groups \(colours that are not one a group/, 'group colours of one byte each'],
    [bozz({ edit: (h) => withGroups(h, (g) => (g.colors = [0xff0000, 0xffffffff]), { colors: true }) }), /bad poly groups \(colours that are not one a group/, 'group colours as a plain list'],
    // The cameras (SavedScene.cameras), one thing wrong at a time.
    [bozz({ edit: (h) => withCameras(h, (c) => (c.v = 2)) }), /bad cameras \(a version this app does not read/, 'cameras of a version there is not'],
    [bozz({ edit: (h) => (h.scene.cameras = [1, 2]) }), /bad cameras \(a version this app does not read/, 'cameras as a plain list'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items = [])) }), /bad cameras \(not 1 to 64 cameras/, 'a cameras record with no cameras'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items = Array.from({ length: 65 }, (_, i) => ({ ...c.items[0], id: `c${i}` })))) }), /bad cameras \(not 1 to 64 cameras/, '65 cameras'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[1].id = 'c1')) }), /bad cameras \(two cameras with one id/, 'two cameras with one id'],
    [bozz({ edit: (h) => withCameras(h, (c) => delete c.items[0].id) }), /bad cameras \(a camera with no id/, 'a camera with no id'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[0].name = 'n'.repeat(201))) }), /bad cameras \(a name that is not text/, 'a camera named in 201 characters'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[0].position = [1, 2])) }), /bad cameras \(a camera has a place, target or up/, 'a camera whose place is two numbers'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[0].target = [30, 20, 40])) }), /bad cameras \(a camera looks from where it looks at/, 'a camera that looks at where it stands'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[0].up = 'y')) }), /bad cameras \(a camera has a place, target or up/, 'a camera whose up is text'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[0].lens = 0)) }), /bad cameras \(a camera has a lens/, 'a camera with a lens of no millimetres'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[0].projection = 'fisheye')) }), /bad cameras \(a camera has a projection/, 'a camera with a projection there is not'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[0].orthoSize = -1)) }), /bad cameras \(a camera has a size/, 'a camera with a negative size'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[0].locked = 'yes')) }), /bad cameras \(a camera whose lock/, 'a camera whose lock is a word'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.items[0].reference = 7)) }), /bad cameras \(a tied picture/, 'a camera tied to a number'],
    [bozz({ edit: (h) => withCameras(h, (c) => delete c.items[0].reference) }), /bad cameras \(a tied picture/, 'a camera that says nothing of its picture'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.active = 'c9')) }), /bad cameras \(a camera in use that is not in the list/, 'a camera in use that is not in the list'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.working.position = [0, 0, 0])) }), /bad cameras \(the working view looks from where it looks at/, 'a working view that looks at where it stands'],
    [bozz({ edit: (h) => withCameras(h, (c) => (c.working = 'free')) }), /bad cameras \(a working view that is not one/, 'a working view that is text'],
    // The armature (SavedScene.armature), one thing wrong at a time.
    [bozz({ edit: (h) => withArmature(h, (a) => (a.v = 2)) }), /bad armature \(a version this app does not read/, 'an armature of a version there is not'],
    [bozz({ edit: (h) => withArmature(h, (a) => delete a.state) }), /bad armature \(no pose state/, 'an armature with no pose state'],
    [bozz({ edit: (h) => withArmature(h, (a) => (a.state.preset = '')) }), /bad armature \(no figure preset/, 'an armature with an empty preset'],
    [bozz({ edit: (h) => withArmature(h, (a) => (a.units = 'ft')) }), /bad armature \(units this app does not read/, 'an armature in feet'],
    [bozz({ edit: (h) => withArmature(h, (a) => (a.mannequin.material.roughness = 2)) }), /bad armature \(a mannequin roughness/, 'an armature with roughness past 1'],
    [bozz({ edit: (h) => (h.buffers[0].t = 'u16') }), /a bad buffer entry/, 'a buffer of sixteen-bit numbers'],
  ];
  for (const [file, reason, what] of cases) {
    const { r } = await send(file);
    t.ok(r.status === 422 && r.json?.code === 'bad_scene' && reason.test(r.json?.reason ?? ''), `${what}: 422 bad_scene (${r.status} ${r.json?.reason})`);
  }
  const ok200 = bozz({ edit: (h) => (h.scene.meshes[0].name = 'n'.repeat(200)) });
  const { r: fine } = await send(ok200);
  t.ok(fine.status === 201, `a name of exactly 200 characters is taken (${fine.status} ${fine.json?.reason ?? ''})`);
  // The units marker (src/viewer/units.ts): a scene in centimetres says
  // so, and one saved while a unit was a metre is still taken.
  const { r: centimetres } = await send(bozz({ edit: (h) => (h.scene.units = 'cm') }));
  t.ok(centimetres.status === 201, `a scene marked in centimetres is taken (${centimetres.status} ${centimetres.json?.reason ?? ''})`);
  const { r: metres } = await send(bozz({ edit: (h) => (h.scene.units = 'm') }));
  t.ok(metres.status === 201, `a scene marked in metres is taken (${metres.status} ${metres.json?.reason ?? ''})`);
  // An object imported from OBJ keeps the file's numbering in the scene.
  const { r: numbered } = await send(bozz({ edit: (h) => withSource(h) }));
  t.ok(numbered.status === 201, `a scene with an OBJ numbering record is taken (${numbered.status} ${numbered.json?.reason ?? ''})`);
  const { r: noUVs } = await send(bozz({ edit: (h) => withSource(h, (src) => Object.assign(src, { faceUVs: null, nbUVs: 0, textBytes: 0, text: null, extraAt: null })) }));
  t.ok(noUVs.status === 201, `and one without texture coordinates or kept lines (${noUVs.status} ${noUVs.json?.reason ?? ''})`);
  // Poly groups (version 2), with a u8 array for their hidden flags, and without one.
  const { r: grouped } = await send(bozz({ edit: (h) => withGroups(h) }));
  t.ok(grouped.status === 201, `a scene with poly groups and their hidden flags (a u8 array) is taken (${grouped.status} ${grouped.json?.reason ?? ''})`);
  const { r: noHidden } = await send(bozz({ edit: (h) => withGroups(h, (g) => delete g.hidden) }));
  t.ok(noHidden.status === 201, `and one with nothing hidden (${noHidden.status} ${noHidden.json?.reason ?? ''})`);
  // Sculpt layers: version 2 is what the app writes (groups and masks), version 1 what it wrote before.
  const { r: layered } = await send(bozz({ edit: (h) => withLayers(h) }));
  t.ok(layered.status === 201, `a scene with sculpt layers of version 2, as the app writes them, is taken (${layered.status} ${layered.json?.reason ?? ''})`);
  const { r: layeredFull } = await send(bozz({ edit: (h) => withLayers(h, null, { full: true }) }));
  t.ok(layeredFull.status === 201, `and one with a group and a masked layer (${layeredFull.status} ${layeredFull.json?.reason ?? ''})`);
  const { r: layeredOld } = await send(bozz({ edit: (h) => withLayers(h, null, { v: 1 }) }));
  t.ok(layeredOld.status === 201, `and version 1 still is (${layeredOld.status} ${layeredOld.json?.reason ?? ''})`);
  const { r: coloured } = await send(bozz({ edit: (h) => withGroups(h, null, { colors: true }) }));
  t.ok(coloured.status === 201, `and one with group colours, a u32 array of one a group (${coloured.status} ${coloured.json?.reason ?? ''})`);
  const { r: bareGroups } = await send(bozz({ raw: true, edit: (h) => withGroups(h) }));
  t.ok(bareGroups.status === 201, `and a bare one, its u8 array padded to four bytes (${bareGroups.status} ${bareGroups.json?.reason ?? ''})`);
  const { r: v2Two } = await send(bozz({ edit: (h) => withGroups(h, null, { levels: 2 }) }));
  t.ok(v2Two.status === 201, `poly groups version 2 on two levels, one a face of level 0, are taken (${v2Two.status} ${v2Two.json?.reason ?? ''})`);
  const { r: v1Two } = await send(bozz({ edit: (h) => withGroups(h, null, { v: 1, levels: 2 }) }));
  t.ok(v1Two.status === 201, `and version 1 (2026-10-31), one a face of the top level's four, still is (${v1Two.status} ${v1Two.json?.reason ?? ''})`);
  t.report();

  // --- the file as a whole ------------------------------------------------------------------------
  t = checks('functions: content, the whole file');
  const good = bozz({ vertices: 100, seed: 11 });
  let { up, r } = await send(good);
  let done = await member.call('POST', `${scene}?upload=${encodeURIComponent(up.uploadId)}`, { json: { parts: [r.json], objects: 1, tris: 1 } });
  let back = await member.call('GET', `/api/me/media/${sc}/scene.bozz`);
  t.ok(r.status === 201 && done.status === 200 && same(back.bytes, good), `a gzipped scene as the app writes one goes in whole (${r.status}, ${done.status}, ${back.status})`);
  const bare = bozz({ vertices: 100, seed: 12, raw: true });
  ({ up, r } = await send(bare));
  done = await member.call('POST', `${scene}?upload=${encodeURIComponent(up.uploadId)}`, { json: { parts: [r.json], objects: 1, tris: 1 } });
  back = await member.call('GET', `/api/me/media/${sc}/scene.bozz`);
  t.ok(r.status === 201 && done.status === 200 && same(back.bytes, bare), `so does a bare one, from a browser without CompressionStream (${r.status}, ${done.status})`);
  ({ r } = await send(concat(bare, new Uint8Array(4)), bare.length + 4));
  t.ok(r.status === 422 && /size is not what its header says/.test(r.json?.reason ?? ''), `a bare one longer than its header says: 422 (${r.status} ${r.json?.reason})`);
  // Whole in part 1, the trailer is the inflater's to refuse as well, and
  // which of the two speaks first depends on where its buffers fall.
  ({ r } = await send(bozz({ trailer: 7 })));
  t.ok(r.status === 422 && /does not end where its header says|does not decompress/.test(r.json?.reason ?? ''), `a gzip trailer that says another size: 422 (${r.status} ${r.json?.reason})`);
  const longer = new Uint8Array(gzipSync(concat(bozz({ raw: true }), new Uint8Array(400))));
  ({ r } = await send(longer));
  t.ok(r.status === 422 && /does not end where its header says/.test(r.json?.reason ?? ''), `a file that inflates past what its header says: 422 (${r.status} ${r.json?.reason})`);
  const big = bozzOf(9 * MiB, 13);
  new DataView(big.buffer, big.byteOffset).setUint32(big.length - 4, 12345, true);
  const [b1, b2] = parts(big, 8 * MiB);
  const bigUp = (await member.call('POST', scene, { json: { size: big.length } })).json;
  const q1 = await member.call('PUT', `${scene}?upload=${encodeURIComponent(bigUp.uploadId)}&part=1`, { bytes: b1 });
  const q2 = await member.call('PUT', `${scene}?upload=${encodeURIComponent(bigUp.uploadId)}&part=2`, { bytes: b2 });
  t.ok(q1.status === 201 && q2.status === 422 && /does not end/.test(q2.json?.reason ?? ''), `in parts, the last one is held to part 1's header (${q1.status}, ${q2.status} ${q2.json?.reason})`);
  const usage = (await member.call('GET', '/api/me')).json?.usage;
  t.eq(usage?.reserved, b1.length, 'and what was refused is not reserved');
  back = await member.call('GET', `/api/me/media/${sc}/scene.bozz`);
  t.ok(same(back.bytes, bare), 'none of the refused files reached the stored one');
  t.report();

  // --- thumbnails and frames -------------------------------------------------------------------
  t = checks('functions: content, thumbnails and frames');
  for (const [bytes, what] of [
    [text('GIF89a<script>alert(1)</script>'), 'a GIF with a script in it'],
    [text('<!doctype html><title>x</title>'), 'an HTML page'],
    [concat(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), new Uint8Array(64)), 'a PNG'],
  ]) {
    r = await member.call('POST', `/api/me/projects/${tl}/thumb`, { bytes });
    t.ok(r.status === 415 && r.json?.code === 'bad_type', `${what} as a thumbnail: 415 bad_type (${r.status} ${r.json?.code})`);
  }
  const polyglot = concat(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), text('<html><script>alert(document.cookie)</script></html>'));
  r = await member.call('POST', `/api/me/projects/${tl}/thumb`, { bytes: polyglot });
  back = await member.call('GET', `/api/me/media/${tl}/thumb.jpg`);
  const h = (name) => back.headers.get(name);
  t.ok(r.status === 201 && back.status === 200 && same(back.bytes, polyglot), `a JPEG start with a page after it is taken, as a JPEG may be anything after (${r.status})`);
  t.ok(h('content-type') === 'image/jpeg' && h('x-content-type-options') === 'nosniff' && h('content-security-policy') === "default-src 'none'; sandbox" && h('content-disposition') === 'inline', `and served as an image no browser runs: image/jpeg, nosniff, sandboxed (${h('content-type')} ${h('content-security-policy')})`);
  for (const [bytes, what] of [
    [new Uint8Array(200).fill(7), 'bytes that are nothing'],
    [glb({ raw: true, version: 1 }), 'glTF 1'],
    [glb({ raw: true, length: 99 }), 'a GLB whose header gives another length'],
    [glb({ version: 1 }), 'glTF 1, gzipped'],
    [glb({ length: 99 }), 'a gzipped GLB whose header gives another length'],
    [new Uint8Array(gzipSync(text('not a model, only words, gzipped'))), 'gzip of something else'],
    [text('glTF'), 'the magic alone'],
  ]) {
    r = await member.call('POST', `/api/me/projects/${tl}/frames?index=0`, { bytes });
    t.ok(r.status === 415 && r.json?.code === 'bad_type', `${what} as a frame: 415 bad_type (${r.status} ${r.json?.code})`);
  }
  const rawFrame = glb({ raw: true, seed: 3 });
  const gzFrame = glb({ seed: 4 });
  const f1 = await member.call('POST', `/api/me/projects/${tl}/frames?index=0`, { bytes: rawFrame });
  const f2 = await member.call('POST', `/api/me/projects/${tl}/frames?index=1`, { bytes: gzFrame });
  back = await member.call('GET', `/api/me/media/${tl}/frames/sd/0001.glb`);
  t.ok(f1.status === 201 && f2.status === 201 && same(back.bytes, gzFrame), `glTF 2.0, raw and gzipped, is taken (${f1.status}, ${f2.status})`);
  t.report();

  // --- owner tools' scenes ------------------------------------------------------------------
  t = checks("functions: content, owner tools' scenes are checked too");
  const owner = (method, path, opts = {}) => off.call(method, path, { headers: asOwner, ...opts });
  const made = await owner('POST', '/admin/api/projects', { json: { mode: 'scene', title: 'Template scene' } });
  const os = `/admin/api/projects/${made.json?.id}/scene`;
  /** Owner tools' upload as the 0.5 client starts it: no size declared. */
  const ownerSend = async (file, size) => {
    const u = (await owner('POST', os, size === undefined ? {} : { json: { size } })).json?.uploadId;
    return { u, r: await owner('PUT', `${os}?upload=${encodeURIComponent(u)}&part=1`, { bytes: file }) };
  };
  let o = await ownerSend(concat(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), new Uint8Array(32)));
  t.ok(o.r.status === 415 && o.r.json?.code === 'bad_type', `a PNG as a template's scene: 415 bad_type (${o.r.status})`);
  o = await ownerSend(bozz({ edit: (hd) => (hd.scene.v = 9) }));
  t.ok(o.r.status === 422 && o.r.json?.code === 'bad_scene' && /version/.test(o.r.json?.reason ?? ''), `a bad header: 422 bad_scene (${o.r.status} ${o.r.json?.reason})`);
  o = await ownerSend(longer, undefined);
  const noSize = o.r.status;
  o = await ownerSend(longer, longer.length);
  t.ok(noSize === 201 && o.r.status === 422 && /does not end where its header says/.test(o.r.json?.reason ?? ''), `a file longer than its header says passes without a size declared, as the 0.5 client sends none, and not with one (${noSize}, ${o.r.status} ${o.r.json?.reason})`);
  const tpl = bozz({ vertices: 64, seed: 21 });
  const big2 = bozzOf(9 * MiB, 22);
  const [c1, c2] = parts(big2, 8 * MiB);
  let u2 = (await owner('POST', os)).json?.uploadId;
  r = await owner('PUT', `${os}?upload=${encodeURIComponent(u2)}&part=2`, { bytes: c2 });
  t.ok(r.status === 400, `part 2 before part 1: 400 (${r.status} ${r.json?.error})`);
  const c1r = await owner('PUT', `${os}?upload=${encodeURIComponent(u2)}&part=1`, { bytes: c1 });
  const c2r = await owner('PUT', `${os}?upload=${encodeURIComponent(u2)}&part=2`, { bytes: c2 });
  r = await owner('POST', `${os}?upload=${encodeURIComponent(u2)}`, { json: { parts: [c2r.json], objects: 1, tris: 1 } });
  t.ok(c1r.status === 201 && c2r.status === 201 && r.status === 400, `finishing must name every part from 1, so no unchecked part can stand alone (${r.status} ${r.json?.error})`);
  r = await owner('POST', `${os}?upload=${encodeURIComponent(u2)}`, { json: { parts: [c1r.json, c2r.json], objects: 1, tris: 1 } });
  t.ok(r.status === 200 && r.json?.scene?.bytes === big2.length, `with every part it completes (${r.status} ${JSON.stringify(r.json?.scene)})`);
  o = await ownerSend(tpl);
  r = await owner('POST', `${os}?upload=${encodeURIComponent(o.u)}`, { json: { parts: [o.r.json], objects: 1, tris: 1 } });
  back = await owner('GET', `/admin/api/media/${made.json?.id}/scene.bozz`);
  t.ok(o.r.status === 201 && r.status === 200 && same(back.bytes, tpl), `a good one goes in as before (${o.r.status}, ${r.status})`);
  t.report();

  // --- the one reader ---------------------------------------------------------------------------
  t = checks('functions: content, shared/bozz.ts');
  const load = await compileShared();
  const bozzTs = await load('../../shared/bozz');
  const content = await load('content');
  const head = bozz({ raw: true });
  t.eq(bozzTs.readLayout(head.subarray(0, 8)), 8 + new DataView(head.buffer).getUint32(4, true), 'readLayout from the first 8 bytes says how many it takes');
  const layout = bozzTs.readLayout(head);
  t.ok(layout.size === head.length && layout.blobBase % 4 === 0 && layout.buffers.length === 5, `and from those, the layout (${layout.size}, ${layout.blobBase})`);
  let threw = null;
  try {
    bozzTs.checkHeader({ ...layout, scene: { ...layout.scene, v: 2 } });
  } catch (err) {
    threw = err;
  }
  t.ok(threw instanceof bozzTs.SceneFileError && /version/.test(threw.message), `checkHeader throws the app's own error (${threw?.message})`);
  t.eq(content.MAX_SERVER_HEADER, MiB, 'the server reads at most 1 MiB of header');
  const source = readFileSync(join(repo, 'src', 'sculpt', 'bridge', 'SceneFile.ts'), 'utf8');
  t.ok(/from '\.\.\/\.\.\/\.\.\/shared\/bozz'/.test(source) && !/function readLayout/.test(source) && !/class SceneFileError/.test(source), "the app's SceneFile.ts reads with shared/bozz.ts's readLayout and defines none of its own");
  const { r: cameras } = await send(bozz({ edit: (h) => withCameras(h) }));
  t.ok(cameras.status === 201, `a scene with cameras, one locked and tied to a picture's id, is taken (${cameras.status} ${cameras.json?.reason ?? ''})`);
  const { r: freeView } = await send(bozz({ edit: (h) => withCameras(h, (c) => { c.active = null; delete c.working; }) }));
  t.ok(freeView.status === 201, `and one with no camera in use, so no working view kept (${freeView.status} ${freeView.json?.reason ?? ''})`);
  const { r: noCameras } = await send(bozz());
  t.ok(noCameras.status === 201, `and a scene from before cameras still is (${noCameras.status} ${noCameras.json?.reason ?? ''})`);
  const { r: zeroMeshes } = await send(bozz({ edit: (h) => { h.scene.meshes = []; h.buffers = []; h.scene.active = 0; } }));
  t.ok(zeroMeshes.status === 201, `a 0-mesh scene is taken (${zeroMeshes.status} ${zeroMeshes.json?.reason ?? ''})`);
  const { r: armatureOnly } = await send(bozz({ edit: (h) => { h.scene.meshes = []; h.buffers = []; h.scene.active = 0; withArmature(h); } }));
  t.ok(armatureOnly.status === 201, `a 0-mesh scene with an armature is taken (${armatureOnly.status} ${armatureOnly.json?.reason ?? ''})`);
  const { r: meshAndArmature } = await send(bozz({ edit: (h) => withArmature(h) }));
  t.ok(meshAndArmature.status === 201, `a scene with meshes and an armature is taken (${meshAndArmature.status} ${meshAndArmature.json?.reason ?? ''})`);
  t.report();
}
