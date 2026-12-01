import { Color, EquirectangularReflectionMapping, RepeatWrapping, type Scene, type Texture } from 'three';
import { PMREMGenerator, type WebGPURenderer } from 'three/webgpu';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { getTheme, onThemeChange, THEME_BG } from '../ui/theme';
import { loadViaBlob, type AssetSource } from './AssetSource';
import { hexColor } from './color';
import { ENVIRONMENT_ASSETS, environmentFile } from '../library/assets';
import type { PlateSource } from './BackgroundPlate';

export type BackgroundMode = 'theme' | 'color' | 'hdri';
/**
 * Sculpt's and Armature's background for a new scene or figure and their
 * fresh-start look (owner call): a neutral grey, 20 % on the colour
 * picker's V scale. The viewer itself keeps following the theme.
 */
export const STUDIO_BG = '#333333';

const BACKGROUND_MODES: readonly BackgroundMode[] = ['theme', 'color', 'hdri'];

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Persisted environment state (stored in a project's `data.environment`). */
export interface EnvState {
  /**
   * The scale the record is on (ENV_STATE_VERSION). Records written before
   * the rescale have none, and applyState reads them on the old one.
   */
  v?: number;
  id: string | null;
  /** The environment's light, in slider units: 1 is ENV_INTENSITY_SCALE to the renderer. */
  intensity: number;
  background: BackgroundMode;
  bgColor: string;
  /** HDRI rotation offset in degrees (on top of the shared rig rotation). */
  rotation: number;
  /** Background blur, 0..1: a Gaussian over the HDRI plate as a picture (BackgroundPlate), 0 the sharp picture. */
  blur: number;
  /** The HDRI plate's brightness (scene.backgroundIntensity), apart from its light. */
  bgBrightness: number;
}

interface EnvConfig {
  id: string;
  label: string;
  /** The 1k: the light, and the background until the 2k has come (or when there is none). */
  file: string;
  /** The 2k, fetched only while the HDRI is the background; null when the environment has none. */
  file2k: string | null;
}

/**
 * What 1 on the Intensity slider is to the renderer (owner call). At the
 * renderer's 1 the Neutral studio map adds about as much light as sculpt
 * mode's key light and fills the shadow side in (the key's modelling drops
 * by a quarter, measured), and the owner works at about 0.1, so nearly all
 * of the slider's travel sat above anything in use. Scaled, the slider's
 * 0..2 is the renderer's 0..0.4.
 */
export const ENV_INTENSITY_SCALE = 0.2;

/**
 * Where an environment starts when a look has none of its own: 0.2 to the
 * renderer, which fills without flattening the key light's modelling.
 */
export const DEFAULT_ENV_INTENSITY = 1;

/** The HDRI plate's starting brightness: the map as the renderer shows it at 1. */
export const DEFAULT_BG_BRIGHTNESS = 1;

/**
 * The scale an environment record is written on. A record without it is
 * from before the rescale: its intensity is in the renderer's own units,
 * and its plate was as bright as its light (see applyState).
 */
export const ENV_STATE_VERSION = 2;

/** Available HDRIs: the Asset library's list (library/assets.ts). Missing files just fail to load. */
export const ENVIRONMENTS: EnvConfig[] = ENVIRONMENT_ASSETS.map((e) => ({
  id: e.id,
  label: e.label,
  file: environmentFile(e, '1k') ?? e.files[0].url,
  file2k: environmentFile(e, '2k'),
}));

/**
 * Image-based lighting + scene background. Loads an equirectangular .hdr,
 * prefilters it with PMREM for `scene.environment` (PBR irradiance +
 * reflections), and owns `scene.background`: the theme colour or a solid
 * colour. The HDRI as a background is not the scene's: the viewer draws it
 * as a picture of its own (plate(), BackgroundPlate), so it can be blurred
 * as one. The light always comes from the 1k; the picture from the 2k when
 * the environment has one and the background is on, the 1k until it arrives. Intensity, scaled by ENV_INTENSITY_SCALE, drives
 * `scene.environmentIntensity`: for a standard material lit by
 * `scene.environment` (no own envMap), the renderer overrides
 * `material.envMapIntensity` with it, so that is the only knob that takes
 * effect. The plate shown as the background has its own brightness, so
 * the light can be set without the backdrop going dim or blowing out.
 */
export class Environment {
  private readonly pmrem: PMREMGenerator;
  private readonly loader = new HDRLoader();
  private envMap: Texture | null = null;
  private equirect: Texture | null = null;
  /** The 2k of the current environment, held only while the HDRI is the background. */
  private hiMap: Texture | null = null;
  private hiLoading = false;
  /** The environment whose 2k failed to come: not asked again until the background or the environment changes. */
  private hiFailed: string | null = null;
  /** Guards against a 2k arriving after the background went off or the environment changed. */
  private hiToken = 0;
  /** Larger files by environment id, where a list has none of its own (a library of them, the tests). */
  private readonly extra2k = new Map<string, string | null>();
  private currentId: string | null = null;
  private intensity = DEFAULT_ENV_INTENSITY;
  private bgBrightness = DEFAULT_BG_BRIGHTNESS;
  private bgMode: BackgroundMode = 'theme';
  private bgColor = '#1c1814';
  private rigRotation = 0;
  private offset = 0;
  private blur = 0;
  /** Guards against an earlier load resolving after a later selection. */
  private token = 0;
  private readonly disposeTheme: () => void;

  /** Fired while an HDRI is downloading/prefiltering (drives a loading hint). */
  onLoading: ((loading: boolean) => void) | null = null;
  /**
   * Fired after anything that changes the picture, an HDRI landing after
   * its download included: a still frame starts smoothing over.
   */
  onChange: (() => void) | null = null;
  /** Fired when the background picture appears, goes, or changes map (the 1k's, then the 2k's): the viewer follows it. */
  onPlate: (() => void) | null = null;
  /** A quiet word for the person (a 2k that did not come); never an error. */
  onNote: ((text: string) => void) | null = null;

  constructor(
    private readonly scene: Scene,
    renderer: WebGPURenderer,
    private readonly source: AssetSource,
  ) {
    // The node renderer's own PMREM (three/webgpu), not the WebGL one from
    // 'three': that one happened to work on the WebGL2 backend (measured -
    // a Lit sphere lit by the HDRI alone), but it renders GLSL passes the
    // WebGPU backend cannot run, so the two backends would not prefilter
    // alike. The node generator is built for both.
    this.pmrem = new PMREMGenerator(renderer);
    this.scene.environmentIntensity = this.intensity * ENV_INTENSITY_SCALE;
    this.scene.backgroundIntensity = this.bgBrightness;
    this.updateBackground();
    this.disposeTheme = onThemeChange(() => {
      if (this.bgMode === 'theme') this.updateBackground();
    });
  }

  list(): { id: string; label: string }[] {
    return ENVIRONMENTS.map((e) => ({ id: e.id, label: e.label }));
  }

  getState(): EnvState {
    return {
      v: ENV_STATE_VERSION,
      id: this.currentId,
      intensity: this.intensity,
      background: this.bgMode,
      bgColor: this.bgColor,
      rotation: this.offset,
      blur: this.blur,
      bgBrightness: this.bgBrightness,
    };
  }

  async setEnvironment(id: string | null): Promise<void> {
    const cfg = id ? ENVIRONMENTS.find((e) => e.id === id) : undefined;
    // An id that names no environment (a file's, say) is none, not kept.
    this.currentId = cfg ? cfg.id : null;
    const myToken = ++this.token;
    this.disposeMaps();
    this.scene.environment = null; // never point the scene at a disposed map
    if (this.bgMode === 'hdri') this.updateBackground(); // fall back until loaded

    if (!cfg) {
      this.scene.environment = null;
      return;
    }

    this.onLoading?.(true);
    try {
      const equirect = await loadViaBlob(this.source, cfg.file, 'image/vnd.radiance', (url) =>
        this.loader.loadAsync(url),
      );
      if (myToken !== this.token) {
        equirect.dispose();
        return; // superseded by a newer selection
      }
      equirect.mapping = EquirectangularReflectionMapping;
      equirect.wrapS = RepeatWrapping; // the plate reads it across the seam
      this.equirect = equirect;
      this.envMap = this.pmrem.fromEquirectangular(equirect).texture;
      this.scene.environment = this.envMap;
      this.updateBackground();
      this.onChange?.();
    } catch (err) {
      console.error(`Environment "${id}" failed to load:`, err);
      this.scene.environment = null;
    } finally {
      if (myToken === this.token) this.onLoading?.(false);
    }
  }

  /**
   * Set the environment as the Asset library does: the file is fetched first and the one in place
   * stays until it has arrived, so a failed fetch leaves the environment as it was ('failed').
   * 'superseded': a newer choice took over while this one came.
   */
  async useEnvironment(id: string | null): Promise<'done' | 'failed' | 'superseded'> {
    const cfg = id ? ENVIRONMENTS.find((e) => e.id === id) : undefined;
    if (!cfg) {
      await this.setEnvironment(null);
      return 'done';
    }
    const myToken = ++this.token;
    this.onLoading?.(true);
    try {
      const equirect = await loadViaBlob(this.source, cfg.file, 'image/vnd.radiance', (url) => this.loader.loadAsync(url));
      if (myToken !== this.token) {
        equirect.dispose();
        return 'superseded';
      }
      this.disposeMaps();
      this.currentId = cfg.id;
      equirect.mapping = EquirectangularReflectionMapping;
      equirect.wrapS = RepeatWrapping; // the plate reads it across the seam
      this.equirect = equirect;
      this.envMap = this.pmrem.fromEquirectangular(equirect).texture;
      this.scene.environment = this.envMap;
      this.updateBackground();
      this.onChange?.();
      return 'done';
    } catch (err) {
      console.error(`Environment "${id}" failed to load:`, err);
      return myToken === this.token ? 'failed' : 'superseded';
    } finally {
      if (myToken === this.token) this.onLoading?.(false);
    }
  }

  /** The environment's light, in slider units (see ENV_INTENSITY_SCALE). */
  setIntensity(value: number): void {
    this.intensity = value;
    this.scene.environmentIntensity = value * ENV_INTENSITY_SCALE;
    this.onChange?.();
  }

  /**
   * The HDRI plate's brightness. It only scales a texture background, so
   * the theme and solid-colour backgrounds are untouched. It used to be
   * the light's own intensity, which dimmed the plate to near black at the
   * light levels in use.
   */
  setBackgroundBrightness(value: number): void {
    this.bgBrightness = value;
    this.scene.backgroundIntensity = value;
    this.onChange?.();
  }

  setBackgroundMode(mode: BackgroundMode): void {
    this.bgMode = mode;
    this.updateBackground();
  }

  setBackgroundColor(hex: string): void {
    this.bgColor = hexColor(hex, this.bgColor);
    if (this.bgMode === 'color') this.updateBackground();
  }

  /** Shared rig rotation (degrees) — set by the viewer's Rotate-rig slider. */
  setRotation(deg: number): void {
    this.rigRotation = deg;
    this.applyRotation();
  }

  /** Independent HDRI offset (degrees) — editor slider, on top of the rig. */
  setOffset(deg: number): void {
    this.offset = deg;
    this.applyRotation();
  }

  /** Background blur (0..1): a Gaussian over the HDRI background as a picture, 0 the sharp one; no effect on a
   *  solid/theme colour, which has nothing to blur. A uniform to the viewer: dragging it builds nothing. */
  setBackgroundBlur(value: number): void {
    this.blur = value;
    this.onChange?.();
  }

  private applyRotation(): void {
    const rad = ((this.rigRotation + this.offset) * Math.PI) / 180;
    this.scene.environmentRotation.set(0, rad, 0);
    this.scene.backgroundRotation.set(0, rad, 0);
    this.onChange?.();
  }

  /**
   * Every saved environment comes back through here - a project's manifest
   * at boot (published), and every look
   * through Viewer.applyLook (sculpt's, kept between visits beside the
   * autosave; .bozz files and gallery scenes; armatures and their files) -
   * so this is where the rescale is undone for records written before it. One without the version mark has its intensity in
   * the renderer's units and showed its plate as bright as its light: the
   * intensity is divided by the scale and the plate takes the old value,
   * so it renders exactly as it did. The renderer gets the stored number
   * itself, since dividing and multiplying back can move the last bit; the
   * slider's value is rounded past the ninth decimal, so 0.6 is saved
   * again as 3 rather than 2.9999999999999996.
   */
  async applyState(state: Partial<EnvState>): Promise<void> {
    // Each value only when it is what it says it is: these records come
    // from files and manifests as well as from this app, and the colour
    // ends up in a panel swatch's style (see color.ts).
    const rescaled = finite(state.v) && state.v >= ENV_STATE_VERSION;
    if (finite(state.intensity) && state.intensity >= 0) {
      if (rescaled) {
        this.setIntensity(state.intensity);
      } else {
        this.setIntensity(Math.round((state.intensity / ENV_INTENSITY_SCALE) * 1e9) / 1e9);
        this.scene.environmentIntensity = state.intensity;
        this.setBackgroundBrightness(state.intensity);
      }
    }
    if (rescaled && finite(state.bgBrightness) && state.bgBrightness >= 0) {
      this.setBackgroundBrightness(state.bgBrightness);
    }
    if (BACKGROUND_MODES.includes(state.background as BackgroundMode)) this.bgMode = state.background!;
    if (state.bgColor !== undefined) this.bgColor = hexColor(state.bgColor, this.bgColor);
    if (finite(state.rotation)) this.offset = state.rotation;
    if (finite(state.blur)) this.blur = Math.min(1, Math.max(0, state.blur));
    this.applyRotation();
    if ('id' in state) await this.setEnvironment(typeof state.id === 'string' ? state.id : null);
    // Always: with no HDRI, setEnvironment returns before touching the
    // background, and a saved solid colour came back as the theme.
    this.updateBackground();
  }

  dispose(): void {
    this.disposeTheme();
    this.disposeMaps();
    this.pmrem.dispose();
  }

  private updateBackground(): void {
    // The theme switching counts as a change too: the theme background follows it.
    this.onChange?.();
    // The scene's own blurred background is not used: the HDRI is drawn and blurred as a picture (plate()).
    this.scene.backgroundBlurriness = 0;
    if (this.bgMode === 'hdri' && this.equirect) {
      this.scene.background = null; // the viewer draws the picture, under the model's pixels
      this.syncHi();
    } else {
      this.dropHi(); // the 2k is held only while the HDRI shows
      this.scene.background = this.bgMode === 'color' ? new Color(this.bgColor) : new Color(THEME_BG[getTheme()]);
    }
    this.onPlate?.();
  }

  /**
   * What the viewer draws as the background picture, or null when the background is not the HDRI (or its
   * light has not come): the map (the 2k once it has arrived, the 1k until then and when there is none),
   * its brightness, its rotation about up, and the blur.
   */
  plate(): PlateSource | null {
    if (this.bgMode !== 'hdri' || !this.equirect) return null;
    return {
      texture: this.hiMap ?? this.equirect,
      brightness: this.bgBrightness,
      rotationY: this.scene.backgroundRotation.y,
      blur: this.blur,
    };
  }

  /** Which map the background picture is drawn from now: '2k', '1k', or null for no picture. */
  backgroundMap(): '2k' | '1k' | null {
    if (this.bgMode !== 'hdri' || !this.equirect) return null;
    return this.hiMap ? '2k' : '1k';
  }

  /** True while the 2k is held in memory (it is only while the HDRI is the background). */
  holdsLarge(): boolean {
    return this.hiMap !== null;
  }

  /** A file for an environment's 2k where its list has none (a library of larger ones; the tests); null removes it. */
  setLargeFile(id: string, url: string | null): void {
    this.extra2k.set(id, url);
    if (id === this.currentId) {
      this.dropHi();
      this.updateBackground();
    }
  }

  private largeFile(): string | null {
    const id = this.currentId;
    if (!id) return null;
    if (this.extra2k.has(id)) return this.extra2k.get(id) ?? null;
    return ENVIRONMENTS.find((e) => e.id === id)?.file2k ?? null;
  }

  /** The 2k, fetched the first time the HDRI is the background of an environment that has one. The 1k stands in until then. */
  private syncHi(): void {
    const url = this.largeFile();
    if (!url || this.hiMap || this.hiLoading || this.hiFailed === this.currentId) return;
    const mine = ++this.hiToken;
    const id = this.currentId;
    this.hiLoading = true;
    void loadViaBlob(this.source, url, 'image/vnd.radiance', (blob) => this.loader.loadAsync(blob))
      .then((tex) => {
        if (mine !== this.hiToken) {
          tex.dispose(); // the background went off, or the environment changed, while it came
          return;
        }
        tex.mapping = EquirectangularReflectionMapping;
        tex.wrapS = RepeatWrapping;
        this.hiMap = tex;
        this.hiLoading = false;
        this.updateBackground();
      })
      .catch((err) => {
        if (mine !== this.hiToken) return;
        this.hiLoading = false;
        this.hiFailed = id;
        console.warn(`Environment "${id}": the 2k did not load; the 1k stays.`, err);
        this.onNote?.('The larger background picture could not be loaded. The standard one stays.');
      });
  }

  /** Let go of the 2k, and of one still coming. */
  private dropHi(): void {
    this.hiToken++;
    this.hiLoading = false;
    this.hiFailed = null;
    if (!this.hiMap) return;
    this.hiMap.dispose();
    this.hiMap = null;
  }

  private disposeMaps(): void {
    this.dropHi();
    this.envMap?.dispose();
    this.envMap = null;
    this.equirect?.dispose();
    this.equirect = null;
  }
}
