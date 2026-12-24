import {
  Box3,
  Color,
  DirectionalLight,
  Frustum,
  Group,
  HemisphereLight,
  type LightShadow,
  MathUtils,
  Matrix4,
  type Mesh,
  type Object3D,
  type PerspectiveCamera,
  type Plane,
  Quaternion,
  Scene,
  Sphere,
  type SkinnedMesh,
  SpotLight,
  Vector3,
  VSMShadowMap,
} from 'three';
import { float, min, reference, renderGroup, select, smoothstep, vec3, type vec4 } from 'three/tsl';
import { ShadowNode, type WebGPURenderer } from 'three/webgpu';
import { detectQuality, SHADOW_TIERS, type ShadowTier } from './quality';
import { hexColor } from './color';
import { saveRig as saveRigToLibrary, type SavedRig } from '../ui/rigLibrary';

export type LightId = 'key' | 'fill' | 'rim';

/** The rig's spot lights: up to two, Spot 1 and Spot 2. */
export type SpotId = 'spot1' | 'spot2';
/** Any light of the rig: what Stage's 1 to 5 pick and L moves. */
export type AnyLightId = LightId | SpotId;
export const SPOT_IDS: SpotId[] = ['spot1', 'spot2'];
export const SPOT_LABELS: Record<SpotId, string> = { spot1: 'Spot 1', spot2: 'Spot 2' };

/** A point in the scene in centimetres, from the subject's floor centre (x across, y up, z toward the front). */
export type Point3 = [number, number, number];

/** Where a light is, as the handles read and put it back. */
export type LightPose = { azimuth: number; elevation: number } | { position: Point3; aim: Point3 | null };

/**
 * A spot light. Position and aim are in centimetres from the subject's
 * floor centre; no aim means the subject's centre, wherever it grows to.
 * The cone angle is the half angle, in degrees.
 */
export interface SpotConfig {
  enabled: boolean;
  intensity: number;
  color: string;
  position: Point3;
  aim: Point3 | null;
  angle: number;
  penumbra: number;
  castShadow: boolean;
  softness: number;
}

/** The limits a spot's values are held to (the Lighting tab's sliders, and a rig file). */
export const SPOT_LIMITS = {
  angle: [5, 80],
  penumbra: [0, 1],
  intensity: [0, 5],
  softness: [0, 16],
  coordinate: [-100000, 100000],
} as const;

/** How often the fill and rim shadows redraw; see Lighting.scheduleShadows. */
export type ShadowSchedule = 'all' | 'hold' | 'stagger';

export interface DirLightConfig {
  enabled: boolean;
  intensity: number;
  color: string;
  /** Azimuth in degrees (around the vertical axis). */
  azimuth: number;
  /** Elevation in degrees (above the horizon). */
  elevation: number;
  castShadow: boolean;
  /** Shadow penumbra blur radius (VSM). Larger = softer. */
  softness?: number;
}

/** A spot over the one it replaces: each value only when it is what it says it is, and held to its limits. */
function mergeSpot(base: SpotConfig, saved: unknown): SpotConfig {
  if (!saved || typeof saved !== 'object') return base;
  const s = saved as Record<string, unknown>;
  const clampTo = (v: number, [lo, hi]: readonly [number, number]): number => Math.min(hi, Math.max(lo, v));
  const point = (v: unknown, fallback: Point3): Point3 => {
    if (!Array.isArray(v) || v.length !== 3 || !v.every(finite)) return fallback;
    return [clampTo(v[0], SPOT_LIMITS.coordinate), clampTo(v[1], SPOT_LIMITS.coordinate), clampTo(v[2], SPOT_LIMITS.coordinate)];
  };
  return {
    enabled: typeof s.enabled === 'boolean' ? s.enabled : base.enabled,
    intensity: finite(s.intensity) ? clampTo(s.intensity, SPOT_LIMITS.intensity) : base.intensity,
    color: hexColor(s.color, base.color),
    position: point(s.position, base.position),
    aim: s.aim === null ? null : s.aim === undefined ? base.aim : point(s.aim, base.aim ?? [0, 0, 0]),
    angle: finite(s.angle) ? clampTo(s.angle, SPOT_LIMITS.angle) : base.angle,
    penumbra: finite(s.penumbra) ? clampTo(s.penumbra, SPOT_LIMITS.penumbra) : base.penumbra,
    castShadow: typeof s.castShadow === 'boolean' ? s.castShadow : base.castShadow,
    softness: finite(s.softness) ? clampTo(s.softness, SPOT_LIMITS.softness) : base.softness,
  };
}

export interface AmbientConfig {
  intensity: number;
  sky: string;
  ground: string;
}

export interface LightingPreset {
  id: string;
  label: string;
  key: DirLightConfig;
  fill: DirLightConfig;
  rim: DirLightConfig;
  ambient: AmbientConfig;
}

export interface LightStateView {
  id: LightId;
  label: string;
  enabled: boolean;
  intensity: number;
  color: string;
  azimuth: number;
  elevation: number;
  castShadow: boolean;
  softness: number;
  /** Whether this light can cast a shadow at the current quality tier. */
  canShadow: boolean;
}

/** A spot light as the Lighting tab reads it. */
export interface SpotStateView extends SpotConfig {
  id: SpotId;
  label: string;
  /** The aim as it is now, in centimetres from the floor centre (the subject's centre when none was set). */
  aimNow: Point3;
  /** Whether the tier gives this spot a shadow map; when not, the Casts shadow row says so. */
  canShadow: boolean;
}

/**
 * The lighting record's version. 2: the rim's Casts shadow box is ticked by
 * default. A record without it was written while the box was unticked by
 * default, and applyState ticks it (see there).
 */
export const LIGHTING_STATE_VERSION = 2;

/** Persisted rig state (stored in a project's `data.lighting`). */
export interface LightingState {
  /** The record's version (LIGHTING_STATE_VERSION); none on records from before it. */
  v?: number;
  key: DirLightConfig;
  fill: DirLightConfig;
  rim: DirLightConfig;
  ambient: AmbientConfig;
  rigRotation: number;
  /** The spot lights, absent on a record from before there were any. */
  spots?: Partial<Record<SpotId, SpotConfig>>;
  /**
   * The rig lights (key/fill/rim) that were taken out of the scene. Absent on
   * a record from before directionals were deletable; an empty or missing list
   * means all three are present, as they always were.
   */
  removed?: LightId[];
  /**
   * Master shadow switch (shift+S, and the panel checkbox). Optional so
   * saves written before it existed still parse; without it a saved look
   * came back with shadows however the mode happened to default them.
   */
  shadowsMaster?: boolean;
  /**
   * Legacy shadow-filter selector. Kept only so older saves parse; the WebGPU
   * renderer uses VSM soft shadows exclusively, so any persisted value is ignored.
   */
  shadowMode?: 'vsm' | 'pcss';
}

const DEFAULT_SOFTNESS = 5;

/**
 * Degrees the key light turns per pixel of a hold-L drag (nudgeKey): half
 * a degree, so a drag across a tablet's screen is a turn and a half.
 */
export const KEY_DRAG_DEG_PER_PX = 0.5;

const LIGHT_LABELS: Record<LightId, string> = {
  key: 'Key',
  fill: 'Fill',
  rim: 'Rim / Back',
};

const ALL: LightId[] = ['key', 'fill', 'rim'];

const UP_AXIS = new Vector3(0, 1, 0);

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/**
 * A saved light over the one it replaces, field by field: each value only
 * when it is what it says it is, and only the fields a light has. Saved
 * lights come from files, manifests and looks, and were spread in whole:
 * a colour that was a CSS url() reached the panel's swatch, and a number
 * that was a string reached the renderer.
 */
function mergeLight(base: DirLightConfig, saved: unknown): DirLightConfig {
  if (!saved || typeof saved !== 'object') return base;
  const s = saved as Record<string, unknown>;
  const softness = finite(s.softness) ? Math.max(0, s.softness) : base.softness;
  return {
    enabled: typeof s.enabled === 'boolean' ? s.enabled : base.enabled,
    intensity: finite(s.intensity) ? Math.max(0, s.intensity) : base.intensity,
    color: hexColor(s.color, base.color),
    azimuth: finite(s.azimuth) ? s.azimuth : base.azimuth,
    elevation: finite(s.elevation) ? s.elevation : base.elevation,
    castShadow: typeof s.castShadow === 'boolean' ? s.castShadow : base.castShadow,
    ...(softness === undefined ? {} : { softness }),
  };
}

/** Default three-point rig and a raking-key preset for form study (§6). */
export const PRESETS: LightingPreset[] = [
  {
    id: 'three_point',
    label: 'Three-point',
    key: { enabled: true, intensity: 3.0, color: '#fff3e6', azimuth: 35, elevation: 38, castShadow: true, softness: 5 },
    fill: { enabled: true, intensity: 1.1, color: '#e6f0ff', azimuth: -55, elevation: 12, castShadow: true, softness: 9 },
    rim: { enabled: true, intensity: 2.4, color: '#ffffff', azimuth: 160, elevation: 50, castShadow: true, softness: 6 },
    ambient: { intensity: 0.35, sky: '#c4d4ff', ground: '#4a3b2f' },
  },
  {
    // What Sculpt opens with (one light, plan 7.5): the three-point key and
    // ambient with the fill and the rim off. Named so, the Preset select
    // does not claim a rig the scene is not lit by.
    id: 'key_only',
    label: 'Key only',
    key: { enabled: true, intensity: 3.0, color: '#fff3e6', azimuth: 35, elevation: 38, castShadow: true, softness: 5 },
    fill: { enabled: false, intensity: 1.1, color: '#e6f0ff', azimuth: -55, elevation: 12, castShadow: true, softness: 9 },
    rim: { enabled: false, intensity: 2.4, color: '#ffffff', azimuth: 160, elevation: 50, castShadow: true, softness: 6 },
    ambient: { intensity: 0.35, sky: '#c4d4ff', ground: '#4a3b2f' },
  },
  {
    id: 'raking_key',
    label: 'Raking key (form study)',
    key: { enabled: true, intensity: 4.2, color: '#ffffff', azimuth: 70, elevation: 8, castShadow: true, softness: 3 },
    fill: { enabled: false, intensity: 0.0, color: '#e6f0ff', azimuth: -55, elevation: 12, castShadow: false, softness: 6 },
    rim: { enabled: false, intensity: 0.0, color: '#ffffff', azimuth: 160, elevation: 50, castShadow: true, softness: 6 },
    ambient: { intensity: 0.12, sky: '#aab6c8', ground: '#3a342c' },
  },
  // The rest of the built-in rigs (the Lighting tab's Rig list). Each is the
  // lights and the ambient and nothing else, and reads on a clay bust: a
  // form light first, whatever else the person adds. Azimuth 0 is straight
  // in front, positive to the right; elevation 0 is the horizon.
  {
    // The painter's triangle: the key high and well to one side, a soft
    // low fill from the other so the shadow side keeps a little of the form.
    id: 'rembrandt',
    label: 'Rembrandt',
    key: { enabled: true, intensity: 3.4, color: '#fff1e0', azimuth: 45, elevation: 40, castShadow: true, softness: 4 },
    fill: { enabled: true, intensity: 0.4, color: '#e6f0ff', azimuth: -60, elevation: 10, castShadow: false, softness: 9 },
    rim: { enabled: false, intensity: 2.4, color: '#ffffff', azimuth: 160, elevation: 50, castShadow: true, softness: 6 },
    ambient: { intensity: 0.2, sky: '#c4d4ff', ground: '#4a3b2f' },
  },
  {
    // Straight on from above: a small shadow under the nose and chin, with a
    // low fill under the face standing in for a reflector.
    id: 'butterfly',
    label: 'Butterfly',
    key: { enabled: true, intensity: 3.2, color: '#fff3e6', azimuth: 0, elevation: 58, castShadow: true, softness: 6 },
    fill: { enabled: true, intensity: 0.6, color: '#e6f0ff', azimuth: 0, elevation: -15, castShadow: false, softness: 10 },
    rim: { enabled: false, intensity: 2.4, color: '#ffffff', azimuth: 160, elevation: 50, castShadow: true, softness: 6 },
    ambient: { intensity: 0.22, sky: '#c4d4ff', ground: '#4a3b2f' },
  },
  {
    // From the side at the horizon: one half lit, the other in the dark.
    id: 'split',
    label: 'Split',
    key: { enabled: true, intensity: 3.6, color: '#fff3e6', azimuth: 90, elevation: 4, castShadow: true, softness: 3 },
    fill: { enabled: false, intensity: 1.1, color: '#e6f0ff', azimuth: -55, elevation: 12, castShadow: false, softness: 9 },
    rim: { enabled: false, intensity: 2.4, color: '#ffffff', azimuth: 160, elevation: 50, castShadow: true, softness: 6 },
    ambient: { intensity: 0.1, sky: '#aab6c8', ground: '#3a342c' },
  },
  {
    // The edges: two lights from behind, a dim key to read the face by.
    id: 'rim',
    label: 'Rim',
    key: { enabled: true, intensity: 0.9, color: '#fff3e6', azimuth: 25, elevation: 25, castShadow: false, softness: 6 },
    fill: { enabled: true, intensity: 2.6, color: '#e6f0ff', azimuth: -145, elevation: 30, castShadow: false, softness: 6 },
    rim: { enabled: true, intensity: 3.4, color: '#ffffff', azimuth: 145, elevation: 30, castShadow: true, softness: 5 },
    ambient: { intensity: 0.14, sky: '#aab6c8', ground: '#3a342c' },
  },
  {
    id: 'top_light',
    label: 'Top light',
    key: { enabled: true, intensity: 3.6, color: '#fff6ea', azimuth: 0, elevation: 85, castShadow: true, softness: 5 },
    fill: { enabled: false, intensity: 1.1, color: '#e6f0ff', azimuth: -55, elevation: 12, castShadow: false, softness: 9 },
    rim: { enabled: false, intensity: 2.4, color: '#ffffff', azimuth: 160, elevation: 50, castShadow: true, softness: 6 },
    ambient: { intensity: 0.18, sky: '#c4d4ff', ground: '#4a3b2f' },
  },
  {
    // From below, the way a face is lit by a fire or a torch: strange on
    // purpose, and a hard check on a form.
    id: 'under_light',
    label: 'Under light',
    key: { enabled: true, intensity: 3.0, color: '#ffe2c4', azimuth: 10, elevation: -20, castShadow: true, softness: 6 },
    fill: { enabled: false, intensity: 1.1, color: '#e6f0ff', azimuth: -55, elevation: 12, castShadow: false, softness: 9 },
    rim: { enabled: false, intensity: 2.4, color: '#ffffff', azimuth: 160, elevation: 50, castShadow: true, softness: 6 },
    ambient: { intensity: 0.1, sky: '#aab6c8', ground: '#3a342c' },
  },
  {
    // Big and gentle: two broad lights close to the camera, little shadow.
    id: 'soft_front',
    label: 'Soft front',
    key: { enabled: true, intensity: 2.0, color: '#fff6ee', azimuth: 15, elevation: 20, castShadow: true, softness: 14 },
    fill: { enabled: true, intensity: 1.6, color: '#f0f4ff', azimuth: -30, elevation: 15, castShadow: false, softness: 14 },
    rim: { enabled: false, intensity: 2.4, color: '#ffffff', azimuth: 160, elevation: 50, castShadow: true, softness: 6 },
    ambient: { intensity: 0.55, sky: '#d6e0ff', ground: '#5a4a3c' },
  },
];

/**
 * A rig: the lights and the ambient and nothing else (no camera, no
 * background). The format is a list of lights, each with a type, so more
 * lights and other kinds can come later without a new format; today there
 * are the three directional lights, by id.
 */
export interface RigLight {
  type: 'directional';
  id: LightId;
  enabled: boolean;
  intensity: number;
  color: string;
  azimuth: number;
  elevation: number;
  castShadow: boolean;
  softness: number;
}

/** A spot light as a rig keeps it: a light of type 'spot', with the id of its place. */
export interface RigSpot extends SpotConfig {
  type: 'spot';
  id: SpotId;
}

export interface RigValues {
  lights: RigLight[];
  /** The spot lights, none in a rig from before there were any. */
  spots?: RigSpot[];
  ambient: AmbientConfig;
}

/** A built-in preset as the rig it is. */
export function presetRig(p: LightingPreset): RigValues {
  const light = (id: LightId, c: DirLightConfig): RigLight => ({
    type: 'directional',
    id,
    enabled: c.enabled,
    intensity: c.intensity,
    color: c.color,
    azimuth: c.azimuth,
    elevation: c.elevation,
    castShadow: c.castShadow,
    softness: c.softness ?? DEFAULT_SOFTNESS,
  });
  return { lights: [light('key', p.key), light('fill', p.fill), light('rim', p.rim)], ambient: { ...p.ambient } };
}

/**
 * Three-point lighting rig with soft (VSM) shadows (design doc §6).
 *
 * The three directional lights live in a group that can be rotated around the
 * subject. Each can be a configurable shadow caster with an adjustable penumbra
 * (softness); which lights cast — and at what map size — is bounded by the
 * device quality tier so the public viewer stays performant on mobile.
 */
export class Lighting {
  private readonly scene: Scene;
  private readonly rig = new Group();
  private readonly key = new DirectionalLight();
  private readonly fill = new DirectionalLight();
  private readonly rim = new DirectionalLight();
  private readonly hemi = new HemisphereLight();
  private readonly lights: Record<LightId, DirectionalLight>;

  private readonly tier: ShadowTier;
  private readonly sizes: Record<LightId, number>;

  private readonly config: Record<LightId, DirLightConfig>;
  /**
   * The rig lights taken out of the scene (owner: directionals are deletable
   * now, as spots always were). A removed light is off and hidden from the
   * panel; its config stays so undo and a preset bring it back as it was.
   */
  private readonly removedDirs = new Set<LightId>();
  private rigRotationDeg = 0;
  /**
   * Only the key casts by default (Armature mode, owner call): a preset
   * picked leaves the fill's and the rim's Casts shadow boxes unticked, and
   * a record from before version 2 keeps its rim's box as it was saved
   * rather than having it ticked (applyState). Off everywhere else.
   */
  keyOnlyShadows = false;
  /** Distance of lights from the subject centre; set by fitToBounds and setSubjectBounds. */
  private distance = 5;
  private subjectRadius = 1;

  constructor(
    scene: Scene,
    private readonly renderer: WebGPURenderer,
  ) {
    this.scene = scene;
    this.tier = SHADOW_TIERS[detectQuality()];
    this.sizes = { key: this.tier.key, fill: this.tier.fill, rim: this.tier.rim };
    // Soft, variance-based (VSM) shadows — the renderer's only shadow filter.
    this.renderer.shadowMap.type = VSMShadowMap;

    const preset = PRESETS[0];
    this.config = { key: { ...preset.key }, fill: { ...preset.fill }, rim: { ...preset.rim } };
    this.lights = { key: this.key, fill: this.fill, rim: this.rim };

    for (const id of ALL) {
      const light = this.lights[id];
      const size = this.sizes[id];
      if (size > 0) {
        light.shadow.mapSize.set(size, size);
        light.shadow.blurSamples = this.tier.blurSamples;
        light.shadow.bias = -0.0005;
        // A generous normal bias keeps the contact shadow tight to the base of
        // the subject (matches the dev-tools max that reads best); a share
        // of the subject's radius, set with each fit (applyBlur).
        light.shadow.normalBias = this.normalBiasShare * this.subjectRadius;
      }
      longShadows(light);
      this.rig.add(light, light.target);
    }
    scene.add(this.rig, this.hemi);

    this.applyPreset(preset.id);
  }

  // --- spot lights ------------------------------------------------------------
  // Up to two, added from the Lighting tab. Each is a three SpotLight in the
  // scene (not in the rig group, whose turn is about the origin: the Rotate rig
  // turn is applied about the subject's floor centre instead, and the view's
  // own turn, which the other lights ride, is not applied), made when the
  // spot is added and taken out, shadow and all, when it is removed. The
  // shadow goes through the same tier, softness, bias and blur samples as
  // the directional lights', with the map redrawn only when something it
  // sees changed (updateSpotShadows).

  private readonly spotConf: Record<SpotId, SpotConfig | null> = { spot1: null, spot2: null };
  private readonly spotLights: Record<SpotId, SpotLight | null> = { spot1: null, spot2: null };
  /** What each spot's map was last drawn for; null before its first draw. */
  private readonly spotDrawn: Record<SpotId, string | null> = { spot1: null, spot2: null };
  private readonly spotFloor = new Vector3();
  private readonly spotQuat = new Quaternion();
  private readonly hashF = new Float32Array(1);
  private readonly hashI = new Int32Array(this.hashF.buffer);

  /** The subject's floor centre in the world: where spot positions and aims are measured from. */
  private floorCentre(out: Vector3): Vector3 {
    out.copy(this.aimCenter);
    out.y = this.subjectBox.isEmpty() ? 0 : this.subjectBox.min.y;
    return out;
  }

  /** The subject's height (its bounds), or its radius's double before there are any. */
  private subjectHeight(): number {
    return this.subjectBox.isEmpty() ? this.subjectRadius * 2 : Math.max(this.subjectBox.max.y - this.subjectBox.min.y, 1e-3);
  }

  /** Where a spot with no aim of its own looks: the subject's centre, in centimetres from its floor centre. */
  subjectCentre(): Point3 {
    return this.spotCentre();
  }

  /** How many spots there are. */
  spotCount(): number {
    return SPOT_IDS.filter((id) => this.spotConf[id]).length;
  }

  canAddSpot(): boolean {
    return this.spotCount() < SPOT_IDS.length;
  }

  /** A new spot's values: above and in front of the subject at twice its height away, aimed at its centre; a second one a sixth of the way round. */
  private newSpot(index: number): SpotConfig {
    const d = 2 * this.subjectHeight();
    const el = MathUtils.degToRad(45);
    const az = MathUtils.degToRad(index === 0 ? 0 : 60);
    const centre = this.spotCentre();
    const position: Point3 = [d * Math.cos(el) * Math.sin(az), centre[1] + d * Math.sin(el), d * Math.cos(el) * Math.cos(az)];
    return { enabled: true, intensity: 3, color: '#fff3e6', position, aim: null, angle: 30, penumbra: 0.3, castShadow: true, softness: DEFAULT_SOFTNESS };
  }

  /**
   * Where an add or a remove of a spot is put as one step of an undo history, when a page has one (Sculpt's).
   * The steps put the spot back or take it out and then call onSpotsChange.
   */
  history: ((undo: () => void, redo: () => void) => void) | null = null;
  /** The list of spots changed under an undo or a redo: the panels read it again. */
  onSpotsChange: (() => void) | null = null;

  private putSpot(id: SpotId, conf: SpotConfig | null): void {
    this.spotConf[id] = conf ? { ...conf, position: [...conf.position], aim: conf.aim ? [...conf.aim] : null } : null;
    this.refresh();
    this.onSpotsChange?.();
  }

  /** Add a spot in the first free place; null when there are two already. */
  addSpot(): SpotId | null {
    const id = SPOT_IDS.find((i) => !this.spotConf[i]);
    if (!id) return null;
    const made = this.newSpot(SPOT_IDS.indexOf(id));
    this.spotConf[id] = made;
    this.refresh();
    // Redo brings back the spot as it stood when it was undone, edits and all.
    let last = made;
    this.history?.(
      () => {
        last = this.spotConf[id] ?? last;
        this.putSpot(id, null);
      },
      () => this.putSpot(id, last),
    );
    return id;
  }

  /** Take a spot out: its light and its shadow go with it, and no pass is drawn for it again. */
  removeSpot(id: SpotId): void {
    const was = this.spotConf[id];
    if (!was) return;
    this.spotConf[id] = null;
    this.refresh();
    this.history?.(
      () => this.putSpot(id, was),
      () => this.putSpot(id, null),
    );
  }

  /**
   * Take a rig light (key/fill/rim) out of the scene, as a spot is taken out:
   * its light goes off and the panel drops it. Its config stays, so undo and a
   * preset bring it back as it was. The pick moves off it (the caller settles).
   */
  removeDirectional(id: LightId): void {
    if (this.removedDirs.has(id)) return;
    const wasEnabled = this.config[id].enabled;
    this.removedDirs.add(id);
    this.config[id].enabled = false;
    this.refresh();
    this.onSpotsChange?.();
    this.history?.(
      () => {
        this.removedDirs.delete(id);
        this.config[id].enabled = wasEnabled;
        this.refresh();
        this.onSpotsChange?.();
      },
      () => {
        this.removedDirs.add(id);
        this.config[id].enabled = false;
        this.refresh();
        this.onSpotsChange?.();
      },
    );
  }

  /** Whether a rig light has been taken out of the scene. */
  isRemoved(id: LightId): boolean {
    return this.removedDirs.has(id);
  }

  /** The spots a rig or a record names, each held to its limits; any it does not name are taken out. Call refresh after. */
  private setSpots(list: ReadonlyArray<Partial<SpotConfig> & { id: SpotId }> | undefined): void {
    for (const id of SPOT_IDS) {
      const saved = list?.find((sp) => sp.id === id);
      this.spotConf[id] = saved ? mergeSpot(this.newSpot(SPOT_IDS.indexOf(id)), saved) : null;
    }
  }

  hasSpot(id: SpotId): boolean {
    return !!this.spotConf[id];
  }

  /** Change a spot's values (each held to its limits); the rest stay. */
  setSpot(id: SpotId, patch: Partial<SpotConfig>): void {
    const c = this.spotConf[id];
    if (!c) return;
    this.spotConf[id] = mergeSpot(c, patch);
    this.refresh();
  }

  spotState(): SpotStateView[] {
    const out: SpotStateView[] = [];
    for (const id of SPOT_IDS) {
      const c = this.spotConf[id];
      if (!c) continue;
      out.push({ ...c, position: [...c.position], aim: c.aim ? [...c.aim] : null, id, label: SPOT_LABELS[id], aimNow: c.aim ? [...c.aim] : this.spotCentre(), canShadow: this.tier.spot > 0 });
    }
    return out;
  }

  /** Where a spot is and what it aims at (world, the rig's turn included), and its half angle in radians: what the drawn lamp is made from. */
  spotPlacement(id: SpotId, pos: Vector3, aim: Vector3): { angle: number; enabled: boolean } | null {
    const c = this.spotConf[id];
    const light = this.spotLights[id];
    if (!c || !light) return null;
    pos.copy(light.position);
    aim.copy(light.target.position);
    return { angle: light.angle, enabled: c.enabled };
  }

  /** The subject's floor centre in the world, for the tests to turn a world point into a spot's own. */
  subjectFloorForTests(): Vector3 {
    return this.floorCentre(new Vector3());
  }

  /** Swing a spot around its aim at its distance, and raise or lower it, by degrees: hold-L in Stage. The aim stays. */
  private nudgeSpot(id: SpotId, deltaAzimuth: number, deltaElevation: number): void {
    const c = this.spotConf[id];
    if (!c) return;
    const aim = c.aim ?? this.spotCentre();
    const x = c.position[0] - aim[0];
    const y = c.position[1] - aim[1];
    const z = c.position[2] - aim[2];
    const r = Math.hypot(x, y, z);
    if (r < 1e-6) return;
    const az = MathUtils.radToDeg(Math.atan2(x, z)) + deltaAzimuth;
    const el = Math.max(-20, Math.min(90, MathUtils.radToDeg(Math.asin(y / r)) + deltaElevation));
    const a = MathUtils.degToRad(az);
    const e = MathUtils.degToRad(el);
    this.spotConf[id] = { ...c, position: [aim[0] + r * Math.cos(e) * Math.sin(a), aim[1] + r * Math.sin(e), aim[2] + r * Math.cos(e) * Math.cos(a)] };
    this.refresh();
  }

  /** The subject's centre, in centimetres from its floor centre. */
  private spotCentre(): Point3 {
    return [0, this.aimCenter.y - (this.subjectBox.isEmpty() ? 0 : this.subjectBox.min.y), 0];
  }

  /** Make the lights for the spots there are, take out those that are gone, and set each from its values. */
  private placeSpots(): void {
    const fc = this.floorCentre(this.spotFloor);
    for (const id of SPOT_IDS) {
      const c = this.spotConf[id];
      let light = this.spotLights[id];
      if (!c) {
        if (light) {
          this.scene.remove(light, light.target);
          light.dispose();
          this.spotLights[id] = null;
          this.spotDrawn[id] = null;
        }
        continue;
      }
      if (!light) {
        light = new SpotLight();
        light.decay = 0;
        light.distance = 0;
        light.shadow.autoUpdate = false;
        longShadows(light);
        this.scene.add(light, light.target);
        this.spotLights[id] = light;
        this.spotDrawn[id] = null;
      }
      // The rig slider's turn, about the subject: the view's own turn (Sculpt's and Stage's lights ride the view) is not, so a spot stays where it is as the view turns.
      const q = this.spotQuat.setFromAxisAngle(UP_AXIS, MathUtils.degToRad(this.rigRotationDeg));
      light.position.set(c.position[0], c.position[1], c.position[2]).applyQuaternion(q).add(fc);
      const aim = c.aim ?? this.spotCentre();
      light.target.position.set(aim[0], aim[1], aim[2]).applyQuaternion(q).add(fc);
      light.target.updateMatrixWorld();
      light.updateMatrixWorld();
      light.intensity = c.intensity;
      light.color = new Color(c.color);
      light.angle = MathUtils.degToRad(c.angle);
      light.penumbra = c.penumbra;
      light.visible = c.enabled;
      const wants = this.tier.spot > 0 && c.castShadow && c.enabled && this.shadowsMaster;
      if (light.castShadow !== wants) {
        light.castShadow = wants;
        this.spotDrawn[id] = null;
      }
      if (wants) this.fitSpotShadow(light, c);
    }
  }

  /** A spot's shadow camera, map, blur and bias, as the directional lights' are set (applyBlur), for its cone and distance. */
  private fitSpotShadow(light: SpotLight, c: SpotConfig): void {
    const shadow = light.shadow;
    const size = Math.max(1, Math.round(Math.min(this.tier.spot, this.maxMap()) * this.mapScale));
    if (shadow.mapSize.x !== size) shadow.mapSize.set(size, size);
    const reach = Math.max(light.position.distanceTo(light.target.position), 1e-3);
    const r = this.subjectRadius;
    shadow.camera.near = Math.max(reach - 2.5 * r, reach * 0.05);
    shadow.camera.far = reach + 4 * r;
    // Three's own update sees the cone's angle change and not these, so a spot moved kept the depths of where it stood.
    shadow.camera.updateProjectionMatrix();
    shadow.focus = 1;
    const ref = this.softnessRef();
    const width = 2 * reach * Math.tan(light.angle);
    shadow.radius = width > 0 ? (c.softness * this.mapScale * ref) / width : c.softness;
    shadow.blurSamples = this.blurSamplesFor(shadow.radius);
    const range = shadow.camera.far - shadow.camera.near;
    shadow.bias = range > 0 ? (this.userBias * ref) / range : this.userBias;
    shadow.normalBias = this.normalBiasShare * r;
    // Behind the whole subject as the spot sees it, and as near the map's end as that leaves.
    let back = 0;
    const along = this.p1.subVectors(light.target.position, light.position).divideScalar(reach);
    for (let i = 0; i < 8; i++) back = Math.max(back, corner(this.subjectBox, i, this.p0).sub(light.position).dot(along));
    const { near, far } = shadow.camera;
    const depth = Math.max(near, Math.min(far, Math.max(back, near + RECEIVER_DEPTH * range)));
    (shadow as LightShadow as LongShadow).receiverDepth = (far * (depth - near)) / (depth * range);
  }

  private mix(h: number, x: number): number {
    this.hashF[0] = x;
    return Math.imul(h ^ this.hashI[0], 16777619) >>> 0;
  }

  /** What the shadow casters in view amount to: their geometry's versions and ranges, their matrices, which are shown. Not the camera. */
  private castersHash(): number {
    let h = 2166136261;
    this.scene.updateMatrixWorld();
    this.scene.traverseVisible((o: Object3D) => {
      const m = o as Mesh;
      if (!m.isMesh || !m.castShadow) return;
      const g = m.geometry;
      h = this.mix(h, m.id);
      h = this.mix(h, g.id);
      const pos = g.attributes.position;
      if (pos) {
        h = this.mix(h, (pos as { version?: number }).version ?? 0);
        h = this.mix(h, pos.count);
      }
      if (g.index) {
        h = this.mix(h, g.index.version);
        h = this.mix(h, g.index.count);
      }
      h = this.mix(h, g.drawRange.start);
      h = this.mix(h, g.drawRange.count);
      const e = m.matrixWorld.elements;
      for (let i = 0; i < 16; i++) h = this.mix(h, e[i]);
      const skeleton = (m as SkinnedMesh).skeleton;
      if (skeleton) {
        for (const bone of skeleton.bones) {
          const b = bone.matrixWorld.elements;
          for (let i = 0; i < 16; i++) h = this.mix(h, b[i]);
        }
      }
    });
    return h;
  }

  /**
   * Once per render: put the spots where the Rotate rig turn and the subject now
   * have them, and draw each spot's shadow map only when what it sees has
   * changed, as a fill's and a rim's are held (scheduleShadows): the model's
   * geometry or matrix, the spot's own place, aim, cone or softness, the
   * subject's visibility. The camera is not part of it, so a turntable of
   * the view draws no spot shadow. `reduced` (a stroke or a move under Fast
   * frames) lets a changed map wait for every other frame; it is drawn
   * when it comes. A map is drawn through its own needsUpdate flag, which
   * builds and allocates nothing.
   */
  updateSpotShadows(frame: number, reduced: boolean): void {
    if (this.spotCount() === 0 && !this.spotLights.spot1 && !this.spotLights.spot2) return;
    this.placeSpots();
    let casters: number | null = null;
    for (let i = 0; i < SPOT_IDS.length; i++) {
      const id = SPOT_IDS[i];
      const light = this.spotLights[id];
      if (!light || !light.castShadow) continue;
      casters ??= this.castersHash();
      const sh = light.shadow;
      const parts = [
        light.position.x, light.position.y, light.position.z, light.target.position.x, light.target.position.y, light.target.position.z,
        light.angle, sh.mapSize.x, sh.radius, sh.blurSamples, sh.bias, sh.normalBias, sh.camera.near, sh.camera.far, casters,
      ];
      const sig = parts.join(',');
      if (sig === this.spotDrawn[id]) continue;
      if (reduced && frame % 2 !== i) continue;
      sh.needsUpdate = true;
      this.spotDrawn[id] = sig;
    }
  }

  /** Which of the rig's lights a shadow camera is the camera of, for counting the passes drawn. */
  shadowIdOf(camera: object): AnyLightId | undefined {
    for (const id of ALL) if (this.lights[id].shadow.camera === camera) return id;
    for (const id of SPOT_IDS) if (this.spotLights[id]?.shadow.camera === camera) return id;
    return undefined;
  }

  presets(): { id: string; label: string }[] {
    return PRESETS.map((p) => ({ id: p.id, label: p.label }));
  }

  /**
   * The preset the lights are set to now, or null when they match none (a
   * slider moved, a light switched). Compared on what lights the scene:
   * each light's switch, intensity, colour and angles, and the ambient.
   * Shadow settings are the person's own and do not count.
   */
  activePreset(): string | null {
    for (const p of PRESETS) if (this.matchesRig(presetRig(p))) return p.id;
    return null;
  }

  /** Save the current lights under a name; the Lighting tab's browse lists them under Mine. */
  saveRig(name: string): SavedRig | null {
    return saveRigToLibrary(name, this.rigValues());
  }

  /** Whether the lights are this rig now (the same comparison activePreset makes). */
  matchesRig(rig: RigValues): boolean {
    const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-3;
    const same = (a: DirLightConfig, b: RigLight | undefined): boolean =>
      !!b &&
      a.enabled === b.enabled &&
      (!a.enabled ||
        (near(a.intensity, b.intensity) &&
          a.color.toLowerCase() === b.color.toLowerCase() &&
          near(a.azimuth, b.azimuth) &&
          near(a.elevation, b.elevation)));
    const of = (id: LightId): RigLight | undefined => rig.lights.find((l) => l.id === id);
    if (!same(this.config.key, of('key')) || !same(this.config.fill, of('fill')) || !same(this.config.rim, of('rim'))) return false;
    for (const id of SPOT_IDS) {
      const mine = this.spotConf[id];
      const theirs = rig.spots?.find((sp) => sp.id === id);
      if (!mine || !theirs) {
        if (mine || theirs) return false;
        continue;
      }
      const pt = (a: Point3, b: Point3): boolean => near(a[0], b[0]) && near(a[1], b[1]) && near(a[2], b[2]);
      if (mine.enabled !== theirs.enabled) return false;
      if (!mine.enabled) continue;
      const aimed = mine.aim && theirs.aim ? pt(mine.aim, theirs.aim) : mine.aim === theirs.aim;
      if (!near(mine.intensity, theirs.intensity) || mine.color.toLowerCase() !== theirs.color.toLowerCase() || !pt(mine.position, theirs.position) || !aimed || !near(mine.angle, theirs.angle) || !near(mine.penumbra, theirs.penumbra)) return false;
    }
    const hemi = this.hemi;
    return (
      near(hemi.intensity, rig.ambient.intensity) &&
      `#${hemi.color.getHexString()}` === rig.ambient.sky.toLowerCase() &&
      `#${hemi.groundColor.getHexString()}` === rig.ambient.ground.toLowerCase()
    );
  }

  /** The lights as a rig, to keep under a name. */
  rigValues(): RigValues {
    const light = (id: LightId): RigLight => {
      const c = this.config[id];
      return {
        type: 'directional',
        id,
        enabled: c.enabled,
        intensity: c.intensity,
        color: c.color,
        azimuth: c.azimuth,
        elevation: c.elevation,
        castShadow: c.castShadow,
        softness: c.softness ?? DEFAULT_SOFTNESS,
      };
    };
    const spots: RigSpot[] = [];
    for (const id of SPOT_IDS) {
      const c = this.spotConf[id];
      if (c) spots.push({ ...c, position: [...c.position], aim: c.aim ? [...c.aim] : null, type: 'spot', id });
    }
    return {
      lights: ALL.map(light),
      ...(spots.length ? { spots } : {}),
      ambient: {
        intensity: this.hemi.intensity,
        sky: `#${this.hemi.color.getHexString()}`,
        ground: `#${this.hemi.groundColor.getHexString()}`,
      },
    };
  }

  /** Set the lights to a rig, as a preset does. Lights the rig does not name keep what they are. */
  applyRig(rig: RigValues): void {
    for (const l of rig.lights) {
      if (!ALL.includes(l.id)) continue;
      this.config[l.id] = { enabled: l.enabled, intensity: l.intensity, color: l.color, azimuth: l.azimuth, elevation: l.elevation, castShadow: l.castShadow, softness: l.softness };
    }
    if (this.keyOnlyShadows) this.config.fill.castShadow = this.config.rim.castShadow = false;
    this.setSpots(rig.spots);
    this.hemi.intensity = rig.ambient.intensity;
    this.hemi.color = new Color(rig.ambient.sky);
    this.hemi.groundColor = new Color(rig.ambient.ground);
    this.refresh();
  }

  applyPreset(id: string): void {
    const preset = PRESETS.find((p) => p.id === id) ?? PRESETS[0];
    this.removedDirs.clear();
    this.config.key = { ...preset.key };
    this.config.fill = { ...preset.fill };
    this.config.rim = { ...preset.rim };
    if (this.keyOnlyShadows) this.config.fill.castShadow = this.config.rim.castShadow = false;
    this.setSpots(undefined);
    this.hemi.intensity = preset.ambient.intensity;
    this.hemi.color = new Color(preset.ambient.sky);
    this.hemi.groundColor = new Color(preset.ambient.ground);
    this.refresh();
  }

  setEnabled(id: LightId, enabled: boolean): void {
    this.config[id].enabled = enabled;
    this.refresh();
  }

  setIntensity(id: LightId, intensity: number): void {
    this.config[id].intensity = intensity;
    this.refresh();
  }

  setColor(id: LightId, hex: string): void {
    this.config[id].color = hexColor(hex, this.config[id].color);
    this.refresh();
  }

  setAngles(id: LightId, azimuth: number, elevation: number): void {
    this.config[id].azimuth = azimuth;
    this.config[id].elevation = elevation;
    this.refresh();
  }

  /**
   * Turn the key light by degrees, as a hold-L drag does in sculpt and
   * Armature mode: sideways swings it around the subject, wrapping round,
   * and up and down raises and lowers it between a little below the
   * horizon and straight overhead. Past overhead, azimuth would stop
   * meaning anything and the light would appear to stick.
   */
  nudgeKey(deltaAzimuth: number, deltaElevation: number): void {
    this.nudge('key', deltaAzimuth, deltaElevation);
  }

  /** nudgeKey for any light (Stage's hold-L moves the one picked with 1, 2 and 3). */
  nudge(id: AnyLightId, deltaAzimuth: number, deltaElevation: number): void {
    if (id === 'spot1' || id === 'spot2') {
      this.nudgeSpot(id, deltaAzimuth, deltaElevation);
      return;
    }
    const light = this.config[id];
    let az = (light.azimuth + deltaAzimuth) % 360;
    if (az > 180) az -= 360;
    if (az < -180) az += 360;
    const el = Math.max(-20, Math.min(90, light.elevation + deltaElevation));
    this.setAngles(id, az, el);
  }

  /** A light's place as the handles move it: a directional light's angles, or a spot's position and aim, for one undo step. */
  lightPose(id: AnyLightId): LightPose | null {
    if (id === 'spot1' || id === 'spot2') {
      const c = this.spotConf[id];
      return c ? { position: [...c.position], aim: c.aim ? [...c.aim] : null } : null;
    }
    return { azimuth: this.config[id].azimuth, elevation: this.config[id].elevation };
  }

  setLightPose(id: AnyLightId, pose: LightPose): void {
    if ('position' in pose) {
      if (id === 'spot1' || id === 'spot2') this.setSpot(id, { position: [...pose.position], aim: pose.aim ? [...pose.aim] : null });
      return;
    }
    if (id !== 'spot1' && id !== 'spot2') this.setAngles(id, pose.azimuth, pose.elevation);
  }

  private readonly worldScratch = new Vector3();
  private readonly turnScratch = new Quaternion();

  /**
   * Turn a directional light to come from a direction in the world (from the
   * subject toward the light, the rig's turn included): what dragging its
   * marker does. The elevation is held where hold-L holds it.
   */
  aimLightFromWorld(id: LightId, worldDir: Vector3): void {
    this.rig.updateMatrixWorld(true);
    const local = this.worldScratch.copy(worldDir).normalize().applyQuaternion(this.turnScratch.copy(this.rig.quaternion).invert());
    const az = MathUtils.radToDeg(Math.atan2(local.x, local.z));
    const el = Math.max(-20, Math.min(90, MathUtils.radToDeg(Math.asin(Math.max(-1, Math.min(1, local.y))))));
    this.setAngles(id, az, el);
  }

  /** Put a spot's lamp and/or its aim at world points (the rig slider's turn undone, measured from the floor centre). */
  placeSpotFromWorld(id: SpotId, position: Vector3 | null, aim: Vector3 | null): void {
    if (!this.spotConf[id]) return;
    const fc = this.floorCentre(this.spotFloor);
    const q = this.turnScratch.setFromAxisAngle(UP_AXIS, -MathUtils.degToRad(this.rigRotationDeg));
    const local = (w: Vector3): Point3 => {
      const v = this.worldScratch.copy(w).sub(fc).applyQuaternion(q);
      return [v.x, v.y, v.z];
    };
    this.setSpot(id, { ...(position ? { position: local(position) } : {}), ...(aim ? { aim: local(aim) } : {}) });
  }

  private readonly markScratch = new Vector3();

  /**
   * Where a light comes from, as a unit vector from the subject toward it in
   * the world (the rig's turn with the view included), and the subject's
   * centre and radius: what Stage's light markers are drawn from.
   */
  directionOf(id: LightId, out: Vector3): Vector3 {
    this.rig.updateMatrixWorld(true);
    const light = this.lights[id];
    return out.setFromMatrixPosition(light.matrixWorld).sub(this.markScratch.setFromMatrixPosition(light.target.matrixWorld)).normalize();
  }

  /** The subject's centre into `center`; returns half its longest side (its bounding sphere is a box's corner away, too far to hang a marker on). */
  subjectSphere(center: Vector3): number {
    center.copy(this.aimCenter);
    if (this.subjectBox.isEmpty()) return this.subjectRadius;
    this.subjectBox.getSize(this.markScratch);
    return Math.max(this.markScratch.x, this.markScratch.y, this.markScratch.z) / 2;
  }

  setShadow(id: LightId, castShadow: boolean): void {
    this.config[id].castShadow = castShadow;
    this.refresh();
  }

  /**
   * Master shadow switch (panel checkbox + sculpt shift+s): off suppresses
   * every light's shadow without touching the per-light config, so turning
   * it back on restores the configured rig. Saved with the look (serialize
   * / applyState carry it), so a session comes back the way it was left.
   */
  setShadowsMaster(on: boolean): void {
    this.shadowsMaster = on;
    this.refresh();
  }

  getShadowsMaster(): boolean {
    return this.shadowsMaster;
  }

  setSoftness(id: LightId, softness: number): void {
    this.config[id].softness = softness;
    this.refresh();
  }

  /**
   * How often the fill and rim shadows are redrawn (Viewer.updateFrameMode).
   * 'all', every frame, is how a still frame is drawn. 'hold' keeps the
   * maps as they are, for a stroke: the camera and the lights stand still,
   * and the fill and rim are soft enough that the stroked area catching up
   * on release does not show. 'stagger' redraws each one every third frame
   * on a frame of its own, so no frame pays for both, for a moving view or
   * figure (in Sculpt the lights turn with the camera). The key light always
   * redraws: its shadow is the one that reads the form.
   *
   * Through each shadow's own autoUpdate/needsUpdate, which r184's shadow
   * node honours; castShadow is never touched, because flipping it rebuilds
   * the shadow targets (see Viewer.updateStage).
   */
  scheduleShadows(mode: ShadowSchedule, frame: number): void {
    this.key.shadow.autoUpdate = true;
    const secondary = [this.fill, this.rim];
    for (let i = 0; i < secondary.length; i++) {
      const shadow = secondary[i].shadow;
      // Adaptive quality's economy: still frames redraw the fill and rim
      // every other frame, one each, rather than both every frame.
      const every = mode === 'all' && this.economy ? 2 : mode === 'stagger' ? 3 : 1;
      shadow.autoUpdate = every === 1 && mode === 'all';
      if (every > 1 && frame % every === i) shadow.needsUpdate = true;
    }
  }

  /** Fired after anything that changes the picture: a still frame starts smoothing over. */
  onChange: (() => void) | null = null;
  /** Adaptive quality's shadow economy: fewer blur samples, fill and rim every other frame. */
  private economy = false;
  /** Adaptive quality's map scale: shadow maps as a share of the tier's size. */
  private mapScale = 1;

  /**
   * Cheaper shadows for adaptive quality (adaptive.ts): with `economy`, half
   * the blur samples (blurSamplesFor); with `mapScale` below 1, smaller maps whose blur
   * radius shrinks with them, so the shadows stay as soft in the scene.
   * Uniforms and map sizes only: no shader is rebuilt, and a resized map
   * is reallocated at its next draw.
   */
  setShadowQuality(economy: boolean, mapScale: number): void {
    if (economy === this.economy && mapScale === this.mapScale) return;
    this.economy = economy;
    this.mapScale = mapScale;
    for (const id of ALL) {
      this.sizeMap(id);
    }
    this.refresh();
  }

  /** Set a light's map to its size now: the tier's, times adaptive quality's share. */
  private sizeMap(id: LightId): void {
    const base = this.sizes[id];
    if (base === 0) return;
    const size = Math.max(1, Math.round(Math.min(base, this.maxMap()) * this.mapScale));
    this.lights[id].shadow.mapSize.set(size, size);
  }

  /** The largest map the device allocates; a bigger one is not asked for (the tier's own size stays). */
  private maxMapCache = 0;
  private maxMap(): number {
    if (this.maxMapCache) return this.maxMapCache;
    let max = 2048;
    try {
      const b = this.renderer.backend as { device?: { limits?: { maxTextureDimension2D?: number } }; gl?: WebGL2RenderingContext };
      const lim = b.device?.limits?.maxTextureDimension2D ?? (b.gl ? (b.gl.getParameter(b.gl.MAX_TEXTURE_SIZE) as number) : undefined);
      if (typeof lim === 'number' && lim > 0) max = lim;
    } catch {
      /* keep the tier's own sizes */
    }
    this.maxMapCache = Math.max(max, Math.max(...ALL.map((id) => this.sizes[id])));
    return this.maxMapCache;
  }

  /** Which light each shadow camera belongs to, for counting shadow passes. */
  shadowCameras(): Array<[object, LightId]> {
    return ALL.map((id) => [this.lights[id].shadow.camera, id]);
  }

  /** Whether a light casts a shadow right now (it is on, configured to, and the tier allows it). */
  casts(id: LightId): boolean {
    return this.lights[id].castShadow;
  }

  /** Developer: shadow depth bias / normal bias across all casters. */
  setBias(bias: number): void {
    this.userBias = bias;
    for (const id of ALL) this.applyBlur(id);
    this.onChange?.();
  }

  /** In world units, as the subject now is; kept as its share of the subject, so it scales with the next one. */
  setNormalBias(normalBias: number): void {
    this.normalBiasShare = normalBias / this.subjectRadius;
    for (const id of ALL) this.lights[id].shadow.normalBias = normalBias;
    this.onChange?.();
  }

  getBias(): number {
    return this.userBias;
  }

  getNormalBias(): number {
    return this.key.shadow.normalBias;
  }

  /** Rotate the whole rig around the subject (degrees). */
  setRigRotation(deg: number): void {
    this.rigRotationDeg = deg;
    this.onChange?.();
    if (this.followQuat) {
      this.applyRigFollow();
      return;
    }
    this.rig.rotation.y = MathUtils.degToRad(deg);
  }

  private followQuat: Quaternion | null = null;
  private readonly followScratch = new Quaternion();

  /**
   * Sculpt-mode view follow: the whole rig rides a camera-derived delta
   * rotation (so the light stays put relative to the VIEWER, like turning
   * the model in your hand), composed with the user's L-drag rig rotation.
   * Pass null to restore the plain world-fixed Y rotation.
   */
  setRigFollow(q: Quaternion | null): void {
    this.onChange?.();
    this.followQuat = q ? (this.followQuat ?? new Quaternion()).copy(q) : null;
    if (this.followQuat) this.applyRigFollow();
    else this.rig.rotation.set(0, MathUtils.degToRad(this.rigRotationDeg), 0);
  }

  private applyRigFollow(): void {
    if (!this.followQuat) return;
    this.followScratch.setFromAxisAngle(UP_AXIS, MathUtils.degToRad(this.rigRotationDeg));
    this.rig.quaternion.copy(this.followQuat).multiply(this.followScratch);
  }

  getRigRotation(): number {
    return this.rigRotationDeg;
  }

  state(): LightStateView[] {
    return ALL.filter((id) => !this.removedDirs.has(id)).map((id) => ({
      id,
      label: LIGHT_LABELS[id],
      enabled: this.config[id].enabled,
      intensity: this.config[id].intensity,
      color: this.config[id].color,
      azimuth: this.config[id].azimuth,
      elevation: this.config[id].elevation,
      castShadow: this.config[id].castShadow,
      softness: this.config[id].softness ?? DEFAULT_SOFTNESS,
      canShadow: this.sizes[id] > 0,
    }));
  }

  /** Full rig state for persistence into a project's `data.lighting`. */
  serialize(): LightingState {
    return {
      v: LIGHTING_STATE_VERSION,
      key: { ...this.config.key },
      fill: { ...this.config.fill },
      rim: { ...this.config.rim },
      ambient: {
        intensity: this.hemi.intensity,
        sky: `#${this.hemi.color.getHexString()}`,
        ground: `#${this.hemi.groundColor.getHexString()}`,
      },
      rigRotation: this.rigRotationDeg,
      ...(this.spotCount() ? { spots: Object.fromEntries(SPOT_IDS.filter((id) => this.spotConf[id]).map((id) => [id, { ...this.spotConf[id]! }])) } : {}),
      ...(this.removedDirs.size ? { removed: [...this.removedDirs] } : {}),
      shadowsMaster: this.shadowsMaster,
    };
  }

  /** Apply a persisted rig state, defensively (data may be partial or old). */
  applyState(state: Partial<LightingState>): void {
    this.removedDirs.clear();
    if (Array.isArray(state.removed)) for (const id of state.removed) if (id === 'key' || id === 'fill' || id === 'rim') this.removedDirs.add(id);
    for (const id of ALL) this.config[id] = mergeLight(this.config[id], state[id]);
    // A record from before version 2 has the rim's box unticked because
    // that was the default then, not because anyone chose it, and the rim
    // lit the far side straight through the model: it casts now, as a new
    // look's does. Every saved look comes through here - the autosave and
    // sculpt's kept look, .bozz files, armatures, published looks and the
    // viewer's manifests - and one written since is taken as saved. In
    // Armature mode the rim does not cast by default, so an armature's old
    // record keeps what it saved (keyOnlyShadows).
    if (!this.keyOnlyShadows && !(finite(state.v) && state.v >= LIGHTING_STATE_VERSION)) this.config.rim.castShadow = true;
    const ambient = state.ambient as Partial<Record<keyof AmbientConfig, unknown>> | undefined;
    if (ambient && typeof ambient === 'object') {
      if (finite(ambient.intensity)) this.hemi.intensity = Math.max(0, ambient.intensity);
      const sky = `#${this.hemi.color.getHexString()}`;
      const ground = `#${this.hemi.groundColor.getHexString()}`;
      if (ambient.sky) this.hemi.color = new Color(hexColor(ambient.sky, sky));
      if (ambient.ground) this.hemi.groundColor = new Color(hexColor(ambient.ground, ground));
    }
    const saved = state.spots && typeof state.spots === 'object' ? state.spots : {};
    this.setSpots(SPOT_IDS.filter((id) => saved[id] && typeof saved[id] === 'object').map((id) => ({ ...(saved[id] as SpotConfig), id })));
    if (finite(state.rigRotation)) this.setRigRotation(state.rigRotation);
    if (typeof state.shadowsMaster === 'boolean') this.shadowsMaster = state.shadowsMaster;
    this.refresh();
  }

  /**
   * The subject the shadows are fitted to, and where the lights aim: a
   * mode's subject (Viewer.fitSubjectBounds), then its live bounds once a
   * frame (setSubjectBounds). The light distance and the aim follow it.
   */
  fitToBounds(box: Box3): void {
    this.takeSubject(box);
    this.refresh(this.aimCenter);
    this.updateShadowFit(this.fitView, this.fitFocus);
  }

  /**
   * The subject's bounds as they are now (Viewer.refitShadows, once a
   * frame): an object added, moved or scaled, a remesh, a stroke that grew
   * the bound. The next updateShadowFit covers them.
   */
  setSubjectBounds(box: Box3): void {
    if (box.isEmpty()) return;
    const tol = this.subjectRadius * 1e-3;
    const a = this.subjectBox;
    if (
      !a.isEmpty() &&
      Math.abs(a.min.x - box.min.x) <= tol && Math.abs(a.min.y - box.min.y) <= tol && Math.abs(a.min.z - box.min.z) <= tol &&
      Math.abs(a.max.x - box.max.x) <= tol && Math.abs(a.max.y - box.max.y) <= tol && Math.abs(a.max.z - box.max.z) <= tol
    ) {
      return;
    }
    // A change the lights' aim still holds (a stroke growing the bound, an
    // object nudged) only changes what the frusta must cover, and they are
    // refitted only if it leaves them; a large one also re-aims the rig.
    // The scale softness and the margins are measured in is the subject's
    // as it is, so one subject fits alike whatever came before it.
    const sphere = box.getBoundingSphere(this.sphereScratch);
    const reach = sphere.center.distanceTo(this.aimCenter) + sphere.radius;
    if (a.isEmpty() || reach > 0.6 * this.distance || sphere.radius < 0.5 * this.subjectRadius) {
      this.takeSubject(box);
      for (const id of ALL) this.place(id, this.aimCenter);
    } else {
      this.subjectBox.copy(box);
      this.subjectRadius = Math.max(sphere.radius, 1e-3);
    }
  }

  /**
   * The plane that catches the subject's shadow (the ground or the
   * pedestal's top), or null when there is none, and how far from its
   * middle it is seen (null: not known, as far as the maps are deep): a
   * close-up covers the shadow thrown there as far as it is seen.
   */
  setReceiver(plane: ShadowReceiver | null): void {
    if (plane?.y !== this.receiver?.y) this.fitDirty = true;
    this.receiver = plane;
  }

  /** Test and meter hook: how the shadows are fitted right now. */
  fitInfo(): {
    closeUp: boolean;
    refits: number;
    subjectRadius: number;
    lights: Record<LightId, { width: number; texel: number; near: number; far: number; radius: number; samples: number; casts: boolean }>;
  } {
    const lights = {} as Record<LightId, { width: number; texel: number; near: number; far: number; radius: number; samples: number; casts: boolean }>;
    for (const id of ALL) {
      const shadow = this.lights[id].shadow;
      const cam = shadow.camera;
      const width = cam.right - cam.left;
      lights[id] = { width, texel: width / shadow.mapSize.x, near: cam.near, far: cam.far, radius: shadow.radius, samples: shadow.blurSamples, casts: this.lights[id].castShadow };
    }
    return { closeUp: this.closeUp, refits: this.refits, subjectRadius: this.subjectRadius, lights };
  }

  private takeSubject(box: Box3): void {
    this.subjectBox.copy(box);
    const sphere = box.getBoundingSphere(this.sphereScratch);
    this.subjectRadius = Math.max(sphere.radius, 1e-3);
    // Far enough out that the whole subject is in front of every light.
    this.distance = this.subjectRadius * 4;
    this.aimCenter.copy(sphere.center);
    this.fitDirty = true;
  }

  /**
   * Fit each shadow camera's orthographic frustum to what it has to cover,
   * once a frame (Viewer.refitShadows) and on any change to the subject.
   *
   * Across the light: the subject's bounds as the light sees them, or, in
   * a close-up (the view showing a small part of the subject), only the
   * part of them in view, so the map's texels go where the eye is. Casters
   * outside the view still shade what is in it: a receiver and whatever
   * shades it share a texel, so covering the receivers is enough. Along
   * the light: the whole subject, and the shadow it throws on the ground.
   *
   * A fit leaves some room (FIT_SLACK) and is redone only when what is
   * needed leaves it, shrinks well inside it, or the light turns; close-up
   * engages and releases at two different ratios. All of it is the shadow
   * cameras' projections, which reach the GPU as a uniform at the map's
   * next draw: no shader is built and no map reallocated.
   *
   * Returns whether a casting light's fit changed (the picture changes).
   */
  updateShadowFit(view: PerspectiveCamera | null, focus: number | null = null): boolean {
    this.fitView = view;
    this.fitFocus = focus;
    if (this.subjectBox.isEmpty()) return false;
    this.rig.updateMatrixWorld(true);
    const box = this.subjectBox;
    const R = this.subjectRadius;
    const ids = ALL.filter((id) => this.sizes[id] > 0);

    // Each light's frame, as three sets the shadow camera at its next draw
    // (LightShadow.updateMatrices), and the box as that light sees it.
    for (const id of ids) {
      const light = this.lights[id];
      const cam = light.shadow.camera;
      const need = this.needs[id];
      need.pos.setFromMatrixPosition(light.matrixWorld);
      need.target.setFromMatrixPosition(light.target.matrixWorld);
      cam.position.copy(need.pos);
      cam.lookAt(need.target);
      cam.updateMatrixWorld();
      need.dir.subVectors(need.pos, need.target).normalize();
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, d0 = Infinity, d1 = -Infinity, back = -Infinity;
      for (let i = 0; i < 8; i++) {
        const c = corner(box, i, this.p0);
        const p = this.p1.copy(c).applyMatrix4(cam.matrixWorldInverse);
        x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
        y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
        const depth = -p.z;
        d0 = Math.min(d0, depth);
        back = Math.max(back, depth);
        // The shadow this corner throws on the ground lies further along
        // the same ray: the same texel, deeper.
        if (this.receiver && need.dir.y > 1e-3 && c.y > this.receiver.y) {
          d1 = Math.max(d1, depth + Math.min((c.y - this.receiver.y) / need.dir.y, GROUND_REACH * R));
        }
      }
      need.s.set(x0, x1, y0, y1);
      need.v.set(x0, x1, y0, y1);
      need.d0 = d0;
      need.d1 = Math.max(d1, back);
      need.back = back;
    }

    // The part of the subject in view (slab), as each light sees it,
    // against the subject's own extent there.
    if (view) {
      const seen = this.slab(view, focus);
      for (const id of ids) {
        const need = this.needs[id];
        const m = this.lights[id].shadow.camera.matrixWorldInverse;
        this.visCount = seen;
        this.groundInView(need.dir);
        if (!this.visCount) continue;
        let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
        for (let k = 0; k < this.visCount; k++) {
          const p = this.p1.copy(this.visPts[k]).applyMatrix4(m);
          x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x);
          y0 = Math.min(y0, p.y); y1 = Math.max(y1, p.y);
        }
        const s = need.s;
        const v = need.v.set(Math.max(s.x0, x0), Math.min(s.x1, x1), Math.max(s.y0, y0), Math.min(s.y1, y1));
        // Nothing of the subject in view: the plain fit.
        if (v.x0 >= v.x1 || v.y0 >= v.y1) v.set(s.x0, s.x1, s.y0, s.y1);
      }
    }

    // Close-up is one decision for the rig, made on the key light, with
    // room between engaging and releasing so it does not flicker.
    const key = this.needs[ids.includes('key') ? 'key' : ids[0]];
    if (key) {
      const ratio = key.v.half() / Math.max(key.s.half(), 1e-9);
      if (this.closeUp ? ratio > CLOSE_UP_RELEASE : ratio < CLOSE_UP_ENGAGE) {
        this.closeUp = !this.closeUp;
        this.fitDirty = true;
      }
    }

    let changed = false;
    for (const id of ids) if (this.fitLight(id) && this.lights[id].castShadow) changed = true;
    this.fitDirty = false;
    if (changed) this.refits++;
    return changed;
  }

  /**
   * What of the subject is in view, as world points in visPts, and how many
   * of them: the view's frustum across the subject's depth, cut off a little
   * past the orbit target (what a close-up is of: the subject's far side
   * is behind its near one). None when it is behind the camera.
   */
  private slab(view: PerspectiveCamera, focus: number | null): number {
    view.updateMatrixWorld();
    const inv = view.matrixWorldInverse;
    const R = this.subjectRadius;
    let near = Infinity;
    let far = -Infinity;
    for (let i = 0; i < 8; i++) {
      const z = -corner(this.subjectBox, i, this.p0).applyMatrix4(inv).z;
      near = Math.min(near, z);
      far = Math.max(far, z);
    }
    near = Math.max(near, view.near);
    if (focus !== null) far = Math.min(far, Math.max(focus, near) + FOCUS_DEPTH * R);
    this.visCount = 0;
    if (far > near) {
      for (let k = 0; k < 4; k++) {
        // A point on this corner's ray, in view space, then along it to each depth.
        const ray = this.p0.set(k & 1 ? 1 : -1, k & 2 ? 1 : -1, 0.5).applyMatrix4(view.projectionMatrixInverse);
        this.visPts[this.visCount++].copy(ray).multiplyScalar(near / -ray.z).applyMatrix4(view.matrixWorld);
        this.visPts[this.visCount++].copy(ray).multiplyScalar(far / -ray.z).applyMatrix4(view.matrixWorld);
      }
    }

    this.viewProj.multiplyMatrices(view.projectionMatrix, inv);
    this.viewFrustum.setFromProjectionMatrix(this.viewProj, view.coordinateSystem);
    return this.visCount;
  }

  /**
   * Adds to visPts the stretch of ground under the shadow a light throws
   * that the view takes in: the rectangle, along the light, that the
   * subject's footprint and its shadow span on it, as far as the ground is
   * seen, clipped to the view's frustum (slab's). `dir` is towards the
   * light.
   */
  private groundInView(dir: Vector3): void {
    if (!this.receiver) return;
    const { y, x, z, reach } = this.receiver;
    // The ground's directions along the shadow (u) and across it (w).
    const flat = Math.hypot(dir.x, dir.z);
    const ux = flat > 1e-6 ? -dir.x / flat : 1;
    const uz = flat > 1e-6 ? -dir.z / flat : 0;
    const seen = reach === null ? Infinity : x * ux + z * uz + reach;
    let u0 = Infinity, u1 = -Infinity, w0 = Infinity, w1 = -Infinity;
    for (let i = 0; i < 8; i++) {
      const c = corner(this.subjectBox, i, this.p0);
      const u = c.x * ux + c.z * uz;
      const w = c.z * ux - c.x * uz;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); w0 = Math.min(w0, w); w1 = Math.max(w1, w);
      if (c.y <= y || dir.y <= 1e-3) continue;
      const t = (c.y - y) / dir.y;
      u1 = Math.max(u1, reach === null ? u + flat * Math.min(t, GROUND_REACH * this.subjectRadius) : Math.min(u + flat * t, seen));
    }
    const at = (p: Vector3, u: number, w: number): Vector3 => p.set(u * ux - w * uz, y, u * uz + w * ux);
    let poly = [at(this.g0, u0, w0), at(this.g1, u1, w0), at(this.g2, u1, w1), at(this.g3, u0, w1)];
    // The four side planes (three's order: right, left, bottom, top);
    // between them they hold only what is in front of the camera.
    for (let k = 0; k < 4 && poly.length; k++) poly = clipPolygon(poly, this.viewFrustum.planes[k]);
    for (const p of poly) if (this.visCount < this.visPts.length) this.visPts[this.visCount++].copy(p);
  }

  /** Refit one light's frustum when its needed region asks for it; true when it did. */
  private fitLight(id: LightId): boolean {
    const need = this.needs[id];
    const fit = this.fits[id];
    const R = this.subjectRadius;
    const r = this.closeUp ? need.v : need.s;
    // Room for the blur's reach past the last texel, and a hair more.
    const pad = 0.03 * R + this.blurWorld(id);
    const half = Math.max(r.half() + pad, this.minHalf(id));
    const cx = (r.x0 + r.x1) / 2;
    const cy = (r.y0 + r.y1) / 2;
    const depthPad = 0.05 * R;
    const d0 = need.d0 - depthPad;
    const d1 = need.d1 + depthPad;
    const turned = !fit.valid || fit.pos.distanceToSquared(need.pos) > (R * 1e-5) ** 2 || fit.target.distanceToSquared(need.target) > (R * 1e-5) ** 2;
    const tooBig = fit.valid && half * FIT_SLACK < FIT_SHRINK * fit.half;
    const inside =
      fit.valid &&
      cx - half >= fit.cx - fit.half && cx + half <= fit.cx + fit.half &&
      cy - half >= fit.cy - fit.half && cy + half <= fit.cy + fit.half &&
      d0 >= fit.near && d1 <= fit.far &&
      need.back + depthPad <= fit.near + RECEIVER_DEPTH * (fit.far - fit.near);
    if (!this.fitDirty && !turned && inside && !tooBig) return false;

    // A turning light keeps its size while that still covers (no breathing
    // as the rig follows an orbit); otherwise a fresh fit, with room.
    const h = turned && fit.valid && !this.fitDirty && half <= fit.half && !tooBig ? fit.half : half * FIT_SLACK;
    // Whole texels: a fit that only slides does not crawl.
    const texel = (2 * h) / Math.max(this.lights[id].shadow.mapSize.x, 1);
    fit.cx = Math.round(cx / texel) * texel;
    fit.cy = Math.round(cy / texel) * texel;
    fit.half = h;
    const span = d1 - d0;
    fit.near = d0 - span * (FIT_SLACK - 1);
    fit.far = d1 + span * (FIT_SLACK - 1);
    fit.pos.copy(need.pos);
    fit.target.copy(need.target);
    fit.valid = true;

    const cam = this.lights[id].shadow.camera;
    cam.left = fit.cx - h;
    cam.right = fit.cx + h;
    cam.bottom = fit.cy - h;
    cam.top = fit.cy + h;
    cam.near = fit.near;
    cam.far = fit.far;
    cam.updateProjectionMatrix();
    this.applyBlur(id);
    return true;
  }

  /**
   * The width softness was authored against: the old fixed frustum, three
   * subject radii either side. The blur radius is in texels; scaled by
   * this over the fitted width, a softness reads the same at any fit.
   */
  private softnessRef(): number {
    return SOFTNESS_REF_RADII * this.subjectRadius;
  }

  /** Softness in texels at the old fit (as before: halved maps blur half as many). */
  private baseBlur(id: LightId): number {
    return (this.config[id].softness ?? DEFAULT_SOFTNESS) * this.mapScale;
  }

  /** The blur's reach in world units (the same at any fit). */
  private blurWorld(id: LightId): number {
    return (this.baseBlur(id) * this.softnessRef()) / Math.max(this.lights[id].shadow.mapSize.x, 1);
  }

  /**
   * The smallest half-width a fit takes for this light's softness: the
   * blur's samples spread over twice its radius, and past about two texels
   * apart they show as steps. A soft shadow does not need fine texels; a
   * hard one (softness 0) fits as tight as it likes.
   */
  private minHalf(id: LightId): number {
    const base = this.baseBlur(id);
    if (base <= 0) return 0;
    // The tier's own count (halved in economy), not the count in force,
    // which grows with the blur (blurSamplesFor): the fit stays as it was.
    const samples = this.baseSamples();
    const cap = Math.max(base, 2 * Math.max(samples - 1, 1));
    return (base * this.softnessRef()) / (2 * cap);
  }

  /** Whether a soft blur may take more samples than the tier's count (blurSamplesFor). */
  private blurGrowth = true;

  /**
   * Off: every blur keeps the tier's sample count, whatever its softness,
   * as before the count grew with it. The viewer turns it off on a
   * software rasterizer (Viewer.create), where each sample is CPU time.
   */
  setBlurGrowth(on: boolean): void {
    if (on === this.blurGrowth) return;
    this.blurGrowth = on;
    for (const id of ALL) this.applyBlur(id);
    this.onChange?.();
  }

  /** The tier's blur sample count, halved by adaptive quality's economy. */
  private baseSamples(): number {
    return Math.max(2, Math.round(this.tier.blurSamples * (this.economy ? 0.5 : 1)));
  }

  /**
   * The blur's sample count for a radius in texels (owner call, 2026-11-01:
   * banded soft shadows get more samples). The VSM blur spreads its samples
   * evenly over twice the radius, one pass a direction; more than about two
   * texels apart they show as bands across a soft edge, which a close-up
   * fit (a soft key over a face, some 19 texels of blur) reached with the
   * tier's 12 (3.5 texels apart). So a light takes enough to keep them two
   * texels apart, never fewer than the tier's count (a low softness costs
   * what it did) and never more than the tier's cap. Economy halves the
   * result, as it halved the tier's. A uniform: no shader is rebuilt.
   */
  private blurSamplesFor(radius: number): number {
    const max = this.blurGrowth ? this.tier.maxBlurSamples : this.tier.blurSamples;
    const want = Math.max(this.tier.blurSamples, Math.min(max, Math.ceil(radius) + 1));
    return this.economy ? Math.max(2, Math.round(want * 0.5)) : want;
  }

  /** Blur radius, sample count and depth bias for the fit in force, so they keep their world size. */
  private applyBlur(id: LightId): void {
    if (this.sizes[id] === 0) return;
    const shadow = this.lights[id].shadow;
    const cam = shadow.camera;
    const width = cam.right - cam.left;
    const ref = this.softnessRef();
    shadow.radius = width > 0 ? (this.baseBlur(id) * ref) / width : this.baseBlur(id);
    shadow.blurSamples = this.blurSamplesFor(shadow.radius);
    // The bias is in the frustum's depth range; the old range was the same
    // six radii, so a tighter one keeps its bias in world terms.
    const range = cam.far - cam.near;
    shadow.bias = range > 0 ? (this.userBias * ref) / range : this.userBias;
    // The normal bias is a world distance: a share of the subject, so a
    // fixed one does not swallow a small subject's every contact shadow.
    shadow.normalBias = this.normalBiasShare * this.subjectRadius;
  }

  private shadowsMaster = true;
  /** Where the lights aim: the fitted subject centre, until the next fit. */
  private readonly aimCenter = new Vector3();
  /** The subject the shadows fit to (world). */
  private readonly subjectBox = new Box3();
  /** The plane catching the subject's shadow, if any (setReceiver). */
  private receiver: ShadowReceiver | null = null;
  /** The view the last fit was for, and its orbit target's distance, reused by fitToBounds. */
  private fitView: PerspectiveCamera | null = null;
  private fitFocus: number | null = null;
  /** Whether the close-up fit is engaged. */
  private closeUp = false;
  /** Fits applied since boot (a counter for the tests). */
  private refits = 0;
  /** The next updateShadowFit refits every light. */
  private fitDirty = true;
  /** The depth bias as set (setBias), before it is scaled to the fit's depth range. */
  private userBias = -0.0005;
  /**
   * The normal bias as a share of the subject's radius: 0.1 on the old
   * sculpt scale's 50-unit subject, which is what it was tuned on, so a
   * scene on real units casts as one on the old scale did.
   */
  private normalBiasShare = 0.002;
  private readonly fits: Record<LightId, ShadowFit> = { key: newFit(), fill: newFit(), rim: newFit() };
  private readonly needs: Record<LightId, ShadowNeed> = { key: newNeed(), fill: newNeed(), rim: newNeed() };
  /** What of the subject is in view (slab), as world points. */
  private readonly visPts = Array.from({ length: 16 }, () => new Vector3());
  private visCount = 0;
  private readonly viewProj = new Matrix4();
  private readonly viewFrustum = new Frustum();
  private readonly g0 = new Vector3();
  private readonly g1 = new Vector3();
  private readonly g2 = new Vector3();
  private readonly g3 = new Vector3();
  private readonly sphereScratch = new Sphere();
  private readonly p0 = new Vector3();
  private readonly p1 = new Vector3();

  private refresh(center?: Vector3): void {
    // Every slider-driven refresh used to re-aim at the origin, throwing
    // away the centre fitToBounds computed a moment earlier.
    if (center) this.aimCenter.copy(center);
    // Softness and map sizes set the smallest fit: the next one starts fresh.
    this.fitDirty = true;
    for (const id of ALL) this.apply(id, this.aimCenter);
    this.placeSpots();
    this.onChange?.();
  }

  /** A light's position and aim, from its angles. */
  private place(id: LightId, target: Vector3): void {
    const light = this.lights[id];
    const cfg = this.config[id];
    const az = MathUtils.degToRad(cfg.azimuth);
    const el = MathUtils.degToRad(cfg.elevation);
    light.position.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
    light.position.multiplyScalar(this.distance).add(target);
    light.target.position.copy(target);
    light.target.updateMatrixWorld();
  }

  private apply(id: LightId, target: Vector3): void {
    const light = this.lights[id];
    const cfg = this.config[id];

    light.intensity = cfg.intensity;
    light.color = new Color(cfg.color);
    this.place(id, target);

    // A light casts only if the tier gives it a map, it's configured to, and
    // it's on. Softness drives the VSM blur. The rim casts by default, on
    // every tier (owner call: without its shadow it lit the far side
    // straight through the model); its box in the panel still turns it off.
    const canCast = this.sizes[id] > 0;
    light.visible = cfg.enabled;
    light.castShadow = canCast && cfg.castShadow && cfg.enabled && this.shadowsMaster;
    this.applyBlur(id);
  }
}

/** A fit leaves this much room around what it covers. */
const FIT_SLACK = 1.15;
/** A fit is redone smaller once what it covers, with room, is under this share of it. */
const FIT_SHRINK = 0.75;
/** Close-up engages when the part in view needs under this share of the whole subject's width... */
const CLOSE_UP_ENGAGE = 0.75;
/** ...and releases once it needs over this share. */
const CLOSE_UP_RELEASE = 0.9;
/** A close-up covers the subject to this many radii past the orbit target (the near side of it). */
const FOCUS_DEPTH = 0.3;
/**
 * How deep a map is past the subject, in subject radii along the light:
 * within it the map holds the ground too, which the blur needs where the
 * shadow is near what throws it. The shadow does not end there
 * (longShadows).
 */
const GROUND_REACH = 4;
/** Where in its map's depth a receiver further off is taken to lie (longShadows): behind the subject, short of the end. */
const RECEIVER_DEPTH = 0.95;
/** The frustum width, in subject radii, softness was authored against (the old fixed fit). */
const SOFTNESS_REF_RADII = 6;

/** The plane the subject's shadow falls on, and how far from (x, z) it is seen (setReceiver). */
export interface ShadowReceiver {
  y: number;
  x: number;
  z: number;
  reach: number | null;
}

/** A light's shadow with where a receiver past its map's depth is read (longShadows). */
type LongShadow = LightShadow & { receiverDepth: number };

type Vec3Node = ReturnType<typeof vec3>;
type Vec4Node = ReturnType<typeof vec4>;
type FloatNode = ReturnType<typeof float>;

/** What three's ShadowNode has and its types leave out. */
interface ShadowSetup {
  setupShadowCoord(builder: unknown, position: unknown): Vec3Node;
  setupShadowFilter(builder: unknown, inputs: { shadowCoord: Vec3Node }): FloatNode;
}
const setup = ShadowNode.prototype as unknown as ShadowSetup;

/** A value of a light's shadow as the shaders read it, kept up to date as three keeps its own. */
const shadowValue = (name: string, type: 'float' | 'vec2', of: LightShadow): FloatNode =>
  (reference(name, type, of) as unknown as { setGroup(group: typeof renderGroup): FloatNode }).setGroup(renderGroup);

/**
 * A light's shadow with no end (owner report, 2026-12-23: a long shadow was
 * cut on a straight line, and a faint line ran on across the floor). The
 * map is no deeper for it, so the model's own shadows are as fine as they
 * were.
 *
 * A point further off than the map is deep is behind all the map holds, so
 * it is in shadow if anything at all is on its ray. It is therefore read
 * at receiverDepth, which lies behind the whole subject but short of the
 * map's end, where the map is empty: over an empty stretch it is lit, and
 * at the shadow's edge the blur's share of the subject is the share of
 * shadow. Short of the end, and not at it, since the blur takes in ground
 * from this side of the end and none from the other: read there, bare
 * ground is behind the mean depth round it, which was the faint line.
 *
 * The blur has the same trouble at the map's four sides, where it repeats
 * the last texel. The shadow keeps clear of them by the blur and more
 * (fitLight), so what is within the blur of a side fades to lit.
 */
class LongShadowNode extends ShadowNode {
  private readonly of: LightShadow;
  constructor(light: DirectionalLight | SpotLight) {
    super(light, null);
    this.of = light.shadow;
  }

  setupShadowCoord(builder: unknown, position: Vec4Node): Vec3Node {
    const at = setup.setupShadowCoord.call(this, builder, position);
    // Behind a spot there is no map: past its end, as three has it.
    return vec3(at.x, at.y, select(position.w.greaterThan(0), min(at.z, shadowValue('receiverDepth', 'float', this.of)), float(2)));
  }

  setupShadowFilter(builder: unknown, inputs: { shadowCoord: Vec3Node }): FloatNode {
    const lit = setup.setupShadowFilter.call(this, builder, inputs);
    const { x, y } = inputs.shadowCoord;
    const side = min(min(x, x.oneMinus()), min(y, y.oneMinus()));
    const blur = shadowValue('radius', 'float', this.of).max(1).div((shadowValue('mapSize', 'vec2', this.of) as unknown as Vec3Node).x);
    return float(lit.oneMinus().mul(smoothstep(0, blur, side)).oneMinus());
  }
}

/** Gives a light LongShadowNode: a new one each time three asks, as it makes its own, since it disposes of it when the light stops casting. */
function longShadows(light: DirectionalLight | SpotLight): void {
  const shadow = light.shadow as LightShadow as LongShadow;
  shadow.receiverDepth = RECEIVER_DEPTH;
  Object.defineProperty(shadow, 'shadowNode', { get: () => new LongShadowNode(light) });
}

/** A light-space rectangle. */
class Rect {
  x0 = 0;
  x1 = 0;
  y0 = 0;
  y1 = 0;
  set(x0: number, x1: number, y0: number, y1: number): this {
    this.x0 = x0;
    this.x1 = x1;
    this.y0 = y0;
    this.y1 = y1;
    return this;
  }
  /** Half the larger side: the half-width of a square map covering it. */
  half(): number {
    return Math.max(this.x1 - this.x0, this.y1 - this.y0) / 2;
  }
}

/** What a light's frustum has to cover this frame. */
interface ShadowNeed {
  pos: Vector3;
  target: Vector3;
  /** Towards the light. */
  dir: Vector3;
  /** The whole subject, across the light. */
  s: Rect;
  /** The part of it in view (the whole, without a view). */
  v: Rect;
  /** Depth range along the light: the subject, and its shadow on the ground. */
  d0: number;
  d1: number;
  /** The depth of the subject's far side. */
  back: number;
}

/** The fit in force for a light, in its light space at the time. */
interface ShadowFit {
  valid: boolean;
  pos: Vector3;
  target: Vector3;
  cx: number;
  cy: number;
  half: number;
  near: number;
  far: number;
}

const newNeed = (): ShadowNeed => ({ pos: new Vector3(), target: new Vector3(), dir: new Vector3(), s: new Rect(), v: new Rect(), d0: 0, d1: 0, back: 0 });
const newFit = (): ShadowFit => ({ valid: false, pos: new Vector3(), target: new Vector3(), cx: 0, cy: 0, half: 1, near: 0.1, far: 10 });

/** A convex polygon cut by a plane, keeping the side the normal points to (Sutherland-Hodgman). */
function clipPolygon(poly: Vector3[], plane: Plane): Vector3[] {
  const out: Vector3[] = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const da = plane.distanceToPoint(a);
    const db = plane.distanceToPoint(b);
    if (da >= 0) out.push(a);
    if (da >= 0 !== db >= 0) out.push(a.clone().lerp(b, da / (da - db)));
  }
  return out;
}

/** Corner i (bits x, y, z) of a box, into out. */
function corner(box: Box3, i: number, out: Vector3): Vector3 {
  return out.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
}
