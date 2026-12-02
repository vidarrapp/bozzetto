import { HalfFloatType, Matrix4, PerspectiveCamera, Vector2, type Texture } from 'three';
import { NodeMaterial, QuadMesh, RenderTarget, RendererUtils, TempNode, type NodeBuilder, type NodeFrame } from 'three/webgpu';
import { NodeUpdateType, context, dot, equirectUV, exp, float, floor, fract, max, mix, normalize, pow, screenCoordinate, screenUV, sin, texture as tslTexture, uniform, uv, vec2, vec3, vec4 } from 'three/tsl';

// The published TSL typings are narrower than what the runtime accepts.
type N = any;

/**
 * The environment background as a picture of its own: drawn sharp from the map, blurred as a picture
 * (a Gaussian, from the Bg blur value), and laid under the model's pixels where the scene pass left
 * nothing. The model is never in what is blurred, so none of its colour reaches the background at the
 * silhouette, and the blur never touches the model's own pixels.
 *
 * Per frame, while there is a plate: one pass that draws the map along each pixel's view ray; for a
 * wide blur, a few 2 x 2 reductions down to the size where the Gaussian's sigma is at most
 * SIGMA_MAX texels; two Gaussian passes (horizontal, vertical) there. A blur at full size needs no
 * reduction, and a blur of 0 is the sharp pass alone, read as it is. A reduced result is read back
 * through a cubic B-spline, so it has no texel grid in it. Nothing runs while there is no plate, and
 * the blur is a uniform: dragging it builds nothing.
 */

/** The Gaussian's widest sigma at the size it runs at, in texels: its 16-tap half width is 4 sigma. */
const SIGMA_MAX = 4;
const HALF_WIDTH = 16;
const MAX_LEVELS = 8;

/**
 * The blur's sigma as a share of the picture's height. Smooth from 0 up, nothing to stop at. Fitted to
 * how soft the old Bg blur looked, by eye on the plaza behind the figure at 1180 x 820: 0.1 was a
 * Gaussian of about 1.6 % of the height, 0.3 about 8 %, 0.7 about 29 %, so a saved look keeps its
 * value and looks about as blurred as it did.
 */
export function plateSigmaShare(blur: number): number {
  return 0.5 * Math.pow(Math.max(0, blur), 1.5);
}

/** What the viewer is asked to draw: the map (the 2k once it has come), its brightness, rotation about up and blur. */
export interface PlateSource {
  texture: Texture;
  brightness: number;
  rotationY: number;
  blur: number;
}

const _quad = /*@__PURE__*/ new QuadMesh(new NodeMaterial());
const _size = /*@__PURE__*/ new Vector2();
let _state = undefined as unknown as ReturnType<typeof RendererUtils.resetRendererState>;

const targetOf = (name: string): RenderTarget => {
  const rt = new RenderTarget(1, 1, { type: HalfFloatType, depthBuffer: false });
  rt.texture.name = name;
  return rt;
};

export class BackgroundPlateNode extends TempNode {
  /** What the last frame drew: the sigma in pixels of the picture, the reduction level it ran at, the passes drawn. */
  last = { sigmaPx: 0, level: 0, passes: 0 };
  /** Frames this node has drawn a plate for since it was made. */
  frames = 0;
  /**
   * Depth of field is on. Its gather (an average, then a maximum over its taps) turns a fixed noise into
   * bright specks, and the lens blur breaks up a gradient's steps itself, so the dither stays out.
   */
  lensBlur = false;

  private readonly levels: RenderTarget[] = [];
  private readonly tmp = targetOf('Plate.tmp');
  private readonly fin = targetOf('Plate.fin');
  private readonly invProj = uniform(new Matrix4());
  private readonly rot = uniform(new Matrix4());
  private readonly brightness = uniform(1);
  private readonly activeU = uniform(0);
  private readonly sigma = uniform(1);
  private readonly invSize = uniform(new Vector2(1, 1));
  private readonly outSize = uniform(new Vector2(1, 1));
  private readonly cubic = uniform(0);
  private readonly dither = uniform(0);
  private readonly mapNode: N;
  private readonly reduceSrc: N;
  private readonly outTex: N;
  private readonly mats: NodeMaterial[] = [];
  private hSrc: N = null;
  private warmed = false;
  private holding = false;
  private readonly _m = new Matrix4();
  private readonly _bg = new Matrix4();
  /** The lens the picture is drawn through when the view's own is not fit for it (orthographic). */
  private readonly _lens = new PerspectiveCamera();

  /**
   * `lensFov`: a field of view to draw the picture through instead of the camera's, or null for the camera's own.
   * Orthographic is a very long lens, which would show a few texels of the map spread over the whole view.
   */
  constructor(
    private readonly camera: PerspectiveCamera,
    private readonly source: () => PlateSource | null,
    placeholder: Texture,
    private readonly lensFov: () => number | null = () => null,
  ) {
    super('vec4');
    this.updateBeforeType = NodeUpdateType.FRAME;
    this.levels.push(targetOf('Plate.sharp'));
    this.mapNode = tslTexture(placeholder);
    this.reduceSrc = tslTexture(this.levels[0].texture);
    this.outTex = tslTexture(this.levels[0].texture);
  }

  /** The background went off: the targets give their memory back (they come again, at the size wanted, with the next plate). */
  private release(): void {
    this.holding = false;
    for (const rt of [...this.levels, this.tmp, this.fin]) if (rt.width > 1 || rt.height > 1) rt.setSize(1, 1);
    this.outTex.value = this.levels[0].texture;
  }

  private level(i: number): RenderTarget {
    while (this.levels.length <= i) this.levels.push(targetOf(`Plate.level${this.levels.length}`));
    return this.levels[i];
  }

  private draw(renderer: N, target: RenderTarget, material: NodeMaterial, name: string): void {
    renderer.setRenderTarget(target);
    _quad.material = material;
    _quad.name = name;
    _quad.render(renderer);
    this.last.passes++;
  }

  override updateBefore(frame: NodeFrame): boolean | undefined {
    const src = this.source();
    this.activeU.value = src ? 1 : 0;
    this.last.passes = 0;
    if (!src || this.mats.length < 4) {
      if (this.holding) this.release();
      return undefined;
    }
    const renderer = frame.renderer as N;
    this.frames++;
    this.holding = true;
    const size = renderer.getDrawingBufferSize(_size);
    const w = Math.max(1, size.width);
    const h = Math.max(1, size.height);

    const fov = this.lensFov();
    if (fov === null) this.invProj.value.copy(this.camera.projectionMatrixInverse);
    else {
      this._lens.fov = fov;
      this._lens.aspect = this.camera.aspect;
      this._lens.updateProjectionMatrix();
      this.invProj.value.copy(this._lens.projectionMatrixInverse);
    }
    // View ray to world, then into the map the way the scene's background rotation turns it.
    this._bg.makeRotationY(src.rotationY).transpose();
    this._m.extractRotation(this.camera.matrixWorld);
    this.rot.value.multiplyMatrices(this._bg, this._m);
    this.brightness.value = src.brightness;
    this.mapNode.value = src.texture;

    const sigmaPx = plateSigmaShare(src.blur) * h;
    const wide = sigmaPx > 0.02;
    let level = 0;
    if (wide) while (level < MAX_LEVELS && sigmaPx / 2 ** level > SIGMA_MAX) level++;
    const dims = (i: number): [number, number] => [Math.max(1, Math.ceil(w / 2 ** i)), Math.max(1, Math.ceil(h / 2 ** i))];

    _state = RendererUtils.resetRendererState(renderer, _state);
    const [sharp, reduce, blurH, blurV] = this.mats;

    const base = this.level(0);
    if (base.width !== w || base.height !== h) base.setSize(w, h);
    this.draw(renderer, base, sharp, 'Plate [ Sharp ]');
    if (!this.warmed) {
      // Every pass is drawn once the first time, so each shader is built now and dragging the blur later builds none.
      this.warmed = true;
      const [qw, qh] = dims(1);
      const small = this.level(1);
      small.setSize(qw, qh);
      this.reduceSrc.value = base.texture;
      this.draw(renderer, small, reduce, 'Plate [ Warm ]');
      for (const rt of [this.tmp, this.fin]) rt.setSize(qw, qh);
      this.sigma.value = 1;
      this.invSize.value.set(1 / qw, 1 / qh);
      this.hSrc.value = small.texture;
      this.draw(renderer, this.tmp, blurH, 'Plate [ Warm ]');
      this.draw(renderer, this.fin, blurV, 'Plate [ Warm ]');
    }
    for (let i = 1; i <= level; i++) {
      const [lw, lh] = dims(i);
      const rt = this.level(i);
      if (rt.width !== lw || rt.height !== lh) rt.setSize(lw, lh);
      this.reduceSrc.value = this.level(i - 1).texture;
      this.draw(renderer, rt, reduce, 'Plate [ Reduce ]');
    }

    const [lw, lh] = dims(level);
    if (wide) {
      for (const rt of [this.tmp, this.fin]) if (rt.width !== lw || rt.height !== lh) rt.setSize(lw, lh);
      this.sigma.value = sigmaPx / 2 ** level;
      this.invSize.value.set(1 / lw, 1 / lh);
      this.hSrc.value = this.level(level).texture;
      this.draw(renderer, this.tmp, blurH, 'Plate [ Blur H ]');
      this.draw(renderer, this.fin, blurV, 'Plate [ Blur V ]');
      this.outTex.value = this.fin.texture;
    } else {
      this.outTex.value = base.texture;
    }
    this.outSize.value.set(lw, lh);
    this.cubic.value = wide && level > 0 ? 1 : 0;
    this.dither.value = wide && !this.lensBlur ? Math.min(1, sigmaPx) : 0;
    this.last.sigmaPx = wide ? sigmaPx : 0;
    this.last.level = level;
    RendererUtils.restoreRendererState(renderer, _state);
    return undefined;
  }

  private buildMaterials(shared: N): void {
    // The map along each pixel's view ray. screenUV runs from the top down on both backends.
    const ndc = vec2(screenUV.x.mul(2).sub(1), float(1).sub(screenUV.y.mul(2)));
    const view = (this.invProj as N).mul(vec4(ndc as N, 1, 1));
    const ray: N = normalize((this.rot as N).mul(vec4(view.xyz.div(view.w), 0)).xyz);
    const sharp = vec4(this.mapNode.sample(equirectUV(ray)).rgb.mul(this.brightness), 1);

    // 2 x 2 average: a bilinear read at the corner between four texels.
    const reduce = this.reduceSrc.sample(uv());

    // The Gaussian, one axis. Weights from sigma, in texels, as a uniform: the sigma moves without a rebuild.
    const gaussian = (src: N, dx: number, dy: number): N => {
      const sigma = (this.sigma as N).max(0.05);
      const step = vec2(dx, dy).mul(this.invSize);
      const at = uv();
      const acc = vec4(src.sample(at)).toVar();
      const sum = float(1).toVar();
      for (let i = 1; i <= HALF_WIDTH; i++) {
        const wi = exp(float(-0.5 * i * i).div(sigma.mul(sigma)));
        const off = step.mul(i);
        acc.addAssign(src.sample(at.add(off)).add(src.sample(at.sub(off))).mul(wi));
        sum.addAssign(wi.mul(2));
      }
      return acc.div(sum);
    };
    this.hSrc = tslTexture(this.levels[0].texture);
    const vSrc = tslTexture(this.tmp.texture);

    const build = (name: string, node: N): NodeMaterial => {
      const m = new NodeMaterial();
      m.name = name;
      m.contextNode = shared;
      m.fragmentNode = node;
      m.needsUpdate = true;
      return m;
    };
    this.mats.push(
      build('Plate_sharp', sharp),
      build('Plate_reduce', reduce),
      build('Plate_blur_h', gaussian(this.hSrc, 1, 0)),
      build('Plate_blur_v', gaussian(vSrc, 0, 1)),
    );

  }

  override setup(builder: NodeBuilder): N {
    const shared = context((builder as N).getSharedContext());

    if (!this.mats.length) this.buildMaterials(shared);

    // The plate as the composite reads it: the result as it is, or, when it ran at a reduced size, through a
    // cubic B-spline (four bilinear reads), whose second derivative is continuous: no texel grid shows.
    const at = uv();
    const direct = this.outTex.sample(at);
    const x = at.mul(this.outSize).sub(0.5);
    const base = floor(x);
    const f = x.sub(base);
    const f2 = f.mul(f);
    const f3 = f2.mul(f);
    const omf = float(1).sub(f);
    const w0 = omf.mul(omf).mul(omf).div(6);
    const w1 = f3.mul(3).sub(f2.mul(6)).add(4).div(6);
    const w2 = f3.mul(-3).add(f2.mul(3)).add(f.mul(3)).add(1).div(6);
    const w3 = f3.div(6);
    const g0 = w0.add(w1);
    const g1 = w2.add(w3);
    const p0 = base.sub(0.5).add(w1.div(g0)).div(this.outSize);
    const p1 = base.add(1.5).add(w3.div(g1)).div(this.outSize);
    const tap = (px: N, py: N): N => this.outTex.sample(vec2(px, py));
    const smooth = tap(p0.x, p0.y).mul(g0.x).add(tap(p1.x, p0.y).mul(g1.x)).mul(g0.y).add(
      tap(p0.x, p1.y).mul(g0.x).add(tap(p1.x, p1.y).mul(g1.x)).mul(g1.y),
    );
    const blurred: N = mix(direct, smooth, this.cubic);
    // A blurred gradient in a dark corner would step one 8-bit level at a time over a long run: a
    // triangular noise of about one level (in light that is a step of about 0.0094 * value^0.583, 0.0003
    // in the darks), fixed in the picture, breaks the steps up. Fading in over the first pixel of sigma, so it is
    // off at Blur 0 (the picture as it is) and nothing steps in between.
    const hash = (p: N): N => fract(sin(dot(p, vec2(12.9898, 78.233))).mul(43758.5453));
    const noise = hash(screenCoordinate).add(hash((screenCoordinate as N).add(vec2(37.2, 17.7)))).sub(1);
    const level = max(vec3(0.0003), pow(max(blurred.rgb, vec3(0)), vec3(0.583)).mul(0.0094));
    const plate = vec4(blurred.rgb.add(level.mul(noise).mul(this.dither)), blurred.a);
    // Gated by a uniform, so a plate that is off is not read at all (select, not a product: no stale
    // texel can reach the picture as a NaN times zero).
    return (this.activeU as N).greaterThan(0.5).select(plate, vec4(0));
  }

  /** The plate as the composite reads it is by this node itself (its setup's result). */

  override dispose(): void {
    for (const rt of [...this.levels, this.tmp, this.fin]) rt.dispose();
    for (const m of this.mats) m.dispose();
    super.dispose();
  }
}
