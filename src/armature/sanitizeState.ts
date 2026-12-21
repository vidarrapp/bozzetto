import type { ArmatureState } from './Armature';

/** A bone, chain or part name as the rigs spell them: 'upperarm.L', 'foot.R'. */
const NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
/** The most entries any one table of the state may have; a rig has a few dozen bones. */
const MAX_ENTRIES = 256;
/** How far from the origin a root or pin may be, in scene units: well past any figure. */
const MAX_COORD = 1e5;

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const finite = (v: unknown, max = Infinity): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= max;
const triple = (v: unknown, max: number): [number, number, number] | null =>
  Array.isArray(v) && v.length === 3 && v.every((x) => finite(x, max)) ? [v[0], v[1], v[2]] : null;

/** Each entry of a table whose key is a name and whose value `take` accepts; the rest left behind. */
function table<T>(v: unknown, take: (x: unknown) => T | null): Record<string, T> {
  const out: Record<string, T> = {};
  if (!isRec(v)) return out;
  let n = 0;
  for (const [k, x] of Object.entries(v)) {
    if (n >= MAX_ENTRIES) break;
    if (!NAME.test(k)) continue;
    const got = take(x);
    if (got === null) continue;
    out[k] = got;
    n++;
  }
  return out;
}

/**
 * A state as Armature.restore takes one, every field checked: the root a
 * finite position and a unit quaternion, each pose three finite angles,
 * each proportion two positive numbers, each pin and each pole target a
 * finite point, each aim a finite angle, the poles' frame 'root' or
 * absent. What is not so is left out, and the figure stands as it
 * would without it. `plant` and `pins` stay absent when the file had none,
 * as restore reads that (an older figure, brought up to date).
 */
export function sanitizeArmatureState(raw: unknown, figure: string): ArmatureState {
  const s = isRec(raw) ? raw : {};
  const state: ArmatureState = {
    v: 1,
    preset: figure,
    root: { position: [0, 0, 0], quaternion: [0, 0, 0, 1] },
    pose: table(s.pose, (x) => triple(x, 720)),
    proportions: table(s.proportions, (x) =>
      isRec(x) && finite(x.size) && finite(x.length) && x.size > 0 && x.length > 0
        ? { size: Math.min(20, x.size), length: Math.min(20, x.length) }
        : null,
    ),
  };
  const root = isRec(s.root) ? s.root : null;
  const position = triple(root?.position, MAX_COORD);
  const q = root?.quaternion;
  const quaternion =
    Array.isArray(q) && q.length === 4 && q.every((x) => finite(x, 2)) ? (q as [number, number, number, number]) : null;
  const len = quaternion ? Math.hypot(...quaternion) : 0;
  if (position && quaternion && len > 1e-6) {
    state.root = { position, quaternion: quaternion.map((x) => x / len) as [number, number, number, number] };
  } else {
    // No root worth the name: the rig's own rest, which restore keeps when given none.
    delete (state as Partial<ArmatureState>).root;
  }
  if (isRec(s.pins)) state.pins = table(s.pins, (x) => triple(x, MAX_COORD));
  if (isRec(s.aims)) state.aims = table(s.aims, (x) => (finite(x, 1e6) ? x : null));
  if (typeof s.plant === 'boolean') state.plant = s.plant;
  // The knees' and elbows' pole targets, and the frame they are held in, go together: targets
  // without the marker are read as a record from before they were held on the root bone.
  if (isRec(s.poles)) state.poles = table(s.poles, (x) => triple(x, MAX_COORD));
  if (s.polesFrame === 'root') state.polesFrame = 'root';
  const look = triple(s.look, MAX_COORD);
  if (look) state.look = look;
  return state;
}
