import { div, labelRow, onTap, selectEl } from '../../ui/dom';
import { SidePanel } from './SidePanel';
import { numberedRange, section } from '../../ui/Panel';
import { SHELL_LAYOUT_EVENT, layoutShell } from './shellLayout';
import { deviceStore } from '../../ui/deviceStorage';
import { pickedLight } from '../../ui/presentLights';
import type { AnyLightId } from '../../viewer/Lighting';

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
 * stay. Render and Output (the saves, below) stand at the right, and Scene, Camera and Lighting (everything on the
 * look) at the left; Material and Reference are put away with the tools. Nothing about the scene changes by going in or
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
 * The Output panel has the saves; Save image is there and nowhere else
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
  /** Render the still and hand it over (Save image). */
  saveImage(): Promise<void>;
  /** Render one turn as a clip and hand it over (Save turntable); resolves when it is done or cancelled. */
  saveTurntable(clip: TurntableRequest): Promise<void>;
}

export type ClipFormat = 'mp4' | 'gif';

/** What Save turntable asks the host for. */
export interface TurntableRequest {
  format: ClipFormat;
  /** The window at 1x or 2x. */
  scale: 1 | 2;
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
/** A stalled frame never flings the turn. */
const MAX_STEP_S = 0.1;

export class PresentMode {
  /** The bar at the bottom centre: the turntable's play button and its speed. */
  readonly bar: HTMLDivElement;
  /**
   * What the Output panel holds: Save image, and the turntable's format, size and Save turntable. The page puts it
   * in its Output tab (PresentOutputPanel; owner call, 2026-12-04: a tab of its own again, after three days at the
   * top of Render).
   */
  readonly outputEl: HTMLDivElement;
  private readonly playBtn: HTMLButtonElement;
  private readonly speedInput: HTMLInputElement;
  private readonly speedOut: HTMLSpanElement;
  private readonly outSaveBtn: HTMLButtonElement;
  private readonly clipRow: HTMLDivElement;
  private readonly formatSel: HTMLSelectElement;
  private readonly sizeSel: HTMLSelectElement;
  private readonly clipBtn: HTMLButtonElement;
  private readonly clipNote: HTMLParagraphElement;
  private readonly progressRow: HTMLDivElement;
  private readonly progress: HTMLProgressElement;
  private format: ClipFormat = 'mp4';
  private scale: 1 | 2 = 1;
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

    // The saves: the Output tab's content.
    const out = div('present-output');
    this.outputEl = out;
    const image = section(out, 'Image');
    this.outSaveBtn = button('present-out__save', 'Save image', () => void this.saveImage());
    this.outSaveBtn.title = 'A PNG of the view at twice the window';
    image.appendChild(this.outSaveBtn);

    const turn = section(out, 'Turntable');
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
      [
        ['1', 'Window, 1x'],
        ['2', 'Window, 2x'],
      ],
      String(this.scale),
    );
    this.sizeSel.classList.add('present-out__size');
    this.sizeSel.setAttribute('aria-label', 'Turntable clip size');
    this.sizeSel.addEventListener('change', () => this.setClipScale(Number(this.sizeSel.value)));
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
    turn.append(labelRow('Format', this.formatSel), labelRow('Size', this.sizeSel), this.clipNote, this.clipRow, this.progressRow);
    this.paintClip();
    this.paintSpeed();

    window.addEventListener('pointerdown', this.onViewInput, true);
    window.addEventListener('wheel', this.onViewInput, { capture: true, passive: true });
  }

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
    // Which panels stand open is Present's own memory (WorkspacePanels): the first time, Render.
    this.onChange?.(true);
    // The tab rows are laid out now, not a timer later: Present's own tabs have never had a place until they show.
    layoutShell();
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
    layoutShell();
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

  getClipScale(): 1 | 2 {
    return this.scale;
  }

  setClipFormat(format: ClipFormat): void {
    if (this.clip) return;
    this.format = format === 'gif' ? 'gif' : 'mp4';
    this.paintClip();
  }

  setClipScale(scale: number): void {
    if (this.clip) return;
    this.scale = scale >= 2 ? 2 : 1;
    this.paintClip();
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
    this.progress.value = 0;
    this.clipRow.hidden = true;
    this.progressRow.hidden = false;
    try {
      await this.host.saveTurntable({
        format: this.format,
        scale: this.scale,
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
      await this.host.saveImage();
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
    this.outputEl.remove();
    this.bar.remove();
  }

  private paintPlay(): void {
    const glyph = this.turning ? 'fi-ss-pause' : 'fi-ss-play';
    this.playBtn.innerHTML = `<i class="fi ${glyph}" aria-hidden="true"></i>`;
    this.playBtn.title = `${this.turning ? 'Stop' : 'Start'} the turntable (Space)`;
  }

  private paintClip(): void {
    this.formatSel.value = this.format;
    this.sizeSel.value = String(this.scale);
  }

  private paintSpeed(): void {
    this.speedOut.textContent = `${Math.round(this.speed)}°/s`;
    const seconds = Math.round(360 / this.speed);
    this.clipNote.textContent = `One full turn, ${seconds} seconds.`;
  }
}

/**
 * The Output panel of Sculpt's Present: the right-hand tab after Render, in Present only (shell.css puts it away
 * anywhere else), holding the saves PresentMode builds. It shuts when Present ends, as the look panels do.
 */
export class PresentOutputPanel extends SidePanel {
  private readonly onPresent = (e: Event): void => {
    if (!(e as CustomEvent<{ active?: boolean }>).detail?.active) this.setCollapsed(true);
  };

  constructor(content: HTMLElement) {
    super({ id: 'output', title: 'Output', side: 'right', variant: 'panel--output', collapsed: true });
    this.body.appendChild(content);
    window.addEventListener('bozzetto:present', this.onPresent);
  }

  override dispose(): void {
    window.removeEventListener('bozzetto:present', this.onPresent);
    super.dispose();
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
