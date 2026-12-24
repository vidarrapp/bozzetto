import {
  ACESFilmicToneMapping,
  AgXToneMapping,
  NeutralToneMapping,
  NoToneMapping,
  type ToneMapping,
  Box3,
  BoxGeometry,
  Timer,
  Mesh,
  BufferGeometry,
  LineSegments,
  PerspectiveCamera,
  PlaneGeometry,
  Raycaster,
  Scene,
  Sphere,
  Vector2,
  Vector3, Vector4, Color, CanvasTexture, DataTexture, SRGBColorSpace, LinearFilter, BackSide, FrontSide, HalfFloatType, RedFormat, Quaternion, Group, MaterialBlending, UnsignedByteType, FloatType, RGFormat } from 'three';
import { MeshStandardNodeMaterial, RenderPipeline, WebGPURenderer, type Node, MeshBasicNodeMaterial, LineBasicNodeMaterial, ShadowNodeMaterial, BlendMode } from 'three/webgpu';
import { pass, mrt, output, normalView, float, vec2, vec3, vec4, pow, uniform, uv, smoothstep, screenSize, perspectiveDepthToViewZ, positionLocal, normalLocal, rtt, materialColor, materialOpacity, texture as tslTexture, select, mix, renderOutput, getViewPosition, viewZToPerspectiveDepth } from 'three/tsl';
import { RefOverlay, turnValue, turnedSample, type OverlayPicture } from './refBlend';
import { denoise } from 'three/examples/jsm/tsl/display/DenoiseNode.js';
import { dof } from 'three/examples/jsm/tsl/display/DepthOfFieldNode.js';
import { softAo, type SoftGTAONode } from './gtao';
import type { Material, Matrix4, Object3D, SkinnedMesh, Texture } from 'three';
import { CaptureGuide, type AspectId } from './CaptureGuide';
import { Controls, ORTHO_FOV, type ScreenPoint, type ZoomFocus } from './Controls';
import { FrameStreamer } from './FrameStreamer';
import { Lighting } from './Lighting';
import type { AnyLightId, LightingState } from './Lighting';
import { SpotLamps } from './SpotLamps';
import { Materials } from './Materials';
import type { MaterialState, SurfaceValues } from './Materials';
import { DEFAULT_COAT_ROUGHNESS, DEFAULT_SUBSURFACE_COLOR } from './surfaceDefaults';
import { Environment } from './Environment';
import { MaterialPreview } from './MaterialPreview';
import type { EnvState } from './Environment';
import { hexColor } from './color';
import { Timeline } from './Timeline';
import type { AssetSource } from './AssetSource';
import type { Manifest, StageEntry, Tier } from '../types/manifest';
import { detectQuality, isSoftwareRenderer, qualityOverride, SHADOW_TIERS } from './quality';
import { makeRigThumb } from '../ui/rigThumbs';
import type { SavedRig } from '../ui/rigLibrary';
import { formatMs, perfLog, STALL_MS } from './perfLog';
import { FrameStats, ms, type FrameSummary } from './frameStats';
import { FrameClock } from './frameClock';
import { AccumulateNode, stillOffsets } from './accumulate';
import { BackgroundPlateNode } from './BackgroundPlate';
import { AdaptiveQuality, type QualityKnobs } from './adaptive';
import { settings } from '../ui/settings';
import { FLOOR_OFFSET_LIMIT, formatDimensions, formatSceneLength, type Units } from './units';

/** What the plate samples while there is none: a black texel, so its bindings exist before the first map does. */
function placeholderTexture(): DataTexture {
  const tex = new DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  tex.needsUpdate = true;
  return tex;
}

/** Output grade choices (Render panel > Camera > Tone mapping). */
export type ToneMappingId = 'none' | 'neutral' | 'agx' | 'cinematic';
const TONE_MAPPINGS: Record<ToneMappingId, ToneMapping> = {
  none: NoToneMapping, // straight linear -> sRGB, nothing graded
  neutral: NeutralToneMapping, // Khronos PBR neutral: true colours, soft shoulder
  agx: AgXToneMapping, // Blender-era filmic: gentle, desaturating highlights
  cinematic: ACESFilmicToneMapping, // the shipped default
};

/** Default lens when a project has no saved focal length (a "normal" lens). */
const DEFAULT_FOCAL_LENGTH = 50;

/** World-up axis the turntable capture spins the model about. */
const TURNTABLE_UP = new Vector3(0, 1, 0);

/** Depth-of-field aperture default (f-stop). */
const DEFAULT_FSTOP = 4;
/** Focus plane across the subject depth: 0 = front (nearest), 1 = back. */
const DEFAULT_DOF_FOCUS = 0.35;
/**
 * Depth-of-field look mapping for DepthOfFieldNode. The node ramps a circle of
 * confusion from sharp to fully blurred across a depth range, so the lens
 * controls map to: a focus band whose half-depth widens with the f-stop (deeper
 * focus at higher f), scaled by the subject radius so it's scale-independent;
 * and a maximum bokeh radius (px) that grows as the aperture opens (∝ 1/f-stop).
 * Both are look-tuning constants (subject radii, and pixels at f/1).
 */
const DOF_RANGE_SCALE = 0.12;
const DOF_BLUR_PX = 18;

/**
 * Double-press tap-to-focus tuning, shared by touch double-tap and mouse
 * double-click. Two presses whose pointer-downs fall within DOUBLE_TAP_MS and
 * DOUBLE_TAP_DIST px of each other set focus. A "press" (tap or click) counts
 * only if it lifts having drifted under TAP_SLOP px — more is an orbit, not a
 * press. (We avoid long-press: on iOS a sustained press fires the text callout.)
 */
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_DIST = 36;
const TAP_SLOP = 10;

/**
 * Playback buffering: when the playhead reaches a frame that isn't decoded yet,
 * the clock stalls and resumes only once this many consecutive upcoming frames
 * are resident (clamped to the sequence end). A run — rather than just the one
 * missing frame — gives hysteresis, so slow sources buffer once and then play
 * smoothly instead of stuttering frame by frame.
 */
const PLAYBACK_MIN_BUFFER = 4;

/**
 * GTAO's defaults (Render panel > Ambient occlusion > GTAO), set on a box
 * room, the default sphere on the floor and on the pedestal, a head and
 * the mannequin. The strength is an exponent on the term (see
 * buildPipeline): 1, the term as computed, sits mid-travel.
 *
 * The radius is a real length where the scene is on real units
 * (`radiusCm`, in centimetres: owner report - as a share of the subject,
 * the smallest setting on a whole body was 4.5 cm, a dark blob the size of
 * an eye in the corner of one, where on a head alone it was 6 mm). Two
 * centimetres reads as contact shading on a head and on a figure alike.
 * Where nobody knows what a unit is (the viewer on a project from before
 * real units) it stays the share of the subject's bounding radius it was,
 * `radius`: at 0.5 that felt large for the scene (owner report) - in a box
 * room it shaded most of each wall - and the owner had settled on 0.2 with
 * the old term; this one fades towards the edge of its radius (gtao.ts),
 * so 0.3 now reaches about as far as 0.2 did.
 */
export const DEFAULT_AO = { intensity: 1, radius: 0.3, radiusCm: 2 } as const;

/** The cavity's ramp on a crease's depth (a flank's slope, 1 is 45 degrees), the flank rise (in tap lengths) past which a tap is another surface, the change in a flank's rise from one scale to the next past which it is a step, the share of the mean a one-sided corner keeps, and each scale's gain (the broadest the least). */
const CAVITY_RAMP = [0.03, 0.25] as const;
const CAVITY_JUMP = [1.25, 2.25] as const;
const CAVITY_CONTINUOUS = [0.5, 1.2] as const;
const CAVITY_ONE_SIDE = 0.3;
const CAVITY_SCALE_GAIN = [1, 0.25] as const;

/** The sculpt cavity's defaults: its strength, and its tap radius in pixels. */
export const DEFAULT_CAVITY = { strength: 0.25, radius: 4, softness: 1 } as const;

/**
 * The AO a look comes to where the cavity does not draw - the viewer, the
 * editors, a published project, Armature mode: only sculpt mode's own
 * composite has it. A look made on the cavity (GTAO off, a cavity
 * strength) asked for an AO, so it gets GTAO, at its own GTAO settings,
 * rather than none; Off (neither) and GTAO stay as they were.
 */
export function aoWithoutCavity(look: { ao: AOState; sculptAO?: { strength: number } }): AOState {
  return !look.ao.enabled && (look.sculptAO?.strength ?? 0) > 0 ? { ...look.ao, enabled: true } : look.ao;
}

/** Ambient-occlusion state (persisted in a project's `data.ao`). */
export interface AOState {
  enabled: boolean;
  /** GTAO blend strength (ignored by the SSAO fallback). */
  intensity: number;
  /**
   * AO sample radius as a fraction of the subject's bounding radius: what
   * draws where the scene has no real units, and all a record from before
   * `radiusCm` carries. Saved on real units beside a `radiusCm`, it is
   * that length as a share of the subject it was saved over, so a reader
   * without real units draws the same reach.
   */
  radius: number;
  /**
   * AO sample radius in centimetres: what draws in a scene on real units.
   * Absent in a record from before it, which keeps drawing its `radius`
   * share of the subject, so it opens to the picture it had, until the
   * Radius control is moved (Viewer.setAO). Saved without real units, it
   * is the length waiting for them (the default, until a share is set).
   */
  radiusCm?: number;
}

/** Depth-of-field state (persisted in `camera.dof`). */
export interface DoFState {
  enabled: boolean;
  /** Aperture as an f-stop; lower is shallower (more blur). */
  fStop: number;
  /** Focus plane across the subject depth: 0 = front (nearest), 1 = back. */
  focus: number;
  /**
   * Tap-to-focus lock (double-click / double-tap): a world-space point it sticks
   * to as the camera orbits/dollies. Absent means focus tracks the orbit target
   * with the `focus` bias above. Dragging the Focus slider clears it.
   */
  focusPoint?: [number, number, number];
}

/**
 * Everything the Look dev panel owns, gathered into one serialisable record:
 * the shape a project's saved look and a sculpt session's saved look share.
 */
export interface LookState {
  lighting: LightingState;
  material: MaterialState;
  environment: EnvState;
  ao: AOState;
  /** The cheap depth-SSAO ("cavity") pass, which sculpt mode uses instead. */
  sculptAO: { strength: number; radius: number; softness?: number };
  presentation: StageState;
  camera: {
    autoFrame: boolean;
    position: number[];
    target: number[];
    focalLength: number;
    /** Absent (older saves) is perspective. */
    projection?: 'orthographic';
    dof: DoFState;
  };
  /** Material mode (lit / a matcap), stored as `defaults.material`. */
  materialMode: string;
  /** Output grade (absent in older saves: they get the Cinematic default). */
  toneMapping?: ToneMappingId;
}

/** Ground presentation: a contact shadow, a fading studio floor, or a pedestal. */
export type GroundMode = 'off' | 'shadow' | 'floor' | 'pedestal';

const GROUND_MODES: readonly GroundMode[] = ['off', 'shadow', 'floor', 'pedestal'];

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Stage / presentation state (persisted in a project's `data.presentation`). */
export interface StageState {
  ground: GroundMode;
  /** Stage-surface PBR. Floor and pedestal are exclusive, so one set serves both. */
  color: string;
  roughness: number;
  metalness: number;
  /** Pedestal base scale (width/depth only; height is unaffected). */
  pedestalScale: number;
  /**
   * How far the fixed floor sits above (or below) height 0, in centimetres:
   * the Floor offset control. Only a fixed floor reads it (lockFloor); an
   * adaptive one stands under the subject wherever that is. Absent in
   * looks from before it, which is 0.
   */
  floorOffset?: number;
  /**
   * The project's frames as played: one uniform factor about the origin,
   * then lifted by `lift` centimetres, every frame alike (the subject root's
   * matrix). Set scale in the editor writes them for a project from before
   * real units; absent (1 and 0) everywhere else, and Sculpt's and
   * Armature's own subjects never read them.
   */
  scale?: number;
  lift?: number;
}

/** The least and most a project's played scale may be (StageState.scale). */
export const SUBJECT_SCALE_MIN = 1e-4;
export const SUBJECT_SCALE_MAX = 1e4;
/** The farthest the played frames may be lifted, in centimetres (StageState.lift). */
const SUBJECT_LIFT_LIMIT = 1e6;

/** Visible ground disc fade (plane-UV radius from the centre): opaque within
 *  INNER, fully transparent by OUTER. The plane extends past OUTER (invisible)
 *  so it still catches shadows across its full span. */
const GROUND_FADE_INNER = 0.2;
const GROUND_FADE_OUTER = 0.36;

/**
 * The fixed floor's drawn extent (owner decision): it no longer follows
 * the subject's size, so it has to read as a floor at any framing. Its
 * disc fades out at least FIXED_FLOOR_RADIUS centimetres from the origin - a
 * room's worth, several metres across - and further once the camera
 * stands back far enough to see that edge, at FIXED_FLOOR_OF_DISTANCE
 * times its distance from what it looks at. Only the fade scales; the
 * floor stays where it is.
 */
const FIXED_FLOOR_RADIUS = 300;
const FIXED_FLOOR_OF_DISTANCE = 2;
/** How far under its height the fixed floor is drawn, so a sole on it does not flicker: a hundredth of a millimetre. */
const FIXED_FLOOR_SINK = 1e-3;

/**
 * The shadow-only ground (the catcher) is drawn this many times wider than the visible floor's
 * plane, and its shadow thins out over the outer part of its disc, from SHADOW_FADE_INNER to
 * SHADOW_FADE_OUTER (plane-UV radius; 0.5 is the plane's edge) to nothing, so a long shadow
 * dies away and the plane's edge is never seen. Within the old plane's reach (0.5 / GROW =
 * 0.286 of the new span) the shadow is as it was.
 */
const SHADOW_GROUND_GROW = 1.75;
/**
 * The shadow ground fitted to the subject (layoutStage) is this many times the subject's largest side
 * across: a metre for a 25 cm sphere (Vidar, 2026-12-18: at most a metre, probably half). It is there to
 * catch the shadows, and its shadow fades out from SHADOW_FADE_INNER to SHADOW_FADE_OUTER of its half-width
 * (35 to 50 cm from the middle for that sphere), so a long shadow thins to nothing before the edge. Three
 * times faded the default key light's own shadow of the sphere before its tip (the shadows suite). It was twelve times the side plus 1, times SHADOW_GROUND_GROW:
 * 5.3 m for the same sphere, and held (layoutHeldFloor, Sculpt on real units) it was sized from the camera's
 * distance, at least 14.6 m. Held, it is now the same size, under the subject; SHADOW_GROUND_GROW is left for
 * a held floor with no subject to size from.
 */
const SHADOW_GROUND_OF_SIZE = 4;
const SHADOW_FADE_INNER = 0.35;
const SHADOW_FADE_OUTER = 0.5;

/** Default stage-surface PBR (the floor / pedestal share one material). */
const DEFAULT_STAGE_COLOR = '#c9c4bb';
const DEFAULT_STAGE_ROUGHNESS = 0.9;

/** Pedestal proportions: square base = subject footprint × FOOTPRINT, and the
 *  plinth height = that base × HEIGHT (a self-consistent column, independent of
 *  how tall or flat the subject is). */
const PEDESTAL_FOOTPRINT = 1.15;
const PEDESTAL_HEIGHT = 1.2;

/** Wireframe overlay: the material opacity at which each line colour reads as
 *  fully solid. The 0–1 panel slider maps onto 0..this per colour, so both white
 *  and black wires ramp invisible→solid across the whole slider rather than
 *  saturating in the first third/half. */
const WIRE_MAX_OPACITY_WHITE = 0.4;
const WIRE_MAX_OPACITY_BLACK = 0.6;

/**
 * MSAA samples for the scene pass. The renderer itself is made without
 * antialias: with it, the canvas got a 4x colour and depth buffer of its
 * own, and the only thing ever drawn there is the pipeline's full-screen
 * output quad, which has no edges to smooth. The scene pass keeps its 4x.
 * `?canvasmsaa=1` builds the old way, to compare a frame against.
 */
const SCENE_SAMPLES = 4;
/**
 * How long WebGPU gets to hand over an adapter and a device before the
 * viewer gives up on it and boots on WebGL 2 instead. Some browsers never
 * answer navigator.gpu.requestAdapter (seen in headless Chromium on a
 * software-rendered machine, in a second browser context), and three's own
 * WebGL 2 fallback only runs when the request fails, not when it hangs.
 * A real GPU's cold start takes a few seconds at worst, and a busy software
 * GPU process has been seen to take over 7 s just to say "no adapter", so
 * the limit sits well past both.
 */
export const WEBGPU_INIT_TIMEOUT_MS = 10_000;
/**
 * How many frames the loop lets the GPU have under way at once (see
 * Viewer.loop). 1: a frame waits until the GPU has finished the last one.
 * 2: it waits only for the one before that, which absorbs the lag between
 * the GPU finishing and the browser saying so (WebGPU's
 * onSubmittedWorkDone resolves when the browser next looks), should a
 * fast GPU at a high refresh rate be held for it; the meter's "held for
 * GPU" row shows whether it is.
 */
const FRAMES_IN_FLIGHT: number = 1;
/**
 * The longest the loop holds a frame back for the GPU to finish an earlier
 * one (see Viewer.gateOnGpu). Past it the next frame is drawn anyway: a
 * fence that never signals must slow the view down, not freeze it.
 */
const GPU_WAIT_MAX_MS = 5_000;
const CANVAS_MSAA = new URLSearchParams(location.search).has('canvasmsaa');

/**
 * Fast frames (Viewer.updateFrameMode): how recently the camera must have
 * moved to count as moving (the damped coast after a drag, a wheel zoom).
 */
const MOVED_WITHIN_MS = 150;
/**
 * The smallest turn (radians) or move (share of the orbit distance) in a
 * frame that counts as the camera moving: about a quarter of a pixel, so
 * the coast's last imperceptible creep does not keep the AO away.
 */
const CAMERA_STILL_EPS = 2e-4;

/** What a frame is doing, for the fast frames and the meter. */
export type InteractionKind = 'stroke' | 'move';

/**
 * Anti-aliasing (Viewer.setAntialias). 'always': the scene pass's 4x MSAA
 * on every frame, the viewer's and the embeds' way. 'still': no MSAA, and a
 * view left still is smoothed by jittered samples summed over the next
 * frames (accumulate.ts); Sculpt and Armature's default. 'off': no MSAA and
 * no smoothing on screen. Thumbnails are smooth in every mode.
 */
export type AntialiasMode = 'still' | 'always' | 'off';

/**
 * How long nothing may change before a still frame starts smoothing (ms),
 * and how many jittered samples it averages. Sixteen at 60 Hz is a quarter
 * of a second after the wait; the owner asked for a mode that kicks in on
 * a still frame, not a cost paid on every one.
 */
const STILL_AA_AFTER_MS = 1000;
/**
 * Every gallery picture is a 4:5 portrait (owner call), at one size, so
 * the cards look uniform: width over height, and the pixels a thumbnail
 * is drawn at (captureThumbnail).
 */
export const THUMB_ASPECT = 4 / 5;
export const THUMB_WIDTH = 800;
export const THUMB_HEIGHT = 1000;
const STILL_AA_SAMPLES = 16;
const STILL_OFFSETS = stillOffsets(STILL_AA_SAMPLES);

/**
 * The desktop app with v-sync off draws a frame as soon as the last is done.
 * With nothing happening for this long (no input, playback, stroke, camera
 * move or smoothing still to finish) it paces itself to the display instead
 * (Viewer.scheduleNext), so an idle window does not run the GPU flat out.
 */
const IDLE_AFTER_MS = 1000;

/** The desktop app's frame pacing, from its launch state (desktop/launch.ts). */
export interface Pacing {
  /** V-sync is off: frames are not held for the display. */
  uncapped: boolean;
  /** The display's refresh rate, from Electron (0: not known). */
  displayHz: number;
  /** Running on battery: paced to the display while working too. */
  onBattery: boolean;
}

/** Counts of the renderer's builds and allocations; see Viewer.instrumentBackend. */
export interface RenderCounters {
  /** Node graphs built into shaders. */
  nodeBuilds: number;
  /** Shader modules compiled. */
  programs: number;
  /** Render pipelines created. */
  pipelines: number;
  /** GPU textures created, render targets included (a resize is one). */
  textures: number;
  /** GPU buffers created for geometry. */
  buffers: number;
  /** Bind groups created. */
  bindGroups: number;
}

/**
 * Scene, renderer, camera, and the single render loop (design doc §4).
 *
 * The display object is one persistent Mesh: only its geometry is swapped per
 * frame, and its material is swapped only on mode change. A single rAF loop
 * advances the timeline, resolves the current frame, swaps geometry when a
 * decoded frame is ready (holding the previous frame otherwise — no stall), and
 * renders at display refresh.
 */
export class Viewer {
  readonly renderer: WebGPURenderer;
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly timeline: Timeline;
  readonly materials: Materials;
  readonly lighting: Lighting;
  /** The spot lights drawn in the scene, in Stage only (SpotLamps). */
  readonly lamps = new SpotLamps();
  readonly environment: Environment;
  private readonly envLoadingEl: HTMLDivElement;
  /** Crop-framing overlay for video/thumbnail capture (editor only). */
  private readonly captureGuide: CaptureGuide;

  private readonly controls: Controls;
  private readonly streamer: FrameStreamer;
  private readonly timer = new Timer();

  private readonly display = new Mesh();
  /**
   * The streamed frames' parent: its matrix is the project's played scale
   * and lift (StageState.scale / lift), the same for every frame, so a
   * timelapse plays at one size. Identity while a mode brings its own
   * subject (Sculpt), whose matrices are its own.
   */
  private readonly subjectRoot = new Group();
  private subjectScale = 1;
  private subjectLift = 0;
  // Stage: one ground plane whose material swaps between a shadow-catcher and a
  // radial-fade studio floor, plus a pedestal box — all sized to the subject.
  private readonly ground = new Mesh();
  private readonly shadowMaterial = makeShadowCatcherMaterial();
  // Floor (radial-fade) and pedestal (opaque) share one PBR look; they're never
  // shown together, so the panel exposes a single material — applied to both.
  private readonly floorMaterial = makeFloorMaterial(DEFAULT_STAGE_COLOR, DEFAULT_STAGE_ROUGHNESS);
  private readonly pedestal = new Mesh();
  private readonly pedestalMaterial = new MeshStandardNodeMaterial({
    color: DEFAULT_STAGE_COLOR,
    roughness: DEFAULT_STAGE_ROUGHNESS,
    metalness: 0,
  });
  private groundMode: GroundMode = 'shadow';
  /**
   * The ground's height when a mode holds it fixed (Armature: the floor its
   * figure stands and plants its feet on), whatever the subject's box says;
   * null lets it follow the subject's foot, as everywhere else. While it is
   * held there is no pedestal, which would move it.
   */
  private floorY: number | null = null;
  /** The Floor offset (StageState.floorOffset): where a held floor sits above its base. */
  private floorOffset = 0;
  /** The held floor's drawn half-width as last laid out, so a frame that changes nothing writes nothing. */
  private heldFloorRadius = 0;
  private stageColor = DEFAULT_STAGE_COLOR;
  private stageRoughness = DEFAULT_STAGE_ROUGHNESS;
  private stageMetalness = 0;
  private pedestalScale = 1;

  /** Wireframe overlay drawn on top of the current material (hotkey "w"). */
  private readonly wireframe = new Mesh();
  private readonly wireMaterial = new MeshBasicNodeMaterial({
    wireframe: true,
    color: 0x000000,
    // Faint by default; the panel slider tunes it. The overlay composites in
    // linear HDR before tone-mapping, over the AO'd surface (see wireTarget).
    transparent: true,
    opacity: 0.05,
    // The overlay shares the surface geometry; keep its lines out of the depth
    // buffer (what GTAO and the cavity read). depthTest stays on so back-facing
    // wires remain hidden behind the surface.
    depthWrite: false,
  });
  private wireframeOn = false;
  /** Wireframe panel-slider value (0..1); mapped to material opacity per colour. */
  private wireOpacity = 0.3;
  private wireIsWhite = true;
  /**
   * Sculpt mode's wireframe: the mesh's own edges as line segments, so a
   * quad reads as a quad (owner request) where the triangle wireframe above
   * would cut every one in two. One per sculpt object, a child of the
   * object's display mesh so it follows the matrix and the visibility for
   * free. Its geometry comes from a provider (GeometrySync.wireGeometry)
   * that shares the surface's positions and rebuilds only the edge index,
   * lazily, after topology changes; asked before each render while the
   * overlay is on, which costs nothing when nothing changed.
   */
  private readonly wireLineMaterial = new LineBasicNodeMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0.05,
    depthWrite: false,
  });
  private readonly sculptWires = new Map<Mesh, { lines: LineSegments; provider: () => BufferGeometry }>();
  private inSculpt = false;

  private currentMode = 'lit';
  /** Lens focal length (35mm-equivalent mm); drives the camera FOV. */
  private focalLength = DEFAULT_FOCAL_LENGTH;
  /** Orthographic: a very long lens from far away (Controls.ORTHO_FOV); the focal length stays for going back. */
  private orthographic = false;
  /** The quiet label that says which straight view a Shift rotation has snapped to. */
  private readonly snapEl: HTMLDivElement;
  /** Frame ordinal targeted by the timeline/scrubber. */
  private targetIndex = -1;
  /** Frame ordinal whose geometry is currently displayed. */
  private displayedIndex = -1;
  private subjectBox = new Box3();
  private rafId = 0;
  /** Non-null while an offline capture holds the renderer (see beginCapture). */
  private capturing = false;
  private captureSaved: { pixelRatio: number; frame: number; playing: boolean } | null = null;
  /** Vertical axis the turntable spins the model about (its bounding-box centre). */
  private readonly turntableCenter = new Vector3();
  /** Smoothed frames-per-second, for the frame meter (P). */
  private fps = 60;
  /**
   * The stall watchdog's clock: when the last frame began (0 when there is
   * no frame to measure from, after a hidden tab or a capture) and how long
   * that frame's own work took.
   */
  private frameStart = 0;
  private frameWork = 0;

  /** Where each frame's time goes, for the frame meter (frameStats.ts). */
  readonly frameStats = new FrameStats();
  /** Builds and allocations since boot; see instrumentBackend. */
  private readonly counters: RenderCounters = {
    nodeBuilds: 0,
    programs: 0,
    pipelines: 0,
    textures: 0,
    buffers: 0,
    bindGroups: 0,
  };
  /** Shadow maps drawn per light since boot, counted as they render. */
  private readonly shadowRenders: Record<AnyLightId, number> = { key: 0, fill: 0, rim: 0, spot1: 0, spot2: 0 };
  /** Renders for a picture under way (renderForReadback): the lamps are not drawn in them. */
  private readbackDepth = 0;
  /** Fast frames under a stroke or a move: a changed spot shadow waits for every other frame. */
  private spotReduced = false;
  /** This browser can time the GPU with timestamp queries (WebGPU's, or WebGL's timer query). */
  private gpuTimestamps = false;
  /** The meter is up, so the GPU is timed; see setGpuTiming. */
  private gpuTiming = false;
  private timestampPending = false;
  private donePending = false;

  /**
   * Fast frames: under a stroke ambient occlusion holds, and while a
   * stroke, a pose drag or the view is moving the fill and rim shadows
   * refresh less often (updateFrameMode). The editors switch this on while they are
   * mounted (Sculpt, Armature); the viewer and embeds draw every frame full.
   */
  fastFrames = false;
  /** What the mounted editor is doing right now: a stroke, a drag that moves things, or neither. */
  interactionProbe: (() => InteractionKind | null) | null = null;
  /** Pins the frame mode for tests and measurements; undefined follows the probe and the camera. */
  debugInteraction: InteractionKind | null | undefined = undefined;
  /**
   * Test hook: the loop runs and paces as ever but nothing is drawn, a
   * readback's renders included, so the desktop suite can measure the
   * pacing apart from a software renderer that takes a tenth of a second
   * over every frame (and seconds over a thumbnail).
   */
  debugSkipRender = false;
  private previewer: MaterialPreview | null = null;
  /**
   * The small lit-sphere renderer behind the material and rig pictures (made on first use; see MaterialPreview).
   * It waits while an editor reports a stroke or a drag.
   */
  get preview(): MaterialPreview {
    return (this.previewer ??= new MaterialPreview(this.renderer, this.source, () => this.interactionProbe?.() != null));
  }
  private interaction: InteractionKind | null = null;
  /** The AO texture matches the view and the scene as they are (safe to hold). */
  private aoValid = false;
  /** The denoised AO, drawn to a texture of its own so a stroke can hold it. */
  private aoRtt: ReturnType<typeof rtt> | null = null;
  /** GTAO's and depth of field's depth with the ground plane in it (buildPipeline), and GTAO's normals. */
  private groundDepthRtt: ReturnType<typeof rtt> | null = null;
  private groundNormalRtt: ReturnType<typeof rtt> | null = null;
  /** What the held shadow ground was last laid out from (layoutHeldFloor), so it is laid out again only when that changes. */
  private heldShadowKey = '';
  /** Denoise passes drawn since boot. */
  private aoRttRenders = 0;
  /** The cavity's own target and its two blur passes (Softness above zero draws the blur). */
  private cavRtts: Array<ReturnType<typeof rtt>> = [];
  private lastCameraMove = -Infinity;
  private readonly lastCamPos = new Vector3();
  private readonly lastCamQuat = new Quaternion();
  private frameNo = 0;
  /** Counters when the interaction under way began, and across the last whole one. */
  private interactionStart: RenderCounters | null = null;
  private lastInteractionDelta: RenderCounters | null = null;

  /** The frame clock: every render a new frame, and the only rAF loop (frameClock.ts). */
  readonly clock: FrameClock;
  /** Anti-aliasing in force; the viewer and embeds keep 'always' (setAntialias). */
  private aaMode: AntialiasMode = 'always';
  /** The still frame's sum (accumulate.ts), drawn through in 'still' and 'off'. */
  private accumulate: AccumulateNode | null = null;
  /** How many samples the sum holds, for the output to divide by. */
  private readonly aaCountU = uniform(1);
  /** Samples summed for the still frame so far (0: the frame is plain). */
  private aaSamples = 0;
  /**
   * A readback's smooth image waits on the canvas to be read: until it is,
   * the loop draws the same held image rather than going back to a plain
   * frame (the readback waits a frame for the canvas to present, and the
   * loop draws in that frame first).
   */
  private readbackHold = false;
  /** Input came while a picture waited to be read: the still frame starts over once it has been (endReadback). */
  private activityHeld = false;
  /** When the picture last changed (invalidate), for the still frame's wait. */
  private lastChange = 0;
  /** The scene pass, whose MSAA follows the anti-aliasing mode. */
  private scenePass: ReturnType<typeof pass> | null = null;
  /** The environment background as a picture of its own, blurred as one (BackgroundPlate). */
  private plateNode: BackgroundPlateNode | null = null;
  private sceneMrt: ReturnType<typeof mrt> | null = null;
  private plateShown = false;
  /** Adaptive quality (adaptive.ts), and the tier it steps down from. */
  private readonly adaptive: AdaptiveQuality;
  /** Unsubscribes adaptive quality from Preferences (dispose). */
  private readonly offAdaptive: () => void;
  private readonly tierAoSamples: number;
  private readonly tierAoScale: number;
  private readonly startRatio: number;
  /** The desktop app's pacing; a browser leaves the defaults (setPacing). */
  private pacing: Pacing = { uncapped: false, displayHz: 0, onBattery: false };
  /** A paced frame waiting on its timer (scheduleNext), or 0. */
  private pacer = 0;
  /** When input last arrived (wake), for the idle pacing. */
  private lastInput = 0;

  /**
   * Node postprocessing graph: a scene pass (colour + depth + normal via MRT)
   * composited with Ground-Truth ambient occlusion, then an optional DoF gather,
   * tone-mapped on output. Toggling an effect recomposes `pipeline.outputNode`.
   */
  private pipeline: RenderPipeline | null = null;
  private aoNode: SoftGTAONode | null = null;
  /** The edge-aware denoise over the GTAO term (its depth tolerance follows the radius). */
  private aoDenoise: ReturnType<typeof denoise> | null = null;
  /**
   * The output composites: the viewer's (scene colour, x GTAO) and sculpt
   * mode's (x cavity, x GTAO), each without GTAO and with it.
   */
  private composites: Record<'viewer' | 'sculpt', Record<'plain' | 'ao', Node>> | null = null;
  /** DoF gathers over the composites, built as each is first wanted (owner call: DoF in sculpt). */
  private readonly dofNodes = new Map<Node, Node>();
  /** The output in the 'still' and 'off' anti-aliasing modes: the sum over its count. */
  private accumulateOut: Node | null = null;
  /** What the sum is of now (rebuildOutput rebuilds the output when it changes). */
  private accumulateInput: Node | null = null;
  private viewZNode: Node | null = null;
  /** `?aodebug` in sculpt: R = view distance/(8 subject radii), G = raw occlusion, B = factor. */
  private sculptAoDebugNode: Node | null = null;
  /** `?aodebug` in the viewer: the GTAO term as greyscale. */
  private aoDebugNode: Node | null = null;
  /** `?dofdebug` in viewer: the DoF chain's viewZ as distance/(8 subject radii) greyscale. */
  private dofViewZDebugNode: Node | null = null;
  private readonly dofDebug = new URLSearchParams(location.search).has('dofdebug');
  private sculptShading = false;
  /** Effective AO strength uniform (= intensity when enabled, else 0). */
  private readonly aoStrengthU = uniform(1);
  /** Sculpt SSAO strength and tap radius in px (tunable later in-palette). */
  private readonly cavityStrengthU = uniform(DEFAULT_CAVITY.strength);
  private readonly sculptAoRadiusU = uniform(DEFAULT_CAVITY.radius);
  private readonly cavitySoftU = uniform(DEFAULT_CAVITY.softness);
  private aoEnabled = true; // AO on by default
  private aoIntensity: number = DEFAULT_AO.intensity;
  /** The radius as a share of the subject's: drawn without real units, or with no `aoRadiusCm`. */
  private aoRadiusFraction: number = DEFAULT_AO.radius;
  /**
   * The radius in centimetres, drawn in a scene on real units; null once a
   * record from before it (a share alone) has been read, which then keeps
   * its share on real units too.
   */
  private aoRadiusCm: number | null = DEFAULT_AO.radiusCm;
  private subjectRadius = 1;
  /** `?aodebug`: render the raw GTAO buffer (untone-mapped) and log AO params. */
  private readonly aoDebug = new URLSearchParams(location.search).has('aodebug');
  /** Depth-of-field uniforms: focus distance, focus-band range, max bokeh (px). */
  private readonly dofFocusU = uniform(1);
  private readonly dofRangeU = uniform(1);
  private readonly dofBokehU = uniform(1);
  private dofEnabled = false;
  private dofFStop = DEFAULT_FSTOP;
  private dofFocus = DEFAULT_DOF_FOCUS;
  /** Tap-to-focus lock: world point the focus plane sticks to (null = track target). */
  private dofFocusPoint: Vector3 | null = null;
  /** Double-press focus picking: ray + reusable pointer NDC. */
  private readonly picker = new Raycaster();
  private readonly pickNdc = new Vector2();
  /** Brief on-canvas confirmation flashed at a focus pick. */
  private readonly reticle: HTMLDivElement;
  /**
   * Touch double-tap → tap-to-focus state. The in-progress tap is tracked by
   * `tapPointerId`/`tapStart*`/`tapMoved`; `lastTap*` remember the previous clean
   * tap so the next one can complete a double-tap (−1 time = no tap pending).
   * `activeTouches` counts fingers down so a second one (pinch/pan) aborts it.
   */
  private tapPointerId = -1;
  private tapStartX = 0;
  private tapStartY = 0;
  private tapStartTime = 0;
  private tapMoved = false;
  private lastTapTime = -1;
  private lastTapX = 0;
  private lastTapY = 0;
  private readonly activeTouches = new Set<number>();
  /** Container box watcher: the resize source of truth (see the constructor). */
  private containerObserver: ResizeObserver | null = null;
  /** Playback is stalled waiting for PLAYBACK_MIN_BUFFER frames to decode. */
  private buffering = false;

  /** Fired when the target frame changes (drives the scrubber + stage label). */
  onFrame: ((ordinal: number) => void) | null = null;
  /** Fired when play/pause changes (drives the transport play button). */
  onPlayStateChange: ((playing: boolean) => void) | null = null;
  /** Fired when a playback stall starts/ends (drives the buffering pill). */
  onBufferingChange: ((buffering: boolean) => void) | null = null;
  /** Fired when a frame finishes decoding (drives the transport buffer bar). */
  onBufferChange: (() => void) | null = null;
  /** Loading-status messages during boot (drives the entry overlay's text). */
  onStatus: ((msg: string) => void) | null = null;
  /** Fired when DoF is toggled on/off (e.g. hotkey or a tap-to-focus that turns
   *  it on), so the panel checkbox can re-sync. */
  onDofChange: (() => void) | null = null;
  /**
   * A try to move the view while a locked camera is looked through (orbit, pan, zoom, a pinch, a
   * frame, a turn): the page says why. Not called for what the page itself does.
   */
  onViewBlocked: (() => void) | null = null;
  /** A locked camera is in use (Cameras): navigation leaves the view where it is. */
  private viewLocked = false;

  /** The adapter line's wording, reachable from the console and the tests. */
  static readonly describeAdapter = describeAdapter;

  /**
   * Build a viewer with an initialized renderer. The renderer targets WebGPU and
   * falls back to a WebGL 2 backend automatically when WebGPU is unavailable, so
   * the same node graph runs on either. Device init is async, so construction
   * goes through this factory instead of `new`; callers then `await viewer.boot()`
   * to load the first frame and start the loop.
   */
  static async create(
    container: HTMLElement,
    manifest: Manifest,
    source: AssetSource,
    options: { preserveDrawingBuffer?: boolean } = {},
  ): Promise<Viewer> {
    // On dual-GPU machines (discrete + integrated) the default adapter can
    // land on the integrated chip; ask for the fast one explicitly.
    // Timestamps are asked for here, where the backend checks the adapter
    // can give them, and then switched off until the meter wants them
    // (setGpuTiming): three can only turn them on at construction.
    const { renderer, webgpuTimedOut } = await initRenderer(() => ({
      antialias: CANVAS_MSAA,
      powerPreference: 'high-performance',
      trackTimestamp: true,
    }));
    const viewer = new Viewer(renderer, container, manifest, source, options);
    viewer.webgpuTimedOut = webgpuTimedOut;
    viewer.warnIfSoftwareRendering();
    // A software rasterizer draws every blur sample on the CPU: the blur
    // keeps the tier's count rather than growing with the softness
    // (Lighting.setBlurGrowth), unless ?q= asked for a tier outright. On
    // CI's runner the grown count made each viewer frame long enough that
    // leaving the page timed out behind it.
    if (isSoftwareRenderer(viewer.gpuDescription()) && !qualityOverride()) viewer.lighting.setBlurGrowth(false);
    return viewer;
  }

  private constructor(
    renderer: WebGPURenderer,
    private readonly container: HTMLElement,
    readonly manifest: Manifest,
    private readonly source: AssetSource,
    // preserveDrawingBuffer is a WebGL notion with no WebGPU equivalent: with the
    // render loop paused for capture, the canvas retains its last frame for
    // read-back, so the option is accepted for call-site compatibility but unused.
    options: { preserveDrawingBuffer?: boolean } = {},
  ) {
    void options;
    this.renderer = renderer;
    this.clock = new FrameClock(renderer);
    this.startRatio = Math.min(window.devicePixelRatio, 2);
    this.renderer.setPixelRatio(this.startRatio);
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.outputColorSpace = 'srgb';
    this.renderer.toneMapping = ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    container.appendChild(this.renderer.domElement);

    this.camera = new PerspectiveCamera(
      45,
      container.clientWidth / container.clientHeight,
      0.01,
      1000,
    );
    // The camera is lens-driven: a 35mm-equivalent focal length sets the FOV.
    this.focalLength = manifest.camera.focalLength ?? DEFAULT_FOCAL_LENGTH;
    this.camera.setFocalLength(this.focalLength);

    this.lighting = new Lighting(this.scene, this.renderer);
    this.scene.add(this.lamps.group);
    this.setUpTiming();
    this.instrumentBackend();
    this.materials = new Materials(source);
    this.environment = new Environment(this.scene, this.renderer, source);
    // The lights, the materials and the environment are edited directly by
    // the panels, not through the viewer, so they say when the picture has
    // changed themselves: a still frame then starts smoothing over.
    const changed = (): void => this.invalidate();
    this.lighting.onChange = changed;
    this.materials.onChange = changed;
    this.materials.onColorNodeChange = () => this.refreshShadowPasses();
    this.environment.onChange = changed;
    this.environment.onPlate = () => this.syncPlate();
    this.environment.onNote = (text) => this.quietNote(text);
    const quality = SHADOW_TIERS[detectQuality()];
    this.tierAoSamples = quality.aoSamples;
    this.tierAoScale = quality.aoResolutionScale;
    this.adaptive = new AdaptiveQuality(this.qualityKnobs());
    // Off in Preferences, or for the e2e harness, whose software frames
    // miss every refresh and would walk every suite down the ladder.
    const adaptiveWanted = (): boolean =>
      settings.get('adaptive') === 'on' && !(window as { __bozzettoAdaptiveOff?: boolean }).__bozzettoAdaptiveOff;
    this.adaptive.setEnabled(adaptiveWanted());
    this.offAdaptive = settings.onChange(() => this.adaptive.setEnabled(adaptiveWanted()));
    this.envLoadingEl = document.createElement('div');
    this.envLoadingEl.className = 'env-loading';
    this.envLoadingEl.textContent = 'Loading environment…';
    this.envLoadingEl.hidden = true;
    container.appendChild(this.envLoadingEl);
    this.environment.onLoading = (loading) => {
      if (loading) this.envLoadingEl.textContent = 'Loading environment…';
      this.envLoadingEl.hidden = !loading;
    };
    this.snapEl = document.createElement('div');
    this.snapEl.className = 'env-loading view-snap';
    this.snapEl.setAttribute('role', 'status');
    this.snapEl.hidden = true;
    container.appendChild(this.snapEl);
    this.captureGuide = new CaptureGuide(container);

    this.currentMode = this.materials.has(manifest.defaults.material)
      ? manifest.defaults.material
      : 'lit';
    this.controls = new Controls(this.camera, this.renderer.domElement);
    this.controls.onSnap = (name) => {
      this.snapEl.hidden = name === null;
      if (name !== null && this.snapEl.textContent !== name) this.snapEl.textContent = name;
    };
    this.controls.setSurfacePick((at) => this.surfaceUnder(at));
    this.controls.onRefused = () => this.onViewBlocked?.();

    const tier: Tier = manifest.config.tiers.includes('hd') ? 'hd' : 'sd';
    this.streamer = new FrameStreamer(source, manifest.frames, tier);
    this.streamer.onResident = () => this.onBufferChange?.();

    this.timeline = new Timeline(
      manifest.config.frameCount,
      manifest.config.fps,
      manifest.stages,
      { loop: true, playing: manifest.defaults.playing },
    );

    this.display.castShadow = true;
    this.display.receiveShadow = true;

    // Stage geometry is sized to the subject in layoutStage(); set up the static
    // bits here. updateStage() drives visibility and the ground's material.
    // ShadowMaterial ships with `map` left undefined (not null). Under VSM the
    // ground is a shadow receiver, so it's rendered into the shadow pass too,
    // where three gates a map lookup on `material.map !== null` — an undefined
    // map passes that gate and builds `texture(undefined)`, throwing in the
    // shadow pass the moment the catcher is shown. Normalising it to null (as
    // the node materials already are) sidesteps the lookup.
    // (@types/three doesn't declare `map` on ShadowMaterial, but the renderer
    // reads it; cast to set it.)
    (this.shadowMaterial as ShadowNodeMaterial & { map: Texture | null }).map = null;
    // One unit square, scaled to the span (layoutStage), so neither a
    // subject's fit nor a fixed floor's dolly rebuilds a buffer.
    this.ground.geometry = new PlaneGeometry(1, 1);
    this.ground.material = this.shadowMaterial;
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.visible = false;
    this.pedestal.geometry = new BoxGeometry(1, 1, 1);
    this.pedestal.material = this.pedestalMaterial;
    // No cast shadow — a box throws an ugly hard directional slab. The plinth is
    // grounded by GTAO at the subject↔plinth contact instead, and still catches
    // the subject's shadow on its top face.
    this.pedestal.castShadow = false;
    this.pedestal.receiveShadow = true;
    this.pedestal.visible = false;
    this.scene.add(this.ground, this.pedestal);

    // Wireframe overlay shares the display geometry; toggled with "w".
    this.wireframe.material = this.wireMaterial;
    this.wireframe.visible = false;
    this.subjectRoot.add(this.wireframe);
    this.scene.add(this.subjectRoot);

    this.buildPipeline();

    window.addEventListener('resize', this.onResize);
    document.addEventListener('visibilitychange', this.onVisibility);
    // iOS standalone (home-screen) apps settle their viewport AFTER load and
    // often skip the window resize event entirely, leaving a stale canvas
    // size (the render centre then sits at the visible bottom edge). A
    // ResizeObserver on the container fires on the actual box change, no
    // matter which events the platform forgot to send.
    this.containerObserver = new ResizeObserver(() => this.onResize());
    this.containerObserver.observe(container);
    // Input: a pointer over the view (hovering included: the gizmo and the
    // figure's balls light up under it), the wheel, a key, or a control
    // moved in a panel. Each wakes a paced desktop loop at once and starts
    // a still frame's wait over (onActivity).
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel']) {
      this.container.addEventListener(type, this.onActivity, { capture: true, passive: true });
    }
    window.addEventListener('keydown', this.onActivity, { capture: true, passive: true });
    document.addEventListener('input', this.onActivity, { capture: true, passive: true });
    document.addEventListener('change', this.onActivity, { capture: true, passive: true });

    // Tap-to-focus: a brief reticle flashed at a double-click / double-tap pick.
    this.reticle = document.createElement('div');
    this.reticle.className = 'focus-reticle';
    this.container.appendChild(this.reticle);
    // Capture on the container so these run ahead of OrbitControls' canvas
    // handler and keep seeing the pointer even while it holds pointer capture.
    // They only track presses to spot a double-click / double-tap (tap-to-focus);
    // a single press or a drag passes straight through and orbits as normal.
    this.container.addEventListener('pointerdown', this.onPickPointer, true);
    this.container.addEventListener('pointermove', this.onTapMove, true);
    this.container.addEventListener('pointerup', this.onTapEnd, true);
    this.container.addEventListener('pointercancel', this.onTapCancel, true);
    // No touch on the canvas may start one of iOS's own gestures. A finger
    // or Pencil held still arms the long press (callout, loupe, drag lift)
    // at about 450ms whatever the CSS says, and Safari then cancels the
    // touch - which ends a press held on the model, or on an armature ball
    // before it is dragged, as if it had lifted (implementation notes,
    // WS6 round 6). Only the default goes: pointer events still arrive,
    // and nothing here relies on the click a touch would have synthesised.
    this.renderer.domElement.addEventListener('touchstart', preventTouchDefault, { passive: false });
  }

  /** Load the first frame, frame the subject, then start the render loop. */
  async boot(): Promise<void> {
    const start = clampOrdinal(
      this.manifest.defaults.frame,
      this.manifest.config.frameCount,
    );

    const geom = await this.streamer.ensure(start);
    this.display.geometry = geom;
    this.wireframe.geometry = geom;
    this.subjectRoot.add(this.display);
    this.displayedIndex = start;
    this.targetIndex = start;
    this.timeline.setFrame(start);

    // A project on real units stands on the fixed floor at 0 (its offset comes
    // with the presentation below); one from before real units keeps the
    // floor that follows its subject.
    this.floorY = this.manifestFloor();
    // The played scale (Set scale in the editor) before the fit, which
    // reads the frame's bounds through it.
    const shown = (this.manifest.presentation ?? {}) as Partial<StageState>;
    this.placeSubject(shown.scale, shown.lift);
    this.fitScene(geom);

    this.setMaterial(this.currentMode);
    // A published model that was painted carries COLOR_0, which the loader
    // hands back as a `color` attribute. Albedo then comes from the paint,
    // exactly as it did in sculpt mode (the fill IS the material colour, so
    // unpainted areas read as their material too), unless the look below
    // asks for a plain colour. materialsPBR does not exist here, so only
    // the colour half of the sculpt path switches on.
    this.materials.setModelVertexColors(!!geom.getAttribute('color'));
    this.lighting.applyPreset(this.manifest.defaults.lightingPreset);
    // A saved custom rig (set in the editor) overrides the preset.
    if (this.manifest.lighting) {
      this.lighting.applyState(this.manifest.lighting as LightingState);
    }
    if (this.manifest.material) {
      this.materials.applyMaterialState(this.manifest.material as MaterialState);
    }
    if (this.manifest.environment) {
      const env = this.manifest.environment as EnvState;
      // Load the HDRI before revealing the model, so it appears already lit by it
      // rather than popping in a frame or two later.
      if (env.id) this.onStatus?.('Loading environment…');
      await this.environment.applyState(env);
    }
    if (this.manifest.ao) {
      this.setAO(this.manifest.ao as AOState);
    }
    if (this.manifest.camera.dof) {
      const d = this.manifest.camera.dof;
      this.setDoF(d);
      // Restore a saved tap-to-focus lock (after setDoF, which clears it).
      if (d.focusPoint) {
        this.dofFocusPoint = new Vector3(d.focusPoint[0], d.focusPoint[1], d.focusPoint[2]);
      }
    }
    if (this.manifest.presentation) {
      this.applyStageState(this.manifest.presentation as StageState);
    }
    // Keep the HDRI orientation in sync with the (possibly saved) rig rotation.
    this.environment.setRotation(this.lighting.getRigRotation());

    this.streamer.setPlayhead(start);
    this.onFrame?.(start);

    // Start playback pre-buffered: hold the clock until a short run of frames
    // is resident, so slow sources begin smoothly instead of sticking on the
    // first frame while the playhead silently runs ahead.
    if (this.timeline.playing && this.manifest.config.frameCount > 1) {
      this.setBuffering(true);
    }

    this.timer.update(); // establish the delta baseline before the first frame
    this.loop();
  }

  // --- transport / commands used by the UI panel -------------------------

  togglePlay(): void {
    this.timeline.togglePlay();
    this.onPlayStateChange?.(this.timeline.playing);
  }

  play(): void {
    this.timeline.play();
    this.onPlayStateChange?.(true);
  }

  pause(): void {
    this.timeline.pause();
    this.onPlayStateChange?.(false);
  }

  step(delta: number): void {
    if (delta >= 0) this.timeline.stepForward();
    else this.timeline.stepBack();
  }

  setFps(fps: number): void {
    this.timeline.setFps(fps);
  }

  setLoop(loop: boolean): void {
    this.timeline.setLoop(loop);
  }

  /** Play another stage list (the owner's Stage editing them); the manifest's follows. */
  setStages(stages: StageEntry[]): void {
    this.manifest.stages = stages.map((s) => ({ ...s }));
    this.timeline.setStages(this.manifest.stages);
  }

  /** Scrub to a frame ordinal: prioritise it, holding the nearest resident. */
  scrubTo(ordinal: number): void {
    this.timeline.pause();
    this.timeline.setFrame(ordinal);
    this.onPlayStateChange?.(false);
  }

  /** Jump to a frame ordinal without changing play state (stage jumps). */
  jumpTo(ordinal: number): void {
    this.timeline.setFrame(ordinal);
  }

  // --- playback buffering ------------------------------------------------

  /** True while a playing timeline is stalled waiting for frames to decode. */
  isBuffering(): boolean {
    return this.buffering;
  }

  /** True when the frame the playhead wants isn't decoded yet (pill state). */
  isAwaitingFrame(): boolean {
    return this.buffering || !this.streamer.has(this.timeline.frameIndex());
  }

  /** Resident frame runs (inclusive ordinals), for the transport buffer bar. */
  getBufferedRanges(): Array<[number, number]> {
    return this.streamer.bufferedRanges();
  }

  /**
   * Per-tick stall decision. Playing into a non-resident frame starts a stall;
   * it ends once PLAYBACK_MIN_BUFFER consecutive frames from the playhead are
   * resident (clamped at the sequence end — the last frames need only
   * themselves). Pausing always clears the stall.
   */
  private updateBuffering(): boolean {
    if (!this.timeline.playing) {
      this.setBuffering(false);
      return false;
    }
    const target = this.timeline.frameIndex();
    const need = Math.min(PLAYBACK_MIN_BUFFER, this.timeline.frameCount - target);
    if (this.buffering) {
      let run = 0;
      while (run < need && this.streamer.has(target + run)) run++;
      if (run >= need) this.setBuffering(false);
    } else if (!this.streamer.has(target)) {
      this.setBuffering(true);
    }
    return this.buffering;
  }

  private setBuffering(buffering: boolean): void {
    if (this.buffering === buffering) return;
    this.buffering = buffering;
    this.onBufferingChange?.(buffering);
  }

  setMaterial(mode: string): void {
    if (!this.materials.has(mode)) return;
    this.currentMode = mode;
    this.display.material = this.materials.get(mode);
    for (const extra of this.sculptExtras) extra.material = this.display.material;
    this.applyToneMapping();
    // The ground/shadow/pedestal follow the chosen Ground option, not the
    // material's shading — so matcap renders keep the stage too.
    this.updateStage();
    this.invalidate();
  }

  /** The chosen output grade (lit modes; matcap always renders ungraded). */
  private toneMappingId: ToneMappingId = 'cinematic';

  getToneMapping(): ToneMappingId {
    return this.toneMappingId;
  }

  /** Pick the output grade (Render panel; rides the saved look). */
  setToneMapping(id: ToneMappingId): void {
    // Own keys only: `in` also finds what every object inherits, and a
    // saved "__proto__" went on to the renderer as a tone mapping. (Not
    // Object.hasOwn, which the older iPadOS Safari lacks.)
    if (typeof id !== 'string' || !Object.prototype.hasOwnProperty.call(TONE_MAPPINGS, id)) return;
    this.toneMappingId = id;
    this.applyToneMapping();
    this.invalidate();
  }

  /**
   * Push the effective grade into the renderer. A matcap is display-
   * referred art - its shading was already graded by whoever painted it,
   * and running it through ACES a second time halved its brightness and
   * greyed the highlights (measured against the source PNGs) - so matcap
   * mode always renders ungraded, whatever grade the look chose for the
   * lit modes. The sRGB output transform stays on either way.
   */
  private applyToneMapping(): void {
    const tm =
      this.currentMode === 'matcap' ? NoToneMapping : TONE_MAPPINGS[this.toneMappingId];
    if (this.renderer.toneMapping !== tm) {
      this.renderer.toneMapping = tm;
      if (this.pipeline) this.pipeline.needsUpdate = true; // output bakes the curve
    }
  }

  // --- extra sculpt subjects (multi-mesh: extractions, added objects) -----

  private readonly sculptExtras: Mesh[] = [];

  /**
   * Add a secondary sculpt mesh sharing the primary's material and flags.
   * `wire` supplies its edge lines for the wireframe overlay (see
   * sculptWires); without it the object simply has no wireframe.
   */
  addSculptExtra(geometry: BufferGeometry, matrix: Matrix4, wire?: () => BufferGeometry): Mesh {
    const mesh = new Mesh(geometry, this.display.material);
    mesh.castShadow = this.display.castShadow;
    mesh.receiveShadow = this.display.receiveShadow;
    mesh.userData.locked = 0; // the shared material reads it; never undefined
    mesh.userData.albedo = new Color(1, 1, 1); // and the albedo (setSculptAlbedo), likewise
    initSurfaceUserData(mesh);
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(matrix);
    mesh.matrixWorldNeedsUpdate = true;
    mesh.frustumCulled = false; // over-allocated sculpt arrays: bounds lie
    this.sculptExtras.push(mesh);
    this.scene.add(mesh);
    if (wire) this.attachWire(mesh, wire);
    this.invalidate();
    return mesh;
  }

  /** Hang a sculpt object's edge lines under its display mesh. */
  private attachWire(host: Mesh, provider: () => BufferGeometry): void {
    this.detachWire(host);
    const lines = new LineSegments(new BufferGeometry(), this.wireLineMaterial);
    lines.name = 'sculpt-wire';
    lines.frustumCulled = false;
    lines.visible = this.wireframeOn;
    host.add(lines);
    this.sculptWires.set(host, { lines, provider });
  }

  private detachWire(host: Mesh): void {
    const w = this.sculptWires.get(host);
    if (!w) return;
    host.remove(w.lines);
    // The geometry is the provider's (it shares the surface's positions),
    // so it is not disposed here.
    this.sculptWires.delete(host);
  }

  /** Give every sculpt wire its current edge lines, before a render. */
  private refreshSculptWires(): void {
    for (const w of this.sculptWires.values()) {
      const g = w.provider();
      if (w.lines.geometry !== g) w.lines.geometry = g;
    }
  }

  /**
   * Take in a mesh built elsewhere (the armature's skinned figure): it
   * draws with the current material and follows every material swap like
   * the sculpt extras do, and removeSculptExtra takes it out again.
   */
  adoptMesh(mesh: Mesh): void {
    mesh.material = this.display.material;
    mesh.castShadow = this.display.castShadow;
    mesh.receiveShadow = this.display.receiveShadow;
    if (mesh.userData.locked === undefined) mesh.userData.locked = 0;
    if (mesh.userData.albedo === undefined) mesh.userData.albedo = new Color(1, 1, 1);
    initSurfaceUserData(mesh);
    this.sculptExtras.push(mesh);
    this.scene.add(mesh);
    this.invalidate();
  }

  setSculptExtraMatrix(mesh: Mesh, matrix: Matrix4): void {
    mesh.matrix.copy(matrix);
    mesh.matrixWorldNeedsUpdate = true;
    this.invalidate();
  }

  removeSculptExtra(mesh: Mesh): void {
    const i = this.sculptExtras.indexOf(mesh);
    if (i >= 0) this.sculptExtras.splice(i, 1);
    this.highlightSculpt(mesh, false);
    this.detachWire(mesh);
    this.scene.remove(mesh);
    this.invalidate();
  }

  /**
   * Selection highlight for a sculpt object (owner call: the thin outline
   * disappeared on a big smooth shape): a translucent wash of the accent
   * colour over the whole visible surface, plus a wider inverted-hull rim
   * around the silhouette. Both are children of the object's display mesh,
   * so they follow its matrix for free and share its geometry. 'primary'
   * is the active object's own display; the others are the extras' handles.
   */
  private readonly sculptOutlines = new Map<Mesh, Mesh>();
  private outlineMaterial: MeshBasicNodeMaterial | null = null;
  private washMaterial: MeshBasicNodeMaterial | null = null;

  highlightSculpt(target: Mesh | 'primary', on: boolean): void {
    this.invalidate();
    const host = target === 'primary' ? this.display : target;
    const existing = this.sculptOutlines.get(host);
    if (!on) {
      if (existing) {
        host.remove(existing);
        this.sculptOutlines.delete(host);
      }
      return;
    }
    if (existing) return;
    if (!this.outlineMaterial || !this.washMaterial) {
      const rim = new MeshBasicNodeMaterial();
      rim.color.set('#c87049');
      rim.side = BackSide;
      rim.transparent = true;
      rim.opacity = 0.95;
      rim.depthWrite = false;
      // Pushed out along the normal, not scaled about the origin: the rim
      // is the same width everywhere, whatever shape the object.
      rim.positionNode = positionLocal.add(normalLocal.mul(float(0.028)));
      this.outlineMaterial = rim;
      // The wash sits a hair above the surface so it wins the depth test
      // against the object it covers, and only where that surface faces
      // the camera - the hidden side never bleeds through.
      const wash = new MeshBasicNodeMaterial();
      wash.color.set('#c87049');
      wash.side = FrontSide;
      wash.transparent = true;
      wash.opacity = 0.28;
      wash.depthWrite = false;
      wash.positionNode = positionLocal.add(normalLocal.mul(float(0.004)));
      this.washMaterial = wash;
    }
    const outline = new Mesh(host.geometry, this.outlineMaterial);
    outline.frustumCulled = false;
    outline.castShadow = false;
    outline.receiveShadow = false;
    outline.name = 'sculpt-outline';
    const wash = new Mesh(host.geometry, this.washMaterial);
    wash.frustumCulled = false;
    wash.castShadow = false;
    wash.receiveShadow = false;
    wash.name = 'sculpt-wash';
    // The wash draws after the rim so the rim never tints through it.
    outline.renderOrder = 1;
    wash.renderOrder = 2;
    outline.add(wash);
    host.add(outline);
    this.sculptOutlines.set(host, outline);
  }

  /** Whether an object carries the selection highlight (tests read this). */
  isSculptHighlighted(target: Mesh | 'primary'): boolean {
    return this.sculptOutlines.has(target === 'primary' ? this.display : target);
  }

  /**
   * An object's own albedo, which the shared sculpt material multiplies its
   * paint by: per display mesh, read off userData as the lock is. `hex` is sRGB.
   */
  setSculptAlbedo(target: Mesh | 'primary', hex: string): void {
    const host = target === 'primary' ? this.display : target;
    const c = new Color(hexColor(hex, '#ffffff')); // sRGB in, linear held
    const was = host.userData.albedo as Color | undefined;
    if (was && was.r === c.r && was.g === c.g && was.b === c.b) return;
    host.userData.albedo = c;
    this.invalidate();
  }

  /**
   * An object's own clear coat and subsurface values, which the shared sculpt material reads off each display
   * mesh as it does the albedo. Absent values are off (0), so an object with none looks as it always did.
   */
  setSculptSurface(target: Mesh | 'primary', values: Partial<SurfaceValues>): void {
    const host = target === 'primary' ? this.display : target;
    const u = host.userData;
    const unit = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
    const cc = unit(values.clearcoat);
    const ccr = typeof values.clearcoatRoughness === 'number' ? unit(values.clearcoatRoughness) : DEFAULT_COAT_ROUGHNESS;
    const ss = unit(values.subsurface);
    const tint = new Color(hexColor(values.subsurfaceColor, DEFAULT_SUBSURFACE_COLOR));
    const was = u.subsurfaceColor as Color | undefined;
    if (u.clearcoat === cc && u.clearcoatRoughness === ccr && u.subsurface === ss && was && was.equals(tint)) return;
    u.clearcoat = cc;
    u.clearcoatRoughness = ccr;
    u.subsurface = ss;
    u.subsurfaceColor = tint;
    this.invalidate();
  }

  /**
   * A locked object draws as if fully masked (the darken the mask uses),
   * so the outliner padlock can be seen in the viewport. Per object, read
   * by the shared sculpt material off each display mesh's userData.
   */
  setSculptLocked(target: Mesh | 'primary', locked: boolean): void {
    const host = target === 'primary' ? this.display : target;
    host.userData.locked = locked ? 1 : 0;
    this.invalidate();
  }

  /**
   * Show or hide the PRIMARY sculpt subject (outliner eye on the active
   * object; the extras carry their own `.visible`). Sculpt mode must restore
   * this on unmount - the viewer side never hides its display itself.
   */
  setSculptVisible(visible: boolean): void {
    this.display.visible = visible;
    this.invalidate();
  }

  /** Whether the primary subject is shown (setSculptVisible). */
  isSculptVisible(): boolean {
    return this.display.visible;
  }

  /** The box the stage is fitted to now (fitSubject): a copy, to read or to put back. */
  subjectBounds(): Box3 {
    return this.subjectBox.clone();
  }

  /**
   * Size the stage - ground, pedestal, shadow, AO radius - to a world box,
   * and frame it. enterSculpt does this for sculpt mode; a mode that brings
   * its own subject (the armature's figure) calls it directly, or the stage
   * stays sized to whatever the boot manifest's placeholder was.
   */
  fitSubject(box: Box3, frame = true): void {
    this.fitSubjectBounds(box, frame);
  }

  /** Sculpt SSAO knobs (WS4 palette): cavity strength and tap radius (px). */
  setSculptAO(state: { strength?: number; radius?: number; softness?: number }): void {
    if (typeof state.strength === 'number') this.cavityStrengthU.value = state.strength;
    if (typeof state.radius === 'number') this.sculptAoRadiusU.value = state.radius;
    if (typeof state.softness === 'number') this.cavitySoftU.value = state.softness;
    this.invalidate();
  }

  getSculptAO(): { strength: number; radius: number; softness: number } {
    return { strength: this.cavityStrengthU.value, radius: this.sculptAoRadiusU.value, softness: this.cavitySoftU.value };
  }

  /**
   * Save the current lights as a rig under a name, with its picture. The Lighting panel's browse
   * button opens the library; this is the save the library's Mine group lists (owner, 2026-12-12).
   */
  saveRig(name: string): SavedRig | null {
    const kept = this.lighting.saveRig(name);
    if (kept) void makeRigThumb(this, kept);
    return kept;
  }

  getMaterial(): string {
    return this.currentMode;
  }

  // --- stage (ground: off / shadow / floor / pedestal) ------------------

  setGround(mode: GroundMode): void {
    this.groundMode = this.floorY !== null && mode === 'pedestal' ? 'floor' : mode;
    this.layoutStage(); // the pedestal changes the ground height
    this.updateStage();
    this.invalidate();
  }

  getGround(): GroundMode {
    return this.groundMode;
  }

  /**
   * Fix the ground at world height `y` plus the Floor offset - 0 in a
   * scene on real units, the soles of Armature's figure (0 for every
   * mannequin) - or let it follow the subject again (null), as a scene
   * from before real units has it. Fixed, it is not moved or sized by the
   * subject's box, and a pedestal - which would lower it - becomes the
   * floor.
   */
  lockFloor(y: number | null): void {
    this.floorY = y;
    this.applyAoRadius(); // a length on real units, a share of the subject without
    if (y !== null && this.groundMode === 'pedestal') this.groundMode = 'floor';
    this.layoutStage();
    this.updateStage();
    this.invalidate();
  }

  /** The ground's fixed base (before the offset), or null when it follows the subject. */
  lockedFloor(): number | null {
    return this.floorY;
  }

  /**
   * The floor the booted project asks for: fixed at 0 when it is on real
   * units, else null (it follows the subject). A mode that held the floor
   * its own way gives it back to this on the way out.
   */
  manifestFloor(): number | null {
    return this.manifest.units ? 0 : null;
  }

  /**
   * Mark the booted project's units (Set scale in the editor): on 'cm' its
   * floor stands fixed at 0, as a project published on real units has it.
   */
  setUnits(units: Units | null): void {
    this.manifest.units = units;
    this.lockFloor(this.manifestFloor());
  }

  /** Where a fixed floor is - its base plus the Floor offset - or null when it follows the subject. */
  floorHeight(): number | null {
    return this.floorY === null ? null : this.floorY + this.floorOffset;
  }

  /** Raise or lower the fixed floor (the Floor offset control), in centimetres. */
  setFloorOffset(cm: number): void {
    if (!finite(cm)) return;
    this.floorOffset = Math.min(FLOOR_OFFSET_LIMIT, Math.max(-FLOOR_OFFSET_LIMIT, cm));
    this.layoutStage();
    this.invalidate();
  }

  getFloorOffset(): number {
    return this.floorOffset;
  }

  /** Cycle off → shadow → floor → pedestal → off (hotkey "g"); no pedestal while the floor is held. */
  cycleGround(): void {
    const order: GroundMode[] = this.floorY !== null ? ['off', 'shadow', 'floor'] : ['off', 'shadow', 'floor', 'pedestal'];
    this.setGround(order[(order.indexOf(this.groundMode) + 1) % order.length]);
  }

  // Stage-surface PBR — applied to both the floor and pedestal materials (only
  // one is ever shown, so they read as a single material in the panel).
  setStageColor(hex: string): void {
    // Normalised on the way in: the value reaches a panel swatch's style.
    hex = hexColor(hex, this.stageColor);
    this.stageColor = hex;
    this.floorMaterial.color.set(hex);
    this.pedestalMaterial.color.set(hex);
    this.invalidate();
  }

  setStageRoughness(value: number): void {
    this.stageRoughness = value;
    this.floorMaterial.roughness = value;
    this.pedestalMaterial.roughness = value;
    this.invalidate();
  }

  setStageMetalness(value: number): void {
    this.stageMetalness = value;
    this.floorMaterial.metalness = value;
    this.pedestalMaterial.metalness = value;
    this.invalidate();
  }

  /** Scale the pedestal's base (width/depth only); the height is unaffected. */
  setPedestalScale(value: number): void {
    this.pedestalScale = value;
    this.layoutStage();
    this.invalidate();
  }

  getStageState(): StageState {
    return {
      ground: this.groundMode,
      color: this.stageColor,
      roughness: this.stageRoughness,
      metalness: this.stageMetalness,
      pedestalScale: this.pedestalScale,
      floorOffset: this.floorOffset,
      // Only where it says something: a look from Sculpt or Armature, and
      // a project played as it was made, carry none.
      ...(!this.inSculpt && (this.subjectScale !== 1 || this.subjectLift !== 0)
        ? { scale: this.subjectScale, lift: this.subjectLift }
        : {}),
    };
  }

  /**
   * Set scale for a project's frames (the editor's banner): every frame
   * played `scale` times its size about the origin, then lifted `lift`
   * centimetres, and the stage, the light fit and the view refitted to the
   * result, keeping the view's angle. Kept by getStageState for Save look.
   */
  setSubjectTransform(scale: number, lift: number): void {
    this.placeSubject(scale, lift);
    this.fitSubjectBounds(this.playedBounds(this.display.geometry), true, true);
  }

  getSubjectTransform(): { scale: number; lift: number } {
    return { scale: this.subjectScale, lift: this.subjectLift };
  }

  /**
   * The current frame's own bounds, before the played scale: what Set
   * scale measures the model by.
   */
  frameLocalBounds(): Box3 {
    const geom = this.display.geometry;
    geom.computeBoundingBox();
    return (geom.boundingBox ?? new Box3()).clone();
  }

  /** Put the scale and lift on the frames' parent, clamped; identity while Sculpt holds the display. */
  private placeSubject(scale: unknown, lift: unknown): void {
    this.subjectScale = finite(scale) && scale > 0 ? Math.min(SUBJECT_SCALE_MAX, Math.max(SUBJECT_SCALE_MIN, scale)) : 1;
    this.subjectLift = finite(lift) ? Math.min(SUBJECT_LIFT_LIMIT, Math.max(-SUBJECT_LIFT_LIMIT, lift)) : 0;
    this.syncSubjectRoot();
  }

  private syncSubjectRoot(): void {
    const s = this.inSculpt ? 1 : this.subjectScale;
    this.subjectRoot.scale.setScalar(s);
    this.subjectRoot.position.set(0, this.inSculpt ? 0 : this.subjectLift, 0);
    this.subjectRoot.updateMatrixWorld(true);
    this.invalidate();
  }

  /**
   * The frame on screen as a welded triangle mesh in world units, as the
   * viewer plays it (through the played scale and lift) and standing on the
   * fixed floor of a project on real units (the floor taken as height 0,
   * where a new Sculpt scene has its own), for New sculpt from this. The
   * quantised frame is read through its attributes, so it keeps the file's
   * own resolution. Null when there is no geometry to take.
   */
  frameSnapshot(): { positions: Float32Array; indices: Uint32Array; units: Units | null } | null {
    const geom = this.display.geometry;
    const pos = geom.getAttribute('position');
    if (!pos || pos.count < 3) return null;
    const index = geom.getIndex();
    const corners = index ? index.count : pos.count;
    this.subjectRoot.updateMatrix();
    const m = this.subjectRoot.matrix;
    const floor = this.floorHeight() ?? 0;
    const welded = new Map<string, number>();
    const out: number[] = [];
    const idx: number[] = [];
    const v = new Vector3();
    const map = (i: number): number => {
      v.fromBufferAttribute(pos, i).applyMatrix4(m);
      v.y -= floor;
      const key = `${Math.round(v.x * 1e4)},${Math.round(v.y * 1e4)},${Math.round(v.z * 1e4)}`;
      let at = welded.get(key);
      if (at === undefined) {
        at = out.length / 3;
        welded.set(key, at);
        out.push(v.x, v.y, v.z);
      }
      return at;
    };
    for (let c = 0; c + 2 < corners; c += 3) {
      const a = map(index ? index.getX(c) : c);
      const b = map(index ? index.getX(c + 1) : c + 1);
      const d = map(index ? index.getX(c + 2) : c + 2);
      if (a === b || b === d || d === a) continue;
      idx.push(a, b, d);
    }
    if (!idx.length) return null;
    return { positions: new Float32Array(out), indices: new Uint32Array(idx), units: this.manifest.units };
  }

  /** A frame geometry's bounds in the world: through the played scale and lift. */
  private playedBounds(geom: BufferGeometry): Box3 {
    geom.computeBoundingBox();
    const box = (geom.boundingBox ?? new Box3()).clone();
    if (box.isEmpty()) return box;
    this.subjectRoot.updateMatrix();
    return box.applyMatrix4(this.subjectRoot.matrix);
  }

  applyStageState(state: Partial<StageState>): void {
    // Each value only when it is what it says: stage records come from
    // files and manifests as well as from this app.
    if (typeof state.color === 'string') this.setStageColor(state.color);
    if (finite(state.roughness)) this.setStageRoughness(Math.min(1, Math.max(0, state.roughness)));
    if (finite(state.metalness)) this.setStageMetalness(Math.min(1, Math.max(0, state.metalness)));
    if (finite(state.pedestalScale) && state.pedestalScale > 0) this.pedestalScale = state.pedestalScale;
    // A look from before the control has none, and its floor is at 0.
    const offset = finite(state.floorOffset) ? state.floorOffset : 0;
    this.floorOffset = Math.min(FLOOR_OFFSET_LIMIT, Math.max(-FLOOR_OFFSET_LIMIT, offset));
    if (GROUND_MODES.includes(state.ground as GroundMode)) {
      this.groundMode = this.floorY !== null && state.ground === 'pedestal' ? 'floor' : state.ground!;
    }
    this.layoutStage();
    this.updateStage();
    this.invalidate();
  }

  /**
   * Drive the ground material and pedestal visibility from the Ground mode:
   * 'floor' shows the fading floor, 'shadow' the shadow-catcher, 'pedestal' the
   * plinth with no ground catcher (GTAO grounds the subject↔plinth contact),
   * 'off' hides everything. Shadows are always cast (constructor + Lighting): the
   * stage only swaps the receiver, never the shadow pass. Toggling shadow-casting
   * at runtime rebuilds the WebGPU shadow-map targets and leaves the node
   * pipeline holding a stale (null) shadow texture, so with the ground 'off' we
   * keep casting — there's simply no receiver, hence no visible ground shadow.
   */
  private updateStage(): void {
    const mode = this.groundMode;

    if (mode === 'floor') {
      this.ground.material = this.floorMaterial;
      this.ground.visible = true;
    } else if (mode === 'shadow') {
      this.ground.material = this.shadowMaterial;
      this.ground.visible = true;
    } else {
      this.ground.visible = false;
    }
    this.pedestal.visible = mode === 'pedestal';
  }

  /** How much wider than the floor's plane the ground is drawn: the shadow catcher is wider, so its shadow can fade out. */
  private groundGrow(): number {
    return this.groundMode === 'shadow' ? SHADOW_GROUND_GROW : 1;
  }

  /** Size + position the ground plane and pedestal to the current subject. */
  private layoutStage(): void {
    const size = this.subjectBox.getSize(new Vector3());
    const center = this.subjectBox.getCenter(new Vector3());
    const baseY = this.subjectBox.min.y;
    const baseFootprint = Math.max(size.x, size.z, 1e-3) * PEDESTAL_FOOTPRINT;

    // Pedestal: a column under the subject, top flush with the subject base. The
    // height tracks the unscaled base (a consistent column shape); the Pedestal
    // width slider scales the footprint (width/depth) only, leaving height alone.
    const pedH = baseFootprint * PEDESTAL_HEIGHT;
    const footprint = baseFootprint * this.pedestalScale;
    this.pedestal.geometry.dispose();
    this.pedestal.geometry = new BoxGeometry(footprint, pedH, footprint);
    this.pedestal.position.set(center.x, baseY - pedH / 2, center.z);

    if (this.floorY !== null) {
      // Fixed (lockFloor): its own size, from the camera (layoutHeldFloor).
      this.heldFloorRadius = 0;
      this.layoutHeldFloor();
      return;
    }
    this.controls.setFarFloor(0);
    // Ground sits at the foot of whatever stands on it (the pedestal, or the
    // subject directly). A large span so the shadow-catcher reaches the shadows.
    const standY = this.groundMode === 'pedestal' ? baseY - pedH : baseY;
    const span =
      this.groundMode === 'shadow' ? Math.max(size.x, size.z, 1e-3) * SHADOW_GROUND_OF_SIZE : Math.max(size.x, size.z) * 12 + 1;
    this.ground.scale.set(span, span, 1);
    this.ground.position.set(center.x, standY - size.y * 0.001, center.z);
  }

  /**
   * The fixed floor: at its height, centred on the origin, its fade as
   * wide as FIXED_FLOOR_RADIUS or as the camera's distance asks, whichever
   * is more. Run once a frame (refitShadows) as well as on a layout, since
   * a dolly changes the extent; a frame whose extent moved by less than a
   * percent writes nothing. It sits a hair under its height, so a sole
   * planted on it does not flicker through.
   */
  private layoutHeldFloor(): void {
    const y = this.floorHeight();
    if (y === null) return;
    if (this.groundMode === 'shadow' && !this.subjectBox.isEmpty()) {
      // The shadow ground is sized from the subject and lies under it, as layoutStage's does
      // (SHADOW_GROUND_OF_SIZE), at the held height; Floor keeps its floor sized from the camera.
      const size = this.subjectBox.getSize(new Vector3());
      const centre = this.subjectBox.getCenter(new Vector3());
      const span = Math.max(size.x, size.z, 1e-3) * SHADOW_GROUND_OF_SIZE;
      const cam = this.camera.position;
      // The far plane reaches past the plane's far edge, where its shadow has faded (SHADOW_FADE_OUTER of its span).
      this.controls.setFarFloor(Math.hypot(cam.x - centre.x, cam.z - centre.z) + span * SHADOW_FADE_OUTER + Math.abs(cam.y - y));
      // Laid out again only when what it is sized from changes, so a frame that moves the camera does nothing here.
      const key = `${span} ${centre.x} ${centre.z} ${y}`;
      if (key === this.heldShadowKey) return;
      this.heldShadowKey = key;
      this.heldFloorRadius = 0;
      this.ground.scale.set(span, span, 1);
      this.ground.position.set(centre.x, y - FIXED_FLOOR_SINK, centre.z);
      this.invalidate();
      return;
    }
    this.heldShadowKey = '';
    const radius = Math.max(FIXED_FLOOR_RADIUS, this.controls.targetDistance() * FIXED_FLOOR_OF_DISTANCE);
    // The clip planes follow the subject; the floor must not be cut short
    // by them, so the far plane reaches past the disc's farthest edge.
    // (The shadow catcher is wider than the floor's disc, and its fade is part of what is seen.)
    const reach = this.groundMode === 'shadow' ? (radius / GROUND_FADE_OUTER) * this.groundGrow() * SHADOW_FADE_OUTER : radius;
    this.controls.setFarFloor(Math.hypot(this.camera.position.x, this.camera.position.z) + reach + Math.abs(this.camera.position.y - y));
    if (Math.abs(radius - this.heldFloorRadius) <= this.heldFloorRadius * 0.01) {
      if (this.ground.position.y === y - FIXED_FLOOR_SINK) return;
    } else {
      this.heldFloorRadius = radius;
      const span = (radius / GROUND_FADE_OUTER) * this.groundGrow();
      this.ground.scale.set(span, span, 1);
    }
    this.ground.position.set(0, y - FIXED_FLOOR_SINK, 0);
    this.invalidate();
  }

  /** Rotate the whole lighting environment — directional rig + HDRI — together. */
  setRigRotation(deg: number): void {
    this.lighting.setRigRotation(deg);
    this.environment.setRotation(deg);
    this.invalidate();
  }

  /** AO is available once the node pipeline built (it always does on WebGPU). */
  aoAvailable(): boolean {
    return this.aoNode !== null;
  }

  /** Smoothed frames-per-second (the frame meter). */
  getFps(): number {
    return this.fps;
  }

  /**
   * Whether the GPU can be timed here, settled once: WebGPU keeps
   * trackTimestamp only when the adapter has the timestamp-query feature,
   * and WebGL needs its timer-query extension. Either way tracking goes off
   * until the meter asks for it (setGpuTiming): every pass would otherwise
   * write timestamps nobody reads, until the query pool filled.
   */
  private setUpTiming(): void {
    const b = this.renderer.backend as { trackTimestamp?: boolean; isWebGPUBackend?: boolean; disjoint?: unknown };
    this.gpuTimestamps = b.trackTimestamp === true && (b.isWebGPUBackend === true || !!b.disjoint);
    b.trackTimestamp = false;
  }

  /**
   * Count what the renderer builds and allocates, at the backend, where
   * every node build, shader module, pipeline, texture, geometry buffer and
   * bind group is made. Fast frames promise none of these from pen-down to
   * pen-up, so the first dab never waits on a compile, and these counts are
   * how that is checked, by the latency suite and on the meter. A wrapper
   * around each call and an increment; nothing else.
   */
  private instrumentBackend(): void {
    const be = this.renderer.backend as unknown as Record<string, unknown>;
    const count = (method: string, key: keyof RenderCounters): void => {
      const fn = be[method];
      if (typeof fn !== 'function') return;
      be[method] = (...args: unknown[]): unknown => {
        this.counters[key]++;
        return (fn as (...a: unknown[]) => unknown).apply(be, args);
      };
    };
    count('createNodeBuilder', 'nodeBuilds');
    count('createProgram', 'programs');
    count('createRenderPipeline', 'pipelines');
    count('createTexture', 'textures');
    count('createAttribute', 'buffers');
    count('createIndexAttribute', 'buffers');
    count('createStorageAttribute', 'buffers');
    count('createBindings', 'bindGroups');
    // A shadow map is drawn by a render with its light's shadow camera,
    // which nothing else renders with, so that is where they are counted.
    const render = this.renderer.render.bind(this.renderer);
    this.renderer.render = (scene, camera) => {
      const id = this.lighting.shadowIdOf(camera);
      if (id) {
        this.shadowRenders[id]++;
        // The light's shadow material is the scene's override during its
        // pass (three keeps it privately): kept for refreshShadowPasses.
        const m = (scene as Scene).overrideMaterial as (Material & { isShadowPassMaterial?: boolean }) | null;
        if (m?.isShadowPassMaterial) this.shadowPassMaterials.set(id, m);
      }
      render(scene, camera);
    };
  }

  /** Each light's shadow-pass material, as last seen drawing its map. */
  private readonly shadowPassMaterials = new Map<AnyLightId, Material>();

  /**
   * Have the shadow passes rebuild what they draw each object with, where
   * that has changed: after the sculpt colour node is rebuilt (Materials.
   * onColorNodeChange), Shift+F's poly group colours above all.
   *
   * Three's shadow pass draws every object with the light's own shadow
   * material, building it per object with the source material's colorNode
   * folded in (its alpha), and checks that build again only when the
   * SHADOW material's version moves. A rebuilt sculpt material leaves it
   * alone, so the shadow pass kept a shader that read the `groupColor`
   * attribute after Shift+F had taken the colours off and the attribute
   * away: under WebGPU every shadow draw of the model then failed
   * validation ("Vertex buffer slot 2 required by ShadowMaterial was not
   * set"), the whole shadow pass with it, and the key's map stayed as it
   * was while the light moved on (Sculpt's rig follows the view), so the
   * model went dark until a shadow toggle built the passes afresh. WebGL
   * draws a missing attribute as zeros and never showed it.
   *
   * Moving the version makes each of the pass's objects compare its cache
   * key (which names the geometry's attributes) once: those whose key is
   * the same carry on, the changed one is rebuilt. Nothing else is built.
   */
  refreshShadowPasses(): void {
    for (const m of this.shadowPassMaterials.values()) m.needsUpdate = true;
    this.invalidate();
  }

  /** Builds and allocations since boot (a copy). */
  renderCounters(): RenderCounters {
    return { ...this.counters };
  }

  /**
   * The background picture (BackgroundPlate): the frames it was drawn for since boot, and what the
   * last one did - the sigma of its Gaussian in pixels, the size it ran at (0 full, 1 half...), the
   * passes drawn, and which map it came from.
   */
  plateInfo(): { frames: number; sigmaPx: number; level: number; passes: number; map: '2k' | '1k' | null } {
    const n = this.plateNode;
    return {
      frames: n?.frames ?? 0,
      sigmaPx: n?.last.sigmaPx ?? 0,
      level: n?.last.level ?? 0,
      passes: n?.last.passes ?? 0,
      map: this.environment.backgroundMap(),
    };
  }

  /** Passes drawn since boot: GTAO, its denoise, and each light's shadow map. */
  passCounts(): { gtao: number; denoise: number; shadows: Record<AnyLightId, number> } {
    return { gtao: this.aoNode?.renders ?? 0, denoise: this.aoRttRenders, shadows: { ...this.shadowRenders } };
  }

  /**
   * Time the GPU while the meter is up. With timestamp queries every pass
   * gets two timestamp writes, read back once a frame (sampleGpu); without
   * them, on WebGPU, how long after submission the queue reports the frame
   * done stands in. Off, neither runs.
   */
  setGpuTiming(on: boolean): void {
    if (this.gpuTiming === on) return;
    this.gpuTiming = on;
    if (this.gpuTimestamps) {
      (this.renderer.backend as { trackTimestamp?: boolean }).trackTimestamp = on;
    }
    if (!on) this.frameStats.clearGpu();
  }

  /** How the GPU is being timed, for the meter's GPU row. */
  gpuTimingSource(): 'timestamps' | 'submit' | null {
    if (this.gpuTimestamps) return 'timestamps';
    return (this.renderer.backend as { device?: unknown }).device ? 'submit' : null;
  }

  /**
   * After a frame's submission, while the meter is up: one timestamp read
   * back in flight at a time (three sums the passes of the newest frame in
   * the batch), and one wait on the queue, which also dates the GPU
   * finishing the frame that used an input event.
   */
  private sampleGpu(submittedAt: number, inputAt: number): void {
    if (this.gpuTimestamps && !this.timestampPending) {
      this.timestampPending = true;
      void this.renderer
        .resolveTimestampsAsync('render')
        .then((gpuMs) => {
          if (this.gpuTiming && typeof gpuMs === 'number' && gpuMs > 0) this.frameStats.noteGpu(gpuMs, 'timestamps');
        })
        .catch(() => undefined)
        .finally(() => {
          this.timestampPending = false;
        });
    }
    const device = (this.renderer.backend as { device?: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device;
    if (device && !this.donePending) {
      this.donePending = true;
      void device.queue
        .onSubmittedWorkDone()
        .then(() => {
          if (!this.gpuTiming) return;
          const done = performance.now();
          if (!this.gpuTimestamps) this.frameStats.noteGpu(done - submittedAt, 'submit');
          if (inputAt > 0) this.frameStats.noteReady(done - inputAt);
        })
        .catch(() => undefined)
        .finally(() => {
          this.donePending = false;
        });
    }
  }

  /**
   * A pointer handler did work for the coming frame (a stroke step, a pose
   * drag): its time, the event's timestamp and the vendored step's share.
   */
  noteInput(ms: number, eventTime: number, stepMs = 0): void {
    this.frameStats.noteInput(ms, eventTime, stepMs);
  }

  /** The point the camera orbits, without the copy getCameraState makes (per-frame callers). */
  orbitTarget(): Vector3 {
    return this.controls.controls.target;
  }

  /**
   * What the frames are doing now, for the meter and the tests: the kind of
   * interaction, whether the AO is held (a stroke) or drawn, how the fill
   * and rim shadows are scheduled, and the builds across the last
   * interaction.
   */
  frameMode(): {
    kind: InteractionKind | null;
    fast: boolean;
    ao: 'full' | 'held';
    shadows: 'all' | 'hold' | 'stagger';
    lastInteraction: RenderCounters | null;
  } {
    const fast = this.fastActive();
    const kind = fast ? this.interaction : null;
    const ao = this.aoNode?.skip ? 'held' : 'full';
    return {
      kind: this.interaction,
      fast,
      ao,
      shadows: kind === 'stroke' ? 'hold' : kind === 'move' ? 'stagger' : 'all',
      lastInteraction: this.lastInteractionDelta ? { ...this.lastInteractionDelta } : null,
    };
  }

  private gpuInfoCache: string | null = null;
  /** WebGPU never answered at boot and the viewer fell back to WebGL 2 (initRenderer). */
  private webgpuTimedOut = false;

  /**
   * The device actually rendering, so "slow for some reason" reports carry
   * the reason: the WebGPU adapter description, or for the WebGL2 fallback
   * the unmasked renderer string, which names software rasterizers
   * (SwiftShader, WARP, llvmpipe) and remote-desktop stand-ins outright.
   */
  private gpuDescription(): string {
    if (this.gpuInfoCache !== null) return this.gpuInfoCache;
    let info = '?';
    const b = this.renderer.backend as {
      isWebGPUBackend?: boolean;
      device?: { adapterInfo?: { vendor?: string; architecture?: string; description?: string } };
      gl?: WebGL2RenderingContext;
    };
    try {
      if (b.isWebGPUBackend && b.device) {
        info = describeAdapter(b.device.adapterInfo);
      } else if (b.gl) {
        const gl = b.gl;
        const ext = gl.getExtension('WEBGL_debug_renderer_info') as {
          UNMASKED_RENDERER_WEBGL: number;
        } | null;
        const raw = String(
          gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? '?',
        );
        // "ANGLE (vendor, device (id), backend)" -> the device part.
        const inner = raw.replace(/^ANGLE \((.*)\)$/, '$1');
        const parts = inner.split(', ');
        info = parts.length >= 2 ? parts[1] : inner;
      }
    } catch {
      info = '?';
    }
    if (info.length > 44) info = `${info.slice(0, 43)}…`;
    this.gpuInfoCache = info;
    return info;
  }

  /** One console note when the fallback landed on a software rasterizer. */
  warnIfSoftwareRendering(): void {
    const gpu = this.gpuDescription();
    if (isSoftwareRenderer(gpu)) {
      console.warn(
        `Bozzetto: software rendering detected (${gpu}). ` +
          'Check that hardware acceleration is enabled (chrome://settings/system) ' +
          'and see chrome://gpu; remote-desktop sessions often lack GPU access.',
      );
    }
  }

  /** The frame meter's numbers, about the last second. */
  frameSummary(): FrameSummary {
    return this.frameStats.summary();
  }

  /**
   * Live diagnostics for the frame meter (P): [label, value] rows. The
   * first rows say where the frame's time goes against the display's
   * budget and which side is short; the rest describe the renderer.
   */
  debugInfo(): Array<[string, string]> {
    const b = this.renderer.backend as { isWebGPUBackend?: boolean; isWebGLBackend?: boolean };
    const backend = b.isWebGPUBackend ? 'WebGPU' : b.isWebGLBackend ? 'WebGL2' : '?';
    const { w, h } = this.viewportSize();
    const rows: Array<[string, string]> = [];
    if (backend === 'WebGL2') {
      // Say WHY WebGPU was skipped: adapter refused (blocklist, software
      // rendering, remote desktop) vs a browser without the API.
      rows.push([
        'webgpu',
        this.webgpuTimedOut
          ? `no answer in ${WEBGPU_INIT_TIMEOUT_MS / 1000} s · see chrome://gpu`
          : 'gpu' in navigator
            ? 'no adapter · see chrome://gpu'
            : 'unsupported browser',
      ]);
    }
    const s = this.frameStats.summary();
    const budget = s.periodMs ? `${ms(s.periodMs)} ms` : '…';
    const gpuSource = this.gpuTimingSource();
    const gpu =
      s.gpuMs !== null
        ? s.gpuSource === 'timestamps'
          ? `${ms(s.gpuMs)} ms`
          : `≈ ${ms(s.gpuMs)} ms (submit to done)`
        : gpuSource
          ? 'measuring'
          : 'not available';
    const frame = `CPU ${ms(s.cpuMs)} · GPU ${s.gpuMs !== null ? `${s.gpuSource === 'timestamps' ? '' : '≈'}${ms(s.gpuMs)}` : '–'} · budget ${budget}`;
    const latency =
      s.inputToSubmitMs !== null
        ? `input to submit ${ms(s.inputToSubmitMs)}${s.inputToReadyMs !== null ? ` · to GPU done ${ms(s.inputToReadyMs)}` : ''} ms`
        : 'no input';
    const info = this.renderer.info.render as { drawCalls?: number; calls?: number; triangles?: number };
    const mode = this.frameMode();
    // The AO part only where GTAO is drawn at all: the cavity, and no AO,
    // have nothing to hold.
    const aoText = this.aoEnabled ? ` · AO ${mode.ao === 'held' ? 'held' : 'drawn'}` : '';
    const modeText = mode.kind
      ? `${mode.kind === 'stroke' ? 'stroke' : 'moving'}${mode.fast ? `${aoText} · fill/rim ${mode.shadows === 'all' ? 'every frame' : mode.shadows === 'hold' ? 'held' : 'every 3rd frame'}` : ' · full look'}`
      : 'still';
    const last = mode.lastInteraction;
    const given = this.frameStats.reportedPeriod ? (this.pacing.displayHz > 0 ? ' (display)' : ' (assumed)') : '';
    const refresh = s.refreshHz ? `${s.refreshHz} Hz${given}` : '…';
    const p = this.pacing;
    const pacing = p.uncapped
      ? `v-sync off · ${this.isPaced() ? `paced to ${p.displayHz || 60} Hz${p.onBattery ? ' (battery)' : ' (idle)'}` : 'unpaced'}`
      : null;
    return [
      ['fps', `${Math.round(s.frames ? s.fps : this.fps)} · refresh ${refresh} · missed ${s.missed}/${s.refreshes}`],
      ...(pacing ? ([['pacing', pacing]] as Array<[string, string]>) : []),
      ['frame', frame],
      ['verdict', s.verdict],
      ['cpu', `input ${ms(s.inputMs)} (step ${ms(s.stepMs)}) · loop ${ms(s.loopMs)} · encode ${ms(s.encodeMs)} ms`],
      ['gpu time', gpu],
      ['held for GPU', this.heldText()],
      ['moves', s.movesPerFrame ? `${s.movesPerFrame.toFixed(1)} per frame` : '–'],
      ['latency', latency],
      ['draws', `${info.drawCalls ?? info.calls ?? 0} · ${formatCount(info.triangles ?? 0)} tris`],
      ['frames', modeText],
      ['AA', this.antialiasState()],
      ['quality', this.adaptive.describe()],
      [
        'builds',
        last
          ? `last stroke or drag: ${last.nodeBuilds + last.programs + last.pipelines} builds · ${last.textures + last.buffers + last.bindGroups} allocations`
          : 'no stroke or drag yet',
      ],
      ['backend', backend],
      ['gpu', this.gpuDescription()],
      ...rows,
      ['size', `${w}×${h} @${this.renderer.getPixelRatio()}x`],
      ['material', this.currentMode],
      ['AO', this.aoEnabled ? `str ${this.aoIntensity.toFixed(2)} · rad ${this.aoRadiusText()}` : 'off'],
      [
        'DoF',
        this.dofEnabled
          ? `f/${this.dofFStop} · ${this.dofFocusPoint ? 'locked' : `focus ${this.dofFocus.toFixed(2)}`}`
          : 'off',
      ],
      // In centimetres where the scene is on real units, which is where
      // its floor is fixed; in the scene's own units where it is not.
      ['subject', this.subjectSizeText()],
      [
        'clip',
        `${formatSceneLength(this.camera.near, this.realUnits())}–${formatSceneLength(this.camera.far, this.realUnits())}`,
      ],
      ['env', this.scene.environment ? 'loaded' : 'none'],
    ];
  }

  /** Whether what is on screen is in centimetres: a fixed floor goes with real units, everywhere it is held. */
  private realUnits(): Units | null {
    return this.floorY !== null ? 'cm' : null;
  }

  /** The subject's size, for the diagnostics' size line: "25 × 25 × 25 cm, r 21.7 cm". */
  private subjectSizeText(): string {
    const size = this.subjectBox.getSize(new Vector3());
    const units = this.realUnits();
    return `${formatDimensions([size.x, size.y, size.z], units)}, r ${formatSceneLength(this.subjectRadius, units)}`;
  }

  setAO(state: Partial<AOState>): void {
    if (typeof state.enabled === 'boolean' && state.enabled !== this.aoEnabled) {
      this.aoEnabled = state.enabled;
      this.rebuildOutput(); // GTAO joins or leaves the graph
    }
    if (typeof state.intensity === 'number') this.aoIntensity = state.intensity;
    const cm = finite(state.radiusCm) && state.radiusCm > 0 ? state.radiusCm : null;
    if (typeof state.radius === 'number') {
      // A share with no length beside it is a record from before the
      // radius was a length (or the control of a scene without real
      // units): it goes on drawing as that share.
      this.aoRadiusFraction = state.radius;
      this.aoRadiusCm = cm;
    } else if (cm !== null) {
      this.aoRadiusCm = cm;
    }
    if (typeof state.radius === 'number' || cm !== null) this.applyAoRadius();
    this.applyAoStrength();
    this.invalidate();
  }

  /**
   * The AO as a record. While a length draws (a scene on real units), the
   * share beside it is that length over the subject as it now stands, so a
   * reader without real units, or from before `radiusCm`, draws the same
   * reach.
   */
  getAOState(): AOState {
    const cm = this.aoRadiusCm;
    const inCm = cm !== null && this.realUnits() !== null;
    return {
      enabled: this.aoEnabled,
      intensity: this.aoIntensity,
      radius: inCm ? cm / this.subjectRadius : this.aoRadiusFraction,
      ...(cm !== null ? { radiusCm: cm } : {}),
    };
  }

  /**
   * What the Radius control shows and sets: centimetres in a scene on real
   * units (`unit` 'cm', set with `setAO({ radiusCm })`) - for a record
   * from before that, its share of the subject as the length it comes to -
   * and the share of the subject where there are none (`setAO({ radius })`).
   */
  getAORadius(): { unit: Units | null; value: number } {
    const unit = this.realUnits();
    return { unit, value: unit ? this.aoWorldRadius() : this.aoRadiusFraction };
  }

  /** The AO's sample radius in world units, as it is drawn. */
  private aoWorldRadius(): number {
    return this.aoRadiusCm !== null && this.realUnits() !== null
      ? this.aoRadiusCm
      : this.aoRadiusFraction * this.subjectRadius;
  }

  /** The meter's AO radius: the length on real units, else the share of the subject. */
  private aoRadiusText(): string {
    const units = this.realUnits();
    return units ? formatSceneLength(this.aoWorldRadius(), units) : this.aoRadiusFraction.toFixed(2);
  }

  /** DoF is available once the node pipeline built (it always does on WebGPU). */
  dofAvailable(): boolean {
    return this.pipeline !== null;
  }

  setDoF(state: Partial<DoFState>): void {
    if (typeof state.enabled === 'boolean' && state.enabled !== this.dofEnabled) {
      this.dofEnabled = state.enabled;
      if (this.plateNode) this.plateNode.lensBlur = state.enabled;
      this.rebuildOutput(); // include/exclude the DoF gather in the graph
      this.onDofChange?.(); // keep the panel checkbox in sync
    }
    if (typeof state.fStop === 'number') this.dofFStop = state.fStop;
    if (typeof state.focus === 'number') {
      this.dofFocus = state.focus;
      // A manual focus from the slider releases any tap-to-focus lock.
      this.dofFocusPoint = null;
    }
    // A lock handed back (a saved state, or the Focus slider putting back
    // the one its own first press let go of) holds over the focus above.
    const fp = state.focusPoint;
    if (fp?.length === 3) this.dofFocusPoint = new Vector3(fp[0], fp[1], fp[2]);
    this.applyDof();
    this.invalidate();
  }

  /** Flip DoF on/off (hotkey "b"); returns the new state. */
  toggleDoF(): boolean {
    this.setDoF({ enabled: !this.dofEnabled });
    return this.dofEnabled;
  }

  getDoFState(): DoFState {
    const s: DoFState = { enabled: this.dofEnabled, fStop: this.dofFStop, focus: this.dofFocus };
    if (this.dofFocusPoint) {
      s.focusPoint = [this.dofFocusPoint.x, this.dofFocusPoint.y, this.dofFocusPoint.z];
    }
    return s;
  }

  /** An editor's own pick of the surface under a page point (setZoomFocus). */
  private surfacePickOverride: ZoomFocus | null = null;
  private readonly surfaceHit = new Vector3();

  /**
   * The surface under a page point, which two fingers hold on to: the
   * editor's pick when it set one, else the subject and the meshes adopted
   * into the scene. Null off the model.
   */
  private surfaceUnder(at: ScreenPoint | null): Vector3 | null {
    if (!at) return null;
    if (this.surfacePickOverride) return this.surfacePickOverride(at);
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.pickNdc.set(((at.x - rect.left) / rect.width) * 2 - 1, -((at.y - rect.top) / rect.height) * 2 + 1);
    this.picker.setFromCamera(this.pickNdc, this.camera);
    const meshes = [this.display, ...this.sculptExtras].filter((m) => m.visible && m.geometry);
    const hit = this.picker.intersectObjects(meshes, false)[0];
    return hit ? this.surfaceHit.copy(hit.point) : null;
  }

  /**
   * Tap-to-focus (double-click, or a double-tap on touch): raycast the pointer/finger
   * against the subject and lock the DoF focus plane onto the hit point, turning
   * DoF on if it was off. The lock is a world point, so focus stays glued to that
   * spot as the camera moves (see updateDofFocus). Returns false on a miss
   * (empty space), changing nothing.
   */
  focusAtPointer(clientX: number, clientY: number): boolean {
    if (!this.dofAvailable()) return false;
    const rect = this.renderer.domElement.getBoundingClientRect();
    // The surface under the pointer as an editor reads it (Sculpt's own meshes), else the viewer's own.
    const hit = this.surfaceUnder({ x: clientX, y: clientY });
    if (!hit) return false;
    this.dofFocusPoint = hit.clone();
    this.invalidate();
    if (!this.dofEnabled) this.setDoF({ enabled: true });
    this.updateDofFocus(); // apply this frame, not next
    this.flashReticle(clientX - rect.left, clientY - rect.top);
    this.onDofChange?.(); // the Camera tab's focus row follows
    return true;
  }

  /** Restart the reticle pulse at a viewport-local position (px). */
  private flashReticle(x: number, y: number): void {
    const r = this.reticle;
    r.style.left = `${x}px`;
    r.style.top = `${y}px`;
    r.classList.remove('focus-reticle--show');
    void r.offsetWidth; // reflow so the animation restarts on re-add
    r.classList.add('focus-reticle--show');
  }

  /** Set the lens (35mm-equivalent mm), dollying to keep the subject framed. */
  setFocalLength(mm: number): void {
    const oldFov = this.camera.fov;
    this.focalLength = mm;
    // Orthographic keeps the lens for going back and shows nothing of it.
    if (this.orthographic) return;
    this.camera.setFocalLength(mm);
    this.controls.dollyForFov(oldFov, this.camera.fov);
    this.invalidate();
  }

  /** The camera's FOV from the lens, or the orthographic stand-in's. */
  private applyLens(): void {
    if (this.orthographic) {
      this.camera.fov = ORTHO_FOV;
      this.camera.updateProjectionMatrix();
    } else {
      this.camera.setFocalLength(this.focalLength);
    }
  }

  isOrthographic(): boolean {
    return this.orthographic;
  }

  /** Switch between perspective and orthographic; what is in view keeps its size. */
  setOrthographic(on: boolean): void {
    if (on === this.orthographic) return;
    const oldFov = this.camera.fov;
    this.orthographic = on;
    this.controls.setOrthographic(on);
    this.applyLens();
    this.controls.dollyForFov(oldFov, this.camera.fov);
    this.invalidate();
  }

  getFocalLength(): number {
    return this.focalLength;
  }

  /** Current camera placement, persisted with the saved look (editor). */
  getCameraState(): {
    autoFrame: boolean;
    position: number[];
    target: number[];
    focalLength: number;
    projection?: 'orthographic';
    dof: DoFState;
  } {
    const s = this.controls.getState();
    return {
      autoFrame: false,
      position: s.position,
      target: s.target,
      focalLength: this.focalLength,
      ...(this.orthographic ? { projection: 'orthographic' as const } : {}),
      dof: this.getDoFState(),
    };
  }

  /**
   * The whole look as one record: what the editor's "Save look" writes to a
   * project, and what sculpt mode keeps so a session comes back the way it
   * was left. One place to gather it means the two paths cannot drift.
   */
  getLook(): LookState {
    return {
      lighting: this.lighting.serialize(),
      material: this.materials.getMaterialState(),
      environment: this.environment.getState(),
      ao: this.getAOState(),
      sculptAO: this.getSculptAO(),
      presentation: this.getStageState(),
      camera: this.getCameraState(),
      materialMode: this.getMaterial(),
      toneMapping: this.toneMappingId,
    };
  }

  /**
   * Re-apply a saved look. Mirrors the order boot() applies a manifest in,
   * because it matters: the HDRI has to land before the rig rotation is
   * pushed to it, and setDoF clears any tap-to-focus lock it must restore.
   * Every field is optional so a partial record (an older save) still works.
   */
  async applyLook(look: Partial<LookState> | null | undefined): Promise<void> {
    if (!look) return;
    if (look.toneMapping) this.setToneMapping(look.toneMapping);
    if (look.materialMode) this.setMaterial(look.materialMode);
    if (look.lighting) this.lighting.applyState(look.lighting);
    if (look.material) this.materials.applyMaterialState(look.material);
    if (look.environment) await this.environment.applyState(look.environment);
    // A look saved before Softness had none: it loads with 0, as it looked.
    if (look.sculptAO) this.setSculptAO({ softness: 0, ...look.sculptAO });
    if (look.ao) {
      // Out of sculpt mode a look saved on the cavity comes back on GTAO -
      // which is every armature saved while the Render panel was putting
      // each look on the cavity - and from then on reads as GTAO (the
      // cavity at zero, as a pick in the panel leaves it out here).
      const ao = this.sculptShading ? look.ao : aoWithoutCavity({ ao: look.ao, sculptAO: look.sculptAO });
      this.setAO(ao);
      if (ao !== look.ao) this.setSculptAO({ strength: 0 });
    }
    if (look.presentation) this.applyStageState(look.presentation);
    const cam = look.camera;
    if (cam) {
      if (cam.focalLength) this.setFocalLength(cam.focalLength);
      // Before the camera is placed: the switch dollies for the lens, and the saved place is the one to end on.
      this.setOrthographic(cam.projection === 'orthographic');
      if (cam.position?.length === 3 && cam.target?.length === 3) {
        this.controls.setState(cam.position, cam.target);
      }
      if (cam.dof) {
        this.setDoF(cam.dof);
        const fp = cam.dof.focusPoint;
        if (fp) this.dofFocusPoint = new Vector3(fp[0], fp[1], fp[2]);
      }
    }
    this.environment.setRotation(this.lighting.getRigRotation());
    this.onDofChange?.();
  }

  /** Where the view stands now, as a camera keeps it: place, target, lens and projection (Cameras). */
  readView(): { position: [number, number, number]; target: [number, number, number]; lens: number; projection: 'perspective' | 'orthographic' } {
    const s = this.controls.getState();
    return {
      position: s.position,
      target: s.target,
      lens: this.focalLength,
      projection: this.orthographic ? 'orthographic' : 'perspective',
    };
  }

  /** How tall the view is at the target for a camera's place and lens, in scene units (a camera's orthographic size). */
  viewHeight(v: { position: number[]; target: number[]; lens: number; projection: 'perspective' | 'orthographic' }): number {
    const dist = Math.hypot(v.position[0] - v.target[0], v.position[1] - v.target[1], v.position[2] - v.target[2]);
    const slope = v.projection === 'orthographic' ? Math.tan((ORTHO_FOV * Math.PI) / 360) : (0.5 * this.camera.getFilmHeight()) / v.lens;
    return 2 * dist * slope;
  }

  /**
   * Put the view where a camera stands, in the order a saved look is applied in (the lens, the
   * projection, then the place), and take its lock. Only the camera moves: nothing is built.
   */
  placeView(v: { position: number[]; target: number[]; lens: number; projection: 'perspective' | 'orthographic' }, locked: boolean): void {
    this.setViewLocked(false);
    this.controls.halt();
    this.setFocalLength(v.lens);
    this.setOrthographic(v.projection === 'orthographic');
    this.controls.setState(v.position, v.target);
    this.setViewLocked(locked);
    this.invalidate();
  }

  /** A locked camera is in use: the view stays where it is whatever the person does. */
  setViewLocked(on: boolean): void {
    this.viewLocked = on;
    this.controls.setLocked(on);
  }

  isViewLocked(): boolean {
    return this.viewLocked;
  }

  /** True, with the page told why, when the view is locked and so may not be moved by the person's own try. */
  refuseMove(): boolean {
    if (!this.viewLocked) return false;
    this.onViewBlocked?.();
    return true;
  }

  /** Frame the current model in place, keeping the view angle (hotkey "f"). */
  focusSubject(): void {
    if (this.refuseMove()) return;
    const box = this.inSculpt ? null : this.playedBounds(this.display.geometry);
    if (box && !box.isEmpty()) {
      this.subjectBox.copy(box);
      this.controls.focus(this.subjectBox);
    } else if (this.inSculpt) {
      const geom = this.display.geometry;
      geom.computeBoundingBox();
      if (geom.boundingBox) {
        this.subjectBox.copy(geom.boundingBox);
        this.controls.focus(this.subjectBox);
      }
    }
    this.invalidate();
  }

  toggleWireframe(): boolean {
    this.setWireframe(!this.wireframeOn);
    return this.wireframeOn;
  }

  setWireframe(on: boolean): void {
    this.wireframeOn = on;
    // Sculpt mode draws its objects' own edges instead of the triangle
    // wireframe; the streamed frames have only triangles to show.
    this.wireframe.visible = on && !this.inSculpt;
    for (const w of this.sculptWires.values()) w.lines.visible = on;
    if (on) this.updateWireColor();
    this.invalidate();
  }

  isWireframe(): boolean {
    return this.wireframeOn;
  }

  /** Overlay line opacity slider (0..1). Mapped per colour so white and black
   *  wires both span invisible→solid across the whole range (see applyWireOpacity). */
  setWireframeOpacity(value: number): void {
    this.wireOpacity = value;
    this.applyWireOpacity();
  }

  getWireframeOpacity(): number {
    return this.wireOpacity;
  }

  /** Map the 0..1 slider onto the material opacity, capped at the value where the
   *  current line colour reads as solid — so the ramp uses the full slider and
   *  feels the same whether the wires are white or black. */
  private applyWireOpacity(): void {
    const max = this.wireIsWhite ? WIRE_MAX_OPACITY_WHITE : WIRE_MAX_OPACITY_BLACK;
    this.wireMaterial.opacity = this.wireOpacity * max;
    this.wireLineMaterial.opacity = this.wireOpacity * max;
    this.invalidate();
  }

  /** Light wires on a dark albedo, dark wires on a light one. */
  private updateWireColor(): void {
    this.wireIsWhite = this.materials.albedoLuminance() <= 0.5;
    this.wireMaterial.color.set(this.wireIsWhite ? 0xffffff : 0x000000);
    this.wireLineMaterial.color.copy(this.wireMaterial.color);
    this.applyWireOpacity(); // re-scale: white and black saturate at different opacities
  }

  /** Show/hide the crop-framing guide for a capture aspect (null hides it). */
  setCaptureAspect(aspect: AspectId | null): void {
    this.captureGuide.setAspect(aspect);
  }

  getCaptureAspect(): AspectId | null {
    return this.captureGuide.getAspect();
  }

  // --- offline frame capture (reel/video export) ------------------------
  //
  // Capture renders the *live* framing at a higher resolution and lets the
  // caller crop the guide rectangle, so the export is WYSIWYG with the on-screen
  // guide. The render loop, timeline, and adaptive-quality timer are all paused
  // for the duration so nothing resizes the renderer or advances the playhead
  // mid-capture; endCapture restores the previous state exactly.

  /** Live viewport size in CSS pixels (drives the capture resolution + crop). */
  viewportSize(): { w: number; h: number } {
    return { w: this.container.clientWidth, h: this.container.clientHeight };
  }

  /**
   * A picture drawn behind the model, in screen space: lined up with the
   * view, fitted to its height and centred, the background's own colour
   * around it (the Reference panel's "behind" choice). Null puts the
   * background back. The picture is a canvas the caller keeps and may
   * redraw: call this again, or `refreshBackdrop`, after it changes.
   * `opacity` is how much of it shows over the background's colour.
   */
  setBackdrop(
    picture: HTMLCanvasElement | null,
    opacity = 1,
    /** Where it stands, as fractions of the view: left, top, width and height (top down). Default: fitted to the view's height and centred. */
    rect?: { x: number; y: number; w: number; h: number },
    /** Degrees clockwise about the rect's centre, and the view's width over its height. */
    turn?: { rotation: number; aspect: number },
  ): void {
    if (rect) this.backdropRect.value.set(rect.x, rect.y, rect.w, rect.h);
    if (rect || turn) this.backdropTurn.value.copy(turnValue(turn?.rotation ?? 0, turn?.aspect ?? (this.container.clientWidth || 1) / (this.container.clientHeight || 1)));
    this.backdropOpacity.value = Math.min(1, Math.max(0, opacity));
    this.invalidate();
    if (!picture) {
      if (this.backdropTex) {
        this.backdropTex.dispose();
        this.backdropTex = null;
        this.backdropPicture = null;
        this.backdropNode = null;
        this.syncBackdropNode();
        this.invalidate();
      }
      return;
    }
    if (this.backdropPicture === picture && this.backdropTex) {
      this.refreshBackdrop();
      return;
    }
    this.backdropTex?.dispose();
    const tex = new CanvasTexture(picture);
    tex.colorSpace = SRGBColorSpace;
    tex.minFilter = LinearFilter;
    tex.generateMipmaps = false;
    this.backdropTex = tex;
    this.backdropPicture = picture;
    const bg = this.backdropBg;
    // u, down: where the screen point falls on the picture, from its left and from its top. screenUV runs
    // from the top of the view down, on both backends; the texture's v runs up, so it is read at 1 - down.
    // (Read the other way up, the picture stood on its head and moved the wrong way when its frame was moved up or down.)
    const t = turnedSample(this.backdropRect, this.backdropTurn);
    const uvn = vec2(t.u, float(1).sub(t.down)).clamp(0, 1);
    const sample = tslTexture(tex, uvn);
    this.backdropNode = vec4(mix(bg, sample.rgb, this.backdropOpacity.mul(t.cover)), 1) as unknown as Node;
    this.followBackdropColour();
    this.syncBackdropNode();
    this.invalidate();
  }

  /** The backdrop's picture was redrawn (or changed shape): draw it again. */
  refreshBackdrop(): void {
    if (!this.backdropTex || !this.backdropPicture) return;
    this.backdropTex.needsUpdate = true;
    this.invalidate();
  }

  /**
   * The backdrop is a working aid for the screen only: every picture that
   * leaves the view - a library card's thumbnail, a saved image, a
   * turntable, a timelapse frame - is drawn without it, so a reference
   * never travels in one (they stay on the device, reference/board.ts).
   */
  private syncBackdropNode(): void {
    const want = this.backdropNode && !this.capturing && !this.leavingView ? this.backdropNode : null;
    if (this.overlay.setGate(!this.capturing && !this.leavingView)) this.invalidate();
    if (this.scene.backgroundNode === want) return;
    this.scene.backgroundNode = want;
    this.invalidate();
  }

  /** True while a picture that leaves the view is being drawn (captureThumbnail). */
  private leavingView = false;

  /**
   * Reference pictures blended over the model, in the view's own frame
   * (viewer/refBlend.ts): after tone mapping, up to OVERLAY_SLOTS of them
   * (the topmost), lowest first. Moving, sizing, a new mode or opacity are
   * uniform changes. The composite joins the output the first time a picture
   * is asked for and stays (its slots are then skipped by one uniform test);
   * a session that never shows one has no part of it in the output. Like the
   * backdrop it is for the screen only (syncBackdropNode).
   */
  private readonly overlay = new RefOverlay();
  private overlayWanted = false;
  private readonly overlayBase = new WeakMap<object, Node>();

  setOverlays(pictures: readonly OverlayPicture[]): void {
    this.overlay.set(pictures);
    if (pictures.length && !this.overlayWanted) {
      this.overlayWanted = true;
      this.rebuildOutput(true);
    }
    this.invalidate();
  }

  /** How many pictures the view blends now (what the tests read). */
  overlayCount(): number {
    return this.overlay.count();
  }
  private backdropNode: Node | null = null;

  /** The colour around a backdrop is the background's, which a theme or colour change moves. */
  private followBackdropColour(): void {
    if (!this.backdropTex) return;
    const b = this.scene.background;
    if (b && (b as Color).isColor) this.backdropBg.value.copy(b as Color);
  }

  private backdropTex: CanvasTexture | null = null;
  private backdropPicture: HTMLCanvasElement | null = null;
  private readonly backdropBg = uniform(new Color(0x1c1814));
  /** Left, top, width, height of the backdrop picture as fractions of the view, from the top down. */
  private readonly backdropRect = uniform(new Vector4(0, 0, 1, 1));
  /** Cosine, sine and aspect of the backdrop picture's turn (viewer/refBlend.ts turnedSample). */
  private readonly backdropTurn = uniform(turnValue());
  /** How much of the backdrop picture shows over the background's colour. */
  private readonly backdropOpacity = uniform(1);

  /** The renderer canvas, read back per frame during capture. */
  get captureCanvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  /**
   * Enter capture mode: pause the loop and resize the renderer to `w`×`h` device
   * pixels (same aspect as the live view, just denser). The camera FOV is left
   * untouched so the framing is identical to what the guide shows.
   */
  beginCapture(w: number, h: number): void {
    if (this.capturing) return;
    this.capturing = true;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    // A paused loop is not a stalled one.
    this.frameStart = 0;
    clearTimeout(this.pacer);
    this.pacer = 0;
    this.captureSaved = {
      pixelRatio: this.renderer.getPixelRatio(),
      frame: this.timeline.frameIndex(),
      playing: this.timeline.playing,
    };
    this.timeline.pause();
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    // Match the projection to the capture buffer (avoids any stretch from the
    // integer rounding of w/h) while preserving the live vertical FOV.
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  /** Load + display one frame's geometry (no render). Used by the capture paths. */
  private async showCaptureFrame(ordinal: number): Promise<void> {
    // Keep the frame inside the streamer window so ensure() caches (not disposes)
    // the decoded geometry.
    this.streamer.setPlayhead(ordinal);
    const geom = await this.streamer.ensure(ordinal);
    this.display.geometry = geom;
    this.wireframe.geometry = geom;
    this.displayedIndex = ordinal;
    this.invalidate(); // a smoothed capture frame is of the frame before
  }

  /** Load + render one frame into the capture canvas (call between begin/end). */
  async renderCaptureFrame(ordinal: number): Promise<void> {
    await this.showCaptureFrame(ordinal);
    await this.renderForReadback();
  }

  /**
   * Prepare a turntable: ensure the current frame is displayed and snapshot the
   * vertical axis (its bounding-box centre) the model will spin around. The
   * camera and lighting stay fixed, so the user's framing is preserved.
   */
  async prepareTurntable(): Promise<void> {
    await this.showCaptureFrame(this.timeline.frameIndex());
    const geom = this.display.geometry;
    geom.computeBoundingBox();
    (geom.boundingBox ?? new Box3()).getCenter(this.turntableCenter);
  }

  /** Spin the held frame to `angle` (radians) about its vertical axis and render. */
  async renderTurntableAngle(angle: number): Promise<void> {
    const c = this.turntableCenter;
    // Rotate the mesh about the world-up axis through `c`: world = Ry·(local − c) + c,
    // i.e. rotation Ry(angle) with position c − Ry·c (the y term cancels).
    const offset = c.clone().sub(c.clone().applyAxisAngle(TURNTABLE_UP, angle));
    this.display.rotation.set(0, angle, 0);
    this.display.position.copy(offset);
    this.wireframe.rotation.set(0, angle, 0);
    this.wireframe.position.copy(offset);
    this.invalidate();
    await this.renderForReadback();
  }

  /** Leave capture mode: restore the renderer, camera, and play state, resume. */
  endCapture(): void {
    if (!this.capturing) return;
    const saved = this.captureSaved;
    this.capturing = false;
    this.captureSaved = null;
    // Undo any turntable spin so the resumed live view sits at identity.
    this.display.rotation.set(0, 0, 0);
    this.display.position.set(0, 0, 0);
    this.wireframe.rotation.set(0, 0, 0);
    this.wireframe.position.set(0, 0, 0);
    if (saved) {
      this.renderer.setPixelRatio(saved.pixelRatio);
      this.onResize(); // restore renderer size and the live camera
      this.timeline.setFrame(saved.frame);
      if (saved.playing) this.timeline.play();
    }
    // Force the resumed loop to re-resolve the target frame (the streamer window
    // moved during capture) and re-sync the UI via onFrame.
    this.targetIndex = -1;
    this.displayedIndex = -1;
    this.timer.update(); // discard time accumulated during capture
    this.frameStats.resetClock(); // nor is the capture a frame to the meter
    this.endReadback();
    this.releaseGpu();
    this.gateOnGpu(); // the capture's renders finish before the next frame
    this.loop();
  }

  /**
   * Render the current frame and read it back as a JPEG thumbnail blob: the
   * gallery's 4:5 portrait (owner call), the largest one centred on the
   * view - or on the crop guide's frame, when one is up, so the picture
   * matches the reel's framing - drawn at `width` x 5/4 of it, by default
   * THUMB_WIDTH x THUMB_HEIGHT, so every card's picture is the same shape
   * and size. Smoothed whatever the screen shows (renderForReadback);
   * `smooth` false takes the frame in one render instead, for a page on
   * its way out, which may not live through sixteen.
   */
  async captureThumbnail(width = THUMB_WIDTH, smooth = true): Promise<Blob> {
    const t0 = performance.now();
    // Without the Reference backdrop: a thumbnail is uploaded with a library save.
    this.leavingView = true;
    this.syncBackdropNode();
    try {
      return await this.captureThumbnailPlain(width, smooth, t0);
    } finally {
      this.leavingView = false;
      this.syncBackdropNode();
    }
  }

  private async captureThumbnailPlain(width: number, smooth: boolean, t0: number): Promise<Blob> {
    await this.renderForReadback(smooth);
    const srcCanvas = this.renderer.domElement;
    const guide = this.captureGuide.rectFor(srcCanvas.width, srcCanvas.height);
    const fx = guide ? guide.x : 0;
    const fy = guide ? guide.y : 0;
    const fw = guide ? guide.w : srcCanvas.width;
    const fh = guide ? guide.h : srcCanvas.height;
    // The 4:5 portrait inside that frame, centred.
    const cw = Math.min(fw, fh * THUMB_ASPECT);
    const ch = cw / THUMB_ASPECT;
    const sx = Math.round(fx + (fw - cw) / 2);
    const sy = Math.round(fy + (fh - ch) / 2);
    const sw = Math.max(1, Math.round(cw));
    const sh = Math.max(1, Math.round(ch));
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(w / THUMB_ASPECT));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    let draw = 0;
    try {
      if (!ctx) throw new Error('2D context unavailable for capture');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      // Timed on its own: drawing the WebGPU canvas into a 2D one can wait
      // on the GPU, and it waits on the main thread.
      const d0 = performance.now();
      ctx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, w, h);
      draw = performance.now() - d0;
    } finally {
      this.endReadback();
    }
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('thumbnail capture failed'))),
        'image/jpeg',
        0.82,
      );
    });
    perfLog.record('thumbnail', performance.now() - t0, `read-back ${formatMs(draw)}`);
    return blob;
  }

  /**
   * The view as it stands, as a PNG at `ratio` device pixels to the
   * viewport's CSS pixel (Stage mode's Save image). The renderer is the
   * capture's meanwhile, as beginCapture holds it - the loop paused, so
   * nothing resizes it or moves the picture - and its still frame is
   * finished as a thumbnail's is (renderForReadback), whatever the screen
   * shows. Only the canvas is read, so no interface is in it. The screen
   * goes back to its own size afterwards, and the loop resumes.
   */
  async captureStill(ratio: number): Promise<Blob> {
    const t0 = performance.now();
    const { width, height } = this.beginStills(ratio);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('2D context unavailable for capture');
      await this.drawStill(ctx);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('image capture failed'))), 'image/png');
      });
      perfLog.record('still', performance.now() - t0, `${canvas.width}x${canvas.height}`);
      return blob;
    } finally {
      this.endStills();
    }
  }

  /**
   * A run of still frames (captureStill's one; Stage's Save turntable,
   * one a camera angle): the loop paused and the drawing buffer at
   * `ratio` device pixels to the viewport's CSS pixel, the CSS size kept,
   * until endStills. Returns the buffer's size.
   */
  beginStills(ratio: number): { width: number; height: number } {
    if (this.capturing) throw new Error('A capture is already under way');
    this.stillsRatio = this.renderer.getPixelRatio();
    this.capturing = true;
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
    this.frameStart = 0;
    clearTimeout(this.pacer);
    this.pacer = 0;
    this.renderer.setPixelRatio(ratio);
    // The CSS size stays: only the drawing buffer grows.
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight, false);
    this.invalidate();
    const src = this.renderer.domElement;
    return { width: src.width, height: src.height };
  }

  /**
   * One still frame of the view as the camera now has it, its smoothing
   * finished at `samples` (the still frame's sixteen by default; a video
   * frame may take fewer), drawn into `ctx` - its canvas filled, the
   * buffer cropped about its centre where the canvas is smaller (an even
   * size for a video). Between beginStills and endStills.
   */
  async drawStill(ctx: CanvasRenderingContext2D, samples = STILL_AA_SAMPLES): Promise<void> {
    // Whatever moved since the last frame, this one starts from its own plain frame.
    this.invalidate();
    await this.renderForReadback(true, samples);
    try {
      const src = this.renderer.domElement;
      const { width: w, height: h } = ctx.canvas;
      const sx = Math.max(0, Math.floor((src.width - w) / 2));
      const sy = Math.max(0, Math.floor((src.height - h) / 2));
      // The held image drawn once more and read in the same task: with the
      // loop paused nothing else draws it, and a canvas already handed to
      // the compositor may read back cleared.
      this.renderOnce();
      ctx.drawImage(src, sx, sy, w, h, 0, 0, w, h);
    } finally {
      this.endReadback();
    }
  }

  /** The end of a run of stills: the screen at its own size, a fresh still frame, the loop resumed. */
  endStills(): void {
    if (!this.capturing || this.stillsRatio === null) return;
    this.endReadback();
    this.capturing = false;
    this.renderer.setPixelRatio(this.stillsRatio);
    this.stillsRatio = null;
    this.onResize(); // the live size and camera, and a fresh still frame
    this.timer.update(); // the capture's time is not the next frame's delta
    this.frameStats.resetClock();
    this.releaseGpu();
    this.gateOnGpu(); // the stills' renders finish before the next frame
    this.loop();
  }

  /** The live pixel ratio while a run of stills holds the renderer (beginStills). */
  private stillsRatio: number | null = null;

  /**
   * The colour under a screen point, read from a frame rendered for it, as
   * a hex string - or null when the point is off the canvas. The FRAME, so
   * a background, an environment and (one day) a reference board all
   * count, not only the model's own vertex colours. One point, one frame:
   * the swatches' drag-to-pick reads frameSampler's single read instead;
   * this serves the console and the tests.
   */
  async samplePixel(clientX: number, clientY: number): Promise<string | null> {
    const src = this.renderer.domElement;
    const rect = src.getBoundingClientRect();
    if (clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) {
      return null;
    }
    // The colour as drawn: one plain frame, not the still frame's smoothing
    // (the swatch drag samples on every move).
    await this.renderForReadback(false);
    const sx = Math.floor(((clientX - rect.left) / rect.width) * src.width);
    const sy = Math.floor(((clientY - rect.top) / rect.height) * src.height);
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(src, sx, sy, 1, 1, 0, 0, 1, 1);
    const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
    return rgbHex(r, g, b);
  }

  /**
   * The rendered frame, read back ONCE, as a lookup: the colour under a
   * screen point as a hex string, or null off the canvas. A swatch's
   * eyedropper (ui/swatchPick) samples this while it is dragged, rather
   * than a fresh frame per move: it applies the colour under the pointer
   * as it goes, and a light or the background read back from a frame
   * already showing the last pick would feed the pick on itself - a light
   * picked off the surface it lights darkens with every move.
   */
  async frameSampler(): Promise<(clientX: number, clientY: number) => string | null> {
    const src = this.renderer.domElement;
    await this.renderForReadback(false);
    const w = src.width;
    const h = src.height;
    let pixels: Uint8ClampedArray | null = null;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx) {
        ctx.drawImage(src, 0, 0);
        pixels = ctx.getImageData(0, 0, w, h).data;
      }
    } finally {
      this.endReadback();
    }
    return (clientX, clientY) => {
      const rect = src.getBoundingClientRect();
      if (!pixels || clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom) {
        return null;
      }
      const sx = Math.min(w - 1, Math.floor(((clientX - rect.left) / rect.width) * w));
      const sy = Math.min(h - 1, Math.floor(((clientY - rect.top) / rect.height) * h));
      const i = (sy * w + sx) * 4;
      return rgbHex(pixels[i], pixels[i + 1], pixels[i + 2]);
    };
  }

  dispose(): void {
    cancelAnimationFrame(this.rafId);
    clearTimeout(this.pacer);
    this.releaseGpu();
    for (const w of this.drawnWaiters) w.ok();
    this.drawnWaiters = [];
    this.offAdaptive();
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel']) {
      this.container.removeEventListener(type, this.onActivity, { capture: true });
    }
    window.removeEventListener('keydown', this.onActivity, { capture: true });
    document.removeEventListener('input', this.onActivity, { capture: true });
    document.removeEventListener('change', this.onActivity, { capture: true });
    window.removeEventListener('resize', this.onResize);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.containerObserver?.disconnect();
    this.containerObserver = null;
    this.container.removeEventListener('pointerdown', this.onPickPointer, true);
    this.container.removeEventListener('pointermove', this.onTapMove, true);
    this.container.removeEventListener('pointerup', this.onTapEnd, true);
    this.renderer.domElement.removeEventListener('touchstart', preventTouchDefault);
    this.container.removeEventListener('pointercancel', this.onTapCancel, true);
    this.reticle.remove();
    this.envLoadingEl.remove();
    this.snapEl.remove();
    this.captureGuide.dispose();
    this.controls.dispose();
    this.streamer.dispose();
    this.materials.dispose();
    this.environment.dispose();
    this.previewer?.dispose();
    this.pipeline?.dispose();
    this.wireMaterial.dispose();
    this.shadowMaterial.dispose();
    this.floorMaterial.dispose();
    this.pedestalMaterial.dispose();
    this.ground.geometry.dispose();
    this.pedestal.geometry.dispose();
    this.renderer.dispose();
  }

  // --- internals ---------------------------------------------------------

  private fitScene(geom: BufferGeometry): void {
    const box = this.playedBounds(geom);
    const cam = this.manifest.camera;
    if (cam.position && cam.target) {
      // Bounds first: the restored camera is clamped to this subject's
      // dolly limits, so they have to be this subject's already.
      this.fitSubjectBounds(box, false);
      this.setOrthographic(cam.projection === 'orthographic');
      this.controls.setState(cam.position, cam.target);
    } else {
      this.fitSubjectBounds(box, !!cam.autoFrame);
    }

    this.logAoDebug();
  }

  /**
   * Fit everything that keys off the subject's world bounds: AO radius, DoF
   * focus band, lighting rig, stage layout, and (optionally) the camera
   * framing. Shared by fitScene (streamed subjects, bounds from geometry) and
   * enterSculpt (an external subject with its own world box).
   */
  private fitSubjectBounds(box: Box3, frame: boolean, keepAngle = false): void {
    this.subjectBox.copy(box);

    const sphere = this.subjectBox.getBoundingSphere(new Sphere());
    this.subjectRadius = Math.max(sphere.radius, 1e-3);
    // The dolly floor and ceiling and the clip planes scale with it.
    this.controls.setSubjectRadius(this.subjectRadius);
    this.applyAoRadius();
    this.applyDof(); // focus-band range scales with the subject

    if (frame) {
      // keepAngle is the DCC "frame selected": pan and dolly the subject
      // into view without touching the orbit angle. Only a first load (or
      // sculpt entry) is entitled to choose the direction for you.
      if (keepAngle) this.controls.focus(this.subjectBox);
      else this.controls.frameSubject(this.subjectBox);
    }
    this.lighting.fitToBounds(this.subjectBox);
    this.measureSkinPad();
    this.layoutStage();
    this.invalidate();
  }

  /**
   * The subject's live bounds for the shadow fit, where a mode keeps them
   * (Sculpt: every visible object's octree bound, cheap to read), or null
   * to go back to the viewer's own (setShadowSubject(null)).
   */
  setShadowSubject(provider: (() => Box3 | null) | null): void {
    this.shadowSubject = provider;
    this.invalidate();
  }

  private shadowSubject: (() => Box3 | null) | null = null;
  private readonly shadowBox = new Box3();
  private readonly shadowPoint = new Vector3();
  /**
   * How far a posed figure's surface reaches past its bones, measured when
   * its mode fits it (fitSubject): its live bound is the bones' box grown by
   * this, which a pose can move without a pass over the skinned vertices.
   */
  private skinPad: number | null = null;

  /** Adopted skinned figures (Armature mode), visible ones. */
  private skinnedSubjects(): SkinnedMesh[] {
    return this.sculptExtras.filter((m): m is SkinnedMesh => (m as SkinnedMesh).isSkinnedMesh === true && m.visible);
  }

  /** The bones' world box of the adopted figures, into shadowBox; false when there are none. */
  private boneBox(): boolean {
    const box = this.shadowBox.makeEmpty();
    for (const mesh of this.skinnedSubjects()) {
      const bones = mesh.skeleton.bones;
      if (!bones.length) continue;
      // The pose as it stands this frame (the renderer would do this next).
      let root: Object3D = bones[0];
      while (root.parent && (root.parent as Object3D & { isBone?: boolean }).isBone) root = root.parent;
      root.updateWorldMatrix(true, true);
      for (const bone of bones) box.expandByPoint(this.shadowPoint.setFromMatrixPosition(bone.matrixWorld));
    }
    return !box.isEmpty();
  }

  private measureSkinPad(): void {
    this.skinPad = null;
    if (!this.boneBox()) return;
    const b = this.shadowBox;
    const s = this.subjectBox;
    this.skinPad = Math.max(0, s.max.x - b.max.x, s.max.y - b.max.y, s.max.z - b.max.z, b.min.x - s.min.x, b.min.y - s.min.y, b.min.z - s.min.z);
  }

  /**
   * The subject's bounds this frame: the mode's own (Sculpt), the posed
   * figure's (Armature), the streamed frame's (the viewer, its bound
   * computed at decode), or the box the subject was fitted to.
   */
  /** The subject's bounds as they are now (the lamps' hit test: a lamp behind them is not reached). */
  subjectBoundsNow(): Box3 {
    return this.liveShadowBox();
  }

  private liveShadowBox(): Box3 {
    const given = this.shadowSubject?.();
    if (given && !given.isEmpty()) return given;
    if (this.skinPad !== null && this.boneBox()) return this.shadowBox.expandByScalar(this.skinPad);
    const geom = this.display.geometry;
    if (!this.inSculpt && this.display.visible && geom.boundingBox && !geom.boundingBox.isEmpty()) {
      return this.shadowBox.copy(geom.boundingBox).applyMatrix4(this.display.matrixWorld);
    }
    return this.subjectBox;
  }

  /**
   * Once a frame, and before a readback: fit the shadow frusta to the
   * subject as it is now and to the view (Lighting.updateShadowFit), the
   * camera as the picture is taken with it, so a capture's shadows are the
   * screen's. Uniforms only; a refit changes the picture, so a still
   * frame's smoothing starts over.
   */
  private refitShadows(): void {
    // The fixed floor first: how far its fade reaches follows the camera,
    // and the shadow fit reads where the ground is.
    if (this.floorY !== null) this.layoutHeldFloor();
    this.lighting.setSubjectBounds(this.liveShadowBox());
    this.lighting.setReceiverY(
      this.ground.visible ? this.ground.position.y : this.pedestal.visible ? this.subjectBox.min.y : null,
    );
    if (this.lighting.updateShadowFit(this.camera, this.controls.targetDistance())) this.invalidate();
  }

  private sculptSaved: { geometry: BufferGeometry; frustumCulled: boolean } | null = null;

  /**
   * Sculpt mode (src/sculpt/mode.ts): pause playback and adopt the sculpt
   * geometry on the DISPLAY mesh itself, carrying the vendor mesh's matrix.
   * Because the display mesh keeps rendering, the entire material system -
   * panel modes, albedo/roughness, matcaps, flat shading, the wireframe
   * overlay - drives the sculpt subject with no extra wiring. exitSculpt
   * restores the streamed frame. Framing/stage/lighting refit to worldBox.
   */
  enterSculpt(geometry: BufferGeometry, matrix: Matrix4, worldBox: Box3, wire?: () => BufferGeometry): void {
    this.timeline.pause();
    this.onPlayStateChange?.(false);
    this.sculptSaved = {
      geometry: this.display.geometry,
      frustumCulled: this.display.frustumCulled,
    };
    this.display.geometry = geometry;
    this.wireframe.geometry = geometry;
    this.inSculpt = true;
    this.syncSubjectRoot(); // the sculpt's matrices are its own
    if (wire) this.attachWire(this.display, wire);
    this.wireframe.visible = false; // the sculpt wires take over (setWireframe)
    this.display.matrixAutoUpdate = false;
    this.wireframe.matrixAutoUpdate = false;
    // Sculpt backing arrays are over-allocated; their bounds are meaningless.
    this.display.frustumCulled = false;
    // The shared sculpt material reads the lock off userData; never undefined.
    this.display.userData.locked = 0;
    this.display.userData.albedo = new Color(1, 1, 1);
    initSurfaceUserData(this.display);
    this.wireframe.frustumCulled = false;
    this.setSculptMatrix(matrix);
    this.fitSubjectBounds(worldBox, true);
  }

  /** Follow vendor mesh swaps (dyntopo, undo) that can change the transform. */
  setSculptMatrix(matrix: Matrix4): void {
    this.display.matrix.copy(matrix);
    this.wireframe.matrix.copy(matrix);
    this.display.matrixWorldNeedsUpdate = true;
    this.wireframe.matrixWorldNeedsUpdate = true;
    this.invalidate();
  }

  exitSculpt(): void {
    const saved = this.sculptSaved;
    if (!saved) return;
    this.sculptSaved = null;
    this.shadowSubject = null;
    this.detachWire(this.display);
    this.inSculpt = false;
    this.syncSubjectRoot();
    this.wireframe.visible = this.wireframeOn;
    this.display.geometry = saved.geometry;
    this.wireframe.geometry = saved.geometry;
    this.display.matrixAutoUpdate = true;
    this.wireframe.matrixAutoUpdate = true;
    this.display.frustumCulled = saved.frustumCulled;
    this.wireframe.frustumCulled = saved.frustumCulled;
    this.fitScene(this.display.geometry);
    this.invalidate();
  }

  /**
   * Sculpt-mode rendering: swap the pipeline output to the cavity composite
   * (no GTAO, no DoF; both leave the graph entirely). The viewer's normal
   * output returns when disabled. GTAO stays available as an opt-in later.
   */
  setSculptShading(on: boolean): void {
    if (this.sculptShading === on) return;
    this.sculptShading = on;
    // Mask visibility rides the sculpt shading state: masked vertices darken
    // (the sculpt geometry carries masking in its materialsPBR attribute).
    this.materials.setSculptMaskTint(on);
    this.rebuildOutput();
    this.invalidate();
  }

  /**
   * Frame arbitrary world bounds (sculpt f: frame the live sculpt mesh),
   * keeping the view angle - f means "fit this in view", not "look at it
   * from somewhere else", and it used to swing the camera to the default
   * three-quarter direction.
   */
  frameBounds(box: Box3): void {
    if (this.refuseMove()) return;
    this.fitSubjectBounds(box, true, true);
  }

  // The camera moves below are seen by the next frame anyway; invalidating
  // at once also covers a readback taken before that frame.

  /** Turntable step around the subject (sculpt wheel keys, degrees). */
  orbitAzimuth(deg: number): void {
    if (this.refuseMove()) return;
    this.controls.rotateAzimuth(deg);
    this.invalidate();
  }

  /** Place the camera and its orbit target directly (pivot-orbit rewrite). */
  setCameraState(position: Vector3, target: Vector3): void {
    // The pivot orbit re-centres through here every frame of a drag that a locked view has refused: quiet.
    if (this.viewLocked) return;
    this.controls.placeCamera(position, target);
    this.invalidate();
  }

  /**
   * Park or release the orbit controls (the transform gizmo takes the
   * pointer while dragging, and both listening at once fights the drag).
   */
  setOrbitEnabled(on: boolean): void {
    this.controls.controls.enabled = on;
  }

  /** Turntable about a world point; see Controls.rotateAzimuthAbout. */
  orbitAzimuthAbout(centre: Vector3, deg: number): void {
    if (this.refuseMove()) return;
    this.controls.rotateAzimuthAbout(centre, deg);
    this.invalidate();
  }

  /** Where the camera is and what it looks at, to come back to (placeCameraTurned). */
  cameraMark(): { position: Vector3; target: Vector3 } {
    const { position, target } = this.controls.getState();
    return { position: new Vector3(...position), target: new Vector3(...target) };
  }

  /**
   * The camera at `mark`, turned `deg` about the vertical axis through
   * `centre` as the turntable turns it (orbitAzimuthAbout) - 0 puts it back
   * exactly. Any drift the orbit had left is stopped first. Stage's Save
   * turntable sets each frame's angle with it, from one mark, so a full
   * turn ends where it began however many frames it took.
   */
  placeCameraTurned(mark: { position: Vector3; target: Vector3 }, centre: Vector3, deg: number): void {
    // A turntable clip is refused before it starts (Stage); a turn put back to 0 is not a move.
    if (this.viewLocked && deg !== 0) return;
    this.controls.halt();
    this.controls.placeCamera(mark.position, mark.target);
    if (deg !== 0) this.controls.rotateAzimuthAbout(centre, deg);
    this.invalidate();
  }

  /**
   * Dolly by a multiplier (>1 out, <1 in), towards the zoom focus for the
   * page point `at` when one is set; see Controls.dollyBy.
   */
  dolly(factor: number, at: ScreenPoint | null = null): void {
    if (this.refuseMove()) return;
    this.controls.dollyBy(factor, at);
    this.invalidate();
  }

  /**
   * Where zooms head (Sculpt's last edit or the surface under the pointer),
   * and who is told when one has scaled the view about its point; null for
   * the plain zoom to the orbit target. See Controls.setZoomFocus.
   */
  setZoomFocus(
    focus: ZoomFocus | null,
    onZoom: ((point: Vector3, s: number) => void) | null = null,
    surface: ZoomFocus | null = null,
  ): void {
    this.controls.setZoomFocus(focus);
    this.surfacePickOverride = surface;
    this.controls.onFocusZoom = onZoom;
  }

  /** Stop the orbit's damped drift where it is; see Controls.halt. */
  haltOrbit(): void {
    this.controls.halt();
  }


  private logAoDebug(): void {
    if (this.aoDebug) {
      // Surface the values that would explain "GTAO sees no occlusion": the
      // subject's world scale (drives the AO radius), the resolved AO radius and
      // samples, and the camera depth range (near/far against the subject
      // distance — a tiny near with a huge far wrecks depth precision).
      const size = this.subjectBox.getSize(new Vector3());
      console.log('[AO debug]', {
        subjectRadius: this.subjectRadius,
        aoRadius: this.aoNode?.radius.value,
        aoSamples: this.aoNode?.samples.value,
        aoResolutionScale: this.aoNode?.resolutionScale,
        cameraNear: this.camera.near,
        cameraFar: this.camera.far,
        targetDistance: this.controls.targetDistance(),
        subjectSize: { x: size.x, y: size.y, z: size.z },
      });
    }
  }

  /**
   * Build the node postprocessing graph: a scene pass writing colour, depth and
   * view-space normals (MRT), feeding a Ground-Truth AO node whose sample count
   * and render scale follow the device tier, and the cavity term sculpt mode
   * uses. Four composites come out of it - the viewer's and sculpt mode's,
   * each with GTAO and without - and rebuildOutput() puts one on screen, with
   * a depth-of-field gather over it when DoF is on.
   */
  /** The environment background came, went or changed map: the scene pass clears to nothing while a plate is under it. */
  private syncPlate(): void {
    const on = this.environment.plate() !== null;
    const target = this.sceneMrt as unknown as {
      setClearColor(name: string, color: number, alpha: number): void;
      clearColors: Record<string, unknown>;
    } | null;
    if (target && on !== this.plateShown) {
      if (on) target.setClearColor('output', 0x000000, 0);
      else delete target.clearColors.output;
    }
    this.plateShown = on;
    this.invalidate();
  }

  private noteTimer = 0;

  /** A word that is not an error, in the environment loading hint's place, for a few seconds. */
  private quietNote(text: string): void {
    this.envLoadingEl.textContent = text;
    this.envLoadingEl.hidden = false;
    window.clearTimeout(this.noteTimer);
    this.noteTimer = window.setTimeout(() => {
      this.envLoadingEl.hidden = true;
      this.envLoadingEl.textContent = 'Loading environment…';
    }, 5000);
  }

  private buildPipeline(): void {
    const tier = SHADOW_TIERS[detectQuality()];
    // The scene keeps its 4x MSAA here, the canvas has none (SCENE_SAMPLES);
    // setAntialias takes it away for the still frame's own smoothing.
    const scenePass = pass(this.scene, this.camera, CANVAS_MSAA ? {} : { samples: SCENE_SAMPLES });
    this.scenePass = scenePass;
    // GTAO reads colour, depth and view-space normals. Normals come from an MRT
    // target (read via .sample()): GTAONode's alternative depth-reconstruction
    // path dereferences the pass depth texture at shader-build time, which isn't
    // a valid texture yet, so that path fails to compile.
    //
    // The wire overlay (both wire materials) is no part of what GTAO reads
    // or of what it darkens. It used to draw into the scene pass like a
    // surface: its pixels wrote their own view-space normal over the
    // surface's (a line has none, so GTAO read garbage along every wire),
    // and its colour went through the AO multiply with the surface under
    // it. Now it writes to a target of its own, 'wire' (premultiplied
    // colour and coverage, 8 bits, cleared to nothing), and leaves colour
    // and normals exactly as the surface left them (an alpha of 0 under the
    // material's blending keeps what is there); depth is as it was, since
    // the wire never wrote any. Every composite lays the wire over its
    // result, after the AO. The surface writes nothing there, being opaque,
    // so a wire behind it is overdrawn as the depth test says.
    const wireMrt = (colourOut: Node): Node =>
      mrt({ output: colourOut, normal: vec4(0, 0, 0, 0), wire: vec4(materialColor, materialOpacity) }) as unknown as Node;
    for (const m of [this.wireMaterial, this.wireLineMaterial, ...this.lamps.materials]) {
      m.mrtNode = wireMrt(vec4(0, 0, 0, 0)) as unknown as typeof m.mrtNode;
      m.needsUpdate = true;
    }
    const sceneMrt = mrt({ output, normal: normalView, wire: vec4(0, 0, 0, 0) });
    this.sceneMrt = sceneMrt;
    // Normals and the wire go through the material's blending, as the colour does (the
    // default overwrites): that is what lets the wire draw to its own target alone.
    sceneMrt.setBlendMode('normal', new BlendMode(MaterialBlending));
    sceneMrt.setBlendMode('wire', new BlendMode(MaterialBlending));
    sceneMrt.setClearColor('wire', 0x000000, 0);
    scenePass.setMRT(sceneMrt);
    scenePass.getTexture('wire').type = UnsignedByteType;
    // The environment background is no part of the scene pass: the pass leaves nothing (alpha 0) where
    // it is, and the plate - drawn sharp, blurred as a picture - is laid under the pixels by what is
    // missing of them. The pass's colour is premultiplied (cleared to nothing, blended over it), so
    // the model's edge is its own colour and its own coverage, with no background in it to blur.
    const sceneColour = scenePass.getTextureNode('output');
    const plate = new BackgroundPlateNode(this.camera, () => this.environment.plate(), placeholderTexture(), () =>
      this.orthographic ? (360 / Math.PI) * Math.atan(this.camera.getFilmHeight() / (2 * this.focalLength)) : null,
    );
    this.plateNode = plate;
    const colour = (sceneColour as unknown as ReturnType<typeof vec4>).add(
      (plate as unknown as ReturnType<typeof vec4>).mul(float(1).sub((sceneColour as unknown as { a: ReturnType<typeof float> }).a)),
    );
    const wireTex = scenePass.getTextureNode('wire');
    // The wire over a composite: what it covers shows through at (1 - coverage).
    const withWire = (base: unknown): Node =>
      (base as ReturnType<typeof vec4>).mul(vec4(vec3(float(1).sub(wireTex.a)), float(1))).add(vec4(wireTex.rgb, float(0))) as unknown as Node;
    const depthTex = scenePass.getTextureNode('depth');
    const normalTex = scenePass.getTextureNode('normal');

    // The ground in what GTAO and depth of field read (Vidar, 2026-12-18). The ground writes no depth
    // (makeShadowCatcherMaterial, makeFloorMaterial), so the cavity, which reads the scene pass's depth,
    // never sees it: no outline at its edge, no line where the near plane cuts it. GTAO reads a depth and
    // normals of its own: the scene's, and where the scene left a pixel empty while the ground is shown,
    // the ground plane continued to the horizon. The ground and the background below the horizon then have
    // one depth, so GTAO finds no step at the ground's edge and still darkens where the subject meets the
    // ground; above the horizon the background stays at the far plane, and nothing darkens it there. Depth
    // of field reads the plane only within the ground's own square: the depth the ground used to write.
    const fl3 = (n: unknown): ReturnType<typeof vec3> => n as ReturnType<typeof vec3>;
    const fl1 = (n: unknown): ReturnType<typeof float> => n as ReturnType<typeof float>;
    const nearU = uniform(this.camera.near).onRenderUpdate(() => this.camera.near);
    const farU = uniform(this.camera.far).onRenderUpdate(() => this.camera.far);
    const viewMatU = uniform(this.camera.matrixWorldInverse);
    const projInvU = uniform(this.camera.projectionMatrixInverse);
    const groundOnU = uniform(0).onRenderUpdate(() => (this.ground.visible ? 1 : 0));
    const groundAtU = uniform(new Vector3()).onRenderUpdate(() => this.ground.position);
    const groundHalfU = uniform(0).onRenderUpdate(() => this.ground.scale.x / 2);
    const sceneDepth = fl1((depthTex as unknown as { sample: (u: unknown) => { r: unknown } }).sample(uv()).r);
    // The pixel's ray in view space (the eye at the origin), and the ground plane: its normal and a point on it.
    const rayDir = fl3(getViewPosition(uv(), float(1), projInvU as never)).normalize();
    const planeNormal = fl3(fl3((viewMatU as unknown as ReturnType<typeof vec4>).mul(vec4(0, 1, 0, 0) as never)).xyz).normalize();
    const planePoint = fl3((viewMatU as unknown as ReturnType<typeof vec4>).mul(vec4(groundAtU, float(1)) as never)).xyz;
    const across = fl1(rayDir.dot(planeNormal as never));
    const along = fl1(fl1(planePoint.dot(planeNormal as never)).div(across.min(-1e-6) as never));
    const hit = fl3(rayDir.mul(along as never));
    const planeDepth = fl1(viewZToPerspectiveDepth(hit.z as never, nearU as never, farU as never));
    // The eye above the ground, the ray going down onto it, the point short of the far plane, nothing of the scene there.
    const onPlane = fl1(planePoint.dot(planeNormal as never))
      .lessThan(0)
      .and(across.lessThan(-1e-6))
      .and(planeDepth.lessThan(1))
      .and(sceneDepth.greaterThanEqual(1))
      .and(fl1(groundOnU).greaterThan(0.5));
    const local = fl3(hit.sub(planePoint as never));
    const axisX = fl3((viewMatU as unknown as ReturnType<typeof vec4>).mul(vec4(1, 0, 0, 0) as never)).xyz;
    const axisZ = fl3((viewMatU as unknown as ReturnType<typeof vec4>).mul(vec4(0, 0, 1, 0) as never)).xyz;
    const inSquare = fl1(fl1(local.dot(axisX as never)).abs())
      .lessThanEqual(groundHalfU)
      .and(fl1(fl1(local.dot(axisZ as never)).abs()).lessThanEqual(groundHalfU));
    // r: GTAO's depth; g: depth of field's. Full floats: near the far plane half floats cannot tell depths apart.
    const groundDepth = rtt(
      vec4(select(onPlane, planeDepth, sceneDepth), select(onPlane.and(inSquare), planeDepth, sceneDepth), float(0), float(1)) as unknown as Node,
      null,
      null,
      { type: FloatType, format: RGFormat, depthBuffer: false } as unknown as { type: typeof FloatType },
    );
    const groundNormal = rtt(
      select(onPlane, vec4(planeNormal, float(0)), (normalTex as unknown as { sample: (u: unknown) => unknown }).sample(uv()) as never) as unknown as Node,
      null,
      null,
      { type: HalfFloatType, depthBuffer: false } as unknown as { type: typeof HalfFloatType },
    );
    this.groundDepthRtt = groundDepth;
    this.groundNormalRtt = groundNormal;

    const aoNode = softAo(groundDepth as unknown as Node, groundNormal as unknown as Node, this.camera);
    aoNode.samples.value = tier.aoSamples;
    aoNode.resolutionScale = tier.aoResolutionScale;
    // GTAO turns its slices per pixel by a 5x5 noise tile and leaves the
    // averaging to whoever reads it. Read raw, the tile printed as a hatch
    // over every partly occluded surface, and as a black one once the
    // strength went up. three's edge-aware denoise averages it along a
    // surface and not across an edge (depth and normal weighted).
    const aoClean = denoise(aoNode.getTextureNode(), groundDepth as never, groundNormal as never, this.camera);
    // The denoise gets a pass and a texture of its own. Inline, its 16-tap
    // loop ran inside the output shader on every frame, so a stroke could
    // not hold the AO without paying for the denoise anyway; drawn to a
    // texture, holding it is skipping its pass (updateFrameMode). One
    // channel at half float, the same pixels it computed inline.
    const aoRtt = rtt(aoClean as unknown as Node, null, null, {
      type: HalfFloatType,
      format: RedFormat,
      depthBuffer: false,
    } as unknown as { type: typeof HalfFloatType });
    const updateRtt = aoRtt.updateBefore.bind(aoRtt);
    aoRtt.updateBefore = (frame) => {
      if (aoRtt.autoUpdate || aoRtt.textureNeedsUpdate) this.aoRttRenders++;
      return updateRtt(frame);
    };
    this.aoRtt = aoRtt;
    const aoTerm = (aoRtt as unknown as { r: ReturnType<typeof float> }).r.clamp(1e-4, 1);
    // Strength is an exponent on the term: 0 none, 1 the term as computed, 2
    // its square. It was a blend, mix(1, term, strength), which past 1 ran
    // below zero wherever the term fell under 1 - 1/strength and was floored
    // to black there - every half-occluded pixel at strength 2. A power
    // deepens the same pixels without ever crossing zero.
    const aoFactor = pow(aoTerm, this.aoStrengthU);

    // Sculpt-mode composite: a small depth-only SSAO (8 taps), the cavity.
    // Depth ignores facet normals, so flat shading shows no grid at facet
    // edges (a normal-divergence term did); only real creases occlude.
    const suv = uv();
    // near/far must be bound to the SCENE camera explicitly. The contextual
    // cameraNear/cameraFar accessors update per render call, and this code
    // runs in the pipeline's fullscreen quad, whose orthographic camera
    // (near 0, far 1) makes perspectiveDepthToViewZ collapse to ~0 for every
    // pixel - which is why the cavity term never darkened anything.
    const camNearU = uniform(this.camera.near).onRenderUpdate(() => this.camera.near);
    const camFarU = uniform(this.camera.far).onRenderUpdate(() => this.camera.far);
    // The debug views' depth ramp: eight subject radii to white, which was
    // the old 400 units at the old sculpt scale, and reads the same on
    // real units (and on any project's own size).
    const debugDepthU = uniform(400).onRenderUpdate(() => this.subjectRadius * 8);
    // TSL's generated typings are narrower than the runtime accepts, so the
    // uv/accumulator seams cast through the shared Node type.
    const viewDist = (uvNode: unknown): Node =>
      perspectiveDepthToViewZ(
        depthTex.sample(uvNode as never).r,
        camNearU,
        camFarU,
      ).negate() as unknown as Node;
    const centerDist = viewDist(suv) as ReturnType<typeof float>;
    // The cavity: how far the taps of an opposed pair sit nearer than the
    // centre, in the taps' own length (a flank's slope), so a crease reads the
    // same at any distance, zoom and image size. It darkens hollows and
    // nothing else:
    //  - The tap radius is the Radius control in CSS pixels of the working
    //    view (a fraction of the view's height, so a capture at any size takes
    //    the same fraction), made a length at the centre's depth from the
    //    projection. Each tap's depth difference is divided by it.
    //  - The surface's own tilt is taken out (read from the antisymmetric part
    //    of a pair at another scale), so a slope, however grazing, is flat;
    //    what is left is the lesser of the two flanks' rises (a hollow with
    //    both sides rising) or, for one side only (an inner corner), a share of
    //    their mean. A convex ridge, a plane and the faces of a flat-shaded
    //    low-poly sphere come out negative or zero: the mean cannot exceed the
    //    sag and a ridge sags the other way.
    //  - A flank whose depth is more than a couple of tap lengths off the
    //    surface's own plane is another surface (a nose in front of a cheek,
    //    the background): it counts for nothing. And a flank has to be there
    //    at the next scale in as well, rising the same in tap lengths: a step
    //    (an outline) is not there yet at the inner tap, a wall or a crease's
    //    side is. A pair with a tap off the picture counts for nothing too.
    //  - Two scales, the radius and 2.5 times it, each on two axes: a pore
    //    and a crease each register, the wider one lightly (a broad hollow
    //    beside a form's edge is not what this is for). 8 taps and the
    //    centre: 9 depth reads a pixel, as before.
    const camProjYU = uniform(1).onRenderUpdate(() => this.camera.projectionMatrix.elements[5]);
    const viewHeightU = uniform(1).onRenderUpdate(() => Math.max(1, this.container.clientHeight));
    const fl = (n: unknown): ReturnType<typeof float> => n as ReturnType<typeof float>;
    const radiusUv = fl(fl(this.sculptAoRadiusU).div(viewHeightU as never));
    const tapUv = vec2(fl(screenSize.y).div(fl(screenSize.x) as never), float(1)).mul(radiusUv as never);
    // View-space length of one radius at the centre's depth (a unit of view height is 2 d / P11).
    const tapLength = fl(centerDist).mul(2).div(camProjYU as never).mul(radiusUv as never);
    const scaleK = [1, 2.5];
    const edge = vec2(0.5, 0.5).div(screenSize);
    // How far inside the picture a point is (a fraction of the view's height), faded in over `by`.
    const within = (p: unknown, by: unknown): ReturnType<typeof float> => {
      const q = p as ReturnType<typeof vec2>;
      const gap = fl(fl(q.x.min(float(1).sub(q.x) as never)).min(fl(q.y.min(float(1).sub(q.y) as never)) as never));
      return fl(smoothstep(float(0), by as never, gap));
    };
    const same = (r: ReturnType<typeof float>): ReturnType<typeof float> =>
      fl(float(1).sub(smoothstep(float(CAVITY_JUMP[0]), float(CAVITY_JUMP[1]), r.abs()) as never));
    let term: Node = float(0);
    // Two axes, each measured at three scales: how far each tap sits nearer than the centre, in tap lengths.
    for (const [ox, oy] of [[1, 0], [0, 1]] as Array<[number, number]>) {
      const rises = scaleK.map((k) => {
        const off = vec2(ox * k, oy * k).mul(tapUv as never);
        const pa = suv.add(off);
        const pb = suv.sub(off);
        const fade = radiusUv.mul(k * 0.5);
        const keep = fl(within(pa, fade).mul(within(pb, fade) as never));
        // A tap off the edge of the picture reads the edge pixel, not the far side (and counts for nothing).
        const inside = (p: unknown): unknown => (p as ReturnType<typeof vec2>).clamp(edge as never, vec2(1, 1).sub(edge as never) as never);
        const len = tapLength.mul(k);
        const a = viewDist(inside(pa)) as ReturnType<typeof float>;
        const b = viewDist(inside(pb)) as ReturnType<typeof float>;
        return {
          ra: fl(fl(centerDist).sub(a as never).div(len as never)),
          rb: fl(fl(centerDist).sub(b as never).div(len as never)),
          keep,
        };
      });
      // The surface's own tilt along this axis, from the pair of the other scale (a plane's flank
      // rises are the same in tap lengths at any scale).
      const tiltOf = (i: number): ReturnType<typeof float> =>
        fl(fl(rises[i].rb.sub(rises[i].ra as never).mul(0.5)).clamp(float(-2.5), float(2.5) as never).mul(rises[i].keep as never));
      const source = [1, 0];
      rises.forEach((r, i) => {
        // A flank that is one surface rises the same in tap lengths at the next scale in.
        const inner = i > 0 ? rises[i - 1] : r;
        const rises1 = (x: ReturnType<typeof float>, y: ReturnType<typeof float>): ReturnType<typeof float> =>
          fl(float(1).sub(smoothstep(float(CAVITY_CONTINUOUS[0]), float(CAVITY_CONTINUOUS[1]), fl(x.sub(y as never)).abs()) as never));
        const continuous = fl(rises1(r.ra, inner.ra).mul(rises1(r.rb, inner.rb) as never));
        const t = tiltOf(source[i]);
        const ra = fl(r.ra.add(t as never));
        const rb = fl(r.rb.sub(t as never));
        const mean = fl(ra.add(rb as never).mul(0.5));
        const depth = fl(ra.min(rb as never)).max(mean.mul(CAVITY_ONE_SIDE) as never);
        const crease = smoothstep(float(CAVITY_RAMP[0]), float(CAVITY_RAMP[1]), depth)
          .mul(same(ra)).mul(same(rb)).mul(r.keep as never).mul(continuous as never).mul(CAVITY_SCALE_GAIN[i]);
        term = fl(term).max(crease as never) as unknown as Node;
      });
    }
    // Softness: the term is drawn to a target of its own and a short blur along each axis, weighted by
    // depth so it never reaches onto another surface, softens it. At 0 the blur passes are skipped and
    // the composite reads the term as it is.
    const softU = this.cavitySoftU;
    const base = fl(term);
    let occlusion: ReturnType<typeof float>;
    const rttOpts = { type: HalfFloatType, format: RedFormat, depthBuffer: false } as unknown as { type: typeof HalfFloatType };
    const cavRtt = rtt(base as unknown as Node, null, null, rttOpts);
    this.cavRtts = [cavRtt];
    // A depth-aware blur along one axis: Gaussian weights over nine taps spread to about two sigma,
    // each tap counted only when its depth is on the centre's surface (a slope under a few to one).
    const blurPass = (src: ReturnType<typeof rtt>, dx: number, dy: number): ReturnType<typeof rtt> => {
      const q = uv();
      const d0 = viewDist(q) as ReturnType<typeof float>;
      const sigma = fl(this.sculptAoRadiusU).mul(softU).mul(0.75);
      const stepPx = sigma.mul(0.5);
      const pxLen = fl(d0).mul(2).div(camProjYU as never).div(viewHeightU as never);
      const at = (o: unknown): ReturnType<typeof float> => fl((src as unknown as { sample(u: unknown): { r: unknown } }).sample(o).r);
      let sum = at(q);
      let wsum = fl(float(1));
      for (let i = 1; i <= 4; i++) {
        const g = Math.exp(-((i * 0.5) ** 2) / 2);
        for (const sgn of [1, -1]) {
          const o = vec2(dx * sgn, dy * sgn).mul(stepPx.mul(i) as never).div(screenSize as never);
          const pq = q.add(o).clamp(edge as never, vec2(1, 1).sub(edge as never) as never);
          const di = viewDist(pq) as ReturnType<typeof float>;
          const slope = fl(fl(di.sub(d0 as never)).abs().div(fl(stepPx.mul(i).mul(pxLen as never)).max(1e-9) as never));
          const w = fl(float(1).sub(smoothstep(float(3), float(6), slope) as never)).mul(g);
          sum = fl(sum.add(at(pq).mul(w as never) as never));
          wsum = fl(wsum.add(w as never));
        }
      }
      return rtt(sum.div(wsum as never) as unknown as Node, null, null, rttOpts);
    };
    const blurH = blurPass(cavRtt, 1, 0);
    const blurV = blurPass(blurH, 0, 1);
    this.cavRtts = [cavRtt, blurH, blurV];
    const raw = fl((cavRtt as unknown as { r: unknown }).r);
    const blurred = fl((blurV as unknown as { r: unknown }).r);
    occlusion = fl(select(softU.greaterThan(0), blurred, raw) as never);
    const sculptAo = float(1)
      .sub((occlusion as ReturnType<typeof float>).mul(this.cavityStrengthU))
      .clamp(0.35, 1);

    // The cavity gates itself through its strength (1.0 at strength 0), so
    // Off and Cavity share a composite. GTAO is the one thing that leaves
    // the graph when it is not chosen: its pass and the denoise are the
    // heaviest work here, and they used to run on every frame, picked or
    // not, gated only by a zero strength. Switching it on or off now costs
    // one rebuild of the output, as turning DoF on or off always has.
    const shade = (factor: unknown): Node =>
      withWire(colour.mul(vec4(vec3(factor as never), float(1))));
    this.composites = {
      viewer: { plain: withWire(colour), ao: shade(aoFactor) },
      sculpt: { plain: shade(sculptAo), ao: shade(sculptAo.mul(aoFactor as never)) },
    };
    // Depth of field's depth: the scene's, and the ground within its square (see groundDepth above).
    this.viewZNode = perspectiveDepthToViewZ(
      (groundDepth as unknown as { g: unknown }).g as never,
      nearU as never,
      farU as never,
    ) as unknown as Node;
    // Diagnostic view for ?aodebug in sculpt: channels expose each stage so a
    // dead cavity can be blamed on depth, ramp or composite in one frame.
    this.sculptAoDebugNode = vec4(
      (centerDist as unknown as ReturnType<typeof float>).div(debugDepthU),
      (occlusion as ReturnType<typeof float>),
      sculptAo,
      float(1),
    ) as unknown as Node;
    // ?aodebug in the viewer: the GTAO term the composite multiplies by, as
    // greyscale (1 = open ... 0 = fully occluded).
    this.aoDebugNode = vec4(vec3(aoTerm), float(1)) as unknown as Node;
    // ?dofdebug: scene depth as distance/(8 radii) greyscale, through the SAME
    // bound-uniform conversion the cavity uses. A model-vs-background
    // gradient proves the depth texture and conversion; note DoF itself
    // keeps getViewZNode() - its contextual camera accessors resolve
    // correctly inside the DoF node's own passes (verified by A/B), unlike
    // in this pipeline's final output quad, where the cavity had to bind
    // the camera explicitly.
    this.dofViewZDebugNode = vec4(
      vec3(
        (perspectiveDepthToViewZ(
          scenePass.getTextureNode('depth'),
          camNearU,
          camFarU,
        ) as unknown as ReturnType<typeof float>)
          .negate()
          .div(debugDepthU),
      ),
      float(1),
    ) as unknown as Node;

    this.aoNode = aoNode;
    this.aoDenoise = aoClean;
    // The still frame's sum, and the output that reads it (used by the
    // 'still' and 'off' anti-aliasing modes; rebuildOutput picks).
    this.accumulate = new AccumulateNode(this.composites.viewer.plain);
    this.accumulateOut = (this.accumulate.getTextureNode() as ReturnType<typeof float>).div(this.aaCountU) as unknown as Node;
    this.pipeline = new RenderPipeline(this.renderer);
    // In AO-debug, show the raw occlusion values (1 = unoccluded ... 0 = fully
    // occluded) without the ACES/sRGB output transform, so the buffer reads true.
    if (this.aoDebug || this.dofDebug) this.pipeline.outputColorTransform = false;
    this.applyAoStrength();
    this.applyAoRadius();
    this.applyDof();
    this.plateShown = false;
    this.syncPlate();
    this.rebuildOutput();
  }

  /** The depth-of-field gather over a composite, built the first time it is asked for. */
  private dofOver(base: Node): Node {
    let node = this.dofNodes.get(base);
    if (!node) {
      const viewZ = this.viewZNode as never;
      node = dof(base as never, viewZ, this.dofFocusU, this.dofRangeU, this.dofBokehU) as unknown as Node;
      this.dofNodes.set(base, node);
    }
    return node;
  }

  /**
   * Select the pipeline output: the viewer's or sculpt mode's composite, with
   * GTAO or without, and the depth-of-field gather over it when DoF is on (so
   * neither GTAO nor the gather is in the graph, or costs anything, while it
   * is off). The pipeline applies tone mapping + sRGB on output.
   */
  private rebuildOutput(force = false): void {
    const c = this.composites;
    if (!this.pipeline || !c) return;
    let out: Node;
    if (this.sculptShading && this.aoDebug && this.sculptAoDebugNode) {
      out = this.sculptAoDebugNode;
    } else if (!this.sculptShading && this.dofDebug && this.dofViewZDebugNode) {
      out = this.dofViewZDebugNode;
    } else if (!this.sculptShading && this.aoDebug && this.aoDebugNode) {
      // Diagnostic view: the GTAO term as greyscale. Uniform white means GTAO
      // computed no occlusion anywhere; visible dark creases mean AO works and
      // the composite/strength is the problem instead.
      out = this.aoDebugNode;
    } else {
      const base = c[this.sculptShading ? 'sculpt' : 'viewer'][this.aoEnabled ? 'ao' : 'plain'];
      const picture = this.dofEnabled ? this.dofOver(base) : base;
      // 'still' and 'off' draw through the sum, which a moving view replaces
      // every frame and a still one adds jittered samples to; 'always'
      // draws the picture straight, from the MSAA scene pass.
      if (this.aaMode !== 'always' && this.accumulate && this.accumulateOut) {
        if (this.accumulateInput !== picture) {
          this.accumulate.setInput(picture);
          this.accumulateInput = picture;
          force = true; // the sum's own pass rebuilds with the output
        }
        out = this.accumulateOut;
      } else {
        out = picture;
      }
      if (this.overlayWanted) {
        // Tone mapped and encoded here (the pipeline's own transform off), so the pictures blend in display space.
        let shown = this.overlayBase.get(out);
        if (!shown) {
          shown = renderOutput(out as never) as unknown as Node;
          this.overlayBase.set(out, shown);
        }
        out = this.overlay.compose(shown);
        this.pipeline.outputColorTransform = false;
      }
    }
    if (this.pipeline.outputNode === out && !force) return;
    this.pipeline.outputNode = out;
    this.pipeline.needsUpdate = true;
    // A new output may bring GTAO into the graph: a stroke holds an AO only
    // once one has been drawn for the view (updateFrameMode).
    this.aoValid = false;
  }

  /** Drive the effective AO strength: the user intensity when enabled, else 0. */
  private applyAoStrength(): void {
    this.aoStrengthU.value = this.aoEnabled ? this.aoIntensity : 0;
  }

  /**
   * The AO's sample radius, in world units: the length asked for in a
   * scene on real units, whatever the subject's size; else a share of the
   * subject's radius, as a scene without real units and a record from
   * before the length have it (aoWorldRadius). Again whenever the subject
   * is fitted or the floor is held or let go (which is how a scene says it
   * is on real units).
   */
  private applyAoRadius(): void {
    if (!this.aoNode) return;
    const radius = this.aoWorldRadius();
    this.aoNode.radius.value = radius;
    // The denoise's depth tolerance is in world units too (its default of 5
    // is a small fraction of a subject here, or most of one): a neighbour
    // further off this pixel's tangent plane than a quarter of the radius
    // is another surface, and is not averaged in.
    if (this.aoDenoise) this.aoDenoise.depthPhi.value = Math.max(radius * 0.25, 1e-4);
  }

  /**
   * Map the aperture (f-stop) and subject scale to the DoF node's focus-band
   * range and maximum bokeh radius. The focus distance itself tracks the orbit
   * target per frame (updateDofFocus).
   */
  private applyDof(): void {
    this.dofRangeU.value = Math.max(this.dofFStop * this.subjectRadius * DOF_RANGE_SCALE, 1e-3);
    this.dofBokehU.value = DOF_BLUR_PX / this.dofFStop;
  }

  /**
   * Drive the focus distance. With a tap-to-focus lock, it's the camera→locked
   * point distance (so focus stays on that spot through orbit/dolly); otherwise
   * it tracks the orbit target, biased across the subject depth by the slider.
   */
  private updateDofFocus(): void {
    const focus = this.dofFocusPoint
      ? this.camera.position.distanceTo(this.dofFocusPoint)
      : this.controls.targetDistance() + (this.dofFocus * 2 - 1) * this.subjectRadius;
    this.dofFocusU.value = Math.max(focus, 0.01);
  }

  // --- anti-aliasing when still --------------------------------------------

  /**
   * Choose the anti-aliasing (AntialiasMode). The editors set theirs from
   * Preferences while they are mounted; the viewer and embeds keep 'always'.
   * Moving to or from 'always' changes the scene pass's MSAA, which
   * rebuilds the output and recompiles the scene's pipelines once, here;
   * going still, smoothing, holding and moving again never do
   * (updateAntialias).
   */
  setAntialias(mode: AntialiasMode): void {
    if (mode === this.aaMode) return;
    this.aaMode = mode;
    const scene = this.scenePass as unknown as { options: { samples?: number } } | null;
    if (scene && !CANVAS_MSAA) scene.options.samples = mode === 'always' ? SCENE_SAMPLES : 0;
    this.resetStill();
    this.rebuildOutput(true);
    this.invalidate();
  }

  getAntialias(): AntialiasMode {
    return this.aaMode;
  }

  /**
   * The picture changed: a still frame's smoothing starts over from the
   * plain frame, at once. Every setter here that changes what is drawn
   * calls this, as do the lights, the materials and the environment (their
   * onChange), the editors' redraw requests, input over the view
   * (onActivity) and a resize; a stroke, drag or camera move counts for as
   * long as it lasts (updateAntialias). A smoothed image cannot outlive
   * what it shows.
   */
  invalidate(): void {
    this.lastChange = performance.now();
    if (this.aaSamples > 0) this.resetStill();
  }

  /** Back to the plain frame: the sum replaced each frame, no camera offset. */
  private resetStill(): void {
    this.aaSamples = 0;
    if (this.accumulate) this.accumulate.mode = 'replace';
    this.aaCountU.value = 1;
    if (this.camera.view?.enabled) this.camera.clearViewOffset();
  }

  /**
   * Once a frame, before it renders. While anything changes the frame is
   * plain (the sum replaced by it). Once nothing has for STILL_AA_AFTER_MS,
   * each frame adds one sample drawn through a sub-pixel camera offset, the
   * last plain frame being the first; at STILL_AA_SAMPLES the sum is held,
   * and nothing is drawn but its average until the next change. Held, the
   * image is the same every frame: no shimmer.
   */
  private updateAntialias(now: number): void {
    const acc = this.accumulate;
    if (!acc || this.aaMode === 'always' || this.capturing || this.readbackHold) return;
    if (this.interaction !== null) this.lastChange = now;
    if (this.aaMode === 'off' || now - this.lastChange < STILL_AA_AFTER_MS) {
      if (this.aaSamples > 0 || acc.mode !== 'replace') this.resetStill();
      return;
    }
    if (this.aaSamples >= STILL_AA_SAMPLES) {
      acc.mode = 'hold';
      if (this.camera.view?.enabled) this.camera.clearViewOffset();
      return;
    }
    this.addStillSample();
  }

  /**
   * Set up the next sample: the camera offset by its sub-pixel step, the
   * sum told to add, and the count the output divides by. The step is in
   * the drawing buffer's pixels, whatever its size (a capture renders
   * denser than the screen), and the view keeps the camera's own aspect.
   */
  private addStillSample(): void {
    const acc = this.accumulate;
    if (!acc) return;
    if (this.aaSamples === 0) this.aaSamples = 1; // the plain frame already in the sum
    const [jx, jy] = STILL_OFFSETS[this.aaSamples];
    const buffer = this.renderer.getDrawingBufferSize(this.bufferSize);
    const fh = buffer.y;
    const fw = fh * this.camera.aspect;
    this.camera.setViewOffset(fw, fh, (jx * fw) / buffer.x, jy, fw, fh);
    acc.mode = 'add';
    this.aaSamples++;
    this.aaCountU.value = this.aaSamples;
  }

  /** Scratch for addStillSample. */
  private readonly bufferSize = new Vector2();

  /** The anti-aliasing as the meter says it: "4× MSAA", "off …", "plain …" (not yet still), "9/16", "16/16 held". */
  private antialiasState(): string {
    if (this.aaMode === 'always') return '4× MSAA';
    if (this.aaMode === 'off') return 'off (thumbnails smoothed)';
    if (this.aaSamples === 0) return `plain (smooths after ${STILL_AA_AFTER_MS / 1000} s still)`;
    const held = this.accumulate?.mode === 'hold';
    return `${this.aaSamples}/${STILL_AA_SAMPLES}${held ? ' held' : ''}`;
  }

  // --- desktop pacing ------------------------------------------------------

  /**
   * The desktop app's launch state and what changes after it (the battery,
   * the display moved to). Browsers never call this: they hold every frame
   * for the display themselves.
   */
  setPacing(p: Partial<Pacing>): void {
    this.pacing = { ...this.pacing, ...p };
    const { uncapped, displayHz } = this.pacing;
    // Uncapped, rAF's spacing is the frame time, not the display's: the
    // meter's budget comes from the display Electron reports instead, or
    // 60 Hz where it reports none, as the idle pacing assumes.
    this.frameStats.setDisplayPeriod(uncapped ? 1000 / (displayHz > 0 ? displayHz : 60) : 0);
    this.wake();
  }

  getPacing(): Pacing {
    return { ...this.pacing };
  }

  /**
   * Input arrived: a loop paced because it was idle draws its next frame
   * now rather than on its timer. On battery the cap holds while working
   * too, so input leaves the timer be (it is never more than a refresh off).
   */
  wake(): void {
    this.lastInput = performance.now();
    if (!this.pacer || this.capturing || this.isPaced()) return;
    clearTimeout(this.pacer);
    this.pacer = 0;
    this.rafId = requestAnimationFrame(this.loop);
  }

  /** Input over the view, a key, or a panel control moved (see the constructor). */
  private readonly onActivity = (): void => {
    // Not under a smoothed picture that waits to be read: a plain frame would be read in its place.
    if (this.readbackHold) this.activityHeld = true;
    else this.invalidate();
    this.wake();
  };

  /**
   * Nothing has happened for IDLE_AFTER_MS: no input, no camera move, no
   * stroke or drag, no playback, and no still frame part-way through its
   * smoothing (which should finish at full speed).
   */
  private idle(now: number): boolean {
    const smoothing = this.aaMode !== 'always' && this.aaSamples > 0 && this.accumulate?.mode !== 'hold';
    return (
      now - this.lastInput > IDLE_AFTER_MS &&
      now - this.lastCameraMove > IDLE_AFTER_MS &&
      this.interaction === null &&
      !this.timeline.playing &&
      !smoothing
    );
  }

  /** Whether the next frame is paced to the display (the meter and the tests read this). */
  isPaced(now = performance.now()): boolean {
    const p = this.pacing;
    return p.uncapped && (p.onBattery || this.idle(now));
  }

  /**
   * Ask for the next frame. Browsers, and the desktop app with v-sync on,
   * already hold each frame for the display. With v-sync off the app draws
   * as fast as frames finish while you work; idle, or on battery all the
   * time, it waits on a timer until a refresh period after this frame
   * began, so it never draws frames the display cannot show.
   */
  private scheduleNext(frameStart: number): void {
    if (this.isPaced(frameStart)) {
      const hz = this.pacing.displayHz > 0 ? this.pacing.displayHz : 60;
      const wait = frameStart + 1000 / hz - performance.now();
      if (wait > 1) {
        this.pacer = window.setTimeout(() => {
          this.pacer = 0;
          this.rafId = requestAnimationFrame(this.loop);
        }, wait);
        return;
      }
    }
    this.rafId = requestAnimationFrame(this.loop);
  }

  /** Fast frames apply: an editor is mounted, and Preferences says Fast frames. */
  private fastActive(): boolean {
    return this.fastFrames && settings.get('interactionLook') === 'fast';
  }

  /**
   * Decide what this frame draws, after everything that moves the camera has
   * run and before it renders (see fastFrames).
   *
   * Under a stroke ('stroke': the editor says so, and the camera is still)
   * the AO texture from the last full frame stays: GTAO and its denoise are
   * skipped, and nothing outside the brush changes, so pen-down shows no
   * pop. While anything moves ('move': the camera, the gizmo, a pose drag) a
   * held screen-space AO would smear across the view, so the AO is drawn,
   * on every frame and in full, as a still frame draws it. It used to be
   * dropped while anything moved and faded back in after (owner report:
   * the AO vanished on every turn of the model and came back a moment
   * later). Fewer samples while moving were tried and left out: in this
   * GTAO the count sets how many steps reach inside the radius, so half
   * the samples drew half the darkening or less (17 to 72% of it on the
   * mannequin, at 2 to 5 cm), and the AO deepened as the view stopped,
   * which is the same complaint. A held AO is always one drawn for the
   * view on screen: after a move, a stroke draws one frame before
   * holding. The fill and rim shadows hold under a stroke and redraw in
   * turn while things move (Lighting.scheduleShadows).
   *
   * None of it builds, compiles or allocates anything: passes are skipped
   * and the shadows' update flags change. The skipped passes were compiled
   * by the full frames before, and keep their targets.
   */
  private updateFrameMode(now: number, dt: number): void {
    const moved = this.cameraMoved();
    if (moved) this.lastCameraMove = now;
    const navigating = this.controls.isHeld() || now - this.lastCameraMove < MOVED_WITHIN_MS;
    const probe = this.interactionProbe?.() ?? null;
    let kind: InteractionKind | null = probe === 'move' || navigating ? 'move' : probe;
    if (this.debugInteraction !== undefined) kind = this.debugInteraction;
    // Come to rest from a coast: what the damping still owes the view is a
    // fraction of a pixel, but it creeps on, and the creep adds up against
    // the last place the camera counted as moving, so it could count once
    // more a moment later and drop the AO again as it faded back in (the
    // latency suite caught it). The coast ends here instead.
    if (this.interaction === 'move' && kind === null && !this.controls.isHeld()) this.controls.halt();
    this.bracketInteraction(kind, probe !== null || this.controls.isHeld());
    this.interaction = kind;

    const fast = this.fastActive();
    const ao = this.aoNode;
    const denoise = this.aoRtt;
    const hold = fast && kind === 'stroke' && this.aoValid && !moved;
    if (ao) ao.skip = hold;
    if (denoise) denoise.autoUpdate = !hold;
    // GTAO's own depth and normals are held with it; depth of field reads the depth too, so it is not held while that shows.
    if (this.groundNormalRtt) this.groundNormalRtt.autoUpdate = !hold;
    if (this.groundDepthRtt) this.groundDepthRtt.autoUpdate = !hold || this.dofEnabled;
    // The cavity's target and its blur passes draw only while the cavity shows (and the blur only with Softness).
    const cavityOn = this.cavityStrengthU.value > 0 && this.sculptShading;
    this.cavRtts.forEach((r, i) => (r.autoUpdate = cavityOn && (i === 0 || this.cavitySoftU.value > 0)));
    // Not held: this frame draws the AO for the view as it now stands.
    if (!hold) this.aoValid = this.aoEnabled;
    this.lighting.scheduleShadows(
      fast && kind === 'stroke' ? 'hold' : fast && kind === 'move' ? 'stagger' : 'all',
      this.frameNo,
    );
    this.spotReduced = fast && kind !== null;
  }

  /**
   * Whether the camera turned or moved this frame by more than about a
   * quarter of a pixel (CAMERA_STILL_EPS), measured from where it last
   * counted as moving, so a slow creep still adds up.
   */
  private cameraMoved(): boolean {
    const cam = this.camera;
    const dist = Math.max(this.controls.targetDistance(), 1e-6);
    // 1 - |q.q'| is about angle^2 / 8 for small turns.
    const turned = 1 - Math.abs(cam.quaternion.dot(this.lastCamQuat));
    const shifted = cam.position.distanceTo(this.lastCamPos) / dist;
    const moved = shifted > CAMERA_STILL_EPS || turned > (CAMERA_STILL_EPS * CAMERA_STILL_EPS) / 8;
    if (moved) {
      this.lastCamPos.copy(cam.position);
      this.lastCamQuat.copy(cam.quaternion);
    }
    return moved;
  }

  /**
   * Whether the camera is off where it last counted as moving, by the same
   * quarter-pixel margin, without moving that mark: for a readback taken
   * between frames, after a camera change no frame has seen yet.
   */
  private cameraDrifted(): boolean {
    const cam = this.camera;
    const dist = Math.max(this.controls.targetDistance(), 1e-6);
    const turned = 1 - Math.abs(cam.quaternion.dot(this.lastCamQuat));
    const shifted = cam.position.distanceTo(this.lastCamPos) / dist;
    return shifted > CAMERA_STILL_EPS || turned > (CAMERA_STILL_EPS * CAMERA_STILL_EPS) / 8;
  }

  /** True from an interaction's end until the frame after it has rendered. */
  private interactionEnding = false;

  /**
   * Bracket each stroke or drag with the build counters, so the meter (and
   * a test) can say what one cost: from the frame it began through the
   * first full frame after it ended, the frame the skipped passes return
   * in. Only a person starts one - a stroke, a pose or gizmo drag, a pointer
   * on the view - and the coast after it stays inside; the camera moving on
   * its own (the framing at boot, while the first frames compile) does not.
   */
  private bracketInteraction(kind: InteractionKind | null, byUser: boolean): void {
    if (kind !== null && byUser && !this.interactionStart) this.interactionStart = this.renderCounters();
    if (!this.interactionStart) return;
    this.interactionEnding = kind === null;
  }

  private finishInteraction(): void {
    this.interactionEnding = false;
    const start = this.interactionStart;
    if (!start) return;
    const now = this.counters;
    this.lastInteractionDelta = {
      nodeBuilds: now.nodeBuilds - start.nodeBuilds,
      programs: now.programs - start.programs,
      pipelines: now.pipelines - start.pipelines,
      textures: now.textures - start.textures,
      buffers: now.buffers - start.buffers,
      bindGroups: now.bindGroups - start.bindGroups,
    };
    this.interactionStart = null;
  }

  /**
   * Render the scene to the canvas. The renderer is initialized up front (see
   * Viewer.create), so per-frame rendering is synchronous.
   */
  private renderOnce(): void {
    if (this.debugSkipRender) return;
    // Every render is a frame of its own (frameClock.ts): a readback's
    // sixteen in a row each redraw the scene.
    this.clock.tick();
    if (this.dofEnabled) this.updateDofFocus(); // focus plane tracks the orbit target
    if (this.wireframeOn && this.sculptWires.size) this.refreshSculptWires();
    this.syncBackdropNode();
    this.followBackdropColour();
    // The spots: placed for this render, their shadow maps drawn only if what they see changed; the lamps drawn in Stage, never in a picture.
    this.lighting.updateSpotShadows(this.frameNo, this.spotReduced && !this.capturing);
    this.lamps.setHidden(this.capturing || this.stillsRatio !== null || this.readbackDepth > 0);
    this.lamps.update(this.lighting);
    if (this.pipeline) this.pipeline.render();
    else this.renderer.render(this.scene, this.camera);
  }

  /**
   * Render and wait until the frame has settled on the canvas, so an immediate
   * read-back (drawImage during capture) sees the rendered pixels. One
   * animation-frame yield after the synchronous render lets the WebGPU canvas
   * stage.
   */
  private async renderForReadback(smooth = true, samples = STILL_AA_SAMPLES): Promise<void> {
    this.readbackDepth++;
    try {
      await this.renderForReadbackInner(smooth, samples);
    } finally {
      this.readbackDepth--;
      if (!this.readbackHold) this.lampsBack();
    }
  }

  private async renderForReadbackInner(smooth: boolean, samples: number): Promise<void> {
    const acc = this.accumulate;
    this.refitShadows();
    // A camera moved since the last frame (directly, by code) makes a held
    // or part-smoothed image stale: start from a plain frame of this view.
    // Anything else that changes the picture says so (invalidate), as
    // Armature does when it hides its handles for its picture.
    if (this.aaSamples > 0 && this.cameraDrifted()) this.resetStill();
    if (smooth && acc && this.aaMode !== 'always') {
      // Thumbnails, and anything else published, are smooth whatever the
      // screen shows (owner call): the still frame's samples are finished
      // now, one render each, from a plain frame if there is none. A view
      // already held costs one render.
      const target = Math.max(1, Math.min(STILL_AA_SAMPLES, Math.round(samples)));
      if (this.aaSamples < target) {
        if (this.aaSamples === 0) {
          acc.mode = 'replace';
          this.aaCountU.value = 1;
          this.renderOnce();
        }
        do {
          this.addStillSample();
          this.renderOnce();
        } while (this.aaSamples < target);
        acc.mode = 'hold';
        this.camera.clearViewOffset();
      }
      this.readbackHold = true; // until the caller has read it (endReadback)
      this.renderOnce();
    } else {
      this.renderOnce();
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }

  /**
   * The next frame has the lamps a picture went without. Asked for once the picture has been read: any
   * sooner starts the still frame over, and the read finds a plain frame where the smoothed one was.
   */
  private lampsBack(): void {
    if (this.lamps.isWanted() && this.readbackDepth === 0) this.invalidate();
  }

  /** The canvas has been read: the loop's anti-aliasing goes on as before. */
  private endReadback(): void {
    if (!this.readbackHold) return;
    this.readbackHold = false;
    this.lampsBack();
    if (this.activityHeld) {
      this.activityHeld = false;
      this.invalidate();
    }
  }

  private setRenderScale(maxRatio: number): void {
    const ratio = Math.min(this.startRatio, maxRatio);
    if (ratio === this.renderer.getPixelRatio()) return;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.invalidate(); // the still frame's sum is reallocated at the new size
  }

  /**
   * The knobs adaptive quality turns (adaptive.ts), each from the tier's
   * own setting: uniforms, shadow schedules and map sizes, and the pixel
   * ratio. Nothing here rebuilds a shader, and the anti-aliasing mode is
   * never one of them.
   */
  private qualityKnobs(): QualityKnobs {
    return {
      hasAo: () => this.aoEnabled,
      setAoSamples: (share) => {
        if (this.aoNode) this.aoNode.samples.value = Math.max(4, Math.round(this.tierAoSamples * share));
        this.invalidate();
      },
      setAoResolution: (share) => {
        if (this.aoNode) this.aoNode.resolutionScale = this.tierAoScale * share;
        this.invalidate();
      },
      setShadowEconomy: (on) => this.lighting.setShadowQuality(on, this.shadowMapShare),
      pixelRatioSteps: () => [1.75, 1.5, 1.25, 1].filter((cap) => cap < this.startRatio),
      setPixelRatioCap: (cap) => this.setRenderScale(cap),
      setShadowMapScale: (share) => {
        this.shadowMapShare = share;
        this.lighting.setShadowQuality(this.adaptive.level >= 3, share);
      },
    };
  }

  /** Adaptive quality's shadow map share, kept beside the economy it is set with. */
  private shadowMapShare = 1;

  /** Per-frame hook (sculpt mode: light follow + cursor re-projection). */
  onTick: (() => void) | null = null;
  /**
   * Called right AFTER the orbit controls have updated. Anything that needs
   * the final camera for the frame - or needs to override it - belongs here;
   * onTick runs before the controls and gets overwritten.
   */
  onPostControls: (() => void) | null = null;

  /**
   * The frames the GPU may still be drawing, oldest first, at most
   * FRAMES_IN_FLIGHT: each, asked with the time, says whether its work is
   * done (or waited on past GPU_WAIT_MAX_MS), and once it says so it has
   * let go of its fence.
   */
  private readonly gpuPending: Array<(now: number) => boolean> = [];

  /** Let go of every wait (its fence deleted): nothing is held after this. */
  private releaseGpu(): void {
    for (const done of this.gpuPending) done(Infinity);
    this.gpuPending.length = 0;
  }

  /** Refreshes held for the GPU and refreshes in all, this window and the last whole one (about a second each). */
  private readonly heldNow = { held: 0, ticks: 0, since: 0 };
  private heldLast: { held: number; ticks: number } | null = null;

  private countRefresh(now: number, held: boolean): void {
    const w = this.heldNow;
    if (now - w.since >= 1000) {
      if (w.since > 0) this.heldLast = { held: w.held, ticks: w.ticks };
      w.held = 0;
      w.ticks = 0;
      w.since = now;
    }
    w.ticks++;
    if (held) w.held++;
  }

  /** The meter's "held for GPU" row: how many refreshes of the last second drew nothing, waiting on the GPU. */
  private heldText(): string {
    const l = this.heldLast;
    const depth = `${FRAMES_IN_FLIGHT} frame${FRAMES_IN_FLIGHT === 1 ? '' : 's'} in flight`;
    if (!l) return `measuring · ${depth}`;
    return `${l.held}/${l.ticks} refreshes (${l.ticks ? Math.round((100 * l.held) / l.ticks) : 0}%) · ${depth}`;
  }

  /**
   * Add a wait on what the GPU has been given up to now (the frame just
   * rendered): a fence on WebGL 2, the queue's own promise on WebGPU.
   * Where neither can be had, nothing is added and nothing is held.
   */
  private gateOnGpu(): void {
    const since = performance.now();
    const b = this.renderer.backend as { isWebGPUBackend?: boolean; device?: GPUDevice; gl?: WebGL2RenderingContext | null };
    const late = (now: number): boolean => now - since > GPU_WAIT_MAX_MS;
    try {
      if (b.isWebGPUBackend) {
        if (!b.device) return;
        let done = false;
        // A lost device settles the promise too, one way or the other.
        b.device.queue.onSubmittedWorkDone().then(
          () => (done = true),
          () => (done = true),
        );
        this.gpuPending.push((now) => done || late(now));
        return;
      }
      const gl = b.gl;
      if (!gl || gl.isContextLost()) return;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) return;
      gl.flush(); // a fence not yet flushed may never signal
      this.gpuPending.push((now) => {
        // A lost context has nothing left to wait for, and its sync is gone with it.
        if (gl.isContextLost()) return true;
        if (!late(now) && gl.getSyncParameter(sync, gl.SYNC_STATUS) === gl.UNSIGNALED) return false;
        gl.deleteSync(sync);
        return true;
      });
    } catch {
      // Nothing to wait on: this frame is not held for.
    }
  }

  /** Those waiting on whenFramesDrawn, each with the frameNo it waits for. */
  private drawnWaiters: { at: number; ok: () => void }[] = [];

  /**
   * Resolves once the loop has drawn `n` more frames, in a microtask right
   * after the nth frame's render, while its canvas still holds it. A
   * refresh skipped for the GPU (see the loop) is not a frame. For the
   * tests, which used to count refreshes.
   */
  whenFramesDrawn(n = 1): Promise<void> {
    return new Promise((ok) => this.drawnWaiters.push({ at: this.frameNo + Math.max(1, n), ok }));
  }

  private readonly loop = (rafTime?: number): void => {
    const now = performance.now();
    // FRAMES_IN_FLIGHT frames at most: while the GPU has that many still
    // to finish, this refresh draws nothing, nor ticks, nor counts as a
    // frame (the meter, the still frame's samples, adaptive quality and
    // frameNo all see only drawn frames; the meter counts the refreshes
    // held, apart). A real GPU is done long before the next
    // refresh and never waits here; a software rasterizer (seconds a
    // frame) would otherwise queue frames faster than it draws them, and
    // every input, and leaving the page, would wait for the whole queue
    // (10 s and more, measured in headless Chromium).
    const pending = this.gpuPending;
    while (pending.length && pending[0](now)) pending.shift();
    const held = pending.length >= FRAMES_IN_FLIGHT;
    this.countRefresh(now, held);
    if (held) {
      this.frameStart = now; // the main thread was free: no stall
      this.scheduleNext(now);
      return;
    }
    // The stall watchdog (perfLog): frames this far apart mean the main
    // thread was held up, which is what a freeze on the device is. The note
    // is the previous frame's own share (tick, controls, render); the rest
    // of the gap went to something outside the loop.
    if (this.frameStart > 0 && now - this.frameStart > STALL_MS) {
      perfLog.record('stall', now - this.frameStart, `frame ${formatMs(this.frameWork)}`);
    }
    this.frameStart = now;
    this.scheduleNext(now);
    this.onTick?.();
    this.timer.update();
    const raw = this.timer.getDelta();
    if (raw > 0) this.fps += (1 / raw - this.fps) * 0.1; // smoothed
    // Clamp dt so a backgrounded tab (which pauses rAF) can't return a huge
    // delta and lurch the playhead across many frames on the next visible tick.
    const dt = Math.min(raw, 0.1);

    // While buffering, the clock holds (dt 0) so the playhead never runs ahead
    // of what can be shown — playback resumes in order instead of skipping.
    this.timeline.update(this.updateBuffering() ? 0 : dt);
    const target = this.timeline.frameIndex();

    if (target !== this.targetIndex) {
      this.targetIndex = target;
      this.streamer.setPlayhead(target);
      this.onFrame?.(target);
    }

    // Show the target frame if resident; otherwise hold the most recent decoded
    // frame at or before it (a frame arriving out of order must never flash ahead
    // and snap back). Fall back to the overall nearest only when nothing at or
    // behind the target is resident, e.g. a backward scrub into an unloaded gap.
    let geom = this.streamer.get(target);
    let shownIndex = target;
    if (!geom) {
      const pick =
        this.streamer.nearestResidentAtOrBefore(target) ??
        this.streamer.nearestResident(target);
      if (pick !== null) {
        geom = this.streamer.get(pick);
        shownIndex = pick;
      }
    }
    if (geom && shownIndex !== this.displayedIndex) {
      this.display.geometry = geom;
      this.wireframe.geometry = geom;
      this.displayedIndex = shownIndex;
      this.invalidate();
    }

    this.controls.update(dt);
    this.onPostControls?.();
    // After everything that moves the camera this frame: the near plane
    // follows the distance it ended at.
    this.controls.syncLimits();
    this.updateFrameMode(now, dt);
    // The shadow frusta, for where the subject and the view now are.
    this.refitShadows();
    // The desktop suite's hook draws nothing, so there is nothing to sum.
    if (this.debugSkipRender) this.resetStill();
    else this.updateAntialias(now);
    // Adaptive quality judges a window a second, and changes anything only
    // between strokes and drags, the view still for a moment.
    this.adaptive.tick(
      now,
      () => this.frameStats.summary(),
      this.interaction === null && now - this.lastCameraMove > 300 && !this.capturing,
    );
    this.frameNo++;
    const encodeStart = performance.now();
    this.renderOnce();
    this.gateOnGpu();
    const end = performance.now();
    this.frameWork = end - now;
    // The loop's own share, the encode, and the input the frame carried;
    // rAF's own timestamp, aligned to the display, measures the refresh.
    const inputAt = this.frameStats.endFrame(rafTime ?? now, encodeStart - now, end - encodeStart, end);
    if (this.gpuTiming) this.sampleGpu(end, inputAt);
    if (this.interactionEnding) this.finishInteraction();
    if (this.drawnWaiters.length) {
      const due = this.drawnWaiters.filter((w) => w.at <= this.frameNo);
      this.drawnWaiters = this.drawnWaiters.filter((w) => w.at > this.frameNo);
      for (const w of due) w.ok();
    }
  };

  /**
   * A hidden tab gets no frames at all; coming back is not a stall, so the
   * watchdog starts over from the next one, and the meter does not read
   * the gap as a frame.
   */
  private readonly onVisibility = (): void => {
    this.frameStart = 0;
    this.frameStats.resetClock();
  };

  private readonly onResize = (): void => {
    // A capture owns the renderer size; a stray window resize must not clobber it.
    if (this.capturing) return;
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.camera.aspect = w / h;
    // Re-apply the lens so the focal length stays fixed across aspect changes
    // (recomputes the FOV and the projection matrix).
    this.applyLens();
    this.renderer.setSize(w, h);
    this.invalidate(); // a new size: the still frame's sum is reallocated
  };

  /**
   * Pointer-down pick. We begin tracking a press here; a double press —
   * double-click (mouse) or double-tap (touch) — is recognised on lift (see
   * onTapEnd), so a single press or a drag still passes through and orbits.
   */
  private readonly onPickPointer = (e: PointerEvent): void => {
    // Only the primary button opens a focus press; middle/right stay with
    // OrbitControls (pan/dolly). Touch reports button 0 for each finger.
    if (e.button !== 0) return;
    this.activeTouches.add(e.pointerId);
    // A second finger means pinch/two-finger pan — abort the press sequence.
    if (this.activeTouches.size > 1) {
      this.tapPointerId = -1;
      this.lastTapTime = -1;
      return;
    }
    this.tapPointerId = e.pointerId;
    this.tapStartX = e.clientX;
    this.tapStartY = e.clientY;
    this.tapStartTime = e.timeStamp;
    this.tapMoved = false;
  };

  /** A tracked finger that drifts past the slop is an orbit, not a tap. */
  private readonly onTapMove = (e: PointerEvent): void => {
    if (e.pointerId !== this.tapPointerId || this.tapMoved) return;
    const dx = e.clientX - this.tapStartX;
    const dy = e.clientY - this.tapStartY;
    if (dx * dx + dy * dy > TAP_SLOP * TAP_SLOP) this.tapMoved = true;
  };

  /**
   * Tap lift. A clean tap (no drift) that lands soon after, and near, the
   * previous one completes a double-tap and sets focus; otherwise it's banked
   * as the first tap. A drifted lift (an orbit) breaks any pending sequence.
   */
  /** Sculpt mode turns the double-tap focus off: two quick dabs are strokes. */
  tapToFocus = true;
  /** A double-tap here is not a focus request (Stage: on a light's handle or a lamp). */
  tapFocusVeto: ((clientX: number, clientY: number) => boolean) | null = null;

  private readonly onTapEnd = (e: PointerEvent): void => {
    this.activeTouches.delete(e.pointerId);
    if (!this.tapToFocus) {
      this.lastTapTime = -1;
      return;
    }
    if (e.pointerId !== this.tapPointerId) return;
    this.tapPointerId = -1;
    if (this.tapMoved) {
      this.lastTapTime = -1;
      return;
    }
    const dx = this.tapStartX - this.lastTapX;
    const dy = this.tapStartY - this.lastTapY;
    const isDouble =
      this.lastTapTime >= 0 &&
      this.tapStartTime - this.lastTapTime <= DOUBLE_TAP_MS &&
      dx * dx + dy * dy <= DOUBLE_TAP_DIST * DOUBLE_TAP_DIST;
    if (isDouble) {
      this.lastTapTime = -1; // consume — a third tap starts fresh
      if (this.tapFocusVeto?.(this.tapStartX, this.tapStartY)) return;
      e.preventDefault(); // suppress the synthesised click / double-tap zoom
      if (this.focusAtPointer(this.tapStartX, this.tapStartY)) {
        navigator.vibrate?.(15); // haptic confirm where supported (ignored on iOS)
      }
      return;
    }
    this.lastTapTime = this.tapStartTime; // bank as the first tap
    this.lastTapX = this.tapStartX;
    this.lastTapY = this.tapStartY;
  };

  /** A cancelled pointer (gesture stolen) drops the in-progress tap sequence. */
  private readonly onTapCancel = (e: PointerEvent): void => {
    this.activeTouches.delete(e.pointerId);
    if (e.pointerId === this.tapPointerId) this.tapPointerId = -1;
    this.lastTapTime = -1;
  };
}

function preventTouchDefault(e: TouchEvent): void {
  e.preventDefault();
}

/**
 * The WebGPU adapter in a line. Firefox-based browsers (Zen among them)
 * report nothing at all, deliberately, and the line says that rather than
 * looking like a fault.
 */
type RendererOptions = ConstructorParameters<typeof WebGPURenderer>[0] & {
  powerPreference?: GPUPowerPreference;
  trackTimestamp?: boolean;
};

/**
 * A WebGPURenderer, initialized: on WebGPU, or on three's WebGL 2 backend
 * when WebGPU is missing or refuses (three falls back by itself then), or
 * when WebGPU does not answer within WEBGPU_INIT_TIMEOUT_MS (which three
 * would wait on forever). The options come from a function because three
 * writes into the object it is given (its fallback hook).
 */
async function initRenderer(
  options: () => RendererOptions,
): Promise<{ renderer: WebGPURenderer; webgpuTimedOut: boolean }> {
  const first = new WebGPURenderer(options());
  let timer = 0;
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = window.setTimeout(() => resolve('timeout'), WEBGPU_INIT_TIMEOUT_MS);
  });
  try {
    const won = await Promise.race([first.init().then(() => 'ready' as const), timedOut]);
    if (won === 'ready') return { renderer: first, webgpuTimedOut: false };
  } finally {
    window.clearTimeout(timer);
  }
  // The abandoned renderer's canvas was never attached and nothing holds
  // it. Its own WebGL 2 fallback is switched off, so a late "no adapter"
  // fails quietly rather than opening a second WebGL context beside the
  // one below; should a late adapter come, the device it made is freed.
  (first as unknown as { _getFallback: unknown })._getFallback = null;
  first.init().then(
    () => first.dispose(),
    () => undefined,
  ).catch(() => undefined);
  console.warn(
    `Bozzetto: WebGPU did not answer in ${WEBGPU_INIT_TIMEOUT_MS / 1000} s; ` +
      'the viewer fell back to WebGL 2.',
  );
  const renderer = new WebGPURenderer({ ...options(), forceWebGL: true });
  await renderer.init();
  return { renderer, webgpuTimedOut: true };
}

export function describeAdapter(ai: { vendor?: string; architecture?: string; description?: string } | undefined): string {
  return (
    [ai?.description, ai?.vendor, ai?.architecture].filter(Boolean).join(' · ') ||
    'not reported by this browser'
  );
}

/** 1.6M, 820k, 950: a count the meter can print in a few characters. */
/** The clear coat and subsurface values the shared sculpt material reads off a display mesh: off until set (setSculptSurface). */
function initSurfaceUserData(mesh: Mesh): void {
  const u = mesh.userData;
  if (u.clearcoat === undefined) u.clearcoat = 0;
  if (u.clearcoatRoughness === undefined) u.clearcoatRoughness = DEFAULT_COAT_ROUGHNESS;
  if (u.subsurface === undefined) u.subsurface = 0;
  if (u.subsurfaceColor === undefined) u.subsurfaceColor = new Color(DEFAULT_SUBSURFACE_COLOR);
}

function formatCount(n: number): string {
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `${Math.round(n / 1e3)}k`;
  return String(n);
}

/** Three bytes read off a canvas, as the `#rrggbb` every colour in the app is. */
function rgbHex(r: number, g: number, b: number): string {
  const hex = (v: number): string => v.toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function clampOrdinal(value: number, count: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(count - 1, Math.max(0, Math.floor(value)));
}

/**
 * The shadow-only ground: black where a light's shadow falls, nothing elsewhere, and its darkness
 * thinning to nothing towards the plane's edge (SHADOW_FADE_INNER to SHADOW_FADE_OUTER), whichever
 * light the shadow is from.
 */
function makeShadowCatcherMaterial(): ShadowNodeMaterial {
  const m = new ShadowNodeMaterial({ opacity: 0.32 });
  // No depth: the cavity reads the scene pass's depth and must not see the ground (buildPipeline).
  m.depthWrite = false;
  m.opacityNode = materialOpacity.mul(float(1).sub(smoothstep(SHADOW_FADE_INNER, SHADOW_FADE_OUTER, uv().sub(0.5).length())));
  return m;
}

/**
 * Visible studio floor: a soft neutral plane whose alpha falls off in a circle
 * from the centre (UV-based, so the disc scales with the plane), fading into the
 * background at the edges. Receives shadows like any lit surface.
 */
function makeFloorMaterial(color: string, roughness: number): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ color, roughness, metalness: 0 });
  m.transparent = true;
  // No depth: the cavity reads the scene pass's depth and must not see the ground (buildPipeline).
  m.depthWrite = false;
  const d = uv().sub(0.5).length();
  m.opacityNode = float(1).sub(smoothstep(GROUND_FADE_INNER, GROUND_FADE_OUTER, d));
  return m;
}
