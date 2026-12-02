import type { Viewer, GroundMode } from '../viewer/Viewer';
import { colorPicker, type ColorPickerHandle } from './ColorPicker';
import { installSwatchPick } from './swatchPick';
import { labelRow, selectEl, div } from './dom';
import { AMOUNT, FRACTION, compactRange, CONTROLS_REFRESH_EVENT, section } from './Panel';
import { FLOOR_OFFSET_LIMIT } from '../viewer/units';

/** The plate's brightness runs 0..2 around its 1. */
const BG_BRIGHTNESS_MAX = 2;

/** The two swatches the section keeps across rebuilds (a picker's own drag echoes back through a look restore). */
export interface BackgroundPickers {
  bgPicker?: ColorPickerHandle;
  stagePicker?: ColorPickerHandle;
}

/**
 * The "Background and ground" section: Background (and its colour, or the plate's blur and brightness), Ground, the
 * surface rows and Pedestal width, and Floor offset where the page has no Scene panel floor row of its own.
 * Built into the Render tab where Present has none of it there is not (the viewer's), and into Present's Scene tab
 * (BackgroundGroundHost). Returns the function that sets the rows that depend on the selects again.
 */
export function buildBackgroundGround(body: HTMLElement, viewer: Viewer, shared: BackgroundPickers, sculptOwner: boolean, onGround?: (sel: HTMLSelectElement) => void): () => void {
  const env = viewer.environment;
  const state = env.getState();
  const stage = viewer.getStageState();
  const sec = section(body, 'Background and ground');

  const bg = selectEl(
    [
      ['theme', 'Theme'],
      ['color', 'Solid colour'],
      ['hdri', 'HDRI'],
    ],
    state.background,
  );
  bg.addEventListener('change', () => env.setBackgroundMode(bg.value as 'theme' | 'color' | 'hdri'));
  sec.appendChild(labelRow('Background', bg));

  if (!shared.bgPicker) {
    const setBg = (hex: string): void => env.setBackgroundColor(hex);
    shared.bgPicker = colorPicker(state.bgColor, setBg);
    // The same drag-to-pick as the lights' and the paint brush's swatches.
    installSwatchPick(shared.bgPicker, viewer, setBg);
  } else if (!shared.bgPicker.isOpen()) {
    shared.bgPicker.set(state.bgColor);
  }
  const bgColorRow = labelRow('Bg colour', shared.bgPicker.root);
  sec.appendChild(bgColorRow);

  // The plate as the background: its blur, and its brightness apart from
  // the light it gives (1 is the map as it is, whatever the Intensity).
  const hdriRows = div('env-rows');
  hdriRows.appendChild(compactRange('Bg blur', 0, 1, 0.02, state.blur, (v) => env.setBackgroundBlur(v), { limits: FRACTION }));
  hdriRows.appendChild(compactRange('Bg brightness', 0, BG_BRIGHTNESS_MAX, 0.01, state.bgBrightness, (v) => env.setBackgroundBrightness(v), { limits: AMOUNT }));
  sec.appendChild(hdriRows);

  // Stage: a single ground style (contact shadow, fading floor, or pedestal),
  // each with its own albedo where relevant. Where the mode holds the floor
  // (Armature), there is no pedestal to offer.
  const floorHeld = viewer.lockedFloor() !== null;
  const ground = selectEl(
    ([
      ['off', 'None'],
      ['shadow', 'Shadow'],
      ['floor', 'Floor'],
      ['pedestal', 'Pedestal'],
    ] as const).filter(([v]) => !(floorHeld && v === 'pedestal')),
    viewer.getGround(),
  );
  ground.addEventListener('change', () => viewer.setGround(ground.value as GroundMode));
  onGround?.(ground);
  sec.appendChild(labelRow('Ground', ground));

  // Floor/pedestal share one PBR surface (they're mutually exclusive);
  // shadow and none have no surface to style, so the rows fold away.
  const surfaceRows = div('env-rows');
  if (!shared.stagePicker) {
    shared.stagePicker = colorPicker(stage.color, (hex) => viewer.setStageColor(hex));
  } else if (!shared.stagePicker.isOpen()) {
    shared.stagePicker.set(stage.color);
  }
  surfaceRows.appendChild(labelRow('Surface albedo', shared.stagePicker.root));
  surfaceRows.appendChild(compactRange('Surface roughness', 0, 1, 0.01, stage.roughness, (v) => viewer.setStageRoughness(v), { limits: FRACTION }));
  surfaceRows.appendChild(compactRange('Surface metalness', 0, 1, 0.01, stage.metalness, (v) => viewer.setStageMetalness(v), { limits: FRACTION }));
  const pedestalRow = compactRange('Pedestal width', 0.5, 2, 0.05, stage.pedestalScale, (v) => viewer.setPedestalScale(v), {
    limits: { min: 0.1 },
  });
  if (!floorHeld) surfaceRows.appendChild(pedestalRow);
  sec.appendChild(surfaceRows);
  // A project on real units stands on a fixed floor at 0 (owner decision),
  // which this raises or lowers, in centimetres; saved with the look as the
  // presentation's floorOffset. Sculpt keeps its own in the Scene panel.
  const floorRow = compactRange('Floor offset', -100, 100, 0.5, viewer.getFloorOffset(), (cm) => viewer.setFloorOffset(cm), {
    unit: ' cm',
    limits: { min: -FLOOR_OFFSET_LIMIT, max: FLOOR_OFFSET_LIMIT },
  });
  floorRow.classList.add('panel__floor-offset');
  if (floorHeld && !sculptOwner) sec.appendChild(floorRow);

  // Conditional rows in one place, re-run by every select that changes them
  // and by sync (the G key cycles ground externally).
  const sync = (): void => {
    hdriRows.hidden = bg.value !== 'hdri';
    bgColorRow.hidden = bg.value !== 'color';
    surfaceRows.hidden = ground.value !== 'floor' && ground.value !== 'pedestal';
    pedestalRow.hidden = ground.value !== 'pedestal';
    floorRow.hidden = ground.value === 'off';
  };
  bg.addEventListener('change', sync);
  ground.addEventListener('change', sync);
  sync();
  return sync;
}

/**
 * The section in Present's Scene tab, under the scene list. It is built from the viewer as it is when it is shown
 * and again when a look is restored or a hotkey changes the ground (the viewer of the owner's Present page is
 * remade as the frames change, so it is asked for each time).
 */
export class BackgroundGroundHost {
  readonly el: HTMLDivElement;
  private readonly pickers: BackgroundPickers = {};
  private seen: Viewer | null = null;
  private readonly again = (): void => this.rebuild();

  constructor(
    private readonly viewer: () => Viewer | null,
    private readonly sculptOwner: boolean,
  ) {
    this.el = div('scene-background');
    this.el.dataset.role = 'background-ground';
    window.addEventListener('bozzetto:look-restored', this.again);
    window.addEventListener(CONTROLS_REFRESH_EVENT, this.again);
  }

  /** Build the rows again (not while a colour is being picked: the popover is under the pointer). */
  rebuild(): void {
    const v = this.viewer();
    if (v !== this.seen) {
      this.pickers.bgPicker?.dispose();
      this.pickers.stagePicker?.dispose();
      this.pickers.bgPicker = undefined;
      this.pickers.stagePicker = undefined;
      this.seen = v;
    }
    if (this.pickers.bgPicker?.isOpen() || this.pickers.stagePicker?.isOpen()) return;
    this.el.replaceChildren();
    if (v && !this.el.hidden) buildBackgroundGround(this.el, v, this.pickers, this.sculptOwner);
  }

  setShown(on: boolean): void {
    this.el.hidden = !on;
    if (on) this.rebuild();
    else {
      this.pickers.bgPicker?.close();
      this.pickers.stagePicker?.close();
    }
  }

  dispose(): void {
    window.removeEventListener('bozzetto:look-restored', this.again);
    window.removeEventListener(CONTROLS_REFRESH_EVENT, this.again);
    this.pickers.bgPicker?.dispose();
    this.pickers.stagePicker?.dispose();
    this.el.remove();
  }
}
