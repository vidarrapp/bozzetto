import { Color } from 'three';
import Enums from '@sculpt-vendor/misc/Enums';
import Tablet from '@sculpt-vendor/misc/Tablet';
import { DynamicsStore } from './dynamics';
import { PROFILE_REV, ProfileCurve, type StoredCurve } from './profile';
import {
  DEFAULT_RAKE_PRESET,
  RAKE_PRESETS,
  RakeBrush,
  SMOOTH_STRENGTH,
  STRENGTH_CM_LIMIT,
  STRENGTH_CM_MAX,
  STRENGTH_CM_SLIDER_STEP,
  STRENGTH_CM_STEP,
  StableSmooth,
  isStrengthCm,
  legacyStrengthCm,
  strengthPressureTerm,
} from './tools';
import { SURFACE_RELAX } from './surfaceSmooth';
import { LoopMasker, type LoopCut } from './loopMask';
import { SMOOTH_REV, type SavedRake, type SavedSmooth } from './ScenePersist';
import type { WorldScaleBrush } from './worldScale';
import type { TransformGizmo } from './transform';
import { isFormControlTarget, isTextEntryTarget, releaseFocusForChrome, tabShouldMoveFocus } from '../../ui/dom';
import { formatSliderNumber } from '../../ui/sliderEntry';
import { keymap } from '../../ui/keymap';
import { settings } from '../../ui/settings';
import { KEY_DRAG_DEG_PER_PX } from '../../viewer/Lighting';
import { perfLog } from '../../viewer/perfLog';
import type { SculptMesh } from '@sculpt-vendor/mesh/Mesh';
import type { SculptTool } from '@sculpt-vendor/editing/tools/SculptBase';
import type { SculptSession } from './SculptSession';
import type { BrushCursor } from './BrushCursor';
import { MeasureTool } from './measureTool';
import { placeOfAction, toolBars } from '../tools/bars';
import { ENGINE_TOOLS, toolById, type ToolDef } from '../tools/registry';
import { onApple } from '../../ui/platform';
import { cleanOwn, readOwn, writeOwn, type EngineTool } from '../tools/toolSettings';

/**
 * Ported from SculptGL.js's onDeviceDown/Move/Up state machine (plan 6.3),
 * with Bozzetto's arbitration and the plan 7.4 hotkey table. Listeners sit on
 * the viewer container in the capture phase, ahead of OrbitControls' canvas
 * handlers and the viewer's window shortcuts: a pointer-down that hits the
 * mesh starts a stroke and swallows the event; a miss falls through and
 * orbits. Claimed keys stopPropagation so the viewer bindings they shadow
 * (digits, w/s/r/f...) stay dormant until sculpt mode unmounts.
 *
 * Stroke modifiers, ZBrush-style: alt inverts the stroke (negative) for
 * tools that support it; ctrl paints mask, ctrl+alt unmasks (the Masking
 * tool is swapped in just for the stroke). Ctrl+shift with any brush is no
 * stroke: a drag across the model masks one side of an edge loop
 * (loopMask.ts; ctrl+shift+alt unmasks), and a click shows and hides
 * poly groups (polyGroups.ts); a ctrl click on the model that does not
 * move masks the poly group under it (+alt unmasks). Alt keydown is
 * preventDefaulted so Firefox's menu bar never steals the modifier.
 *
 * Fingers navigate (Preferences, on by default): with that choice a touch
 * never reaches the stroke, marquee or gizmo code below - one finger
 * orbits and two pan and zoom in every tool, and only the pen and the
 * mouse work on the scene. "Fingers sculpt too" keeps the older routing,
 * where a finger on the model strokes like the mouse.
 */

/** Environment hooks the shell drives outside the vendored core. */
export interface InputShellHooks {
  /** f: frame the whole current mesh. */
  frameModel(): void;
  /** a: frame every visible object in the scene. */
  frameAll(): void;
  /** Delete: the selected objects go (the Scene panel asks first). */
  deleteSelected(): void;
  /** Delete or Backspace in Stage: the picked spot light goes (false when the pick is not a spot). */
  deletePickedSpot(): boolean;
  /** Ctrl+m: a mirrored copy of the object across its symmetry axis. */
  mirrorSelected(): void;
  /** Ctrl+j: the selected objects become one, through voxel space. */
  mergeSelected(): void;
  /** Alt+q: show the active object alone, or bring the others back. */
  toggleSolo(): void;
  /**
   * Up / down arrows: the next or previous row of the Scene list becomes
   * the active object, as a click on it would (extend: as a shift+click).
   */
  stepObject(dir: 1 | -1, extend: boolean): void;
  /** Stroke end: remember where the work was, WITHOUT moving the view. */
  focusEdit(point: [number, number, number]): void;
  /** A paint stroke began: the active object owns its vertex colours now. */
  markPainted(): void;
  /** e/r/t/toolbar: enter the transform gizmo, or switch its mode. */
  transformMode(mode: 'all' | 'translate' | 'rotate' | 'scale'): void;
  /** t: the whole gizmo on, or off if it is up (the toolbar button's twin). */
  transformToggle(): void;
  /** The Select tool came or went (toolbar, panel and highlights follow). */
  selectModeChanged(on: boolean): void;
  /** The visible objects whose screen bounds meet a marquee (container px). */
  selectInRect(rect: { x0: number; y0: number; x1: number; y1: number }): SculptMesh[];
  /** q (or picking a brush): leave the gizmo and go back to sculpting. */
  transformExit(): void;
  /** A drag that missed the mesh is about to orbit / has finished. */
  orbitBegin(): void;
  orbitEnd(): void;
  /** The pen took over from navigating fingers: the view stops drifting where it is. */
  orbitHalt(): void;
  /** shift+s: toggle shadows; returns the new state (unused, for parity). */
  toggleShadows(): void;
  /** shift+w: toggle the wireframe overlay, as in the viewer. */
  toggleWireframe(): void;
  /** alt+r: arrange (unlock) or lock the reference pictures in the view. */
  toggleArrangeReferences(): void;
  /** l + drag: move the key light (in Stage, the light 1 to 5 picked) by azimuth/elevation degree deltas. */
  moveKeyLight(deltaAzimuth: number, deltaElevation: number): void;
  /** Stage: 1 to 5 pick which light L moves (0 key, 1 fill, 2 rim, 3 and 4 the spots). */
  pickLight(index: number): void;
  /**
   * Stage: a press at this point (client pixels) is on the drawn marker of a light that is not the picked one;
   * true picks that light, and the press is spent on the pick (it turns nothing and orbits nothing).
   */
  markerPick(x: number, y: number): boolean;
  /** Stage: a press at this point (client pixels) is on a spot light's drawn lamp; true picks that light for the drag. */
  lampAt(x: number, y: number): boolean;
  /** Stage: a press at this point is on a handle of the picked light (an axis arrow, the aim ring, a marker); true begins that drag. */
  handlePress(x: number, y: number): boolean;
  /** Stage: the pointer of a handle drag moved. */
  handleMove(x: number, y: number): void;
  /** Stage: the pointer of a handle drag is up. */
  handleRelease(): void;
  /** Arrow keys: turntable step around the subject (degrees). */
  orbitY(deltaDeg: number): void;
  /**
   * ctrl + drag off the model: dolly by a multiplier (>1 out, <1 in),
   * `at` the press that began it (client px), for where the zoom heads.
   */
  dolly(factor: number, at: { x: number; y: number }): void;
  /** Tab: close open panels, then clear the standing interface. */
  toggleChrome(): void;
  /** Shift+1 to 4 (ws.*): straight to a workspace from any other; the one you are in does nothing. */
  goWorkspace(to: 'armature' | 'sculpt' | 'paint' | 'stage'): void;
  /** Ctrl+S (file.save): Save to library, or for a guest the copy on this device at once. */
  save(): void;
  /** Space (play.toggle) in Stage: the turntable on or off. */
  togglePlay(): void;
  /** ctrl+h: show/hide the mask tint (the mask itself stays). */
  toggleMaskTint(): void;
  /** ctrl+e: extract the masked region at the palette's thickness. */
  extractMasked(): void;
  /** Shift+F: the poly group colours on or off. */
  toggleGroupColors(): void;
  /** Ctrl+G: the masked faces into a new poly group. */
  groupFromMask(): void;
}

/** A select-tool press that travels past this is a marquee, not a click. */
const MARQUEE_SLOP = 5;
/**
 * A Ctrl + Shift drag shorter than this (CSS px) is a click, which masks
 * nothing: it shows and hides poly groups (groupVisibilityClick).
 */
export const LOOP_CLICK_SLOP = 6;
/**
 * How far a finger may wander and still be a tap, when fingers navigate:
 * in the Select tool and under the gizmo a tap picks, as a click does,
 * and anything that travels farther orbits. A finger never lands as
 * still as a mouse, hence more room than the marquee's.
 */
const TAP_SLOP = 10;

/** Hold-key adjust modes for brush size (b) and strength (s). */
type AdjustMode = 'radius' | 'intensity' | null;

/**
 * The size control's travel (the rail, the Tool panel's slider, b-drags and
 * the wheel keys). A size typed into either slider may go past it (see
 * sliderEntry): the radius itself is held only to a whole pixel.
 */
const RADIUS_MIN = 5;
const RADIUS_MAX = 500;
const RADIUS_FLOOR = 1;
/**
 * The scene record's spacing revision: 1 since clay's default spacing went
 * from upstream's 0.15 to 0.1, which a record without it holds as a stored
 * value (see loadSpacing).
 */
export const SPACING_REV = 1;
const LEGACY_CLAY_SPACING = 0.15;

/** Dab spacing's floor: any tighter and a stroke lays down so many dabs it stalls. */
const SPACING_MIN = 0.02;

/**
 * A relative nudge held to a travel, without yanking a value already past
 * it back inside: from a size typed at 800, the larger-size key does
 * nothing and the smaller one steps down from 800, not from 500.
 */
function nudgeWithin(current: number, next: number, lo: number, hi: number): number {
  return Math.min(Math.max(hi, current), Math.max(Math.min(lo, current), next));
}

/**
 * Stroke-start grace: the full ring stays up this long before the
 * mid-stroke reduction, so pencils without hover (iPad) still see the
 * brush outline at the moment it lands (review request).
 */
const STROKE_REDUCE_DELAY_MS = 250;
/**
 * A second finger within this window of a touch stroke's start means the
 * whole thing was a navigation gesture: the stroke's dab is undone. Past
 * it the sculpting was deliberate and keeps its work (the fingers still
 * take over navigation either way).
 */
const GESTURE_GRACE_MS = 250;
/**
 * A stroke end at least this slow goes in the perf log: a frame at 60 Hz,
 * which is when the next stroke's first dab starts to wait on it.
 */
const STROKE_END_LOG_MS = 16;
/** Screen-ring feedback duration for keyboard size/strength nudges. */
const NUDGE_FLASH_MS = 450;
/**
 * Wheel-key steps (TourBox et al.): a 0..1 strength's per tick (the ; and '
 * keys too), and a strength in cm steps STRENGTH_CM_STEP; size is ~6%.
 */
const INTENSITY_STEP = 0.03;
/**
 * The hold-s drag: a 0..1 strength moves this much per pixel, a strength in
 * cm STRENGTH_CM_MAX / 200 per pixel (the slider's travel over 200 px, as
 * the fraction's).
 */
const INTENSITY_DRAG_PER_PX = 0.005;
/**
 * The strength indicator (owner call, 2026-10-31) shows only while the
 * strength is being adjusted: s held, a strength slider dragged, the ; '
 * keys pressed, and this long after the last change.
 */
const STRENGTH_LINGER_MS = 900;
/**
 * The scene record's strength revision (SculptSettings.strengthRev): 1
 * since Clay, Inflate, Crease and the Rake took their strength in cm. A
 * table without it holds 0..1 fractions (legacyStrengthCm).
 */
export const STRENGTH_REV = 1;

/** How a brush's Strength is measured and shown (InputShell.strengthSpec). */
export interface StrengthSpec {
  /** A length in cm (Clay, Inflate, Crease, the Rake), or a 0..1 fraction. */
  cm: boolean;
  /** The sliders' travel: 0 to this. */
  max: number;
  /** What a typed value is held to: 0 to this. */
  limit: number;
  /** The sliders' step. */
  step: number;
  /** The ; and ' keys' step. */
  keyStep: number;
  /** Printed after a cm value: ' cm' on real units, nothing in a scene from before them. */
  unit: string;
}
/**
 * Turntable stepping, retuned after wheel testing: a degree per tick was
 * too coarse to creep with and 8 degrees too slow to spin with, so the base
 * step is finer and the acceleration much steeper. The multiplier is the
 * tick RATE raised to a power, which spreads the range where a wheel
 * actually lives:
 *
 *   250ms gap (creeping)  x1   -> 0.4 deg      25ms gap (spinning) x60 -> 24 deg
 *   100ms gap             x5   -> 2.1 deg      50ms gap            x18 -> 7.2 deg
 */
const ORBIT_STEP_DEG = 0.4;
const ORBIT_ACCEL_REF_MS = 250;
const ORBIT_ACCEL_POW = 1.8;
const ORBIT_ACCEL_MAX = 60;
/**
 * ctrl-drag zoom: per-pixel exponent, so a drag of the same length changes
 * the framing by the same proportion however close you already are. About
 * 2x per 170px.
 */
const ZOOM_DRAG_RATE = 0.004;
/**
 * How far a ctrl press off the model may wander and still count as a tap.
 * Generous enough for a Pencil, which never lands perfectly still.
 */
const CTRL_DRAG_SLOP = 8;

/**
 * Whether a press is the main button's. On a Mac, Firefox reports Ctrl and the left button as the right
 * one (the system's right click), so there that press is the main button's too: Ctrl is the mask's.
 */
function mainButton(e: PointerEvent): boolean {
  return e.button === 0 || (e.button === 2 && e.ctrlKey && onApple());
}

export class InputShell {
  /** Set when the current stroke is an eyedropper, so the UI can re-read. */
  private pickedColor = false;
  /** Fired after the eyedropper changed the paint colour. */
  onPaintColorChange: (() => void) | null = null;
  /** Fired when a workspace setting changes (dynamics, paint colour...):
      none of these are edits, so without it the autosave never learned. */
  onBrushSettingsChange: (() => void) | null = null;
  /** Fired when the selected brush changes (digit keys or toolbar). */
  onToolChange: (() => void) | null = null;
  /** Fired whenever brush radius/strength/selection may have moved. */
  onBrushChange: (() => void) | null = null;
  /** Fired when a stroke has spent the Negative arm, so the toolbar can show it. */
  onNegativeChange: (() => void) | null = null;
  /**
   * Stroke work done for the coming frame, for the frame meter: the whole
   * handler's ms, the event's timestamp, and the vendored step's share
   * (picking, sculpting, normals; 0 for a stroke's end).
   */
  onWork: ((ms: number, eventTime: number, stepMs: number) => void) | null = null;
  /** How long the last stroke's end took (octree rebalance, undo tidy). */
  lastEndMs = 0;
  /**
   * The canvas's page rect, read once per press rather than on every move:
   * reading it after the cursor's SVG changed forces a style and layout
   * pass, and browsers that deliver several moves a frame paid that on each
   * one. A resize, a scroll and every press read it afresh.
   */
  private rect: DOMRect | null = null;
  private readonly forgetRect = (): void => {
    this.rect = null;
  };
  private rectObserver: ResizeObserver | null = null;
  /**
   * A hover moved the pointer and the surface under it is owed a pick.
   * Picked once a frame (flushHover), not on every move: a pick raycasts
   * every visible object, and some browsers deliver several moves a frame.
   */
  private hoverDue = false;

  private pointerId = -1;
  /** Device that owns the current stroke, so a Pencil can outrank a finger. */
  private strokePointerType = '';
  /** When the current stroke began (gesture-grace: see the two-finger branch). */
  private strokeStartedAt = 0;
  /**
   * The undo entry on top just before the current stroke pushed its own.
   * Identity, not depth: a full stack shifts and leaves the index put.
   */
  private undoStateAtStroke: unknown = undefined;
  /** Touch pointers currently on the glass (palms never appear; iPadOS eats them). */
  private readonly touchesDown = new Set<number>();
  /** performance.now() of the last pen event the shell saw, or -1 before any. */
  private lastPenAt = -1;
  /** True while re-dispatching a pointer event of ours to OrbitControls. */
  private handingToOrbit = false;
  /**
   * Fingers navigate: the fingers of the navigation gesture in progress,
   * whether OrbitControls has them already or one is still held back as
   * a possible tap (pendingFinger).
   */
  private readonly navTouches = new Set<number>();
  /**
   * Fingers that are down and do nothing: they landed while the pen or the
   * mouse was at work, or the pen took over from them (where the platform
   * delivers both; see takeOverFromFingers). Their moves and lifts are
   * swallowed, because OrbitControls follows every pointer that moves on
   * the page while it tracks any, and would read one of these as the
   * finger it is turning the view with.
   */
  private readonly inertTouches = new Set<number>();
  /**
   * The first finger of a gesture in the Select tool or under the gizmo,
   * held back from OrbitControls until it travels: lifted within TAP_SLOP
   * it is a tap, which picks as a click does; past it, it is handed on to
   * the orbit from where it has got to.
   */
  private pendingFinger: {
    pointerId: number;
    x: number;
    y: number;
    lastX: number;
    lastY: number;
    shift: boolean;
    ctrl: boolean;
  } | null = null;
  /**
   * Why the last pointerdown was accepted or dropped. The finger-blocks-the-
   * Pencil report has survived three fixes, each aimed at a different guess;
   * ?inputdebug=1 prints this so the next report says which one it is
   * instead of "nothing happens".
   */
  private verdict: ((text: string) => void) | null = null;
  /** Strokes begun since mount (the e2e suites count them). */
  private strokes = 0;
  /** Pointer that fell through to an orbit, or -1. */
  private orbitPointer = -1;
  /** The Negative latch (a long press on the toolbar button): every stroke inverts until a tap. */
  private negativeBase = false;
  /**
   * The Negative arm (a tap on the toolbar button): the next stroke that
   * can invert does, relative to the latch, and the arm clears when that
   * stroke ends. It waits as long as it takes - a press that misses the
   * model and orbits, or a stroke with a tool that has no negative, leaves
   * it set.
   */
  private negativeArmed = false;
  /** The stroke under way is the one the arm inverted; its end spends the arm. */
  private armedStroke = false;
  /** Tool whose _negative was overridden for the current stroke, if any. */
  private negativeOverride: { tool: SculptTool; prev: boolean } | null = null;
  /** Tool index swapped out for a ctrl-mask stroke, if any. */
  private maskPrevTool = -1;
  /**
   * The Smooth and Mask buttons: each latched (a long press) or armed for the
   * next stroke (a tap), as Carve is. A held Shift or Ctrl wins over both.
   * One of the two at a time.
   */
  private readonly strokeKeys = {
    smooth: { base: false, armed: false },
    mask: { base: false, armed: false },
  };
  /** Which button's arm the stroke under way took; its end spends it. */
  private armedKeyStroke: 'smooth' | 'mask' | null = null;
  /**
   * The Select tool (q): a mode of the shell rather than a vendor tool.
   * Presses pick and marquee-select objects instead of stroking; the
   * brushes and the gizmo are one key away.
   */
  private selectMode = false;
  /**
   * The Calipers tool (c): a mode of the shell, like Select. A press on the
   * model sets a measurement's point (measureTool.ts); it never strokes and
   * never makes an undo step.
   */
  private measureMode = false;
  /** The press carrying a calipers point (pen, mouse or a finger on an end). */
  private measureDrag: { pointerId: number } | null = null;
  /** The calipers' pointer logic; the panels and the overlay read it. */
  readonly measureTool: MeasureTool;
  /** The Calipers tool came or went (the toolbar, the Tool panel and the overlay follow). */
  onMeasureModeChange: ((on: boolean) => void) | null = null;
  private marquee: {
    pointerId: number;
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    dragging: boolean;
    shift: boolean;
    ctrl: boolean;
    hit: SculptMesh | null;
    el: HTMLDivElement | null;
  } | null = null;
  private adjust: AdjustMode = null;
  /**
   * The pointer whose press is driving the current b/s adjust, or -1 while
   * the key is held but nothing is pressed. Holding the key only ARMS the
   * adjust (owner call): the value moves while the pen or button is down
   * and stops the moment it lifts, so the hover jump a lifting pen sends
   * cannot throw the size across the screen.
   */
  private adjustPointer = -1;
  private adjustLastX = 0;
  private adjustLastY = 0;
  /**
   * ctrl+press that missed the mesh. Which gesture it is stays undecided
   * until the pointer either travels (zoom) or lifts in place (invert the
   * whole mask), the same tap-vs-drag split upstream used to choose
   * between inverting and clearing.
   */
  private ctrlEmpty: {
    x: number;
    y: number;
    lastY: number;
    pointerId: number;
    dragging: boolean;
  } | null = null;
  /**
   * Ctrl + Shift + drag with a brush: the edge-loop mask (owner call,
   * 2026-10-31). Positions are canvas CSS px; the cut is found on each
   * frame of the drag, previewed, and applied on release.
   */
  private loopDrag: {
    pointerId: number;
    x0: number;
    y0: number;
    x: number;
    y: number;
    unmask: boolean;
    raf: number;
  } | null = null;
  private loopMasker: LoopMasker | null = null;
  /**
   * A Ctrl press on the mesh, while it may still be a click: the face it
   * landed on, for Ctrl+click (mask that poly group) and Ctrl+Alt+click
   * (unmask it). A release that has not moved and has masked nothing
   * makes it the click.
   */
  private maskClick: { x: number; y: number; mesh: SculptMesh; face: number; state: unknown } | null = null;
  /** What the last poly-group click did (the tests read it). */
  lastGroupClick: { kind: 'isolated' | 'inverted' | 'showAll' | 'mask' | 'unmask' | 'none'; group: number; mesh: SculptMesh | null } | null = null;
  /** Shift held = smoothing (temp tool); the cursor previews it in blue. */
  private shiftHeld = false;
  private lKeyHeld = false;
  /**
   * View > Move light: the next drag on the view moves the key light, as
   * holding L does, then lets go. It rides on lKeyHeld for the press and
   * the move; what it adds is that only the drag counts (a touch has no
   * hover) and that its end disarms.
   */
  private lightArmed = false;
  private lightPointer = -1;
  /** The pointer dragging a spot light's lamp in Stage, and where it was last. */
  private lampPointer = -1;
  /** The pointer dragging a handle of the picked light (LightHandles), and none when -1. */
  private handlePointer = -1;
  private lampX = 0;
  private lampY = 0;
  /** Where the light drag measures from: set by the press (or the first move after L went down), NaN until then. */
  private lightFromX = NaN;
  private lightFromY = NaN;
  private strokeReduceTimer = 0;
  private lastOrbitTime = 0;
  private lastOrbitDir = 0;
  private lastClientX = 0;
  private lastClientY = 0;
  /** Last pointer position in viewport-absolute px (adjust/light drags). */
  private lastAbsX = 0;
  private lastAbsY = 0;

  constructor(
    private readonly session: SculptSession,
    private readonly container: HTMLElement,
    private readonly cursor: BrushCursor,
    /** Also read by the toolbar, which offers a pointer route to some of these. */
    readonly hooks: InputShellHooks,
  ) {
    this.measureTool = new MeasureTool(session);
  }

  /** Per-brush pressure dynamics (the WS4 palette binds to this). */
  readonly dynamics = new DynamicsStore(() => this.session.getSculptManager().getToolIndex());
  /** World-scale brush sizing; mode.ts owns it (it needs the three camera). */
  worldScale: WorldScaleBrush | null = null;
  /** Object transform gizmo; mode.ts owns it (it lives in the three scene). */
  transform: TransformGizmo | null = null;
  /**
   * Stage mode (mode.ts sets it): nothing on the scene answers a press
   * or a key. A finger navigates whatever Preferences says, the pen and the
   * mouse orbit wherever they land, and the brush ring stays away; the
   * held L still moves the light, which is the look and not the scene.
   */
  stageActive = false;
  /**
   * The Paint workspace is up (mode.ts sets it): its own tools answer on the
   * digits (the keymap's 'paint' mode), the sculpting brushes, Calipers and the
   * transform gizmo are put away, and Shift swaps the blur in over Paint only.
   */
  paintMode = false;
  /**
   * Another workspace has the view (Armature): this shell hears neither the pointer nor the keys
   * but the workspace keys (Shift+1 to 4), and the viewer's own handlers and that workspace's
   * take what it lets by.
   */
  held = false;
  /**
   * Asked before a stroke is let begin: true says the press is not a stroke (the posed mannequin
   * is not an object that can be sculpted, and asks about it); it orbits instead, as a press on
   * a locked object does.
   */
  strokeGate: ((e: PointerEvent) => boolean) | null = null;
  /** A paint stroke was refused before it started (a hidden layer, no layer to erase on): the shell says why. */
  onPaintRefused: ((why: string) => void) | null = null;

  install(): void {
    // Pen pressure routing lives in the dynamics store (per-brush toggles
    // and curves; defaults: size constant, strength fully dynamic).
    this.dynamics.install();
    // The eyedropper calls straight through to this; upstream's GUI sets it
    // and there is no null guard in the vendor, so picking a colour threw
    // right after it had (correctly) sampled one.
    for (const t of [Enums.Tools.PAINT, Enums.Tools.PICK]) {
      this.session
        .getSculptManager()
        .getTool(t)
        .setPickCallback?.(() => this.onPaintColorChange?.());
    }
    Tablet.pressure = 0.5;
    this.container.addEventListener('pointerdown', this.onPointerDown, true);
    this.container.addEventListener('pointermove', this.onPointerMove, true);
    this.container.addEventListener('pointerup', this.onPointerUp, true);
    this.container.addEventListener('pointercancel', this.onPointerUp, true);
    this.container.addEventListener('pointerleave', this.onPointerLeave, true);
    window.addEventListener('keydown', this.onKeyDown, true);
    window.addEventListener('keyup', this.onKeyUp, true);
    // Losing the window eats the keyup: without this, cmd/alt+tab (or an
    // iPad app switch) while b/s/l was held left the shell stuck in that
    // mode for good - every move resizing the brush, every press swallowed.
    window.addEventListener('blur', this.onWindowBlur);
    window.addEventListener('resize', this.forgetRect);
    window.addEventListener('scroll', this.forgetRect, { capture: true, passive: true });
    this.rectObserver = new ResizeObserver(this.forgetRect);
    this.rectObserver.observe(this.session.getCanvas());
    this.syncCursorBrush();
    // Hint that keyboard modifiers matter here (and match SculptGL's feel).
    this.session.setCanvasCursor('crosshair');
  }

  dispose(): void {
    this.cancelLoopDrag();
    this.dynamics.dispose();
    this.container.removeEventListener('pointerdown', this.onPointerDown, true);
    this.container.removeEventListener('pointermove', this.onPointerMove, true);
    this.container.removeEventListener('pointerup', this.onPointerUp, true);
    this.container.removeEventListener('pointercancel', this.onPointerUp, true);
    this.container.removeEventListener('pointerleave', this.onPointerLeave, true);
    window.removeEventListener('keydown', this.onKeyDown, true);
    window.removeEventListener('keyup', this.onKeyUp, true);
    window.removeEventListener('blur', this.onWindowBlur);
    window.removeEventListener('resize', this.forgetRect);
    window.removeEventListener('scroll', this.forgetRect, { capture: true });
    this.rectObserver?.disconnect();
    this.rectObserver = null;
    this.session.setCanvasCursor('default');
  }

  /**
   * Feed stylus pressure to the vendored Tablet state. The PointerEvent spec
   * reports 0.5 for pressed pressure-less devices (mouse, plain touch), which
   * is exactly Tablet's neutral value, so no per-device casing is needed;
   * a few browsers report 0 for active pressure-less touches, mapped back to
   * neutral here.
   */
  private feedPressure(e: PointerEvent): void {
    // A pen reports real pressure, including the zero it emits as the tip
    // leaves the glass and sometimes on first contact. Substituting a
    // "neutral" 0.5 there is not neutral at all: getPressureIntensity maps
    // pressure to 2p, so 0.5 is factor 1.0 - the full slider strength -
    // which stamped a hard dot at the end of a stroke, and now and then at
    // the start of one. Trust the pen; a zero should mean a no-op dab.
    if (e.pointerType === 'pen') {
      Tablet.pressure = Math.min(1, Math.max(0, e.pressure));
      Tablet.pen = true;
      return;
    }
    // Mouse and plain touch carry no usable pressure (a mouse reports a
    // flat 0.5 while held, touch usually 0), so they stay at the neutral
    // value that leaves strength on the slider setting. Not a pen: what
    // reads pressure as an amount (the clay layer) takes it as full.
    Tablet.pressure = 0.5;
    Tablet.pen = false;
  }

  /** Mirror upstream setMousePosition: device pixels relative to the canvas. */
  private setMouse(e: PointerEvent): void {
    this.setMouseAt(e.clientX, e.clientY);
  }

  private setMouseAt(clientX: number, clientY: number): void {
    const s = this.session;
    const rect = (this.rect ??= s.getCanvas().getBoundingClientRect());
    const ratio = s.getPixelRatio();
    s._mouseX = (clientX - rect.left) * ratio;
    s._mouseY = (clientY - rect.top) * ratio;
    this.lastClientX = clientX - rect.left;
    this.lastClientY = clientY - rect.top;
  }

  private currentTool(): SculptTool {
    return this.session.getSculptManager().getCurrentTool();
  }

  /** Push the active tool's radius/strength/color into the cursor overlay. */
  /** Re-read the brush into the cursor (the world-scale toggle needs it). */
  refreshBrushCursor(): void {
    this.syncCursorBrush();
  }

  private syncCursorBrush(): void {
    // Re-derive the pixel radius first: in world scale it depends on where
    // the camera is, so both the ring and the vendor's own reads of
    // _radius (dab spacing especially) have to see the current value.
    this.worldScale?.sync();
    const tool = this.currentTool();
    this.syncCursorTines();
    this.cursor.setBrush(tool._radius, typeof tool._intensity === 'number' ? tool._intensity : null);
    this.syncCursorStrength();
    const idx = this.session.getSculptManager().getToolIndex();
    this.cursor.setSmoothing(idx === Enums.Tools.SMOOTH || idx === Enums.Tools.PAINT_BLUR || this.shiftHeld || this.keyOn('smooth'));
    this.onBrushChange?.();
  }

  /**
   * What the strength indicator draws for the brush in hand (BrushCursor
   * setStrength): for a strength in cm, a line along the normal as tall as
   * a stroke pushes at the current pressure (a pen's when one is pressed,
   * else full: a mouse, a finger or a hovering pen), with the value beside
   * it; for a 0..1 strength the value alone. The brush's world radius lets
   * the screen ring off the model draw the line to the same scale.
   */
  private syncCursorStrength(): void {
    const tool = this.currentTool();
    if (typeof tool._intensity !== 'number') {
      this.cursor.setStrength(null);
      return;
    }
    const spec = this.strengthSpec();
    if (!spec.cm) {
      this.cursor.setStrength({ length: null, label: this.strengthText(), worldRadius: 0 });
      return;
    }
    const pressure = Tablet.pen && Tablet.pressure > 0 ? strengthPressureTerm() : 1;
    const worldRadius = this.worldScale?.isEnabled() ? this.worldScale.worldRadius() : this.session.getPicking().getWorldRadius();
    this.cursor.setStrength({ length: tool._intensity * pressure, label: this.strengthText(), worldRadius });
  }

  /**
   * The Rake's tines into the cursor (one circle per tine), or none for
   * every other brush and while Shift smooths. Read on every ring update,
   * so a knob moved in the Tool panel shows on the next move.
   */
  private syncCursorTines(): void {
    const manager = this.session.getSculptManager();
    if (manager.getToolIndex() === Enums.Tools.RAKE && !this.shiftHeld) {
      const rake = manager.getCurrentTool() as unknown as RakeBrush;
      this.cursor.setTines(rake.tines, rake.tineWidth, rake.taper);
    } else {
      this.cursor.setTines(0, 0, 0);
    }
  }

  /** A rake stroke's across axis, in world space, into the cursor (null before its first dab). */
  private syncCursorTineAxis(): void {
    const manager = this.session.getSculptManager();
    const rake = manager.getToolIndex() === Enums.Tools.RAKE ? (manager.getCurrentTool() as unknown as RakeBrush) : null;
    const a = rake?.strokeAcross;
    const mesh = this.session.getPicking().getMesh();
    if (!a || !mesh) {
      this.cursor.setTineAxis(null);
      return;
    }
    const m = mesh.getMatrix();
    const w = this.tineAxisWorld;
    w[0] = m[0] * a[0] + m[4] * a[1] + m[8] * a[2];
    w[1] = m[1] * a[0] + m[5] * a[1] + m[9] * a[2];
    w[2] = m[2] * a[0] + m[6] * a[1] + m[10] * a[2];
    this.cursor.setTineAxis(w);
  }

  private readonly tineAxisWorld: [number, number, number] = [0, 0, 0];

  // --- brush value access (side sliders + future palette) -----------------

  /**
   * How the size controls print getBrushRadius's value: times `scale`,
   * then `unit`. Screen pixels in screen scale; in world scale the radius
   * itself, in centimetres on real units (owner decision), and the bare
   * number in a scene from before them, whose units nobody has named. The
   * typed value goes back through the same pair (sliderEntry).
   */
  brushSizeDisplay(): { unit: string; scale: number } {
    const ws = this.worldScale;
    if (!ws?.isEnabled()) return { unit: ' px', scale: 1 };
    return this.session.getUnits() ? { unit: ' cm', scale: ws.unit() } : { unit: '', scale: 1 };
  }

  /**
   * Not every tool carries both: Drag, LocalScale and Transform have no
   * _intensity, and Transform has no _radius either. Callers get a usable
   * number rather than undefined; use hasBrushIntensity() to decide
   * whether a control for it should exist at all.
   */
  getBrushRadius(): number {
    // World scale moves the slider's meaning: it owns a world radius, and
    // the tool's _radius is a derived pixel count that changes with the
    // camera. Reading _radius here would make the slider jump as you zoom.
    if (this.worldScale?.isEnabled()) return this.worldScale.getSliderValue();
    const r = this.currentTool()._radius;
    return typeof r === 'number' ? r : RADIUS_MIN;
  }

  getBrushIntensity(): number {
    const i = this.currentTool()._intensity;
    return typeof i === 'number' ? i : 0;
  }

  /**
   * How the brush in hand's Strength is measured (owner call, 2026-10-31):
   * a length in cm for the brushes that push the surface (Clay, Inflate,
   * Crease, the Rake), 0 to 5 on the sliders and up to 50 typed; a 0..1
   * fraction for the rest, the capped brushes and Move.
   */
  strengthSpec(tool: number = this.currentToolIndex()): StrengthSpec {
    if (isStrengthCm(this.session.getSculptManager().getTool(tool))) {
      return { cm: true, max: STRENGTH_CM_MAX, limit: STRENGTH_CM_LIMIT, step: STRENGTH_CM_SLIDER_STEP, keyStep: STRENGTH_CM_STEP, unit: this.session.getUnits() ? ' cm' : '' };
    }
    return { cm: false, max: 1, limit: 1, step: 0.01, keyStep: INTENSITY_STEP, unit: '' };
  }

  /** The strength as the rail's bubble and the indicator print it: "0.30 cm", or "75%". */
  strengthText(v = this.getBrushIntensity()): string {
    const spec = this.strengthSpec();
    return spec.cm ? `${formatSliderNumber(v, spec.step)}${spec.unit}` : `${Math.round(v * 100)}%`;
  }

  /** Whether the paint brush is the active tool (drives its palette rows). */
  isPainting(): boolean {
    return this.session.getSculptManager().getToolIndex() === Enums.Tools.PAINT;
  }

  /** Whether the tool in hand works with the paint colour (Paint, Fill and Pick), so the Tool panel offers it. */
  usesColour(): boolean {
    const t = this.session.getSculptManager().getToolIndex();
    return t === Enums.Tools.PAINT || t === Enums.Tools.FILL || t === Enums.Tools.PICK;
  }

  /**
   * The paint colour, as the sRGB hex the picker speaks.
   *
   * The vertex colour attribute is LINEAR, and so is the vendor's _color,
   * so both directions convert rather than dividing by 255: a raw hex
   * written straight in paints far lighter and flatter than the swatch
   * shows, which is what it did at first - a strong red landing as pink.
   * three's Color does the same conversion the albedo fill path uses, so
   * painting and the material now agree on what a colour is.
   */
  getPaintColor(): string {
    const c = this.currentTool()._color;
    if (!c) return '#ffffff';
    return `#${new Color().setRGB(c[0], c[1], c[2]).getHexString()}`;
  }

  setPaintColor(hex: string): void {
    const c = this.currentTool()._color;
    if (!c) return;
    const col = new Color(hex); // hex is sRGB; Color stores it linear
    c[0] = col.r;
    c[1] = col.g;
    c[2] = col.b;
    this.onBrushSettingsChange?.();
  }

  hasBrushRadius(): boolean {
    return typeof this.currentTool()._radius === 'number';
  }

  /**
   * Dab spacing for the active tool, as a fraction of the brush radius.
   * Meaningless for the tools that hold their position for a whole stroke
   * (Move and Drag deform from one anchor rather than stamping along), so
   * the panel asks first.
   */
  hasBrushSpacing(): boolean {
    const tool = this.currentTool();
    const idx = this.currentToolIndex();
    if (idx === Enums.Tools.MOVE || idx === Enums.Tools.DRAG) return false;
    return typeof tool._spacing === 'number';
  }

  getBrushSpacing(): number {
    return this.currentTool()._spacing ?? 0.15;
  }

  setBrushSpacing(v: number): void {
    const tool = this.currentTool();
    if (typeof tool._spacing !== 'number') return;
    // Wider than the travel's 0.6 is a typed value, and a dotted stroke is
    // a stroke; tighter than the floor is not.
    tool._spacing = Math.max(SPACING_MIN, v);
    this.onBrushSettingsChange?.();
  }

  /** Every tool's spacing, for the scene record (only the ones that moved). */
  serializeSpacing(): Record<number, number> {
    const out: Record<number, number> = {};
    const tools = this.session.getSculptManager()._tools;
    for (let i = 0; i < tools.length; i++) {
      const s = tools[i]?._spacing;
      if (typeof s === 'number') out[i] = s;
    }
    return out;
  }

  /**
   * `rev` is the scene's spacingRev. Scenes record every tool's spacing,
   * changed or not, so one saved before clay's default went from 0.15 to
   * 0.1 (rev absent) carries the old default as if it had been chosen; that
   * value is passed over there, and the brush keeps its new default. Any
   * other spacing it holds was the sculptor's, and comes back.
   */
  loadSpacing(table: Record<number, number> | undefined, rev?: number): void {
    if (!table || typeof table !== 'object') return;
    const tools = this.session.getSculptManager()._tools;
    for (const [idx, value] of Object.entries(table)) {
      if (!(Number(rev) >= SPACING_REV) && Number(idx) === Enums.Tools.BRUSH && value === LEGACY_CLAY_SPACING) continue;
      const tool = tools[Number(idx)];
      if (tool && typeof tool._spacing === 'number' && Number.isFinite(value)) {
        tool._spacing = Math.max(SPACING_MIN, value);
      }
    }
  }

  /**
   * The tools with a profile curve (profile.ts), by vendor index: clay,
   * crease, polish (the Twist slot), paint and the rake's tines. Paint's
   * blur shares Paint's curve object, so it is not listed on its own.
   */
  static readonly CURVE_TOOLS: readonly number[] = [Enums.Tools.BRUSH, Enums.Tools.CREASE, Enums.Tools.TWIST, Enums.Tools.PAINT, Enums.Tools.RAKE];

  /** A tool's profile curve, or null for a tool without one. */
  toolCurve(tool?: number): ProfileCurve | null {
    const idx = tool ?? this.currentToolIndex();
    if (!InputShell.CURVE_TOOLS.includes(idx)) return null;
    const c = (this.session.getSculptManager().getTool(idx) as unknown as { curve?: unknown })?.curve;
    return c instanceof ProfileCurve ? c : null;
  }

  /** Every curve tool's anchors, for the scene record (SculptSettings.curves). */
  serializeCurves(): Record<number, StoredCurve> {
    const out: Record<number, StoredCurve> = {};
    for (const idx of InputShell.CURVE_TOOLS) {
      const c = this.toolCurve(idx);
      if (c) out[idx] = c.serialize();
    }
    return out;
  }

  /**
   * Restore the curves from a scene record. A tool the table leaves out,
   * or whose entry does not parse, goes back to its default preset (a
   * scene from before the curves made every brush with its default). An
   * entry is either form, curvesRev 2's anchors or curvesRev 1's points
   * (ProfileCurve.load tells them apart). A record of a later revision
   * than this build reads is left alone.
   * Silently, like loadSpacing: restoring is not an edit.
   */
  loadCurves(table: Record<number, unknown> | undefined, rev?: number): void {
    if (rev !== undefined && rev > PROFILE_REV) return;
    for (const idx of InputShell.CURVE_TOOLS) {
      const c = this.toolCurve(idx);
      if (!c) continue;
      const entry = table && typeof table === 'object' ? table[idx] : undefined;
      if (entry === undefined || !c.load(entry)) c.reset();
    }
  }

  /** The tine rake's knobs and preset, for the scene record. */
  serializeRake(): SavedRake | undefined {
    const rake = this.session.getSculptManager().getTool(Enums.Tools.RAKE) as unknown as RakeBrush | undefined;
    if (!(rake instanceof RakeBrush)) return undefined;
    return { ...rake.settings(), preset: rake.presetId };
  }

  /**
   * Restore the rake's knobs; a scene without them puts the rake on its
   * default preset. The preset sets the tine profile too, so this runs
   * before loadCurves, whose stored curve then wins.
   */
  loadRake(saved: SavedRake | undefined): void {
    const rake = this.session.getSculptManager().getTool(Enums.Tools.RAKE) as unknown as RakeBrush | undefined;
    if (!(rake instanceof RakeBrush)) return;
    const preset = saved && typeof saved.preset === 'string' && RAKE_PRESETS.some((p) => p.id === saved.preset) ? saved.preset : DEFAULT_RAKE_PRESET;
    rake.applyPreset(preset);
    if (saved) rake.set(saved);
  }

  /** The Smooth brush's mode, relax and strength, for the scene record (SculptSettings.smooth). */
  serializeSmooth(): SavedSmooth | undefined {
    const smooth = this.session.getSculptManager().getTool(Enums.Tools.SMOOTH) as unknown as StableSmooth | undefined;
    if (!(smooth instanceof StableSmooth)) return undefined;
    return smooth.smoothSettings();
  }

  /**
   * Restore the Smooth brush's mode, relax and strength; a scene without
   * them (or from before them) puts it back on Average with the default
   * relax and strength. A record of a later revision than this build
   * reads is left alone, as the curves are.
   */
  loadSmooth(saved: SavedSmooth | undefined, rev?: number): void {
    if (rev !== undefined && rev > SMOOTH_REV) return;
    const smooth = this.session.getSculptManager().getTool(Enums.Tools.SMOOTH) as unknown as StableSmooth | undefined;
    if (!(smooth instanceof StableSmooth)) return;
    smooth.setSmooth({ mode: 'average', relax: SURFACE_RELAX, strength: SMOOTH_STRENGTH });
    if (saved) smooth.setSmooth(saved);
  }

  /**
   * Every tool's own knobs (the registry's settings of role `own`), by tool
   * id, for the scene's `tools` table: Move's Falloff, Crease's Pinch,
   * Polish's Plane lock and Build-up, the Rake's and Smooth's rows.
   */
  serializeOwn(def: ToolDef): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    const tool = def.engine === null ? undefined : (this.session.getSculptManager().getTool(def.engine) as unknown as EngineTool | undefined);
    if (!tool) return out;
    // A stroke turned over (Alt, the Carve button) turns the brush only while it lasts: that is not how it is set.
    const over = this.negativeOverride;
    const turned = over && over.tool === this.session.getSculptManager().getTool(def.engine as number) ? over : null;
    for (const spec of def.settings) {
      if (!spec.saved) continue;
      const v = spec.prop === '_negative' && turned ? turned.prev : readOwn(tool, spec);
      // The Rake's preset is null once a row has been edited: nothing to keep then.
      if (v !== null && v !== undefined) out[spec.key] = v;
    }
    return out;
  }

  /**
   * Put the tools' own knobs back from the table the scene read
   * (readToolTable): a knob the table has no value for goes back to its
   * default, as a brush's curve does, so a scene opens the way it was left.
   * The Rake and Smooth load through their own records (loadRake, loadSmooth).
   * Silently: restoring is not an edit.
   */
  loadOwn(table: Record<string, Record<string, number | boolean | string>> | undefined): void {
    for (const def of ENGINE_TOOLS) {
      if (def.ownRecord) continue;
      const tool = this.session.getSculptManager().getTool(def.engine as number) as unknown as EngineTool | undefined;
      if (!tool) continue;
      for (const spec of def.settings) {
        if (!spec.saved) continue;
        const v = cleanOwn(spec, table?.[def.id]?.[spec.key]) ?? (spec.default as number | boolean | string | undefined);
        if (v !== undefined) writeOwn(tool, spec, v);
      }
    }
  }

  // --- the Select tool -----------------------------------------------------

  isSelecting(): boolean {
    return this.selectMode;
  }

  /** What the Tool panel shows settings for. */
  uiMode(): 'brush' | 'select' | 'transform' | 'measure' {
    if (this.selectMode) return 'select';
    if (this.measureMode) return 'measure';
    if (this.transform?.isActive()) return 'transform';
    return 'brush';
  }

  enterSelect(): void {
    if (this.selectMode) return;
    if (this.pointerId !== -1 || this.session._action !== Enums.Action.NOTHING) return;
    if (this.transform?.isActive()) this.hooks.transformExit();
    this.exitMeasure();
    this.selectMode = true;
    this.cursor.hide();
    this.session.setCanvasCursor('default');
    this.hooks.selectModeChanged(true);
  }

  exitSelect(): void {
    if (!this.selectMode) return;
    this.selectMode = false;
    this.endMarquee();
    this.syncCursorBrush();
    this.hooks.selectModeChanged(false);
  }

  toggleSelect(): void {
    if (this.selectMode) this.exitSelect();
    else this.enterSelect();
  }

  // --- the Calipers tool ---------------------------------------------------

  isMeasuring(): boolean {
    return this.measureMode;
  }

  enterMeasure(): void {
    if (this.measureMode) return;
    if (this.pointerId !== -1 || this.session._action !== Enums.Action.NOTHING) return;
    if (this.transform?.isActive()) this.hooks.transformExit();
    if (this.selectMode) this.exitSelect();
    this.measureMode = true;
    this.cursor.hide();
    this.session.setCanvasCursor('crosshair');
    this.onMeasureModeChange?.(true);
  }

  /** Leaving the tool clears the measurement not pinned. */
  exitMeasure(): void {
    if (!this.measureMode) return;
    this.measureMode = false;
    this.measureDrag = null;
    this.session.measure.clearWorking();
    this.syncCursorBrush();
    this.onMeasureModeChange?.(false);
    // Pick head is two taps of this tool: leaving it gives that up.
    this.session.guide.cancelPick();
  }

  toggleMeasure(): void {
    if (this.measureMode) this.exitMeasure();
    else this.enterMeasure();
  }

  // --- the edge-loop mask (Ctrl + Shift + drag) -----------------------------

  /** The edge-loop mask's cut finder (the tests reach it here too). */
  get loopMask(): LoopMasker {
    return (this.loopMasker ??= new LoopMasker(this.session));
  }

  private beginLoopDrag(e: PointerEvent): void {
    this.loopDrag = {
      pointerId: e.pointerId,
      x0: this.lastClientX,
      y0: this.lastClientY,
      x: this.lastClientX,
      y: this.lastClientY,
      unmask: e.altKey,
      raf: 0,
    };
    // Busy, as a stroke is: undo, redo and tool switches wait for the release.
    this.session._action = Enums.Action.MASK_EDIT;
    this.cursor.hide();
    if (e.pointerType !== 'touch') {
      try {
        this.session.getCanvas().setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events carry no active pointer; capture is best-effort.
      }
    }
    this.verdict?.(`loop mask ${e.pointerType}`);
    e.preventDefault();
    e.stopPropagation();
  }

  /** What the drag so far cuts, or null while it is a click or crosses nothing. */
  private loopCut(): LoopCut | null {
    const g = this.loopDrag;
    if (!g || Math.hypot(g.x - g.x0, g.y - g.y0) < LOOP_CLICK_SLOP) return null;
    const r = this.session.getPixelRatio();
    return this.loopMask.pick(g.x0 * r, g.y0 * r, g.x * r, g.y * r);
  }

  /** The preview for the drag as it stands: the line it cuts along, the side tinted. */
  private updateLoopDrag(): void {
    const g = this.loopDrag;
    if (!g) return;
    g.raf = 0;
    const cut = this.loopCut();
    this.loopMask.preview(cut, g.unmask);
    const travelled = Math.hypot(g.x - g.x0, g.y - g.y0) >= LOOP_CLICK_SLOP;
    this.cursor.setLoop(
      travelled
        ? {
            points: cut ? cut.points : new Float32Array(0),
            front: cut ? cut.front : new Uint8Array(0),
            closed: !!cut?.closed,
            from: [g.x0, g.y0],
            to: [g.x, g.y],
            label: cut?.note ?? '',
          }
        : null,
    );
  }

  /** Release: apply the cut where the drag ended (a click, or a cancel, applies nothing). */
  private endLoopDrag(e: PointerEvent): void {
    const g = this.loopDrag!;
    if (g.raf) cancelAnimationFrame(g.raf);
    g.raf = 0;
    const cancelled = e.type === 'pointercancel';
    if (!cancelled) {
      this.setMouse(e);
      g.x = this.lastClientX;
      g.y = this.lastClientY;
      g.unmask = e.altKey;
    }
    const cut = cancelled ? null : this.loopCut();
    if (cut) {
      this.loopMask.apply(cut, g.unmask);
      this.verdict?.(`loop mask: ${cut.kind}${cut.note ? ` (${cut.note})` : ''}`);
    } else {
      this.loopMask.untint();
      // A click, not a drag: the poly groups' show and hide.
      if (!cancelled && Math.hypot(g.x - g.x0, g.y - g.y0) < LOOP_CLICK_SLOP) this.groupVisibilityClick(g.x0, g.y0);
    }
    this.loopDrag = null;
    this.cursor.setLoop(null);
    this.session._action = Enums.Action.NOTHING;
    this.session.render();
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * Ctrl + Shift + click (poly groups, owner call 2026-10-31): on a group,
   * show it alone; on the only group showing, hide it and show the rest;
   * on empty space, show every group of the active object. Canvas CSS px.
   */
  private groupVisibilityClick(x: number, y: number): void {
    const s = this.session;
    const r = s.getPixelRatio();
    const picking = s.getPicking();
    const hit = picking.intersectionMouseMeshes(undefined, x * r, y * r) ? picking.getMesh() : null;
    if (!hit) {
      const active = s.getMesh();
      const done = !!active && s.groups.showAll(active);
      this.lastGroupClick = { kind: done ? 'showAll' : 'none', group: -1, mesh: active };
      this.verdict?.('poly groups: show all');
      return;
    }
    const g = s.groups.groupOfFace(hit, picking.getPickedFace());
    const did = s.groups.isolate(hit, g);
    this.lastGroupClick = { kind: did ?? 'none', group: g, mesh: hit };
    this.verdict?.(`poly groups: ${did ?? 'nothing'} (group ${g + 1})`);
  }

  /** The window lost focus mid-drag: no release will come, so nothing is applied. */
  private cancelLoopDrag(): void {
    const g = this.loopDrag;
    if (!g) return;
    if (g.raf) cancelAnimationFrame(g.raf);
    this.loopDrag = null;
    this.loopMask.untint();
    this.cursor.setLoop(null);
    this.session._action = Enums.Action.NOTHING;
  }

  /** A press in select mode: a click picks, a drag draws the marquee. */
  private beginSelectPress(e: PointerEvent): void {
    const s = this.session;
    this.setMouse(e);
    const hit = s.getPicking().intersectionMouseMeshes() ? s.getPicking().getMesh() : null;
    this.marquee = {
      pointerId: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      x1: e.clientX,
      y1: e.clientY,
      dragging: false,
      shift: e.shiftKey,
      ctrl: e.ctrlKey || e.metaKey,
      hit,
      el: null,
    };
  }

  private moveSelectPress(e: PointerEvent): void {
    const m = this.marquee;
    if (!m || e.pointerId !== m.pointerId) return;
    m.x1 = e.clientX;
    m.y1 = e.clientY;
    if (!m.dragging && Math.hypot(m.x1 - m.x0, m.y1 - m.y0) > MARQUEE_SLOP) {
      m.dragging = true;
      m.el = document.createElement('div');
      m.el.className = 'select-marquee';
      document.body.appendChild(m.el);
    }
    if (m.el) {
      const left = Math.min(m.x0, m.x1);
      const top = Math.min(m.y0, m.y1);
      m.el.style.left = `${left}px`;
      m.el.style.top = `${top}px`;
      m.el.style.width = `${Math.abs(m.x1 - m.x0)}px`;
      m.el.style.height = `${Math.abs(m.y1 - m.y0)}px`;
    }
  }

  private endSelectPress(e: PointerEvent): void {
    const m = this.marquee;
    if (!m || e.pointerId !== m.pointerId) return;
    const cancelled = e.type === 'pointercancel';
    let hits: SculptMesh[] = [];
    if (!cancelled) {
      if (m.dragging) {
        const r = this.container.getBoundingClientRect();
        hits = this.hooks.selectInRect({
          x0: Math.min(m.x0, m.x1) - r.left,
          y0: Math.min(m.y0, m.y1) - r.top,
          x1: Math.max(m.x0, m.x1) - r.left,
          y1: Math.max(m.y0, m.y1) - r.top,
        });
      } else if (m.hit) {
        hits = [m.hit];
      }
      this.applySelection(hits, m.shift, m.ctrl);
    }
    this.endMarquee();
  }

  /**
   * Maya's modifiers (owner call): shift adds, ctrl removes, ctrl+shift
   * adds; nothing held replaces the selection with what was hit.
   */
  private applySelection(hits: SculptMesh[], shift: boolean, ctrl: boolean): void {
    const s = this.session;
    if (ctrl && !shift) s.selectRemove(hits);
    else if (shift) s.selectAdd(hits);
    else s.selectSet(hits);
  }

  /**
   * A press on an object with the gizmo up selects it, gizmo included.
   * The Select tool's modifiers work here too (owner request): shift adds
   * to the selection, ctrl takes away, a plain press selects just this one.
   */
  private selectUnderGizmo(hit: SculptMesh, shift: boolean, ctrl: boolean): void {
    const s = this.session;
    if (shift) s.selectAdd([hit]);
    else if (ctrl) s.selectRemove([hit]);
    else if (hit !== s.getMesh() || s.getSelectedMeshes().length !== 1) s.selectSet([hit]);
  }

  private endMarquee(): void {
    this.marquee?.el?.remove();
    this.marquee = null;
  }

  /**
   * Flood the active object with the paint colour (the Tool panel's fill
   * button): every unmasked vertex, one undo entry, and the object counts
   * as painted from here on.
   */
  fillPaint(): void {
    const fill = this.session.getSculptManager().getTool(Enums.Tools.FILL) as unknown as { fill?: () => boolean };
    if (!fill.fill?.()) return;
    this.hooks.markPainted();
    this.session.render();
  }

  hasBrushIntensity(): boolean {
    return typeof this.currentTool()._intensity === 'number';
  }

  /**
   * Set radius directly (slider drags); flashes a centered preview ring.
   * Every brush keeps its own, so this sizes the brush in hand alone.
   */
  setBrushRadius(px: number): void {
    if (this.worldScale?.isEnabled()) {
      this.worldScale.setSliderValue(px); // which tells the autosave itself
    } else {
      // Held to a pixel, not to the travel: the sliders keep drags inside
      // it, and a typed size past it is meant (see sliderEntry).
      this.currentTool()._radius = Math.max(RADIUS_FLOOR, px);
      // The pixel sizes ride the scene record too.
      this.onBrushSettingsChange?.();
    }
    this.syncCursorBrush();
    this.centerFlash();
  }

  setBrushIntensity(v: number): void {
    this.applyIntensity(v);
    this.syncCursorBrush();
    this.centerFlash();
    this.showStrength();
  }

  /**
   * Set the brush in hand's strength, held to its own limits (0..1, or 0 to
   * 50 cm); the Rake re-reads its preset, whose strength it may no longer
   * be. Strength rides the scene record: the autosave hears of it.
   */
  private applyIntensity(v: number): void {
    const tool = this.currentTool();
    if (typeof tool._intensity !== 'number' || !Number.isFinite(v)) return;
    // To a billionth: a slider's steps land on 0.3, not 0.30000000000000004,
    // so the Rake's preset still knows its strength.
    tool._intensity = Math.round(Math.min(this.strengthSpec().limit, Math.max(0, v)) * 1e9) / 1e9;
    const rake = tool as unknown as RakeBrush;
    if (rake instanceof RakeBrush) rake.set({});
    this.onBrushSettingsChange?.();
  }

  private strengthTimer = 0;

  /**
   * The strength indicator, up: held while s is, else until
   * STRENGTH_LINGER_MS after the last change (owner call, 2026-10-31: it
   * shows only while the strength is being adjusted).
   */
  private showStrength(): void {
    window.clearTimeout(this.strengthTimer);
    this.cursor.setStrengthShown(true);
    if (this.adjust === 'intensity') return;
    this.strengthTimer = window.setTimeout(() => {
      if (this.adjust !== 'intensity') this.cursor.setStrengthShown(false);
    }, STRENGTH_LINGER_MS);
  }

  /** Every brush's strength, for the scene record (SculptSettings.strength, in its strengthRev units). */
  serializeStrength(): Record<number, number> {
    const out: Record<number, number> = {};
    const tools = this.session.getSculptManager()._tools;
    for (let i = 0; i < tools.length; i++) {
      // Smooth's strength rides its own record; the stand-ins take theirs
      // from the brush in hand (Paint blur) or keep the vendor's (Mask).
      if (i === Enums.Tools.SMOOTH || i === Enums.Tools.PAINT_BLUR || i === Enums.Tools.MASKING) continue;
      const v = tools[i]?._intensity;
      if (typeof v === 'number' && Number.isFinite(v)) out[i] = v;
    }
    return out;
  }

  /**
   * Restore the strengths from a scene record, each held to its brush's
   * limits; a brush the table leaves out keeps what it has. `rev` is the
   * record's strengthRev: without it the table holds 0..1 fractions, and a
   * brush whose strength is in cm now takes the cm that fraction of its
   * default works out to at the default size (legacyStrengthCm), never past
   * the slider's travel. A record of a later revision than this build reads
   * is left alone. Silently: restoring is not an edit.
   */
  loadStrength(table: Record<number, number> | undefined, rev?: number): void {
    if (!table || typeof table !== 'object') return;
    if (rev !== undefined && rev > STRENGTH_REV) return;
    const tools = this.session.getSculptManager()._tools;
    for (const [key, value] of Object.entries(table)) {
      const idx = Number(key);
      const tool = tools[idx];
      if (!tool || typeof tool._intensity !== 'number' || typeof value !== 'number' || !Number.isFinite(value)) continue;
      if (idx === Enums.Tools.SMOOTH || idx === Enums.Tools.PAINT_BLUR || idx === Enums.Tools.MASKING) continue;
      const spec = this.strengthSpec(idx);
      let v = value;
      if (spec.cm && !(Number(rev) >= 1)) {
        const cm = legacyStrengthCm(idx, value);
        if (cm === null) continue;
        v = cm;
      }
      tool._intensity = Math.min(spec.limit, Math.max(0, v));
      const rake = tool as unknown as RakeBrush;
      if (rake instanceof RakeBrush) rake.set({});
    }
  }

  /** Preview ring mid-viewport while a slider drags (Procreate-style). */
  private centerFlash(): void {
    this.cursor.moveTo(this.container.clientWidth / 2, this.container.clientHeight / 2);
    this.cursor.flashScreen(NUDGE_FLASH_MS);
  }

  // --- pointer machine ----------------------------------------------------

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.held) return;
    if (e.pointerType === 'pen') this.lastPenAt = performance.now();
    // Our own re-dispatch on its way to OrbitControls; let it through.
    if (this.handingToOrbit) return;
    // Every press reads the canvas where it is now; the moves reuse it.
    this.rect = null;
    // A hover pick owed from before the press must not land mid-stroke.
    this.hoverDue = false;
    if (!mainButton(e)) return; // middle/right stay with OrbitControls
    if (this.stageActive) {
      this.stagePress(e);
      return;
    }
    if (e.pointerType === 'touch') {
      this.touchesDown.add(e.pointerId);
      // Fingers navigate (the default): a finger is routed here, before
      // anything below can make a stroke, a marquee or a gizmo drag of it.
      if (this.fingersNavigate()) {
        this.fingerDown(e);
        return;
      }
    } else if (this.navTouches.size > 0) {
      this.takeOverFromFingers();
    }
    // One stroke at a time: a finger landing mid-stroke (to hold a modifier
    // button, or just resting) must not restart or steal the pen's stroke.
    // A Pencil is the exception and outranks a finger, because on an iPad
    // the hand rests on the glass: a touch that got in first has to hand the
    // stroke over, not lock the pen out for as long as the finger stays down.
    if (this.pointerId !== -1 && e.pointerId !== this.pointerId) {
      // A second FINGER joining a finger stroke is never a second stroke:
      // multi-touch always means navigation (owner call), so pan and zoom
      // work however deep into the model you are. The stroke is abandoned
      // and both pointers go to OrbitControls - finger one's pointerdown
      // was swallowed by the stroke, so it is re-dispatched at its current
      // position or Orbit would see one finger and rotate instead of
      // pinching. A stroke younger than the gesture grace was the start of
      // the gesture, not sculpting, and its dab is undone; older strokes
      // were meant, and keep their work. (A finger during a PEN stroke
      // still drops: resting fingers must not end pen strokes.)
      if (e.pointerType === 'touch' && this.strokePointerType === 'touch') {
        const s = this.session;
        const firstId = this.pointerId;
        const fx = this.lastAbsX;
        const fy = this.lastAbsY;
        const young = performance.now() - this.strokeStartedAt < GESTURE_GRACE_MS;
        const stateBefore = this.undoStateAtStroke;
        // A young stroke was the gesture's start, not sculpting: its dab is
        // undone below, and the Negative arm stays for the stroke to come.
        if (young) {
          this.armedStroke = false;
          this.armedKeyStroke = null;
        }
        this.abandonStroke();
        // Identity, not stack depth: once the undo stack is full, pushState
        // shifts the oldest entry and leaves _curUndoIndex unchanged, so a
        // depth comparison silently stopped undoing the gesture's dab after
        // ~64 edits - i.e. for most of a real session (review finding).
        if (young && s.getStateManager().getCurrentState() !== stateBefore) {
          s.undo();
        }
        this.handToOrbit(firstId, fx, fy);
        this.orbitPointer = e.pointerId;
        this.hooks.orbitBegin();
        this.verdict?.('two fingers: navigation takes over');
        return; // unclaimed: this event reaches OrbitControls as finger two
      }
      if (e.pointerType !== 'pen' || this.strokePointerType === 'pen') {
        this.verdict?.(`drop ${e.pointerType}: ${this.strokePointerType} owns the stroke`);
        return;
      }
      this.verdict?.(`pen takes over from ${this.strokePointerType}`);
      // The Negative arm is the pen's: the touch that got in first was a
      // resting hand, not the stroke the arm was waiting for.
      this.armedStroke = false;
      this.armedKeyStroke = null;
      this.abandonStroke();
    }
    // A touch landing while other touches are already down (mid-gesture
    // third finger, or a finger pair after a drop) must never start a
    // stroke; it stays with navigation.
    if (e.pointerType === 'touch' && this.touchesDown.size > 1) {
      this.verdict?.('touch joins the gesture: navigation');
      return;
    }
    if (this.adjust || this.lKeyHeld) {
      this.heldKeyPress(e);
      return;
    }
    // One loop drag at a time; nothing else starts under it.
    if (this.loopDrag) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    const s = this.session;
    this.setMouse(e);

    // The Select tool: a press picks or marquees; alt keeps the orbit.
    if (this.selectMode) {
      if (e.altKey) return; // unclaimed: OrbitControls takes it
      if (e.pointerType === 'mouse' && !mainButton(e)) return;
      this.beginSelectPress(e);
      // A marquee dragged past the canvas edge must still end on release
      // (the same capture the strokes take, and for the same touch caveat).
      if (e.pointerType !== 'touch') {
        try {
          s.getCanvas().setPointerCapture(e.pointerId);
        } catch {
          // Synthetic events carry no active pointer; capture is best-effort.
        }
      }
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // The Calipers tool: a press sets or takes a point; one that misses the
    // model is the camera's, as a press that missed it is with any tool.
    if (this.measureMode) {
      if (e.altKey) return; // unclaimed: OrbitControls takes it
      if (e.pointerType === 'mouse' && !mainButton(e)) return;
      if (this.measureTool.begin(e.clientX, e.clientY, e.pointerType === 'touch') === 'drag') {
        this.measureDrag = { pointerId: e.pointerId };
        this.verdict?.('calipers: a point');
        if (e.pointerType !== 'touch') {
          try {
            s.getCanvas().setPointerCapture(e.pointerId);
          } catch {
            // Synthetic events carry no active pointer; capture is best-effort.
          }
        }
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      s._action = Enums.Action.NOTHING;
      this.orbitPointer = e.pointerId;
      this.verdict?.('orbit (calipers, missed)');
      this.hooks.orbitBegin();
      return;
    }

    // With the gizmo up there is no sculpting. A press on a handle belongs
    // to TransformControls (its own listeners run after ours; claiming or
    // orbiting here would fight the drag). A press on an object selects it,
    // gizmo included. A press on nothing orbits, as always.
    if (this.transform?.isActive()) {
      // Ask the gizmo to hit-test THIS press: its `axis` is set by hover
      // moves, which a finger never sends, so on iPad every handle press
      // fell through to "select under gizmo" and was swallowed - the
      // handles could not be dragged by touch at all (review finding).
      this.transform.hoverAt(e);
      if (this.transform.handleHovered() || this.transform.isDragging()) {
        this.verdict?.('gizmo takes the pointer');
        return;
      }
      if (s.getPicking().intersectionMouseMeshes()) {
        const hit = s.getPicking().getMesh() as SculptMesh | null;
        // No marquee here - a drag on nothing orbits.
        if (hit) this.selectUnderGizmo(hit, e.shiftKey, e.ctrlKey || e.metaKey);
        this.verdict?.('select under gizmo');
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      s._action = Enums.Action.NOTHING;
      this.orbitPointer = e.pointerId;
      this.verdict?.('orbit (gizmo active, missed)');
      this.hooks.orbitBegin();
      return;
    }

    // Ctrl + Shift + drag: mask the side of an edge loop the drag moves
    // toward, with any brush (+ Alt unmasks). The Select tool's marquee and
    // the gizmo kept their own meanings above. A press that stays put masks
    // nothing (the click shows and hides poly groups), and nothing here orbits.
    if (e.ctrlKey && e.shiftKey && !e.metaKey) {
      this.beginLoopDrag(e);
      return;
    }

    // alt+click (no drag intent resolvable here): select the mesh under the
    // cursor. With a single mesh this is a no-op; it exists for multi-mesh.
    // The same press still sculpts negatively if dragged, matching ZBrush
    // where alt affects the stroke, so selection only runs on a miss-free
    // ctrl-less press and does not consume the event.

    // Temporary tool swaps for the stroke: ctrl = mask, shift = smooth
    // (ZBrush muscle memory). Restored on release.
    // The Smooth and Mask buttons stand in for the key, unless a key is held.
    const tools = Enums.Tools;
    const keyHeld = e.ctrlKey || e.shiftKey || e.metaKey;
    const btnMask = !keyHeld && this.keyOn('mask');
    const btnSmooth = !keyHeld && this.keyOn('smooth');
    const ctrl = (e.ctrlKey || btnMask) && !e.metaKey;
    const shift = e.shiftKey || btnSmooth;
    if (ctrl) {
      this.maskPrevTool = s.getSculptManager().getToolIndex();
      s.getSculptManager().setToolIndex(tools.MASKING);
    } else if (shift && this.paintMode && s.getSculptManager().getToolIndex() !== tools.PAINT) {
      // The Paint workspace keeps Shift for the paint brush alone: smoothing would move the surface.
    } else if (shift) {
      // Over the paint brush, shift blurs the paint instead of smoothing
      // the surface (owner call); the blur takes the paint brush's size,
      // strength and profile so the ring under the pen means what it says.
      const current = s.getSculptManager().getToolIndex();
      this.maskPrevTool = current;
      if (current === tools.PAINT) {
        const paint = s.getSculptManager().getTool(tools.PAINT);
        const blur = s.getSculptManager().getTool(tools.PAINT_BLUR);
        blur._radius = paint._radius;
        blur._intensity = paint._intensity ?? 0.75;
        // The profile needs no copy: the blur holds Paint's own curve
        // (SculptSession wires it), as it used to take Paint's hardness.
        s.getSculptManager().setToolIndex(tools.PAINT_BLUR);
      } else {
        s.getSculptManager().setToolIndex(tools.SMOOTH);
      }
    }
    // The ring reflects the tool actually stroking (radius and the blue
    // smoothing tint for shift strokes); restored on release.
    const keyArm = this.maskPrevTool >= 0 ? (btnMask ? 'mask' : btnSmooth ? 'smooth' : null) : null;
    if (this.maskPrevTool >= 0) this.syncCursorBrush();

    // Paint reads alt as the eyedropper (upstream's _pickColor), not as an
    // inverted stroke: there is no such thing as painting negatively, and
    // sampling a colour off the model is what alt is for in every paint
    // app. The vendor clears the flag itself in Paint.end().
    const painting = s.getSculptManager().getToolIndex() === Enums.Tools.PAINT;
    if (painting) {
      const paint = this.currentTool();
      paint._pickColor = e.altKey;
      this.pickedColor = e.altKey;
    }

    // Stroke polarity, per tool support: the toolbar's latch, turned over
    // once more by its arm, then alt on top of both. Alt does the opposite
    // of whatever the button says, so with the arm set it inverts the
    // inverted stroke, as it does a latched one. (Mask: alt = unmask, latch
    // and arm ignored; the arm waits for a stroke it can turn over.)
    const tool = this.currentTool();
    let usesArm = false;
    if ('_negative' in tool) {
      const prev = !!tool._negative;
      // The Mask button with Carve on as well unmasks, as Ctrl + Alt does
      // (Carve is not on the edge in Paint, so it counts for nothing there).
      const carve = btnMask && !this.paintMode && this.negativeBase !== this.negativeArmed;
      usesArm = this.negativeArmed && (!ctrl || (btnMask && !this.paintMode));
      const base = this.negativeBase !== usesArm ? !prev : prev;
      tool._negative = ctrl ? e.altKey === carve : e.altKey ? !base : base;
      this.negativeOverride = { tool, prev };
    }

    // The posed mannequin cannot be sculpted or painted: the page asks about it, and the press orbits.
    if (!this.pickedColor && this.strokeGate?.(e)) {
      this.restoreStrokeTool();
      s._action = Enums.Action.NOTHING;
      this.orbitPointer = e.pointerId;
      this.verdict?.(`orbit ${e.pointerType} (the mannequin)`);
      this.hooks.orbitBegin();
      return;
    }

    // A locked object (outliner padlock) refuses the stroke: probe what the
    // press would edit before the tool commits to it, and orbit instead -
    // the same treatment as missing the mesh entirely. The probe uses the
    // picking start() itself runs, so they cannot disagree on the target.
    // The eyedropper is exempt: sampling a colour edits nothing.
    if (!this.pickedColor && s.getPicking().intersectionMouseMeshes()) {
      const hit = s.getPicking().getMesh();
      if (hit && s.isLocked(hit as never)) {
        this.restoreStrokeTool();
        s._action = Enums.Action.NOTHING;
        this.orbitPointer = e.pointerId;
        this.verdict?.(`orbit ${e.pointerType} (object locked)`);
        this.hooks.orbitBegin();
        return;
      }
    }

    // A layer that cannot be sculpted on (hidden, or at 0%) refuses the
    // stroke before it starts, and says why: orbit instead, as a lock does.
    if (!this.pickedColor && s.getPicking().intersectionMouseMeshes()) {
      const hit = s.getPicking().getMesh();
      if (hit && s.layers.refuse(hit as never, s.getSculptManager().getToolIndex())) {
        this.restoreStrokeTool();
        s._action = Enums.Action.NOTHING;
        this.orbitPointer = e.pointerId;
        this.verdict?.(`orbit ${e.pointerType} (layer hidden)`);
        this.hooks.orbitBegin();
        return;
      }
    }

    // The same for a paint layer that is hidden or at 0%, and for a tool that needs a layer when none is picked.
    if (!this.pickedColor && this.paintMode && s.getPicking().intersectionMouseMeshes()) {
      const hit = s.getPicking().getMesh();
      const toolNow = s.getSculptManager().getToolIndex();
      let why = hit ? s.paint.refusalText(hit as never, toolNow) : null;
      if (!why && hit && toolNow === Enums.Tools.PROJECT) {
        const project = s.getSculptManager().getTool(toolNow) as unknown as { canProject?: () => boolean };
        if (project.canProject && !project.canProject()) why = 'Drag a reference into the view first.';
      }
      if (why) {
        this.restoreStrokeTool();
        s._action = Enums.Action.NOTHING;
        this.orbitPointer = e.pointerId;
        this.verdict?.(`orbit ${e.pointerType} (paint layer)`);
        this.onPaintRefused?.(why);
        this.hooks.orbitBegin();
        return;
      }
    }

    this.worldScale?.sync(); // the depth under this press sets the radius
    this.feedPressure(e); // before start: the first dab already feels it
    // Snapshot BEFORE start() pushes the stroke's undo state, so the
    // two-finger branch can tell whether the stroke left one to cancel.
    const undoStateBefore = s.getStateManager().getCurrentState();
    const canEdit = s.getSculptManager().start(false);
    if (!canEdit) {
      this.restoreStrokeTool();
      // A ctrl press that MISSES the mesh: tap inverts the whole mask
      // (upstream parity), drag zooms - the Pencil needs a zoom that is not
      // a pinch. Clearing moved to ctrl+c, which is what freed the drag.
      if (e.ctrlKey && !e.metaKey) {
        this.ctrlEmpty = {
          x: e.clientX,
          y: e.clientY,
          lastY: e.clientY,
          pointerId: e.pointerId,
          dragging: false,
        };
        e.preventDefault();
        e.stopPropagation(); // no orbit under either gesture
        return;
      }
      s._action = Enums.Action.NOTHING;
      // No hit: the event continues on to OrbitControls, which will orbit.
      // Tell the host so it can re-centre that rotation on the last stroke.
      this.orbitPointer = e.pointerId;
      this.verdict?.(`orbit ${e.pointerType} (missed the mesh)`);
      this.hooks.orbitBegin();
      return;
    }

    s._action = Enums.Action.SCULPT_EDIT;
    // A Ctrl press on the model may yet be a click on a poly group.
    this.maskClick =
      e.ctrlKey && !e.metaKey && s.getSculptManager().getToolIndex() === tools.MASKING && s.getPicking().getMesh()
        ? {
            x: e.clientX,
            y: e.clientY,
            mesh: s.getPicking().getMesh() as SculptMesh,
            face: s.getPicking().getPickedFace(),
            state: s.getStateManager().getCurrentState(),
          }
        : null;
    // Only a stroke that actually started counts as painting. Flagging on
    // pointerdown marked the object painted even when the press missed the
    // mesh and orbited, and the flag is permanent: the material colour
    // stopped applying, and it rode the autosave and .bozz files (review
    // finding).
    const strokeNow = s.getSculptManager().getToolIndex();
    const recolours =
      strokeNow === Enums.Tools.PROJECT || strokeNow === Enums.Tools.FILL || strokeNow === Enums.Tools.BLUR || strokeNow === Enums.Tools.PAINT_ERASE;
    if ((painting && !e.altKey) || recolours) this.hooks.markPainted();
    this.strokes++;
    // Only now is the arm committed: a press that missed the mesh, or hit
    // a locked object, has orbited instead and left it set.
    this.armedStroke = usesArm;
    this.armedKeyStroke = keyArm;
    this.pointerId = e.pointerId;
    this.strokePointerType = e.pointerType;
    this.strokeStartedAt = performance.now();
    this.undoStateAtStroke = undoStateBefore;
    // Seed the last-known position: moves keep it fresh, but a second
    // finger can arrive before the first ever moves, and the two-finger
    // handover replays the first finger's pointerdown from here.
    this.lastAbsX = e.clientX;
    this.lastAbsY = e.clientY;
    this.verdict?.(`stroke ${e.pointerType}`);
    // Mid-stroke the cursor gets out of the way (review decision): sculpt
    // brushes keep the center dot only; Smooth keeps a dimmed ring. The
    // reduction waits a beat so hover-less pencils see the outline land.
    const strokeTool = s.getSculptManager().getToolIndex();
    // The Rake keeps its tines too (over a faint ring): where the grooves
    // run is the thing to watch.
    const strokeStyle =
      strokeTool === Enums.Tools.SMOOTH || strokeTool === Enums.Tools.PAINT_BLUR || strokeTool === Enums.Tools.RAKE
        ? ('dim' as const)
        : ('dot' as const);
    clearTimeout(this.strokeReduceTimer);
    this.strokeReduceTimer = window.setTimeout(() => {
      if (this.pointerId !== -1) this.cursor.setStrokeStyle(strokeStyle);
    }, STROKE_REDUCE_DELAY_MS);
    // NOT for touch. Capturing a touch pointer is what Safari punishes: the
    // moment a second pointer arrives it cancels the captured one, and on
    // iPadOS that second pointer is the Pencil. A finger resting anywhere
    // then blocked pen input entirely. Mouse and pen still capture, where
    // it buys tracking outside the canvas and costs nothing.
    if (e.pointerType !== 'touch') {
      try {
        s.getCanvas().setPointerCapture(e.pointerId);
      } catch {
        // Synthetic events carry no active pointer; capture is best-effort.
      }
    }
    e.preventDefault();
    e.stopPropagation();
    s._lastMouseX = s._mouseX;
    s._lastMouseY = s._mouseY;
  };

  /**
   * While adjusting brush size/strength (b/s) or dragging the light rig
   * (l), the press belongs to that gesture: never let it start an orbit.
   * For b/s the press is also what STARTS the change; the key alone only
   * arms it, and the drag measures from here rather than from wherever
   * the pointer last hovered. A finger counts too, even when fingers only
   * navigate: holding the key is the deliberate part.
   */
  private heldKeyPress(e: PointerEvent): void {
    if (this.lightArmed && this.lightPointer === -1) this.lightPointer = e.pointerId;
    if (this.lKeyHeld) {
      // The drag starts here: a touch has no hover to have brought the last position along.
      this.lightFromX = e.clientX;
      this.lightFromY = e.clientY;
    }
    if (this.adjust && this.adjustPointer === -1 && (e.pointerType !== 'mouse' || e.button === 0)) {
      this.adjustPointer = e.pointerId;
      this.adjustLastX = e.clientX;
      this.adjustLastY = e.clientY;
      this.verdict?.(`${this.adjust} drag begins`);
    } else {
      this.verdict?.(`drop ${e.pointerType}: ${this.adjust ?? 'light'} drag owns it`);
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * A press in Stage mode: never a stroke, a pick or a gizmo drag. A
   * finger goes the fingers-navigate way (one orbits, two pan and zoom),
   * the pen still outranks fingers, and a pen or mouse press orbits - or
   * pans, with the modifier OrbitControls reads - as a press that missed
   * the model does.
   */
  private stagePress(e: PointerEvent): void {
    // A press on a handle of the picked light is that handle's drag, whatever the pointer, ahead of the lamp and the view.
    if (!this.lKeyHeld && this.handlePointer === -1 && this.lampPointer === -1 && this.hooks.handlePress(e.clientX, e.clientY)) {
      this.handlePointer = e.pointerId;
      // The pointer stays with the view until it is up, even if it passes over a panel on the way.
      try {
        this.container.setPointerCapture(e.pointerId);
      } catch {
        /* a pointer that is already gone */
      }
      this.verdict?.(`light handle drag ${e.pointerType}`);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // A press on the marker of a light that is not the picked one picks it, and is spent: after the picked light's
    // own handles (its marker's drag turns it), ahead of the lamps and the view; a second finger while a handle or
    // the view is under way does not switch lights.
    if (!this.lKeyHeld && this.handlePointer === -1 && this.lampPointer === -1 && this.navTouches.size === 0 && this.hooks.markerPick(e.clientX, e.clientY)) {
      this.verdict?.(`light marker pick ${e.pointerType}`);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // A press on a spot light's lamp drags that light (the same swing as hold-L), whatever the pointer.
    if (!this.lKeyHeld && this.lampPointer === -1 && this.hooks.lampAt(e.clientX, e.clientY)) {
      this.lampPointer = e.pointerId;
      this.lampX = e.clientX;
      this.lampY = e.clientY;
      this.verdict?.(`lamp drag ${e.pointerType}`);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.pointerType === 'touch') {
      this.touchesDown.add(e.pointerId);
      this.fingerDown(e);
      return;
    }
    if (this.navTouches.size > 0) this.takeOverFromFingers();
    if (this.lKeyHeld) {
      this.heldKeyPress(e);
      return;
    }
    this.orbitPointer = e.pointerId;
    this.verdict?.(`orbit ${e.pointerType} (Stage)`);
    this.hooks.orbitBegin();
  }

  private readonly onPointerMove = (e: PointerEvent): void => {
    if (this.held) return;
    if (e.pointerType === 'pen') this.lastPenAt = performance.now();
    if (this.handlePointer === e.pointerId) {
      this.hooks.handleMove(e.clientX, e.clientY);
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (this.lampPointer === e.pointerId) {
      this.hooks.moveKeyLight((e.clientX - this.lampX) * KEY_DRAG_DEG_PER_PX, -(e.clientY - this.lampY) * KEY_DRAG_DEG_PER_PX);
      this.lampX = e.clientX;
      this.lampY = e.clientY;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (this.measureDrag?.pointerId === e.pointerId) {
      this.measureTool.move(e.clientX, e.clientY);
      this.cursor.hide();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.pointerType === 'touch' && this.fingerMove(e)) return;
    // A mouse or pen orbit whose button is up without a pointerup having
    // come (a pen's release lost on the way): the orbit is over. The
    // camera's side of it ends in Controls, on the same rule.
    if (this.orbitPointer === e.pointerId && e.pointerType !== 'touch' && (e.buttons & 1) === 0) {
      this.orbitPointer = -1;
      this.hooks.orbitEnd();
    }
    const s = this.session;
    this.lastAbsX = e.clientX;
    this.lastAbsY = e.clientY;

    // Hold-l moves the key light, sculpt-free: sideways swings it around
    // the model, up and down raises and lowers it. It used to turn the rig
    // on its vertical axis alone, so the light could never come from above
    // or below.
    if (this.lKeyHeld) {
      // Armed from the menu, only the pointer that is down moves it.
      if (this.lightArmed && this.lightPointer !== e.pointerId) return;
      const fromX = this.lightFromX;
      const fromY = this.lightFromY;
      this.lightFromX = e.clientX;
      this.lightFromY = e.clientY;
      // The first event only sets the reference: the light turns by movement made since.
      if (!Number.isFinite(fromX)) return;
      this.hooks.moveKeyLight((e.clientX - fromX) * KEY_DRAG_DEG_PER_PX, -(e.clientY - fromY) * KEY_DRAG_DEG_PER_PX);
      return;
    }

    // In Stage there is no ring to place and no stroke to feed.
    if (this.stageActive) return;

    if (this.marquee) {
      this.moveSelectPress(e);
      return;
    }

    // Hold-b / hold-s adjust on the anchored brush: size is a horizontal
    // drag, strength a vertical one (up = stronger) - while the pen or
    // button is down. A hover with the key held moves nothing.
    if (this.adjust) {
      if (e.pointerId !== this.adjustPointer) return;
      const dx = e.clientX - this.adjustLastX;
      const dy = this.adjustLastY - e.clientY;
      this.adjustLastX = e.clientX;
      this.adjustLastY = e.clientY;
      if (this.adjust === 'radius') {
        const r = this.getBrushRadius();
        this.setBrushRadius(nudgeWithin(r, r + dx, RADIUS_MIN, RADIUS_MAX));
      } else if (dy !== 0) {
        // Up is stronger, over the slider's travel in 200 px; a strength
        // typed past the travel is not yanked back inside it.
        const spec = this.strengthSpec();
        const i = this.getBrushIntensity();
        this.applyIntensity(nudgeWithin(i, i + dy * INTENSITY_DRAG_PER_PX * spec.max, 0, spec.max));
      }
      this.syncCursorBrush();
      return;
    }

    this.setMouse(e);
    this.cursor.moveTo(this.lastClientX, this.lastClientY);

    if (this.loopDrag && e.pointerId === this.loopDrag.pointerId) {
      const g = this.loopDrag;
      g.x = this.lastClientX;
      g.y = this.lastClientY;
      g.unmask = e.altKey;
      // Once a frame, however many moves the frame brings.
      if (!g.raf) g.raf = requestAnimationFrame(() => this.updateLoopDrag());
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    // ctrl off the model: past the slop this is a zoom, and vertical travel
    // dollies. Pixels-to-factor is exponential so the step is proportional
    // at any distance, and dragging up zooms IN, matching the wheel.
    if (this.ctrlEmpty && e.pointerId === this.ctrlEmpty.pointerId) {
      const g = this.ctrlEmpty;
      if (!g.dragging && Math.hypot(e.clientX - g.x, e.clientY - g.y) > CTRL_DRAG_SLOP) {
        g.dragging = true;
        // Measure from here, so crossing the slop does not jump the camera.
        g.lastY = e.clientY;
      }
      if (g.dragging) {
        const dy = e.clientY - g.lastY;
        g.lastY = e.clientY;
        this.hooks.dolly(Math.exp(dy * ZOOM_DRAG_RATE), { x: g.x, y: g.y });
      }
      this.cursor.hide();
      e.preventDefault();
      e.stopPropagation();
      return;
    }

    if (s._action !== Enums.Action.SCULPT_EDIT || e.pointerId !== this.pointerId) {
      // A held button that is not our stroke is a camera drag (or a zoom
      // drag): the cursor gets out of the way entirely, and skipping the
      // hover raycast keeps orbiting cheap.
      if (e.buttons !== 0) {
        this.cursor.hide();
        return;
      }
      // The gizmo owns the view while it is up: a brush ring over the
      // handles reads as "you can sculpt", which is exactly wrong. The
      // Select tool has no brush either: its pointer is a picker.
      if (this.transform?.isActive() || this.selectMode || this.measureMode) {
        this.cursor.hide();
        return;
      }
      // Hover: the ring goes on the surface under the cursor, picked at the
      // next frame (flushHover) rather than here.
      this.hoverDue = true;
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    const t0 = performance.now();

    // Upstream onDeviceMove, sculpt branch: refresh picking, then stroke.
    this.feedPressure(e);
    // Mid-stroke the camera can still move (wheel, two-finger), and the
    // dab spacing is read off _radius, so re-derive it before each step.
    this.worldScale?.sync();
    s.getSculptManager().preUpdate();
    s.getSculptManager().update();
    const stepMs = performance.now() - t0;

    // The stroke just refreshed picking; reuse it for the ring (no re-pick).
    const strokeSurf = s.hoverSurface(false);
    this.syncCursorTines();
    this.syncCursorTineAxis();
    this.cursor.setSurface(
      strokeSurf ? strokeSurf.point : null,
      strokeSurf?.normal,
      strokeSurf?.worldRadius,
    );

    s._lastMouseX = s._mouseX;
    s._lastMouseY = s._mouseY;
    this.onWork?.(performance.now() - t0, e.timeStamp, stepMs);
  };

  /**
   * The hover pick a move left owed, once a frame (sculpt mode calls this
   * after the camera has moved for the frame): the ring on the surface
   * under the cursor, or no cursor at all off the mesh, Move included,
   * since every brush starts on the surface. Never while a press is down:
   * the picking it writes is the stroke's too.
   */
  flushHover(): void {
    if (!this.hoverDue) return;
    this.hoverDue = false;
    const s = this.session;
    if (this.pointerId !== -1 || s._action !== Enums.Action.NOTHING) return;
    if (this.stageActive || this.transform?.isActive() || this.selectMode || this.measureMode || this.adjust || this.lKeyHeld || this.loopDrag) return;
    const surf = s.hoverSurface(true);
    this.syncCursorTines();
    this.cursor.setTineAxis(null);
    if (surf) {
      // The mirror rides along on HOVER only: it shows where symmetry
      // will put the other half (and is the one always-visible sign that
      // symmetry is on), while a stroke keeps the single dot on the side
      // being worked (owner call).
      this.cursor.setSurface(surf.point, surf.normal, surf.worldRadius, surf.mirror);
    } else {
      this.cursor.hide();
    }
  }

  /** A stroke is under way (the frame mode holds the AO for it). */
  isStroking(): boolean {
    return this.pointerId !== -1 && this.session._action === Enums.Action.SCULPT_EDIT;
  }

  private readonly onPointerUp = (e: PointerEvent): void => {
    if (this.held) return;
    if (e.pointerType === 'pen') this.lastPenAt = performance.now();
    if (this.handlePointer === e.pointerId) {
      this.handlePointer = -1;
      this.hooks.handleRelease();
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (this.lampPointer === e.pointerId) {
      this.lampPointer = -1;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // Our own cancel, on its way to OrbitControls (the pen took over).
    if (this.handingToOrbit) return;
    const s = this.session;
    if (e.pointerType === 'touch') this.touchesDown.delete(e.pointerId);
    // The armed light drag is over with its press: one drag, then it lets go.
    if (e.pointerType !== 'mouse') this.lightFromX = NaN;
    if (this.lightArmed && this.lightPointer === e.pointerId) {
      this.armLight(false);
      e.stopPropagation();
      return;
    }
    if (this.measureDrag?.pointerId === e.pointerId) {
      this.measureDrag = null;
      this.measureTool.end();
      e.stopPropagation();
      return;
    }
    if (e.pointerType === 'touch' && this.fingerUp(e)) return;

    // The b/s drag ends with the press; the key stays armed for the next.
    if (this.adjustPointer === e.pointerId) {
      this.adjustPointer = -1;
      return;
    }
    if (this.marquee && this.marquee.pointerId === e.pointerId) {
      this.endSelectPress(e);
      return;
    }

    // An eyedropper stroke changed the paint colour under the palette's
    // feet; tell it so the swatch stops showing the old one.
    if (this.pickedColor) {
      this.pickedColor = false;
      this.onPaintColorChange?.();
    }

    if (this.orbitPointer === e.pointerId) {
      this.orbitPointer = -1;
      this.hooks.orbitEnd();
    }

    if (this.loopDrag && e.pointerId === this.loopDrag.pointerId) {
      this.endLoopDrag(e);
      return;
    }

    if (this.ctrlEmpty && e.pointerId === this.ctrlEmpty.pointerId) {
      const gesture = this.ctrlEmpty;
      this.ctrlEmpty = null;
      s._action = Enums.Action.NOTHING;
      // Never travelled, so it was a tap: invert the whole mask. A
      // cancelled pointer aborts rather than inverting.
      if (!gesture.dragging && e.type !== 'pointercancel') {
        s.getSculptManager().getTool(Enums.Tools.MASKING).invert?.();
        s.render();
      }
      e.stopPropagation();
      return;
    }

    if (e.pointerId !== this.pointerId) return;
    this.pointerId = -1;
    this.strokePointerType = '';
    clearTimeout(this.strokeReduceTimer);
    this.cursor.setTineAxis(null);
    this.cursor.setStrokeStyle(null);

    if (s._action === Enums.Action.SCULPT_EDIT) {
      // Ctrl+click (+Alt) on a poly group: a press that stayed put and
      // masked nothing masks (unmasks) the group, in its undo state.
      const click = this.maskClick;
      this.maskClick = null;
      if (click && e.type !== 'pointercancel' && Math.hypot(e.clientX - click.x, e.clientY - click.y) < LOOP_CLICK_SLOP) {
        const state = s.getStateManager().getCurrentState() as { isNoop?: () => boolean } | undefined;
        if (state && state === click.state && state.isNoop?.() && s.getMesh() === click.mesh) {
          const n = s.groups.maskGroup(click.mesh, click.face, e.altKey);
          const g = s.groups.groupOfFace(click.mesh, click.face);
          this.lastGroupClick = { kind: e.altKey ? 'unmask' : 'mask', group: g, mesh: click.mesh };
          this.verdict?.(`poly groups: ${e.altKey ? 'unmask' : 'mask'} group ${g + 1} (${n} vertices)`);
        }
      }
      // Upstream onDeviceUp: octree rebalance + drop no-op undo entries.
      this.endStroke(e.timeStamp);
      e.stopPropagation();
      // The orbit pivot follows the work: turn around the last edit point.
      const edit = s.lastEditWorldPoint();
      if (edit) this.hooks.focusEdit(edit);
    }
    this.restoreStrokeTool();
    this.spendArm();
    Tablet.pressure = 0.5; // neutral, so hover picking never sees stale pressure
    Tablet.pen = false;
    s._action = Enums.Action.NOTHING;
    s.render();
  };

  private readonly onPointerLeave = (e: PointerEvent): void => {
    if (this.held) return;
    // Capture-phase leave fires for every descendant crossing (canvas to
    // overlay chips and back); only the container's own leave means the
    // pointer left the viewport.
    if (e.target === this.container) {
      this.hoverDue = false;
      this.cursor.hide();
    }
  };

  // --- fingers navigate ----------------------------------------------------

  /** Whether a finger press navigates (the Preferences choice, read live). */
  private fingersNavigate(): boolean {
    return settings.get('fingers') === 'navigate';
  }

  /**
   * The pen or the mouse is at work: a stroke, a marquee, a ctrl zoom, a
   * b/s drag, a gizmo drag or an orbit of its own.
   */
  private penBusy(): boolean {
    return (
      this.pointerId !== -1 ||
      this.measureDrag !== null ||
      this.marquee !== null ||
      this.ctrlEmpty !== null ||
      this.loopDrag !== null ||
      this.adjustPointer !== -1 ||
      this.orbitPointer !== -1 ||
      !!this.transform?.isDragging()
    );
  }

  /**
   * A finger, with fingers set to navigate: it never strokes, draws a
   * marquee, drags the gizmo or samples paint. One finger orbits and two
   * pan and zoom, whatever the tool, and the press goes on to
   * OrbitControls untouched. In the Select tool and under the gizmo the
   * first finger is held back until it travels, so that a tap can pick
   * the way a click does without nudging the view first.
   */
  private fingerDown(e: PointerEvent): void {
    // A finger landing while the pen or the mouse is at work is a resting
    // hand: it must neither end that work nor turn the camera under it.
    // (A mouse and a finger, or a Surface pen and a finger, coexist; an
    // iPad's Pencil hides any finger that comes after it.)
    if (this.penBusy()) {
      this.inertTouches.add(e.pointerId);
      this.verdict?.('drop touch: the pen is at work');
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (this.adjust || this.lKeyHeld) {
      this.heldKeyPress(e);
      return;
    }
    // Calipers: a finger on an end of the measurement takes it, and moves it
    // along the surface; anywhere else a finger navigates and a tap sets a point.
    if (this.measureMode && this.navTouches.size === 0 && this.measureTool.endAt(e.clientX, e.clientY, true)) {
      this.measureTool.begin(e.clientX, e.clientY, true);
      this.measureDrag = { pointerId: e.pointerId };
      this.verdict?.('touch: a calipers end');
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    // The gizmo's handles go deaf for the whole gesture: a finger that
    // lands on one orbits like a finger anywhere else.
    this.transform?.setSuspended(true);
    const first = this.navTouches.size === 0;
    this.navTouches.add(e.pointerId);
    if (first) {
      this.hooks.orbitBegin();
      if (this.selectMode || this.measureMode || this.transform?.isActive()) {
        this.pendingFinger = {
          pointerId: e.pointerId,
          x: e.clientX,
          y: e.clientY,
          lastX: e.clientX,
          lastY: e.clientY,
          shift: e.shiftKey,
          ctrl: e.ctrlKey || e.metaKey,
        };
        this.verdict?.('touch: a tap, or an orbit if it travels');
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      this.verdict?.('touch: orbit');
      return; // unclaimed: OrbitControls takes the finger
    }
    // A second finger: two fingers pan and zoom. A first finger still held
    // back for a tap has to reach OrbitControls before this one does, or
    // it would see a single finger and rotate instead of pinching.
    this.releasePendingFinger();
    this.verdict?.('touch: two fingers navigate');
    // unclaimed: OrbitControls takes this one as the second finger
  }

  /** A finger's move, when fingers navigate; true when dealt with here. */
  private fingerMove(e: PointerEvent): boolean {
    if (this.inertTouches.has(e.pointerId)) {
      e.preventDefault();
      e.stopPropagation();
      return true;
    }
    const p = this.pendingFinger;
    if (p && p.pointerId === e.pointerId) {
      p.lastX = e.clientX;
      p.lastY = e.clientY;
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) <= TAP_SLOP) {
        // Still a tap: OrbitControls has not heard of this finger yet.
        e.preventDefault();
        e.stopPropagation();
        return true;
      }
      // It travelled, so it orbits after all - from here, not from where
      // it landed, so the view does not jump by the slop. This move then
      // goes on to OrbitControls as the first one it follows.
      this.releasePendingFinger();
      this.verdict?.('touch: orbit');
    }
    if (!this.navTouches.has(e.pointerId)) return false;
    this.cursor.hide();
    return true; // unclaimed: OrbitControls follows the finger
  }

  /** A finger's lift or cancel, when fingers navigate; true when dealt with here. */
  private fingerUp(e: PointerEvent): boolean {
    const id = e.pointerId;
    if (this.inertTouches.delete(id)) {
      e.stopPropagation(); // OrbitControls never knew it
      return true;
    }
    if (!this.navTouches.has(id)) return false;
    this.navTouches.delete(id);
    const p = this.pendingFinger;
    if (p && p.pointerId === id) {
      this.pendingFinger = null;
      e.stopPropagation(); // never handed to OrbitControls
      if (e.type !== 'pointercancel') this.fingerTap(p);
    }
    if (this.navTouches.size === 0) this.endFingerNav();
    return true;
  }

  /**
   * A finger tap, when fingers navigate: what a click does there. In the
   * Select tool it picks the object under the finger (a tap on nothing
   * clears, as a click does), with the keyboard's modifiers when there is
   * one; under the gizmo it selects the object tapped, and a tap on
   * nothing changes nothing, as a click on nothing only orbits. Picked
   * where the finger landed, as a click picks where it pressed.
   */
  private fingerTap(p: NonNullable<InputShell['pendingFinger']>): void {
    const s = this.session;
    if (this.measureMode) {
      // A tap sets a point where it landed; one off the model does nothing.
      if (this.measureTool.begin(p.x, p.y, true) === 'drag') this.measureTool.end();
      this.verdict?.('touch: calipers tap');
      return;
    }
    this.setMouseAt(p.x, p.y);
    const hit = s.getPicking().intersectionMouseMeshes()
      ? (s.getPicking().getMesh() as SculptMesh | null)
      : null;
    if (this.selectMode) this.applySelection(hit ? [hit] : [], p.shift, p.ctrl);
    else if (this.transform?.isActive() && hit) this.selectUnderGizmo(hit, p.shift, p.ctrl);
    this.verdict?.(`touch: tap ${hit ? 'picks' : 'finds nothing'}`);
  }

  /** Hand a finger held back for a tap on to OrbitControls, where it is now. */
  private releasePendingFinger(): void {
    const p = this.pendingFinger;
    if (!p) return;
    this.pendingFinger = null;
    this.handToOrbit(p.pointerId, p.lastX, p.lastY);
  }

  /**
   * The pen (or the mouse) lands while fingers navigate, and outranks them
   * as it outranks a finger stroke. This is for Surface and Android, where
   * a stylus and a touch arrive together; on iPadOS a fingertip on the
   * glass hides the Pencil from the page altogether until it lifts, and a
   * palm never reaches it (implementation notes, 6.6e). The fingers leave
   * OrbitControls, so the view stops turning under the pen, and stay
   * inert until they lift.
   */
  private takeOverFromFingers(): void {
    const pending = this.pendingFinger?.pointerId;
    this.pendingFinger = null;
    for (const id of this.navTouches) {
      this.inertTouches.add(id);
      if (id !== pending) this.cancelAtOrbit(id);
    }
    this.navTouches.clear();
    this.hooks.orbitHalt();
    this.endFingerNav();
    this.verdict?.('pen takes over from the fingers');
  }

  /** The gesture's last finger lifted: the gizmo listens again, the orbit settles. */
  private endFingerNav(): void {
    this.transform?.setSuspended(false);
    this.hooks.orbitEnd();
  }

  /** Forget every finger: the window lost focus, and their lifts with it. */
  private resetFingers(): void {
    const navigating = this.navTouches.size > 0;
    this.navTouches.clear();
    this.inertTouches.clear();
    this.pendingFinger = null;
    this.touchesDown.clear();
    if (navigating) this.endFingerNav();
  }

  /**
   * Tell OrbitControls a finger is gone (the pen took over): a cancel is
   * what it already understands from Safari, and the flag keeps our own
   * listeners from reading it as a real lift.
   */
  private cancelAtOrbit(pointerId: number): void {
    this.handingToOrbit = true;
    try {
      this.session.getCanvas().dispatchEvent(
        new PointerEvent('pointercancel', {
          pointerId,
          pointerType: 'touch',
          isPrimary: false,
          bubbles: true,
        }),
      );
    } finally {
      this.handingToOrbit = false;
    }
  }

  /**
   * Replay a swallowed pointerdown at OrbitControls (the two-finger
   * handover, and a held-back finger that turned out to be an orbit): the
   * canvas dispatch runs our container capture listener again, so a flag
   * routes the copy straight past it. Synthetic events carry no trust
   * flags OrbitControls cares about; id and position are all it reads.
   */
  private handToOrbit(pointerId: number, clientX: number, clientY: number): void {
    this.handingToOrbit = true;
    try {
      this.session.getCanvas().dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId,
          pointerType: 'touch',
          isPrimary: false,
          clientX,
          clientY,
          button: 0,
          buttons: 1,
          bubbles: true,
          cancelable: true,
        }),
      );
    } finally {
      this.handingToOrbit = false;
    }
  }

  /**
   * Close out the stroke a finger had started, so the Pencil can begin its
   * own: the same tidy-up a lift does (octree rebalance, drop a no-op undo
   * entry, pivot follows the work), minus the event bookkeeping.
   */
  private abandonStroke(): void {
    const s = this.session;
    if (s._action === Enums.Action.SCULPT_EDIT) {
      this.endStroke(performance.now());
      const edit = s.lastEditWorldPoint();
      if (edit) this.hooks.focusEdit(edit);
    }
    clearTimeout(this.strokeReduceTimer);
    this.cursor.setTineAxis(null);
    this.cursor.setStrokeStyle(null);
    this.restoreStrokeTool();
    this.spendArm();
    this.pointerId = -1;
    this.strokePointerType = '';
    s._action = Enums.Action.NOTHING;
  }

  /**
   * The vendor's stroke end, timed: the octree rebalance runs over every
   * cell the stroke touched, which on a dense mesh can cost a frame or
   * more, right where the next stroke starts. A slow one goes in the perf
   * log, beside whatever else held the main thread then.
   */
  private endStroke(eventTime: number): void {
    const s = this.session;
    const t0 = performance.now();
    s.getSculptManager().end();
    // A masked layer takes the stroke as it ends, so its mask limits it at once.
    s.layers.syncIfMasked(s.getMesh());
    s.getStateManager().cleanNoop();
    const ms = performance.now() - t0;
    this.lastEndMs = ms;
    if (ms >= STROKE_END_LOG_MS) perfLog.record('stroke end', ms);
    this.onWork?.(ms, eventTime, 0);
  }

  /** Route pointerdown decisions to the on-device log (?inputdebug=1). */
  setVerdictSink(sink: ((text: string) => void) | null): void {
    this.verdict = sink;
  }

  // What the shell believes, read-only, for the on-device log's status
  // line: a stroke that never saw its end, or a touch count that never
  // came back to zero, is exactly the kind of state a lost event leaves.

  /** The device that owns the stroke under way ('pen', 'touch', 'mouse'), or null. */
  strokeDevice(): string | null {
    return this.pointerId === -1 ? null : this.strokePointerType || 'unknown';
  }

  /** How many touches the shell believes are on the glass. */
  touchCount(): number {
    return this.touchesDown.size;
  }

  /** performance.now() of the last pen event that reached the shell, or -1 for none yet. */
  lastPenEventAt(): number {
    return this.lastPenAt;
  }

  /** The stroke the arm inverted has ended: the arm is spent. */
  private spendArm(): void {
    const key = this.armedKeyStroke;
    const carve = this.armedStroke;
    if (!key && !carve) return;
    this.armedKeyStroke = null;
    this.armedStroke = false;
    if (key) this.strokeKeys[key].armed = false;
    if (carve) this.negativeArmed = false;
    if (key) this.syncSmoothTint();
    this.onNegativeChange?.();
  }

  /** Undo the per-stroke negative override and mask tool swap. */
  private restoreStrokeTool(): void {
    if (this.negativeOverride) {
      this.negativeOverride.tool._negative = this.negativeOverride.prev;
      this.negativeOverride = null;
    }
    if (this.maskPrevTool >= 0) {
      this.session.getSculptManager().setToolIndex(this.maskPrevTool);
      this.maskPrevTool = -1;
    }
    this.syncCursorBrush();
  }

  // --- keyboard (plan 7.4) ------------------------------------------------

  private readonly onKeyDown = (e: KeyboardEvent): void => {
    // A modal (Preferences, its key capture) owns every key while it is up.
    if (document.body.classList.contains('has-modal')) return;
    // A tool lifted off the tool bar (the dock's drag) owns the keys: Esc puts it back, the digits wait.
    if (toolBars.lifted) return;
    // Keep the browser from opening its menu bar on the modifier that turns a stroke over, wherever a
    // press on a panel left the focus: Alt by itself means nothing to a field or a slider.
    if (e.key === 'Alt') {
      e.preventDefault();
      return;
    }
    // Save is the one key that also works from a text field: the browser's own answer to it is to save the page.
    if (isTextEntryTarget(e)) {
      if (keymap.actionFor(e, 'sculpt')?.id === 'file.save') {
        this.hooks.save();
        this.claim(e);
      }
      return;
    }
    // A focused checkbox/slider/select keeps its PLAIN keys (space toggles,
    // arrows slide), but modifier chords stay hotkeys: after clicking a
    // panel checkbox, ctrl+z must still undo rather than go quietly dead.
    // Tab is not one of their keys: it goes on to the chrome check below
    // (a select keeps it there).
    // The workspace keys (Shift+1 to 4) mean nothing to a slider or a select, and are the only way between workspaces by key: they go on.
    const workspaceKey = e.shiftKey && !e.ctrlKey && !e.metaKey && /^Digit[1-4]$/.test(e.code);
    if (isFormControlTarget(e) && !e.ctrlKey && !e.metaKey && e.key !== 'Tab' && !workspaceKey) return;
    // A focused profile-curve anchor is a slider too: its arrows move it and
    // Delete removes it (CurveEditor).
    if ((e.target as Element | null)?.closest?.('.curve-editor__plot') && !e.ctrlKey && !e.metaKey && e.key !== 'Tab') return;
    const s = this.session;

    // A caliper picked in the Scene panel or the view: Delete or Backspace takes it, and not an object.
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey && !this.held && s.measure.selected) {
      s.measure.removeSelected();
      return this.claim(e);
    }
    // A camera whose row was the last thing tapped: Delete takes it, and not an object.
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey && !this.held && s.cameras.selected) {
      s.cameras.removeSelected();
      return this.claim(e);
    }
    // Stage, a spot light picked in the Scene tab or by its key: Delete takes it, and undo brings it back.
    if ((e.key === 'Delete' || e.key === 'Backspace') && !e.ctrlKey && !e.metaKey && !e.altKey && !this.held && this.stageActive && this.hooks.deletePickedSpot()) {
      return this.claim(e);
    }

    // Esc lets go of an armed Move light.
    if (this.lightArmed && e.key === 'Escape' && !e.defaultPrevented && !document.querySelector('.bz-menuname.is-open')) {
      this.armLight(false);
      e.preventDefault();
      return;
    }

    // Holding shift means "the next stroke smooths"; preview it on the ring.
    if (e.key === 'Shift' && !this.shiftHeld) {
      this.shiftHeld = true;
      this.syncCursorBrush();
    }

    // The keymap says what this chord means here; the table is the user's
    // to edit (Preferences), so nothing below names a key.
    const action = keymap.actionFor(e, this.stageActive ? 'stage' : this.paintMode ? 'paint' : 'sculpt');
    // Stage mode looks and does not touch: what the keymap does not mark as Stage's (the brushes, the
    // gizmo, the mask, the history, the selection) is claimed and goes nowhere, so the viewer's own
    // bindings on the same keys stay dormant too.
    if (!action && this.stageActive && keymap.actionFor(e, 'sculpt')) return this.claim(e);
    if (!action) {
      if (this.held) return;
      // The digits are the paint tools' alone in Paint: the ones it has no tool for do not reach the viewer's matcaps.
      if (this.paintMode && /^Digit\d$/.test(e.code) && !e.ctrlKey && !e.metaKey && !e.altKey) return this.claim(e);
      // Space unbound from play.toggle would otherwise fall through to the
      // viewer's transport, and sculpt has no timeline to play. Claimed so
      // it stays inert.
      if (e.key === ' ' && !e.ctrlKey && !e.metaKey && !e.altKey) return this.claim(e);
      return;
    }

    // Another workspace has the keys (Armature): only the workspace keys are this shell's.
    if (this.held && !action.id.startsWith('ws.')) return;

    // Tab clears the screen for focused work - but only when Tab is not
    // busy being Tab: Shift+Tab, a text field, a select or a modal (see
    // tabShouldMoveFocus).
    if (action.id === 'ui.chrome' && e.key === 'Tab' && tabShouldMoveFocus(e)) return;

    // Undo, the steps and the turntable DO repeat; everything else is a
    // one-shot command, and auto-repeat must not re-fire it: holding
    // ctrl+d subdivided level after level, holding shift+s strobed the
    // shadows.
    if (e.repeat && !action.repeat) return this.claim(e);

    switch (action.id) {
      case 'ui.chrome':
        if (e.key === 'Tab') releaseFocusForChrome();
        this.hooks.toggleChrome();
        return this.claim(e);
      case 'ws.armature':
        this.hooks.goWorkspace('armature');
        return this.claim(e);
      case 'ws.sculpt':
        this.hooks.goWorkspace('sculpt');
        return this.claim(e);
      case 'ws.paint':
        this.hooks.goWorkspace('paint');
        return this.claim(e);
      case 'ws.stage':
        this.hooks.goWorkspace('stage');
        return this.claim(e);
      case 'file.save':
        this.hooks.save();
        return this.claim(e);
      case 'play.toggle':
        // Play / pause, the viewer's key: in Stage the turntable is what
        // plays. Sculpt has no timeline, so outside it the key is inert
        // (claimed, so the viewer's transport underneath never hears it).
        if (this.stageActive) this.hooks.togglePlay();
        return this.claim(e);
      case 'brush.sizeDown':
      case 'brush.sizeUp':
        this.nudgeRadius(action.id === 'brush.sizeUp' ? 1 : -1);
        return this.claim(e);
      case 'brush.strengthDown':
      case 'brush.strengthUp':
        this.nudgeIntensity(action.id === 'brush.strengthUp' ? 1 : -1);
        return this.claim(e);
      case 'view.turnLeft':
      case 'view.turnRight': {
        const dir = action.id === 'view.turnLeft' ? -1 : 1;
        const now = performance.now();
        const gap = now - this.lastOrbitTime;
        // Same-direction ticks accelerate by their rate; a direction change
        // or a pause resets to the base degree.
        const mult =
          dir === this.lastOrbitDir && gap > 0
            ? Math.min(ORBIT_ACCEL_MAX, Math.max(1, (ORBIT_ACCEL_REF_MS / gap) ** ORBIT_ACCEL_POW))
            : 1;
        this.lastOrbitTime = now;
        this.lastOrbitDir = dir;
        this.hooks.orbitY(dir * ORBIT_STEP_DEG * mult);
        return this.claim(e);
      }
      case 'edit.undo':
        s.undo();
        return this.claim(e);
      case 'edit.redo':
        s.redo();
        return this.claim(e);
      // The mask trio mirrors ZBrush; ctrl+c and ctrl+h shadow browser Copy
      // and History, so they are only claimed here where the text-entry
      // guard above has already let real typing through.
      case 'mask.all':
        this.maskTool()?.maskAll?.();
        s.render();
        return this.claim(e);
      case 'mask.clear':
        this.maskTool()?.clear?.();
        s.render();
        return this.claim(e);
      case 'mask.invert':
        this.maskTool()?.invert?.();
        s.render();
        return this.claim(e);
      case 'mask.tint':
        // Hides the mask's darkening, not the mask: strokes keep respecting
        // it, you just stop looking at it.
        this.hooks.toggleMaskTint();
        return this.claim(e);
      case 'mask.extract':
        this.hooks.extractMasked();
        return this.claim(e);
      case 'groups.show':
        this.hooks.toggleGroupColors();
        return this.claim(e);
      case 'groups.fromMask':
        // Ctrl+G (Ctrl+W closed the browser tab before the page heard it,
        // in Chrome as in Firefox); claimed, so the browser's find-next
        // does not run.
        if (s._action === Enums.Action.NOTHING) this.hooks.groupFromMask();
        return this.claim(e);
      case 'subdiv.add':
        s.subdivide();
        return this.claim(e);
      case 'subdiv.up':
        s.stepSubdivision(1);
        return this.claim(e);
      case 'subdiv.down':
        s.stepSubdivision(-1);
        return this.claim(e);
      case 'scene.delete':
        this.hooks.deleteSelected();
        return this.claim(e);
      case 'scene.mirror':
        this.hooks.mirrorSelected();
        return this.claim(e);
      case 'scene.merge':
        this.hooks.mergeSelected();
        return this.claim(e);
      case 'view.solo':
        this.hooks.toggleSolo();
        return this.claim(e);
      case 'scene.prev':
      case 'scene.next':
      case 'scene.prevExtend':
      case 'scene.nextExtend':
        // An open File or Edit menu walks its items on these keys, and its
        // listener comes after this one.
        if ((e.target as Element | null)?.closest?.('[role="menu"]')) return;
        // Not while a stroke or a gizmo drag holds the active object: the
        // stroke would carry on into the next object, and the drag would
        // move it.
        if (this.pointerId === -1 && s._action === Enums.Action.NOTHING && !this.transform?.isDragging()) {
          const down = action.id === 'scene.next' || action.id === 'scene.nextExtend';
          this.hooks.stepObject(down ? 1 : -1, action.id.endsWith('Extend'));
        }
        return this.claim(e);
      case 'view.frameAll':
        this.hooks.frameAll();
        return this.claim(e);
      case 'view.frame':
        this.hooks.frameModel();
        return this.claim(e);
      case 'view.shadows':
        this.hooks.toggleShadows();
        return this.claim(e);
      case 'view.wireframe':
        this.hooks.toggleWireframe();
        return this.claim(e);
      case 'view.arrange':
        this.hooks.toggleArrangeReferences();
        return this.claim(e);
      case 'brush.size':
        if (!this.adjust) this.beginAdjust('radius');
        return this.claim(e);
      case 'brush.strength':
        if (!this.adjust) this.beginAdjust('intensity');
        return this.claim(e);
      case 'brush.symmetry':
        s.toggleSymmetry();
        return this.claim(e);
      case 'stage.light1':
      case 'stage.light2':
      case 'stage.light3':
      case 'stage.light4':
      case 'stage.light5':
        this.hooks.pickLight(Number(action.id.slice(-1)) - 1);
        return this.claim(e);
      case 'light.move':
        if (!this.lKeyHeld) this.lightFromX = NaN;
        this.lKeyHeld = true;
        return this.claim(e);
      case 'gizmo.exit':
        this.hooks.transformExit();
        return this.claim(e);
      case 'gizmo.toggle':
        this.hooks.transformToggle();
        return this.claim(e);
      case 'gizmo.translate':
        this.hooks.transformMode('translate');
        return this.claim(e);
      case 'gizmo.rotate':
        this.hooks.transformMode('rotate');
        return this.claim(e);
      case 'gizmo.scale':
        this.hooks.transformMode('scale');
        return this.claim(e);
      case 'tool.select':
        this.toggleSelect();
        return this.claim(e);
      case 'tool.calipers':
        this.toggleMeasure();
        return this.claim(e);
      default: {
        // The number keys: whatever sits in that place of this workspace's tool bar.
        const place = placeOfAction(action.id);
        if (place) {
          const id = toolBars.idAt(this.paintMode ? 'paint' : 'sculpt', place);
          const engine = id ? toolById(id)?.engine : undefined;
          // An empty place picks nothing: in Paint the digit is still its own, in Sculpt it goes on to whoever else wants it.
          if (engine === undefined || engine === null) return this.paintMode ? this.claim(e) : undefined;
          return this.selectTool(engine, e);
        }
        // A shared action this shell does not act on (the guide, the
        // frame meter, the ground) falls through to the viewer's
        // handler, unclaimed.
        return;
      }
    }
  };

  private readonly onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === 'Alt') e.preventDefault();
    if (e.key === 'Shift' && this.shiftHeld) {
      this.shiftHeld = false;
      this.syncCursorBrush();
    }
    // Held keys end on their own key, whatever the modifiers are doing now.
    const held = keymap.holdActionForKeyUp(e, 'sculpt');
    if (held?.id === 'brush.size' && this.adjust === 'radius') this.endAdjust();
    if (held?.id === 'brush.strength' && this.adjust === 'intensity') this.endAdjust();
    if (held?.id === 'light.move' && !this.lightArmed) this.lKeyHeld = false;
  };

  /** One wheel tick of brush size: ~6 percent, at least 2px, clamped. */
  private nudgeRadius(dir: number): void {
    const tool = this.currentTool();
    const step = Math.max(2, tool._radius * 0.06) * dir;
    const r = this.getBrushRadius();
    this.setBrushRadius(nudgeWithin(r, r + step, RADIUS_MIN, RADIUS_MAX));
    this.syncCursorBrush();
    this.cursor.flashScreen(NUDGE_FLASH_MS);
  }

  /** One step of strength, up (1) or down (-1): STRENGTH_CM_STEP for a strength in cm, else INTENSITY_STEP. */
  private nudgeIntensity(dir: number): void {
    if (!this.hasBrushIntensity()) return;
    const spec = this.strengthSpec();
    const i = this.getBrushIntensity();
    // On the step's grid, so a few presses from 0.32 read 0.35, 0.40.
    const next = spec.cm ? (Math.round(i / spec.keyStep) + dir) * spec.keyStep : i + dir * spec.keyStep;
    this.applyIntensity(nudgeWithin(i, Math.round(next * 1e6) / 1e6, 0, spec.max));
    this.syncCursorBrush();
    this.cursor.flashScreen(NUDGE_FLASH_MS);
    this.showStrength();
  }

  private beginAdjust(mode: Exclude<AdjustMode, null>): void {
    this.adjust = mode;
    this.cursor.moveTo(this.lastClientX, this.lastClientY);
    this.cursor.beginAnchorScale(this.currentTool()._radius);
    this.cursor.setAnchored(true);
    this.syncCursorBrush();
    if (mode === 'intensity') this.showStrength();
  }

  private endAdjust(): void {
    const was = this.adjust;
    this.adjust = null;
    this.adjustPointer = -1;
    this.cursor.setAnchored(false);
    // The indicator lingers a moment after s goes up.
    if (was === 'intensity') this.showStrength();
  }

  /** View > Move light: arm or disarm the next drag as a move of the key light. */
  armLight(on: boolean): void {
    this.lightArmed = on;
    this.lightPointer = -1;
    this.lKeyHeld = on;
    this.lightFromX = NaN;
    this.cursor.hide();
  }

  /** L is held, or View > Move light is armed: a drag moves a light. */
  isMovingLight(): boolean {
    return this.lKeyHeld;
  }

  isLightArmed(): boolean {
    return this.lightArmed;
  }

  /** Window lost focus: every held-key mode ends, since no keyup will come. */
  private readonly onWindowBlur = (): void => {
    if (this.adjust) this.endAdjust();
    if (this.handlePointer !== -1) {
      this.handlePointer = -1;
      this.hooks.handleRelease();
    }
    // Controls ends the camera drag on blur too; the orbit is over.
    if (this.orbitPointer !== -1) {
      this.orbitPointer = -1;
      this.hooks.orbitEnd();
    }
    this.endMarquee();
    this.cancelLoopDrag();
    this.resetFingers();
    this.lKeyHeld = false;
    this.lightArmed = false;
    if (this.shiftHeld) {
      this.shiftHeld = false;
      this.syncCursorBrush();
    }
  };

  private selectTool(index: number, e: KeyboardEvent, init?: (tool: SculptTool) => void): void {
    this.selectBrush(index, init);
    this.claim(e);
  }

  /** Select a brush (digit keys and the touch toolbar share this path). */
  selectBrush(index: number, init?: (tool: SculptTool) => void): void {
    // Never mid-stroke: on iPad a finger can tap the toolbar while the pen
    // is still down, and the new tool would then run its update() from the
    // old tool's stale coordinates while the old one never ends (the same
    // hazard undo/redo guard against).
    if (this.pointerId !== -1 || this.session._action !== Enums.Action.NOTHING) return;
    // A brush is a statement of intent: sculpting resumes, the gizmo goes,
    // and so does the Select tool.
    if (this.transform?.isActive()) this.hooks.transformExit();
    if (this.selectMode) this.exitSelect();
    if (this.measureMode) this.exitMeasure();
    const manager = this.session.getSculptManager();
    manager.setToolIndex(index);
    const tool = manager.getCurrentTool();
    if (index === Enums.Tools.BRUSH) tool._clay = true; // standard = clay on
    init?.(tool);
    // Symmetry is a per-brush setting (owner call): the brush brings its
    // own on/off and axis. The momentary swaps - shift for Smooth, ctrl for
    // Mask - do not pass through here, so they keep the brush's symmetry.
    this.session.applyBrushSymmetry(index);
    this.syncCursorBrush();
    this.onToolChange?.();
  }

  currentToolIndex(): number {
    return this.session.getSculptManager().getToolIndex();
  }

  /**
   * The brush whose size is in play: the current tool, except while Shift
   * or Ctrl has swapped Smooth or Mask in for a stroke, when it is the
   * brush they stand in for.
   */
  brushInHand(): number {
    return this.maskPrevTool >= 0 ? this.maskPrevTool : this.currentToolIndex();
  }

  /** How many strokes have started (monotonic). */
  strokeCount(): number {
    return this.strokes;
  }

  /** The Negative latch: every stroke inverts while it is on. */
  setNegativeBase(on: boolean): void {
    this.negativeBase = on;
  }

  getNegativeBase(): boolean {
    return this.negativeBase;
  }

  /** The Negative arm: the next stroke that can invert does, once. */
  setNegativeArmed(on: boolean): void {
    this.negativeArmed = on;
    // Set or cleared mid-stroke (a finger on the button while the pen
    // draws, where the platform delivers both), the change is for the next
    // stroke: the one under way keeps its sign, and its end leaves this be.
    this.armedStroke = false;
  }

  getNegativeArmed(): boolean {
    return this.negativeArmed;
  }

  /** Whether the Smooth or Mask button is on (latched or armed). */
  private keyOn(which: 'smooth' | 'mask'): boolean {
    const k = this.strokeKeys[which];
    return k.base || k.armed;
  }

  /**
   * The Smooth and Mask buttons' state: `base` is the latch, `armed` the one
   * stroke. Turning one on lets go of the other. A change mid-stroke is for
   * the next stroke, as it is for Carve.
   */
  setStrokeKey(which: 'smooth' | 'mask', part: 'base' | 'armed', on: boolean): void {
    if (on) {
      const other = this.strokeKeys[which === 'smooth' ? 'mask' : 'smooth'];
      other.base = false;
      other.armed = false;
    }
    this.strokeKeys[which][part] = on;
    this.armedKeyStroke = null;
    this.syncSmoothTint();
  }

  getStrokeKey(which: 'smooth' | 'mask', part: 'base' | 'armed'): boolean {
    return this.strokeKeys[which][part];
  }

  /** The ring's smoothing tint, for the Smooth button as for the held key. */
  private syncSmoothTint(): void {
    const idx = this.session.getSculptManager().getToolIndex();
    this.cursor.setSmoothing(idx === Enums.Tools.SMOOTH || idx === Enums.Tools.PAINT_BLUR || this.shiftHeld || this.keyOn('smooth'));
  }

  /** The masking tool carries the whole-mask operations (clear/invert). */
  private maskTool(): SculptTool | undefined {
    return this.session.getSculptManager().getTool(Enums.Tools.MASKING);
  }

  /** Swallow a claimed key so the viewer's shortcut bindings stay dormant. */
  private claim(e: KeyboardEvent): void {
    e.preventDefault();
    e.stopPropagation();
  }
}
