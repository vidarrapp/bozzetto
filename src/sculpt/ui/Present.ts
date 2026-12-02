import { div, labelRow, onTap, selectEl } from '../../ui/dom';
import { numberedRange, section } from '../../ui/Panel';
import { SHELL_LAYOUT_EVENT } from './shellLayout';
import { deviceStore } from '../../ui/deviceStorage';
import { pickedLight } from '../../ui/presentLights';
import type { AnyLightId } from '../../viewer/Lighting';
import { IMAGE_SIZES, IMAGE_SIZE_DEFAULT, imagePixels, isImageSize, type ImageSize } from '../../viewer/capture/still';
import { CLIP_FPS, CLIP_SIZES, GIF_MAX_FPS, TURNTABLE_FPS, canEncodeClip, fpsChoices, isClipSize, turntablePlan, type ClipSize } from '../../viewer/capture/turntable';

/**
 * Present, the third workspace (Armature, Sculpt, Present): the model on its
 * own, for looking at and for showing. The path in the title strip, View >
 * Present and Shift+4 (the keymap's ws.present, rebindable) go in; the path's,
 * the menu's and the keys' other workspaces (Shift+1 to 3) leave it. Esc does
 * not: it keeps closing what is open and bringing a hidden interface back.
 *
 * Presenting hides what edits - the tool bar, the edge controls and their undo
 * chips, the Scene, Model and Tool panels and their tabs, the brush ring and
 * the object stats - and locks it: the brushes, the gizmo and the selection
 * do not answer (InputShell.presenting), while orbit, pan and zoom do,
 * fingers included, by the iPad's finger rules. The strip stays, with the
 * path showing Present, and Publish at its right (Present only); the notices
 * stay. Material, Reference and Render (which starts with the saves, below) stand at the right, and Scene, Camera
 * and Lighting (everything on the look) at the left. Nothing about the scene changes by going in or
 * out, and the autosave carries on. Each workspace keeps its own panels
 * (panelMemory's WorkspacePanels), so Present opens as it was left and leaving
 * puts the other's back; leaving also puts back the tool, the gizmo or the
 * Select tool, the mask tint and Tab's hidden state.
 *
 * Where the tool bar stood, one bar at the bottom centre holds the
 * turntable - a slow turn about the subject's vertical axis, at the speed
 * its field says, which the play button and Space (the keymap's
 * play.toggle, the viewer's play/pause) start and stop and any press or
 * wheel on the view stops; it moves the camera only, so the scene and its
 * undo never see it.
 *
 * The top of the Render panel has the saves; Save image is there and nowhere else
 * (Publish, in the strip, is Present's one orange action). Image: Save image, a PNG at twice the
 * window. Turntable: the format (MP4 or GIF), the size (the window at 1x or
 * 2x) and Save turntable, one full turn at the speed (36 degrees a second is
 * ten seconds) rendered offline (capture/turntable.ts), with a progress bar
 * and Cancel in the button's place while it runs.
 *
 * Tab, and the title strip's hide button, which stays in its corner in
 * Present, hide the interface as they do anywhere in Sculpt: here that is
 * everything, the bar included, and either brings it all back.
 */

/** What mode.ts does for Present, which knows the scene and the viewer. */
export interface PresentHost {
  /** Whether Present can begin now: not mid-stroke, nor mid-drag. */
  canEnter(): boolean;
  /** Hide and lock what edits; returns how to put it all back as it was. */
  enter(): () => void;
  /** Whether the view is locked (a locked camera is in use): the turntable is refused, and the person told. */
  turnBlocked(): boolean;
  /** Turn the camera by `deg` about the subject's vertical axis. */
  turn(deg: number): void;
  /**
   * Pick a light for Present (the keys 1 to 5 and the Scene tab's rows come here): the one L moves, the one the
   * Lighting tab shows, the one drawn as picked. False for a spot that is not there.
   */
  pickLight(id: AnyLightId): boolean;
  /** Render the still at this size and hand it over (Save image). */
  saveImage(size: ImageSize): Promise<void>;
  /** The view's size in CSS pixels. */
  viewSize(): { w: number; h: number };
  /** The largest side, in pixels, the renderer draws (what an image or a clip can be). */
  maxSide(): number;
  /** Render one turn as a clip and hand it over (Save turntable); resolves when it is done or cancelled. */
  saveTurntable(clip: TurntableRequest): Promise<void>;
}

export type ClipFormat = 'mp4' | 'gif';

/** What Save turntable asks the host for. */
export interface TurntableRequest {
  format: ClipFormat;
  size: ClipSize;
  /** Frames a second. */
  fps: number;
  /** The turntable's speed: one turn at it. */
  degPerSecond: number;
  /** Aborted by Cancel (or by leaving Present). */
  signal: AbortSignal;
  onProgress(done: number, total: number): void;
}

/** Degrees a second: a slow turn, and the range the slider covers. */
const SPEED_DEFAULT = 12;
const SPEED_MIN = 2;
const SPEED_MAX = 60;
/** The slider's last value, per browser: a convenience, nothing depends on it. */
const SPEED_KEY = 'bozzetto-present-speed';
/** The Output choices, per browser: conveniences, nothing depends on them. */
const IMAGE_SIZE_KEY = 'bozzetto-present-image-size';
const CLIP_FORMAT_KEY = 'bozzetto-present-clip-format';
const CLIP_SIZE_KEY = 'bozzetto-present-clip-size';
const CLIP_FPS_KEY = 'bozzetto-present-clip-fps';
/** A stalled frame never flings the turn. */
const MAX_STEP_S = 0.1;

export class PresentMode {
  /** The bar at the bottom centre: the turntable's play button and its speed. */
  readonly bar: HTMLDivElement;
  /**
   * What Output held: Save image, and the turntable's format, size and Save turntable. It is the top of the Render
   * tab now (owner call, 2026-12-01; ui/lookPanels puts it there), so there is no Output tab.
   */
  readonly outputEl: HTMLDivElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly speedInput: HTMLInputElement;
  private readonly speedOut: HTMLSpanElement;
  /** The same speed, as a row of the Turntable section. */
  private readonly speedInput2: HTMLInputElement;
  private readonly speedOut2: HTMLSpanElement;
  private readonly speedRow2: HTMLLabelElement;
  private readonly outSaveBtn: HTMLButtonElement;
  private readonly clipRow: HTMLDivElement;
  private readonly formatSel: HTMLSelectElement;
  private readonly sizeSel: HTMLSelectElement;
  private readonly imageSel: HTMLSelectElement;
  private readonly fpsSel: HTMLSelectElement;
  private readonly framesInput: HTMLInputElement;
  private readonly clipBtn: HTMLButtonElement;
  private readonly clipNote: HTMLParagraphElement;
  private readonly progressRow: HTMLDivElement;
  private readonly progress: HTMLProgressElement;
  private format: ClipFormat = 'mp4';
  private clipSize: ClipSize = '1x';
  private imageSize: ImageSize = IMAGE_SIZE_DEFAULT;
  /** The frame rate the person chose; null while they have not, and the format's own is used. */
  private fpsChoice: number | null = null;
  /** Whether this browser encodes a 1920 clip for the window's shape, by the size asked ('' before the answer). */
  private enc1920 = { key: '', ok: true };
  /** The format whose frame rates the select lists. */
  private fpsListed: ClipFormat | null = null;
  /** Save turntable under way: its Cancel. */
  private clip: AbortController | null = null;
  private active = false;
  private restore: (() => void) | null = null;
  private turning = false;
  private lastTurn = 0;
  private speed = SPEED_DEFAULT;
  private saving = false;

  /** Told when Present begins or ends. */
  onChange: ((on: boolean) => void) | null = null;
  /** Told when an Output choice changes the picture's size (the title strip's Image readout follows). */
  onOutput: (() => void) | null = null;

  /** Any press or wheel on the view stops the turn: the hand takes over. */
  private readonly onViewInput = (e: Event): void => {
    if (!this.turning) return;
    if (!this.view.contains(e.target as Node | null)) return;
    this.setTurning(false);
  };

  constructor(
    private readonly host: PresentHost,
    /** The viewport: a press inside it stops the turntable. */
    private readonly view: HTMLElement,
  ) {
    this.bar = div('present-bar');
    this.bar.hidden = true;
    this.bar.setAttribute('role', 'toolbar');
    this.bar.setAttribute('aria-label', 'Turntable');

    this.playBtn = button('present-bar__play', '', () => this.setTurning(!this.turning));
    this.playBtn.setAttribute('aria-label', 'Turntable');
    this.playBtn.setAttribute('aria-pressed', 'false');
    this.paintPlay();

    try {
      const stored = Number(deviceStore.get(SPEED_KEY));
      if (stored >= SPEED_MIN && stored <= SPEED_MAX) this.speed = stored;
    } catch {
      // A blocked store: the default speed.
    }
    try {
      const img = deviceStore.get(IMAGE_SIZE_KEY);
      if (isImageSize(img)) this.imageSize = img;
      this.format = deviceStore.get(CLIP_FORMAT_KEY) === 'gif' ? 'gif' : 'mp4';
      const cs = deviceStore.get(CLIP_SIZE_KEY);
      if (isClipSize(cs)) this.clipSize = cs;
      const fps = Number(deviceStore.get(CLIP_FPS_KEY));
      if (CLIP_FPS.includes(fps)) this.fpsChoice = fps;
    } catch {
      // A blocked store: the defaults.
    }
    const speed = numberedRange(
      'Speed',
      SPEED_MIN,
      SPEED_MAX,
      1,
      this.speed,
      (v) => {
        this.setSpeed(v);
        return `${Math.round(this.speed)}°/s`;
      },
      { unit: '°/s', limits: { min: SPEED_MIN, max: SPEED_MAX } },
    );
    speed.row.classList.add('present-bar__speed');
    this.speedInput = speed.input;
    this.speedInput.classList.add('present-bar__speed-input');
    this.speedInput.setAttribute('aria-label', 'Turntable speed, degrees a second');
    this.speedOut = speed.val;
    this.speedOut.classList.add('present-bar__val');

    this.bar.append(this.playBtn, speed.row);
    document.body.appendChild(this.bar);

    // The saves, at the top of the Render tab.
    const out = div('present-output');
    this.outputEl = out;
    const image = section(out, 'Image');
    this.imageSel = selectEl(
      IMAGE_SIZES.map(([k, l]) => [k, l] as const),
      this.imageSize,
    );
    this.imageSel.classList.add('present-out__image-size');
    this.imageSel.setAttribute('aria-label', 'Image size');
    this.imageSel.addEventListener('change', () => this.setImageSize(this.imageSel.value));
    image.appendChild(labelRow('Size', this.imageSel));
    this.outSaveBtn = button('present-out__save', 'Save image', () => void this.saveImage());
    this.outSaveBtn.title = 'A PNG of the view, at the size above';
    image.appendChild(this.outSaveBtn);

    const turn = section(out, 'Turntable');
    const speedRow = numberedRange(
      'Speed',
      SPEED_MIN,
      SPEED_MAX,
      1,
      this.speed,
      (v) => {
        this.setSpeed(v);
        return `${Math.round(this.speed)}°/s`;
      },
      { unit: '°/s', limits: { min: SPEED_MIN, max: SPEED_MAX } },
    );
    this.speedInput2 = speedRow.input;
    this.speedInput2.setAttribute('aria-label', 'Turntable speed in the panel, degrees a second');
    this.speedOut2 = speedRow.val;
    this.speedRow2 = speedRow.row;
    this.formatSel = selectEl(
      [
        ['mp4', 'MP4'],
        ['gif', 'GIF'],
      ],
      this.format,
    );
    this.formatSel.classList.add('present-out__format');
    this.formatSel.setAttribute('aria-label', 'Turntable clip format');
    this.formatSel.addEventListener('change', () => this.setClipFormat(this.formatSel.value as ClipFormat));
    this.sizeSel = selectEl(
      CLIP_SIZES.map(([k, l]) => [k, l] as const),
      this.clipSize,
    );
    this.sizeSel.classList.add('present-out__size');
    this.sizeSel.setAttribute('aria-label', 'Turntable clip size');
    this.sizeSel.addEventListener('change', () => this.setClipSize(this.sizeSel.value));
    this.fpsSel = selectEl([], '');
    this.fpsSel.classList.add('present-out__fps');
    this.fpsSel.setAttribute('aria-label', 'Turntable frame rate, frames a second');
    this.fpsSel.addEventListener('change', () => this.setClipFps(Number(this.fpsSel.value)));
    this.framesInput = document.createElement('input');
    this.framesInput.type = 'number';
    this.framesInput.step = '1';
    this.framesInput.inputMode = 'numeric';
    this.framesInput.className = 'present-out__frames';
    this.framesInput.setAttribute('aria-label', 'Frames in one full turn');
    this.framesInput.addEventListener('change', () => this.setFrames(Number(this.framesInput.value)));
    this.clipNote = document.createElement('p');
    this.clipNote.className = 'present-out__note';
    this.clipBtn = button('present-out__clip', 'Save turntable', () => void this.saveTurntable());
    this.clipBtn.title = "One full turn at the turntable's speed, as a video";
    this.clipRow = div('present-out__row');
    this.clipRow.append(this.clipBtn);
    this.progress = document.createElement('progress');
    this.progress.className = 'present-out__progress';
    this.progress.max = 1;
    this.progress.value = 0;
    this.progress.setAttribute('aria-label', 'Saving the turntable');
    const cancel = button('present-out__cancel', 'Cancel', () => this.clip?.abort());
    this.progressRow = div('present-out__row present-out__row--progress');
    this.progressRow.hidden = true;
    this.progressRow.append(this.progress, cancel);
    turn.append(
      labelRow('Format', this.formatSel),
      labelRow('Size', this.sizeSel),
      labelRow('Frame rate', this.fpsSel),
      this.speedRow2,
      labelRow('Frames', this.framesInput),
      this.clipNote,
      this.clipRow,
      this.progressRow,
    );
    this.paintSpeed();

    window.addEventListener('pointerdown', this.onViewInput, true);
    window.addEventListener('wheel', this.onViewInput, { capture: true, passive: true });
    window.addEventListener('resize', this.onResize);
  }

  private readonly onResize = (): void => {
    if (this.active) this.paintSpeed();
  };

  isActive(): boolean {
    return this.active;
  }

  /**
   * Pick the light Present is on: what L moves, what the Lighting tab shows the rows of, what is drawn as picked and
   * what the Scene tab marks. The one function the keys 1 to 5, a tap on a Scene row and a tap on a lamp go through;
   * listen for 'bozzetto:present-light' ({ id }) to follow it (ui/presentLights). False when no such light is there.
   */
  pickLight(id: AnyLightId): boolean {
    return this.active && this.host.pickLight(id);
  }

  /** The light Present is on now. */
  pickedLight(): AnyLightId {
    return pickedLight();
  }

  isTurning(): boolean {
    return this.turning;
  }

  getSpeed(): number {
    return this.speed;
  }

  toggle(): void {
    if (this.active) this.leave();
    else this.enter();
  }

  enter(): boolean {
    if (this.active) return true;
    if (!this.host.canEnter()) return false;
    this.restore = this.host.enter();
    this.active = true;
    this.bar.hidden = false;
    this.paintSpeed();
    // Which panels stand open is Present's own memory (WorkspacePanels): the first time, Render.
    this.onChange?.(true);
    window.dispatchEvent(new Event(SHELL_LAYOUT_EVENT));
    return true;
  }

  leave(): void {
    if (!this.active) return;
    this.clip?.abort();
    this.setTurning(false);
    this.active = false;
    this.bar.hidden = true;
    const restore = this.restore;
    this.restore = null;
    restore?.();
    this.onChange?.(false);
    window.dispatchEvent(new Event(SHELL_LAYOUT_EVENT));
  }

  /** The turntable on or off; only while presenting. */
  setTurning(on: boolean): void {
    // Not while a clip renders: it has the camera.
    on = on && this.active && !this.clip;
    if (on && this.host.turnBlocked()) on = false;
    if (on === this.turning) return;
    this.turning = on;
    this.lastTurn = performance.now();
    this.playBtn.setAttribute('aria-pressed', String(on));
    this.playBtn.classList.toggle('is-on', on);
    this.paintPlay();
  }

  setSpeed(degPerSecond: number): void {
    if (!Number.isFinite(degPerSecond)) return;
    this.speed = Math.min(SPEED_MAX, Math.max(SPEED_MIN, degPerSecond));
    this.speedInput.value = String(this.speed);
    this.speedInput2.value = String(this.speed);
    this.paintSpeed();
    try {
      deviceStore.set(SPEED_KEY, String(this.speed));
    } catch {
      // Only this page remembers it, then.
    }
  }

  /** Once a frame (mode.ts, before the controls): the turn, by real elapsed time. */
  tick(): void {
    if (!this.turning) return;
    const now = performance.now();
    const dt = Math.min(MAX_STEP_S, Math.max(0, (now - this.lastTurn) / 1000));
    this.lastTurn = now;
    if (dt > 0) this.host.turn(this.speed * dt);
  }

  /** Space (play.toggle) in Present: the turntable on or off. */
  toggleTurning(): void {
    this.setTurning(!this.turning);
  }

  getClipFormat(): ClipFormat {
    return this.format;
  }

  /** The window's scale for the clip: 2 for 2x, else 1 (a long side is not a scale of the window). */
  getClipScale(): 1 | 2 {
    return this.clipSize === '2x' ? 2 : 1;
  }

  /** The clip's size as shown: what was chosen, or the nearest the format and this browser allow. */
  getClipSize(): ClipSize {
    return this.effectiveClipSize();
  }

  getImageSize(): ImageSize {
    return this.effectiveImageSize();
  }

  /** The frame rate the clip will have. */
  getClipFps(): number {
    const f = this.fpsChoice ?? TURNTABLE_FPS[this.format];
    return this.format === 'gif' ? Math.min(f, GIF_MAX_FPS) : f;
  }

  /** What the next clip will be, as Save turntable renders it: frames, fps, seconds and pixels. */
  clipPlan(): ReturnType<typeof turntablePlan> {
    return turntablePlan(this.host.viewSize(), this.format, this.effectiveClipSize(), this.getClipFps(), this.speed);
  }

  /** The pixels Save image writes at the size shown (the title strip's Image readout). */
  imagePixels(): { w: number; h: number } {
    return imagePixels(this.effectiveImageSize(), this.host.viewSize(), window.devicePixelRatio || 1);
  }

  setClipFormat(format: ClipFormat): void {
    if (this.clip) return;
    this.format = format === 'gif' ? 'gif' : 'mp4';
    this.remember(CLIP_FORMAT_KEY, this.format);
    this.paintSpeed();
  }

  /** The legacy two sizes: the window at 1x or 2x. */
  setClipScale(scale: number): void {
    this.setClipSize(scale >= 2 ? '2x' : '1x');
  }

  setClipSize(size: string): void {
    if (this.clip || !isClipSize(size)) return;
    this.clipSize = size;
    this.remember(CLIP_SIZE_KEY, size);
    this.paintSpeed();
  }

  setClipFps(fps: number): void {
    if (this.clip || !CLIP_FPS.includes(fps)) return;
    this.fpsChoice = fps;
    this.remember(CLIP_FPS_KEY, String(fps));
    this.paintSpeed();
  }

  /** Frames for one full turn: sets the speed to 360 x fps / frames, held to the speed limits; the rows show what is rendered. */
  setFrames(frames: number): void {
    if (this.clip) return;
    if (Number.isFinite(frames) && frames >= 1) this.setSpeed((360 * this.getClipFps()) / Math.round(frames));
    else this.paintSpeed();
  }

  setImageSize(size: string): void {
    if (this.saving || !isImageSize(size)) return;
    this.imageSize = size;
    this.remember(IMAGE_SIZE_KEY, size);
    this.paintSpeed();
  }

  private remember(key: string, value: string): void {
    try {
      deviceStore.set(key, value);
    } catch {
      // Only this page remembers it, then.
    }
  }

  /** Whether an image at this size fits the renderer, and why not. */
  private imageFits(size: ImageSize): string | null {
    const px = imagePixels(size, this.host.viewSize(), window.devicePixelRatio || 1);
    const max = this.host.maxSide();
    return Math.max(px.w, px.h) > max ? `This device draws at most ${max} pixels on a side.` : null;
  }

  private effectiveImageSize(): ImageSize {
    if (!this.imageFits(this.imageSize)) return this.imageSize;
    return !this.imageFits(IMAGE_SIZE_DEFAULT) ? IMAGE_SIZE_DEFAULT : 'window';
  }

  /** Why the clip cannot be 1920 on the long side now, or null. */
  private longClipBlocked(): string | null {
    if (this.format === 'gif') return 'A GIF stays within 1080 pixels on the long side.';
    const max = this.host.maxSide();
    if (1920 > max) return `This device draws at most ${max} pixels on a side.`;
    return this.enc1920.ok ? null : 'This browser cannot encode a video at 1920 pixels.';
  }

  private effectiveClipSize(): ClipSize {
    return this.clipSize === 'long1920' && this.longClipBlocked() ? '1x' : this.clipSize;
  }

  /** Ask once per window shape whether the MP4 encoder takes the 1920 clip. */
  private checkLongClip(): void {
    const plan = turntablePlan(this.host.viewSize(), 'mp4', 'long1920', 30, SPEED_DEFAULT);
    const key = `${plan.width}x${plan.height}`;
    if (this.enc1920.key === key) return;
    this.enc1920 = { key, ok: true };
    void canEncodeClip(plan.width, plan.height).then((ok) => {
      if (this.enc1920.key !== key) return;
      this.enc1920 = { key, ok };
      if (!ok) this.paintSpeed();
    });
  }

  /** Whether Save turntable is rendering. */
  isSavingClip(): boolean {
    return this.clip !== null;
  }

  private setSaveDisabled(disabled: boolean): void {
    this.outSaveBtn.disabled = disabled;
  }

  /**
   * Save turntable: one turn at the slider's speed, from this view. The
   * turn stops for it, the button becomes the progress and its Cancel,
   * and the turntable carries on afterwards if it was turning.
   */
  async saveTurntable(): Promise<void> {
    if (this.clip || this.saving || !this.active) return;
    if (this.host.turnBlocked()) return;
    const wasTurning = this.turning;
    this.setTurning(false);
    const clip = new AbortController();
    this.clip = clip;
    this.setSaveDisabled(true);
    this.formatSel.disabled = true;
    this.sizeSel.disabled = true;
    this.fpsSel.disabled = true;
    this.framesInput.disabled = true;
    this.progress.value = 0;
    this.clipRow.hidden = true;
    this.progressRow.hidden = false;
    try {
      await this.host.saveTurntable({
        format: this.format,
        size: this.effectiveClipSize(),
        fps: this.getClipFps(),
        degPerSecond: this.speed,
        signal: clip.signal,
        onProgress: (done, total) => {
          this.progress.value = total > 0 ? done / total : 0;
        },
      });
    } finally {
      this.clip = null;
      this.setSaveDisabled(false);
      this.formatSel.disabled = false;
      this.sizeSel.disabled = false;
      this.fpsSel.disabled = false;
      this.framesInput.disabled = false;
      this.progressRow.hidden = true;
      this.clipRow.hidden = false;
      if (wasTurning && !clip.signal.aborted) this.setTurning(true);
    }
  }

  /** Save image: the turn stops for it, so the picture is of one view. */
  async saveImage(): Promise<void> {
    if (this.saving || this.clip) return;
    this.saving = true;
    this.setSaveDisabled(true);
    this.clipBtn.disabled = true;
    this.setTurning(false);
    try {
      await this.host.saveImage(this.effectiveImageSize());
    } finally {
      this.saving = false;
      this.setSaveDisabled(false);
      this.clipBtn.disabled = false;
    }
  }

  dispose(): void {
    this.leave();
    window.removeEventListener('pointerdown', this.onViewInput, true);
    window.removeEventListener('wheel', this.onViewInput, { capture: true });
    window.removeEventListener('resize', this.onResize);
    this.outputEl.remove();
    this.bar.remove();
  }

  private paintPlay(): void {
    const glyph = this.turning ? 'fi-ss-pause' : 'fi-ss-play';
    this.playBtn.innerHTML = `<i class="fi ${glyph}" aria-hidden="true"></i>`;
    this.playBtn.title = `${this.turning ? 'Stop' : 'Start'} the turntable (Space)`;
  }

  /** Every row of Output that shows a choice or a value: the sizes, the frame rate, the speed, the frames and the info line. */
  private paintSpeed(): void {
    const text = `${Math.round(this.speed)}°/s`;
    this.speedOut.textContent = text;
    this.speedOut2.textContent = text;
    this.speedInput.value = String(this.speed);
    this.speedInput2.value = String(this.speed);
    this.checkLongClip();

    // Image size: a choice the renderer cannot draw is dim, with the reason.
    const imageNow = this.effectiveImageSize();
    for (const o of Array.from(this.imageSel.options)) {
      const why = this.imageFits(o.value as ImageSize);
      o.disabled = !!why;
      o.title = why ?? '';
    }
    this.imageSel.value = imageNow;

    // Clip: format, size, the frame rates the format offers.
    this.formatSel.value = this.format;
    const long = this.longClipBlocked();
    for (const o of Array.from(this.sizeSel.options)) {
      o.disabled = o.value === 'long1920' && !!long;
      o.title = o.value === 'long1920' && long ? long : '';
    }
    this.sizeSel.value = this.effectiveClipSize();
    if (this.fpsListed !== this.format) {
      this.fpsListed = this.format;
      this.fpsSel.replaceChildren(
        ...fpsChoices(this.format).map((f) => {
          const o = document.createElement('option');
          o.value = String(f);
          o.textContent = `${f} fps`;
          return o;
        }),
      );
    }
    const fps = this.getClipFps();
    this.fpsSel.value = String(fps);
    this.fpsSel.title = this.format === 'gif' ? `A GIF stops at ${GIF_MAX_FPS} frames a second.` : '';

    const plan = this.clipPlan();
    this.framesInput.min = String(Math.round((360 / SPEED_MAX) * fps));
    this.framesInput.max = String(Math.round((360 / SPEED_MIN) * fps));
    this.framesInput.value = String(plan.frames);
    const seconds = Math.round(plan.seconds * 10) / 10;
    this.clipNote.textContent = `One full turn: ${seconds} ${seconds === 1 ? 'second' : 'seconds'}, ${plan.frames} frames, ${plan.width} x ${plan.height}.`;
    this.onOutput?.();
  }
}

function button(className: string, label: string, action: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = `present-bar__btn ${className}`;
  b.textContent = label;
  onTap(b, action);
  return b;
}
