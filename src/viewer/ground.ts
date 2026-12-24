/**
 * Where the ground lies and how it fades: one answer for the visible floor
 * and for the ground that only shows shadows, so that a shadow is seen as far
 * out as the floor would be (owner report, 2026-12-23).
 */

/** The ground's fade in its plane's uv radius: whole within INNER, gone by OUTER. The plane reaches past OUTER, unseen. */
export const GROUND_FADE_INNER = 0.2;
export const GROUND_FADE_OUTER = 0.36;

/**
 * The fixed floor's drawn extent (owner decision): it does not follow the
 * subject's size, so it has to read as a floor at any framing. Its disc
 * fades out at least FIXED_FLOOR_RADIUS centimetres from the origin - a
 * room's worth, several metres across - and further once the camera stands
 * back far enough to see that edge, at FIXED_FLOOR_OF_DISTANCE times its
 * distance from what it looks at. Only the fade scales; the floor stays
 * where it is.
 */
const FIXED_FLOOR_RADIUS = 300;
const FIXED_FLOOR_OF_DISTANCE = 2;
/** How far under its height the fixed floor is drawn, so a sole on it does not flicker: a hundredth of a millimetre. */
const FIXED_FLOOR_SINK = 1e-3;

export interface GroundPlane {
  x: number;
  y: number;
  z: number;
  /** The plane's side. */
  span: number;
}

/** How far from its middle a ground `span` across has faded out. */
export const groundReach = (span: number): number => span * GROUND_FADE_OUTER;

/** The ground held at height `y`, round the origin, for a camera `distance` from what it looks at. */
export function heldGround(y: number, distance: number): GroundPlane {
  return { x: 0, y: y - FIXED_FLOOR_SINK, z: 0, span: Math.max(FIXED_FLOOR_RADIUS, distance * FIXED_FLOOR_OF_DISTANCE) / GROUND_FADE_OUTER };
}

/** The ground under a subject of `size`, its middle at `centre`, what it stands on at height `y`. */
export function groundUnder(size: { x: number; y: number; z: number }, centre: { x: number; z: number }, y: number): GroundPlane {
  return { x: centre.x, y: y - size.y * 0.001, z: centre.z, span: Math.max(size.x, size.z) * 12 + 1 };
}
