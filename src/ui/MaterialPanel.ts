import { div } from './dom';
import { colorPicker, type ColorPickerHandle } from './ColorPicker';
import { compactRange, CONTROLS_REFRESH_EVENT, DISPLAY_GUEST, MaterialControls, section } from './Panel';
import { setSliderValue, type Limits } from './sliderEntry';
import { SidePanel } from '../sculpt/ui/SidePanel';
import { materialKey, type PreviewMaterial } from '../viewer/MaterialPreview';
import type { Viewer } from '../viewer/Viewer';

const FRACTION: Limits = { min: 0, max: 1 };
/** How often the picture of the material looks for a change: a few times a second. */
const PREVIEW_MS = 250;

export interface MaterialPanelOptions {
  /**
   * Sculpt or Armature, whose viewer shows the active object. Over a
   * published model (the Present workspace) the albedo and the rest are the
   * model's own and sit with the display controls (MaterialControls).
   */
  sculpting: boolean;
  /** Plain Sculpt: the Display section has the Cavity switch (Armature and Present have no cavity). */
  cavity?: boolean;
  /** Sculpt: the Display section has the Colour choice (albedo and paint, albedo only, paint only) after Mode. */
  colour?: boolean;
  /**
   * Sculpt only: whether there is an active object. Gives the panel its
   * Surface section, the active object's own values; without it the panel
   * is the display controls alone.
   */
  surface?: { hasObject: () => boolean; materialName: () => string };
  /**
   * The panel opens with a picture of the model's own material (Present: its albedo, roughness and metalness sit
   * with the display controls). Sculpt and Paint have it with their Surface section, Armature with the
   * mannequin's material; the public viewer, which has the Display section alone, has none.
   */
  preview?: boolean;
  /**
   * Whether the panel has the Display section (the default). The owner's Present page builds it without: Display is
   * in its Render tab there (a MaterialControls of the page's own), and this panel is the picture of the material.
   */
  display?: boolean;
}

/** Whose values the Surface section shows when it is not the active object's: the scene's armature (its mannequin). */
export interface SurfaceSubject {
  /** What the section says the material belongs to. */
  name: string;
  values(): { albedo: string; roughness: number; metalness: number };
  set(patch: Partial<{ albedo: string; roughness: number; metalness: number }>): void;
}

/**
 * The Material panel (owner call): everything about how the model's
 * surface looks, on the left edge after Scene and Model. Two sections.
 * Surface, in Sculpt, is the active object's own material (albedo,
 * roughness, metalness), which used to open the Model panel. Display is how
 * the model is drawn (mode, matcap, shading, wireframe), which used to open
 * the Render panel; MaterialControls builds it. The public viewer and review
 * mode have this panel too, with the Display section alone, so Render never
 * holds Material anywhere. Each control is in one place only.
 *
 * A Present has Display in its Render tab instead (owner, 2026-12-04). On the
 * Sculpt page, where this one panel serves every workspace, the section is
 * lent out while Present is up (setDisplayHosted, displayRoot) and comes back
 * on the way out; the panel itself keeps its tab for that time (shell.css puts
 * away only the Reference panel), its Surface section in view. The owner's
 * Present page builds the panel with no Display at all (`display: false`):
 * its picture of the material alone.
 *
 * Surface drives the same viewer.materials setters it always did: Sculpt's
 * hooks on Materials route a change into the active object's material (and
 * its undo step), so the move changed no plumbing.
 */
export class MaterialPanel extends SidePanel {
  /** The Display section's controls; null where the panel was built without (the owner's Present page). */
  private readonly display: MaterialControls | null;
  /** The Display section is lent to another panel (Present's Render): it is not in this panel's body. */
  private hosted = false;
  private readonly hasObject: (() => boolean) | null;
  private readonly materialName: (() => string) | null;
  private nameEl: HTMLSpanElement | null = null;
  private surfaceSection: HTMLDivElement | null = null;
  private surfaceRows: HTMLDivElement | null = null;
  private surfaceNone: HTMLDivElement | null = null;
  private albedoPicker: ColorPickerHandle | null = null;
  private roughInput: HTMLInputElement | null = null;
  private metalInput: HTMLInputElement | null = null;
  /** Clear coat and subsurface rows: the active object's own, never the mannequin's. */
  private coatInput: HTMLInputElement | null = null;
  private coatRoughRow: HTMLElement | null = null;
  private coatRoughInput: HTMLInputElement | null = null;
  private subInput: HTMLInputElement | null = null;
  private subColourRow: HTMLElement | null = null;
  private subPicker: ColorPickerHandle | null = null;
  private coatRows: HTMLElement[] = [];
  /** The picture of the material at the top: a lit sphere, drawn again (throttled) as the values change. */
  private previewBox: HTMLDivElement | null = null;
  private previewCanvas: HTMLCanvasElement | null = null;
  private previewTimer = 0;
  private previewKey = '';
  private previewSeq = 0;
  private readonly previewSize: number;
  private readonly previewOwn: boolean;
  /** Armature has no object to speak for, and hides the Surface section unless it speaks for the mannequin. */
  private surfaceWanted = true;
  /** The mannequin's material, while the section is its (set by the page; null: the active object's). */
  private subject: (() => SurfaceSubject | null) | null = null;
  setSubject(subject: (() => SurfaceSubject | null) | null): void {
    this.subject = subject;
    this.refreshSurface();
  }
  /**
   * Whether the workspace in front has an object's material to show (Sculpt and Paint do; Armature's
   * mannequin has none, and shows the Display section alone).
   */
  setSurfaceShown(shown: boolean): void {
    this.surfaceWanted = shown;
    this.display?.setColourOffered(shown);
    this.paintSurface();
  }

  private paintSurface(): void {
    if (this.surfaceSection) this.surfaceSection.hidden = !(this.surfaceWanted || this.subject?.());
  }

  constructor(
    private readonly viewer: Viewer,
    opts: MaterialPanelOptions,
  ) {
    super({ id: 'material', title: 'Material', side: 'right', variant: 'panel--material' });
    // The albedo popover is body-mounted; collapsing the panel must take
    // it along or it floats on with its swatch off-screen.
    this.onCollapsedChange = (collapsed) => {
      if (collapsed) this.closePopovers();
      if (collapsed) this.stopPreview();
      else this.startPreview();
    };
    this.previewSize = Math.min(2, window.devicePixelRatio || 1) > 1 ? 256 : 128;
    this.previewOwn = !!opts.preview;
    this.hasObject = opts.surface?.hasObject ?? null;
    if (opts.surface || opts.preview) this.buildPreview();
    this.materialName = opts.surface?.materialName ?? null;
    if (opts.surface) this.buildSurface(this.body);
    this.display = opts.display === false ? null : new MaterialControls(viewer, { sculpting: opts.sculpting, heading: 'Display', cavity: opts.cavity, colour: opts.colour });
    if (this.display) {
      this.body.appendChild(this.display.root);
      this.display.rebuild();
    }
    window.addEventListener('bozzetto:look-restored', this.onLookRestored);
    window.addEventListener(CONTROLS_REFRESH_EVENT, this.onControlsRefresh);
    if (this.previewBox && !this.isCollapsed()) this.startPreview();
  }

  // --- Preview: the material on a lit sphere ----------------------------------

  private buildPreview(): void {
    const box = div('mat-preview');
    box.dataset.role = 'material-preview';
    box.hidden = true;
    const canvas = document.createElement('canvas');
    canvas.className = 'mat-preview__ball';
    canvas.width = this.previewSize;
    canvas.height = this.previewSize;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', 'The material on a lit sphere');
    box.appendChild(canvas);
    this.body.appendChild(box);
    this.previewBox = box;
    this.previewCanvas = canvas;
  }

  /** The values the picture shows: the mannequin's, the active object's, or (Present) the model's own; null with nothing to show. */
  private previewValues(): PreviewMaterial | null {
    const who = this.subject?.() ?? null;
    if (who) return who.values();
    const mats = this.viewer.materials;
    if (this.hasObject) {
      if (!this.surfaceWanted || !this.hasObject()) return null;
      return { ...mats.getMaterialState(), ...mats.getSurfaceValues() };
    }
    return this.previewOwn ? mats.getMaterialState() : null;
  }

  private startPreview(): void {
    if (!this.previewBox || this.previewTimer) return;
    this.viewer.preview.hold(this);
    // A few times a second; the last value is always the one drawn (an unchanged key draws nothing).
    this.previewTimer = window.setInterval(() => this.tickPreview(), PREVIEW_MS);
    this.previewKey = '';
    this.tickPreview();
  }

  private stopPreview(): void {
    if (!this.previewTimer) return;
    window.clearInterval(this.previewTimer);
    this.previewTimer = 0;
    this.previewSeq++;
    this.viewer.preview.unhold(this);
  }

  private tickPreview(): void {
    const box = this.previewBox;
    const canvas = this.previewCanvas;
    if (!box || !canvas) return;
    const values = this.previewValues();
    box.hidden = !values;
    if (!values) {
      this.previewKey = '';
      return;
    }
    const key = materialKey(values, this.previewSize);
    if (key === this.previewKey) return;
    this.previewKey = key;
    const seq = ++this.previewSeq;
    void this.viewer.preview.request('panel', { kind: 'material', material: values, size: this.previewSize }, true).then((p) => {
      if (!p || seq !== this.previewSeq || !this.previewCanvas) return;
      this.previewCanvas.getContext('2d')?.putImageData(new ImageData(p.data as Uint8ClampedArray<ArrayBuffer>, p.width, p.height), 0, 0);
      this.previewCanvas.dataset.key = key;
    });
  }

  // --- Surface: the active object's material values -------------------------

  private buildSurface(body: HTMLElement): void {
    const sec = section(body, 'Surface');
    this.surfaceSection = sec;
    const mats = this.viewer.materials;
    const state = { ...mats.getMaterialState(), ...mats.getSurfaceValues() };
    // With no object there is nothing for the values to belong to.
    this.surfaceNone = div('sculpt-panel__hint muted');
    this.surfaceNone.textContent = 'No object is selected.';
    sec.appendChild(this.surfaceNone);
    const rows = div('');
    this.surfaceRows = rows;
    sec.appendChild(rows);
    // The shared HSV picker, owned for the panel's life (the popover is
    // body-mounted; disposing mid-drag closes it under the pointer).
    this.albedoPicker = colorPicker(state.albedo, (hex) => {
      const who = this.subject?.();
      if (who) who.set({ albedo: hex });
      else mats.setAlbedo(hex);
    });
    const albedoRow = document.createElement('label');
    albedoRow.className = 'label-row';
    const albedoName = document.createElement('span');
    albedoName.textContent = 'Albedo';
    albedoRow.append(albedoName, this.albedoPicker.root);
    // The assigned material, as a plain label and value (assigning is the Scene panel's).
    const nameRow = document.createElement('div');
    nameRow.className = 'label-row';
    nameRow.dataset.role = 'material-name';
    const nameLabel = document.createElement('span');
    nameLabel.textContent = 'Material';
    this.nameEl = document.createElement('span');
    this.nameEl.className = 'readout readout--name';
    nameRow.append(nameLabel, this.nameEl);
    rows.append(nameRow, albedoRow);
    const rough = compactRange('Roughness', 0, 1, 0.01, state.roughness, (v) => {
      const who = this.subject?.();
      if (who) who.set({ roughness: v });
      else mats.setRoughness(v);
    }, {
      limits: FRACTION,
    });
    this.roughInput = rough.querySelector('input') as HTMLInputElement;
    rows.appendChild(rough);
    const metal = compactRange('Metalness', 0, 1, 0.01, state.metalness, (v) => {
      const who = this.subject?.();
      if (who) who.set({ metalness: v });
      else mats.setMetalness(v);
    }, {
      limits: FRACTION,
    });
    this.metalInput = metal.querySelector('input') as HTMLInputElement;
    rows.appendChild(metal);
    // Clear coat and subsurface (the active object's material alone: the mannequin has neither).
    const coat = compactRange('Clear coat', 0, 1, 0.01, state.clearcoat, (v) => {
      mats.setSurfaceValues({ clearcoat: v });
      this.paintCoatRows();
    }, { limits: FRACTION });
    this.coatInput = coat.querySelector('input') as HTMLInputElement;
    const coatRough = compactRange('Coat roughness', 0, 1, 0.01, state.clearcoatRoughness, (v) => mats.setSurfaceValues({ clearcoatRoughness: v }), { limits: FRACTION });
    this.coatRoughRow = coatRough;
    this.coatRoughInput = coatRough.querySelector('input') as HTMLInputElement;
    const sub = compactRange('Subsurface', 0, 1, 0.01, state.subsurface, (v) => {
      mats.setSurfaceValues({ subsurface: v });
      this.paintCoatRows();
    }, { limits: FRACTION });
    this.subInput = sub.querySelector('input') as HTMLInputElement;
    this.subPicker = colorPicker(state.subsurfaceColor, (hex) => mats.setSurfaceValues({ subsurfaceColor: hex }));
    const subColour = document.createElement('label');
    subColour.className = 'label-row';
    const subColourName = document.createElement('span');
    subColourName.textContent = 'Subsurface colour';
    subColour.append(subColourName, this.subPicker.root);
    this.subColourRow = subColour;
    this.coatRows = [coat, coatRough, sub, subColour];
    rows.append(coat, coatRough, sub, subColour);
    this.refreshSurface();
  }

  /** The coat's roughness shows while there is a coat, the subsurface colour while there is subsurface, and neither over the mannequin. */
  private paintCoatRows(): void {
    const own = !this.subject?.();
    for (const row of this.coatRows) row.hidden = !own;
    const v = this.viewer.materials.getSurfaceValues();
    if (this.coatRoughRow) this.coatRoughRow.hidden = !own || !(v.clearcoat > 0);
    if (this.subColourRow) this.subColourRow.hidden = !own || !(v.subsurface > 0);
    if (!own) this.subPicker?.close();
  }

  /** Follow the selection (Sculpt calls this when the active material moves). */
  refreshSurface(): void {
    if (!this.surfaceRows || !this.surfaceNone || !this.roughInput || !this.metalInput) return;
    const who = this.subject?.() ?? null;
    const has = who ? true : this.hasObject ? this.hasObject() : true;
    this.surfaceRows.hidden = !has;
    this.surfaceNone.hidden = has;
    this.paintSurface();
    if (!has) this.albedoPicker?.close();
    if (this.nameEl && who) this.nameEl.textContent = who.name;
    else if (this.nameEl && this.materialName && has) this.nameEl.textContent = this.materialName();
    const state = who ? who.values() : this.viewer.materials.getMaterialState();
    // While the popover is up, the picker is the source of truth; echoes of
    // its own drag must not fight the thumb being held.
    if (this.albedoPicker && !this.albedoPicker.isOpen()) this.albedoPicker.set(state.albedo);
    setSliderValue(this.roughInput, state.roughness);
    setSliderValue(this.metalInput, state.metalness);
    if (this.coatInput && this.coatRoughInput && this.subInput) {
      const v = this.viewer.materials.getSurfaceValues();
      setSliderValue(this.coatInput, v.clearcoat);
      setSliderValue(this.coatRoughInput, v.clearcoatRoughness);
      setSliderValue(this.subInput, v.subsurface);
      if (this.subPicker && !this.subPicker.isOpen()) this.subPicker.set(v.subsurfaceColor);
      this.paintCoatRows();
    }
  }

  // --- Display ----------------------------------------------------------------

  /**
   * What hotkeys change (mode, matcap, smooth shading, wireframe) is read
   * again whenever the shortcuts say so: the shortcuts announce it
   * (CONTROLS_REFRESH_EVENT).
   */
  private readonly onControlsRefresh = (): void => {
    this.display?.refresh();
  };

  /** A saved look was applied under us (opening a file): every control reads it again. */
  private readonly onLookRestored = (): void => {
    this.display?.rebuild();
  };

  /** The Display section's element, for the panel it is lent to (null: this panel has no Display). */
  get displayRoot(): HTMLElement | null {
    return this.display?.root ?? null;
  }

  /** Whether the Display section is out on loan (setDisplayHosted). */
  get displayHosted(): boolean {
    return this.hosted;
  }

  /** The Display section's popovers (its pickers, body-mounted), closed from its host (Present's Render tab). */
  closeDisplayPopovers(): void {
    this.display?.closePopovers();
  }

  /**
   * Lend the Display section out, or take it back. Lent, it leaves this panel's body for whoever asks for
   * displayRoot (Present's Render tab appends it each time it builds), still kept current from here: the hotkeys'
   * refresh and a restored look reach it wherever it stands. Taken back, it is the last section of this panel
   * again, without the rows its host put in it (DISPLAY_GUEST).
   */
  setDisplayHosted(hosted: boolean): void {
    if (!this.display || hosted === this.hosted) return;
    this.hosted = hosted;
    const root = this.display.root;
    this.display.closePopovers();
    if (hosted) {
      root.remove();
    } else {
      for (const guest of root.querySelectorAll(`:scope > [${DISPLAY_GUEST}]`)) guest.remove();
      this.body.appendChild(root);
    }
    // What changed while it stood elsewhere (or before it left) is there where it lands.
    this.display.refresh();
  }

  private closePopovers(): void {
    this.albedoPicker?.close();
    this.subPicker?.close();
    // Lent out, the Display section stands in Present's Render tab, whose own collapse closes its popovers.
    if (!this.hosted) this.display?.closePopovers();
  }

  override setCollapsed(collapsed: boolean): void {
    // What changed while it was tucked away (a hotkey, a look restore) is there when it opens.
    if (!collapsed) this.display?.refresh();
    super.setCollapsed(collapsed);
  }

  override dispose(): void {
    window.removeEventListener('bozzetto:look-restored', this.onLookRestored);
    window.removeEventListener(CONTROLS_REFRESH_EVENT, this.onControlsRefresh);
    this.stopPreview();
    this.albedoPicker?.dispose();
    this.albedoPicker = null;
    this.subPicker?.dispose();
    this.subPicker = null;
    this.display?.dispose();
    super.dispose();
  }
}
