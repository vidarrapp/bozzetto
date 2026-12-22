import type { LookState } from '../../viewer/Viewer';
import { FLOOR_OFFSET_LIMIT, isUnits } from '../../viewer/units';
import { hexColor } from '../../viewer/color';
import { isProjectId } from '../../net/ids';
import type { SavedArmature, SavedLevel, SavedMesh, SavedScene, SceneLink, SculptSettings } from './ScenePersist';
import { sanitizeArmatureState } from '../../armature/sanitizeState';
import { DEFAULT_MATERIAL, MATERIAL_ID, type SculptMaterial } from './materials';
import { isCurveId } from './dynamics';
import { parseStoredCurve, parseV1Points, serializeAnchors, type StoredCurve } from './profile';
import type { BrushSymmetry } from './symmetry';
import { ENGINE_TOOLS, toolById } from '../tools/registry';
import { cleanOwn, TOOLS_REV, type SavedToolSettings, type SavedToolTable } from '../tools/toolSettings';
import { sanitizeSource } from './objSource';
import { sanitizeGroups } from './groupsRecord';
import { sanitizeLayers } from './layersRecord';
import { sanitizePaintLayers } from './paintLayersRecord';
import { sanitizeMeasures } from './measure';
import { sanitizeGuide } from './guide';
import { sanitizeCameras } from './cameras';
import { MAX_REFERENCES, cleanBlend, cleanCamera, cleanOpacity, cleanPlace, type FileReference, type FileReferences } from '../../reference/board';

/**
 * The one way a scene record comes in: a .bozz file, a shelf entry, a
 * project's file, the autosave. Every field is copied over only if it is
 * what it says it is, unknown fields are left behind, and the result is
 * what the rest of Sculpt reads - so nothing past here has to doubt it.
 *
 * Structure that cannot be mended (arrays of the wrong size, faces that
 * point past the vertices) throws, before anything is swapped in. What
 * can be is mended or dropped: a material with an id that is not one, a
 * colour that is not a colour, a curve that is not a curve, a number that
 * is not finite. Each of those used to throw somewhere later - a numeric
 * material id after the scene was already on screen, a "__proto__" curve
 * in every stroke - and the autosave then kept the record that did it, so
 * every boot after threw again.
 */

/** Utils.TRI_INDEX: the fourth index of a face that is a triangle. */
const TRI_INDEX = 4294967295;
/** Long enough for any name a person types; a file's ten megabytes of one is not a name. */
const MAX_NAME = 200;
/** More materials than anyone makes; a file's million is a denial of service. */
const MAX_MATERIALS = 1024;
/** Tool indices are the vendor's, a few dozen; a key past this is no tool. */
const TOOL_KEY = /^\d{1,3}$/;

type Rec = Record<string, unknown>;

const isRec = (v: unknown): v is Rec => !!v && typeof v === 'object' && !Array.isArray(v);

/** A finite number, clamped to [min, max]; undefined for anything else. */
/**
 * The most a brush's strength can be: 50 cm, typed (tools.ts
 * STRENGTH_CM_LIMIT; not imported, which would bring the vendored brushes
 * into every reader of a record).
 */
const STRENGTH_LIMIT = 50;

function num(v: unknown, min = -Infinity, max = Infinity): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : undefined;
}

const bool = (v: unknown): boolean | undefined => (typeof v === 'boolean' ? v : undefined);

const str = (v: unknown, max = MAX_NAME): string | undefined =>
  typeof v === 'string' ? v.slice(0, max) : undefined;

function oneOf<T extends string>(v: unknown, options: readonly T[]): T | undefined {
  return options.includes(v as T) ? (v as T) : undefined;
}

/** `#rrggbb`, or undefined for anything that is not a colour. */
const color = (v: unknown): string | undefined => (v === undefined ? undefined : hexColor(v, undefined));

/** Three finite numbers. */
function vec3(v: unknown): [number, number, number] | undefined {
  if (!Array.isArray(v) || v.length !== 3) return undefined;
  const out = v.map((x) => num(x));
  return out.every((x) => x !== undefined) ? (out as [number, number, number]) : undefined;
}

/** The fields of `o` that came out defined: absent stays absent, as the record had it. */
function defined<T extends Rec>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

/** A per-tool table, keyed by vendor tool index, each value through `read`. */
function toolTable<T>(v: unknown, read: (value: unknown) => T | undefined): Record<number, T> | undefined {
  if (!isRec(v)) return undefined;
  const out: Record<number, T> = {};
  for (const [key, value] of Object.entries(v)) {
    if (!TOOL_KEY.test(key)) continue;
    const ok = read(value);
    if (ok !== undefined) out[Number(key)] = ok;
  }
  return out;
}

const fail = (why: string): never => {
  throw new Error(`This scene file is damaged (${why})`);
};

/** A typed array where one belongs: validLevel checks sizes, which a plain array has too. */
const floats = (a: unknown): boolean => a instanceof Float32Array;
const floatsOrNull = (a: unknown): boolean => a === null || a === undefined || a instanceof Float32Array;

function sanitizeLevel(l: SavedLevel, i: number): SavedLevel {
  const n = l.nbVertices;
  if (!Number.isSafeInteger(n) || n <= 0) fail(`level ${i} has no vertices`);
  if (!floats(l.colors) || !floats(l.materials)) fail(`level ${i} has arrays of the wrong kind`);
  if (![l.normals, l.detailsXYZ, l.detailsRGB, l.detailsPBR].every(floatsOrNull)) {
    fail(`level ${i} has arrays of the wrong kind`);
  }
  return {
    nbVertices: n,
    vertices: l.vertices,
    normals: l.normals ?? null,
    colors: l.colors,
    materials: l.materials,
    detailsXYZ: l.detailsXYZ ?? null,
    detailsRGB: l.detailsRGB ?? null,
    detailsPBR: l.detailsPBR ?? null,
  };
}

/**
 * One object. The arrays' sizes were checked against the counts already
 * (validSavedScene); here the counts are checked against each other, and
 * every face against the vertices it names.
 */
function sanitizeMesh(m: SavedMesh, index: number): SavedMesh {
  if (!Number.isSafeInteger(m.nbBaseFaces) || m.nbBaseFaces <= 0) fail(`object ${index + 1} has no faces`);
  if (!Number.isInteger(m.sel)) fail(`object ${index + 1} selects no level`);
  const levels = m.levels.map(sanitizeLevel);
  const nbV = levels[0].nbVertices;
  const faces = m.baseFaces;
  for (let i = 0; i < faces.length; i++) {
    const v = faces[i];
    if (v >= nbV && !(i % 4 === 3 && v === TRI_INDEX)) fail(`object ${index + 1} has a face past its vertices`);
  }
  // A matrix that is not finite puts the object nowhere, and the camera
  // framing it with it: such an object comes back untransformed instead.
  // The OBJ numbering record, where there is one: held to the counts it
  // names and the object's level 0, or the file is refused, as a face past
  // the vertices refuses it.
  let source: SavedMesh['source'];
  if (m.source !== undefined) {
    try {
      source = sanitizeSource(m.source, nbV);
    } catch (err) {
      fail(`object ${index + 1} has a bad OBJ numbering record: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // The poly groups, where there are any: one a face of level 0 (version
  // 2), or of the top level (version 1, the base faces four a face a level
  // above the first, rounded down to level 0 here), each naming a group
  // there is.
  let groups: SavedMesh['groups'];
  if (m.groups !== undefined) {
    try {
      groups = sanitizeGroups(m.groups, m.nbBaseFaces, levels.length);
    } catch (err) {
      fail(`object ${index + 1} has bad poly groups: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // The sculpt layers, where there are any: held to the levels' vertex counts.
  let layers: SavedMesh['layers'];
  if (m.layers !== undefined) {
    try {
      layers = sanitizeLayers(
        m.layers,
        levels.map((l) => l.nbVertices),
      );
    } catch (err) {
      fail(`object ${index + 1} has bad layers: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  // The paint layers, where there are any: held to the levels' vertex counts.
  let paintLayers: SavedMesh['paintLayers'];
  if (m.paintLayers !== undefined) {
    try {
      paintLayers = sanitizePaintLayers(
        m.paintLayers,
        levels.map((l) => l.nbVertices),
      );
    } catch (err) {
      fail(`object ${index + 1} has bad paint layers: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  const matrix = Array.prototype.every.call(m.matrix, (x: unknown) => typeof x === 'number' && Number.isFinite(x))
    ? Float32Array.from(m.matrix)
    : new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  return defined({
    name: str(m.name),
    nbBaseFaces: m.nbBaseFaces,
    baseFaces: faces,
    levels,
    sel: m.sel,
    matrix,
    sym: vec3(m.sym),
    materialId: typeof m.materialId === 'string' && MATERIAL_ID.test(m.materialId) ? m.materialId : undefined,
    visible: bool(m.visible),
    locked: bool(m.locked),
    painted: bool(m.painted),
    source,
    groups,
    layers,
    paintLayers,
    measures: sanitizeMeasures(m.measures),
  });
}

/**
 * The material list: ids that are ids, once each, colours and values that
 * are colours and values. A material that cannot be read is left out, and
 * an object that used it falls back to the first, as a v3 scene's do.
 */
function sanitizeMaterials(v: unknown): SculptMaterial[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const seen = new Set<string>();
  const out: SculptMaterial[] = [];
  for (const m of v.slice(0, MAX_MATERIALS)) {
    if (!isRec(m) || typeof m.id !== 'string' || !MATERIAL_ID.test(m.id) || seen.has(m.id)) continue;
    seen.add(m.id);
    out.push({
      id: m.id,
      name: str(m.name) || `Material ${m.id.slice(1)}`,
      albedo: hexColor(m.albedo, DEFAULT_MATERIAL.albedo),
      roughness: num(m.roughness, 0, 1) ?? DEFAULT_MATERIAL.roughness,
      metalness: num(m.metalness, 0, 1) ?? DEFAULT_MATERIAL.metalness,
      // Clear coat and subsurface: held to their range, and left out when absent or unreadable (absent is off).
      ...defined({
        clearcoat: num(m.clearcoat, 0, 1),
        clearcoatRoughness: num(m.clearcoatRoughness, 0, 1),
        subsurface: num(m.subsurface, 0, 1),
        subsurfaceColor: color(m.subsurfaceColor),
      }),
    });
  }
  return out.length ? out : undefined;
}

function positive(x: unknown): number | undefined {
  const n = num(x);
  return n !== undefined && n > 0 ? n : undefined;
}

/**
 * The `tools` table (settings by tool id): only ids of tools the engine runs,
 * each entry's fields as the numbered tables' readers hold them, and a tool's
 * own knobs only for the knobs its registry entry names, each held to that
 * knob's kind and limits. Anything else is left behind.
 */
function sanitizeToolTable(v: unknown): SavedToolTable | undefined {
  if (!isRec(v)) return undefined;
  const out: SavedToolTable = {};
  for (const def of ENGINE_TOOLS) {
    // Looked up by the registry's own ids, so a key of the file's making
    // ("__proto__", "constructor") never lands anywhere.
    if (!Object.prototype.hasOwnProperty.call(v, def.id) || toolById(def.id) !== def) continue;
    const e = v[def.id];
    if (!isRec(e)) continue;
    const entry: SavedToolSettings = defined({
      size: positive(e.size),
      strength: num(e.strength, 0, STRENGTH_LIMIT),
      spacing: positive(e.spacing),
      dynamics: isRec(e.dynamics)
        ? defined({
            size: num(e.dynamics.size, 0, 1),
            strength: num(e.dynamics.strength, 0, 1),
            sizeCurve: isCurveId(e.dynamics.sizeCurve) ? e.dynamics.sizeCurve : undefined,
            strengthCurve: isCurveId(e.dynamics.strengthCurve) ? e.dynamics.strengthCurve : undefined,
          })
        : undefined,
      curve: ((): StoredCurve | [number, number][] | undefined => {
        const a = parseStoredCurve(e.curve);
        if (a) return serializeAnchors(a);
        const pts = parseV1Points(e.curve);
        return pts ? pts.map((p): [number, number] => [p.t, p.v]) : undefined;
      })(),
      symmetry: ((): BrushSymmetry | undefined => {
        if (!isRec(e.symmetry)) return undefined;
        const axis = oneOf(e.symmetry.axis, ['x', 'y', 'z'] as const);
        const on = bool(e.symmetry.on);
        return axis !== undefined && on !== undefined ? { on, axis } : undefined;
      })(),
    }) as SavedToolSettings;
    if (isRec(e.own)) {
      const own: Record<string, number | boolean | string> = {};
      for (const spec of def.settings) {
        if (!spec.saved || !Object.prototype.hasOwnProperty.call(e.own, spec.key)) continue;
        const clean = cleanOwn(spec, e.own[spec.key]);
        if (clean !== undefined) own[spec.key] = clean;
      }
      if (Object.keys(own).length) entry.own = own;
    }
    if (Object.keys(entry).length) out[def.id] = entry;
  }
  return out;
}

/** The brush workspace: each table's entries as the readers expect them. */
function sanitizeSettings(v: unknown): SculptSettings | undefined {
  if (!isRec(v)) return undefined;
  const sized = (x: unknown): number | undefined => {
    const n = num(x);
    return n !== undefined && n > 0 ? n : undefined;
  };
  return defined({
    worldScale: v.worldScale === true,
    worldRadius: sized(v.worldRadius),
    radius: toolTable(v.radius, sized),
    dynamics: toolTable(v.dynamics, (d) =>
      isRec(d)
        ? defined({
            size: num(d.size, 0, 1),
            strength: num(d.strength, 0, 1),
            sizeCurve: isCurveId(d.sizeCurve) ? d.sizeCurve : undefined,
            strengthCurve: isCurveId(d.strengthCurve) ? d.strengthCurve : undefined,
            // The switches scenes from before the amounts carry (dynamics.load).
            sizeOn: bool(d.sizeOn),
            strengthOn: bool(d.strengthOn),
          })
        : undefined,
    ) as SculptSettings['dynamics'],
    paintColor: color(v.paintColor),
    spacing: toolTable(v.spacing, sized),
    // The brush alphas are retired: a record's `alphas` and `rakeAlpha`
    // are not carried over. Curves come back parsed: a curvesRev 2 curve
    // as its anchors made valid (2 to 8, finite, clamped, every handle
    // within its segment), a curvesRev 1 point list as its points, which
    // the tool converts when it loads it (ProfileCurve.load).
    curves: toolTable(v.curves, (c): StoredCurve | [number, number][] | undefined => {
      const a = parseStoredCurve(c);
      if (a) return serializeAnchors(a);
      const pts = parseV1Points(c);
      return pts ? pts.map((p): [number, number] => [p.t, p.v]) : undefined;
    }),
    curvesRev: num(v.curvesRev, 0),
    // Each held to the widest a strength can be (cm, typed); the brush
    // holds its own to its limits when it loads them.
    strength: toolTable(v.strength, (x) => num(x, 0, STRENGTH_LIMIT)),
    strengthRev: num(v.strengthRev, 0),
    rake: isRec(v.rake)
      ? defined({
          tines: num(v.rake.tines, 0, 64),
          width: num(v.rake.width, 0, 1),
          strength: num(v.rake.strength, 0, STRENGTH_LIMIT),
          depth: num(v.rake.depth, 0, 1),
          scrape: num(v.rake.scrape, 0, 1),
          plateau: num(v.rake.plateau, 0, 1),
          taper: num(v.rake.taper, 0, 1),
          invert: bool(v.rake.invert),
          level: bool(v.rake.level),
          preset: v.rake.preset === null ? null : str(v.rake.preset, 32),
        })
      : undefined,
    smooth: isRec(v.smooth)
      ? defined({
          mode: oneOf(v.smooth.mode, ['average', 'surface'] as const),
          relax: num(v.smooth.relax, 0, 1),
          strength: num(v.smooth.strength, 0, 1),
        })
      : undefined,
    smoothRev: num(v.smoothRev, 0),
    symmetry: toolTable(v.symmetry, (s): BrushSymmetry | undefined => {
      if (!isRec(s)) return undefined;
      const axis = oneOf(s.axis, ['x', 'y', 'z'] as const);
      const on = bool(s.on);
      return axis !== undefined && on !== undefined ? { on, axis } : undefined;
    }),
    // The settings by tool id; a revision this build does not read is dropped with its table.
    tools: (num(v.toolsRev, 0) ?? 0) <= TOOLS_REV ? sanitizeToolTable(v.tools) : undefined,
    toolsRev: num(v.toolsRev, 0),
  });
}

/** A saved light: the fields a light has, each only when it is what it says. */
function sanitizeLight(v: unknown): Rec | undefined {
  if (!isRec(v)) return undefined;
  return defined({
    enabled: bool(v.enabled),
    intensity: num(v.intensity, 0),
    color: color(v.color),
    azimuth: num(v.azimuth),
    elevation: num(v.elevation),
    castShadow: bool(v.castShadow),
    softness: num(v.softness, 0),
  });
}

/**
 * A saved look, reduced to the fields a look has. The viewer checks each
 * value again as it applies it - manifests and armature files come in that
 * way without passing here - so this is the part that keeps a file's
 * extra fields out of the record the autosave writes back.
 */
export function sanitizeLook(v: unknown): Partial<LookState> | undefined {
  if (!isRec(v)) return undefined;
  const sub = (x: unknown): Rec => (isRec(x) ? x : {});
  const light = sub(v.lighting);
  const ambient = sub(light.ambient);
  const material = sub(v.material);
  const env = sub(v.environment);
  const ao = sub(v.ao);
  const sculptAO = sub(v.sculptAO);
  const stage = sub(v.presentation);
  const camera = sub(v.camera);
  const dof = sub(camera.dof);
  const section = (o: Rec): Rec | undefined => (Object.keys(o).length ? o : undefined);
  return defined({
    lighting: isRec(v.lighting)
      ? defined({
          // Which version the record is (Lighting.applyState reads one
          // without it as written before the rim cast by default).
          v: num(light.v),
          key: sanitizeLight(light.key),
          fill: sanitizeLight(light.fill),
          rim: sanitizeLight(light.rim),
          ambient: isRec(light.ambient)
            ? defined({ intensity: num(ambient.intensity, 0), sky: color(ambient.sky), ground: color(ambient.ground) })
            : undefined,
          rigRotation: num(light.rigRotation),
          shadowsMaster: bool(light.shadowsMaster),
        })
      : undefined,
    material: section(
      defined({
        albedo: color(material.albedo),
        roughness: num(material.roughness, 0, 1),
        metalness: num(material.metalness, 0, 1),
        flatShading: bool(material.flatShading),
        matcapIndex: num(material.matcapIndex, 0, 1000),
        sceneMatcaps: Array.isArray(material.sceneMatcaps) ? material.sceneMatcaps.filter((x): x is string => typeof x === 'string' && x.length <= 40).slice(0, 64) : undefined,
        vertexColors: bool(material.vertexColors),
        colourSource: oneOf(material.colourSource, ['both', 'albedo', 'paint'] as const),
      }),
    ),
    environment: isRec(v.environment)
      ? defined({
          v: num(env.v),
          // Kept when null: null is "no environment", which a look can say.
          id: env.id === null ? null : str(env.id, 64),
          intensity: num(env.intensity, 0),
          background: oneOf(env.background, ['theme', 'color', 'hdri'] as const),
          bgColor: color(env.bgColor),
          rotation: num(env.rotation),
          blur: num(env.blur, 0, 1),
          bgBrightness: num(env.bgBrightness, 0),
        })
      : undefined,
    ao: section(defined({ enabled: bool(ao.enabled), intensity: num(ao.intensity, 0), radius: num(ao.radius, 0), radiusCm: num(ao.radiusCm, 0) })),
    sculptAO: section(defined({ strength: num(sculptAO.strength, 0), radius: num(sculptAO.radius, 0), softness: num(sculptAO.softness, 0, 1) })),
    presentation: section(
      defined({
        ground: oneOf(stage.ground, ['off', 'shadow', 'floor', 'pedestal'] as const),
        color: color(stage.color),
        roughness: num(stage.roughness, 0, 1),
        metalness: num(stage.metalness, 0, 1),
        pedestalScale: num(stage.pedestalScale, 0.01),
        floorOffset: num(stage.floorOffset, -FLOOR_OFFSET_LIMIT, FLOOR_OFFSET_LIMIT),
      }),
    ),
    camera: isRec(v.camera)
      ? defined({
          autoFrame: bool(camera.autoFrame),
          position: vec3(camera.position),
          target: vec3(camera.target),
          focalLength: num(camera.focalLength, 1, 10000),
          projection: oneOf(camera.projection, ['orthographic'] as const),
          dof: isRec(camera.dof)
            ? defined({
                enabled: bool(dof.enabled),
                fStop: num(dof.fStop, 0.1),
                focus: num(dof.focus),
                focusPoint: vec3(dof.focusPoint),
              })
            : undefined,
        })
      : undefined,
    materialMode: str(v.materialMode, 32),
    toneMapping: oneOf(v.toneMapping, ['none', 'neutral', 'agx', 'cinematic'] as const),
  }) as Partial<LookState>;
}

function sanitizeLink(v: unknown): SceneLink | undefined {
  if (!isRec(v) || !isProjectId(v.id)) return undefined;
  return { id: v.id, title: str(v.title) ?? v.id, ...(v.scope === 'admin' ? { scope: 'admin' as const } : {}) };
}

/**
 * A structurally valid record (validSavedScene) as Sculpt may use it.
 * Throws when it cannot be mended; see the module comment.
 */
/** The most one picture in a file may be: what the importer writes is far under it. */
const MAX_REFERENCE_BYTES = 16 * 1024 * 1024;

/**
 * The pictures a .bozz file carries (Include references): each one's
 * bytes must be a JPEG or a PNG by their first bytes, and the sizes sane.
 * Anything else is left out; a file with no usable picture has none.
 */
function sanitizeReferences(v: unknown): FileReferences | undefined {
  if (!isRec(v) || !Array.isArray(v.items)) return undefined;
  const items: FileReference[] = [];
  for (const raw of v.items.slice(0, MAX_REFERENCES)) {
    if (!isRec(raw) || !(raw.data instanceof Uint8Array)) continue;
    const d = raw.data;
    if (d.length < 8 || d.length > MAX_REFERENCE_BYTES) continue;
    const jpeg = d[0] === 0xff && d[1] === 0xd8;
    const png = d[0] === 0x89 && d[1] === 0x50 && d[2] === 0x4e && d[3] === 0x47;
    if (!jpeg && !png) continue;
    const width = num(raw.width, 1, 16384);
    const height = num(raw.height, 1, 16384);
    if (width === undefined || height === undefined) continue;
    items.push({
      id: typeof raw.id === 'string' && raw.id && raw.id.length <= 40 ? raw.id : undefined,
      name: str(raw.name) ?? 'Picture',
      type: png ? 'image/png' : 'image/jpeg',
      width: Math.round(width),
      height: Math.round(height),
      mirror: raw.mirror === true,
      grey: raw.grey === true,
      blend: cleanBlend(raw.blend),
      opacity: cleanOpacity(raw.opacity),
      inView: raw.inView === true,
      seq: num(raw.seq, 0, 1e9) ?? 0,
      place: cleanPlace(raw.place),
      camera: cleanCamera(raw.camera),
      added: num(raw.added, 0) ?? Date.now(),
      data: d,
    });
  }
  if (!items.length) return undefined;
  return { items };
}

function sanitizeArmature(v: unknown): SavedArmature | undefined {
  if (!isRec(v) || v.v !== 1 || !isRec(v.state)) return undefined;
  const preset = typeof v.state.preset === 'string' && v.state.preset.length >= 1 && v.state.preset.length <= 64 ? v.state.preset : undefined;
  if (!preset) return undefined;
  let mannequin: SavedArmature['mannequin'];
  if (isRec(v.mannequin)) {
    const hidden = bool(v.mannequin.hidden);
    let material: { albedo: string; roughness: number; metalness: number } | undefined;
    if (isRec(v.mannequin.material)) {
      const albedo = color(v.mannequin.material.albedo);
      const roughness = num(v.mannequin.material.roughness, 0, 1);
      const metalness = num(v.mannequin.material.metalness, 0, 1);
      if (albedo !== undefined && roughness !== undefined && metalness !== undefined) {
        material = { albedo, roughness, metalness };
      }
    }
    const mq = defined({ hidden, material });
    if (Object.keys(mq).length) mannequin = mq;
  }
  return defined({
    v: 1 as const,
    name: str(v.name),
    state: sanitizeArmatureState(v.state, preset),
    symmetry: bool(v.symmetry),
    units: isUnits(v.units) ? v.units : undefined,
    figured: v.figured === true ? true : undefined,
    mannequin,
  });
}

export function sanitizeScene(scene: SavedScene): SavedScene {
  const meshes = scene.meshes.map(sanitizeMesh);
  if (!Number.isInteger(scene.active) || (meshes.length > 0 ? scene.active < 0 || scene.active >= meshes.length : scene.active !== 0)) {
    fail('no object is selected');
  }
  return defined({
    v: scene.v,
    savedAt: num(scene.savedAt, 0) ?? Date.now(),
    meshes,
    active: scene.active,
    symmetry: scene.symmetry !== false,
    look: sanitizeLook(scene.look) as LookState | undefined,
    materials: sanitizeMaterials(scene.materials),
    settings: sanitizeSettings(scene.settings),
    // Anything but the one marker is none: the scene opens as one from
    // before real units, which is what it would have been read as.
    units: isUnits(scene.units) ? scene.units : undefined,
    scaleDismissed: !isUnits(scene.units) && scene.scaleDismissed === true ? true : undefined,
    armature: sanitizeArmature(scene.armature),
    armatureMeasures: sanitizeMeasures(scene.armatureMeasures),
    guide: sanitizeGuide(scene.guide),
    cameras: sanitizeCameras(scene.cameras),
    project: sanitizeLink(scene.project),
    unsent: isProjectId(scene.unsent) ? scene.unsent : undefined,
    synced: scene.synced === true ? true : undefined,
    filed: scene.filed === true ? true : undefined,
    armatureKept: scene.armatureKept === true ? true : undefined,
    name: typeof scene.name === 'string' && scene.name.trim() ? scene.name.trim().slice(0, 80) : undefined,
    references: sanitizeReferences(scene.references),
  });
}
