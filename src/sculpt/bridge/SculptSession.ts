import {
  BufferAttribute,
  BufferGeometry,
  CapsuleGeometry,
  ConeGeometry,
  CylinderGeometry,
  PlaneGeometry,
  TorusGeometry,
} from 'three';
import {
  baseMeshById,
  loadBaseMesh,
  type AddBaseMeshOptions,
  type BaseMeshFile,
  type BaseMeshInfo,
} from './basemeshes';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import Enums from '@sculpt-vendor/misc/Enums';
import Utils from '@sculpt-vendor/misc/Utils';
import Mesh from '@sculpt-vendor/mesh/Mesh';
import MeshStatic from '@sculpt-vendor/mesh/meshStatic/MeshStatic';
import MeshDynamic from '@sculpt-vendor/mesh/dynamic/MeshDynamic';
import Multimesh from '@sculpt-vendor/mesh/multiresolution/Multimesh';
import Geometry from '@sculpt-vendor/math3d/Geometry';
import Subdivision from '@sculpt-vendor/editing/Subdivision';
import Remesh from '@sculpt-vendor/editing/Remesh';
import SculptManager from '@sculpt-vendor/editing/SculptManager';
import StateManager from '@sculpt-vendor/states/StateManager';
import StateMultiresolution from '@sculpt-vendor/states/StateMultiresolution';
import Picking from '@sculpt-vendor/math3d/Picking';
import { mat3, mat4, vec3 } from 'gl-matrix';
import {
  ClayStripsBrush,
  CreaseBrush,
  InflateBrush,
  FlattenBrush,
  PaintBlurBrush,
  PaintBrush,
  PolishBrush,
  RakeBrush,
  StableSmooth,
  VolumetricMove,
} from './tools';
import { PaintBlurTool, PaintEraseBrush, PaintFillTool, PaintPickTool, PaintProjectBrush } from './paintTools';
import type { SculptTool } from '@sculpt-vendor/editing/tools/SculptBase';
import type { SculptMesh } from '@sculpt-vendor/mesh/Mesh';
import type { CameraAdapter } from './CameraAdapter';
import type { SavedLevel, SavedMesh, SavedScene } from './ScenePersist';
import { SymmetryStore, type SymmetryAxis } from './symmetry';
import { Measurements } from './measure';
import { Cameras, type SavedCameras } from './cameras';
import { ProportionGuide } from './guide';
import { perfLog } from '../../viewer/perfLog';
import { boxOfPositions, checkRemesh, REMESH_LIMITS } from './remeshBudget';
import { PointGrid } from './quadMesh';
import { CM_PER_M, UNITS, type Units } from '../../viewer/units';
import { bakeScale, transformLocal } from './bakeScale';
import { sceneOnCentimetres } from './sceneUnits';
import type { ParsedObjPolygons } from '../../admin/glb';
import type { ModelFormat } from './modelImport';
import {
  bakedBase,
  buildFromObj,
  composeBake,
  fileFaceGroups,
  level0ForExport,
  namedGroups,
  recordFaceOrigin,
  STALE_MESSAGE,
  unbakeLevel0,
  uvIslands,
  writeOriginalObj,
  type ObjSource,
} from './objSource';
import { defaultGroupName, heldColor, PolyGroups } from './polyGroups';
import { GROUP_COLOR_DEFAULT, GROUPS_V } from '../../../shared/bozz';
import type { SavedGroups } from './groupsRecord';
import { askWindow } from '../../ui/askWindow';
import { SculptLayers } from './layers';
import { PaintLayers } from './paintLayers';

/**
 * Ctrl+d subdivision gates. Past the soft line the user confirms (upstream
 * GuiTopology had the same dialog; a 4070-class desktop holds 60 fps at 4M
 * so capable machines may go on); the hard ceiling guards browser memory,
 * since the vendored mesh structures cost several times the raw arrays.
 */
const SOFT_SUBDIVISION_TRIS = 4000000;
const MAX_SUBDIVISION_TRIS = 16000000;
/**
 * The most triangles any level of an object read back from a record may
 * have. ctrl+d's gate counts the level below times four, and for a level
 * of triangles (each becomes three quads, six triangles) a subdivision
 * reaches one and a half times the ceiling. Nothing else makes a larger
 * level: a voxel remesh is a few million at most, and an OBJ that size
 * would not fit a browser's strings.
 */
const MAX_RESTORE_TRIS = MAX_SUBDIVISION_TRIS * 1.5;

/** Surface data under the cursor, for the brush ring (world space). */
export interface HoverSurface {
  point: [number, number, number];
  normal: [number, number, number];
  worldRadius: number;
  /**
   * Where the mirrored half of this stroke would land, when symmetry is on
   * (world space, same units). The cursor draws it as a faint second ring
   * while hovering - which is also the only always-visible sign that
   * symmetry is on at all.
   */
  mirror?: { point: [number, number, number]; normal: [number, number, number] };
}

/**
 * The "main" object the vendored editing core talks to, ported from the
 * non-GL parts of SculptGL's Scene.js / SculptGL.js (plan 6.4): mesh list
 * management, selection, primitives, and the shared pointer/action state the
 * tools read. The full surface consumed by the vendored code was enumerated
 * at the pinned commit (18 methods, 6 fields); everything else was GUI or
 * renderer glue and is intentionally absent.
 */

/** The largest side of the box around some positions (three a vertex), 0 for none. */
function largestSide(p: ArrayLike<number>): number {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 2 < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const x = p[i + k];
      if (!Number.isFinite(x)) continue;
      if (x < lo[k]) lo[k] = x;
      if (x > hi[k]) hi[k] = x;
    }
  }
  const d = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
  return Number.isFinite(d) ? d : 0;
}

/** Reverse every face's winding in place: [a b c d] -> [a d c b], [a b c] -> [a c b]. */
function reverseWinding(faces: Uint32Array): void {
  for (let j = 0; j + 3 < faces.length; j += 4) {
    if (faces[j + 3] === Utils.TRI_INDEX) {
      const b = faces[j + 1];
      faces[j + 1] = faces[j + 2];
      faces[j + 2] = b;
    } else {
      const b = faces[j + 1];
      faces[j + 1] = faces[j + 3];
      faces[j + 3] = b;
    }
  }
}

/**
 * What each vertex a subdivision added IS, independent of the number it
 * was given: an edge vertex is named by the two lower-level vertices it
 * sits between, a face centre by the lower-level corners of the face it
 * sits in (the subdivision emits four sub-faces per face, in face order,
 * so a centre's parent is its sub-face index / 4; the face's own index is
 * no name, since the sub-face order itself follows the winding). Lower-
 * level indices go through `lowMap` when the level below was itself
 * renumbered. Returns one key per added vertex, from index `nbLow` up.
 */
/** A level's arrays for the vertices `order` lists, in that order (the detail vectors left to be rebuilt). */
function gatherLevel(level: SavedLevel, order: number[]): SavedLevel {
  const n = order.length;
  const pick = (src: Float32Array): Float32Array => {
    const out = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      const j = order[i] * 3;
      out[i * 3] = src[j];
      out[i * 3 + 1] = src[j + 1];
      out[i * 3 + 2] = src[j + 2];
    }
    return out;
  };
  return {
    nbVertices: n,
    vertices: pick(level.vertices),
    normals: level.normals ? pick(level.normals) : null,
    colors: pick(level.colors),
    materials: pick(level.materials),
    detailsXYZ: null,
    detailsRGB: null,
    detailsPBR: null,
  };
}

function subdivisionKeys(
  faces: Uint32Array | Int32Array,
  nbFaces: number,
  nbLow: number,
  lowMap: Uint32Array | null,
): string[] {
  const neighbours = new Map<number, Set<number>>();
  const parent = new Map<number, number>();
  const corners = new Map<number, Set<number>>();
  for (let f = 0; f < nbFaces; f++) {
    const j = f * 4;
    const n = faces[j + 3] === Utils.TRI_INDEX ? 3 : 4;
    const p = f >> 2;
    let cs = corners.get(p);
    if (!cs) corners.set(p, (cs = new Set()));
    for (let e = 0; e < n; e++) {
      const a = faces[j + e];
      const b = faces[j + ((e + 1) % n)];
      const aNew = a >= nbLow;
      const bNew = b >= nbLow;
      if (!aNew) cs.add(lowMap ? lowMap[a] : a);
      if (aNew && !parent.has(a)) parent.set(a, p);
      if (bNew && !parent.has(b)) parent.set(b, p);
      if (aNew === bNew) continue;
      const added = aNew ? a : b;
      const low = aNew ? b : a;
      let set = neighbours.get(added);
      if (!set) neighbours.set(added, (set = new Set()));
      set.add(lowMap ? lowMap[low] : low);
    }
  }
  const keys: string[] = [];
  for (const [added, p] of parent) {
    const low = [...(neighbours.get(added) ?? [])].sort((x, y) => x - y);
    keys[added - nbLow] =
      low.length === 2
        ? `e${low[0]}:${low[1]}`
        : `c${[...(corners.get(p) ?? [])].sort((x, y) => x - y).join(':')}`;
  }
  return keys;
}

/** What the Scene panel's Create menu can make without a file. */
export type PrimitiveKind = 'sphere' | 'cube' | 'cylinder' | 'torus' | 'cone' | 'capsule' | 'plane';

/**
 * How big a primitive is made in a scene on real units (owner decision),
 * in centimetres, and which way it is measured: its height, or its largest
 * side (a torus across, the plane, which stands upright, along its side).
 * The Create menu prints these. The size is in the vertices: a new
 * primitive's matrix is a translation alone (scale 1, no rotation).
 */
export const PRIMITIVE_SIZES: Record<PrimitiveKind, { size: number; along: 'height' | 'largest' }> = {
  sphere: { size: 25, along: 'height' },
  cube: { size: 25, along: 'height' },
  cylinder: { size: 25, along: 'height' },
  torus: { size: 25, along: 'largest' },
  cone: { size: 25, along: 'height' },
  capsule: { size: 25, along: 'height' },
  plane: { size: 50, along: 'largest' },
};

/**
 * What File > Import OBJ fits an OBJ to in a scene on real units, when it
 * is not taken at its own size: its largest side the default sphere's
 * 25 cm. An OBJ says nothing of its units, but one unit here is a
 * centimetre, Maya's own, so a file whose largest side reads as 1 cm to
 * 10 m (IMPORT_KEEP) is taken as it is, at its own coordinates; one past
 * either end (a metre file of a small part, a millimetre file of a large
 * one) is fitted, and the import says so. An OBJ opened from the gallery
 * is never fitted: it opens as a scene of its own, unmarked at the file's
 * own coordinates, and Set scale asks for its height (openParsedOBJ).
 */
export const IMPORT_SIZE = 25;
/** The largest sides, in centimetres, an import into a scene on real units keeps as the file has them. */
export const IMPORT_KEEP = { min: 1, max: 1000 } as const;

/** How File > Import OBJ placed a file (importOBJ): at its own size, or fitted to IMPORT_SIZE from `largest`. */
export interface ImportFit {
  mesh: Multimesh;
  fitted: boolean;
  /** The file's largest side, in its own units. */
  largest: number;
}

/** Where an object's OBJ numbering stands (SculptSession.originalNumbering). */
export type OriginalNumbering = 'none' | 'valid' | 'stale';

export class SculptSession {
  // Pointer/action state the vendored tools and picking read directly.
  _mouseX = 0;
  _mouseY = 0;
  _lastMouseX = 0;
  _lastMouseY = 0;
  _action: number = Enums.Action.NOTHING;
  /** Always null: meshes run render-less (see the vendored Mesh.js seams). */
  readonly _gl = null;

  /** Fired when the active mesh instance changes (select, dyntopo, undo). */
  onActiveMeshChange: (() => void) | null = null;
  /** Fired when the multires level moves (step, subdivide, undo/redo). */
  onLevelChange: ((sel: number, levels: number) => void) | null = null;
  /** Fired on symmetry toggles (the palette checkbox mirrors the X key). */
  onSymmetryChange: ((on: boolean) => void) | null = null;

  private readonly meshes: SculptMesh[] = [];
  private readonly selectMeshes: SculptMesh[] = [];
  /**
   * The scene's units (src/viewer/units.ts): 'm' for one on real units -
   * every new scene - and null for one from before them, which keeps its
   * old canonical sizes until Set scale. Read by everything that makes a
   * new object, so an object added to an old scene is sized as that
   * scene's others were.
   */
  private units: Units | null = UNITS;
  /**
   * The marker the scene last opened had: 'm' for one converted from
   * metres as it opened (replaceScene), so the mount converts what rides
   * beside the record the same way (the look kept apart from it).
   */
  private openedFrom: 'm' | Units | null = UNITS;
  /** The Set scale banner was dismissed for this scene (SavedScene.scaleDismissed). */
  private scaleDismissed = false;
  /** Fired when the scene's units change: New, Open, a restore, Set scale. */
  onUnitsChange: (() => void) | null = null;
  /**
   * Where the floor is, for a new object to stand on: the viewer's fixed
   * floor, which the mount lends. 0 until it does.
   */
  floorHeight: () => number = () => 0;
  private mesh: SculptMesh | null = null;
  /** Display names (feeds the stats corner; scene graph/outliner later). */
  private readonly meshNames = new WeakMap<SculptMesh, string>();
  /**
   * The file numbering of each object imported from OBJ (objSource.ts),
   * with the level-0 instance it describes: an operation that puts
   * another level 0 under the object (Rebuild's reversion, say) leaves
   * the record behind it, and an undo that puts the old one back makes it
   * good again. Keyed by the object, so a remesh, a merge or dynamic
   * topology, which each make a new object, leave the record with the
   * old one, which an undo brings back.
   */
  private readonly sources = new WeakMap<SculptMesh, { source: ObjSource; level0: SculptMesh }>();
  /** Objects made from one with a record by an operation that rebuilt its topology: the export says why it refuses. */
  private readonly staleSources = new WeakSet<SculptMesh>();

  private readonly stateManager = new StateManager(this);
  /** Every object's poly groups (polyGroups.ts). */
  readonly groups: PolyGroups;
  /** Every object's sculpt layers (layers.ts). */
  readonly layers: SculptLayers = new SculptLayers(this);
  /** Every object's paint layers (paintLayers.ts), the Paint workspace's. */
  readonly paint: PaintLayers = new PaintLayers(this);
  /** The calipers' measurements, pinned and under way (measure.ts). Never in the sculpt history. */
  readonly measure = new Measurements(
    () => this.meshes,
    (mesh) => ({ origin: mesh.getSymmetryOrigin(), normal: mesh.getSymmetryNormal() }),
  );
  /** The proportion guide: a ruler in heads beside the subject (guide.ts). Never in the sculpt history. */
  readonly guide = new ProportionGuide();
  /** The scene's cameras, and which one is looked through (cameras.ts). Making, deleting, renaming, locking and tying are history steps. */
  readonly cameras = new Cameras();
  private readonly sculptManager: SculptManager;
  private readonly picking: Picking;
  private readonly pickingSym: Picking;
  /**
   * Picking of its own for surfacePointAt, so asking where a point is
   * leaves the brush's hover and the last edit point as they were.
   */
  private probe: Picking | null = null;
  /**
   * Counts the times objects arrived or the scene was replaced (an object
   * added or created, a new scene, an open): Sculpt's zoom heads for the
   * last edit only while no such change has come since that edit.
   */
  sceneEpoch = 0;
  /**
   * The canvas's CSS width, kept by an observer: getPixelRatio runs in
   * every stroke step, and reading clientWidth there forced a style and
   * layout pass whenever the cursor's SVG had changed since the last one.
   */
  private cssWidth: number;
  private readonly sizeObserver: ResizeObserver;

  constructor(
    private readonly camera: CameraAdapter,
    private readonly canvas: HTMLCanvasElement,
    /** Ask Bozzetto for a redraw (the viewer's rAF loop already repaints). */
    private readonly requestRender: () => void,
  ) {
    this.cssWidth = canvas.clientWidth;
    this.sizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) this.cssWidth = entry.contentRect.width;
    });
    this.sizeObserver.observe(canvas);
    // Pinning, deleting, renaming and hiding a caliper are steps of the history.
    this.measure.history = (undo, redo) => this.stateManager.pushStateCustom(undo, redo);
    this.cameras.history = (undo, redo) => this.stateManager.pushStateCustom(undo, redo);
    // Deeper than upstream's 15: the WS2 fuzz exercises 50-deep undo, and
    // history is worth keeping (a stroke state holds only the touched
    // vertices).
    StateManager.STACK_LENGTH = 64;
    this.sculptManager = new SculptManager(this);
    // WS2f review pass: ZBrush-flavored overrides ride the vendor registry
    // (Move with a softer falloff; the Standard slot becomes a clay-strips
    // brush; the Twist slot becomes the hPolish-style Polish brush - Twist
    // is retired by owner call, and reusing its enum keeps the digit, undo
    // enum and dynamics table).
    this.sculptManager._tools[Enums.Tools.MOVE] = new VolumetricMove(this) as unknown as SculptTool;
    this.sculptManager._tools[Enums.Tools.BRUSH] = new ClayStripsBrush(
      this,
    ) as unknown as SculptTool;
    this.sculptManager._tools[Enums.Tools.TWIST] = new PolishBrush(this) as unknown as SculptTool;
    // Rake takes digit 7 (owner call); Smooth keeps its own slot because
    // holding shift still swaps to it mid-stroke. The tine rake (tools.ts).
    this.sculptManager._tools[Enums.Tools.RAKE] = new RakeBrush(this) as unknown as SculptTool;
    // Crease with its pinch and crest exposed; upstream's numbers are the
    // defaults, so it feels the same until a slider moves.
    this.sculptManager._tools[Enums.Tools.CREASE] = new CreaseBrush(this) as unknown as SculptTool;
    // Inflate with its strength in cm (owner call, 2026-10-31), as Clay,
    // Crease and the Rake: how far one stroke pushes the surface.
    this.sculptManager._tools[Enums.Tools.INFLATE] = new InflateBrush(this) as unknown as SculptTool;
    // Flatten and Paint with their per-dab step capped at 1: a full pen
    // press doubles the slider here, and past 1 Flatten crosses the plane
    // (dents) and Paint's blend extrapolates past the colour.
    this.sculptManager._tools[Enums.Tools.FLATTEN] = new FlattenBrush(this) as unknown as SculptTool;
    this.sculptManager._tools[Enums.Tools.PAINT] = new PaintBrush(this) as unknown as SculptTool;
    // Paint dabs close together (owner call): a brush stroke, not a row of stamps.
    this.sculptManager.getTool(Enums.Tools.PAINT)._spacing = 0.05;
    // Shift over the paint brush blurs the paint, the way it smooths
    // elsewhere; the swap lives in InputShell beside the smooth one.
    const blur = new PaintBlurBrush(this);
    // The blur reads Paint's own profile curve, so the ring under the pen
    // means the same with shift held (it used to take Paint's hardness).
    blur.curve = (this.sculptManager.getTool(Enums.Tools.PAINT) as unknown as PaintBrush).curve;
    this.sculptManager._tools[Enums.Tools.PAINT_BLUR] = blur as unknown as SculptTool;
    // The Paint workspace's other tools (paintTools.ts): they share Paint's
    // colour and falloff, dab as closely, and write colour only.
    const paintBrush = this.sculptManager.getTool(Enums.Tools.PAINT) as unknown as PaintBrush;
    const own = (index: number, tool: object): void => {
      const t = tool as unknown as { _color: Float32Array; curve?: unknown; _spacing: number; _writeRoughness: boolean; _writeMetalness: boolean };
      t._color = paintBrush._color;
      if ('curve' in t) t.curve = paintBrush.curve;
      t._spacing = 0.05;
      t._writeRoughness = false;
      t._writeMetalness = false;
      this.sculptManager._tools[index] = tool as unknown as SculptTool;
    };
    own(Enums.Tools.PAINT_ERASE, new PaintEraseBrush(this));
    own(Enums.Tools.BLUR, new PaintBlurTool(this));
    own(Enums.Tools.FILL, new PaintFillTool(this));
    own(Enums.Tools.PICK, new PaintPickTool(this));
    own(Enums.Tools.PROJECT, new PaintProjectBrush(this));
    // Loading a layer's mask puts it in the masking tool's working mask: the tool redraws it.
    const redrawMask = (): void => (this.sculptManager.getTool(Enums.Tools.MASKING) as unknown as { updateAndRenderMask?: () => void }).updateAndRenderMask?.();
    this.layers.afterMaskLoad = redrawMask;
    this.paint.afterMaskLoad = redrawMask;
    // Smooth with its interpolation clamped: pen pressure maps to a 2x
    // intensity multiplier here, and the vendor lerp diverges past 1.
    this.sculptManager._tools[Enums.Tools.SMOOTH] = new StableSmooth(
      this,
    ) as unknown as SculptTool;
    this.picking = new Picking(this);
    this.pickingSym = new Picking(this, true);
    this.groups = new PolyGroups(this);
  }

  // --- the main-object surface consumed by the vendored core --------------

  getCamera(): CameraAdapter {
    return this.camera;
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  getCanvasWidth(): number {
    return this.canvas.width;
  }

  getCanvasHeight(): number {
    return this.canvas.height;
  }

  /** Device-pixel ratio of the canvas (mouse coords are device px). */
  getPixelRatio(): number {
    const cssWidth = this.cssWidth;
    return cssWidth > 0 ? this.canvas.width / cssWidth : 1;
  }

  /** Stop watching the canvas (sculpt mode unmounting; the canvas stays). */
  dispose(): void {
    this.groups.dispose();
    this.sizeObserver.disconnect();
  }

  setCanvasCursor(style: string): void {
    this.canvas.style.cursor = style;
  }

  getMesh(): SculptMesh | null {
    return this.mesh;
  }

  /**
   * Paint a mesh's vertex colours a single colour.
   *
   * Sculpt albedo comes from the `color` attribute, and SculptGL starts
   * those at white, so an object has to be filled with its material colour
   * to read as that material at all. It is also what "painting fills with
   * the material colour first" means: the fill happens once, when an object
   * is created or recoloured, and after that a paint stroke owns the
   * vertices it touches.
   */
  fillColors(mesh: SculptMesh, rgb: [number, number, number]): void {
    const colors = mesh.getColors();
    const n = mesh.getNbVertices() * 3;
    for (let i = 0; i < n; i += 3) {
      colors[i] = rgb[0];
      colors[i + 1] = rgb[1];
      colors[i + 2] = rgb[2];
    }
    mesh.updateDuplicateColorsAndMaterials();
    mesh.updateColorBuffer();
    // An object with paint layers takes the colour as its Base.
    this.paint.baseFilled(mesh, rgb);
  }

  /**
   * Write roughness and metalness across a mesh, leaving the mask alone.
   * SculptGL packs all three into materialsPBR (x, y, z), and z is the mask
   * a stroke may have painted - overwriting it here would silently unmask.
   */
  fillMaterials(mesh: SculptMesh, roughness: number, metalness: number): void {
    const mats = mesh.getMaterials();
    const n = mesh.getNbVertices() * 3;
    for (let i = 0; i < n; i += 3) {
      mats[i] = roughness;
      mats[i + 1] = metalness;
    }
    mesh.updateDuplicateColorsAndMaterials();
    mesh.updateMaterialBuffer();
  }

  getMeshes(): SculptMesh[] {
    return this.meshes;
  }

  getSelectedMeshes(): SculptMesh[] {
    return this.selectMeshes;
  }

  getIndexMesh(mesh: SculptMesh): number {
    return this.meshes.indexOf(mesh);
  }

  getIndexSelectMesh(mesh: SculptMesh): number {
    return this.selectMeshes.indexOf(mesh);
  }

  setMesh(mesh: SculptMesh | null): SculptMesh | null {
    return this.setOrUnsetMesh(mesh);
  }

  /** The selection list changed (the outliner and the highlights follow). */
  onSelectionChange: (() => void) | null = null;

  /**
   * The Select tool's edits to the selection. Selection and the ACTIVE
   * object are two things: the active one is what the brushes and the
   * gizmo work on and is always the last object picked, while the
   * selection is what Delete and the highlights take. Setting an empty
   * selection leaves the active object where it is - a sculpt needs one.
   */
  selectSet(meshes: SculptMesh[]): void {
    this.selectMeshes.length = 0;
    this.selectMeshes.push(...meshes);
    this.activate(meshes.length ? meshes[meshes.length - 1] : this.mesh);
  }

  selectAdd(meshes: SculptMesh[]): void {
    for (const m of meshes) if (!this.selectMeshes.includes(m)) this.selectMeshes.push(m);
    this.activate(meshes.length ? meshes[meshes.length - 1] : this.mesh);
  }

  selectRemove(meshes: SculptMesh[]): void {
    for (const m of meshes) {
      const i = this.selectMeshes.indexOf(m);
      if (i >= 0) this.selectMeshes.splice(i, 1);
    }
    const active = this.mesh && meshes.includes(this.mesh) && this.selectMeshes.length
      ? this.selectMeshes[this.selectMeshes.length - 1]
      : this.mesh;
    this.activate(active);
  }

  private activate(mesh: SculptMesh | null): void {
    const changed = this.mesh !== mesh;
    this.mesh = mesh;
    if (changed) this.activeChanged();
    this.onSelectionChange?.();
    this.render();
  }

  /** Ported from Scene.setOrUnsetMesh, minus the GUI refresh. */
  setOrUnsetMesh(mesh: SculptMesh | null, multiSelect = false): SculptMesh | null {
    if (!mesh) {
      this.selectMeshes.length = 0;
    } else if (!multiSelect) {
      this.selectMeshes.length = 0;
      this.selectMeshes.push(mesh);
    } else {
      const id = this.getIndexSelectMesh(mesh);
      if (id >= 0) {
        if (this.selectMeshes.length > 1) {
          this.selectMeshes.splice(id, 1);
          mesh = this.selectMeshes[0];
        }
      } else {
        this.selectMeshes.push(mesh);
      }
    }
    const changed = this.mesh !== mesh;
    this.mesh = mesh;
    if (changed) this.activeChanged();
    this.onSelectionChange?.();
    this.render();
    return mesh;
  }

  /** Swap a mesh instance in place (dyntopo conversion, subdivision convert). */
  replaceMesh(mesh: SculptMesh, newMesh: SculptMesh): void {
    const index = this.getIndexMesh(mesh);
    if (index >= 0) this.meshes[index] = newMesh;
    // The same object to the user, so under solo it keeps the eye the old
    // instance had: ending solo must not show a remeshed object that the
    // eye had hidden.
    const eye = this.soloEyes?.get(mesh);
    if (eye !== undefined) this.soloEyes!.set(newMesh, eye);
    if (this.mesh === mesh) this.setMesh(newMesh);
  }

  addNewMesh(mesh: SculptMesh): SculptMesh {
    this.sceneEpoch++;
    this.writeSymmetryAxis(this.getSymmetryAxis(), [mesh]);
    this.meshes.push(mesh);
    this.stateManager.pushStateAdd(mesh);
    this.setMesh(mesh);
    return mesh;
  }

  getPicking(): Picking {
    return this.picking;
  }

  getPickingSymmetry(): Picking {
    return this.pickingSym;
  }

  getSculptManager(): SculptManager {
    return this.sculptManager;
  }

  getStateManager(): StateManager {
    return this.stateManager;
  }

  render(): void {
    this.requestRender();
  }

  /** Name of the active mesh (outliner-ready; defaults to Sphere). */
  activeName(): string {
    return (this.mesh && this.meshNames.get(this.mesh)) || 'Sphere';
  }

  getMeshName(mesh: SculptMesh): string {
    return this.meshNames.get(mesh) ?? 'Object';
  }

  setMeshName(mesh: SculptMesh, name: string): void {
    this.meshNames.set(mesh, name);
  }

  /** "Sphere", "Sphere 2", ... against the names already in the scene. */
  private uniqueMeshName(base: string): string {
    const taken = new Set(this.meshes.map((m) => this.meshNames.get(m)));
    if (!taken.has(base)) return base;
    let i = 2;
    while (taken.has(`${base} ${i}`)) i++;
    return `${base} ${i}`;
  }

  /**
   * An operation that rebuilds the surface flattens the sculpt layers and the
   * paint layers of the objects it takes, in steps its own joins (`join`).
   */
  private flattenForOp(meshes: SculptMesh[]): unknown {
    const a = this.layers.flattenForOp(meshes);
    const b = this.paint.flattenForOp(meshes, !!a);
    return b ?? a;
  }

  // --- sculpt commands (hotkey surface) -----------------------------------

  undo(): void {
    // Mid-action guard: on iPad a finger can tap the history buttons while
    // the pen is still drawing; undoing the state the stroke is writing into
    // would corrupt it. (The keyboard path gets the same protection.)
    if (this._action !== Enums.Action.NOTHING) return;
    this.historyStep(() => this.stateManager.undo());
  }

  redo(): void {
    if (this._action !== Enums.Action.NOTHING) return;
    this.historyStep(() => this.stateManager.redo());
  }

  /**
   * One undo or redo, with the notices it owes. The vendor's add/remove
   * state only re-selects, so a step that changed the object list but left
   * the active object where it was (an add undone while another object
   * was active) told nobody: the undone object stayed drawn, and solo
   * never heard of an object a redo brought back.
   */
  private historyStep(step: () => void): void {
    const t0 = performance.now();
    const before = this.levelSignature();
    const active = this.mesh;
    const list = [...this.meshes];
    step();
    // An undo can give a layer back its level, or take it away: the panel follows.
    this.layers.onChange?.();
    this.paint.onChange?.();
    const listMoved =
      list.length !== this.meshes.length || list.some((m, i) => m !== this.meshes[i]);
    if (listMoved && this.mesh === active) this.activeChanged();
    this.render();
    this.fireLevelChangeIfMoved(before, t0);
    this.onHistoryStep?.();
  }

  /** An undo or a redo has been taken, the history at its new place (the page's mannequin follows whether a figure stands in the scene). */
  onHistoryStep: (() => void) | null = null;

  /**
   * Forget all history. Mount calls this once the boot scene is assembled:
   * addNewMesh pushes an add-state per mesh (undoable object add is right
   * mid-session), but undoing PAST the boot state would delete the initial
   * sphere or restored objects one by one.
   */
  clearHistory(): void {
    this.stateManager._undos.length = 0;
    this.stateManager._redos.length = 0;
    this.stateManager._curUndoIndex = -1;
  }

  /** History availability (drives the left-rail undo/redo buttons). */
  canUndo(): boolean {
    return this.stateManager._curUndoIndex >= 0 && this.stateManager._undos.length > 0;
  }

  canRedo(): boolean {
    return this.stateManager._redos.length > 0;
  }

  /** [sel, levels] of the active multimesh, or null (dyntopo, no mesh). */
  private levelSignature(): [number, number] | null {
    const mul = this.asMultimesh();
    return mul ? [mul._sel, mul._meshes.length] : null;
  }

  /** `since` is when the step began: a level moved by history is timed too. */
  private fireLevelChangeIfMoved(before: [number, number] | null, since: number): void {
    const after = this.levelSignature();
    if (before && after && (before[0] !== after[0] || before[1] !== after[1])) {
      perfLog.record('subdivision', performance.now() - since, 'undo or redo');
      this.paint.levelChanged(this.mesh);
      this.onLevelChange?.(after[0], after[1]);
    }
  }

  /**
   * Mirror sculpting is a PER-BRUSH setting (owner call): each brush keeps
   * its own on/off and axis, and picking a brush installs them into the
   * vendor's one live flag and every object's mirror plane. The shell
   * names the brush on each pick; the momentary Smooth/Mask swaps never
   * do, so they sculpt with the brush's symmetry, not their own.
   */
  readonly symmetry = new SymmetryStore();
  private symmetryTool = Enums.Tools.BRUSH;

  /** Install a brush's symmetry as the live one (the shell, on each pick). */
  applyBrushSymmetry(tool: number): void {
    this.symmetryTool = tool;
    const s = this.symmetry.get(tool);
    const changed = this.sculptManager._symmetry !== s.on;
    this.sculptManager._symmetry = s.on;
    this.writeSymmetryAxis(s.axis);
    if (changed) this.onSymmetryChange?.(s.on);
  }

  /** Mirror-sculpting toggle (x), for the current brush. Returns the new state. */
  toggleSymmetry(): boolean {
    const s = this.symmetry.get(this.symmetryTool);
    s.on = !s.on;
    this.sculptManager._symmetry = s.on;
    this.onSymmetryChange?.(s.on);
    return s.on;
  }

  getSymmetry(): boolean {
    return this.sculptManager._symmetry;
  }

  /** The current brush's mirror axis (also what Mirror and Radial use). */
  getSymmetryAxis(): SymmetryAxis {
    return this.symmetry.get(this.symmetryTool).axis;
  }

  /** Point the current brush's mirror plane down an axis. */
  setSymmetryAxis(axis: SymmetryAxis): void {
    this.symmetry.get(this.symmetryTool).axis = axis;
    this.writeSymmetryAxis(axis);
    this.render();
  }

  /**
   * The vendor reads the mirror plane off each mesh (local space), so the
   * brush's axis is written into every object. One in-place write per
   * object covers everything: the Multimesh wrapper, every level, and
   * dyntopo conversions all share a single TransformData.
   */
  private writeSymmetryAxis(axis: SymmetryAxis, meshes: SculptMesh[] = this.meshes): void {
    for (const mesh of meshes) {
      const n = mesh.getSymmetryNormal();
      n[0] = axis === 'x' ? 1 : 0;
      n[1] = axis === 'y' ? 1 : 0;
      n[2] = axis === 'z' ? 1 : 0;
    }
  }

  /** The active mesh as a Multimesh, or null (e.g. while dyntopo is active). */
  private asMultimesh(): Multimesh | null {
    const mesh = this.mesh as unknown as Multimesh | null;
    return mesh && mesh._meshes ? mesh : null;
  }

  /**
   * ctrl+d: add a subdivision level (ported from GuiTopology.subdivide;
   * requires the top level). Results past the soft line ask first, matching
   * upstream's dialog; the hard ceiling refuses silently.
   */
  async subdivide(): Promise<boolean> {
    let mul = this.asMultimesh();
    if (!mul || mul._sel !== mul._meshes.length - 1) return false;
    const next = mul.getNbTriangles() * 4;
    if (next > MAX_SUBDIVISION_TRIS) return false;
    if (next > SOFT_SUBDIVISION_TRIS) {
      const ok = await askWindow({
        title: `Subdivide to about ${Math.round(next / 1e6)} million triangles?`,
        text: 'This can be slow or unstable on weaker devices. Undo takes the level away.',
        yes: 'Subdivide',
      });
      if (!ok) return false;
      // The window was open: the scene may have moved on.
      mul = this.asMultimesh();
      if (!mul || mul._sel !== mul._meshes.length - 1 || mul.getNbTriangles() * 4 !== next) return false;
    }
    const t0 = performance.now();
    this.layers.sync(mul as unknown as SculptMesh);
    this.stateManager.pushStateMultiresolution(mul, StateMultiresolution.SUBDIVISION);
    mul.addLevel();
    this.setMesh(mul);
    // Each layer's delta is rebuilt for the new top level.
    this.layers.topAdded(mul as unknown as SculptMesh);
    this.paint.topAdded(mul as unknown as SculptMesh);
    perfLog.record('subdivision', performance.now() - t0, 'a level added');
    this.onLevelChange?.(mul._sel, mul._meshes.length);
    return true;
  }

  /** d / shift+d: step the multiresolution selection up or down one level. */
  stepSubdivision(dir: 1 | -1): boolean {
    const mul = this.asMultimesh();
    if (!mul) return false;
    const target = mul._sel + dir;
    if (target < 0 || target >= mul._meshes.length) return false;
    const t0 = performance.now();
    this.stateManager.pushStateMultiresolution(mul, StateMultiresolution.SELECTION);
    if (dir > 0) mul.higherLevel();
    else mul.lowerLevel();
    this.render();
    perfLog.record('subdivision', performance.now() - t0, dir > 0 ? 'a level up' : 'a level down');
    this.paint.levelChanged(mul as unknown as SculptMesh);
    this.onLevelChange?.(mul._sel, mul._meshes.length);
    return true;
  }

  /** The active object's multires position, for the palette's level slider. */
  getLevels(): { sel: number; levels: number } | null {
    const sig = this.levelSignature();
    return sig ? { sel: sig[0], levels: sig[1] } : null;
  }

  /** Jump the selection to `sel` (the level slider): one undo entry. */
  selectLevel(sel: number): boolean {
    const mul = this.asMultimesh();
    if (!mul) return false;
    const target = Math.max(0, Math.min(mul._meshes.length - 1, Math.round(sel)));
    if (target === mul._sel) return false;
    const t0 = performance.now();
    this.stateManager.pushStateMultiresolution(mul, StateMultiresolution.SELECTION);
    mul.selectResolution(target);
    this.render();
    perfLog.record('subdivision', performance.now() - t0, `to level ${target + 1}`);
    this.paint.levelChanged(mul as unknown as SculptMesh);
    this.onLevelChange?.(mul._sel, mul._meshes.length);
    return true;
  }

  /**
   * Delete the highest level of the active object's stack, with its
   * detail (the Model panel's Delete highest). The vendor's
   * deleteHigher drops every level above the SELECTED one, so the
   * selection is walked to the level under the top first, and back down
   * to where it was afterwards when it sat lower still; when it was on the
   * top it stays on the new top. Each step is the vendor's own undo state
   * - a selection, the deletion, a selection - squashed into one undo
   * entry, so Ctrl+Z puts the level back with its detail and the
   * selection where it was, and a redo deletes it again. One level is the
   * object itself, so it refuses.
   */
  deleteHighestLevel(): boolean {
    const mul = this.asMultimesh();
    if (!mul || mul._meshes.length <= 1) return false;
    const t0 = performance.now();
    const sm = this.stateManager;
    // What the active layer has taken so far is its own before a level goes.
    this.layers.sync(mul as unknown as SculptMesh);
    const top = mul._meshes.length - 1;
    const from = mul._sel;
    let first = true;
    const push = (type: number): void => {
      sm.pushStateMultiresolution(mul, type);
      if (!first) (sm.getCurrentState() as { squash?: boolean }).squash = true;
      first = false;
    };
    if (from !== top - 1) {
      push(StateMultiresolution.SELECTION);
      mul.selectResolution(top - 1);
    }
    push(StateMultiresolution.DELETE_HIGHER);
    mul.deleteHigher();
    if (from < top - 1) {
      push(StateMultiresolution.SELECTION);
      mul.selectResolution(from);
    }
    // Each layer's delta is carried down to the level that is the top now.
    this.layers.topDeleted(mul as unknown as SculptMesh);
    this.paint.topDeleted(mul as unknown as SculptMesh);
    this.render();
    perfLog.record('subdivision', performance.now() - t0, 'the top level deleted');
    this.onLevelChange?.(mul._sel, mul._meshes.length);
    return true;
  }

  /**
   * Reversion (ported from GuiTopology.reverse): rebuild a LOWER level under
   * level 0 by reversing the subdivision, so an imported or remeshed model
   * gains a coarse level to block out on. Only from the bottom level; fails
   * on topology subdivision cannot produce (the vendor detects it). The
   * state is built first but pushed only on success - reversion is the one
   * multires op that can refuse.
   */
  reverse(): boolean {
    const mul = this.asMultimesh();
    if (!mul || mul._sel !== 0) return false;
    const t0 = performance.now();
    const state = new StateMultiresolution(this, mul, StateMultiresolution.REVERSION);
    const created = mul.computeReverse();
    if (!created) return false;
    this.stateManager.pushState(state);
    // The new level 0's poly groups, by majority of its children's.
    this.groups.afterReverse(mul as unknown as SculptMesh);
    this.setMesh(mul);
    perfLog.record('subdivision', performance.now() - t0, 'a level reversed in below');
    this.onLevelChange?.(mul._sel, mul._meshes.length);
    return true;
  }

  // --- WS4 palette surface -------------------------------------------------

  /**
   * Extract the masked region as a new shelled mesh (upstream Masking
   * extract; thickness in world units, 0 = single-sided). The extraction
   * becomes a new scene object; the source mesh stays selected.
   */
  extractMasked(thickness: number): boolean {
    const masking = this.sculptManager.getTool(Enums.Tools.MASKING);
    if (!masking.extract) return false;
    masking._thickness = thickness;
    const before = this.meshes.length;
    masking.extract();
    const added = this.meshes.length > before;
    if (added) {
      const made = this.meshes[this.meshes.length - 1];
      this.meshNames.set(made, this.uniqueMeshName('Extracted'));
      // The shell's faces take the groups of the surface they came off.
      if (this.mesh) this.groups.transferNearest([this.mesh], made);
      this.activeChanged(); // mesh list changed even if selection kept
    }
    return added;
  }

  /**
   * The voxel grid's resolution along the longest side of what is being
   * remeshed (the Model panel's slider). Shared by the remesh of one object
   * and the merge of several, so both read the one setting.
   */
  private remeshResolution = 150;

  getRemeshResolution(): number {
    return this.remeshResolution;
  }

  setRemeshResolution(resolution: number): void {
    this.remeshResolution = Math.min(REMESH_LIMITS.max, Math.max(REMESH_LIMITS.min, Math.round(resolution)));
  }

  /**
   * The world box the remesher grids for these meshes (the active one by
   * default): their vertices through their matrices, as Remesh.js takes
   * them. From the vertices rather than computeWorldBound, whose box of a
   * turned object's turned box is looser than the grid the remesh builds,
   * which the memory guard prices and the Model panel's overlay draws.
   */
  remeshBox(meshes: SculptMesh[] = this.mesh ? [this.mesh] : []): number[] | null {
    const box = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const mesh of meshes) {
      const v = mesh.getVertices();
      // The affine matrix written out (column-major, as gl-matrix keeps
      // it): a few million vertices go through here as a slider is pressed.
      const e = mesh.getMatrix();
      for (let i = 0, n = mesh.getNbVertices() * 3; i < n; i += 3) {
        const x = v[i];
        const y = v[i + 1];
        const z = v[i + 2];
        const p0 = e[0] * x + e[4] * y + e[8] * z + e[12];
        const p1 = e[1] * x + e[5] * y + e[9] * z + e[13];
        const p2 = e[2] * x + e[6] * y + e[10] * z + e[14];
        if (p0 < box[0]) box[0] = p0;
        if (p1 < box[1]) box[1] = p1;
        if (p2 < box[2]) box[2] = p2;
        if (p0 > box[3]) box[3] = p0;
        if (p1 > box[4]) box[4] = p1;
        if (p2 > box[5]) box[5] = p2;
      }
    }
    return box[0] <= box[3] ? box : null;
  }

  /**
   * Run the remesher once at the current resolution, refused before
   * anything is built when this device cannot spare the memory
   * (RemeshTooLarge: the grid alone is gigabytes at 512), and its scratch
   * pool handed back afterwards.
   */
  private remeshAt(meshes: SculptMesh[], base: SculptMesh, box: number[] | null): SculptMesh {
    if (box) checkRemesh(box, this.remeshResolution);
    Remesh.RESOLUTION = this.remeshResolution;
    try {
      return Remesh.remesh(meshes, base);
    } finally {
      Utils.releaseMemory();
    }
  }

  /** Voxel remesh of the active mesh (upstream GuiTopology; new topology). */
  voxelRemesh(resolution = this.remeshResolution): boolean {
    const mesh = this.mesh;
    if (!mesh) return false;
    const t0 = performance.now();
    this.setRemeshResolution(resolution);
    // Wrapped like upstream's applyRemesh, so the result keeps a level stack.
    const newMesh = new Multimesh(this.remeshAt([mesh], mesh, this.remeshBox([mesh]))) as unknown as SculptMesh;
    // A remesh rebuilds the surface: the layers become part of it (the window asks first; this is the net).
    const flat = this.flattenForOp([mesh]);
    this.markStale([mesh], newMesh);
    this.groups.transferNearest([mesh], newMesh);
    this.measure.transfer(mesh, newMesh);
    const name = this.meshNames.get(mesh);
    if (name) this.meshNames.set(newMesh, name);
    this.stateManager.pushStateAddRemove(newMesh, mesh);
    this.layers.join(flat);
    this.replaceMesh(mesh, newMesh);
    perfLog.record('voxel remesh', performance.now() - t0, `resolution ${this.remeshResolution}`);
    return true;
  }

  // --- Quad remesh (QuadriFlow, in a worker: quadRemesh.ts) ---------------

  /**
   * Objects a quad remesh is running on (by id, as the padlock keeps
   * them): locked against strokes and the gizmo while it runs, as the
   * padlock locks them, without touching the padlock's own state, which is
   * the user's and is what a save records.
   */
  private readonly busyIds = new Set<number>();

  setQuadBusy(mesh: SculptMesh, busy: boolean): void {
    if (busy) this.busyIds.add(mesh.getID());
    else this.busyIds.delete(mesh.getID());
  }

  isQuadBusy(mesh: SculptMesh): boolean {
    return this.busyIds.has(mesh.getID());
  }

  /**
   * What a quad remesh of this object would start from, and the stamp
   * that says whether it is still the same when the result comes back:
   * the surface on screen (the selected level of a multiresolution stack,
   * with the detail sculpted there; level 0 alone holds none of it until
   * the stack steps down), in local space, copied, for the worker to have.
   */
  quadRemeshInput(mesh: SculptMesh | null = this.mesh): { positions: Float32Array; faces: Uint32Array; stamp: string; nbFaces: number } | null {
    if (!mesh) return null;
    const nbV = mesh.getNbVertices();
    const nbF = mesh.getNbFaces();
    if (!nbV || !nbF) return null;
    return {
      positions: new Float32Array(mesh.getVertices().subarray(0, nbV * 3)),
      faces: new Uint32Array(mesh.getFaces().subarray(0, nbF * 4)),
      stamp: this.quadStamp(mesh),
      nbFaces: nbF,
    };
  }

  /**
   * A cheap fingerprint of an object's surface: its counts, its level,
   * and a weighted sum over up to 200k of its coordinates. Changed by any
   * stroke, undo, level step or topology change that a quad remesh
   * started before it would otherwise write over.
   */
  private quadStamp(mesh: SculptMesh): string {
    const v = mesh.getVertices();
    const n = mesh.getNbVertices() * 3;
    const stride = Math.max(1, Math.floor(n / 200000));
    let sum = 0;
    for (let i = 0; i < n; i += stride) sum += v[i] * ((i % 7) + 1);
    const mul = mesh as unknown as Multimesh;
    return `${mesh.getNbVertices()}:${mesh.getNbFaces()}:${mul._meshes ? `${mul._sel}/${mul._meshes.length}` : 'dyn'}:${sum}`;
  }

  /**
   * Put a quad remesh's result in the object's place (as voxelRemesh
   * does): a new single-level object with the old one's id (so its
   * material and padlock follow), name, transform and symmetry plane, its
   * colours, roughness and metalness carried over from the nearest point
   * of the surface it was made from, and the mask cleared. One undo step
   * puts the old object back as it was; an OBJ numbering it carried is
   * marked stale. Refused, with nothing changed, when the object is gone
   * or has changed since the run started (`stamp`).
   */
  applyQuadRemesh(mesh: SculptMesh, stamp: string, positions: Float32Array, faces: Uint32Array): Multimesh {
    if (!this.meshes.includes(mesh)) throw new Error('The object was removed while Quad remesh ran, so the result was not applied.');
    if (this.quadStamp(mesh) !== stamp) throw new Error('The object changed while Quad remesh ran, so the result was not applied. Run it again.');
    const t0 = performance.now();
    const flat = this.flattenForOp([mesh]);
    const base = new MeshStatic(null);
    base.setID(mesh.getID());
    base.setVertices(positions);
    base.setFaces(faces);
    // The vendor's render settings and transform calls, which the type
    // declarations leave out (Remesh.js createMesh does the same).
    const vend = base as unknown as { setRenderData(d: unknown): void; copyTransformData(m: SculptMesh): void };
    vend.setRenderData((mesh as unknown as { getRenderData(): unknown }).getRenderData());
    base.init();
    // The transform as it stands now, symmetry plane included.
    vend.copyTransformData(mesh);
    // Colours and PBR by the nearest point of the surface remeshed; the
    // mask starts over (1 is unmasked).
    const srcV = mesh.getVertices().subarray(0, mesh.getNbVertices() * 3);
    const srcC = mesh.getColors();
    const srcM = mesh.getMaterials();
    const grid = new PointGrid(srcV);
    const v = base.getVertices();
    const c = base.getColors();
    const m = base.getMaterials();
    for (let i = 0, n = base.getNbVertices(); i < n; i++) {
      const j = grid.nearest(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]);
      if (j < 0) continue;
      c[i * 3] = srcC[j * 3];
      c[i * 3 + 1] = srcC[j * 3 + 1];
      c[i * 3 + 2] = srcC[j * 3 + 2];
      m[i * 3] = srcM[j * 3];
      m[i * 3 + 1] = srcM[j * 3 + 1];
      m[i * 3 + 2] = 1;
    }
    base.updateDuplicateColorsAndMaterials();
    const newMesh = new Multimesh(base) as unknown as SculptMesh;
    this.markStale([mesh], newMesh);
    this.groups.transferNearest([mesh], newMesh);
    this.measure.transfer(mesh, newMesh);
    const name = this.meshNames.get(mesh);
    if (name) this.meshNames.set(newMesh, name);
    if (!mesh.isVisible()) newMesh.setVisible(false);
    this.stateManager.pushStateAddRemove(newMesh, mesh);
    this.layers.join(flat);
    const sel = this.selectMeshes.indexOf(mesh);
    if (sel >= 0) this.selectMeshes[sel] = newMesh;
    const wasActive = this.mesh === mesh;
    this.replaceMesh(mesh, newMesh);
    // Not the active object any more (another was picked while it ran):
    // the display and the outliner still follow the swap.
    if (!wasActive) this.activeChanged();
    this.render();
    perfLog.record('quad remesh', performance.now() - t0, `${base.getNbFaces()} faces applied`);
    return newMesh as unknown as Multimesh;
  }

  /**
   * A new object from world-space triangles, through the voxel remesh at
   * the given resolution: the Armature mode's Send to Sculpt. The blocks
   * arrive as they were posed, overlapping and open at the joints; the
   * voxel pass (with the remesher's own hole filling) turns them into one
   * closed surface, which is the whole point of the trip.
   */
  addVoxelised(name: string, positions: Float32Array, indices: Uint32Array, resolution: number, replacing: SculptMesh[] = []): Multimesh {
    // Priced before the weld: a figure too large for this device at this
    // resolution is refused (RemeshTooLarge) with nothing built. The
    // remesh resolution the scene had (the Model panel's) is the scene's
    // again once the figure stands.
    const before = this.remeshResolution;
    try {
      return this.addVoxelisedAt(name, positions, indices, resolution, replacing);
    } finally {
      this.remeshResolution = before;
    }
  }

  private addVoxelisedAt(name: string, positions: Float32Array, indices: Uint32Array, resolution: number, replacing: SculptMesh[]): Multimesh {
    this.setRemeshResolution(resolution);
    const box = boxOfPositions(positions);
    checkRemesh(box, this.remeshResolution);
    // Welded first: the parts arrive as render geometry, a vertex per face
    // corner, and the voxeliser needs each block to be a closed shell to
    // know its inside from its outside (unwelded, every edge is a hole).
    const geom = new BufferGeometry();
    geom.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
    geom.setIndex(new BufferAttribute(new Uint32Array(indices), 1));
    const welded = mergeVertices(geom);
    const pos = welded.getAttribute('position');
    const index = welded.getIndex()!;
    const nbTris = Math.floor(index.count / 3);
    const faces = new Uint32Array(nbTris * 4);
    for (let i = 0; i < nbTris; i++) {
      faces[i * 4] = index.getX(i * 3);
      faces[i * 4 + 1] = index.getX(i * 3 + 1);
      faces[i * 4 + 2] = index.getX(i * 3 + 2);
      faces[i * 4 + 3] = Utils.TRI_INDEX;
    }
    const v = new Float32Array(pos.count * 3);
    v.set(pos.array as Float32Array);
    geom.dispose();
    welded.dispose();
    const base = new MeshStatic(null);
    base.setVertices(v);
    base.setFaces(faces);
    base.init();
    const mesh = new Multimesh(this.remeshAt([base as unknown as SculptMesh], base as unknown as SculptMesh, box));
    this.meshNames.set(mesh as unknown as SculptMesh, this.uniqueMeshName(name));
    const gone = replacing.filter((m) => this.meshes.includes(m));
    if (!gone.length) {
      this.addNewMesh(mesh as unknown as SculptMesh);
      return mesh;
    }
    // A scene with nothing done to it makes way for the figure, in the same undo step.
    this.sceneEpoch++;
    this.writeSymmetryAxis(this.getSymmetryAxis(), [mesh as unknown as SculptMesh]);
    this.stateManager.pushStateAddRemove(mesh, gone);
    for (const m of gone) {
      this.meshes.splice(this.meshes.indexOf(m), 1);
      const sel = this.selectMeshes.indexOf(m);
      if (sel >= 0) this.selectMeshes.splice(sel, 1);
    }
    this.meshes.push(mesh as unknown as SculptMesh);
    this.setMesh(mesh as unknown as SculptMesh);
    return mesh;
  }

  /**
   * Merge several objects into one (owner request): every one of them is
   * carried into the same voxel grid in WORLD space, at the remesh
   * resolution, and the union comes out as one new object where the base
   * object was in the list; the sources go, in one undo step. The vendored
   * remesh already voxelises a list of meshes, transforms included, so the
   * merge is that with the bookkeeping around it: the result takes the
   * base object's name, the caller gives it the base's material.
   */
  mergeMeshes(meshes: SculptMesh[], base: SculptMesh): Multimesh | null {
    const sources = meshes.filter((m) => this.meshes.includes(m));
    if (sources.length < 2) return null;
    if (!sources.includes(base)) base = sources[0];
    const t0 = performance.now();
    const merged = new Multimesh(this.remeshAt(sources, base, this.remeshBox(sources)));
    const flat = this.flattenForOp(sources);
    this.markStale(sources, merged as unknown as SculptMesh);
    this.groups.transferNearest(sources, merged as unknown as SculptMesh);
    this.meshNames.set(merged as unknown as SculptMesh, this.getMeshName(base));
    this.writeSymmetryAxis(this.getSymmetryAxis(), [merged as unknown as SculptMesh]);
    this.stateManager.pushStateAddRemove(merged, sources);
    this.layers.join(flat);
    // The merged object takes the base's slot in the list, so the outliner
    // does not shuffle; the other sources leave from wherever they were.
    const at = this.meshes.indexOf(base);
    this.meshes.splice(at, 1, merged as unknown as SculptMesh);
    for (const m of sources) {
      if (m === base) continue;
      const i = this.meshes.indexOf(m);
      if (i >= 0) this.meshes.splice(i, 1);
    }
    this.selectSet([merged as unknown as SculptMesh]);
    perfLog.record('voxel merge', performance.now() - t0, `${sources.length} objects`);
    return merged;
  }

  /** Stroke-time dynamic-topology aggressiveness (0..100 each). */
  getDynTopoDetail(): { subdivision: number; decimation: number } {
    return {
      subdivision: MeshDynamic.SUBDIVISION_FACTOR,
      decimation: MeshDynamic.DECIMATION_FACTOR,
    };
  }

  setDynTopoDetail(detail: { subdivision?: number; decimation?: number }): void {
    if (typeof detail.subdivision === 'number') {
      MeshDynamic.SUBDIVISION_FACTOR = Math.min(100, Math.max(0, detail.subdivision));
    }
    if (typeof detail.decimation === 'number') {
      MeshDynamic.DECIMATION_FACTOR = Math.min(100, Math.max(0, detail.decimation));
    }
  }

  isDynamicTopology(): boolean {
    return !!this.mesh?.isDynamic;
  }

  /**
   * Import an OBJ as a new scene object (File panel). The repo's own
   * dependency-free parser reads it as the file numbers it (glb.ts
   * parseObjPolygons), and level 0 is the file's: its vertices in its
   * order, welded by position, and its quads (objSource.ts), with the
   * record that writes it back (exportOriginalOBJ). The Z-up turn is the
   * record's too. The object sculpts, persists and undoes like anything
   * else. Its size, on real units: the file's own, at its own coordinates,
   * when its largest side is 1 cm to 10 m read as centimetres
   * (IMPORT_KEEP), and otherwise fitted to IMPORT_SIZE across, standing on
   * the floor, baked into the vertices either way (`fitted` says which);
   * in a scene from before real units, the old canonical size by its
   * matrix. (The gallery's Import OBJ is never resized: openParsedOBJ.)
   */
  async importOBJ(text: string, zUp: boolean, name: string): Promise<ImportFit> {
    // Lazily: a static sculpt-chunk -> admin-chunk import gave the bundle a
    // circular init order ("cannot access before initialization" at boot).
    const { parseObjPolygons } = await import('../../admin/glb');
    return this.importParsed(parseObjPolygons(text), zUp, name);
  }

  /**
   * A model file of any format Import model reads (bridge/modelImport) as
   * a new scene object, placed as importOBJ places an OBJ. A file that
   * cannot be read throws, saying why, with the scene as it was.
   */
  async importModel(format: ModelFormat, data: ArrayBuffer, zUp: boolean, name: string): Promise<ImportFit> {
    const { parseModel } = await import('./modelImport');
    return this.importParsed(await parseModel(format, data), zUp, name);
  }

  private importParsed(parsed: ParsedObjPolygons, zUp: boolean, name: string): ImportFit {
    const largest = largestSide(parsed.positions);
    const keep = !!this.units && largest >= IMPORT_KEEP.min && largest <= IMPORT_KEEP.max;
    const mesh = this.addParsedOBJ(parsed, zUp, name, keep ? null : { size: IMPORT_SIZE, along: 'largest' });
    return { mesh, fitted: !keep, largest };
  }

  /**
   * An OBJ already parsed (glb.ts parseObjPolygons, which keeps only sound
   * faces) as a new sculptable object, fitted to `fit` (File > Import OBJ
   * past IMPORT_KEEP); a null `fit` keeps the file's own coordinates with
   * an identity matrix, as the gallery's Import OBJ does (openParsedOBJ),
   * which parses at boot to know the file is good before it replaces
   * anything.
   */
  addParsedOBJ(
    parsed: ParsedObjPolygons,
    zUp: boolean,
    name: string,
    fit: { size: number; along: 'height' | 'largest' } | null = { size: IMPORT_SIZE, along: 'largest' },
  ): Multimesh {
    if (!parsed.positions.length || !parsed.faceSizes.length) {
      throw new Error('No geometry found in that OBJ file.');
    }
    const built = buildFromObj(parsed, zUp);
    // Built as a restore builds a level (no reordering): level 0 is
    // numbered as buildFromObj numbered it, which is the file's order.
    const base = new MeshStatic(null);
    base.setVertices(built.vertices);
    base.setFaces(built.faces);
    Mesh.OPTIMIZE = false;
    base.init();
    Mesh.OPTIMIZE = true;
    if (base.getNbVertices() !== built.vertices.length / 3) throw new Error('No geometry found in that OBJ file.');
    const mesh = new Multimesh(base);
    if (built.source) this.sources.set(mesh as unknown as SculptMesh, { source: built.source, level0: mesh._meshes[0] });
    // The file's g and o lines are its poly groups (owner decision): each
    // level-0 face in the group of the file face it came from.
    const named = namedGroups(parsed.extras, parsed.faceSizes.length);
    if (named.names.length > 1 || named.names[0] !== 'Group 1') {
      const perFace = new Uint32Array(built.faceOrigin.length);
      for (let i = 0; i < perFace.length; i++) perFace[i] = named.perFace[built.faceOrigin[i]];
      this.groups.fromLevel0(mesh as unknown as SculptMesh, perFace, named.names, false);
    }
    if (!this.units && fit) mesh.normalizeSize();
    // Every level kept, level 0 the file's: the clamp would drop the
    // lowest levels of a small file, and with them its numbering.
    this.subdivideClamp(mesh, false, 20000, true);
    // The fit goes into the vertices, and into the record with them, so
    // Export OBJ still writes the file's own space (standOnFloor).
    if (this.units && fit) this.standOnFloor(mesh, fit);
    this.meshNames.set(mesh, this.uniqueMeshName(name));
    this.addNewMesh(mesh);
    return mesh;
  }

  /**
   * The gallery's Import OBJ (owner decision): the file as a new scene,
   * left unmarked - units null, the Set scale offer not dismissed - with
   * the object at the file's own coordinates, neither fitted to IMPORT_SIZE
   * nor normalised. Nobody knows what the file's units are, so Set scale
   * asks how tall it really is, and marks the scene then. Called on the
   * empty session at boot; a file that will not build leaves the units as
   * they were.
   */
  openParsedOBJ(parsed: ParsedObjPolygons, zUp: boolean, name: string): Multimesh {
    const was = this.units;
    const dismissed = this.scaleDismissed;
    this.units = null;
    this.scaleDismissed = false;
    let mesh: Multimesh;
    try {
      mesh = this.addParsedOBJ(parsed, zUp, name, null);
    } catch (err) {
      this.units = was;
      this.scaleDismissed = dismissed;
      throw err;
    }
    if (was !== this.units) this.onUnitsChange?.();
    return mesh;
  }

  /**
   * Where an object's OBJ numbering stands: 'none' for an object that was
   * not imported from OBJ, 'stale' when its level 0 is no longer the
   * file's (a remesh, a merge, dynamic topology, a mirror copy, a level
   * rebuilt under it), 'valid' when Export OBJ writes it (in place of
   * the triangles) while the object is selected. Subdividing, deleting the highest level and sculpting at any
   * level keep it.
   */
  originalNumbering(mesh: SculptMesh | null = this.mesh): OriginalNumbering {
    if (!mesh) return 'none';
    const rec = this.sources.get(mesh);
    if (!rec) return this.staleSources.has(mesh) ? 'stale' : 'none';
    const levels = mesh._meshes;
    if (!levels || levels[0] !== rec.level0 || levels[0].getNbVertices() * 3 !== rec.source.base.length) return 'stale';
    if (levels.some((l) => l._evenMapping || l._vertMapping)) return 'stale';
    return 'valid';
  }

  /**
   * The object's level 0 as OBJ text in the imported file's numbering
   * (objSource.ts says what level 0 is when the object has levels above
   * it). Reads the stack and changes nothing: the level on screen and
   * every array stay as they were. Throws STALE_MESSAGE when the record
   * no longer describes the object, and says so when there never was one.
   */
  exportOriginalOBJ(mesh: SculptMesh | null = this.mesh): string {
    const status = this.originalNumbering(mesh);
    if (status === 'stale') throw new Error(STALE_MESSAGE);
    const rec = mesh ? this.sources.get(mesh) : undefined;
    if (status !== 'valid' || !rec || !mesh) throw new Error('This object was not imported from an OBJ file, so it has no original numbering. Use Export OBJ instead.');
    const mul = mesh as unknown as Multimesh;
    const t0 = performance.now();
    // Level 0 now, in the space the import built it in (a scale folded
    // into the vertices since is taken back out: objSource.ts `bake`).
    const level0 = unbakeLevel0(rec.source, level0ForExport(mul._meshes, mul._sel, bakedBase(rec.source)));
    // The poly groups back out as g lines, through the file's faces; a
    // file whose groups are still its own goes back as it was.
    const groups = { perFace: fileFaceGroups(rec.source, this.groups.baseFaces(mesh)), names: this.groups.names(mesh) };
    const text = writeOriginalObj(rec.source, level0, groups);
    perfLog.record('obj export', performance.now() - t0, 'original numbering');
    return text;
  }

  /**
   * Whether the object can be grouped by its UV islands: it came from an
   * OBJ with texture coordinates, and level 0 is still the file's.
   */
  hasUVIslands(mesh: SculptMesh | null = this.mesh): boolean {
    if (!mesh || this.originalNumbering(mesh) !== 'valid') return false;
    const src = this.sources.get(mesh)!.source;
    return !!src.faceUVs && src.nbUVs > 0;
  }

  /**
   * Group by UV islands: the file's faces joined where they share a
   * texture edge (objSource.ts uvIslands), each level-0 face in its file
   * face's island and every face above in its ancestor's. One undo step.
   * Returns the number of groups, 0 when the object has no UVs to read or
   * its groups are locked (dynamic topology on).
   */
  groupByUVIslands(mesh: SculptMesh | null = this.mesh): number {
    if (!mesh || !this.groups.editable(mesh) || !this.hasUVIslands(mesh)) return 0;
    const src = this.sources.get(mesh)!.source;
    const islands = uvIslands(src);
    if (!islands) return 0;
    const origin = recordFaceOrigin(src);
    const perFace = new Uint32Array(origin.length);
    for (let i = 0; i < origin.length; i++) perFace[i] = islands.perFace[origin[i]];
    return this.groups.fromLevel0(mesh, perFace, islands.names) ? islands.names.length : 0;
  }

  /** `made` replaces objects one of which had a record: its own says the topology is gone. */
  private markStale(from: SculptMesh[], made: SculptMesh): void {
    if (from.some((m) => this.sources.has(m) || this.staleSources.has(m))) this.staleSources.add(made);
  }

  /**
   * Scene menu: a copy of an object - every level, its colours and mask,
   * its transform - as a new object beside it, selected. Goes through the
   * same record a file would carry, so a duplicate is exactly what a save
   * and reopen would give back; one undo removes it like any add.
   */
  duplicateMesh(
    mesh: SculptMesh,
    name = `${this.getMeshName(mesh)} copy`,
    adjust?: (matrix: Float32Array) => void,
  ): Multimesh | null {
    const saved = this.serializeMesh(mesh);
    if (!saved) return null;
    saved.name = this.uniqueMeshName(name);
    // The transform is set BEFORE the copy joins the scene, so the display
    // picks it up on the same reconcile that shows the copy at all.
    adjust?.(saved.matrix);
    const copy = this.buildRestoredMesh(saved);
    if (saved.visible === false) this.setEye(copy, false);
    this.requestRender();
    return copy;
  }

  // --- splitting by poly groups (owner call, 2026-11-01) ------------------

  /** Groups of the active object with faces: the Edit menu's Split groups into objects asks for two or more. */
  splittableGroups(mesh: SculptMesh | null = this.mesh): number {
    if (!mesh) return 0;
    return this.groups.counts(mesh).filter((n) => n > 0).length;
  }

  /** Level-0 faces of an object that are hidden and that show. */
  hiddenSplit(mesh: SculptMesh | null = this.mesh): { hidden: number; shown: number } {
    if (!mesh) return { hidden: 0, shown: 0 };
    const base = this.groups.baseFaces(mesh);
    const hid = this.groups.hiddenGroups(mesh);
    let hidden = 0;
    for (let i = 0; i < base.length; i++) if (hid[base[i]]) hidden++;
    return { hidden, shown: base.length - hidden };
  }

  /**
   * Edit > Split groups into objects: each group of `mesh` with faces
   * becomes an object of its own, named after the group, at the same
   * transform, its one group the group it was (name and colour); the
   * original goes. One undo step. Returns the new objects
   * (the caller gives them the original's material), and whether they were
   * cut at the level on screen rather than at level 0 (see partOf).
   */
  splitGroups(mesh: SculptMesh): { made: SculptMesh[]; flat: boolean } | null {
    const base = this.groups.baseFaces(mesh);
    const names = this.groups.names(mesh);
    const counts = this.groups.counts(mesh);
    if (counts.filter((n) => n > 0).length < 2) return null;
    const made: SculptMesh[] = [];
    let flat = false;
    const taken = new Set(this.meshes.filter((m) => m !== mesh).map((m) => this.getMeshName(m)));
    for (let g = 0; g < names.length; g++) {
      if (!counts[g]) continue;
      const keep = new Uint8Array(base.length);
      for (let i = 0; i < base.length; i++) if (base[i] === g) keep[i] = 1;
      let name = names[g];
      for (let k = 2; taken.has(name); k++) name = `${names[g]} ${k}`;
      taken.add(name);
      // The part keeps its group, name and colour (owner request,
      // 2026-11-01: a colour follows its group into the split).
      const part = this.partOf(mesh, keep, name, base);
      if (!part) continue;
      flat ||= part.flat;
      made.push(part.mesh);
    }
    if (!made.length) return null;
    this.swapParts(mesh, made);
    return { made, flat };
  }

  /**
   * Edit > Split hidden into object: the hidden faces become an object of
   * their own, named after the hidden group when there is one, else
   * "<object> hidden part"; the faces that show stay as the object, under
   * its name. Both keep their groups, everything shown. One undo step.
   * Returns [the part that shows, the hidden part].
   */
  splitHidden(mesh: SculptMesh): { made: SculptMesh[]; flat: boolean } | null {
    const { hidden, shown } = this.hiddenSplit(mesh);
    if (!hidden || !shown) return null;
    const base = this.groups.baseFaces(mesh);
    const hid = this.groups.hiddenGroups(mesh);
    const names = this.groups.names(mesh);
    const counts = this.groups.counts(mesh);
    const hiddenUsed = names.map((_, g) => g).filter((g) => hid[g] && counts[g] > 0);
    const keep = new Uint8Array(base.length);
    for (let i = 0; i < base.length; i++) if (!hid[base[i]]) keep[i] = 1;
    const rest = new Uint8Array(base.length);
    for (let i = 0; i < base.length; i++) rest[i] = keep[i] ? 0 : 1;
    const own = this.getMeshName(mesh);
    const taken = new Set(this.meshes.filter((m) => m !== mesh).map((m) => this.getMeshName(m)));
    taken.add(own);
    const want = hiddenUsed.length === 1 ? names[hiddenUsed[0]] : `${own} hidden part`;
    let name = want;
    for (let k = 2; taken.has(name); k++) name = `${want} ${k}`;
    const shownPart = this.partOf(mesh, keep, own, base);
    const hiddenPart = this.partOf(mesh, rest, name, base);
    if (!shownPart || !hiddenPart) return null;
    this.swapParts(mesh, [shownPart.mesh, hiddenPart.mesh]);
    this.selectSet([shownPart.mesh]);
    return { made: [shownPart.mesh, hiddenPart.mesh], flat: shownPart.flat || hiddenPart.flat };
  }

  /** Edit > Delete hidden: the object without its hidden faces (its groups kept, everything shown). One undo step. */
  deleteHidden(mesh: SculptMesh): { made: SculptMesh[]; flat: boolean } | null {
    const { hidden, shown } = this.hiddenSplit(mesh);
    if (!hidden || !shown) return null;
    const base = this.groups.baseFaces(mesh);
    const hid = this.groups.hiddenGroups(mesh);
    const keep = new Uint8Array(base.length);
    for (let i = 0; i < base.length; i++) if (!hid[base[i]]) keep[i] = 1;
    const part = this.partOf(mesh, keep, this.getMeshName(mesh), base);
    if (!part) return null;
    this.swapParts(mesh, [part.mesh]);
    return { made: [part.mesh], flat: part.flat };
  }

  /** `parts` take `mesh`'s place in the list, in one undo step, and are selected (the first active). */
  private swapParts(mesh: SculptMesh, parts: SculptMesh[]): void {
    this.markStale([mesh], parts[0]);
    for (const p of parts.slice(1)) this.markStale([mesh], p);
    this.writeSymmetryAxis(this.getSymmetryAxis(), parts);
    const flat = this.flattenForOp([mesh]);
    this.stateManager.pushStateAddRemove(parts, [mesh]);
    this.layers.join(flat);
    const at = this.meshes.indexOf(mesh);
    this.meshes.splice(at < 0 ? this.meshes.length : at, at < 0 ? 0 : 1, ...parts);
    const eye = this.eyeVisible(mesh);
    for (const p of parts) if (!eye) this.setEye(p, false);
    this.selectSet([...parts].reverse());
  }

  /**
   * A new object (not yet in the scene) of the level-0 faces of `mesh`
   * flagged in `keep`, named `name`. With `groupsOf` (level 0's groups of
   * `mesh`), the part keeps the groups its faces are in, renumbered,
   * everything shown; without, it is one plain group.
   *
   * A multiresolution object is cut at level 0 and subdivided again to as
   * many levels as it had: the base faces kept, renumbered in order, and
   * every level's positions, normals, colours and mask copied over for the
   * faces under them (face f's children are 4f..4f+3 and each child keeps
   * its corner, so each new face's corners are the old face's). The top
   * level is made exact first, as the reflection does, and the part walks
   * back down to the level on screen, which re-derives the detail vectors.
   * After a Rebuild (level 0 not numbered that way under the next) and on
   * a one-level object the faces of the level on screen are cut instead,
   * as one level (`flat`).
   */
  private partOf(mesh: SculptMesh, keep: Uint8Array, name: string, groupsOf: Uint32Array | null): { mesh: SculptMesh; flat: boolean } | null {
    const levels: SculptMesh[] = mesh._meshes ?? [mesh];
    const top = levels.length - 1;
    const sel = mesh._meshes ? (mesh as unknown as Multimesh)._sel : 0;
    const record = this.serializeMesh(mesh);
    if (!record) return null;
    const flat = top === 0 || !this.groups.contiguous(mesh);
    let saved: SavedMesh;
    let groupFaces: Uint32Array | null = null;
    if (flat) {
      // The level on screen as one level.
      const L = levels[sel];
      const nF = L.getNbFaces();
      const { map, shift } = this.groups.ancestry(mesh, sel);
      const anc = (f: number): number => (map ? map[f >> shift] : f >> shift);
      const faces = L.getFaces();
      const vmap = new Int32Array(L.getNbVertices()).fill(-1);
      const kept: number[] = [];
      const out: number[] = [];
      const order: number[] = [];
      for (let f = 0; f < nF; f++) {
        if (!keep[anc(f)]) continue;
        kept.push(f);
        for (let c = 0; c < 4; c++) {
          const v = faces[f * 4 + c];
          if (v === Utils.TRI_INDEX) {
            out.push(v);
            continue;
          }
          if (vmap[v] < 0) {
            vmap[v] = order.length;
            order.push(v);
          }
          out.push(vmap[v]);
        }
      }
      if (!kept.length) return null;
      const level = record.levels[sel];
      saved = {
        ...record,
        name,
        source: undefined,
        groups: undefined,
        nbBaseFaces: kept.length,
        baseFaces: Uint32Array.from(out),
        levels: [gatherLevel(level, order)],
        sel: 0,
      };
      if (groupsOf) {
        groupFaces = new Uint32Array(kept.length);
        for (let i = 0; i < kept.length; i++) groupFaces[i] = groupsOf[anc(kept[i])];
      }
    } else {
      // An exact top level first, the object as it is.
      let exact = record;
      let liveLevels = levels;
      if (sel < top) {
        const temp = this.buildLevels(record);
        temp.selectResolution(top);
        const e = this.serializeMesh(temp as unknown as SculptMesh);
        if (!e) return null;
        exact = e;
        liveLevels = temp._meshes;
      }
      const nBase = exact.nbBaseFaces;
      const S: number[] = [];
      for (let f = 0; f < nBase; f++) if (keep[f]) S.push(f);
      if (!S.length) return null;
      const bf = exact.baseFaces;
      const vmap = new Int32Array(exact.levels[0].nbVertices).fill(-1);
      const order0: number[] = [];
      const newBase = new Uint32Array(S.length * 4);
      S.forEach((f, i) => {
        for (let c = 0; c < 4; c++) {
          const v = bf[f * 4 + c];
          if (v === Utils.TRI_INDEX) {
            newBase[i * 4 + c] = v;
            continue;
          }
          if (vmap[v] < 0) {
            vmap[v] = order0.length;
            order0.push(v);
          }
          newBase[i * 4 + c] = vmap[v];
        }
      });
      // The new stack's topology, to learn its numbering.
      const scratchBase = new MeshStatic(null);
      scratchBase.setVertices(gatherLevel(exact.levels[0], order0).vertices);
      scratchBase.setColors(new Float32Array(order0.length * 3));
      scratchBase.setMaterials(new Float32Array(order0.length * 3));
      scratchBase.setFaces(newBase);
      Mesh.OPTIMIZE = false;
      scratchBase.init();
      Mesh.OPTIMIZE = true;
      const scratch = new Multimesh(scratchBase);
      for (let k = 1; k <= top; k++) scratch.addLevel();
      const newLevels: SavedLevel[] = [gatherLevel(exact.levels[0], order0)];
      for (let k = 1; k <= top; k++) {
        const nf = scratch._meshes[k].getNbFaces();
        const span = 4 ** k;
        if (nf !== S.length * span) return null;
        const nf2 = scratch._meshes[k].getFaces();
        const of = liveLevels[k].getFaces();
        const order = new Int32Array(scratch._meshes[k].getNbVertices()).fill(-1);
        for (let J = 0; J < nf; J++) {
          const old = S[Math.floor(J / span)] * span + (J % span);
          for (let c = 0; c < 4; c++) {
            const nv = nf2[J * 4 + c];
            if (nv === Utils.TRI_INDEX) continue;
            order[nv] = of[old * 4 + c];
          }
        }
        if (order.some((o) => o < 0)) return null;
        newLevels.push(gatherLevel(exact.levels[k], Array.from(order)));
      }
      saved = {
        ...exact,
        name,
        source: undefined,
        groups: undefined,
        nbBaseFaces: S.length,
        baseFaces: newBase,
        levels: newLevels,
        sel: top,
      };
      if (groupsOf) {
        groupFaces = new Uint32Array(S.length);
        S.forEach((f, i) => (groupFaces![i] = groupsOf[f]));
      }
    }
    if (groupFaces) {
      // The groups the part has faces in, in order, with their colours,
      // everything shown.
      const names = this.groups.names(mesh);
      const colors = this.groups.colors(mesh);
      const to = new Map<number, number>();
      const kept: string[] = [];
      const keptColors: number[] = [];
      for (let i = 0; i < groupFaces.length; i++) {
        let g = to.get(groupFaces[i]);
        if (g === undefined) {
          g = kept.length;
          to.set(groupFaces[i], g);
          kept.push(names[groupFaces[i]] ?? defaultGroupName(g));
          keptColors.push(heldColor(colors[groupFaces[i]] ?? GROUP_COLOR_DEFAULT, groupFaces[i], g));
        }
        groupFaces[i] = g;
      }
      const grouped: SavedGroups = { v: GROUPS_V, faces: groupFaces, names: kept };
      const coloured = keptColors.some((c) => c !== GROUP_COLOR_DEFAULT);
      if (coloured) grouped.colors = Uint32Array.from(keptColors);
      if (kept.length > 1 || kept[0] !== defaultGroupName(0) || coloured) saved.groups = grouped;
    }
    const made = this.buildRestoredMesh(saved, false);
    if (!flat && made._sel !== sel) {
      made.selectResolution(sel);
      made.updateBuffers();
    }
    return { mesh: made as unknown as SculptMesh, flat: flat && top > 0 };
  }

  /**
   * Scene menu: a mirrored copy across a WORLD axis plane through the
   * origin. The reflection is asked for through the copy's matrix (S * M)
   * and BAKED into its geometry on the way in (buildRestoredMesh), so the
   * copy is an ordinary right-handed object: faces wound outward, a
   * positive-determinant matrix, nothing downstream to know about. Owner
   * report: left on the matrix, the copy rendered inside out on WebGPU,
   * whose per-object pipeline keeps the front-face winding it was first
   * built with and never notices the sign change.
   */
  mirrorMesh(mesh: SculptMesh, axis: 'x' | 'y' | 'z'): Multimesh | null {
    const row = axis === 'x' ? 0 : axis === 'y' ? 1 : 2;
    return this.duplicateMesh(mesh, `${this.getMeshName(mesh)} mirror`, (m) => {
      // S * M negates one row of M (column-major: row r sits at c * 4 + r).
      for (let c = 0; c < 4; c++) m[c * 4 + row] = -m[c * 4 + row];
    });
  }

  /**
   * Scene menu: copies turned around a world axis through the origin, the
   * object being one of `count` evenly spaced. Returns the new ones.
   */
  radialCopies(mesh: SculptMesh, count: number, axis: 'x' | 'y' | 'z'): Multimesh[] {
    const copies: Multimesh[] = [];
    const dir = vec3.fromValues(axis === 'x' ? 1 : 0, axis === 'y' ? 1 : 0, axis === 'z' ? 1 : 0);
    const base = this.getMeshName(mesh);
    for (let k = 1; k < count; k++) {
      const angle = (Math.PI * 2 * k) / count;
      const copy = this.duplicateMesh(mesh, `${base} ${k + 1}`, (m) => {
        const r = mat4.fromRotation(mat4.create(), angle, dir);
        mat4.multiply(m as unknown as mat4, r, m as unknown as mat4);
      });
      if (copy) copies.push(copy);
    }
    return copies;
  }

  /** Scene menu: add a primitive as a new object (WS4 outliner plus). */
  addPrimitive(kind: PrimitiveKind): Multimesh {
    if (kind === 'sphere') return this.addSphere();
    if (kind === 'cube') return this.addCubePrimitive();
    // The plane stands upright, facing the default camera, so a relief has
    // its face to you the moment it is added.
    const [geom, name]: [BufferGeometry, string] =
      kind === 'cylinder'
        ? [new CylinderGeometry(0.75, 0.75, 1.6, 32, 6), 'Cylinder']
        : kind === 'torus'
          ? [new TorusGeometry(0.62, 0.26, 18, 36), 'Torus']
          : kind === 'cone'
            ? [new ConeGeometry(0.8, 1.6, 32, 6), 'Cone']
            : kind === 'capsule'
              ? [new CapsuleGeometry(0.5, 1.0, 8, 24, 4), 'Capsule']
              : [new PlaneGeometry(1.6, 1.6, 24, 24), 'Plane'];
    return this.meshFromTriGeometry(geom, name, PRIMITIVE_SIZES[kind]);
  }

  /**
   * Scene menu: a figure or part from the base-mesh library, fetched on
   * demand. Resolves once the objects are in the scene and selected. A
   * blockout can come as its separate lumps instead of the one shell
   * (owner request): the parts file, every part treated alike.
   */
  async addBaseMesh(id: string, opts: AddBaseMeshOptions = {}): Promise<Multimesh> {
    const info = baseMeshById(id);
    if (!info) throw new Error(`Unknown base mesh "${id}"`);
    const split = !!(opts.parts && info.parts);
    return this.adoptBaseMesh(info, await loadBaseMesh(split ? info.parts! : id), split);
  }

  /**
   * The parts of a base-mesh file as objects: the figure first, then its
   * eyes, each pivoting on its own centre, all in ONE undo step. One scale
   * for all of them - normalizeSize per part would blow each eye up to
   * body size - and the parts' offsets carried on their matrices, so the
   * eyes sit in the sockets. In a scene on real units the files, which are
   * in metres (tools/export-basemeshes.py), are taken into the vertices
   * times 100, so a figure comes at its own height in centimetres with a
   * matrix that is a translation alone, standing on the floor. In one from
   * before, it is the matrix scale that puts the whole figure's bound at
   * the old canonical size the primitives there have, centred, as it
   * always was.
   *
   * The quads come straight through: the multires stack subdivides them the
   * way Blender's Multires would. The figure gets the primitives' ~20k-face
   * floor; a companion stops at 2k, an eye needs no more. With `even` there
   * is no figure, only parts - a blockout's fifty lumps - and each stops at
   * 1k, which is one level for most of them and a whole figure of ~70k.
   */
  adoptBaseMesh(info: BaseMeshInfo, file: BaseMeshFile, even = false): Multimesh {
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const part of file.parts) {
      const p = part.positions;
      for (let i = 0; i < p.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          const v = p[i + k] + part.offset[k];
          if (v < lo[k]) lo[k] = v;
          if (v > hi[k]) hi[k] = v;
        }
      }
    }
    const radius = 0.5 * Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    // On real units: the file's metres in the vertices as centimetres
    // (`bake`), the matrix unscaled. Before them: the old fit, by matrix.
    const bake = this.units ? CM_PER_M : 1;
    const scale = this.units ? 1 : Utils.SCALE / (2 * (radius || 1));
    // On real units the bound's floor goes to the floor, and its middle
    // over the origin, where a primitive stands; the file centres it there.
    const lift = this.units
      ? [(-(lo[0] + hi[0]) / 2) * bake, this.floorHeight() - lo[1] * bake, (-(lo[2] + hi[2]) / 2) * bake]
      : [0, 0, 0];
    const meshes: Multimesh[] = [];
    file.parts.forEach((part, k) => {
      const base = new MeshStatic(null);
      const positions = new Float32Array(part.positions);
      if (bake !== 1) for (let i = 0; i < positions.length; i++) positions[i] *= bake;
      base.setVertices(positions);
      base.setFaces(new Uint32Array(part.faces));
      // A part with poly groups keeps the file's face order, which its
      // groups are numbered in (the vendor's cache reordering would lose it).
      if (part.groups) Mesh.OPTIMIZE = false;
      try {
        base.init();
      } finally {
        Mesh.OPTIMIZE = true;
      }
      const mesh = new Multimesh(base);
      const m = mesh.getMatrix() as unknown as mat4;
      mat4.fromTranslation(m, [
        part.offset[0] * scale * bake + lift[0],
        part.offset[1] * scale * bake + lift[1],
        part.offset[2] * scale * bake + lift[2],
      ]);
      mat4.scale(m, m, [scale, scale, scale]);
      this.subdivideClamp(mesh, info.smooth === false, even ? 1000 : k === 0 ? 20000 : 2000);
      // The file's groups (its face sets, a blockout's lumps) on level 0;
      // where the clamp dropped the lowest levels, each face of the new
      // level 0 takes its file face's group (face f's is f >> 2d, d levels up).
      if (part.groups) {
        const src = part.groups.faces;
        const n0 = mesh._meshes[0].getNbFaces();
        let shift = 0;
        while (src.length << shift < n0) shift += 2;
        if (src.length << shift === n0) {
          const perFace = shift ? Uint32Array.from({ length: n0 }, (_, f) => src[f >> shift]) : src;
          this.groups.fromLevel0(mesh as unknown as SculptMesh, perFace, part.groups.names, false);
        }
      }
      const name = !even && k === 0 ? info.label : part.name;
      this.meshNames.set(mesh as unknown as SculptMesh, this.uniqueMeshName(name));
      meshes.push(mesh);
    });
    if (this.units) {
      // The soles, measured on the finished surface: a smooth subdivision
      // draws the lowest point up off the file's, a few millimetres on a
      // figure, which would leave it hovering over the floor.
      let low = Infinity;
      for (const mesh of meshes) {
        const v = mesh.getVertices();
        const m = mesh.getMatrix();
        for (let i = 0, n = mesh.getNbVertices() * 3; i < n; i += 3) {
          low = Math.min(low, m[1] * v[i] + m[5] * v[i + 1] + m[9] * v[i + 2] + m[13]);
        }
      }
      const drop = this.floorHeight() - low;
      if (Number.isFinite(drop)) for (const mesh of meshes) mesh.getMatrix()[13] += drop;
    }
    this.addNewMeshes(meshes as unknown as SculptMesh[]);
    return meshes[0];
  }

  /** Several objects at once, as one undo step; the first is selected. */
  private addNewMeshes(meshes: SculptMesh[]): void {
    this.writeSymmetryAxis(this.getSymmetryAxis(), meshes);
    for (const mesh of meshes) this.meshes.push(mesh);
    this.stateManager.pushStateAdd(meshes);
    this.setMesh(meshes[0]);
  }

  /** The sphere's quad-cube base with LINEAR subdivision keeps cube corners. */
  private addCubePrimitive(): Multimesh {
    const base = this.buildQuadCubeBase();
    const mesh = new Multimesh(base);
    if (!this.units) mesh.normalizeSize();
    this.subdivideClamp(mesh, true);
    if (this.units) this.standOnFloor(mesh, PRIMITIVE_SIZES.cube);
    this.meshNames.set(mesh, this.uniqueMeshName('Cube'));
    this.addNewMesh(mesh);
    return mesh;
  }

  /**
   * Weld a three triangle geometry and adopt it as a sculptable object, at
   * `fit` in a scene on real units (an OBJ: IMPORT_SIZE across), or at the
   * old canonical size in one from before. A null `fit` keeps the
   * geometry's own coordinates either way (the gallery's OBJ, openParsedOBJ).
   */
  private meshFromTriGeometry(
    geom: BufferGeometry,
    name: string,
    fit: { size: number; along: 'height' | 'largest' } | null = { size: IMPORT_SIZE, along: 'largest' },
  ): Multimesh {
    // Position-only weld: uv/normal seams would otherwise crack under
    // sculpting (duplicate vertices along the seam).
    geom.deleteAttribute('normal');
    geom.deleteAttribute('uv');
    const welded = mergeVertices(geom);
    const pos = welded.getAttribute('position');
    const index = welded.getIndex();
    if (!index) throw new Error('primitive geometry must be indexed');
    const v = new Float32Array(pos.count * 3);
    v.set(pos.array as Float32Array);
    // A triangle the weld folded onto an edge goes: three's capsule and
    // cone close their poles with rings of zero-area triangles, which the
    // weld turns into faces naming one vertex twice, and the subdivision
    // above them made vertices that were not numbers (NaN), which then
    // spoiled every bound the object was measured by.
    const all = index.count / 3;
    const f = new Uint32Array(all * 4);
    let nbTris = 0;
    for (let i = 0; i < all; i++) {
      const a = index.getX(i * 3);
      const b = index.getX(i * 3 + 1);
      const c = index.getX(i * 3 + 2);
      if (a === b || b === c || c === a) continue;
      f[nbTris * 4] = a;
      f[nbTris * 4 + 1] = b;
      f[nbTris * 4 + 2] = c;
      f[nbTris * 4 + 3] = Utils.TRI_INDEX;
      nbTris++;
    }
    geom.dispose();
    welded.dispose();

    const base = new MeshStatic(null);
    base.setVertices(v);
    base.setFaces(f.subarray(0, nbTris * 4));
    base.init();
    const mesh = new Multimesh(base);
    if (!this.units && fit) mesh.normalizeSize();
    this.subdivideClamp(mesh);
    if (this.units && fit) this.standOnFloor(mesh, fit);
    this.meshNames.set(mesh, this.uniqueMeshName(name));
    this.addNewMesh(mesh);
    return mesh;
  }

  /**
   * Size a new object and stand it on the floor (a scene on real units):
   * its height - or its largest side - made `fit.size` centimetres, its
   * lowest point on the floor and its middle over the origin. The size
   * and the centring go into the vertices of every level (bakeScale.ts),
   * and the matrix is the lift alone, so the object's pivot is its centre
   * and its channel box reads Scale 1 (owner decision). Measured on the
   * finished surface, after the subdivision, since smoothing a cube into
   * a sphere shrinks it. An OBJ's record takes the same map, so its
   * export still writes the file's own space.
   */
  private standOnFloor(mesh: Multimesh, fit: { size: number; along: 'height' | 'largest' }): void {
    const v = mesh.getVertices();
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0, n = mesh.getNbVertices() * 3; i < n; i += 3) {
      for (let k = 0; k < 3; k++) {
        const x = v[i + k];
        if (x < lo[k]) lo[k] = x;
        if (x > hi[k]) hi[k] = x;
      }
    }
    const extent = fit.along === 'height' ? hi[1] - lo[1] : Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
    const s = fit.size / (extent > 0 ? extent : 1);
    const a = mat4.fromScaling(mat4.create(), [s, s, s]);
    a[12] = (-s * (lo[0] + hi[0])) / 2;
    a[13] = (-s * (lo[1] + hi[1])) / 2;
    a[14] = (-s * (lo[2] + hi[2])) / 2;
    this.mapLocal(mesh as unknown as SculptMesh, a);
    mat4.fromTranslation(mesh.getMatrix() as unknown as mat4, [0, this.floorHeight() + (s * (hi[1] - lo[1])) / 2, 0]);
  }

  /** Map an object's every level by `a` in its local space, an OBJ record with it (bakeScale.ts). */
  private mapLocal(mesh: SculptMesh, a: mat4): void {
    transformLocal(mesh, a);
    this.layers.mapLinear(mesh, a);
    const rec = this.sources.get(mesh);
    if (rec) composeBake(rec.source, a);
  }

  /**
   * Fold an object's matrix scale into its vertices (owner decision: Set
   * scale, opening a scene saved in metres): rotation and translation
   * stay, the world look is the same, and an OBJ record takes the map so
   * its export still writes the file's own space. False when there was no
   * scale to fold. The caller refreshes the display and the history.
   */
  bakeMeshScale(mesh: SculptMesh): boolean {
    const a = bakeScale(mesh);
    if (!a) return false;
    this.layers.mapLinear(mesh, a);
    const rec = this.sources.get(mesh);
    if (rec) composeBake(rec.source, a);
    return true;
  }

  /** The scene's units: 'cm', or null for a scene from before real units. */
  getUnits(): Units | null {
    return this.units;
  }

  /**
   * Put the scene on a scale (Set scale marks it) and say so. Only the
   * marker: the objects are scaled by whoever asks (SetScale).
   */
  setUnits(units: Units | null): void {
    if (units === this.units) return;
    this.units = units;
    if (units) this.scaleDismissed = false;
    this.onUnitsChange?.();
  }

  /** The marker the scene last opened carried: 'm' when it was converted from metres as it opened. */
  getOpenedFrom(): 'm' | Units | null {
    return this.openedFrom;
  }

  /** Whether the Set scale banner was dismissed for this scene. */
  isScaleDismissed(): boolean {
    return this.scaleDismissed;
  }

  dismissScale(): void {
    this.scaleDismissed = true;
  }

  /**
   * Dynamic topology on/off (ported from GuiTopology.dynamicToggleActivate +
   * convertToStaticMesh). The multires stack does not survive the round
   * trip, matching upstream - but unlike upstream the static mesh comes
   * back WRAPPED in a fresh single-level Multimesh, so the palette's level
   * controls (Subdivide, Rebuild) work again instead of being dead for the
   * object's remaining life.
   */
  toggleDynamicTopology(): boolean {
    const mesh = this.mesh;
    if (!mesh) return false;
    const flat = this.flattenForOp([mesh]);
    const newMesh = !mesh.isDynamic
      ? (new MeshDynamic(mesh) as unknown as SculptMesh)
      : (new Multimesh(this.convertToStaticMesh(mesh)) as unknown as SculptMesh);
    this.markStale([mesh], newMesh);
    this.groups.carryTopology(mesh, newMesh);
    this.measure.transfer(mesh, newMesh);
    const name = this.meshNames.get(mesh);
    if (name) this.meshNames.set(newMesh, name);
    this.stateManager.pushStateAddRemove(newMesh, mesh);
    this.layers.join(flat);
    this.replaceMesh(mesh, newMesh);
    return !!newMesh.isDynamic;
  }

  private convertToStaticMesh(mesh: SculptMesh): SculptMesh {
    if (!mesh.isDynamic) return mesh;
    const newMesh = new MeshStatic(null) as unknown as SculptMesh;
    newMesh.setID(mesh.getID());
    newMesh.setTransformData(mesh.getTransformData());
    newMesh.setVertices(mesh.getVertices().subarray(0, mesh.getNbVertices() * 3));
    newMesh.setColors(mesh.getColors().subarray(0, mesh.getNbVertices() * 3));
    newMesh.setMaterials(mesh.getMaterials().subarray(0, mesh.getNbVertices() * 3));
    newMesh.setFaces(mesh.getFaces().subarray(0, mesh.getNbFaces() * 4) as Uint32Array);
    Mesh.OPTIMIZE = false;
    newMesh.init();
    Mesh.OPTIMIZE = true;
    return newMesh;
  }

  /**
   * Surface under the current mouse position for the brush cursor: world
   * point, world unit normal (vertex-normal average of the picked face), and
   * the tool's world radius. `pick` false reuses the picking state a stroke
   * is already refreshing instead of raycasting again.
   */
  hoverSurface(pick = true): HoverSurface | null {
    if (!this.mesh) return null;
    // Every visible mesh, like the stroke path: picking the ACTIVE mesh
    // alone drew the ring through an object in front of it, and kept
    // drawing it on an object hidden with the eye - in both cases showing
    // a target the press would not edit (review finding).
    if (pick && !this.picking.intersectionMouseMeshes()) return null;
    const mesh = this.picking.getMesh();
    if (!mesh) return null;

    if (pick) this.picking.updateLocalAndWorldRadius2();
    const worldRadius = this.picking.getWorldRadius();
    if (!(worldRadius > 0)) return null;

    const point = vec3.create();
    vec3.transformMat4(point, this.picking.getIntersectionPoint() as unknown as vec3, mesh.getMatrix());

    const fid = this.picking.getPickedFace();
    const fAr = mesh.getFaces();
    const nAr = mesh.getNormals();
    const nbVertices = mesh.getNbVertices();
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let k = 0; k < 4; k++) {
      const vi = fAr[fid * 4 + k];
      if (!(vi >= 0) || vi >= nbVertices) continue; // quad sentinel or out of range
      nx += nAr[vi * 3];
      ny += nAr[vi * 3 + 1];
      nz += nAr[vi * 3 + 2];
    }
    const normal = vec3.fromValues(nx, ny, nz);
    vec3.transformMat3(normal, normal, mat3.fromMat4(mat3.create(), mesh.getMatrix()));
    if (vec3.length(normal) < 1e-8) return null;
    vec3.normalize(normal, normal);

    return {
      point: [point[0], point[1], point[2]],
      normal: [normal[0], normal[1], normal[2]],
      worldRadius,
      mirror: this.mirrorOf(mesh, this.picking.getIntersectionPoint(), nx, ny, nz),
    };
  }

  /**
   * The mirror of a picked point and its face normal, in world space, or
   * undefined when symmetry is off. Mirroring happens in LOCAL space, where
   * the symmetry plane lives (the same plane the tools mirror strokes
   * across), and the result is transformed out like the original.
   */
  private mirrorOf(
    mesh: SculptMesh,
    localPoint: number[],
    nx: number,
    ny: number,
    nz: number,
  ): HoverSurface['mirror'] {
    if (!this.getSymmetry()) return undefined;
    const org = mesh.getSymmetryOrigin();
    const nrm = mesh.getSymmetryNormal();
    const p = [localPoint[0], localPoint[1], localPoint[2]];
    Geometry.mirrorPoint(p, org, nrm);
    // A normal reflects across the plane through the origin: subtract twice
    // its component along the plane normal (no translation term).
    const dot = nx * nrm[0] + ny * nrm[1] + nz * nrm[2];
    const mn = vec3.fromValues(nx - 2 * dot * nrm[0], ny - 2 * dot * nrm[1], nz - 2 * dot * nrm[2]);
    const mp = vec3.create();
    vec3.transformMat4(mp, p as unknown as vec3, mesh.getMatrix());
    vec3.transformMat3(mn, mn, mat3.fromMat4(mat3.create(), mesh.getMatrix()));
    if (vec3.length(mn) < 1e-8) return undefined;
    vec3.normalize(mn, mn);
    return {
      point: [mp[0], mp[1], mp[2]],
      normal: [mn[0], mn[1], mn[2]],
    };
  }

  /**
   * World-space point of the last picking intersection (the last spot the
   * brush touched or hovered), or null before any pick. Drives f = frame at
   * the last tool position.
   */
  lastEditWorldPoint(): [number, number, number] | null {
    const mesh = this.picking.getMesh();
    if (!mesh) return null;
    const out = vec3.create();
    vec3.transformMat4(out, this.picking.getIntersectionPoint() as unknown as vec3, mesh.getMatrix());
    return [out[0], out[1], out[2]];
  }

  /**
   * The world-space point of the nearest visible surface under a canvas
   * position in device px (as _mouseX/_mouseY), or null off the model.
   */
  surfacePointAt(mouseX: number, mouseY: number): [number, number, number] | null {
    return this.surfaceHitAt(mouseX, mouseY)?.world ?? null;
  }

  /**
   * The same pick with the object it landed on and the point in that
   * object's local space (what a calipers point is kept in).
   */
  surfaceHitAt(
    mouseX: number,
    mouseY: number,
  ): { mesh: SculptMesh; world: [number, number, number]; local: [number, number, number] } | null {
    const probe = (this.probe ??= new Picking(this));
    if (!probe.intersectionMouseMeshes(this.meshes, mouseX, mouseY)) return null;
    const mesh = probe.getMesh();
    if (!mesh) return null;
    const local = probe.getIntersectionPoint();
    const out = vec3.create();
    vec3.transformMat4(out, local as unknown as vec3, mesh.getMatrix());
    return {
      mesh,
      world: [out[0], out[1], out[2]],
      local: [local[0], local[1], local[2]],
    };
  }

  // --- reload persistence (bridge feature, see ScenePersist) --------------

  /** Summed top-level triangles across the scene (autosave payload driver). */
  topLevelTriangles(): number {
    let total = 0;
    for (const mesh of this.meshes) {
      const mul = mesh._meshes ? (mesh as unknown as Multimesh) : null;
      total += mul ? mul._meshes[mul._meshes.length - 1].getNbTriangles() : mesh.getNbTriangles();
    }
    return total;
  }

  /**
   * Snapshot the whole scene for autosave: for every object, each multires
   * level's live arrays plus its detail vectors (byte-faithful, including a
   * stale top when sculpting happened below it), the base topology (higher
   * levels re-derive by subdivision) and transform; plus selection and
   * symmetry. Bounded copies; runs in idle time only, never during a
   * stroke. Dynamic-topology meshes save as a single level, static.
   */
  serializeScene(): SavedScene | null {
    const savedMeshes: SavedMesh[] = [];
    for (const mesh of this.meshes) {
      const one = this.serializeMesh(mesh);
      if (!one) return null;
      savedMeshes.push(one);
    }
    return {
      v: 5,
      savedAt: Date.now(),
      meshes: savedMeshes,
      active: this.mesh ? Math.max(0, this.meshes.indexOf(this.mesh)) : 0,
      symmetry: this.sculptManager._symmetry,
      // The marker, where the scene has one: a record without it opens as
      // a scene from before real units, as one written before it did.
      ...(this.units ? { units: this.units } : {}),
      ...(!this.units && this.scaleDismissed ? { scaleDismissed: true } : {}),
      // The calipers placed on the mannequin, with the parts their ends are tied to.
      ...(this.measure.serializeArmature() ? { armatureMeasures: this.measure.serializeArmature() } : {}),
      // The proportion guide: on, head height, canon.
      ...(this.guide.serialize() ? { guide: this.guide.serialize() } : {}),
      // The cameras, and the one in use (a scene without any writes none).
      ...this.camerasRecord(),
    };
  }

  private camerasRecord(): { cameras?: SavedCameras } {
    const cameras = this.cameras.serialize();
    return cameras ? { cameras } : {};
  }

  private serializeMesh(mesh: SculptMesh): SavedMesh | null {
    const mul = mesh._meshes ? (mesh as unknown as Multimesh) : null;
    const levelMeshes: SculptMesh[] = mul ? mul._meshes : [mesh];
    const base = levelMeshes[0];
    const nbBaseFaces = base.getNbFaces();
    if (!(nbBaseFaces > 0)) return null;

    const levels: SavedLevel[] = [];
    for (const m of levelMeshes) {
      const nbV = m.getNbVertices();
      if (!(nbV > 0)) return null;
      levels.push({
        nbVertices: nbV,
        vertices: new Float32Array(m.getVertices().subarray(0, nbV * 3)),
        normals: new Float32Array(m.getNormals().subarray(0, nbV * 3)),
        colors: new Float32Array(m.getColors().subarray(0, nbV * 3)),
        materials: new Float32Array(m.getMaterials().subarray(0, nbV * 3)),
        detailsXYZ: m._detailsXYZ ? new Float32Array(m._detailsXYZ) : null,
        detailsRGB: m._detailsRGB ? new Float32Array(m._detailsRGB) : null,
        detailsPBR: m._detailsPBR ? new Float32Array(m._detailsPBR) : null,
      });
    }

    return {
      name: this.getMeshName(mesh),
      visible: this.eyeVisible(mesh),
      locked: this.isPadlocked(mesh),
      nbBaseFaces,
      baseFaces: new Uint32Array(base.getFaces().subarray(0, nbBaseFaces * 4)),
      levels,
      sel: mul ? mul._sel : 0,
      matrix: new Float32Array(mesh.getMatrix()),
      sym: [...mesh.getSymmetryNormal()],
      // The file's numbering, while level 0 is still the file's. Its arrays
      // never change, so the record shares them rather than copy them.
      ...(this.originalNumbering(mesh) === 'valid' ? { source: this.sources.get(mesh)!.source } : {}),
      // The poly groups, where the object has any: level 0's.
      ...(this.groups.hasGroups(mesh) ? { groups: this.groups.serialize(mesh) } : {}),
      // The sculpt layers, where the object has any (layers.ts); the levels' vertices carry their effect already.
      ...(this.layers.has(mesh) ? { layers: this.layers.serialize(mesh) } : {}),
      // The paint layers, where the object has any (paintLayers.ts); the levels' colours carry their composite already.
      ...(this.paint.has(mesh) ? { paintLayers: this.paint.serialize(mesh) } : {}),
      // The pinned calipers measurements, in the object's own space.
      ...(this.measure.serialize(mesh) ? { measures: this.measure.serialize(mesh) } : {}),
    };
  }

  /**
   * Rebuild a saved scene (the reload path): every object, in order, then
   * the saved selection and symmetry. Returns the ACTIVE multimesh (the
   * mount adopts its geometry). Throws on any shape mismatch; the caller
   * falls back to a fresh sphere.
   */
  restoreScene(saved: SavedScene): Multimesh | null {
    this.sceneEpoch++;
    this.measure.reset();
    this.measure.restore(null, saved.armatureMeasures);
    this.guide.restore(saved.guide);
    this.cameras.restore(saved.cameras);
    const built: Multimesh[] = [];
    for (const savedMesh of saved.meshes) {
      const mesh = this.buildRestoredMesh(savedMesh);
      if (savedMesh.visible === false) this.setEye(mesh, false);
      if (savedMesh.locked) this.setLocked(mesh as unknown as SculptMesh, true);
      built.push(mesh);
    }
    // The scene-wide flag is legacy now (symmetry is per brush); the mount
    // seeds the brushes from it when the record carries no per-brush table.
    const active = built.length ? built[Math.min(saved.active, built.length - 1)] : null;
    this.setMesh(active);
    if (!active) this.activeChanged();
    return active;
  }

  /**
   * Edit locks (outliner padlock): a locked object stays visible and
   * selectable, but strokes and the transform gizmo refuse it. Kept here
   * beside the mesh list so persistence and the panels share one truth.
   */
  private readonly lockedIds = new Set<number>();

  isLocked(mesh: SculptMesh): boolean {
    // A quad remesh running on it locks it too (setQuadBusy).
    return this.lockedIds.has(mesh.getID()) || this.busyIds.has(mesh.getID());
  }

  /** The padlock alone, as the user set it (what a save records). */
  isPadlocked(mesh: SculptMesh): boolean {
    return this.lockedIds.has(mesh.getID());
  }

  setLocked(mesh: SculptMesh, locked: boolean): void {
    if (locked) this.lockedIds.add(mesh.getID());
    else this.lockedIds.delete(mesh.getID());
  }

  /**
   * Visibility (outliner eye). The vendor flag also gates its picking.
   * While solo is on, the eye ends it first: the eye is the user's own say
   * over what shows and solo would only fight it, so everything goes back
   * as it was, and then the click does what it says.
   */
  setMeshVisible(mesh: SculptMesh, visible: boolean): void {
    this.setSolo(false);
    mesh.setVisible(visible);
    this.render();
  }

  /**
   * Solo (alt+q): the active object alone on screen, following it when it
   * changes. The others are hidden with the vendor flag the eye uses, so
   * picking, the brush ring, the marquee and the display all skip them
   * with nothing new to check, and this map keeps what each one's eye
   * said, which is what ending solo puts back. Null while solo is off.
   *
   * View state only: nothing here touches the history, and a save, a copy
   * or a published model reads the eye (eyeVisible), never the flag solo
   * set, so neither the autosave nor a .bozz file ever records solo.
   */
  private soloEyes: Map<SculptMesh, boolean> | null = null;

  isSolo(): boolean {
    return this.soloEyes !== null;
  }

  setSolo(on: boolean): void {
    if (on === this.isSolo()) return;
    if (on) {
      if (!this.mesh) return; // nothing active, nothing to show alone
      this.soloEyes = new Map();
      this.holdSolo();
    } else {
      const eyes = this.soloEyes!;
      this.soloEyes = null;
      // Every object solo saw, including any deleted since: an undo can
      // bring one back, and it has to come back with its own eye.
      for (const [mesh, visible] of eyes) mesh.setVisible(visible);
    }
    this.render();
  }

  /** Whether an object's eye is open, solo aside: what a save keeps. */
  eyeVisible(mesh: SculptMesh): boolean {
    return this.soloEyes?.get(mesh) ?? mesh.isVisible();
  }

  /** Set an object's eye; under solo it waits for solo to end. */
  private setEye(mesh: SculptMesh, visible: boolean): void {
    if (this.soloEyes) this.soloEyes.set(mesh, visible);
    else mesh.setVisible(visible);
  }

  /** Point solo at the active object again, after any active or list change. */
  private holdSolo(): void {
    const eyes = this.soloEyes;
    if (!eyes) return;
    // An undo can leave nothing active, and an empty view offers nothing
    // to pick: solo ends rather than strand the user there.
    if (!this.mesh) {
      this.setSolo(false);
      return;
    }
    for (const mesh of this.meshes) {
      // An object new since solo began brings its eye with it.
      if (!eyes.has(mesh)) eyes.set(mesh, mesh.isVisible());
      mesh.setVisible(mesh === this.mesh);
    }
  }

  /**
   * The active object or the object list moved. Solo follows first, so
   * the mount reconciles the display against flags that are already right.
   */
  private activeChanged(): void {
    this.holdSolo();
    this.onActiveMeshChange?.();
  }

  /**
   * Remove one object from the scene (Delete, the outliner's trash), and
   * hand the selection to a neighbour when the active object is the one
   * going. The last object may go too (owner call, 2026-11-01): the scene
   * is then empty, nothing is active, and an undo or the Create button
   * brings something back.
   */
  deleteMesh(mesh: SculptMesh): boolean {
    const index = this.meshes.indexOf(mesh);
    if (index < 0) return false;
    this.stateManager.pushStateAddRemove([], [mesh]);
    this.meshes.splice(index, 1);
    const sel = this.selectMeshes.indexOf(mesh);
    if (sel >= 0) this.selectMeshes.splice(sel, 1);
    if (this.mesh === mesh) {
      this.setMesh(this.meshes.length ? this.meshes[Math.min(index, this.meshes.length - 1)] : null);
    } else {
      // Selection is unchanged, but the mesh LIST moved: the display pool
      // and the outliner both key off this callback.
      this.activeChanged();
    }
    this.render();
    return true;
  }

  /**
   * Start over: drop every object. A new scene is empty (the Scene panel's
   * Create choices are where it starts); `sphere` begins it with the default
   * sphere instead, which is what the tests and `?start=sphere` ask for.
   * The new scene is the history floor, so undo cannot resurrect what was
   * just discarded.
   */
  newScene(opts: { sphere?: boolean } = {}): Multimesh | null {
    this.setSolo(false); // a new scene is not the one that was soloed
    this.measure.reset();
    this.guide.reset();
    this.cameras.reset();
    this.meshes.length = 0;
    this.selectMeshes.length = 0;
    this.mesh = null;
    // Every new scene is on real units from the start (owner decision).
    const was = this.units;
    this.units = UNITS;
    this.openedFrom = UNITS;
    this.scaleDismissed = false;
    const mesh = opts.sphere ? this.addSphere() : null;
    // An empty scene has nothing to announce the change: say so here.
    if (!mesh) this.activeChanged();
    this.clearHistory();
    if (was !== this.units) this.onUnitsChange?.();
    return mesh;
  }

  /** Drop temporary boot meshes without resetting restored cameras, guide, measures, units or pushing undo. */
  clearMeshes(): void {
    this.setSolo(false);
    this.meshes.length = 0;
    this.selectMeshes.length = 0;
    this.mesh = null;
    this.activeChanged();
    this.clearHistory();
  }

  /**
   * Swap the whole scene for a loaded file (Open). The current objects are
   * dropped, the loaded ones become the new history floor, and the active
   * mesh change fans out through the usual callback (display reconcile,
   * outliner, stats).
   */
  replaceScene(saved: SavedScene): Multimesh | null {
    // Solo ends first: it was about one of the old objects, and the new
    // ones must arrive with the eyes their file gives them.
    this.setSolo(false);
    // A corrupt or hand-edited file used to cost the user everything: the
    // live scene was cleared first, and a throw inside the rebuild left an
    // empty viewport with no undo (review finding - and it reproduced by
    // accident during that review). Hold the old scene until the new one
    // is standing.
    const prevMeshes = [...this.meshes];
    const prevSelect = [...this.selectMeshes];
    const prevActive = this.mesh;
    this.meshes.length = 0;
    this.selectMeshes.length = 0;
    this.mesh = null;
    try {
      // A record saved in metres comes to centimetres first (its matrices,
      // its look, its brushes), in place, so whatever reads it after this
      // reads centimetres; its objects' scale is folded into their
      // vertices once they stand (owner decision).
      const from = saved.units ?? null;
      if (from === 'm') sceneOnCentimetres(saved);
      const active = this.restoreScene(saved);
      if (from === 'm') {
        for (const mesh of this.meshes) this.bakeMeshScale(mesh);
        this.onActiveMeshChange?.();
      }
      this.clearHistory();
      // The scene's own scale: a record without the marker is from before
      // real units, and stays as it was (owner decision).
      const was = this.units;
      this.units = saved.units ? UNITS : null;
      this.openedFrom = from;
      this.scaleDismissed = !this.units && saved.scaleDismissed === true;
      if (was !== this.units) this.onUnitsChange?.();
      return active;
    } catch (err) {
      this.meshes.length = 0;
      this.meshes.push(...prevMeshes);
      this.selectMeshes.length = 0;
      this.selectMeshes.push(...prevSelect);
      this.mesh = prevActive;
      throw err;
    }
  }

  /**
   * One saved object back to a live multimesh, in the scene. A reflected
   * transform (a mirror copy asking for one, or an object a 0.2 file saved
   * with a negative scale) is first folded into the record's geometry, so
   * what gets built is an ordinary right-handed object.
   */
  private buildRestoredMesh(saved: SavedMesh, add = true): Multimesh {
    const sel = saved.sel;
    const source = saved.source;
    let reflected = false;
    if (mat3.determinant(mat3.fromMat4(mat3.create(), saved.matrix as unknown as mat4)) < 0) {
      saved = this.reflectRecord(saved);
      reflected = true;
    }
    const mesh = this.buildLevels(saved);
    if (saved.groups) this.groups.restore(mesh as unknown as SculptMesh, saved.groups);
    // A reflected record has its vertices turned over: its layers' deltas no longer fit, so they join the surface.
    if (saved.layers && !reflected) {
      this.layers.restore(mesh as unknown as SculptMesh, saved.layers, saved.levels[saved.levels.length - 1].nbVertices);
    }
    if (saved.paintLayers) {
      this.paint.restore(mesh as unknown as SculptMesh, saved.paintLayers, saved.levels[saved.levels.length - 1].nbVertices);
    }
    if (saved.measures) this.measure.restore(mesh as unknown as SculptMesh, saved.measures);
    // The file's numbering comes back with the object. A reflection baked
    // into the vertices (a mirror copy) is not the file's level 0 any more.
    if (source && !reflected && source.base.length === mesh._meshes[0].getNbVertices() * 3) {
      this.sources.set(mesh as unknown as SculptMesh, { source, level0: mesh._meshes[0] });
    } else if (source) {
      this.staleSources.add(mesh as unknown as SculptMesh);
    }
    // A reflected record comes back on its top level; walk down to where
    // the object was (analysis, which also rebuilds the detail vectors).
    if (mesh._sel !== sel) {
      mesh.selectResolution(Math.min(sel, mesh._meshes.length - 1));
      mesh.updateBuffers();
    }
    // The active layer's reference copy, now that the level on screen is where the record had it.
    this.layers.arm(mesh as unknown as SculptMesh);
    // The saved per-object axis is legacy: symmetry is per brush now, and
    // addNewMesh writes the brush's axis in.
    this.meshNames.set(mesh, typeof saved.name === 'string' ? saved.name : 'Sphere');
    if (add) this.addNewMesh(mesh);
    return mesh;
  }

  /**
   * The stack of a saved object, not yet in the scene. The base level uses
   * the proven convertToStaticMesh construction (no normalize: the saved
   * matrix carries the scale); each higher level re-derives its topology
   * through addLevel, then every array is overwritten with the saved bytes.
   * setSelection is a plain pointer swap (no analysis or synthesis
   * recompute), so the restored stack, its detail vectors, and a stale top
   * all come back exactly as saved.
   */
  private buildLevels(saved: SavedMesh): Multimesh {
    const l0 = saved.levels[0];
    // Sizes are checked before anything is built: a record states its own,
    // and building first is how a crafted one got the memory to take the
    // tab down.
    const faces = saved.baseFaces;
    let baseTris = 0;
    for (let f = 0; f < saved.nbBaseFaces; f++) baseTris += faces[f * 4 + 3] === Utils.TRI_INDEX ? 1 : 2;
    if (baseTris > MAX_RESTORE_TRIS) throw new Error('sculpt restore: the base level is past the triangle ceiling');
    const base = new MeshStatic(null);
    base.setVertices(l0.vertices);
    base.setColors(l0.colors);
    base.setMaterials(l0.materials);
    base.setFaces(saved.baseFaces);
    Mesh.OPTIMIZE = false;
    base.init();
    Mesh.OPTIMIZE = true;
    if (base.getNbVertices() !== l0.nbVertices) {
      throw new Error('sculpt restore: base level shape mismatch');
    }

    const mesh = new Multimesh(base);
    for (let i = 1; i < saved.levels.length; i++) {
      const li = saved.levels[i];
      // What addLevel is about to make, read off the level below: every
      // face becomes quads (four from a quad, three from a triangle), and
      // the vertices are the old ones plus one an edge and one a quad
      // (Subdivision.fullSubdivision). A saved level of any other size is
      // not this one, and one past the ceiling is past anything a session
      // makes: both are refused before the subdivision runs. A record with
      // twenty levels of one vertex each used to subdivide until the tab
      // ran out of memory, its first mismatch only checked afterwards.
      const below = mesh._meshes[mesh._meshes.length - 1];
      const quads = below.getNbQuads();
      const nextTris = 2 * (4 * quads + 3 * (below.getNbFaces() - quads));
      if (nextTris > MAX_RESTORE_TRIS) throw new Error(`sculpt restore: level ${i} is past the triangle ceiling`);
      if (below.getNbVertices() + below.getNbEdges() + quads !== li.nbVertices) {
        throw new Error(`sculpt restore: level ${i} shape mismatch`);
      }
      const m = mesh.addLevel();
      if (m.getNbVertices() !== li.nbVertices) {
        throw new Error(`sculpt restore: level ${i} shape mismatch`);
      }
      m.getVertices().set(li.vertices);
      m.getColors().set(li.colors);
      m.getMaterials().set(li.materials);
      m._detailsXYZ = li.detailsXYZ ? new Float32Array(li.detailsXYZ) : null;
      m._detailsRGB = li.detailsRGB ? new Float32Array(li.detailsRGB) : null;
      m._detailsPBR = li.detailsPBR ? new Float32Array(li.detailsPBR) : null;
      // Refresh the derived spatial data from the restored verts: face
      // aabbs/normals are pure per-face functions and the octree follows
      // them, so both rebuild deterministically.
      m.updateFacesAabbAndNormal();
      m.updateOctree();
    }
    // Vertex normals are NOT derived here: live normals accumulate through
    // incremental stroke updates in a different float order than a full
    // recompute, and synthesis reads them for its tangent frames, so the
    // saved values are restored verbatim (after every geometry pass above,
    // which would otherwise clobber them). v1 records carry none; the
    // init/addLevel recompute stands in for those.
    const levelMeshes = mesh._meshes;
    for (let i = 0; i < saved.levels.length; i++) {
      const normals = saved.levels[i].normals;
      if (normals) {
        // Unit length, as the engine keeps them since 2026-11-01: a scene
        // saved before has the faces' area-weighted mean, whose direction
        // is what synthesis reads (it normalises), kept.
        const n = levelMeshes[i].getNormals();
        n.set(normals);
        for (let k = 0, e = levelMeshes[i].getNbVertices() * 3; k < e; k += 3) {
          const l = Math.hypot(n[k], n[k + 1], n[k + 2]);
          if (l > 0) {
            n[k] /= l;
            n[k + 1] /= l;
            n[k + 2] /= l;
          }
        }
      }
    }
    mesh.setSelection(saved.sel);
    mesh.updateBuffers();

    mat4.copy(mesh.getMatrix() as unknown as mat4, saved.matrix as unknown as mat4);
    return mesh;
  }

  /**
   * Fold a reflection out of a saved object's matrix and into its
   * geometry: every level's positions and normals mirrored across local X,
   * the base faces wound the other way so the surface still faces outward,
   * and the matrix multiplied by the same reflection, so the object stays
   * exactly where it was in the world with a positive determinant.
   *
   * The higher levels are not stored; a restore re-derives them by
   * subdividing the base, and the subdivision numbers its new vertices in
   * the order it walks each face's edges - reverse the winding and that
   * order changes. So the reversed base is subdivided once here to learn
   * the numbering it produces, and each level's arrays are permuted into
   * it: edge vertices are matched by the two base vertices they sit
   * between, face centres by their face. The detail vectors live in frames
   * built from vertex rings, which the reversal reorders too; rather than
   * transform them, the stack is first synthesised to an exact top level,
   * and the caller walks back down, which rebuilds them - the same walk
   * the app takes on any level change.
   */
  private reflectRecord(saved: SavedMesh): SavedMesh {
    // 1. An exact top level, with the object as it was.
    const temp = this.buildLevels(saved);
    const top = temp._meshes.length - 1;
    if (temp._sel < top) temp.selectResolution(top);
    const exact = this.serializeMesh(temp);
    if (!exact) throw new Error('sculpt restore: reflected object has no geometry');

    // 2. The base wound the other way, and its subdivision's numbering.
    const baseFaces = new Uint32Array(exact.baseFaces);
    reverseWinding(baseFaces);
    const scratchBase = new MeshStatic(null);
    scratchBase.setVertices(new Float32Array(exact.levels[0].vertices));
    scratchBase.setColors(new Float32Array(exact.levels[0].colors));
    scratchBase.setMaterials(new Float32Array(exact.levels[0].materials));
    scratchBase.setFaces(baseFaces);
    Mesh.OPTIMIZE = false;
    scratchBase.init();
    Mesh.OPTIMIZE = true;
    const scratch = new Multimesh(scratchBase);
    for (let i = 1; i < exact.levels.length; i++) scratch.addLevel();

    // 3. Each level's arrays, mirrored and in the new numbering.
    let perm: Uint32Array | null = null; // old index -> new index, the level below
    const levels: SavedLevel[] = exact.levels.map((level, k) => {
      const nbV = level.nbVertices;
      let map: Uint32Array;
      if (k === 0) {
        map = new Uint32Array(nbV);
        for (let i = 0; i < nbV; i++) map[i] = i;
      } else {
        const nbLow = exact.levels[k - 1].nbVertices;
        const oldKeys = subdivisionKeys(temp._meshes[k].getFaces(), temp._meshes[k].getNbFaces(), nbLow, perm!);
        const newKeys = subdivisionKeys(scratch._meshes[k].getFaces(), scratch._meshes[k].getNbFaces(), nbLow, null);
        const newByKey = new Map<string, number>();
        for (let i = nbLow; i < nbV; i++) newByKey.set(newKeys[i - nbLow], i);
        map = new Uint32Array(nbV);
        for (let i = 0; i < nbLow; i++) map[i] = perm![i];
        for (let i = nbLow; i < nbV; i++) {
          const to = newByKey.get(oldKeys[i - nbLow]);
          if (to === undefined) throw new Error(`sculpt restore: level ${k} vertex ${i} has no place in the reflected stack`);
          map[i] = to;
        }
      }
      perm = map;
      const permute = (src: Float32Array, mirror: boolean): Float32Array => {
        const out = new Float32Array(nbV * 3);
        for (let i = 0; i < nbV; i++) {
          const j = map[i] * 3;
          out[j] = mirror ? -src[i * 3] : src[i * 3];
          out[j + 1] = src[i * 3 + 1];
          out[j + 2] = src[i * 3 + 2];
        }
        return out;
      };
      return {
        nbVertices: nbV,
        vertices: permute(level.vertices, true),
        normals: level.normals ? permute(level.normals, true) : null,
        colors: permute(level.colors, false),
        materials: permute(level.materials, false),
        // Rebuilt by the walk back down (their frames changed with the rings).
        detailsXYZ: null,
        detailsRGB: null,
        detailsPBR: null,
      };
    });

    // 4. M' = M * S(x): the first column of M changes sign.
    const matrix = new Float32Array(exact.matrix);
    matrix[0] = -matrix[0];
    matrix[1] = -matrix[1];
    matrix[2] = -matrix[2];
    // 5. The poly groups are level 0's, and the rewound base keeps its
    // faces' order, so they go along as they are.
    return { ...saved, nbBaseFaces: exact.nbBaseFaces, baseFaces, levels, sel: top, matrix };
  }

  // --- primitives (ported from Scene.js + drawables/Primitives.js) --------

  /**
   * The default subject, as upstream addSphere builds it (a subdivided cube;
   * vertex positions and quad indices copied verbatim from
   * Primitives.createCubeArray, UVs dropped), then put on a sphere (below).
   * Bozzetto clamps lower than upstream: about 50k triangles (24,576 quads)
   * instead of ~200k, per the WS1 review defaults; ctrl+d subdivides further
   * on demand.
   */
  addSphere(): Multimesh {
    const mesh = new Multimesh(this.buildQuadCubeBase());
    if (!this.units) mesh.normalizeSize();
    this.subdivideClamp(mesh);
    this.roundToSphere(mesh);
    if (this.units) this.standOnFloor(mesh, PRIMITIVE_SIZES.sphere);
    this.meshNames.set(mesh, this.uniqueMeshName('Sphere'));
    this.addNewMesh(mesh);
    return mesh;
  }

  /**
   * Put every vertex of the subdivided cube at one distance from its centre.
   * A cube smoothed by Catmull-Clark is round only to the eye at rest: its
   * faces' centres pull in further than its corners, so the finest level ran
   * from radius 1 along the axes to 1.031 towards the corners, and the
   * outline swelled and sank eight times a turn. Each vertex keeps its
   * direction and its place in the order, so the quads and their flow are the
   * smoothed cube's; only the radius changes, to the one the axes had (the
   * object's size is what it was).
   *
   * Every kept level is rounded, not the finest alone: a level below is the
   * level above's first vertices (lowerAnalysis copies them down), so this is
   * what stepping down would arrive at, and the details a step down records
   * carry the finest level back up as it is here.
   */
  private roundToSphere(mesh: Multimesh): void {
    const top = mesh.getVertices();
    let radius = Infinity;
    for (let i = 0, n = mesh.getNbVertices() * 3; i < n; i += 3) {
      radius = Math.min(radius, Math.hypot(top[i], top[i + 1], top[i + 2]));
    }
    for (const level of mesh._meshes) {
      const v = level.getVertices();
      for (let i = 0, n = level.getNbVertices() * 3; i < n; i += 3) {
        const s = radius / Math.hypot(v[i], v[i + 1], v[i + 2]);
        v[i] *= s;
        v[i + 1] *= s;
        v[i + 2] *= s;
      }
    }
    // The level in hand: its normals, faces' boxes and octree from the new positions.
    mesh.updateGeometry();
    mesh.updateCenter();
    mesh.updateBuffers();
  }

  /** The 8-vertex quad cube both Sphere (smoothed) and Cube (linear) grow from. */
  private buildQuadCubeBase(): MeshStatic {
    const v = new Float32Array(24);
    v[1] = v[2] = v[4] = v[6] = v[7] = v[9] = v[10] = v[11] = v[14] = v[18] = v[21] = v[23] = -0.5;
    v[0] = v[3] = v[5] = v[8] = v[12] = v[13] = v[15] = v[16] = v[17] = v[19] = v[20] = v[22] = 0.5;

    const f = new Uint32Array(24);
    f[0] = f[8] = f[21] = 0;
    f[1] = f[11] = f[12] = 1;
    f[2] = f[15] = f[16] = 2;
    f[3] = f[19] = f[22] = 3;
    f[4] = f[9] = f[20] = 4;
    f[7] = f[10] = f[13] = 5;
    f[6] = f[14] = f[17] = 6;
    f[5] = f[18] = f[23] = 7;

    const base = new MeshStatic(null);
    base.setVertices(v);
    base.setFaces(f);
    base.init();
    return base;
  }

  /**
   * Ported from Scene.subdivideClamp with a ~50k-tri clamp; keeps 4 levels,
   * or every level with `keepAll` (an OBJ import: level 0 is the file's).
   */
  private subdivideClamp(mesh: Multimesh, linear = false, minFaces = 20000, keepAll = false): void {
    Subdivision.LINEAR = !!linear;
    while (mesh.getNbFaces() < minFaces) mesh.addLevel();
    if (!keepAll) mesh._meshes.splice(0, Math.min(mesh._meshes.length - 4, 4));
    mesh._sel = mesh._meshes.length - 1;
    Subdivision.LINEAR = false;
  }
}
