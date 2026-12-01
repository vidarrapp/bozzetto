import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import { BRDF_Lambert, diffuseContribution, normalView } from 'three/tsl';
import type { Node, PhysicalLightingModel } from 'three/webgpu';

type LightData = { lightDirection: Node; lightColor: Node; reflectedLight: { directDiffuse: { addAssign(n: unknown): void } } };
type Model = { direct(data: LightData, builder: unknown): void };
// The TSL runtime's fluent nodes are wider than the published typings.
type N = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * The Lit material of a sculpt, in three's physical model with two additions a material can ask for, per
 * object (the nodes read each display mesh's userData, so a slider move is a value and never a new shader):
 *
 *  - a clear coat (three's own: `clearcoatNode` and `clearcoatRoughnessNode`), and
 *  - wrap lighting, a soft subsurface look. For every direct light (key, fill, rim, spot) the diffuse term
 *    reaches past the terminator: `saturate((N.L + w) / (1 + w))` in place of `saturate(N.L)`, and the
 *    part that lies beyond the plain Lambert term takes the tint's colour (times the square root of the
 *    albedo: light that has been through the material keeps less of the surface colour, and the full albedo
 *    would leave a dark clay with next to nothing of it). At w = 0 the two are the same
 *    number, so the extra term is exactly zero and nothing is changed.
 */
export class SculptLitMaterial extends MeshPhysicalNodeMaterial {
  /** w, from the object's Subsurface value; null leaves the lighting model as three has it. */
  wrapNode: Node | null = null;
  /** The tint of the wrapped light (linear colour). */
  wrapTintNode: Node | null = null;

  override setupLightingModel(): PhysicalLightingModel {
    const base = super.setupLightingModel();
    const model = base as unknown as Model;
    const w = this.wrapNode as N;
    const tint = this.wrapTintNode as N;
    if (!w || !tint) return base;
    const direct = model.direct.bind(model);
    model.direct = (data, b) => {
      direct(data, b);
      const dotNL = (normalView as N).dot(data.lightDirection);
      const wrapped = dotNL.add(w).div(w.add(1)).clamp();
      const extra = wrapped.sub(dotNL.clamp());
      data.reflectedLight.directDiffuse.addAssign(
        (data.lightColor as N).mul(extra).mul(tint).mul((BRDF_Lambert as N)({ diffuseColor: (diffuseContribution as N).sqrt() })),
      );
    };
    return base;
  }
}
