import {
  ACESFilmicToneMapping,
  Color,
  DirectionalLight,
  EquirectangularReflectionMapping,
  HalfFloatType,
  HemisphereLight,
  MathUtils,
  Mesh,
  NoColorSpace,
  PerspectiveCamera,
  Vector3,
  RepeatWrapping,
  Scene,
  SphereGeometry,
  SpotLight,
  SRGBColorSpace,
  UnsignedByteType,
  type Texture,
} from 'three';
import { NodeMaterial, PMREMGenerator, QuadMesh, RenderTarget, RendererUtils, type WebGPURenderer } from 'three/webgpu';
import { float, renderOutput, texture as tslTexture, uniform, uv, vec4 } from 'three/tsl';
import { HDRLoader } from 'three/examples/jsm/loaders/HDRLoader.js';
import { loadViaBlob, type AssetSource } from './AssetSource';
import { DEFAULT_ENV_INTENSITY, ENV_INTENSITY_SCALE, ENVIRONMENTS } from './Environment';
import { PRESETS, presetRig, type RigValues } from './Lighting';
import { DEFAULT_COAT_ROUGHNESS, DEFAULT_SUBSURFACE_COLOR } from './surfaceDefaults';
import { SculptLitMaterial } from './SculptLitMaterial';

// The published TSL typings are narrower than what the runtime accepts.
type N = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * Lit sphere pictures of a material or of a light rig: the small renderer behind the Material panel's
 * preview, the Asset library's scene material tiles and the saved light rigs' thumbnails.
 *
 * It draws with the viewer's own renderer (one WebGPU device) into small render targets of its own, in a
 * scene of its own: a ball in SculptLitMaterial, the material the sculpt viewport is lit with, so clear
 * coat and subsurface show as they do there, under the same lights as `tools/render-library-thumbs.mjs`
 * lights its pictures with (the Three-point rig, the Neutral studio environment at the viewer's default
 * intensity; a grey ball and no environment for a rig). Framing is the same: the ball's circle with 6 % of
 * margin, the surround transparent, the picture tone mapped (ACES, exposure 1) and sRGB encoded.
 *
 * Cost and safety. Every value the ball is drawn with is a uniform, so the one material and the two scenes
 * are built once and a different material or rig is a few uniform writes. A picture is drawn only when
 * asked, one per animation frame at most, and never while an editor reports a stroke or a drag (the job
 * waits). It is a separate scene, so the main view's shaders and pipelines are not touched.
 * Memory: the render targets (sized per picture size) and the prefiltered environment exist while
 * something holds the previewer (the panel, the open library) or a job is running, and are released after.
 */

/** The material values a picture is made of. Absent clear coat and subsurface are off. */
export interface PreviewMaterial {
  albedo: string;
  roughness: number;
  metalness: number;
  clearcoat?: number;
  clearcoatRoughness?: number;
  subsurface?: number;
  subsurfaceColor?: string;
}

/** The neutral ball a rig's thumbnail is lit on: the same grey the built-in rigs' pictures have. */
export const RIG_BALL: PreviewMaterial = { albedo: '#a0a0a0', roughness: 0.6, metalness: 0 };

const ENV_ID = 'studio-neutral';
const MARGIN = 1.06;
const SPOT_DISTANCE = 5;
/** Where a new sculpt's camera looks at its sphere from, as a direction (position less target), and how many radii away. */
const VIEW_DIRECTION = new Vector3(65.237, 39.867, 72.485);
const VIEW_DISTANCE = 8.6;
const DIRECTIONAL: Array<'key' | 'fill' | 'rim'> = ['key', 'fill', 'rim'];

const unit = (v: unknown, fallback = 0): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : fallback);

/** A picture's key: what it is drawn from, to the bit that shows. Equal keys are the same picture. */
export function materialKey(m: PreviewMaterial, size: number): string {
  const r = (v: number): string => (Math.round(v * 1000) / 1000).toString();
  return [
    size,
    m.albedo.toLowerCase(),
    r(unit(m.roughness)),
    r(unit(m.metalness)),
    r(unit(m.clearcoat)),
    r(unit(m.clearcoatRoughness, DEFAULT_COAT_ROUGHNESS)),
    r(unit(m.subsurface)),
    (m.subsurfaceColor ?? DEFAULT_SUBSURFACE_COLOR).toLowerCase(),
  ].join('|');
}

export type PreviewJob =
  | { kind: 'material'; material: PreviewMaterial; size: number }
  | { kind: 'rig'; rig: RigValues; size: number; ball?: PreviewMaterial; centre?: [number, number, number] };

/** A drawn picture: straight (not premultiplied) RGBA, top row first. */
export interface PreviewPixels {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

interface Pending {
  key: string;
  job: PreviewJob;
  waiters: Array<{ ok: (p: PreviewPixels | null) => void }>;
}

/** The render targets and the output pass of one picture size. */
interface Targets {
  lit: RenderTarget;
  out: RenderTarget;
  mat: NodeMaterial;
}

/** The ball under its lights and (for a material) its environment: one scene, built once. */
interface Stage {
  scene: Scene;
  lights: Record<'key' | 'fill' | 'rim', DirectionalLight>;
  hemi: HemisphereLight;
  spots: SpotLight[];
}

export class MaterialPreview {
  private readonly material: SculptLitMaterial;
  private readonly albedoU = uniform(new Color());
  private readonly roughU = uniform(0.5);
  private readonly metalU = uniform(0);
  private readonly coatU = uniform(0);
  private readonly coatRoughU = uniform(DEFAULT_COAT_ROUGHNESS);
  private readonly subU = uniform(0);
  private readonly subColourU = uniform(new Color(DEFAULT_SUBSURFACE_COLOR));
  private readonly ball: Mesh;
  private readonly camera: PerspectiveCamera;
  private readonly stages: { material: Stage; rig: Stage };
  private readonly quad = new QuadMesh(new NodeMaterial());
  private readonly queue: Pending[] = [];
  private readonly holders = new Set<unknown>();
  private readonly targets = new Map<number, Targets>();
  private pmrem: PMREMGenerator | null = null;
  private envMap: Texture | null = null;
  private envLoading: Promise<boolean> | null = null;
  private frame = 0;
  private running = false;
  private disposed = false;
  /** Pictures drawn since this was made (tests and the meter read it). */
  drawn = 0;

  constructor(
    private readonly renderer: WebGPURenderer,
    private readonly source: AssetSource,
    /** True while an editor is mid stroke or drag: a job waits. */
    private readonly busy: () => boolean = () => false,
  ) {
    const m = new SculptLitMaterial();
    m.colorNode = this.albedoU as N;
    m.roughnessNode = this.roughU as N;
    m.metalnessNode = this.metalU as N;
    m.clearcoatNode = this.coatU as N;
    m.clearcoatRoughnessNode = this.coatRoughU as N;
    m.wrapNode = this.subU as N;
    m.wrapTintNode = this.subColourU as N;
    this.material = m;
    this.ball = new Mesh(new SphereGeometry(1, 64, 48), m);
    // The view the library's own pictures were drawn from (a new sculpt's opening view of its sphere): its
    // direction, and a distance of 8.6 radii. The lights stand in the world, as they do there, so a key at
    // 35 degrees of azimuth falls on the ball as it does on the sphere.
    this.camera = new PerspectiveCamera((2 * Math.atan(MARGIN / Math.sqrt(VIEW_DISTANCE ** 2 - 1)) * 180) / Math.PI, 1, 1, 40);
    this.camera.position.copy(VIEW_DIRECTION).normalize().multiplyScalar(VIEW_DISTANCE);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
    this.stages = { material: this.makeStage(false), rig: this.makeStage(true) };
    this.stages.material.scene.add(this.ball);
    this.stages.rig.scene.add(this.ball.clone());
    // The clone shares geometry and material: both scenes draw the one shader.
  }

  private makeStage(withSpots: boolean): Stage {
    const scene = new Scene();
    const lights = { key: new DirectionalLight(), fill: new DirectionalLight(), rim: new DirectionalLight() };
    const hemi = new HemisphereLight();
    scene.add(lights.key, lights.fill, lights.rim, hemi);
    const spots: SpotLight[] = [];
    if (withSpots) {
      for (let i = 0; i < 2; i++) {
        const s = new SpotLight();
        s.decay = 0;
        s.distance = 0;
        s.intensity = 0;
        scene.add(s, s.target);
        spots.push(s);
      }
    }
    return { scene, lights, hemi, spots };
  }

  // --- holding ---------------------------------------------------------------

  /** Something (the Material panel, the open library) keeps the previewer's targets while it shows. */
  hold(who: unknown): void {
    this.holders.add(who);
  }

  /** The holder is done; the last one out gives the memory back. */
  unhold(who: unknown): void {
    this.holders.delete(who);
    if (!this.holders.size && !this.queue.length && !this.running) this.releaseMemory();
  }

  /** What is kept now, for the meter and the tests. */
  memory(): { targets: number; environment: boolean; queued: number } {
    return { targets: this.targets.size, environment: !!this.envMap, queued: this.queue.length };
  }

  private releaseMemory(): void {
    for (const t of this.targets.values()) {
      t.lit.dispose();
      t.out.dispose();
      t.mat.dispose();
    }
    this.targets.clear();
    this.envMap?.dispose();
    this.envMap = null;
    this.envLoading = null;
    this.stages.material.scene.environment = null;
  }

  dispose(): void {
    this.disposed = true;
    for (const p of this.queue.splice(0)) for (const w of p.waiters) w.ok(null);
    this.releaseMemory();
    this.pmrem?.dispose();
    this.pmrem = null;
    this.ball.geometry.dispose();
    this.material.dispose();
    (this.quad.material as NodeMaterial).dispose();
  }

  // --- asking ----------------------------------------------------------------

  /**
   * Draw a picture. Resolves with its pixels when its turn comes (at most one drawn per animation frame);
   * null when the previewer was disposed or the draw failed. A job with the same `key` already waiting is
   * joined, and `latest: true` replaces what that job was to draw (a slider moving: the last value wins).
   */
  request(key: string, job: PreviewJob, latest = false): Promise<PreviewPixels | null> {
    if (this.disposed) return Promise.resolve(null);
    return new Promise((ok) => {
      const waiting = this.queue.find((p) => p.key === key);
      if (waiting) {
        if (latest) waiting.job = job;
        waiting.waiters.push({ ok });
      } else this.queue.push({ key, job, waiters: [{ ok }] });
      this.pump();
    });
  }

  private pump(): void {
    if (this.running || this.frame || !this.queue.length || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      void this.step();
    });
  }

  private async step(): Promise<void> {
    if (this.disposed || this.running) return;
    // A stroke or a drag has the frame: the job waits for the next one.
    if (this.busy()) {
      this.pump();
      return;
    }
    const next = this.queue.shift();
    if (!next) return;
    this.running = true;
    let pixels: PreviewPixels | null = null;
    try {
      pixels = await this.draw(next.job);
    } catch (err) {
      console.error('Material preview failed:', err);
    }
    this.running = false;
    for (const w of next.waiters) w.ok(pixels);
    if (this.queue.length) this.pump();
    else if (!this.holders.size) this.releaseMemory();
  }

  // --- drawing ---------------------------------------------------------------

  private targetsFor(size: number): Targets {
    let t = this.targets.get(size);
    if (t) return t;
    const lit = new RenderTarget(size, size, { type: HalfFloatType, depthBuffer: true, samples: 4 });
    lit.texture.name = 'MaterialPreview.lit';
    const out = new RenderTarget(size, size, { type: UnsignedByteType, depthBuffer: false });
    out.texture.name = 'MaterialPreview.out';
    out.texture.colorSpace = NoColorSpace;
    const src = tslTexture(lit.texture);
    // The tone mapping and encoding pass reads the lit picture. The colour is straight (the coverage
    // resolve of a transparent surround makes it premultiplied), so it is divided by its alpha first.
    const sample = src.sample(uv()) as N;
    const straight = sample.rgb.div(sample.a.max(1e-4));
    const mapped = (renderOutput(vec4(straight, float(1)) as N, ACESFilmicToneMapping, SRGBColorSpace) as N).rgb;
    const mat = new NodeMaterial();
    mat.fragmentNode = vec4(mapped, sample.a) as N;
    mat.transparent = false;
    t = { lit, out, mat };
    this.targets.set(size, t);
    return t;
  }

  private async loadEnvironment(): Promise<boolean> {
    if (this.envMap) return true;
    if (!this.envLoading) {
      const cfg = ENVIRONMENTS.find((e) => e.id === ENV_ID);
      if (!cfg) return false;
      this.envLoading = (async () => {
        try {
          const equirect = await loadViaBlob(this.source, cfg.file, 'image/vnd.radiance', (url) => new HDRLoader().loadAsync(url));
          equirect.mapping = EquirectangularReflectionMapping;
          equirect.wrapS = RepeatWrapping;
          this.pmrem ??= new PMREMGenerator(this.renderer);
          const map = this.pmrem.fromEquirectangular(equirect).texture;
          equirect.dispose();
          if (this.disposed) {
            map.dispose();
            return false;
          }
          this.envMap = map;
          return true;
        } catch (err) {
          console.error('Material preview environment failed to load:', err);
          this.envLoading = null;
          return false;
        }
      })();
    }
    return this.envLoading;
  }

  private setMaterial(m: PreviewMaterial): void {
    (this.albedoU.value as Color).set(m.albedo);
    this.roughU.value = unit(m.roughness);
    this.metalU.value = unit(m.metalness);
    this.coatU.value = unit(m.clearcoat);
    this.coatRoughU.value = unit(m.clearcoatRoughness, DEFAULT_COAT_ROUGHNESS);
    this.subU.value = unit(m.subsurface);
    (this.subColourU.value as Color).set(m.subsurfaceColor ?? DEFAULT_SUBSURFACE_COLOR);
  }

  /** The directions the rig's lights come from, as the viewer places them: azimuth 0 in front, elevation above the horizon. */
  private static direction(azimuth: number, elevation: number, out: DirectionalLight['position']): void {
    const az = MathUtils.degToRad(azimuth);
    const el = MathUtils.degToRad(elevation);
    out.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az));
  }

  private setRig(stage: Stage, rig: RigValues, centre: [number, number, number]): void {
    for (const id of DIRECTIONAL) {
      const l = rig.lights.find((x) => x.id === id);
      const light = stage.lights[id];
      MaterialPreview.direction(l?.azimuth ?? 0, l?.elevation ?? 0, light.position);
      light.position.multiplyScalar(10);
      light.color.set(l?.color ?? '#ffffff');
      light.intensity = l?.enabled ? l.intensity : 0;
    }
    stage.hemi.intensity = rig.ambient.intensity;
    stage.hemi.color.set(rig.ambient.sky);
    stage.hemi.groundColor.set(rig.ambient.ground);
    stage.spots.forEach((light, i) => {
      const s = rig.spots?.[i];
      if (!s || !s.enabled) {
        light.intensity = 0;
        return;
      }
      // Its direction from the aim (the subject's centre when it has none), at a fixed distance from the ball.
      const aim = s.aim ?? centre;
      light.position.set(s.position[0] - aim[0], s.position[1] - aim[1], s.position[2] - aim[2]);
      if (light.position.lengthSq() < 1e-9) light.position.set(0, 0, 1);
      light.position.normalize().multiplyScalar(SPOT_DISTANCE);
      light.target.position.set(0, 0, 0);
      light.target.updateMatrixWorld();
      light.color.set(s.color);
      light.intensity = s.intensity;
      light.angle = MathUtils.degToRad(s.angle);
      light.penumbra = s.penumbra;
    });
  }

  private async draw(job: PreviewJob): Promise<PreviewPixels | null> {
    const renderer = this.renderer as N;
    let stage: Stage;
    if (job.kind === 'material') {
      if (!(await this.loadEnvironment())) return null;
      stage = this.stages.material;
      stage.scene.environment = this.envMap;
      stage.scene.environmentIntensity = DEFAULT_ENV_INTENSITY * ENV_INTENSITY_SCALE;
      this.setMaterial(job.material);
      // The Three-point rig, as the viewer's first preset has it.
      this.setRig(stage, presetRig(PRESETS[0]), [0, 0, 0]);
    } else {
      stage = this.stages.rig;
      this.setMaterial(job.ball ?? RIG_BALL);
      this.setRig(stage, job.rig, job.centre ?? [0, 0, 0]);
    }
    if (this.disposed) return null;
    const t = this.targetsFor(job.size);
    const state = RendererUtils.resetRendererState(renderer, undefined as never);
    try {
      renderer.setClearColor(0x000000, 0);
      renderer.autoClear = true;
      renderer.setRenderTarget(t.lit);
      renderer.render(stage.scene, this.camera);
      renderer.setRenderTarget(t.out);
      this.quad.material = t.mat;
      this.quad.name = 'MaterialPreview.output';
      this.quad.render(renderer);
    } finally {
      RendererUtils.restoreRendererState(renderer, state);
    }
    const bytes = (await renderer.readRenderTargetPixelsAsync(t.out, 0, 0, job.size, job.size)) as Uint8Array;
    this.drawn++;
    const data = new Uint8ClampedArray(job.size * job.size * 4);
    // A WebGPU readback pads each row to 256 bytes; the WebGL one is packed.
    const rowBytes = job.size * 4;
    const stride = Math.ceil(rowBytes / 256) * 256;
    if (bytes.length >= stride * (job.size - 1) + rowBytes && stride !== rowBytes) {
      for (let y = 0; y < job.size; y++) data.set(bytes.subarray(y * stride, y * stride + rowBytes), y * rowBytes);
    } else data.set(bytes.subarray(0, data.length));
    // The WebGL backend reads the bottom row first; the WebGPU one the top row first, as a picture is kept.
    if ((renderer.backend as { isWebGLBackend?: boolean }).isWebGLBackend) flipRows(data, job.size, job.size);
    return { width: job.size, height: job.size, data };
  }
}

/** Turn a picture upside down in place. */
function flipRows(data: Uint8ClampedArray, width: number, height: number): void {
  const row = width * 4;
  const tmp = new Uint8ClampedArray(row);
  for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
    tmp.set(data.subarray(top * row, top * row + row));
    data.copyWithin(top * row, bottom * row, bottom * row + row);
    data.set(tmp, bottom * row);
  }
}

/** A drawn picture as a PNG data URL (the form a tile or a stored rig keeps), optionally scaled down to `size`. */
export function pixelsToDataUrl(p: PreviewPixels, size = p.width): string {
  const c = document.createElement('canvas');
  c.width = p.width;
  c.height = p.height;
  const g = c.getContext('2d');
  if (!g) return '';
  g.putImageData(new ImageData(new Uint8ClampedArray(p.data), p.width, p.height), 0, 0);
  if (size === p.width) return c.toDataURL('image/png');
  const s = document.createElement('canvas');
  s.width = size;
  s.height = size;
  const sg = s.getContext('2d');
  if (!sg) return '';
  sg.imageSmoothingQuality = 'high';
  sg.drawImage(c, 0, 0, size, size);
  return s.toDataURL('image/png');
}
