import {
  Bone,
  Box3,
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  Euler,
  Float32BufferAttribute,
  Matrix3,
  Matrix4,
  Mesh,
  Quaternion,
  Skeleton,
  SkinnedMesh,
  Uint16BufferAttribute,
  Vector3,
  type Intersection,
  type Material,
} from 'three';
import { lookFor, rigById, type BoneDef, type IKChainDef, type JointLimits, type LookDef, type RigDefinition } from './rig';
import { canonicalName, retargetGeometry, type ReadRig } from './glbRig';

/** A figure whose geometry and weights come from a file, not from boxes. */
export interface ImportedFigure {
  geometry: BufferGeometry;
  /** The file's skeleton order, as the app's bone names. */
  boneOrder: string[];
}

/**
 * Metres to scene units: 100, since a scene unit is a centimetre (owner
 * decision, src/viewer/units.ts). The rigs and the mannequin files are in
 * metres, and every length given here in metres is multiplied by this
 * (Armature.len), the mannequin's vertices with them, so a figure stands
 * at its file's own height in centimetres. It was 50 - the old sculpt
 * scale, its sphere about 48 across - and then 1, while a unit was a
 * metre; a record saved on either is read through armature/units.ts.
 */
export const SCENE_SCALE = 100;

export interface ArmatureState {
  v: 1;
  preset: string;
  root: { position: [number, number, number]; quaternion: [number, number, number, number] };
  /** Pose Euler per bone, degrees, XYZ on the bone's own frame; absent = rest. */
  pose: Record<string, [number, number, number]>;
  /** Per-part size (cross-section) and length; absent = 1. */
  proportions: Record<string, { size: number; length: number }>;
  /** IK handles held in place, and where: world position per chain id. */
  pins?: Record<string, [number, number, number]>;
  /** Where each chain's hinge aims, degrees around the limb; absent = 0. */
  aims?: Record<string, number>;
  /** Feet on the ground stand flat (the Reach section's box); absent = on. */
  plant?: boolean;
  /** The head's look-at target, a point in the world; absent = in front of the head as it faces. */
  look?: [number, number, number];
  /**
   * Each knee's and elbow's pole target, a point in the frame of the root bone (the pelvis), by chain
   * id; absent = out from the joint, 50 cm away. Read with polesFrame.
   */
  poles?: Record<string, [number, number, number]>;
  /**
   * Which frame `poles` is in: 'root', the root bone's, in every record written since 2026-12-19.
   * Absent = a record from before, whose targets are each in the frame of the bone the limb hangs
   * from (the parent of the chain's top link: the pelvis for a leg, the chest for an arm); restore
   * moves them onto the root at the same points in the world.
   */
  polesFrame?: 'root';
}

export interface Proportions {
  size: number;
  length: number;
}

const _q = new Quaternion();
const _q2 = new Quaternion();
const _v = new Vector3();
const _e = new Euler();
const _m = new Matrix3();
const _m2 = new Matrix3();
const _m3 = new Matrix3();
const RAD = Math.PI / 180;

/** The bones that stand on the ground: the name every rig here gives a foot. */
const FOOT = /^foot(\.[LR])?$/;
/**
 * How near its rest height an ankle must be for the foot to count as on
 * the ground, in metres: a centimetre and a half, so a foot put down by
 * hand lands, and one lifted by any visible amount is off.
 */
const GROUND_BAND = 0.015;
/**
 * How near its target a reach must bring its handle to be done, in
 * metres: a fifth of a millimetre on the figure. This and the other
 * lengths the solver compares against are in metres, times the figure's
 * scale where they are used (Armature.len).
 */
const REACHED = 0.0002;
/** How far inside its limits, in degrees, the aim leaves the limb's base joint. */
const AIM_MARGIN = 12;
/** A distance too small to steer by: a fiftieth of a millimetre. */
const TINY = 2e-5;
/** What a pass must gain to count as getting closer, and the solver's other hair's breadths. */
const HAIR = 2e-8;

/**
 * The head's look-at (owner request). How far the head may turn from the
 * chest's own facing, to either side and up or down, in degrees; past it
 * the head holds at the limit.
 */
export const LOOK_TURN_MAX = 80;
export const LOOK_TILT_MAX = 60;
/**
 * How the turn is shared down the chain, as the part of the head's turn
 * each bone has made in the world by the end: the head all of it, the neck
 * half, the chest this much and each torso bone below it less in step.
 * The head's own joint takes what the bones under it left.
 */
export const LOOK_NECK_SHARE = 0.5;
export const LOOK_TORSO_SHARE = 0.12;
/**
 * How far in front of the head its look-at target starts, in metres: half a metre (owner call), from
 * where the look starts (LOOK_FROM). A length in the scene, as POLE_DISTANCE is, the same on every
 * figure. It was one and a half of the head's bone, which on a mannequin is a stub of about 6 cm, so
 * the target sat 9 cm out, inside the head.
 */
const LOOK_DISTANCE = 0.5;
/** How far along its bone the head's look-at starts from: about eye height. */
const LOOK_FROM = 0.55;
/** How far from its joint a pole target starts by default, in metres (50 cm absolute). */
const POLE_DISTANCE = 0.5;

/**
 * A posable figure: the rig's bones as a three.js Bone tree, every block
 * part in one SkinnedMesh, and the pose and proportions on top.
 *
 * Two things about the build are deliberate. Each bone gets a leaf child,
 * its PART bone, and the part's vertices are skinned to that leaf rather
 * than to the bone itself: proportions are a scale on the part bone, and
 * a leaf's scale reaches no child, so a thicker thigh does not thicken the
 * shin and no rotated child ever shears. The child joints move with the
 * scaled part instead (see layout): out along the bone with its length,
 * and out across it with its size, so a wider chest carries the shoulders
 * out to its new surface and wider hips the hip joints.
 *
 * The other is that the pose is kept apart from the rest: a bone's
 * quaternion is rest * pose, and limits and mirroring work on the pose.
 * Mirroring reflects through the pelvis's own frame, so a turned figure
 * still mirrors across its own middle.
 */
export class Armature {
  readonly rig: RigDefinition;
  readonly mesh: SkinnedMesh;
  readonly skeleton: Skeleton;
  readonly root: Bone;
  readonly bones = new Map<string, Bone>();
  readonly partBones = new Map<string, Bone>();
  /** Each part's box in its bone's frame, for highlights and pickers. */
  readonly partGeometry = new Map<string, BufferGeometry>();
  /**
   * Mirror pose edits onto the other side (the Armature panel's box). Off
   * to begin with (owner call): a figure is posed a limb at a time far more
   * often than both at once.
   */
  symmetry = false;
  /**
   * Stand a foot flat whenever its sole is at the ground (the Reach
   * section's box): after a reach, a pin re-solve, a pose reset.
   */
  plantFeet = true;

  private readonly defs = new Map<string, BoneDef>();
  private readonly rest = new Map<string, { local: Quaternion; offset: Vector3; length: number }>();
  /** Each bone's rest frame in the world: its orientation and its head. */
  private readonly restWorld = new Map<string, { q: Quaternion; head: Vector3 }>();
  /** How far along its bone each chain's effector point sits, 0 head to 1 tail. */
  private readonly effectorAt = new Map<string, number>();
  /** The rig's feet, the bones planting stands on the ground. */
  private readonly feet: string[] = [];
  private readonly pose = new Map<string, Quaternion>();
  private readonly props = new Map<string, Proportions>();
  private readonly limits = new Map<string, JointLimits>();
  /**
   * Mirrored bones whose rest frame is its mirror's reflected and then
   * turned half a turn about the bone: a bone hinted along world Y or Z
   * (the clavicles) keeps its X on that axis on both sides, where the
   * reflection takes it to the other end. A mirrored pose is turned the
   * same half turn, or the copy lands twisted and clamps to its limits.
   */
  private readonly mirrorTwist = new Set<string>();
  /** Skeleton index of a part bone -> the bone it belongs to. */
  private readonly partOwner = new Map<number, string>();
  /** Each bone's children, by name. */
  private readonly kids = new Map<string, string[]>();
  /**
   * Children that branch off the side of their parent and run across it
   * rather than on along it or back down it: the clavicles across the
   * chest. Such a bone is part of its
   * parent's breadth, so it is scaled with the parent's proportions as well
   * as its own (see shape), and the shoulder at its end lands where the
   * scaled chest puts it. Each with its rest turn on its parent, as a matrix.
   */
  private readonly carried = new Map<string, Matrix3>();

  /** Metres to scene units for this figure (100: a scene unit is a centimetre). */
  readonly scale: number;

  /** The head's look-at chain, when the rig has a head to turn. */
  private readonly look: LookDef | undefined;
  /** The chain's poses as a look began, which each solve of it starts from. */
  private lookBase: Map<string, Quaternion> | null = null;
  /** The look-at target: a point in the world, kept with the pose. Null until first asked for. */
  private lookPoint: Vector3 | null = null;
  /** Whether the head, as it stands, faces the target (false past the limits). */
  private lookReached = true;
  /** The look's bones, bottom to top, each with its share of the turn. */
  private readonly lookChain: Array<{ name: string; share: number }> = [];
  /** The hinge, base and end bones of each pole chain, found once. */
  private readonly poleBones = new Map<string, { hinge: Bone; base: Bone; end: Bone }>();

  /** A length given in metres, in this figure's scene units. */
  private len(metres: number): number {
    return metres * this.scale;
  }

  constructor(rig: RigDefinition, material: Material, scale = SCENE_SCALE, imported?: ImportedFigure) {
    this.scale = scale;
    this.rig = rig;
    const look = rig.look ?? lookFor(rig.bones);
    const names = look ? [look.head, ...(look.neck ? [look.neck] : []), ...look.torso] : [];
    this.look = look && names.every((n) => rig.bones.some((b) => b.name === n)) ? look : undefined;
    if (this.look) {
      const n = this.look.torso.length;
      this.look.torso.forEach((name, i) => this.lookChain.push({ name, share: (LOOK_TORSO_SHARE * (i + 1)) / n }));
      if (this.look.neck) this.lookChain.push({ name: this.look.neck, share: LOOK_NECK_SHARE });
      this.lookChain.push({ name: this.look.head, share: 1 });
    }
    const worldQ = new Map<string, Quaternion>();
    const worldP = new Map<string, Vector3>();

    // 1. Bones with their rest frames. Local Y runs head to tail; local X
    // follows the hinted world axis on BOTH sides, so the left and right
    // frames are mirror images in Y and Z with X shared - the one layout
    // in which a single limit table can serve both sides (see limitsFor).
    // A bone hinted along Y or Z sits half a turn from that: mirrorTwist.
    for (const def of rig.bones) {
      this.defs.set(def.name, def);
      const head = new Vector3().fromArray(def.head).multiplyScalar(scale);
      const tail = new Vector3().fromArray(def.tail).multiplyScalar(scale);
      const y = tail.clone().sub(head);
      const length = y.length();
      y.normalize();
      const hint = def.hint === 'x' ? new Vector3(1, 0, 0) : def.hint === 'y' ? new Vector3(0, 1, 0) : new Vector3(0, 0, 1);
      const x = hint.clone().sub(y.clone().multiplyScalar(hint.dot(y)));
      if (x.lengthSq() < 1e-8) x.set(0, 0, 1).sub(y.clone().multiplyScalar(y.z));
      x.normalize();
      const z = new Vector3().crossVectors(x, y).normalize();
      const q = new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, z));
      worldQ.set(def.name, q);
      worldP.set(def.name, head);
      this.restWorld.set(def.name, { q: q.clone(), head: head.clone() });
      if (FOOT.test(def.name)) this.feet.push(def.name);
      const bone = new Bone();
      bone.name = def.name;
      this.bones.set(def.name, bone);
      const local = def.parent ? worldQ.get(def.parent)!.clone().invert().multiply(q) : q.clone();
      const offset = def.parent
        ? head.clone().sub(worldP.get(def.parent)!).applyQuaternion(worldQ.get(def.parent)!.clone().invert())
        : head.clone();
      this.rest.set(def.name, { local, offset, length });
      bone.position.copy(offset);
      bone.quaternion.copy(local);
      this.pose.set(def.name, new Quaternion());
      this.props.set(def.name, { size: 1, length: 1 });
      const part = new Bone();
      part.name = `${def.name}:part`;
      bone.add(part);
      this.partBones.set(def.name, part);
      if (def.parent) this.bones.get(def.parent)!.add(bone);
    }
    const rootDef = rig.bones.find((b) => !b.parent)!;
    this.root = this.bones.get(rootDef.name)!;
    for (const def of rig.bones) this.limits.set(def.name, this.limitsFor(def, worldQ));
    for (const def of rig.bones) {
      if (!def.parent) continue;
      const list = this.kids.get(def.parent) ?? [];
      list.push(def.name);
      this.kids.set(def.parent, list);
    }
    for (const def of rig.bones) {
      // A branch off the side of its parent (one of several children),
      // more than about 37 degrees off the parent's line either way: the
      // clavicles on every figure here, the mannequins' sloping down to
      // the shoulder - never a spine, a neck or a thigh, and never a foot,
      // which carries on from the end of its shin.
      if (!def.parent || (this.kids.get(def.parent)?.length ?? 0) < 2) continue;
      const rest = this.rest.get(def.name)!;
      const along = new Vector3(0, 1, 0).applyQuaternion(rest.local).y;
      if (Math.abs(along) < CARRIED_BELOW && rest.length > 0) {
        this.carried.set(def.name, new Matrix3().setFromMatrix4(new Matrix4().makeRotationFromQuaternion(rest.local)));
      }
    }
    for (const def of rig.bones) {
      const other = def.mirror ? worldQ.get(def.mirror) : undefined;
      if (!other) continue;
      const own = new Vector3(1, 0, 0).applyQuaternion(worldQ.get(def.name)!);
      const theirs = new Vector3(1, 0, 0).applyQuaternion(other);
      // The reflection of a frame across YZ keeps X's world x and negates
      // the rest: (x, y, z) -> (x, -y, -z) for the axis X.
      if (own.x * theirs.x - own.y * theirs.y - own.z * theirs.z < 0) this.mirrorTwist.add(def.name);
    }
    for (const c of rig.ik) {
      const at = c.effectorAt;
      if (typeof at === 'number' && Number.isFinite(at)) this.effectorAt.set(c.effector, Math.min(1, Math.max(0, at)));
    }
    this.restAims();

    // 2. The parts, one box each, in bind space (the rest pose), skinned to
    // their part bone. Built after the tree so rest world matrices exist.
    const skeletonBones: Bone[] = [];
    for (const def of rig.bones) skeletonBones.push(this.bones.get(def.name)!);
    for (const def of rig.bones) {
      this.partOwner.set(skeletonBones.length, def.name);
      skeletonBones.push(this.partBones.get(def.name)!);
    }
    this.root.updateMatrixWorld(true);

    // A figure read from a file brings its own geometry and its own
    // weights. Every weight moves from a bone to that bone's PART bone,
    // which is where proportions live; a part bone sits on its bone with
    // no transform of its own, so the bind pose is unchanged and a vertex
    // split between two bones stays split between their two parts.
    if (imported) {
      const partIndex = new Map<string, number>();
      for (const def of rig.bones) {
        partIndex.set(def.name, skeletonBones.indexOf(this.partBones.get(def.name)!));
      }
      const geometry = retargetGeometry(imported.geometry, scale, (i) => {
        const name = imported.boneOrder[i];
        return (name !== undefined ? partIndex.get(name) : undefined) ?? 0;
      });
      // The sculpt shaders of the page read a colour and the material values off every object.
      const count = geometry.getAttribute('position').count;
      if (!geometry.getAttribute('color')) geometry.setAttribute('color', new Float32BufferAttribute(new Array(count * 3).fill(1), 3));
      if (!geometry.getAttribute('materialsPBR')) {
        const pbr = new Float32Array(count * 3);
        for (let i = 0; i < pbr.length; i += 3) {
          pbr[i] = 0.3;
          pbr[i + 1] = 0;
          pbr[i + 2] = 1;
        }
        geometry.setAttribute('materialsPBR', new BufferAttribute(pbr, 3));
      }
      this.mesh = new SkinnedMesh(geometry, material);
      this.mesh.name = 'armature';
      this.mesh.frustumCulled = false;
      this.mesh.userData.locked = 0;
      this.mesh.add(this.root);
      this.skeleton = new Skeleton(skeletonBones);
      this.mesh.bind(this.skeleton);
      this.measureImportedParts();
      this.lookTarget(_pb);
      this.ensurePoles();
      return;
    }

    const positions: number[] = [];
    const normals: number[] = [];
    const indices: number[] = [];
    const skinIndex: number[] = [];
    const skinWeight: number[] = [];
    for (const def of rig.bones) {
      if (!def.part) continue;
      const restLen = this.rest.get(def.name)!.length;
      const len = (def.part.length ?? restLen / scale) * scale;
      const box = new BoxGeometry(def.part.width * scale, len, def.part.depth * scale);
      // Parts with their own length sit centred on the bone; the others
      // run from the joint to the tail so length scaling starts there.
      box.translate(0, def.part.length ? restLen / 2 : len / 2, 0);
      this.partGeometry.set(def.name, box);
      const world = this.partBones.get(def.name)!.matrixWorld;
      const partIndex = skeletonBones.indexOf(this.partBones.get(def.name)!);
      const base = positions.length / 3;
      const pos = box.getAttribute('position');
      const nrm = box.getAttribute('normal');
      const nm = new Matrix4().copy(world);
      for (let i = 0; i < pos.count; i++) {
        _v.fromBufferAttribute(pos, i).applyMatrix4(world);
        positions.push(_v.x, _v.y, _v.z);
        _v.fromBufferAttribute(nrm, i).transformDirection(nm);
        normals.push(_v.x, _v.y, _v.z);
        skinIndex.push(partIndex, 0, 0, 0);
        skinWeight.push(1, 0, 0, 0);
      }
      const idx = box.getIndex()!;
      for (let i = 0; i < idx.count; i++) indices.push(base + idx.getX(i));
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new Float32BufferAttribute(normals, 3));
    // The sculpt materials can read these; give them something sane.
    geometry.setAttribute('color', new Float32BufferAttribute(new Array(positions.length).fill(1), 3));
    const pbr = new Float32Array(positions.length);
    for (let i = 0; i < pbr.length; i += 3) {
      pbr[i] = 0.3;
      pbr[i + 1] = 0;
      pbr[i + 2] = 1;
    }
    geometry.setAttribute('materialsPBR', new BufferAttribute(pbr, 3));
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(skinIndex, 4));
    geometry.setAttribute('skinWeight', new Float32BufferAttribute(skinWeight, 4));
    geometry.setIndex(indices);

    this.mesh = new SkinnedMesh(geometry, material);
    this.mesh.name = 'armature';
    this.mesh.frustumCulled = false;
    this.mesh.userData.locked = 0;
    this.mesh.add(this.root);
    this.skeleton = new Skeleton(skeletonBones);
    this.mesh.bind(this.skeleton); // bind matrix = the identity, inverses from the rest pose
    this.lookTarget(_pb);
    this.ensurePoles();
  }

  /**
   * A figure from a file has no boxes to highlight, so each part's shape
   * is measured instead: the vertices that belong mostly to a bone, in
   * that bone's own frame. A part with nothing weighted to it gets
   * nothing, and simply does not light up.
   */
  private measureImportedParts(): void {
    const pos = this.mesh.geometry.getAttribute('position');
    const skin = this.mesh.geometry.getAttribute('skinIndex');
    const weight = this.mesh.geometry.getAttribute('skinWeight');
    if (!pos || !skin || !weight) return;
    const partOf = new Map<number, string>();
    for (const [index, name] of this.partOwner) partOf.set(index, name);
    const boxes = new Map<string, Box3>();
    const v = new Vector3();
    const local = new Matrix4();
    const inverse = new Map<string, Matrix4>();
    this.root.updateMatrixWorld(true);
    for (const [name, bone] of this.bones) inverse.set(name, bone.matrixWorld.clone().invert());
    for (let i = 0; i < pos.count; i++) {
      let best = -1;
      let bestW = 0;
      for (const axis of ['x', 'y', 'z', 'w'] as const) {
        const w = weight[`get${axis.toUpperCase() as 'X' | 'Y' | 'Z' | 'W'}`](i);
        if (w > bestW) {
          bestW = w;
          best = skin[`get${axis.toUpperCase() as 'X' | 'Y' | 'Z' | 'W'}`](i);
        }
      }
      const name = best >= 0 ? partOf.get(best) : undefined;
      if (!name) continue;
      local.copy(inverse.get(name)!);
      v.fromBufferAttribute(pos, i).applyMatrix4(local);
      const box = boxes.get(name) ?? new Box3().makeEmpty();
      box.expandByPoint(v);
      boxes.set(name, box);
    }
    for (const [name, box] of boxes) {
      if (box.isEmpty()) continue;
      const size = box.getSize(new Vector3());
      const centre = box.getCenter(new Vector3());
      const g = new BoxGeometry(Math.max(size.x, this.len(TINY)), Math.max(size.y, this.len(TINY)), Math.max(size.z, this.len(TINY)));
      g.translate(centre.x, centre.y, centre.z);
      this.partGeometry.set(name, g);
    }
  }

  /**
   * The limits for a bone. The right side's ranges come from the left's
   * by reflection: an axis the mirror maps onto itself turns the other
   * way, so its range flips; an axis the mirror negates keeps its sign.
   */
  private limitsFor(def: BoneDef, worldQ: Map<string, Quaternion>): JointLimits {
    if (!def.mirror || !def.name.endsWith('.R')) return def.limits;
    const left = this.defs.get(def.mirror);
    if (!left) return def.limits;
    const qL = worldQ.get(left.name)!;
    const qR = worldQ.get(def.name)!;
    const flip = (axis: Vector3): boolean => {
      const aL = axis.clone().applyQuaternion(qL);
      aL.x = -aL.x; // reflected across the sagittal plane
      const aR = axis.clone().applyQuaternion(qR);
      return aL.dot(aR) > 0; // maps onto itself: the angle turns the other way
    };
    const range = (r: [number, number], f: boolean): [number, number] => (f ? [-r[1], -r[0]] : r);
    return {
      x: range(left.limits.x, flip(new Vector3(1, 0, 0))),
      y: range(left.limits.y, flip(new Vector3(0, 1, 0))),
      z: range(left.limits.z, flip(new Vector3(0, 0, 1))),
    };
  }

  def(name: string): BoneDef | undefined {
    return this.defs.get(name);
  }

  limitsOf(name: string): JointLimits {
    return this.limits.get(name) ?? { x: [0, 0], y: [0, 0], z: [0, 0] };
  }

  /** Bone names in rig order. */
  boneNames(): string[] {
    return this.rig.bones.map((b) => b.name);
  }

  // --- pose -----------------------------------------------------------------

  /** The pose rotation (on top of the rest) as XYZ Euler degrees. */
  getPoseEuler(name: string): [number, number, number] {
    const q = this.pose.get(name);
    if (!q) return [0, 0, 0];
    _e.setFromQuaternion(q, 'XYZ');
    return [_e.x / RAD, _e.y / RAD, _e.z / RAD];
  }

  /**
   * Set a bone's pose from Euler degrees, clamped to its limits, and
   * mirror it onto the other side when symmetry is on. Returns the angles
   * that were actually applied.
   */
  setPoseEuler(name: string, x: number, y: number, z: number, mirror = this.symmetry): [number, number, number] {
    const l = this.limitsOf(name);
    const cx = clamp(x, l.x);
    const cy = clamp(y, l.y);
    const cz = clamp(z, l.z);
    const q = this.pose.get(name);
    const bone = this.bones.get(name);
    const rest = this.rest.get(name);
    if (!q || !bone || !rest) return [0, 0, 0];
    q.setFromEuler(_e.set(cx * RAD, cy * RAD, cz * RAD, 'XYZ'));
    bone.quaternion.copy(rest.local).multiply(q);
    if (mirror) this.mirrorPoseFrom(name);
    return [cx, cy, cz];
  }

  /**
   * After a gizmo drag wrote straight into the bone's quaternion: take the
   * pose back out, clamp it, and put it back (plus the mirror). Returns
   * true when the limits bit.
   */
  clampPose(name: string, mirror = this.symmetry): boolean {
    const bone = this.bones.get(name);
    const rest = this.rest.get(name);
    if (!bone || !rest) return false;
    _q.copy(rest.local).invert().multiply(bone.quaternion);
    _e.setFromQuaternion(_q, 'XYZ');
    const want: [number, number, number] = [_e.x / RAD, _e.y / RAD, _e.z / RAD];
    const got = this.setPoseEuler(name, want[0], want[1], want[2], mirror);
    return got.some((v, i) => Math.abs(v - want[i]) > 1e-6);
  }

  /** Copy a bone's pose, reflected, onto its mirror bone. */
  mirrorPoseFrom(name: string): void {
    const def = this.defs.get(name);
    if (!def?.mirror) return;
    const from = this.bones.get(name)!;
    const to = this.bones.get(def.mirror)!;
    const restTo = this.rest.get(def.mirror)!;
    // World orientations relative to the pelvis, reflected across its YZ.
    this.root.updateMatrixWorld(true);
    const rootQ = new Quaternion();
    this.root.getWorldQuaternion(rootQ);
    const rootInv = rootQ.clone().invert();
    from.getWorldQuaternion(_q);
    _q.premultiply(rootInv); // in the pelvis frame
    _q.set(_q.x, -_q.y, -_q.z, _q.w); // the reflection of a rotation across YZ
    // Into the other side's own frame convention (see mirrorTwist): half a
    // turn about the bone's length.
    if (this.mirrorTwist.has(def.mirror)) _q.multiply(_q2.set(0, 1, 0, 0));
    _q.premultiply(rootQ); // back to the world
    // pose = restLocal^-1 * parentWorld^-1 * mirroredWorld
    const parent = to.parent as Bone | null;
    if (parent) {
      parent.getWorldQuaternion(_q2);
      _q.premultiply(_q2.invert());
    }
    _q.premultiply(_q2.copy(restTo.local).invert());
    _e.setFromQuaternion(_q, 'XYZ');
    this.setPoseEuler(def.mirror, _e.x / RAD, _e.y / RAD, _e.z / RAD, false);
  }

  /**
   * Every joint back to the rest pose (the root stays where it is). The
   * feet on the ground stand flat, and every pin moves to where its handle
   * now is: a pin left behind would pull the figure straight back into the
   * pose it came from on the next move of the pelvis.
   */
  resetPose(): void {
    this.clearPose();
    this.restAims();
    if (this.plantFeet) this.plantGrounded();
    for (const id of [...this.pins.keys()]) this.setPinned(id, true);
    // The targets back out from their joints, and the head's in front of it.
    this.poles.clear();
    this.ensurePoles();
    this.placeLook();
  }

  /** The look-at target in front of the head, out along where it faces. */
  placeLook(): void {
    this.lookPoint = null;
    this.lookTarget(_pb);
    this.lookReached = true;
  }

  /** Every joint's pose back to rest, and nothing else. */
  private clearPose(): void {
    for (const name of this.pose.keys()) this.setPoseEuler(name, 0, 0, 0, false);
  }

  /**
   * The left side's pose onto the right, or the other way round, and the
   * copied limbs' aims with it, read from where their knees and elbows now
   * point: left at their old values, the next solve would turn the copied
   * limbs back.
   */
  mirrorPose(from: 'L' | 'R'): void {
    for (const def of this.rig.bones) {
      if (def.mirror && def.name.endsWith(`.${from}`)) this.mirrorPoseFrom(def.name);
    }
    const to = from === 'L' ? '.R' : '.L';
    for (const c of this.rig.ik) {
      if (!c.effector.endsWith(to)) continue;
      this.readAim(c);
      // The copied limb's target is the reflection of its mirror's.
      const src = c.mirror ? this.chain(c.mirror) : undefined;
      if (src && this.poleWorld(src, _gt)) this.setPoleWorld(c, this.reflect(_gt));
    }
    this.mirrorLook();
    this.holdLook();
  }

  // --- proportions ------------------------------------------------------------

  getProportions(name: string): Proportions {
    return { ...(this.props.get(name) ?? { size: 1, length: 1 }) };
  }

  /**
   * Where the figure stands, as the root's offset from its own rest: the
   * one thing that carries over when the figure changes. Copying the root's
   * raw transform instead would hand a mannequin the blocks' pelvis frame,
   * and the two figures' pelvis bones need not rest the same way.
   */
  placement(): { position: Vector3; quaternion: Quaternion } {
    const rest = this.rest.get(this.root.name)!;
    return {
      quaternion: this.root.quaternion.clone().multiply(rest.local.clone().invert()),
      position: this.root.position.clone().sub(rest.offset),
    };
  }

  setPlacement(p: { position: Vector3; quaternion: Quaternion }): void {
    const rest = this.rest.get(this.root.name)!;
    this.root.quaternion.copy(p.quaternion).multiply(rest.local);
    this.root.position.copy(rest.offset).add(p.position);
  }

  /**
   * Size scales the part's cross-section, length the part along its bone,
   * and the joints on it move with it (layout). Mirrored to the other side
   * when symmetry is on.
   */
  setProportions(name: string, p: Partial<Proportions>, mirror = this.symmetry): void {
    const cur = this.props.get(name);
    const def = this.defs.get(name);
    if (!cur || !def) return;
    const { size, length } = PROPORTION_LIMITS;
    if (typeof p.size === 'number' && Number.isFinite(p.size)) cur.size = Math.min(size.max, Math.max(size.min, p.size));
    if (typeof p.length === 'number' && Number.isFinite(p.length)) cur.length = Math.min(length.max, Math.max(length.min, p.length));
    this.layout(name);
    for (const kid of this.kids.get(name) ?? []) if (this.carried.has(kid)) this.layout(kid);
    if (mirror && def.mirror) this.setProportions(def.mirror, { ...cur }, false);
  }

  /**
   * A part's scale as a matrix in its bone's frame: its size across and
   * its length along, and for a bone carried across its parent (the
   * clavicles) the parent's scale as well, turned into this bone's frame.
   */
  private shape(name: string, out: Matrix3): Matrix3 {
    const p = this.props.get(name) ?? { size: 1, length: 1 };
    out.set(p.size, 0, 0, 0, p.length, 0, 0, 0, p.size);
    const turn = this.carried.get(name);
    const parent = this.defs.get(name)?.parent;
    const q = parent ? this.props.get(parent) : undefined;
    if (turn && q) {
      // turn^-1 * parentScale * turn, then this part's own scale.
      _m2.set(q.size, 0, 0, 0, q.length, 0, 0, 0, q.size);
      _m2.premultiply(_m.copy(turn).transpose()).multiply(turn);
      out.premultiply(_m2);
    }
    return out;
  }

  /**
   * Put a bone's part and the joints on it where its proportions say: the
   * part bone scaled (it is a leaf, so nothing below inherits it), and each
   * child's joint at its rest place on this bone scaled the same way, so a
   * joint on the part's surface stays on the surface. The part is scaled
   * about its own joint, and so is every child's place: the two agree.
   */
  private layout(name: string): void {
    const m = this.shape(name, new Matrix3());
    const e = m.elements;
    this.partBones.get(name)?.scale.set(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[3], e[4], e[5]), Math.hypot(e[6], e[7], e[8]));
    for (const kid of this.kids.get(name) ?? []) {
      const rest = this.rest.get(kid)!;
      this.bones.get(kid)!.position.copy(rest.offset).applyMatrix3(m);
    }
  }

  /** How much longer than at rest a bone now is, its parent's scale included (shape). */
  private stretch(name: string): number {
    const e = this.shape(name, _m3).elements;
    return Math.hypot(e[3], e[4], e[5]);
  }

  // --- inverse kinematics ------------------------------------------------------------

  /**
   * Handles held in place: chain id -> world position. A pinned hand or
   * foot stays where it is while the pelvis moves, which is what makes a
   * figure lean, crouch or reach without its feet sliding.
   */
  private readonly pins = new Map<string, Vector3>();

  /** Where each chain's knee or elbow points, degrees around the limb. */
  private readonly aims = new Map<string, number>();
  /**
   * Each pole target, placed by the person: a point held in the frame of the root bone, so it goes
   * with the figure as it is moved and turned, and keeps its place when the bone the limb hangs from
   * (the chest, for an arm) turns. Set this to false to hold them in the world instead (one line).
   */
  private readonly poles = new Map<string, Vector3>();
  private static readonly POLES_IN_BODY_FRAME = true;

  chains(): IKChainDef[] {
    return this.rig.ik;
  }

  /** Which chain a bone bends for, if any (its hinge, or a link of it). */
  chainOfHinge(bone: string): IKChainDef | undefined {
    return this.rig.ik.find(
      (c) => c.poleRef && c.links.some((n) => n === bone && this.defs.get(n)?.kind === 'hinge'),
    );
  }

  /**
   * Where a chain's knee or elbow is asked to point: the angle round the limb that its pole target
   * stands at now (the target is held on the root bone, the limb moves under it), or, with the target
   * on the limb's line, the last angle that was good.
   */
  getAim(id: string): number {
    const c = this.chain(id);
    const p = c ? this.poleOf(c) : null;
    if (c && p && this.poleWorld(c, _gt)) {
      const a = this.angleAround(c, p, _gt);
      if (a !== null) return wrap180(a);
    }
    return this.aims.get(id) ?? 0;
  }

  /**
   * Take the aim of every chain a joint belongs to from where its knee or
   * elbow now points: for a joint turned by hand (and its mirror, when
   * symmetry turned that too), so the next solve keeps the limb where the
   * hand put it. Left alone, the aim swung it straight back on the first
   * move of the pelvis - a snap.
   */
  followAims(bone: string, mirror = this.symmetry): void {
    const other = mirror ? this.defs.get(bone)?.mirror : null;
    for (const c of this.rig.ik) {
      if (c.links.includes(bone) || (other && c.links.includes(other))) {
        this.readAim(c);
        this.carryPole(c.id);
      }
    }
  }

  /** A chain's aim, from where its knee or elbow points now; a straight limb keeps the one it had. */
  private readAim(c: IKChainDef): void {
    const knee = this.hingeWorld(c.id, new Vector3());
    const a = knee ? this.aimFromPoint(c.id, knee) : null;
    if (a !== null) this.aims.set(c.id, wrap180(a));
  }

  /**
   * Every aim back to where its hinge points at rest. A rig's knees rest
   * turned in or out of straight forward and its elbows off straight back -
   * by twelve to thirty-seven degrees on the figures here - and an aim of
   * zero swung a fresh or reset limb round by that much on its first solve.
   */
  private restAims(): void {
    this.aims.clear();
    for (const c of this.rig.ik) {
      const hingeIndex = c.links.findIndex((n) => this.defs.get(n)?.kind === 'hinge');
      const base = hingeIndex >= 0 ? this.restWorld.get(c.links[hingeIndex + 1] ?? '') : undefined;
      const hinge = hingeIndex >= 0 ? this.restWorld.get(c.links[hingeIndex]) : undefined;
      const end = this.restWorld.get(c.effector);
      if (!c.poleRef || !base || !hinge || !end) continue;
      const a = this.aroundLimb(c, base.head, end.head, hinge.head, new Quaternion());
      if (a) this.aims.set(c.id, wrap180(a));
    }
  }

  /**
   * Aim a chain's hinge: the knee or elbow swings around the line from the
   * shoulder (or hip) to the hand (or foot), which leaves the hand where it
   * is and turns the limb's bend plane. Mirrored to the other side with
   * its sign flipped, since the reference direction is shared.
   */
  setAim(id: string, degrees: number, mirror = this.symmetry): void {
    const c = this.chain(id);
    if (!c?.poleRef) return;
    this.aims.set(id, wrap180(degrees));
    this.turnPoleTo(id, degrees);
    if (mirror && c.mirror) {
      this.aims.set(c.mirror, wrap180(-degrees));
      this.turnPoleTo(c.mirror, -degrees);
    }
  }

  chain(id: string): IKChainDef | undefined {
    return this.rig.ik.find((c) => c.id === id);
  }

  isPinned(id: string): boolean {
    return this.pins.has(id);
  }

  /** Pin a handle where it stands now, or let it go. */
  setPinned(id: string, on: boolean): void {
    if (!on) {
      this.pins.delete(id);
      return;
    }
    const c = this.chain(id);
    if (!c) return;
    this.pins.set(id, this.effectorWorld(c.effector, new Vector3()));
  }

  /**
   * Pin both feet where they stand, which is how a new figure starts
   * (owner call): the pelvis can move from the first drag without taking
   * the feet off the ground.
   */
  pinFeet(): void {
    for (const c of this.rig.ik) if (FOOT.test(c.effector)) this.setPinned(c.id, true);
  }

  /**
   * The feet planting holds flat on the ground as the figure stands now:
   * none with it off, else each whose ankle is at the ground (the height it
   * rests at, within GROUND_BAND).
   */
  plantedFeet(): string[] {
    if (!this.plantFeet) return [];
    const ankle = new Vector3();
    return this.feet.filter((foot) => !!this.jointWorld(foot, ankle) && this.onGround(foot, ankle.y));
  }

  /** Whether a bone is one of the feet planting stands on the ground. */
  isFoot(bone: string): boolean {
    return this.feet.includes(bone);
  }

  /**
   * Aim a chain's hinge AND keep the limb's end where it is: the aim turns
   * the bend plane, the re-solve puts the hand or foot back on the mark it
   * held before the turn (its pin, if it has one). Without the second step
   * a joint limit met during the turn would drag the end along with it.
   */
  aimChain(id: string, degrees: number, mirror = this.symmetry): void {
    const c = this.chain(id);
    if (!c?.poleRef) return;
    const holds: Array<{ id: string; at: Vector3 }> = [];
    const hold = (chainId: string): void => {
      const ch = this.chain(chainId);
      if (!ch) return;
      holds.push({ id: chainId, at: this.pins.get(chainId)?.clone() ?? this.effectorWorld(ch.effector, new Vector3()) });
    };
    hold(id);
    if (mirror && c.mirror) hold(c.mirror);
    this.setAim(id, degrees, mirror);
    for (const h of holds) this.reach(h.id, h.at, 10, false);
  }

  /** Where a chain's hinge joint sits in the world (its aim handle's place). */
  hingeWorld(chainId: string, out: Vector3): Vector3 | null {
    const c = this.chain(chainId);
    const hinge = c?.links.find((n) => this.defs.get(n)?.kind === 'hinge');
    const bone = hinge ? this.bones.get(hinge) : undefined;
    if (!c?.poleRef || !bone) return null;
    this.mesh.updateMatrixWorld(true);
    return out.setFromMatrixPosition(bone.matrixWorld);
  }

  /**
   * The aim angle a world point asks for: where that point sits around the
   * limb's own line, from its base joint to the joint at its end (the hip
   * to the ankle, the shoulder to the wrist). This is what a drag on the
   * knee or elbow handle means, and how the solver reads a hinge.
   */
  aimFromPoint(chainId: string, point: Vector3): number | null {
    const c = this.chain(chainId);
    const p = c ? this.poleOf(c) : null;
    if (!c || !p) return null;
    this.root.updateMatrixWorld(true);
    return this.angleAround(c, p, point);
  }

  /** aroundLimb for a chain's own joints as they stand (matrices already current), with nothing allocated. */
  private angleAround(c: IKChainDef, p: { hinge: Bone; base: Bone; end: Bone }, point: Vector3): number | null {
    const from = _ga.setFromMatrixPosition(p.base.matrixWorld);
    const axis = _gc.setFromMatrixPosition(p.end.matrixWorld).sub(from);
    if (axis.lengthSq() < this.len(TINY / 10) ** 2) return null;
    axis.normalize();
    const frame = this.limbFrame(c, _gq);
    const ref = _gd.fromArray(c.poleRef!).applyQuaternion(frame);
    const zero = _ge.copy(ref).addScaledVector(axis, -ref.dot(axis));
    if (zero.lengthSq() < 1e-6) {
      const up = _gf.set(0, 1, 0).applyQuaternion(frame);
      zero.copy(up).addScaledVector(axis, -up.dot(axis));
    }
    if (zero.lengthSq() < 1e-6) return null;
    zero.normalize();
    const want = _gh.subVectors(point, from);
    want.addScaledVector(axis, -want.dot(axis));
    if (want.lengthSq() < this.len(TINY) ** 2) return null;
    want.normalize();
    const side = _gi.crossVectors(zero, want).dot(axis);
    return (Math.atan2(side, zero.dot(want)) * 180) / Math.PI;
  }

  /**
   * A point's angle around the line from `from` to `to`, in degrees from the
   * rig's reference direction squared up to that line; null where the line
   * is too short or the point sits on it.
   *
   * The reference turns with the bone the limb hangs from, the pelvis for
   * a leg and the chest for an arm: "forward" is the figure's forward. Read
   * as a fixed world direction, a figure turned by its pelvis had every
   * knee swung back to face the old way on the next solve.
   */
  private aroundLimb(
    c: IKChainDef,
    from: Vector3,
    to: Vector3,
    point: Vector3,
    frame = this.limbFrame(c, new Quaternion()),
  ): number | null {
    if (!c.poleRef) return null;
    const axis = new Vector3().subVectors(to, from);
    if (axis.lengthSq() < this.len(TINY / 10) ** 2) return null;
    axis.normalize();
    // Zero aim is the rig's reference direction, squared up to the limb.
    const ref = new Vector3().fromArray(c.poleRef).applyQuaternion(frame);
    const zero = ref.clone().sub(axis.clone().multiplyScalar(ref.dot(axis)));
    if (zero.lengthSq() < 1e-6) {
      const up = new Vector3(0, 1, 0).applyQuaternion(frame);
      zero.copy(up).sub(axis.clone().multiplyScalar(up.dot(axis)));
    }
    if (zero.lengthSq() < 1e-6) return null;
    zero.normalize();
    const want = new Vector3().subVectors(point, from);
    want.sub(axis.clone().multiplyScalar(want.dot(axis)));
    if (want.lengthSq() < this.len(TINY) ** 2) return null;
    want.normalize();
    const side = new Vector3().crossVectors(zero, want).dot(axis);
    return (Math.atan2(side, zero.dot(want)) * 180) / Math.PI;
  }

  /**
   * How far the bone a chain hangs from - the parent of its last link - has
   * turned from its rest, in the world. The chain's own links are no use
   * for this: the solve turns them.
   */
  private limbFrame(c: IKChainDef, out: Quaternion): Quaternion {
    const top = this.bones.get(c.links[c.links.length - 1]);
    const anchor = top?.parent;
    const rest = anchor ? this.restWorld.get(anchor.name) : undefined;
    if (!anchor || !rest || this.bones.get(anchor.name) !== anchor) return out.identity();
    return anchor.getWorldQuaternion(out).multiply(_q2.copy(rest.q).invert());
  }

  // --- pole targets ---------------------------------------------------------

  private poleOf(c: IKChainDef): { hinge: Bone; base: Bone; end: Bone } | null {
    const held = this.poleBones.get(c.id);
    if (held) return held;
    const hingeIndex = c.links.findIndex((n) => this.defs.get(n)?.kind === 'hinge');
    const hinge = hingeIndex >= 0 ? this.bones.get(c.links[hingeIndex]) : undefined;
    const base = hingeIndex >= 0 ? this.bones.get(c.links[hingeIndex + 1] ?? '') : undefined;
    const end = this.bones.get(c.effector);
    if (!c.poleRef || !hinge || !base || !end) return null;
    const found = { hinge, base, end };
    this.poleBones.set(c.id, found);
    return found;
  }

  /**
   * Where a chain's pole target goes when none was placed: out from the knee or
   * elbow, along the way it points (off the line from the hip to the ankle,
   * or the shoulder to the wrist), 50 cm away (POLE_DISTANCE). A limb straight
   * to the millimetre has no bend to read, and the direction is then the aim's
   * own. Dragging the target is aiming the limb: aimFromPoint reads the angle
   * round the limb that a point asks for.
   */
  private poleDefault(chainId: string, out: Vector3): Vector3 | null {
    const c = this.chain(chainId);
    const p = c ? this.poleOf(c) : null;
    if (!c || !p) return null;
    this.mesh.updateMatrixWorld(true);
    const from = _pa.setFromMatrixPosition(p.base.matrixWorld);
    const joint = _pb.setFromMatrixPosition(p.hinge.matrixWorld);
    const axis = _pc.setFromMatrixPosition(p.end.matrixWorld).sub(from);
    if (axis.lengthSq() < this.len(TINY) ** 2) return null;
    axis.normalize();
    const off = _pd.subVectors(joint, from);
    off.addScaledVector(axis, -off.dot(axis));
    if (off.lengthSq() < this.len(0.002) ** 2) {
      // Straight: the way the aim says, from the rig's reference direction.
      const ref = _pe.fromArray(c.poleRef!).applyQuaternion(this.limbFrame(c, _lq));
      ref.addScaledVector(axis, -ref.dot(axis));
      if (ref.lengthSq() < 1e-6) ref.set(0, 1, 0).addScaledVector(axis, -axis.y);
      ref.normalize();
      const a = ((this.aims.get(c.id) ?? 0) * Math.PI) / 180;
      off.copy(ref).multiplyScalar(Math.cos(a)).addScaledVector(_pf.crossVectors(axis, ref), Math.sin(a));
    } else {
      off.normalize();
    }
    return out.copy(joint).addScaledVector(off, this.len(POLE_DISTANCE));
  }

  /**
   * The bone a chain's limb hangs from: the parent of its top link (the pelvis for a leg, the chest
   * for an arm). Pole targets were held in its frame until 2026-12-19; restore reads a record from
   * then through it.
   */
  private poleAnchor(c: IKChainDef): Bone | null {
    const top = this.bones.get(c.links[c.links.length - 1]);
    return (top?.parent as Bone | null) ?? null;
  }

  /**
   * A chain's pole target in the world, from where it is held on the root bone; null with none yet.
   * A chain whose limb hangs from no bone has no target.
   */
  private poleWorld(c: IKChainDef, out: Vector3): Vector3 | null {
    const local = this.poles.get(c.id);
    if (!local || !this.poleAnchor(c)) return null;
    return out.copy(local).applyMatrix4(Armature.POLES_IN_BODY_FRAME ? this.root.matrixWorld : _identity);
  }

  /** Hold a world point as a chain's pole target, in the root bone's frame. */
  private setPoleWorld(c: IKChainDef, point: Vector3): void {
    if (!this.poleAnchor(c)) return;
    const local = this.poles.get(c.id) ?? new Vector3();
    local.copy(point);
    if (Armature.POLES_IN_BODY_FRAME) local.applyMatrix4(_pm.copy(this.root.matrixWorld).invert());
    this.poles.set(c.id, local);
  }

  /** Every chain without a pole target gets the one drawn today: out from its joint. */
  private ensurePoles(): void {
    this.mesh.updateMatrixWorld(true);
    for (const c of this.rig.ik) {
      if (!c.poleRef || this.poles.has(c.id) || !this.poleOf(c)) continue;
      if (this.poleDefault(c.id, _gt)) this.setPoleWorld(c, _gt);
    }
  }

  /**
   * Where a chain's pole target sits in the world: a point the person placed, held on the root bone,
   * so it goes with the hips, keeps its place while the chest turns, and stays where it is on the
   * root while a hand or foot is moved. The knee or elbow points toward it (getAim).
   */
  poleTarget(chainId: string, out: Vector3): Vector3 | null {
    const c = this.chain(chainId);
    if (!c || !this.poleOf(c)) return null;
    this.mesh.updateMatrixWorld(true);
    if (!this.poles.has(c.id) && this.poleDefault(c.id, _gt)) this.setPoleWorld(c, _gt);
    return this.poleWorld(c, out);
  }

  /** How far a limb's joint stands off the line from its base to its end, in scene units. */
  private jointOffset(p: { hinge: Bone; base: Bone; end: Bone }): number {
    const from = _gj.setFromMatrixPosition(p.base.matrixWorld);
    const axis = _gk.setFromMatrixPosition(p.end.matrixWorld).sub(from);
    if (axis.lengthSq() < 1e-12) return 0;
    axis.normalize();
    const off = _gl.setFromMatrixPosition(p.hinge.matrixWorld).sub(from);
    return off.addScaledVector(axis, -off.dot(axis)).length();
  }

  /**
   * Whether the knee or elbow points where its target asks: false while a joint at the end of its
   * limits cannot bend that way. A limb straight to a few millimetres has no direction to compare.
   */
  poleInRange(chainId: string): boolean {
    const c = this.chain(chainId);
    const p = c ? this.poleOf(c) : null;
    if (!c || !p || !this.poleWorld(c, _gt)) return true;
    if (this.jointOffset(p) < this.len(0.004)) return true;
    const knee = _gm.setFromMatrixPosition(p.hinge.matrixWorld);
    const now = this.angleAround(c, p, knee);
    const want = this.angleAround(c, p, _gt);
    if (now === null || want === null) return true;
    return Math.abs(wrap180(now - want)) < 4;
  }

  /**
   * Put a chain's pole target at a world point, which is what a drag of it does: the knee or elbow
   * turns toward it with the hand or foot where it was, and the mirrored limb's target goes to the
   * reflection when the other side follows. A point on the limb's line (within a centimetre) has no
   * direction: it is refused, and the target stays where it was. Returns whether it was taken.
   */
  placePole(id: string, point: Vector3, mirror = this.symmetry): boolean {
    const c = this.chain(id);
    const p = c ? this.poleOf(c) : null;
    if (!c || !p) return false;
    this.root.updateMatrixWorld(true);
    const from = _gj.setFromMatrixPosition(p.base.matrixWorld);
    const axis = _gk.setFromMatrixPosition(p.end.matrixWorld).sub(from);
    if (axis.lengthSq() < 1e-12) return false;
    axis.normalize();
    const off = _gl.subVectors(point, from);
    if (off.addScaledVector(axis, -off.dot(axis)).length() < this.len(0.01)) return false;
    const holds: Array<{ id: string; at: Vector3 }> = [];
    const hold = (chainId: string): void => {
      const ch = this.chain(chainId);
      if (!ch) return;
      holds.push({ id: chainId, at: this.pins.get(chainId)?.clone() ?? this.effectorWorld(ch.effector, new Vector3()) });
    };
    hold(id);
    this.setPoleWorld(c, point);
    const a = this.angleAround(c, p, point);
    if (a !== null) this.aims.set(id, wrap180(a));
    const other = mirror && c.mirror ? this.chain(c.mirror) : undefined;
    if (other && this.poleOf(other)) {
      hold(other.id);
      this.setPoleWorld(other, this.reflect(point.clone()));
      const b = this.angleAround(other, this.poleOf(other)!, this.poleWorld(other, _gt)!);
      if (b !== null) this.aims.set(other.id, wrap180(b));
    }
    for (const h of holds) this.reach(h.id, h.at, 10, false);
    return true;
  }

  /** A world point reflected across the pelvis's middle, as Mirror pose reflects the limbs; changed in place. */
  private reflect(point: Vector3): Vector3 {
    this.root.updateMatrixWorld(true);
    const n = _gn.set(1, 0, 0).applyQuaternion(this.root.getWorldQuaternion(_gq));
    const o = _go.setFromMatrixPosition(this.root.matrixWorld);
    return point.addScaledVector(n, -2 * _gp.subVectors(point, o).dot(n));
  }

  /**
   * After a joint of the limb was turned by hand: the target goes out from the joint along the way it
   * now points, at the distance it had. A limb straight to two millimetres has no way it points, and
   * the target stays.
   */
  private carryPole(chainId: string): void {
    const c = this.chain(chainId);
    const p = c ? this.poleOf(c) : null;
    if (!c || !p) return;
    this.root.updateMatrixWorld(true);
    const joint = _gq2v.setFromMatrixPosition(p.hinge.matrixWorld);
    const from = _gj.setFromMatrixPosition(p.base.matrixWorld);
    const axis = _gk.setFromMatrixPosition(p.end.matrixWorld).sub(from);
    if (axis.lengthSq() < 1e-12) return;
    axis.normalize();
    const off = _gl.copy(joint).sub(from);
    off.addScaledVector(axis, -off.dot(axis));
    if (off.lengthSq() < this.len(0.002) ** 2) return;
    off.normalize();
    const had = this.poleWorld(c, _gt) ? _gt.distanceTo(joint) : 0;
    const dist = had > this.len(TINY) ? had : this.len(POLE_DISTANCE);
    this.setPoleWorld(c, _gt.copy(joint).addScaledVector(off, dist));
  }

  /** Turn a chain's pole target about the limb's line to the angle `degrees`, keeping its distance. */
  private turnPoleTo(chainId: string, degrees: number): void {
    const c = this.chain(chainId);
    const p = c ? this.poleOf(c) : null;
    if (!c || !p) return;
    this.root.updateMatrixWorld(true);
    if (!this.poles.has(c.id) && this.poleDefault(c.id, _gt)) this.setPoleWorld(c, _gt);
    if (!this.poleWorld(c, _gt)) return;
    let now = this.angleAround(c, p, _gt);
    if (now === null) {
      if (!this.poleDefault(c.id, _gt)) return;
      this.setPoleWorld(c, _gt);
      now = this.angleAround(c, p, _gt);
      if (now === null) return;
    }
    const from = _gj.setFromMatrixPosition(p.base.matrixWorld);
    const axis = _gk.setFromMatrixPosition(p.end.matrixWorld).sub(from).normalize();
    _gt.sub(from).applyQuaternion(_gq.setFromAxisAngle(axis, (wrap180(degrees - now) * Math.PI) / 180)).add(from);
    this.setPoleWorld(c, _gt);
  }

  // --- the head's look-at ---------------------------------------------------

  /** Whether the figure has a head to look with. */
  hasLook(): boolean {
    return !!this.look;
  }

  /** The bone the look-at turns fully: the head. */
  lookBone(): string | null {
    return this.look?.head ?? null;
  }

  /** The bones a look-at turns, bottom to top, with the share of the turn each has made by the end. */
  lookShares(): Array<{ bone: string; share: number }> {
    return this.lookChain.map((l) => ({ bone: l.name, share: l.share }));
  }

  /** Where a look starts from: about the head's eye height, in the world. */
  lookFromWorld(out: Vector3): Vector3 | null {
    return this.look ? this.effectorWorld(this.look.head, out, LOOK_FROM) : null;
  }

  /**
   * Where the head faces, as a unit vector in the world: the figure's
   * forward, turned by as much as the head is turned from its rest.
   */
  lookForward(out: Vector3): Vector3 | null {
    const bone = this.look ? this.bones.get(this.look.head) : undefined;
    const rest = this.look ? this.restWorld.get(this.look.head) : undefined;
    if (!bone || !rest) return null;
    this.mesh.updateMatrixWorld(true);
    bone.getWorldQuaternion(_lq).multiply(_lq2.copy(rest.q).invert());
    return out.set(0, 0, 1).applyQuaternion(_lq);
  }

  /** How far the look-at target starts from the head: half a metre, whatever the figure's size and proportions. */
  lookDistance(): number {
    return this.look ? this.len(LOOK_DISTANCE) : 0;
  }

  /** Where a new look-at target goes: out from the head along where it faces. */
  private defaultLook(out: Vector3): Vector3 {
    if (!this.lookFromWorld(out)) return out;
    const f = this.lookForward(_pa);
    return f ? out.addScaledVector(f, this.lookDistance()) : out;
  }

  /**
   * The look-at target: a point in the world, kept with the pose. One that
   * was never set (a record from before it was kept) is where it was drawn
   * then, in front of the head as it faces.
   */
  lookTarget(out: Vector3): Vector3 | null {
    if (!this.look) return null;
    this.lookPoint ??= this.defaultLook(new Vector3());
    return out.copy(this.lookPoint);
  }

  /** Whether the head faces the target; false while the target is past what the head can turn to. */
  lookInRange(): boolean {
    return this.lookReached;
  }

  /** Put the target at a world point, without turning anything. */
  setLookPoint(point: Vector3): void {
    if (!this.look) return;
    (this.lookPoint ??= new Vector3()).copy(point);
  }

  /**
   * After the head or the neck was turned by hand: the target goes with it,
   * out along where the head now faces, at the distance it had.
   */
  carryLook(): void {
    if (!this.look) return;
    const had = this.lookPoint && this.lookFromWorld(_pb) ? _pb.distanceTo(this.lookPoint) : 0;
    const f = this.lookForward(_pa);
    if (!f || !this.lookFromWorld(_pb)) return;
    this.setLookPoint(_pb.addScaledVector(f, had > this.len(TINY) ? had : this.lookDistance()));
  }

  /** The target reflected across the pelvis's middle, as Mirror pose reflects the limbs. */
  private mirrorLook(): void {
    if (!this.lookPoint) return;
    this.root.updateMatrixWorld(true);
    const n = _pa.set(1, 0, 0).applyQuaternion(this.root.getWorldQuaternion(_lq));
    const o = _pb.setFromMatrixPosition(this.root.matrixWorld);
    this.lookPoint.addScaledVector(n, -2 * _pc.subVectors(this.lookPoint, o).dot(n));
  }

  /**
   * Begin a drag of the target: the torso's poses now are the ones every
   * lookAt until endLook adds its small shares to, so what the back does
   * is a function of where the target is and not of the path it took.
   */
  beginLook(): void {
    if (!this.look) return;
    this.lookBase = new Map();
    for (const { name } of this.lookChain) this.lookBase.set(name, this.pose.get(name)!.clone());
  }

  endLook(): void {
    this.lookBase = null;
  }

  /**
   * Put the target at a world point and turn to face it: the target being
   * dragged. Between beginLook and endLook the chest and the spine take
   * their small shares (LOOK_TORSO_SHARE) of the turn, from where they stood
   * as the drag began.
   */
  lookAt(point: Vector3): void {
    if (!this.look) return;
    this.setLookPoint(point);
    this.solveLook();
  }

  /**
   * Turn the head to face the target again, after anything that changed
   * the figure under it. The head and the neck are worked out from the
   * chest as it stands, as a turn and a tilt with no roll, every time: the
   * head all of the turn, the neck its share (LOOK_NECK_SHARE), so they are
   * a function of the body's pose and the point and of nothing that came
   * before. The chest and the spine are not touched, except while the target
   * is being dragged (lookAt). The head holds at LOOK_TURN_MAX and
   * LOOK_TILT_MAX from the chest's facing, and the target stays where it was
   * put.
   */
  holdLook(): void {
    if (!this.look) return;
    this.lookPoint ??= this.defaultLook(new Vector3());
    this.solveLook();
  }

  /** Whether a bone belongs to the look's neck or head: a turn of it by hand carries the target. */
  isLookBone(bone: string): boolean {
    return !!this.look && (bone === this.look.head || bone === this.look.neck);
  }

  /**
   * The head's joint moves as the neck turns, which moves the line to the
   * point, so the solve is repeated until the head faces the point from
   * where it ends up.
   */
  private solveLook(): void {
    const look = this.look;
    const point = this.lookPoint;
    const head = look ? this.bones.get(look.head) : undefined;
    if (!look || !point || !head) return;
    this.root.updateMatrixWorld(true);
    const drag = this.lookBase !== null;
    const tiny = this.len(TINY) ** 2;
    const f = _lf;
    if (drag) this.putLook();
    if (!this.eyeWorld(head, _lp) || f.subVectors(point, _lp).lengthSq() < tiny) return;
    for (let pass = 0; pass < 6; pass++) {
      f.normalize();
      this.turnLook(f, drag);
      this.eyeWorld(head, _lp);
      const g = _lg.subVectors(point, _lp);
      if (g.lengthSq() < tiny) break;
      g.normalize();
      if (g.dot(f) > LOOK_SETTLED) break;
      f.copy(g);
    }
    // In range while the head, as it ended up, faces the point.
    const face = _lf2.set(0, 0, 1).applyQuaternion(this.turnOf(look.head, _lq));
    this.eyeWorld(head, _lp);
    const want = _lg.subVectors(point, _lp);
    this.lookReached = want.lengthSq() < tiny || face.dot(want.normalize()) > LOOK_IN_RANGE;
  }

  /** Where a look starts from, about eye height on the head, without refreshing the matrices. */
  private eyeWorld(head: Bone, out: Vector3): Vector3 {
    const rest = this.rest.get(head.name);
    const p = this.props.get(head.name);
    if (!rest) return out.set(0, 0, 0);
    return out.set(0, rest.length * (p?.length ?? 1) * LOOK_FROM, 0).applyMatrix4(head.matrixWorld);
  }

  /** The chain's poses back to where the drag began. */
  private putLook(): void {
    const base = this.lookBase!;
    for (const l of this.lookChain) {
      const q = this.pose.get(l.name)!.copy(base.get(l.name)!);
      this.bones.get(l.name)!.quaternion.copy(this.rest.get(l.name)!.local).multiply(q);
    }
    this.root.updateMatrixWorld(true);
  }

  /** A bone's turn from rest, in the world, from the matrices as they stand. */
  private turnOf(name: string, out: Quaternion): Quaternion {
    return this.bones.get(name)!.getWorldQuaternion(out).multiply(_lq3.copy(this.restWorld.get(name)!.q).invert());
  }

  /** A bone to the world turn from rest `want`, under its parent as it stands now, and its subtree's matrices with it. */
  private setTurn(name: string, want: Quaternion): void {
    const bone = this.bones.get(name)!;
    want.multiply(this.restWorld.get(name)!.q);
    const parent = bone.parent;
    if (parent) want.premultiply(parent.getWorldQuaternion(_lq3).invert());
    want.premultiply(_lq3.copy(this.rest.get(name)!.local).invert());
    _le.setFromQuaternion(want, 'XYZ');
    this.setPoseEuler(name, _le.x / RAD, _le.y / RAD, _le.z / RAD, false);
    bone.updateMatrixWorld(true);
  }

  /** The chest's turn from rest, the bone the neck (or the head) hangs from, as it stands. */
  private chestTurn(out: Quaternion): Quaternion | null {
    const look = this.look!;
    const frame = this.bones.get(look.neck ?? look.head)?.parent;
    return frame && this.restWorld.has(frame.name) ? this.turnOf(frame.name, out) : null;
  }

  /** A facing in the chest's frame as a turn to the side and a tilt, with no roll, held to the limits. */
  private lookTurnFor(f: Vector3, chest: Quaternion, out: Quaternion): Quaternion {
    const c = _lf2.copy(f).applyQuaternion(_lCi.copy(chest).invert());
    const yaw = Math.max(-LOOK_TURN_MAX, Math.min(LOOK_TURN_MAX, Math.atan2(c.x, c.z) / RAD)) * RAD;
    const tilt = Math.max(-LOOK_TILT_MAX, Math.min(LOOK_TILT_MAX, Math.atan2(c.y, Math.hypot(c.x, c.z)) / RAD)) * RAD;
    // From rest: turned to the side, then tilted about the head's own side axis.
    return out.setFromEuler(_le.set(-tilt, yaw, 0, 'YXZ'));
  }

  /**
   * One pass of the look: the head and the neck to the turn that faces `f`,
   * from the chest as it stands. While the target is dragged, the torso's
   * small shares of the turn are laid on first, from where it stood as the
   * drag began, and the head and neck follow from the chest they leave.
   */
  private turnLook(f: Vector3, drag: boolean): void {
    const look = this.look!;
    if (drag) {
      this.putLook();
      const chest0 = this.chestTurn(_lC);
      if (chest0) {
        const turn = this.lookTurnFor(f, chest0, _lT);
        const headD = this.turnOf(look.head, _lq);
        const need = _lR.copy(chest0).multiply(turn).multiply(headD.invert());
        if (need.w < 0) need.set(-need.x, -need.y, -need.z, -need.w);
        // Every bone's turn as the drag began, before any of them is moved: a bone's share
        // is laid on its own turn then, not on what the bones under it have just made of it.
        this.lookChain.forEach((l, i) => this.turnOf(l.name, (_ldAll[i] ??= new Quaternion())));
        this.lookChain.forEach((l, i) => {
          if (l.name === look.head || l.name === look.neck) return;
          this.setTurn(l.name, _lw.copy(_ls.identity().slerp(need, l.share)).multiply(_ldAll[i]));
        });
      }
    }
    const chest = this.chestTurn(_lC);
    if (!chest) return;
    const turn = this.lookTurnFor(f, chest, _lT);
    if (look.neck) this.setTurn(look.neck, _lw.copy(chest).multiply(_ls.identity().slerp(turn, LOOK_NECK_SHARE)));
    this.setTurn(look.head, _lw.copy(chest).multiply(turn));
  }

  /**
   * Where a chain's handle sits on its effector bone, in the world: the
   * point `effectorAt` of the way from the bone's head to its tail, which
   * is the tail unless the chain says otherwise (a foot says its middle).
   * `at` asks for another point along the bone.
   */
  effectorWorld(bone: string, out: Vector3, at = this.effectorAt.get(bone) ?? 1): Vector3 {
    const b = this.bones.get(bone);
    const rest = this.rest.get(bone);
    if (!b || !rest) return out.set(0, 0, 0);
    this.mesh.updateMatrixWorld(true);
    const p = this.props.get(bone) ?? { size: 1, length: 1 };
    return out.set(0, rest.length * p.length * at, 0).applyMatrix4(b.matrixWorld);
  }

  /**
   * Where a chain's ring is drawn: the middle of its hand's or foot's own geometry as posed (the middle
   * of the part's box, which is what the highlight shows), so the ring sits on the part. The reach
   * itself is still aimed at the effector point, effectorWorld.
   */
  ringWorld(chainId: string, out: Vector3): Vector3 {
    const c = this.chain(chainId);
    if (!c) return out.set(0, 0, 0);
    const g = this.partGeometry.get(c.effector);
    const part = this.partBones.get(c.effector);
    if (!g || !part) return this.effectorWorld(c.effector, out);
    this.mesh.updateMatrixWorld(true);
    if (!g.boundingBox) g.computeBoundingBox();
    return g.boundingBox!.getCenter(out).applyMatrix4(part.matrixWorld);
  }

  /** Where a bone's joint, its head, is in the world. */
  jointWorld(bone: string, out = new Vector3()): Vector3 | null {
    const b = this.bones.get(bone);
    if (!b) return null;
    this.mesh.updateMatrixWorld(true);
    return out.setFromMatrixPosition(b.matrixWorld);
  }

  /**
   * The box round the hips, as a matrix: a unit cube (corners at plus and
   * minus one) maps onto the box that shows when the hip part is selected
   * (partHighlight): the pelvis part's own box, in its bone's frame, with
   * the pelvis's proportions and turn. The hip handle is that box, so the
   * two never disagree. A rig whose pelvis has no part gets a box from the
   * span of its hip joints. False when the rig has nothing to frame.
   */
  rootBoxMatrix(out: Matrix4): boolean {
    const g = this.partGeometry.get(this.root.name);
    const part = this.partBones.get(this.root.name);
    this.mesh.updateMatrixWorld(true);
    if (g && part) {
      if (!g.boundingBox) g.computeBoundingBox();
      const box = g.boundingBox!;
      // The highlight stands eight millimetres off the part's faces: so does this.
      const size = box.getSize(_pa).multiplyScalar(0.5).addScalar(this.len(0.008));
      box.getCenter(_pb);
      out.compose(_pb, _lq.identity(), size);
      out.premultiply(part.matrixWorld);
      return true;
    }
    const l = this.bones.get('thigh.L');
    const r = this.bones.get('thigh.R');
    const rest = this.restWorld.get(this.root.name);
    if (!l || !r || !rest) return false;
    const frame = this.root.getWorldQuaternion(_lq3).multiply(_lq2.copy(rest.q).invert());
    const a = _pc.setFromMatrixPosition(l.matrixWorld);
    const b = _pd.setFromMatrixPosition(r.matrixWorld);
    const span = a.distanceTo(b);
    const middle = a.add(b).multiplyScalar(0.5);
    out.compose(middle, frame, _ph.set(span * 0.85, span * 0.5, span * 0.55));
    return true;
  }

  /**
   * Where the root's handle sits in the world: the middle of the box round
   * the hips (rootBoxMatrix), which is where the pelvis's move gizmo sits
   * when the pelvis is selected.
   */
  rootHandleWorld(out: Vector3): Vector3 {
    if (!this.rootBoxMatrix(_bm)) return this.effectorWorld(this.root.name, out, 0.5);
    return out.setFromMatrixPosition(_bm);
  }

  /**
   * Reach a handle towards a world point. A foot that would stand on the
   * ground there is planted on it (see plantOn); anything else reaches as
   * a limb always has, a foot following its shin. After a foot's reach the
   * other feet on the ground stand flat too, since a mirrored reach moves
   * the other leg as well.
   */
  reach(chainId: string, target: Vector3, iterations = 12, mirror = this.symmetry, plant = this.plantFeet): void {
    const c = this.chain(chainId);
    if (!c || !this.bones.has(c.effector)) return;
    this.reachChain(c, target, iterations, mirror, plant);
    if (plant && this.isFoot(c.effector)) this.plantGrounded(this.heldFeet(c.effector));
    this.holdLook();
  }

  /** One chain's reach, planted where the ground is and planting is on. */
  private reachChain(c: IKChainDef, target: Vector3, iterations: number, mirror: boolean, plant: boolean): void {
    if (plant && this.isFoot(c.effector) && this.plantOn(c, target, iterations, mirror)) return;
    this.solve(c, target, iterations, mirror, this.effectorAt.get(c.effector) ?? 1);
  }

  /**
   * Plant a foot with its handle on `target`, if a flat foot there stands
   * on the ground: the ankle is solved for the place a flat foot puts it,
   * then the foot is stood flat on it. Solving for the ankle rather than
   * the handle is what keeps a pinned foot on its pin: flattening a foot
   * after the leg has reached turns it about the ankle and carries the
   * handle off the mark by the whole of the correction.
   *
   * The ankle's limits can stop a foot short of flat - a deep crouch
   * folds the ankle further than it goes - and then the handle misses by
   * what the foot still leans, so the ankle is aimed again for the foot as
   * it stands, a round or two more. False, with the leg wherever the solve
   * left it, when the ankle does not end on the ground: the point is out of
   * reach of a flat foot, or the lean has lifted the heel; the caller then
   * reaches as for a foot in the air.
   */
  private plantOn(c: IKChainDef, target: Vector3, iterations: number, mirror: boolean): boolean {
    const foot = c.effector;
    const rest = this.rest.get(foot);
    if (!rest) return false;
    const p = this.props.get(foot) ?? { size: 1, length: 1 };
    const along = new Vector3(0, rest.length * p.length * (this.effectorAt.get(foot) ?? 1), 0);
    const ankle = along.applyQuaternion(this.flatQuaternion(foot, new Quaternion())).negate().add(target);
    if (!this.onGround(foot, ankle.y)) return false;
    const now = new Vector3();
    const tip = new Vector3();
    const next = new Vector3();
    for (let round = 0; round < 3; round++) {
      this.solve(c, ankle, iterations, mirror, 0);
      this.jointWorld(foot, now);
      if (!this.onGround(foot, now.y)) return false;
      this.setFlat(foot);
      this.effectorWorld(foot, tip);
      next.copy(now).add(target).sub(tip);
      if (next.distanceToSquared(ankle) < this.len(REACHED) ** 2) break;
      ankle.copy(next);
    }
    return true;
  }

  /**
   * Where the figure faces: its placement's turn about world Y, without
   * any lean or roll (the twist part of a swing-twist split, which is the
   * same whichever order the lean was put on in).
   */
  private heading(out: Quaternion): Quaternion {
    const rest = this.rest.get(this.root.name)!;
    out.copy(this.root.quaternion).multiply(_q2.copy(rest.local).invert());
    out.set(0, out.y, 0, out.w);
    return out.lengthSq() < 1e-12 ? out.identity() : out.normalize();
  }

  /** A foot's world orientation standing flat: as it rests, turned the way the figure faces. */
  private flatQuaternion(foot: string, out: Quaternion): Quaternion {
    this.heading(out);
    const restQ = this.restWorld.get(foot)?.q;
    return restQ ? out.multiply(restQ) : out;
  }

  /**
   * Stand a foot flat on the ground: the pose that gives it its flat
   * orientation under the shin as the shin now stands, clamped to the
   * ankle's limits like any pose. It turns about the ankle, so nothing
   * above the foot moves.
   */
  private setFlat(foot: string): void {
    const bone = this.bones.get(foot);
    const rest = this.rest.get(foot);
    if (!bone?.parent || !rest) return;
    this.root.updateMatrixWorld(true);
    const want = this.flatQuaternion(foot, new Quaternion());
    const parentQ = bone.parent.getWorldQuaternion(new Quaternion());
    // pose = restLocal^-1 * parentWorld^-1 * wantedWorld
    want.premultiply(parentQ.invert()).premultiply(parentQ.copy(rest.local).invert());
    _e.setFromQuaternion(want, 'XYZ');
    this.setPoseEuler(foot, _e.x / RAD, _e.y / RAD, _e.z / RAD, false);
  }

  /** Whether an ankle at height `y` has its foot on the ground: near the height it rests at. */
  private onGround(foot: string, y: number): boolean {
    const rest = this.restWorld.get(foot);
    return !!rest && Math.abs(y - rest.head.y) <= GROUND_BAND * this.scale;
  }

  /** Stand flat every foot whose ankle is on the ground, but those in `skip`. */
  private plantGrounded(skip?: Set<string>): void {
    const ankle = new Vector3();
    for (const foot of this.feet) {
      if (skip?.has(foot) || !this.jointWorld(foot, ankle)) continue;
      if (this.onGround(foot, ankle.y)) this.setFlat(foot);
    }
  }

  /**
   * The feet whose planting their own solve decides: every pinned one, and
   * `also`, a foot just reached. Flattening one of those about its ankle
   * afterwards would carry its handle off the mark it was solved for.
   */
  private heldFeet(also?: string): Set<string> {
    const out = new Set<string>();
    if (also) out.add(also);
    for (const id of this.pins.keys()) {
      const foot = this.chain(id)?.effector;
      if (foot) out.add(foot);
    }
    return out;
  }

  /**
   * Bring a point on the chain's effector bone - `at` of the way from its
   * head to its tail - to a world point, by cyclic coordinate descent:
   * each link in turn swings so the point sits, seen from that joint, on
   * the target instead of where it is, and the swing stays INSIDE the
   * joint's limits, so a knee cannot bend backwards to get there and a
   * symmetric figure mirrors as it reaches.
   *
   * Inside them, not clamped into them afterwards (see turnWithin): each
   * Euler axis of a swing clamped on its own lands on a turn nothing like
   * the nearest one the joint can make. A pinned foot past its reach ended
   * forty units off its pin where the leg could get within eight, and the
   * next solve flipped it somewhere else again (owner report: "pretty
   * spazzy").
   *
   * A target past reach is then settled by descent (see settle): the
   * nearest pose the limits allow, which a second solve of the same target
   * leaves where it is.
   *
   * three ships a CCD solver, and it is not usable here: it clamps
   * `link.rotation`, the bone's whole local rotation, while a limit in this
   * rig is a range on the POSE - what the joint has been turned by, on top
   * of a rest orientation that is not the identity. Feeding it these limits
   * would clamp the rest away. The loop below is the same algorithm over
   * the representation that has the limits in it.
   */
  private solve(c: IKChainDef, target: Vector3, iterations: number, mirror: boolean, at: number): void {
    // The hinge in the chain - the elbow or the knee - is not left to the
    // descent: a straight limb is where CCD fails. With the effector,
    // the target and the joints all on one line the swing axis is
    // undefined, and worse, the descent's measure is the ANGLE between
    // "where the hand is" and "where it should be", which a straight arm
    // pointing right at a nearer target already scores perfectly. A
    // planted foot under a dropping pelvis is exactly that case, and the
    // leg would stay poker-straight forever. The hinge is solved instead:
    // the triangle of the two bones and the distance to the target has one
    // answer, and the law of cosines gives it directly, every pass.
    const hingeIndex = c.links.findIndex((n) => this.defs.get(n)?.kind === 'hinge');
    const twoBone = hingeIndex >= 0 && hingeIndex + 1 < c.links.length;
    const hinge = twoBone ? c.links[hingeIndex] : null;
    const tip = new Vector3();
    const off = (): number => this.effectorWorld(c.effector, tip, at).distanceTo(target);
    // The poses a solve can go back to: the links, and their mirrors when
    // the other side follows.
    const held = [...c.links];
    for (const n of c.links) {
      const m = mirror ? this.defs.get(n)?.mirror : null;
      if (m) held.push(m);
    }
    const start = this.keepPoses(held);
    const best = this.keepPoses(held);
    let least = off();
    let improved = false;
    let stall = 0;
    let solved = false;
    for (let i = 0; i < iterations; i++) {
      if (twoBone) this.bendHinge(c, hingeIndex, target, mirror, at);
      // Position first. The aim is laid on after, below: a knee asked to point
      // where its joints cannot take it (the target is held on the body, so the
      // ask changes as the body moves) would otherwise push every pass while the
      // descent pulls back, and the hand's place would be lost to it.
      this.turnLinks(c, target, at, mirror, hinge, null, 1);
      const d = off();
      if (d < this.len(REACHED)) {
        solved = true;
        break;
      }
      // The pass that left the point nearest is the one kept. A pass can
      // leave it further off on the way there - the triangle and the aim
      // both move it, and the swings make up for that over the next pass
      // or two - so only the passes after the aim's count as stalling.
      if (d < least - this.len(HAIR)) {
        least = d;
        improved = true;
        this.keepPoses(held, best);
        stall = 0;
      } else if (i >= 2 && ++stall >= 2) break; // (the first passes are the solver's warm-up: they do not count as stalling)
    }
    if (!solved) {
      this.restorePoses(held, best);
      if (least >= this.len(REACHED)) this.settle(c, target, at, mirror, hinge, held, start, improved ? best : null, off);
    }
    // The aim, as far as it is free: the knee or elbow turns about the line to the
    // target toward where it is asked to point, and is put back if that cost the
    // hand or foot its place.
    if (twoBone && off() < this.len(REACHED) * 2) {
      const placed = this.keepPoses(held);
      const was = off();
      if (this.aimHinge(c, hingeIndex, target, mirror)) {
        this.turnLinks(c, target, at, mirror, hinge, null, 2);
        if (off() > was + this.len(REACHED)) this.restorePoses(held, placed);
      }
    }
  }

  /**
   * The passes stopped short of the target: it is past reach, or nearly,
   * and the nearest pose the limits allow is found by descent over every
   * axis of every link (the hinge's twist apart, which no pass turns:
   * free here, it swung the moment a target slipped past the passes'
   * reach). The descent never moves the point further off, so it ends
   * where a second solve would begin, and that solve leaves it there - a
   * target just past reach no longer flickers from one answer to another
   * on every move.
   *
   * Descent finds the nearest pose of the valley it starts in, and a leg
   * swinging across past its hip has two: twisted one way at the hip with
   * the knee bent, or the other way with it straight, the first nearly
   * twice as near. So it starts from where the solve began, from the
   * passes' best, and from the hip (or shoulder) twisted to each end of
   * its range with the rest of the limb at rest; and the answer from where
   * the solve began stands unless another lands clearly nearer. That keeps
   * a dragged limb in its valley from one move to the next, rather than
   * jumping to another for a hair's gain.
   */
  private settle(
    c: IKChainDef,
    target: Vector3,
    at: number,
    mirror: boolean,
    hinge: string | null,
    held: string[],
    start: Quaternion[],
    best: Quaternion[] | null,
    off: () => number,
  ): void {
    const descend = (from: Quaternion[], seed?: (links: ChainLink[]) => void): number => {
      this.restorePoses(held, from);
      this.turnLinks(c, target, at, mirror, null, hinge, 256, seed);
      return off();
    };
    const near = descend(start);
    const kept = this.keepPoses(held);
    let other = Infinity;
    const otherPoses = this.keepPoses(held);
    const tryFrom = (from: Quaternion[], seed?: (links: ChainLink[]) => void): void => {
      const d = descend(from, seed);
      if (d < other) {
        other = d;
        this.keepPoses(held, otherPoses);
      }
    };
    if (best) tryFrom(best);
    const base = hinge ? c.links[c.links.indexOf(hinge) + 1] : null;
    for (const end of base ? [0, 1] : []) {
      tryFrom(start, (links) => {
        for (const l of links) {
          if (!l.free) continue;
          for (let k = 0; k < 3; k++) l.e[k] = Math.min(l.hi[k], Math.max(l.lo[k], 0));
          if (l.name === base) l.e[1] = end ? l.hi[1] : l.lo[1];
          l.moved = true;
        }
      });
    }
    let length = 0;
    for (const n of c.links) length += (this.rest.get(n)?.length ?? 0) * this.stretch(n);
    const clearly = Math.max(0.02 * near, 0.01 * length, this.len(TINY));
    this.restorePoses(held, other < near - clearly ? otherPoses : kept);
  }

  /** The poses of `names`, kept to be put back; into `out` when given. */
  private keepPoses(names: string[], out: Quaternion[] = names.map(() => new Quaternion())): Quaternion[] {
    names.forEach((n, i) => out[i].copy(this.pose.get(n) ?? _q.identity()));
    return out;
  }

  private restorePoses(names: string[], from: Quaternion[]): void {
    names.forEach((n, i) => {
      const q = this.pose.get(n);
      const bone = this.bones.get(n);
      const rest = this.rest.get(n);
      if (!q || !bone || !rest) return;
      q.copy(from[i]);
      bone.quaternion.copy(rest.local).multiply(q);
    });
  }

  /**
   * Turn the chain's links, nearest the handle first, each as near the
   * target as its limits let it bring the point: one round, or up to
   * `rounds` while the point keeps coming nearer. `skip` is a link left as
   * it is, `hold` one whose twist is; `seed` sets the links to start from.
   * Worked on as numbers (see ChainPose) and written back once, from the
   * top of the chain down, so a mirrored joint is copied onto a parent
   * already turned.
   */
  private turnLinks(
    c: IKChainDef,
    target: Vector3,
    at: number,
    mirror: boolean,
    skip: string | null,
    hold: string | null,
    rounds: number,
    seed?: (links: ChainLink[]) => void,
  ): void {
    const chain = this.chainPose(c, target, at, hold);
    if (!chain) return;
    seed?.(chain.links);
    chain.forward();
    let d = chain.off();
    for (let r = 0; r < rounds; r++) {
      chain.sweep(skip);
      const now = chain.off();
      if (d - now < this.len(HAIR)) break;
      d = now;
      chain.forward();
    }
    for (const l of chain.links) {
      if (l.free && l.moved) this.setPoseEuler(l.name, l.e[0] / RAD, l.e[1] / RAD, l.e[2] / RAD, mirror);
    }
  }

  /**
   * A chain as numbers, in the frame of the bone it hangs from: the bones
   * from the top link down to the effector's parent, each with its place
   * on its parent, its rest, its pose and its limits (`hold`'s twist
   * pinned where it is); the handle point on the last of them; and the
   * target. Null when the top link is not above the effector, which no
   * chain here has.
   */
  private chainPose(c: IKChainDef, target: Vector3, at: number, hold: string | null): ChainPose | null {
    const effector = this.bones.get(c.effector);
    const top = this.bones.get(c.links[c.links.length - 1]);
    const base = top?.parent;
    const restE = this.rest.get(c.effector);
    if (!effector || !top || !base || !restE) return null;
    const path: Bone[] = [];
    for (let b = effector.parent; b; b = b.parent) {
      path.unshift(b as Bone);
      if (b === top) break;
    }
    if (path[0] !== top) return null;
    this.root.updateMatrixWorld(true);
    const out = new ChainPose();
    base.worldToLocal(out.target.copy(target));
    for (const bone of path) {
      const free = c.links.includes(bone.name);
      const rest = this.rest.get(bone.name);
      if (free && !rest) return null;
      const e = free ? this.getPoseEuler(bone.name) : [0, 0, 0];
      const l = free ? this.limitsOf(bone.name) : { x: [0, 0], y: [0, 0], z: [0, 0] };
      const link: ChainLink = {
        name: bone.name,
        free,
        offset: bone.position.clone(),
        local: free ? rest!.local.clone() : bone.quaternion.clone(),
        e: [e[0] * RAD, e[1] * RAD, e[2] * RAD],
        lo: [l.x[0] * RAD, l.y[0] * RAD, l.z[0] * RAD],
        hi: [l.x[1] * RAD, l.y[1] * RAD, l.z[1] * RAD],
        moved: false,
        head: new Vector3(),
        frame: new Quaternion(),
        turn: new Quaternion(),
      };
      if (bone.name === hold) link.lo[1] = link.hi[1] = link.e[1];
      out.links.push(link);
    }
    const p = this.props.get(c.effector) ?? { size: 1, length: 1 };
    out.point.set(0, restE.length * p.length * at, 0).applyQuaternion(effector.quaternion).add(effector.position);
    return out;
  }

  /**
   * Turn the limb about the line from its base joint to the target until
   * the hinge points where the aim says. That line runs through the
   * effector, so this never moves the hand or the foot - only the plane
   * the elbow or knee lives in. The step is the DIFFERENCE from where the
   * hinge points now, so it converges instead of accumulating.
   *
   * Where it points now is read against the limb's own line, to the ankle
   * or the wrist, not against the line to the handle. A foot held by its
   * middle, or by its toe as it used to be, sits well ahead of the ankle,
   * and against the line to it the knee of a nearly straight leg reads as
   * pointing backwards: the first solve after the pelvis moved turned the
   * whole leg half round to "fix" it, which is how pinned feet snapped
   * round when the hips were dragged (owner report).
   *
   * The limb turns as far towards the aim as its base joint's limits
   * allow, and no further: the whole turn clamped axis by axis is some
   * other turn, one that carries the hand or foot off its mark.
   */
  private aimHinge(c: IKChainDef, hingeIndex: number, target: Vector3, mirror: boolean): boolean {
    const baseName = c.links[hingeIndex + 1];
    const base = this.bones.get(baseName);
    const hinge = this.bones.get(c.links[hingeIndex]);
    const end = this.bones.get(c.effector);
    const rest = this.rest.get(baseName);
    if (!c.poleRef || !base || !hinge || !end || !rest) return false;
    this.root.updateMatrixWorld(true);
    const basePos = new Vector3().setFromMatrixPosition(base.matrixWorld);
    const axis = new Vector3().subVectors(target, basePos);
    if (axis.lengthSq() < this.len(TINY / 10) ** 2) return false;
    axis.normalize();
    const now = this.aroundLimb(
      c,
      basePos,
      new Vector3().setFromMatrixPosition(end.matrixWorld),
      new Vector3().setFromMatrixPosition(hinge.matrixWorld),
    );
    if (now === null) return false; // a straight limb has no bend plane
    const delta = wrap180(this.getAim(c.id) - now);
    if (Math.abs(delta) < 0.05) return false;
    const baseQ = base.getWorldQuaternion(new Quaternion());
    // pose = restLocal^-1 * parentWorld^-1 * turnedWorld
    const toPose = new Quaternion();
    if (base.parent) (base.parent as Bone).getWorldQuaternion(toPose);
    toPose.invert().premultiply(_q2.copy(rest.local).invert());
    const swing = new Quaternion();
    const turned = new Quaternion();
    const l = this.limitsOf(baseName);
    const poseFor = (degrees: number): Euler => {
      swing.setFromAxisAngle(axis, degrees * RAD);
      turned.copy(baseQ).premultiply(swing).premultiply(toPose);
      return _e.setFromQuaternion(turned, 'XYZ');
    };
    // The aim does not take the base joint to the very end of its limits: a hip flung to a corner of its box
    // has nowhere to go when the foot is pulled the next way, and the foot is lost. It stops short of them.
    const room = (r: [number, number]): [number, number] => (r[1] - r[0] > 2 * AIM_MARGIN ? [r[0] + AIM_MARGIN, r[1] - AIM_MARGIN] : r);
    const lx = room(l.x);
    const ly = room(l.y);
    const lz = room(l.z);
    const fits = (e: Euler): boolean => within(e.x / RAD, lx) && within(e.y / RAD, ly) && within(e.z / RAD, lz);
    let part = 1;
    if (!fits(poseFor(delta))) {
      let lo = 0;
      let hi = 1;
      for (let k = 0; k < 12; k++) {
        const mid = (lo + hi) / 2;
        if (fits(poseFor(delta * mid))) lo = mid;
        else hi = mid;
      }
      part = lo;
    }
    if (Math.abs(delta * part) < 0.05) return false;
    const e = poseFor(delta * part);
    this.setPoseEuler(baseName, e.x / RAD, e.y / RAD, e.z / RAD, mirror);
    return true;
  }

  /**
   * The hinge angle that makes the limb span the distance to the target:
   * two bone lengths and the distance are a triangle, and the interior
   * angle at the hinge follows from the law of cosines. Bends the way the
   * joint is allowed to bend, and straightens out for anything further
   * away than the limb is long.
   */
  private bendHinge(c: IKChainDef, hingeIndex: number, target: Vector3, mirror: boolean, at: number): void {
    const hinge = c.links[hingeIndex];
    const base = this.bones.get(c.links[hingeIndex + 1]);
    const knee = this.bones.get(hinge);
    if (!base || !knee) return;
    this.root.updateMatrixWorld(true);
    const basePos = new Vector3().setFromMatrixPosition(base.matrixWorld);
    const kneePos = new Vector3().setFromMatrixPosition(knee.matrixWorld);
    const tip = this.effectorWorld(c.effector, new Vector3(), at);
    const a = basePos.distanceTo(kneePos);
    // The hinge-to-tip distance is fixed: nothing between them bends.
    const b = kneePos.distanceTo(tip);
    if (a < this.len(HAIR) || b < this.len(HAIR)) return;
    const d = Math.min(a + b - this.len(TINY), Math.max(Math.abs(a - b) + this.len(TINY), basePos.distanceTo(target)));
    const cos = Math.min(1, Math.max(-1, (a * a + b * b - d * d) / (2 * a * b)));
    const wanted = (Math.acos(cos) * 180) / Math.PI;
    // What the joint measures NOW, and the change from it - not an absolute
    // angle. A foot is not on the line of its shin (nor a hand of its
    // forearm), so a straight leg does not read 180 degrees at the knee,
    // and setting the angle outright would fold it by that error on every
    // solve. The difference is exact whatever the shape below the joint.
    const toBase = basePos.sub(kneePos).normalize();
    const toTip = tip.sub(kneePos).normalize();
    const now = (Math.acos(Math.min(1, Math.max(-1, toBase.dot(toTip)))) * 180) / Math.PI;
    const l = this.limitsOf(hinge);
    const cur = this.getPoseEuler(hinge);
    // Which way the joint bends: toward the end of its range with the room
    // in it. Not "whichever end is positive" - an elbow that rests a few
    // degrees bent has a little positive range for straightening, and that
    // is not the way it folds.
    const sign = Math.abs(l.x[0]) > Math.abs(l.x[1]) ? -1 : 1;
    this.setPoseEuler(hinge, cur[0] + sign * (now - wanted), cur[1], cur[2], mirror);
  }

  /**
   * Put every pinned handle back on its mark, then stand flat whichever
   * other feet are on the ground. Run after anything that moves a pinned
   * limb without meaning to - the pelvis being dragged, a joint further up
   * the chain being turned, a part getting longer. `except` is a chain
   * just reached, left as that reach put it; `plant` false leaves every
   * foot's turn as it is, for a foot being turned by hand.
   */
  applyPins(except?: string, plant = this.plantFeet, look = true): void {
    for (const [id, target] of this.pins) {
      const c = this.chain(id);
      if (c && id !== except) this.reachChain(c, target, 10, false, plant);
    }
    if (plant) this.plantGrounded(this.heldFeet(except ? this.chain(except)?.effector : undefined));
    // The figure changed under the head: it faces its target again.
    if (look) this.holdLook();
  }

  /** Move a pin to where its handle stands now (it was just dragged). */
  repin(id: string): void {
    if (this.pins.has(id)) this.setPinned(id, true);
  }

  // --- picking, bounds, export ----------------------------------------------------

  /** The bone whose part a raycast hit, from the face's skin indices. */
  boneAt(hit: Intersection): string | null {
    if (!hit.face) return null;
    const skin = this.mesh.geometry.getAttribute('skinIndex');
    const weight = this.mesh.geometry.getAttribute('skinWeight');
    const i = hit.face.a;
    // The heaviest joint on the vertex, not the first: a piece that spans
    // a joint is split between two of them, and the first is arbitrary.
    let best = skin.getX(i);
    if (weight) {
      let bestW = weight.getX(i);
      const rest: Array<['Y' | 'Z' | 'W', number]> = [
        ['Y', weight.getY(i)],
        ['Z', weight.getZ(i)],
        ['W', weight.getW(i)],
      ];
      for (const [axis, w] of rest) {
        if (w > bestW) {
          bestW = w;
          best = skin[`get${axis}`](i);
        }
      }
    }
    return this.partOwner.get(best) ?? null;
  }

  /** The bone a skin index (a part bone's place in the skeleton) belongs to. */
  boneOfSkinIndex(i: number): string | null {
    return this.partOwner.get(i) ?? null;
  }

  /**
   * How tall the figure stands, in centimetres: its rest shape's height,
   * at its file's own size (a mannequin's 1.694 m is 169.4 cm). What the
   * Armature panel prints; posing and proportions leave it be.
   */
  figureHeight(): number {
    const g = this.mesh.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    const b = g.boundingBox!;
    return b.isEmpty() ? 0 : ((b.max.y - b.min.y) / this.scale) * SCENE_SCALE;
  }

  /** World-space bounds of the posed figure. */
  bounds(): Box3 {
    this.mesh.updateMatrixWorld(true);
    this.mesh.computeBoundingBox();
    return this.mesh.boundingBox!.clone();
  }

  /** The posed figure as world-space triangles (Send to Sculpt). */
  bakeWorld(): { positions: Float32Array; indices: Uint32Array } {
    this.mesh.updateMatrixWorld(true);
    this.skeleton.update();
    const pos = this.mesh.geometry.getAttribute('position');
    const out = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      // applyBoneTransform skins the vector it is given; it does not read the vertex.
      _v.fromBufferAttribute(pos, i);
      this.mesh.applyBoneTransform(i, _v);
      _v.applyMatrix4(this.mesh.matrixWorld);
      out[i * 3] = _v.x;
      out[i * 3 + 1] = _v.y;
      out[i * 3 + 2] = _v.z;
    }
    const idx = this.mesh.geometry.getIndex()!;
    return { positions: out, indices: new Uint32Array(idx.array as ArrayLike<number>) };
  }

  /** A highlight mesh for one part, in the part bone's frame (add it to that bone). */
  partHighlight(name: string, material: Material): Mesh | null {
    const g = this.partGeometry.get(name);
    if (!g) return null;
    const m = new Mesh(g, material);
    m.name = 'armature-highlight';
    m.frustumCulled = false;
    return m;
  }

  // --- state -----------------------------------------------------------------------

  serialize(): ArmatureState {
    const pose: ArmatureState['pose'] = {};
    for (const name of this.pose.keys()) {
      const e = this.getPoseEuler(name);
      if (e.some((v) => Math.abs(v) > 1e-6)) pose[name] = e.map((v) => +v.toFixed(3)) as [number, number, number];
    }
    const proportions: ArmatureState['proportions'] = {};
    for (const [name, p] of this.props) {
      if (p.size !== 1 || p.length !== 1) proportions[name] = { ...p };
    }
    const pins: NonNullable<ArmatureState['pins']> = {};
    for (const [id, p] of this.pins) pins[id] = [p.x, p.y, p.z];
    const aims: NonNullable<ArmatureState['aims']> = {};
    for (const [id, a] of this.aims) if (a) aims[id] = +a.toFixed(2);
    const look = this.lookTarget(_pb);
    const poles: NonNullable<ArmatureState['poles']> = {};
    for (const [id, v] of this.poles) poles[id] = [+v.x.toFixed(4), +v.y.toFixed(4), +v.z.toFixed(4)];
    return {
      v: 1,
      preset: this.rig.id,
      root: { position: this.root.position.toArray() as [number, number, number], quaternion: this.root.quaternion.toArray() as [number, number, number, number] },
      pose,
      proportions,
      pins,
      aims,
      plant: this.plantFeet,
      poles,
      polesFrame: 'root',
      ...(look ? { look: [+look.x.toFixed(4), +look.y.toFixed(4), +look.z.toFixed(4)] as [number, number, number] } : {}),
    };
  }

  /**
   * Apply a saved state (same preset). Unknown bones are ignored.
   *
   * A state written before feet were planted (it has no `plant`) is brought
   * up to date on the way in: its feet on the ground stand flat, and its
   * foot pins move to the middle of the foot, where the reach takes hold
   * now. They were held at the toe, and the first move of the pelvis would
   * have pulled each foot forward by half its length to put its middle
   * there. Its aims are read from its pose: they were measured another way
   * then, and the first solve would have turned each limb to match. One
   * older still, saved before pins were, is a new figure as far as pins
   * go, and gets its feet pinned.
   *
   * A state written since was planted as it was made, so it is taken as it
   * stands: planting it again would undo a foot turned by hand on the
   * ground, and undo, redo and a reload would each show something other
   * than what was saved.
   */
  restore(state: ArmatureState): void {
    this.clearPose();
    for (const name of this.props.keys()) this.setProportions(name, { size: 1, length: 1 }, false);
    for (const [name, p] of Object.entries(state.proportions ?? {})) {
      if (this.props.has(name)) this.setProportions(name, p, false);
    }
    for (const [name, e] of Object.entries(state.pose ?? {})) {
      if (this.pose.has(name) && Array.isArray(e)) this.setPoseEuler(name, e[0], e[1], e[2], false);
    }
    // The root last: its saved turn is the whole of it, rest and pose and
    // placement, and clearPose and the root's own pose above would put it
    // back to rest times pose, losing the figure's turn.
    if (state.root) {
      this.root.position.fromArray(state.root.position);
      this.root.quaternion.fromArray(state.root.quaternion);
    }
    this.aims.clear();
    for (const [id, a] of Object.entries(state.aims ?? {})) {
      if (this.chain(id) && typeof a === 'number' && Number.isFinite(a)) this.aims.set(id, wrap180(a));
    }
    this.plantFeet = state.plant !== false;
    this.pins.clear();
    for (const [id, p] of Object.entries(state.pins ?? {})) {
      if (this.chain(id) && Array.isArray(p) && p.length === 3) this.pins.set(id, new Vector3(p[0], p[1], p[2]));
    }
    this.mesh.updateMatrixWorld(true);
    if (state.plant === undefined) {
      for (const c of this.rig.ik) this.readAim(c);
      if (this.plantFeet) this.plantGrounded();
      for (const id of [...this.pins.keys()]) {
        const c = this.chain(id);
        if (c && (this.effectorAt.get(c.effector) ?? 1) !== 1) this.setPinned(id, true);
      }
    }
    if (state.pins === undefined) this.pinFeet();
    // The look-at target as saved, or, in a record from before it was kept,
    // in front of the head as it faces. The head is as saved: nothing here turns it.
    const l = state.look;
    this.lookPoint = null;
    if (Array.isArray(l) && l.length === 3 && l.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      this.setLookPoint(_pb.set(l[0], l[1], l[2]));
    } else {
      this.lookTarget(_pb);
    }
    this.lookReached = true;
    // The pole targets as saved, the others out from their joints. A record from before they were
    // held on the root bone (no polesFrame) has each in the frame of the bone its limb hangs from:
    // read there, with the pose and the root as saved, and held on the root at the same point in
    // the world, so no knee or elbow turns.
    this.poles.clear();
    const onRoot = state.polesFrame === 'root' || !Armature.POLES_IN_BODY_FRAME;
    if (!onRoot) this.mesh.updateMatrixWorld(true);
    for (const [id, v] of Object.entries(state.poles ?? {})) {
      const c = this.chain(id);
      if (!c || !Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) continue;
      const anchor = onRoot ? null : this.poleAnchor(c);
      if (anchor) this.setPoleWorld(c, _gt.set(v[0], v[1], v[2]).applyMatrix4(anchor.matrixWorld));
      else this.poles.set(id, new Vector3(v[0], v[1], v[2]));
    }
    this.ensurePoles();
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    for (const g of this.partGeometry.values()) g.dispose();
    this.mesh.removeFromParent();
  }
}

/**
 * How far a part may be scaled: the panel's sliders run 0.5 to 2, and a
 * value typed past them is held here (and the same holds for a saved one).
 */
/**
 * How near its parent's line a child may run and still count as running on
 * along it (or back down it, as a thigh from the hips does): the cosine of
 * the angle, about 37 degrees. A child further off runs across its parent
 * and is carried by its scale (Armature.carried).
 */
const CARRIED_BELOW = 0.8;

export const PROPORTION_LIMITS = {
  size: { min: 0.2, max: 4 },
  length: { min: 0.3, max: 3 },
} as const;

function clamp(v: number, r: [number, number]): number {
  return Math.min(r[1], Math.max(r[0], v));
}

/** Degrees into (-180, 180], so an aim difference takes the short way round. */
function wrap180(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

/** Whether an angle is inside a range, to a ten-thousandth of a degree. */
function within(v: number, r: [number, number]): boolean {
  return v >= r[0] - 1e-4 && v <= r[1] + 1e-4;
}

/** One bone of a chain being solved, as numbers (see ChainPose). */
interface ChainLink {
  name: string;
  /** A link of the chain, or a bone between two links, held as it is. */
  free: boolean;
  /** Its head, in its parent's frame. */
  offset: Vector3;
  /** Its rest turn, or for a held bone its whole turn. */
  local: Quaternion;
  /** Its pose, XYZ Euler radians, and the limits on that. */
  e: [number, number, number];
  lo: [number, number, number];
  hi: [number, number, number];
  moved: boolean;
  /** From forward(): where its joint is, what its pose turns from, and its whole turn. */
  head: Vector3;
  frame: Quaternion;
  turn: Quaternion;
}

/**
 * A chain's bones as plain numbers, in the frame of the bone it hangs
 * from, so a link can be turned and the handle point followed without the
 * scene graph: a descent over every axis of every link would otherwise
 * update the whole skeleton's matrices hundreds of times a solve.
 */
class ChainPose {
  /** From the top link down to the effector's parent. */
  readonly links: ChainLink[] = [];
  /** The handle point, in the frame of the last of them. */
  readonly point = new Vector3();
  readonly target = new Vector3();
  /** Where the handle point is now. */
  readonly tip = new Vector3();

  forward(): void {
    let up: ChainLink | null = null;
    for (const l of this.links) {
      if (up) {
        l.head.copy(l.offset).applyQuaternion(up.turn).add(up.head);
        l.frame.copy(up.turn).multiply(l.local);
      } else {
        l.head.copy(l.offset);
        l.frame.copy(l.local);
      }
      l.turn.copy(l.frame).multiply(poseTurn(l.e, _cq));
      up = l;
    }
    if (up) this.tip.copy(this.point).applyQuaternion(up.turn).add(up.head);
  }

  off(): number {
    return this.tip.distanceTo(this.target);
  }

  /**
   * One round, nearest the handle first: each link turned within its
   * limits to bring the point nearest the target, with the links below it
   * as they now are. The joints below a turned link are stale until the
   * next forward(), and nothing here reads them.
   */
  sweep(skip: string | null): void {
    for (let k = this.links.length - 1; k >= 0; k--) {
      const l = this.links[k];
      if (!l.free || l.name === skip) continue;
      _cu.subVectors(this.tip, l.head).applyQuaternion(_cq.copy(l.turn).invert());
      _cw.subVectors(this.target, l.head).applyQuaternion(_cq.copy(l.frame).invert());
      if (!turnWithin(l.e, _cu, _cw, l.lo, l.hi)) continue;
      l.moved = true;
      l.turn.copy(l.frame).multiply(poseTurn(l.e, _cq));
      this.tip.copy(_cu).applyQuaternion(l.turn).add(l.head);
    }
  }
}

const _cq = new Quaternion();
const _cu = new Vector3();
const _cw = new Vector3();
const _ta = new Vector3();
const _tb = new Vector3();
const _tq = new Quaternion();
const _ts = new Quaternion();
const _te = new Euler();
/** How far past a limit a pose still counts as on it, in radians. */
const EDGE = 1e-6;

// Scratch for the look-at and the pole targets, which run on every move of a drag.
const _pa = new Vector3();
const _pb = new Vector3();
const _pc = new Vector3();
const _pd = new Vector3();
const _pe = new Vector3();
const _pf = new Vector3();
const _ph = new Vector3();
const _lf = new Vector3();
const _lf2 = new Vector3();
const _lg = new Vector3();
const _lp = new Vector3();
const _lq = new Quaternion();
const _lq2 = new Quaternion();
const _lq3 = new Quaternion();
const _lC = new Quaternion();
const _lCi = new Quaternion();
const _lT = new Quaternion();
const _ls = new Quaternion();
const _lw = new Quaternion();
const _lR = new Quaternion();
const _le = new Euler();
const _bm = new Matrix4();
/** A look is settled when the head faces the point to within a fiftieth of a degree. */
const LOOK_SETTLED = Math.cos((0.02 * Math.PI) / 180);
/** A target the head is within a degree of facing is in range; one further off is past what the head can turn to. */
const LOOK_IN_RANGE = Math.cos((1 * Math.PI) / 180);
const _ldAll: Quaternion[] = [];
// Scratch for the pole targets, which are read on every move of a drag.
const _ga = new Vector3();
const _gc = new Vector3();
const _gd = new Vector3();
const _ge = new Vector3();
const _gf = new Vector3();
const _gh = new Vector3();
const _gi = new Vector3();
const _gj = new Vector3();
const _gk = new Vector3();
const _gl = new Vector3();
const _gm = new Vector3();
const _gn = new Vector3();
const _go = new Vector3();
const _gp = new Vector3();
const _gt = new Vector3();
const _gq2v = new Vector3();
const _gq = new Quaternion();
const _pm = new Matrix4();
const _identity = new Matrix4();

function poseTurn(e: [number, number, number], out: Quaternion): Quaternion {
  return out.setFromEuler(_te.set(e[0], e[1], e[2], 'XYZ'));
}

/**
 * Turn a joint so `u`, a point in its posed frame, comes as near as its
 * limits allow to `w`, the target in its rest frame (a turn keeps the
 * point's distance from the joint, so nearest is pointing most nearly at
 * it). `e` is the pose, XYZ Euler radians in [lo, hi], changed in place;
 * the return says whether it moved.
 *
 * The free swing comes first - the shortest turn that points the joint at
 * the target, as CCD has always taken it, and the best this joint can do
 * - and inside the limits it stands, so a reach the limits allow goes
 * exactly as it always did. Past them the answer is not that swing
 * clamped axis by axis, which can be a turn nothing like it, but a
 * descent over the three axes inside their ranges, from whichever of the
 * clamped swing and the pose as it is lies nearer. Each axis on its own
 * has an exact answer (see bestAngle), so no step moves the point further
 * off, and the same pose and target always give the same turn.
 */
function turnWithin(
  e: [number, number, number],
  u: Vector3,
  w: Vector3,
  lo: [number, number, number],
  hi: [number, number, number],
): boolean {
  if (u.lengthSq() < 1e-12 || w.lengthSq() < 1e-12) return false;
  const was = [e[0], e[1], e[2]];
  _ta.copy(u).applyQuaternion(poseTurn(e, _tq)).normalize();
  _tb.copy(w).normalize();
  if (_ta.dot(_tb) > 0.999999) return false; // already pointing there
  _te.setFromQuaternion(_tq.premultiply(_ts.setFromUnitVectors(_ta, _tb)), 'XYZ');
  const swung: [number, number, number] = [_te.x, _te.y, _te.z];
  let inside = true;
  for (let k = 0; k < 3; k++) {
    if (swung[k] < lo[k] - EDGE || swung[k] > hi[k] + EDGE) inside = false;
    swung[k] = Math.min(hi[k], Math.max(lo[k], swung[k]));
  }
  if (inside || along(swung, u, w) > along(e, u, w)) {
    e[0] = swung[0];
    e[1] = swung[1];
    e[2] = swung[2];
  }
  if (!inside) descend(e, u, w, lo, hi);
  return Math.abs(e[0] - was[0]) + Math.abs(e[1] - was[1]) + Math.abs(e[2] - was[2]) > 1e-9;
}

/** How far along `w` the pose `e` carries `u`: three's XYZ order turns Z first, then Y, then X. */
function along(e: [number, number, number], u: Vector3, w: Vector3): number {
  const cz = Math.cos(e[2]);
  const sz = Math.sin(e[2]);
  const x1 = cz * u.x - sz * u.y;
  const y1 = sz * u.x + cz * u.y;
  const cy = Math.cos(e[1]);
  const sy = Math.sin(e[1]);
  const x2 = cy * x1 + sy * u.z;
  const z2 = -sy * x1 + cy * u.z;
  const cx = Math.cos(e[0]);
  const sx = Math.sin(e[0]);
  return x2 * w.x + (cx * y1 - sx * z2) * w.y + (sx * y1 + cx * z2) * w.z;
}

/**
 * Coordinate descent over a pose's three Euler axes, each set in turn to
 * the angle in its range that carries `u` furthest along `w` with the
 * other two as they are.
 */
function descend(
  e: [number, number, number],
  u: Vector3,
  w: Vector3,
  lo: [number, number, number],
  hi: [number, number, number],
): void {
  for (let round = 0; round < 32; round++) {
    let change = 0;
    // X turns last, so it sees u after Z and Y have: Ry Rz u.
    const cz = Math.cos(e[2]);
    const sz = Math.sin(e[2]);
    const px = cz * u.x - sz * u.y;
    const py = sz * u.x + cz * u.y;
    const pz = u.z;
    let cy = Math.cos(e[1]);
    let sy = Math.sin(e[1]);
    const qz = -sy * px + cy * pz;
    change = Math.max(change, bestAngle(e, 0, py * w.y + qz * w.z, py * w.z - qz * w.y, lo, hi));
    // Y sees Rz u, against w turned back through X.
    const cx = Math.cos(e[0]);
    const sx = Math.sin(e[0]);
    const my = cx * w.y + sx * w.z;
    const mz = -sx * w.y + cx * w.z;
    change = Math.max(change, bestAngle(e, 1, px * w.x + pz * mz, pz * w.x - px * mz, lo, hi));
    // Z sees u itself, against w turned back through X and then Y.
    cy = Math.cos(e[1]);
    sy = Math.sin(e[1]);
    const nx = cy * w.x - sy * mz;
    change = Math.max(change, bestAngle(e, 2, u.x * nx + u.y * my, u.x * my - u.y * nx, lo, hi));
    if (change < 1e-9) break;
  }
}

/**
 * Set axis `k` of `e` to the angle in its range that maximises
 * a cos t + b sin t, which is what a point turned about one axis projects
 * to. The peak is at atan2(b, a); out of range, the better end is the
 * answer, since within one turn a sinusoid rises to no other peak.
 * Returns how far the axis moved.
 */
function bestAngle(
  e: [number, number, number],
  k: number,
  a: number,
  b: number,
  lo: [number, number, number],
  hi: [number, number, number],
): number {
  const was = e[k];
  if (hi[k] - lo[k] < 1e-12) e[k] = lo[k];
  else if (a * a + b * b > 1e-18) {
    const peak = Math.atan2(b, a);
    if (peak >= lo[k] && peak <= hi[k]) e[k] = peak;
    else e[k] = a * Math.cos(lo[k]) + b * Math.sin(lo[k]) >= a * Math.cos(hi[k]) + b * Math.sin(hi[k]) ? lo[k] : hi[k];
  }
  return Math.abs(e[k] - was);
}

/** A fresh figure of a preset, sharing the given material. */
export function buildArmature(preset: string, material: Material): Armature {
  return new Armature(rigById(preset), material);
}

/** A figure read from a rigged file, sharing the given material. */
export function importArmature(read: ReadRig, material: Material): Armature {
  return new Armature(read.rig, material, SCENE_SCALE, {
    geometry: read.mesh.geometry,
    boneOrder: read.mesh.skeleton.bones.map((b) => read.sourceNames
      ? Object.keys(read.sourceNames).find((k) => read.sourceNames[k] === b.name) ?? canonicalName(b.name)
      : canonicalName(b.name)),
  });
}
