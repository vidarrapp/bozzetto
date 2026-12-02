import { Vector3 } from 'three';
import type { Viewer } from '../../viewer/Viewer';
import { isLocalId, localTypeOf, type AnyLightId, type LightId, type LightPose, type SpotId } from '../../viewer/Lighting';
import { MARKER_MARGIN, MARKER_REACH } from './LightMarkers';

/** A press this close to a handle, in CSS pixels, is on it: a 44 px target for a finger and the Pencil. */
export const HANDLE_REACH_PX = 22;
/** An axis arrow's length on screen, and where it starts from the lamp. */
const ARROW_PX = 66;
const ARROW_FROM_PX = 22;
/** An axis seen nearly end on is not drawn: its arrow would be too short to grab. */
const END_ON = 0.22;
const RING = 14;
const AIM_RING = 12;
const QUIET = '#e5e5e5';
const HALO = 'rgba(0, 0, 0, 0.45)';
const AXES: Array<[number, number, number]> = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];
const AXIS_NAMES = ['x', 'y', 'z'];

type Grab =
  | { kind: 'axis'; id: SpotId; axis: number; dir: Vector3; start: Vector3; t0: number }
  | { kind: 'aim'; id: SpotId; start: Vector3; normal: Vector3; hit0: Vector3 }
  | { kind: 'turn'; id: LightId; last: Vector3 };

/** One handle of the picked light, in client pixels. */
interface Handle {
  name: string;
  x: number;
  y: number;
  /** An arrow's far end: the handle is the segment from (x, y) to here; a ring or marker has none. */
  toX?: number;
  toY?: number;
}

/**
 * The handles of the light Present has picked, the way the lamps and the
 * markers are drawn: on a 2D canvas over the view, never in a render pass,
 * so they cost no shader or pipeline, cast nothing, and no picture, look,
 * turntable or thumbnail holds them. A spot shows three axis arrows at its
 * lamp and a ring at its aim point; Key, Fill and Rim show their marker
 * (the one LightMarkers draws), ringed, which turns the light around the
 * model when dragged. Each drag is one undo step (the hooks say what to do
 * with the before and after), and a press on a handle is never a sculpt, an
 * orbit or a pick: the input shell gives it first.
 */
export class LightHandles {
  private readonly root: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private seen = '';
  private grab: Grab | null = null;
  private before: LightPose | null = null;
  private liveName = '';
  private readonly pos = new Vector3();
  private readonly aim = new Vector3();
  private readonly centre = new Vector3();
  private readonly dir = new Vector3();
  private readonly at = new Vector3();
  private readonly origin = new Vector3();
  private readonly ray = new Vector3();
  private readonly tmp = new Vector3();
  private readonly tmp2 = new Vector3();

  constructor(
    private readonly viewer: Viewer,
    private readonly hooks: {
      /** Present is up: nothing is drawn or grabbed otherwise. */
      presenting(): boolean;
      /** L is held or armed: a drag moves the light the other way. */
      moving(): boolean;
      /** The light a drag moves. */
      picked(): AnyLightId;
      /** The light is there and on. */
      usable(id: AnyLightId): boolean;
      /** The light moved under a drag: sliders follow, the look is kept. */
      live(id: AnyLightId): void;
      /** A drag ended having moved the light: one undo step. */
      commit(id: AnyLightId, before: LightPose, after: LightPose): void;
    },
  ) {
    this.root = document.createElement('div');
    this.root.className = 'light-handles';
    this.canvas = document.createElement('canvas');
    this.root.appendChild(this.canvas);
    document.body.appendChild(this.root);
  }

  dispose(): void {
    this.root.remove();
  }

  isDragging(): boolean {
    return this.grab !== null;
  }

  private active(): AnyLightId | null {
    if (!this.hooks.presenting() || this.hooks.moving()) return null;
    const id = this.hooks.picked();
    return this.hooks.usable(id) ? id : null;
  }

  private rect(): DOMRect {
    return this.viewer.captureCanvas.getBoundingClientRect();
  }

  private toClient(world: Vector3, r: DOMRect): [number, number] | null {
    const p = this.at.copy(world).project(this.viewer.camera);
    if (!(p.z >= -1 && p.z <= 1)) return null;
    return [r.left + (p.x * 0.5 + 0.5) * r.width, r.top + (-p.y * 0.5 + 0.5) * r.height];
  }

  /** The ray under a client point, from the camera: origin and unit direction. */
  private rayAt(x: number, y: number, r: DOMRect): void {
    const cam = this.viewer.camera;
    cam.updateMatrixWorld();
    this.origin.setFromMatrixPosition(cam.matrixWorld);
    this.ray.set(((x - r.left) / r.width) * 2 - 1, -(((y - r.top) / r.height) * 2 - 1), 0.5).unproject(cam).sub(this.origin).normalize();
  }

  /** The three axes of a spot's own frame in the world: the sliders' X, Y and Z, turned by the rig slider. */
  private axisDir(i: number, out: Vector3): Vector3 {
    const a = (this.viewer.lighting.getRigRotation() * Math.PI) / 180;
    const [x, y, z] = AXES[i];
    return out.set(x * Math.cos(a) + z * Math.sin(a), y, -x * Math.sin(a) + z * Math.cos(a));
  }

  /** Where the picked directional light's marker is, in client pixels (kept inside the view as LightMarkers keeps it). */
  private markerAt(id: LightId, r: DOMRect, world?: Vector3): [number, number] | null {
    const lighting = this.viewer.lighting;
    const radius = lighting.subjectSphere(this.centre);
    lighting.directionOf(id, this.dir);
    const w = (world ?? this.tmp2).copy(this.dir).multiplyScalar(radius * MARKER_REACH).add(this.centre);
    const raw = this.toClient(w, r);
    if (!raw) return null;
    return [Math.min(r.left + r.width - MARKER_MARGIN, Math.max(r.left + MARKER_MARGIN, raw[0])), Math.min(r.top + r.height - MARKER_MARGIN, Math.max(r.top + MARKER_MARGIN, raw[1]))];
  }

  /** The handles of the picked light now. */
  private handles(id: AnyLightId, r: DOMRect): Handle[] {
    const out: Handle[] = [];
    if (isLocalId(id)) {
      if (!this.viewer.lighting.spotPlacement(id, this.pos, this.aim)) return out;
      const p = this.toClient(this.pos, r);
      // A point has no aim: its handle is the three arrows alone.
      const a = localTypeOf(id) === 'point' ? null : this.toClient(this.aim, r);
      if (a) out.push({ name: 'aim', x: a[0], y: a[1] });
      if (!p) return out;
      // The step a unit of the axis is measured over: a tenth of the lamp's distance, so the arrow's length does not depend on the zoom.
      const cam = this.viewer.camera;
      const step = Math.max(this.pos.distanceTo(cam.position) * 0.1, 1e-3);
      const full = (r.height / 2 / Math.tan((cam.fov * Math.PI) / 360)) * 0.1;
      for (let i = 0; i < 3; i++) {
        const q = this.toClient(this.tmp.copy(this.pos).addScaledVector(this.axisDir(i, this.tmp2), step), r);
        if (!q) continue;
        const dx = q[0] - p[0];
        const dy = q[1] - p[1];
        const len = Math.hypot(dx, dy);
        if (len < full * END_ON) continue;
        out.push({ name: AXIS_NAMES[i], x: p[0] + (dx / len) * ARROW_FROM_PX, y: p[1] + (dy / len) * ARROW_FROM_PX, toX: p[0] + (dx / len) * ARROW_PX, toY: p[1] + (dy / len) * ARROW_PX });
      }
      return out;
    }
    const m = this.markerAt(id as LightId, r);
    if (m) out.push({ name: 'marker', x: m[0], y: m[1] });
    return out;
  }

  private distTo(h: Handle, x: number, y: number): number {
    if (h.toX === undefined || h.toY === undefined) return Math.hypot(x - h.x, y - h.y);
    const sx = h.toX - h.x;
    const sy = h.toY - h.y;
    const t = Math.max(0, Math.min(1, ((x - h.x) * sx + (y - h.y) * sy) / (sx * sx + sy * sy)));
    return Math.hypot(x - (h.x + sx * t), y - (h.y + sy * t));
  }

  /** The handle under a client point, if any: the nearest within a finger's reach. */
  handleAt(x: number, y: number): string | null {
    const id = this.active();
    if (!id) return null;
    let best: string | null = null;
    let bestPx = HANDLE_REACH_PX;
    for (const h of this.handles(id, this.rect())) {
      const d = this.distTo(h, x, y);
      if (d <= bestPx) {
        bestPx = d;
        best = h.name;
      }
    }
    return best;
  }

  /** A press: begins a drag if it is on a handle of the picked light. True when it did. */
  press(x: number, y: number): boolean {
    const id = this.active();
    const name = id ? this.handleAt(x, y) : null;
    if (!id || !name || this.grab) return false;
    const lighting = this.viewer.lighting;
    const r = this.rect();
    this.rayAt(x, y, r);
    if (isLocalId(id)) {
      if (!lighting.spotPlacement(id, this.pos, this.aim)) return false;
      if (name === 'aim') {
        if (localTypeOf(id) === 'point') return false;
        const normal = this.viewer.camera.getWorldDirection(new Vector3());
        const hit = this.planeHit(this.aim, normal);
        if (!hit) return false;
        this.grab = { kind: 'aim', id, start: this.aim.clone(), normal, hit0: hit };
      } else {
        const axis = AXIS_NAMES.indexOf(name);
        const dir = this.axisDir(axis, new Vector3());
        const t = this.alongAxis(this.pos, dir);
        if (t === null) return false;
        this.grab = { kind: 'axis', id, axis, dir, start: this.pos.clone(), t0: t };
      }
    } else {
      lighting.subjectSphere(this.centre);
      lighting.directionOf(id as LightId, this.dir);
      this.grab = { kind: 'turn', id: id as LightId, last: this.dir.clone() };
    }
    this.before = lighting.lightPose(id);
    this.liveName = name;
    this.seen = '';
    return true;
  }

  /** The drag: the light follows the pointer. */
  move(x: number, y: number): void {
    const g = this.grab;
    if (!g) return;
    const lighting = this.viewer.lighting;
    this.rayAt(x, y, this.rect());
    if (g.kind === 'axis') {
      const t = this.alongAxis(g.start, g.dir);
      if (t === null) return;
      lighting.placeSpotFromWorld(g.id, this.tmp.copy(g.start).addScaledVector(g.dir, t - g.t0), null);
    } else if (g.kind === 'aim') {
      const hit = this.planeHit(g.start, g.normal);
      if (!hit) return;
      lighting.placeSpotFromWorld(g.id, null, hit.sub(g.hit0).add(g.start));
    } else {
      const radius = lighting.subjectSphere(this.centre);
      const dir = this.onSphere(this.centre, radius * MARKER_REACH, g.last);
      g.last.copy(dir);
      lighting.aimLightFromWorld(g.id, dir);
    }
    this.hooks.live(g.id);
  }

  /** The press is up: a light that moved is one undo step. */
  release(): void {
    const g = this.grab;
    this.grab = null;
    this.seen = '';
    if (!g) return;
    const before = this.before;
    this.before = null;
    const after = this.viewer.lighting.lightPose(g.id);
    if (!before || !after || JSON.stringify(before) === JSON.stringify(after)) return;
    this.hooks.commit(g.id, before, after);
  }

  /** The parameter along the line (from, dir) that is nearest the pointer's ray; null when the two run together. */
  private alongAxis(from: Vector3, dir: Vector3): number | null {
    const w = this.tmp.copy(from).sub(this.origin);
    const b = dir.dot(this.ray);
    const denom = 1 - b * b;
    if (denom < 1e-4) return null;
    return (b * this.ray.dot(w) - dir.dot(w)) / denom;
  }

  /** Where the pointer's ray meets the plane through `point` with this normal. */
  private planeHit(point: Vector3, normal: Vector3): Vector3 | null {
    const d = normal.dot(this.ray);
    if (Math.abs(d) < 1e-6) return null;
    const t = normal.dot(this.tmp.copy(point).sub(this.origin)) / d;
    return this.ray.clone().multiplyScalar(t).add(this.origin);
  }

  /**
   * The direction from `centre` the pointer's ray points a sphere's surface
   * at: the side of the sphere nearer the last direction when the ray goes
   * through it, and the sphere's edge as seen from here when it misses.
   */
  private onSphere(centre: Vector3, radius: number, last: Vector3): Vector3 {
    const oc = this.tmp.copy(this.origin).sub(centre);
    const b = oc.dot(this.ray);
    const c = oc.lengthSq() - radius * radius;
    const disc = b * b - c;
    if (disc >= 0) {
      const s = Math.sqrt(disc);
      const near = this.ray.clone().multiplyScalar(-b - s).add(this.origin).sub(centre).normalize();
      const far = this.ray.clone().multiplyScalar(-b + s).add(this.origin).sub(centre).normalize();
      return near.dot(last) >= far.dot(last) ? near : far;
    }
    const closest = this.ray.clone().multiplyScalar(-b).add(this.origin).sub(centre);
    return closest.lengthSq() < 1e-12 ? last.clone() : closest.normalize();
  }

  /** Once a frame, after the view's camera and the light rig have moved for it. */
  tick(): void {
    const id = this.active();
    if (!id) {
      if (this.seen !== '') this.clear();
      return;
    }
    const cam = this.viewer.camera;
    cam.updateMatrixWorld();
    const r = this.rect();
    const handles = this.handles(id, r);
    const parts: Array<number | string> = [id, this.grab ? this.liveName : '', r.left, r.top, r.width, r.height, window.devicePixelRatio, ...cam.matrixWorld.elements, ...cam.projectionMatrix.elements];
    for (const h of handles) parts.push(h.name, Math.round(h.x * 4), Math.round(h.y * 4), Math.round((h.toX ?? 0) * 4), Math.round((h.toY ?? 0) * 4));
    const sig = parts.join(',');
    if (sig === this.seen) return;
    this.seen = sig;
    this.draw(r, id, handles);
  }

  private clear(): void {
    this.seen = '';
    this.root.dataset.shown = '';
    this.canvas.getContext('2d')?.clearRect(0, 0, this.canvas.width, this.canvas.height);
  }

  /** For the tests: the handles drawn now, with their client positions. */
  describe(): Array<{ name: string; x: number; y: number }> {
    const id = this.active();
    if (!id || !this.root.dataset.shown) return [];
    return this.handles(id, this.rect()).map((h) => ({ name: h.name, x: h.toX === undefined ? h.x : (h.x + h.toX) / 2, y: h.toY === undefined ? h.y : (h.y + h.toY) / 2 }));
  }

  /** For the tests: where an arrow's tip or a ring's middle is. */
  tipOf(name: string): { x: number; y: number } | null {
    const id = this.active();
    if (!id) return null;
    const h = this.handles(id, this.rect()).find((q) => q.name === name);
    return h ? { x: h.toX ?? h.x, y: h.toY ?? h.y } : null;
  }

  private draw(r: DOMRect, id: AnyLightId, handles: Handle[]): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cw = Math.max(1, Math.round(w * dpr));
    const ch = Math.max(1, Math.round(h * dpr));
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const style = getComputedStyle(this.root);
    const orange = style.getPropertyValue('--bz-orange').trim() || '#ff5a1f';
    const quiet = style.getPropertyValue('--bz-text').trim() || QUIET;
    const hot = (name: string): boolean => this.grab !== null && this.liveName === name;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const stroke = (colour: string, width: number): void => {
      ctx.strokeStyle = HALO;
      ctx.lineWidth = width + 2.5;
      ctx.stroke();
      ctx.strokeStyle = colour;
      ctx.lineWidth = width;
      ctx.stroke();
    };
    if (isLocalId(id)) {
      const lamp = this.viewer.lighting.spotPlacement(id, this.pos, this.aim) ? this.toClient(this.pos, r) : null;
      const aimAt = localTypeOf(id) === 'point' ? null : this.toClient(this.aim, r);
      // A faint line from the lamp to its aim.
      if (lamp && aimAt) {
        ctx.beginPath();
        ctx.setLineDash([4, 5]);
        ctx.moveTo(lamp[0], lamp[1]);
        ctx.lineTo(aimAt[0], aimAt[1]);
        ctx.globalAlpha = 0.55;
        stroke(quiet, 1);
        ctx.globalAlpha = 1;
        ctx.setLineDash([]);
      }
    }
    for (const hd of handles) {
      const colour = hot(hd.name) ? orange : quiet;
      if (hd.toX !== undefined && hd.toY !== undefined) {
        const ux = hd.toX - hd.x;
        const uy = hd.toY - hd.y;
        const len = Math.hypot(ux, uy) || 1;
        const nx = ux / len;
        const ny = uy / len;
        // The shaft from the lamp, then a small head at the tip.
        ctx.beginPath();
        ctx.moveTo(hd.x - nx * ARROW_FROM_PX * 0.55, hd.y - ny * ARROW_FROM_PX * 0.55);
        ctx.lineTo(hd.toX, hd.toY);
        stroke(colour, 2.5);
        ctx.beginPath();
        ctx.moveTo(hd.toX + nx * 7, hd.toY + ny * 7);
        ctx.lineTo(hd.toX - nx * 5 - ny * 6, hd.toY - ny * 5 + nx * 6);
        ctx.lineTo(hd.toX - nx * 5 + ny * 6, hd.toY - ny * 5 - nx * 6);
        ctx.closePath();
        ctx.fillStyle = colour;
        ctx.fill();
        stroke(colour, 1.5);
        ctx.font = '600 11px sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = colour;
        ctx.strokeStyle = HALO;
        ctx.lineWidth = 3;
        ctx.strokeText(hd.name.toUpperCase(), hd.toX + nx * 17, hd.toY + ny * 17);
        ctx.fillText(hd.name.toUpperCase(), hd.toX + nx * 17, hd.toY + ny * 17);
      } else if (hd.name === 'aim') {
        // A ring with a cross: where the cone points.
        ctx.beginPath();
        ctx.arc(hd.x, hd.y, AIM_RING, 0, Math.PI * 2);
        stroke(colour, 2);
        ctx.beginPath();
        ctx.moveTo(hd.x - 5, hd.y);
        ctx.lineTo(hd.x + 5, hd.y);
        ctx.moveTo(hd.x, hd.y - 5);
        ctx.lineTo(hd.x, hd.y + 5);
        stroke(colour, 1.5);
      } else {
        // The light's marker: a disc in the picked colour with a ring round it that says it can be taken.
        ctx.beginPath();
        ctx.arc(hd.x, hd.y, 9, 0, Math.PI * 2);
        ctx.fillStyle = orange;
        ctx.fill();
        ctx.beginPath();
        ctx.arc(hd.x, hd.y, RING, 0, Math.PI * 2);
        stroke(hot(hd.name) ? orange : quiet, 2);
      }
    }
    // For the tests: what is drawn.
    this.root.dataset.shown = handles.length ? `${id}:${handles.map((q) => q.name).join(',')}` : '';
  }
}

