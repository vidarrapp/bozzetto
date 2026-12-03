import type { Viewer } from '../viewer/Viewer';
import { deviceStore } from '../ui/deviceStorage';
import { BEHIND, cleanRotation, type Placement, type ReferenceBoard, type RefItem, type StoredCamera } from './board';
import { compactRange } from '../ui/Panel';
import { setSliderValue } from '../ui/sliderEntry';
import { Vector3 } from 'three';
import { drawLook } from './image';
import { OVERLAY_SLOTS, type OverlayPicture } from '../viewer/refBlend';

/**
 * What the board's pictures do on screen. A picture in the view is one
 * kind of thing: a floating picture with a place, a size, an opacity, a
 * blend mode, mirror and greyscale. Small in a corner at Normal is a
 * picture to glance at; fitted across the view at Multiply 30% is a film
 * to trace on. Several may be in the view at once. No picture is a page
 * element: the viewer draws them in its own frame, over the model after
 * tone mapping (up to four at once, the topmost) or, for Behind, under it,
 * so a browser's own compositing of page elements is never involved.
 *
 * Two layers sit in the view's own box. The picture layer is empty (it only
 * measures the view) and is never an input target (pointer-events none).
 * The chrome layer holds what arranging draws (an outline, corner marks
 * and a row of buttons per picture) and exists only while arranging; it
 * is the one thing that takes a pointer, and only on the pictures' own
 * frames, so the model around them is worked as always. Locking removes
 * it, and every picture is pass-through.
 */

const SHOW_KEY = 'bz.reference.show';
const BAR_BTN = 44;
/** The row under a picture: as wide as the picture, never narrower than this, and one finger tall. */
/** Opacity, in the row of icons to their right: the gap before it and its width. */
const BAR_GAP = 8;
const OPACITY_W = 168;
const EDGE = 4;
const MIN_W = 0.06;
const MAX_W = 6;

/** The names of the buttons in a picture's row, and what they do. */
export const FRAME_ACTIONS = [
  { id: 'lock', name: 'Lock', icon: 'fi-ss-lock' },
  { id: 'fit', name: 'Fit', icon: 'fi-ss-expand' },
  { id: 'flip', name: 'Flip', icon: 'fi-ss-reflect-horizontal' },
  { id: 'rotate90', name: 'Rotate 90°', icon: 'fi-ss-rotate-square' },
  { id: 'grey', name: 'Greyscale', icon: 'fi-ss-circle-half' },
  { id: 'remove', name: 'Remove from view', icon: 'fi-ss-cross-small' },
] as const;

/** The round knob outside a picture's top right corner that turns it; its name, as the row's buttons have theirs. */
export const ROTATE_NAME = 'Rotate';
/** The knob's centre stands this far out from the picture's top right corner on both axes, and its row keeps this far clear of the centre. */
const KNOB_OUT = 36;
const KNOB_CLEAR = 26;
/** A turn within this many degrees of a quarter turn lands on it. */
const SNAP_DEG = 4;
/** Two fingers must twist this far before the picture turns, so a plain pinch does not wobble it. */
const TWIST_DEAD_DEG = 3;

/** A point turned about the origin by degrees, clockwise on the screen (y runs down). */
function turned(x: number, y: number, deg: number): { x: number; y: number } {
  const a = (deg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: c * x - s * y, y: s * x + c * y };
}

/** An angle in degrees as the turn a picture is kept at: to a quarter turn within SNAP_DEG, to 15 degree steps with `fine` (Shift). */
export function snapRotation(deg: number, fine = false): number {
  const r = cleanRotation(deg);
  if (fine) return cleanRotation(Math.round(r / 15) * 15);
  const q = Math.round(r / 90) * 90;
  return Math.abs(r - q) <= SNAP_DEG ? cleanRotation(q) : r;
}

/** The smallest turn from one angle to another, from -180 up to 180 degrees. */
const angleBetween = (from: number, to: number): number => ((((to - from) % 360) + 540) % 360) - 180;

/** The box a turned picture covers (the smallest upright box around it). */
function turnedBounds(b: Box, rotation: number): Box {
  if (!rotation) return b;
  const a = (rotation * Math.PI) / 180;
  const c = Math.abs(Math.cos(a));
  const s = Math.abs(Math.sin(a));
  const width = b.width * c + b.height * s;
  const height = b.width * s + b.height * c;
  return { left: b.left + b.width / 2 - width / 2, top: b.top + b.height / 2 - height / 2, width, height };
}

/** A picture's box in the view, in the view's own pixels. */
interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The processed picture (mirrored, in greys), as every way of showing it draws it. */
class Pictures {
  private readonly cache = new Map<string, { key: string; canvas: HTMLCanvasElement }>();
  private readonly tokens = new Map<string, number>();

  async get(item: RefItem): Promise<HTMLCanvasElement | null> {
    const key = `${item.mirror ? 1 : 0}|${item.grey ? 1 : 0}|${item.blob.size}`;
    const have = this.cache.get(item.id);
    if (have && have.key === key) return have.canvas;
    const token = (this.tokens.get(item.id) ?? 0) + 1;
    this.tokens.set(item.id, token);
    const canvas = await drawLook(item.blob, item);
    if (this.tokens.get(item.id) !== token) return null; // a newer ask took over while this one decoded
    this.cache.set(item.id, { key, canvas });
    return canvas;
  }

  /** Forget pictures that are gone (their canvases are released with them). */
  keep(ids: Set<string>): void {
    for (const id of [...this.cache.keys()]) {
      if (!ids.has(id)) {
        this.cache.delete(id);
        this.tokens.delete(id);
      }
    }
  }

  reset(): void {
    this.cache.clear();
    this.tokens.clear();
  }
}

interface Rect {
  l: number;
  t: number;
  r: number;
  b: number;
}

const area = (a: Rect): number => (a.r - a.l) * (a.b - a.t);
const overlap = (a: Rect, b: Rect): number => Math.max(0, Math.min(a.r, b.r) - Math.max(a.l, b.l)) * Math.max(0, Math.min(a.b, b.b) - Math.max(a.t, b.t));

interface FrameEls {
  el: HTMLDivElement;
  bar: HTMLDivElement;
  buttons: Map<string, HTMLButtonElement>;
  /** Opacity, in the row to the right of the icons. */
  opacity: HTMLInputElement;
}

export class ReferenceView {
  private readonly pictures = new Pictures();
  private readonly layer: HTMLDivElement;
  private readonly chrome: HTMLDivElement;
  private readonly frames = new Map<string, FrameEls>();
  private showAll = readShow();
  private backdropActive = false;
  private presenting = false;
  private readonly offBoard: () => void;
  private readonly offPlace: () => void;
  private readonly ro: ResizeObserver | null;
  private readonly mo: MutationObserver | null;
  private relayout = 0;
  private renderToken = 0;

  private readonly onPresent = (e: Event): void => {
    this.presenting = !!(e as CustomEvent<{ active?: boolean }>).detail?.active;
    void this.render();
  };

  constructor(
    private readonly board: ReferenceBoard,
    private readonly viewer: Viewer,
  ) {
    const host = viewer.captureCanvas.parentElement ?? document.body;
    this.layer = document.createElement('div');
    this.layer.className = 'ref-layer';
    // Never an input target, whatever sits under it.
    this.layer.style.pointerEvents = 'none';
    this.layer.setAttribute('aria-hidden', 'true');
    this.chrome = document.createElement('div');
    this.chrome.className = 'ref-chrome';
    this.chrome.hidden = true;
    host.append(this.layer);
    // The chrome stands outside the viewer's own container, whose pointer handling would take a press first; it is kept over the view's box.
    document.body.appendChild(this.chrome);
    board.bindCamera(
      () => this.cameraNow(),
      (c) => this.cameraSet(c),
    );
    this.offBoard = board.onChange(() => void this.render());
    this.offPlace = board.onPlace(() => this.layout());
    window.addEventListener('bozzetto:present', this.onPresent);
    this.ro = typeof ResizeObserver === 'function' ? new ResizeObserver(() => this.layout()) : null;
    this.ro?.observe(viewer.captureCanvas);
    // A panel opening or closing changes what stands over the view: the rows are placed again, once a frame.
    this.mo = typeof MutationObserver === 'function' ? new MutationObserver(() => this.soon()) : null;
    this.mo?.observe(document.body, { attributes: true, subtree: true, attributeFilter: ['class', 'hidden'] });
    void this.render();
  }

  /** The pictures shown are read again (a camera was looked through, or tied). */
  refresh(): void {
    void this.render();
  }

  // --- what the menus and tests ask --------------------------------------

  /** The View menu's "References": the pictures in the view shown or hidden, all at once. */
  isShown(): boolean {
    return this.showAll;
  }

  setShown(on: boolean): void {
    if (on === this.showAll) return;
    this.showAll = on;
    try {
      deviceStore.set(SHOW_KEY, on ? 'on' : 'off');
    } catch {
      // A per-viewer convenience: not remembered with storage off.
    }
    void this.render();
  }

  /** The state the tests read: what is drawn where. */
  describe(): {
    shown: boolean;
    arranging: boolean;
    /** drawn: how each picture is drawn: 'over' (blended in the view's frame), 'behind' (under the model) or 'none' (more than the view blends at once). */
    pictures: { id: string; name: string; blend: string; opacity: number; drawn: 'over' | 'behind' | 'none' }[];
    behind: boolean;
  } {
    return {
      shown: this.showAll,
      arranging: this.board.isArranging(),
      behind: this.backdropActive,
      pictures: this.visibleItems().map((i) => ({ id: i.id, name: i.name, blend: i.blend, opacity: i.opacity, drawn: i.blend === BEHIND ? (this.backdropActive ? 'behind' : 'none') : this.blended.has(i.id) ? 'over' : 'none' })),
    };
  }

  // --- geometry -----------------------------------------------------------

  private viewRect(): { w: number; h: number; u: number } {
    const w = this.layer.clientWidth || this.viewer.captureCanvas.clientWidth || 1;
    const h = this.layer.clientHeight || this.viewer.captureCanvas.clientHeight || 1;
    return { w, h, u: Math.min(w, h) };
  }

  private boxOf(item: RefItem, place: Placement): Box {
    const v = this.viewRect();
    const width = place.w * v.u;
    const height = width * (item.height / item.width);
    return { left: v.w / 2 + place.x * v.u - width / 2, top: v.h / 2 + place.y * v.u - height / 2, width, height };
  }

  /** Where a picture goes when it is first put in the view: small, in the top left corner. */
  defaultPlace(item: RefItem): Placement {
    const v = this.viewRect();
    const wpx = Math.min(v.u * 0.42, v.w * 0.6);
    const hpx = wpx * (item.height / item.width);
    return { x: (-v.w / 2 + 16 + wpx / 2) / v.u, y: (-v.h / 2 + 60 + hpx / 2) / v.u, w: wpx / v.u };
  }

  /** The picture filling the view, its aspect kept (Fit); a turned picture's turned bounds fill it, and its turn stays. */
  fitPlace(item: RefItem): Placement {
    const v = this.viewRect();
    const rotation = item.place?.rotation ?? 0;
    const a = (rotation * Math.PI) / 180;
    const c = Math.abs(Math.cos(a));
    const s = Math.abs(Math.sin(a));
    const k = item.height / item.width;
    const wpx = Math.min(v.w / (c + k * s), v.h / (s + k * c));
    return { x: 0, y: 0, w: wpx / v.u, ...(rotation ? { rotation } : {}) };
  }

  private placeOf(item: RefItem): Placement {
    return item.place ?? this.defaultPlace(item);
  }

  /** The pictures in the view, lowest first, if the view shows them at all. */
  private visibleItems(): RefItem[] {
    return this.showAll && !this.presenting ? this.board.inView().filter((i) => this.board.shownNow(i.id)) : [];
  }

  /**
   * The pictures in the view with where each stands on the page (client
   * pixels), the one drawn lowest first. What a projection tool starts from.
   */
  picturesInView(): { item: RefItem; left: number; top: number; width: number; height: number; rotation: number }[] {
    const r = this.layer.getBoundingClientRect();
    return this.visibleItems().map((item) => {
      const place = this.placeOf(item);
      const b = this.boxOf(item, place);
      // left, top, width and height are the picture's box before it is turned (it turns about the box's centre).
      return { item, left: r.left + b.left, top: r.top + b.top, width: b.width, height: b.height, rotation: place.rotation ?? 0 };
    });
  }

  /**
   * The picture drawn topmost at a screen point (client coordinates), and
   * the pixel of its stored image under it: x and y in image pixels
   * (un-mirrored, as stored), u and v from 0 to 1 across it, v down. Null
   * when no picture in the view covers the point.
   */
  imageAt(clientX: number, clientY: number): { item: RefItem; x: number; y: number; u: number; v: number } | null {
    const all = this.picturesInView();
    for (let n = all.length - 1; n >= 0; n--) {
      const p = all[n];
      // The point in the picture's own frame: turned back about the centre.
      const l = turned(clientX - (p.left + p.width / 2), clientY - (p.top + p.height / 2), -p.rotation);
      let u = l.x / p.width + 0.5;
      const v = l.y / p.height + 0.5;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      if (p.item.mirror) u = 1 - u;
      const { item } = p;
      return { item, u, v, x: Math.min(item.width - 1, Math.floor(u * item.width)), y: Math.min(item.height - 1, Math.floor(v * item.height)) };
    }
    return null;
  }

  /** Whether a screen point is over the view itself (not over a panel or a menu). */
  isOverView(clientX: number, clientY: number): boolean {
    const r = this.viewer.captureCanvas.getBoundingClientRect();
    if (clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom) return false;
    // Not over an open panel, even where its box has no element (a gap between its rows).
    for (const panel of document.querySelectorAll('.panel:not(.panel--collapsed)')) {
      // A panel's root may be no box of its own: its tab and body are what cover the view.
      for (const part of [panel, ...Array.from(panel.children)]) {
        const pr = part.getBoundingClientRect();
        if (clientX >= pr.left && clientX <= pr.right && clientY >= pr.top && clientY <= pr.bottom) return false;
      }
    }
    const e = document.elementFromPoint(clientX, clientY);
    return !e || !e.closest('.panel, .file-menu, .float-window, .sculpt-toolbar, .bz-edge, .bz-strip');
  }

  /** Put a board picture in the view with its centre at a screen point (a drop), at the default size. */
  placeAt(id: string, clientX: number, clientY: number): boolean {
    const item = this.board.get(id);
    if (!item || !this.isOverView(clientX, clientY)) return false;
    const r = this.layer.getBoundingClientRect();
    const v = this.viewRect();
    const def = this.defaultPlace(item);
    this.showAll = true;
    this.board.putInView(id, { x: (clientX - r.left - v.w / 2) / v.u, y: (clientY - r.top - v.h / 2) / v.u, w: def.w });
    return true;
  }

  // --- camera ---------------------------------------------------------------

  private cameraNow(): StoredCamera {
    const c = this.viewer.getCameraState();
    const p = c.position;
    const t = c.target;
    return { position: [p[0], p[1], p[2]], target: [t[0], t[1], t[2]], focalLength: c.focalLength, ...(c.projection ? { projection: c.projection } : {}) };
  }

  private cameraSet(c: StoredCamera): void {
    // A locked camera in use keeps its view: the person is told, as for any move.
    if (this.viewer.refuseMove()) return;
    this.viewer.setFocalLength(c.focalLength);
    this.viewer.setCameraState(new Vector3(...c.position), new Vector3(...c.target));
  }

  // --- drawing ------------------------------------------------------------

  private async render(): Promise<void> {
    const token = ++this.renderToken;
    const items = this.visibleItems();
    // Pictures that never had a place get their first one (a corner), once.
    for (const i of items) if (!i.place) this.board.setPlace(i.id, this.defaultPlace(i));
    const canvases = new Map<string, HTMLCanvasElement>();
    for (const i of items) {
      const c = await this.pictures.get(i);
      if (token !== this.renderToken) return;
      if (c) canvases.set(i.id, c);
    }
    this.pictures.keep(new Set(this.board.list().map((i) => i.id)));

    // The pictures over the model: the viewer draws them in its own frame (viewer/refBlend.ts), the
    // topmost OVERLAY_SLOTS of them, lowest first. Behind is the one drawn under the model.
    let behind: RefItem | null = null;
    const over: { item: RefItem; canvas: HTMLCanvasElement }[] = [];
    const fresh = new Set(items.map((i) => i.id));
    for (const item of this.board.inView().filter((i) => fresh.has(i.id))) {
      const canvas = canvases.get(item.id);
      if (!canvas) continue;
      if (item.blend === BEHIND) {
        behind = item; // the topmost Behind is the one drawn behind the model
        continue;
      }
      over.push({ item, canvas });
    }
    this.overCanvases = new Map(over.map((o) => [o.item.id, o.canvas]));
    this.overIds = over.map((o) => o.item.id);
    this.pushOverlays();

    if (behind) {
      this.backdropActive = true;
      this.behindCanvas = canvases.get(behind.id) ?? null;
      this.viewer.setBackdrop(this.behindCanvas, behind.opacity, this.backdropRect(behind), this.turnOf(behind));
    } else if (this.backdropActive) {
      this.viewer.setBackdrop(null);
      this.backdropActive = false;
      this.behindCanvas = null;
    }

    this.syncFrames(items);
    this.layout();
  }

  private behindCanvas: HTMLCanvasElement | null = null;
  private overCanvases = new Map<string, HTMLCanvasElement>();
  private overIds: string[] = [];

  /** The pictures over the model, with where each stands now: uniforms in the viewer, no rebuild. */
  private pushOverlays(): void {
    const list: OverlayPicture[] = [];
    for (const id of this.overIds) {
      const item = this.board.get(id);
      const canvas = this.overCanvases.get(id);
      if (!item || !canvas || !this.visibleItems().includes(item)) continue;
      list.push({ canvas, opacity: item.opacity, mode: item.blend, rect: this.backdropRect(item), ...this.turnOf(item) });
    }
    this.viewer.setOverlays(list);
    this.blended = new Set(this.overIds.slice(-OVERLAY_SLOTS));
  }
  private blended = new Set<string>();

  /** How a picture is turned, as the viewer draws it: degrees, and the view's aspect (it turns in pixels). */
  private turnOf(item: RefItem): { rotation: number; aspect: number } {
    const v = this.viewRect();
    return { rotation: this.placeOf(item).rotation ?? 0, aspect: v.w / v.h };
  }

  private backdropRect(item: RefItem): { x: number; y: number; w: number; h: number } {
    const v = this.viewRect();
    const b = this.boxOf(item, this.placeOf(item));
    return { x: b.left / v.w, y: b.top / v.h, w: b.width / v.w, h: b.height / v.h };
  }

  private soon(): void {
    if (this.relayout || this.frames.size === 0) return;
    this.relayout = window.requestAnimationFrame(() => {
      this.relayout = 0;
      this.layout();
    });
  }

  /** Positions only (a drag, a resize of the view): no decoding, no rebuilding. */
  private layout(): void {
    const cr = this.viewer.captureCanvas.getBoundingClientRect();
    Object.assign(this.chrome.style, { left: `${cr.left}px`, top: `${cr.top}px`, width: `${cr.width}px`, height: `${cr.height}px` });
    const items = this.visibleItems();
    const v = this.viewRect();
    const obstacles = this.obstacles(cr);
    for (const item of items) {
      const place = this.placeOf(item);
      const b = this.boxOf(item, place);
      const rot = place.rotation ?? 0;
      // The row clears what the picture covers once turned.
      const tb = turnedBounds(b, rot);
      const f = this.frames.get(item.id);
      if (!f) continue;
      f.el.style.left = `${b.left}px`;
      f.el.style.top = `${b.top}px`;
      f.el.style.width = `${b.width}px`;
      f.el.style.height = `${b.height}px`;
      // The outline, the corner marks and the knob turn with the picture; the row stays level (below).
      f.el.style.transform = rot ? `rotate(${rot}deg)` : '';
      f.el.style.setProperty('--ref-turn', `${rot}deg`);
      // The row of tools goes where a finger can reach it: clear of the title strip, the tabs, an open panel, the tool bar and the transport.
      // Outside the picture when that is free, else inside its edge (over the picture), still the whole row.
      const barW = FRAME_ACTIONS.length * BAR_BTN + BAR_GAP + OPACITY_W;
      const barLeft = Math.min(Math.max(tb.left, EDGE), Math.max(EDGE, v.w - barW - EDGE));
      // This picture's own knob is something the row must not cover.
      const kc = turned(b.width / 2 + KNOB_OUT, -b.height / 2 - KNOB_OUT, rot);
      const knobBox: Rect = { l: b.left + b.width / 2 + kc.x - KNOB_CLEAR, t: b.top + b.height / 2 + kc.y - KNOB_CLEAR, r: b.left + b.width / 2 + kc.x + KNOB_CLEAR, b: b.top + b.height / 2 + kc.y + KNOB_CLEAR };
      const barBox = this.freest(
        [tb.top - BAR_BTN - EDGE, tb.top + EDGE, tb.top + tb.height - EDGE - BAR_BTN, tb.top + (tb.height - BAR_BTN) / 2].map((top) => ({ l: barLeft, t: top, r: barLeft + barW, b: top + BAR_BTN })),
        [...obstacles, knobBox],
        v,
      );
      // The frame's own border (1px) is outside the box its children are placed in.
      // The row is a child of the turned frame, so it is turned back about its own middle and set where that middle lands.
      const cx = b.left + b.width / 2;
      const cy = b.top + b.height / 2;
      const mid = turned(barBox.l + barW / 2 - cx, barBox.t + BAR_BTN / 2 - cy, -rot);
      f.bar.style.top = `${cy + mid.y - BAR_BTN / 2 - b.top - 1}px`;
      f.bar.style.left = `${cx + mid.x - barW / 2 - b.left - 1}px`;
      f.bar.style.transform = rot ? `rotate(${-rot}deg)` : '';
      f.bar.dataset.inside = barBox.t >= tb.top ? 'true' : 'false';
    }
    this.pushOverlays();
    if (this.backdropActive && this.behindCanvas) {
      const behind = [...items].reverse().find((i) => i.blend === BEHIND);
      if (behind) this.viewer.setBackdrop(this.behindCanvas, behind.opacity, this.backdropRect(behind), this.turnOf(behind));
    }
  }

  /** What stands over the view and would take a press first (in the view's pixels): the strip, the tabs, open panels, the tool bar, the transport, the edge buttons. */
  private obstacles(view: DOMRect): Rect[] {
    const out: Rect[] = [];
    const add = (el: Element): void => {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push({ l: r.left - view.left, t: r.top - view.top, r: r.right - view.left, b: r.bottom - view.top });
    };
    for (const el of document.querySelectorAll('.bz-strip, .panel > .panel__handle, .sculpt-toolbar, .bz-edge, .transport--shell, .float-window')) add(el);
    for (const panel of document.querySelectorAll('.panel:not(.panel--collapsed)')) for (const part of [panel, ...Array.from(panel.children)]) add(part);
    return out;
  }

  /** Of some places for a row, the first that is free of the obstacles and inside the view; else the one with least in the way. */
  private freest(cands: Rect[], obstacles: Rect[], v: { w: number; h: number }): Rect {
    let best = cands[0];
    let bestCost = Infinity;
    // Last resorts, only if every place beside or over the picture is in the way: just above or below what is in the way.
    const h = cands[0].b - cands[0].t;
    const extra: Rect[] = [];
    for (const o of obstacles) {
      if (o.r <= cands[0].l || o.l >= cands[0].r) continue;
      extra.push({ ...cands[0], t: o.t - h - EDGE, b: o.t - EDGE }, { ...cands[0], t: o.b + EDGE, b: o.b + EDGE + h });
    }
    for (const c of [...cands, ...extra]) {
      let cost = area(c) - overlap(c, { l: 0, t: 0, r: v.w, b: v.h });
      for (const o of obstacles) cost += overlap(c, o);
      if (cost < 0.5) return c;
      if (cost < bestCost) {
        best = c;
        bestCost = cost;
      }
    }
    return best;
  }

  // --- arranging ----------------------------------------------------------

  private syncFrames(items: RefItem[]): void {
    const arranging = this.board.isArranging() && this.showAll && !this.presenting;
    this.chrome.hidden = !arranging;
    const wanted = arranging ? new Set(items.map((i) => i.id)) : new Set<string>();
    for (const [id, f] of [...this.frames]) {
      if (!wanted.has(id)) {
        f.el.remove();
        this.frames.delete(id);
      }
    }
    for (const item of items) {
      if (!wanted.has(item.id)) continue;
      let f = this.frames.get(item.id);
      if (!f) {
        f = this.buildFrame(item.id);
        this.frames.set(item.id, f);
      }
      this.chrome.appendChild(f.el); // in order, so the topmost picture's frame is on top
      this.showValues(f, item);
    }
  }

  /** The picture's own values on its buttons and its Opacity. */
  private showValues(f: FrameEls, item: RefItem): void {
    f.buttons.get('flip')?.setAttribute('aria-pressed', String(item.mirror));
    f.buttons.get('grey')?.setAttribute('aria-pressed', String(item.grey));
    const want = Math.round(item.opacity * 100);
    // Not while a drag or a typed value is on it: that is the value being set.
    if (Number(f.opacity.value) !== want && document.activeElement !== f.opacity) setSliderValue(f.opacity, want);
  }

  private buildFrame(id: string): FrameEls {
    const el = document.createElement('div');
    el.className = 'ref-frame';
    el.dataset.id = id;
    for (const c of ['nw', 'ne', 'sw', 'se']) {
      const k = document.createElement('div');
      k.className = `ref-frame__corner ref-frame__corner--${c}`;
      k.dataset.corner = c;
      el.appendChild(k);
    }
    // The knob that turns the picture: outside the top right corner, so that corner keeps its own resize.
    const knob = document.createElement('div');
    knob.className = 'ref-frame__rotate';
    knob.dataset.tip = ROTATE_NAME;
    knob.title = ROTATE_NAME;
    knob.setAttribute('aria-label', ROTATE_NAME);
    knob.innerHTML = '<i class="fi fi-ss-rotate-right" aria-hidden="true"></i>';
    holdName(knob);
    el.appendChild(knob);
    const bar = document.createElement('div');
    bar.className = 'ref-frame__bar';
    const buttons = new Map<string, HTMLButtonElement>();
    for (const a of FRAME_ACTIONS) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `ref-frame__btn ref-frame__btn--${a.id}`;
      b.dataset.tip = a.name;
      b.title = a.name;
      b.setAttribute('aria-label', a.name);
      b.innerHTML = `<i class="fi ${a.icon}" aria-hidden="true"></i>`;
      holdName(b);
      b.addEventListener('click', () => this.act(a.id, id));
      buttons.set(a.id, b);
      bar.appendChild(b);
    }
    // One row of tools: the icons, then Opacity to their right. (The blend mode is chosen in the Reference panel.)
    const slider = compactRange('Opacity', 0, 100, 1, 100, (v) => this.board.setLook(id, { opacity: v / 100 }), { unit: ' %', limits: { min: 0, max: 100 } });
    slider.classList.add('ref-frame__opacity');
    const opacity = slider.querySelector('input[type=range]') as HTMLInputElement;
    bar.appendChild(slider);
    el.appendChild(bar);
    bindFrame(el, id, this);
    return { el, bar, buttons, opacity };
  }

  /** The buttons show the picture's values the moment one is tapped; render() follows with the pixels, which can take a while. */
  private showNow(id: string): void {
    const f = this.frames.get(id);
    const item = this.board.get(id);
    if (f && item) this.showValues(f, item);
  }

  private act(action: (typeof FRAME_ACTIONS)[number]['id'], id: string): void {
    const item = this.board.get(id);
    if (!item) return;
    switch (action) {
      case 'lock':
        this.board.setArranging(false);
        break;
      case 'fit':
        this.board.setPlace(id, this.fitPlace(item));
        break;
      case 'flip':
        this.board.setLook(id, { mirror: !item.mirror });
        this.showNow(id);
        break;
      case 'rotate90':
        this.setRotation(id, (this.placeOf(item).rotation ?? 0) + 90);
        break;
      case 'grey':
        this.board.setLook(id, { grey: !item.grey });
        this.showNow(id);
        break;
      case 'remove':
        this.board.takeOut(id);
        break;
    }
  }

  // --- what a frame's drags ask for -----------------------------------------

  /** @internal Used by the frame's pointer handling. */
  frameState(id: string): { item: RefItem; place: Placement; box: Box; view: { w: number; h: number; u: number } } | null {
    const item = this.board.get(id);
    if (!item) return null;
    const place = this.placeOf(item);
    return { item, place, box: this.boxOf(item, place), view: this.viewRect() };
  }

  /** @internal Move or size, kept within the view. */
  setPlace(id: string, place: Placement): void {
    const v = this.viewRect();
    const w = Math.min(MAX_W, Math.max(MIN_W, place.w));
    const x = Math.min(v.w / 2 / v.u, Math.max(-v.w / 2 / v.u, place.x));
    const y = Math.min(v.h / 2 / v.u, Math.max(-v.h / 2 / v.u, place.y));
    this.board.setPlace(id, { x, y, w, rotation: place.rotation });
  }

  /** Turn a picture about its centre to this many degrees clockwise (held to 0..360). */
  setRotation(id: string, degrees: number): void {
    const item = this.board.get(id);
    if (!item) return;
    this.board.setPlace(id, { ...this.placeOf(item), rotation: cleanRotation(degrees) });
  }

  dispose(): void {
    this.offBoard();
    this.offPlace();
    window.removeEventListener('bozzetto:present', this.onPresent);
    this.ro?.disconnect();
    this.mo?.disconnect();
    window.cancelAnimationFrame(this.relayout);
    if (this.backdropActive) this.viewer.setBackdrop(null);
    this.viewer.setOverlays([]);
    this.layer.remove();
    this.chrome.remove();
    this.pictures.reset();
  }
}

function readShow(): boolean {
  try {
    return deviceStore.get(SHOW_KEY) !== 'off';
  } catch {
    return true;
  }
}

/** A long press on a button shows its name (hover does, with a mouse). */
function holdName(btn: HTMLElement): void {
  let timer = 0;
  const clear = (): void => {
    window.clearTimeout(timer);
    btn.classList.remove('ref-frame__btn--tip');
  };
  btn.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    timer = window.setTimeout(() => btn.classList.add('ref-frame__btn--tip'), 450);
  });
  for (const t of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(t, () => window.setTimeout(clear, t === 'pointerup' ? 900 : 0));
}

/**
 * Move (one pointer: a finger, the mouse or the Pencil), scale and twist
 * (two pointers; the wheel scales), resize (a corner) and turn (the knob
 * outside the top right corner) one picture while arranging. The frame is
 * the only thing here that takes a pointer. The frame is turned with the
 * picture (a CSS turn), so what is under a pointer is the turned shape.
 */
function bindFrame(el: HTMLElement, id: string, view: ReferenceView): void {
  const pointers = new Map<number, { x: number; y: number }>();
  let move: { id: number; dx: number; dy: number } | null = null;
  let resize: { id: number; sx: number; sy: number; ax: number; ay: number } | null = null;
  let pinch: { dist: number; angle: number; w: number; rot: number; lx: number; ly: number } | null = null;
  let spin: { id: number; a0: number; r0: number; cx: number; cy: number; x0: number; y0: number; moved: boolean } | null = null;
  let lastKnob = { t: 0, x: 0, y: 0 };
  const knobEl = el.querySelector('.ref-frame__rotate') as HTMLElement | null;
  const root = (): { left: number; top: number } => {
    const r = (el.parentElement as HTMLElement).getBoundingClientRect();
    return { left: r.left, top: r.top };
  };
  const centreOf = (b: Box): { x: number; y: number } => ({ x: b.left + b.width / 2, y: b.top + b.height / 2 });
  const degrees = (dy: number, dx: number): number => (Math.atan2(dy, dx) * 180) / Math.PI;
  const startPinch = (): void => {
    const st = view.frameState(id);
    if (pointers.size === 2 && st) {
      const [a, b] = [...pointers.values()];
      const o = root();
      const c = centreOf(st.box);
      const rot = st.place.rotation ?? 0;
      // The picture's point under the fingers' middle, in its own frame (in widths), is what stays under it.
      const l = turned((a.x + b.x) / 2 - o.left - c.x, (a.y + b.y) / 2 - o.top - c.y, -rot);
      pinch = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, angle: degrees(b.y - a.y, b.x - a.x), w: st.box.width, rot, lx: l.x / st.box.width, ly: l.y / st.box.width };
      move = null;
      resize = null;
      spin = null;
      knobEl?.classList.remove('ref-frame__rotate--on');
    } else {
      pinch = null;
    }
  };
  /** Set the picture by its centre, width and (if given) turn, in the view's pixels. */
  const put = (cx: number, cy: number, width: number, rotation?: number): void => {
    const st = view.frameState(id);
    if (!st) return;
    const v = st.view;
    view.setPlace(id, { x: (cx - v.w / 2) / v.u, y: (cy - v.h / 2) / v.u, w: width / v.u, rotation: rotation ?? st.place.rotation });
  };
  // No callout, scroll or zoom from a finger on the picture. Not on its row
  // of buttons or the row under it, which sit inside the frame: a cancelled
  // touchstart there means no click follows, and the buttons did nothing
  // under a finger or the Pencil.
  el.addEventListener(
    'touchstart',
    (e) => {
      if ((e.target as Element).closest('.ref-frame__bar')) return;
      e.preventDefault();
    },
    { passive: false },
  );
  el.addEventListener('pointerdown', (e) => {
    const target = e.target as Element;
    if (target.closest('.ref-frame__bar')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // A synthetic pointer has nothing to capture.
    }
    const o = root();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const st = view.frameState(id);
    if (!st) return;
    const corner = (target.closest('.ref-frame__corner') as HTMLElement | null)?.dataset.corner;
    const onKnob = !!target.closest('.ref-frame__rotate');
    const c = centreOf(st.box);
    const rot = st.place.rotation ?? 0;
    if (pointers.size === 1 && onKnob) {
      // A second tap close after the first sets the picture upright again.
      const now = performance.now();
      if (now - lastKnob.t < 450 && Math.hypot(e.clientX - lastKnob.x, e.clientY - lastKnob.y) < 30) {
        lastKnob = { t: 0, x: 0, y: 0 };
        view.setRotation(id, 0);
        move = null;
        resize = null;
        spin = null;
        return;
      }
      lastKnob = { t: now, x: e.clientX, y: e.clientY };
      spin = { id: e.pointerId, a0: degrees(e.clientY - o.top - c.y, e.clientX - o.left - c.x), r0: rot, cx: c.x, cy: c.y, x0: e.clientX, y0: e.clientY, moved: false };
      knobEl?.classList.add('ref-frame__rotate--on');
      move = null;
      resize = null;
    } else if (pointers.size === 1 && corner) {
      // The opposite corner stays where it is, in the picture's own (turned) frame.
      const sx = corner.includes('w') ? -1 : 1;
      const sy = corner.includes('n') ? -1 : 1;
      const far = turned((-sx * st.box.width) / 2, (-sy * st.box.height) / 2, rot);
      resize = { id: e.pointerId, sx, sy, ax: c.x + far.x, ay: c.y + far.y };
      move = null;
    } else if (pointers.size === 1) {
      move = { id: e.pointerId, dx: e.clientX - o.left - c.x, dy: e.clientY - o.top - c.y };
    }
    startPinch();
  });
  el.addEventListener('pointermove', (e) => {
    if (!pointers.has(e.pointerId)) return;
    e.preventDefault();
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const o = root();
    if (pointers.size === 2 && pinch) {
      const [a, b] = [...pointers.values()];
      const w = (pinch.w * (Math.hypot(a.x - b.x, a.y - b.y) || 1)) / pinch.dist;
      // The twist counts past a small dead zone; it lands on a quarter turn within a few degrees.
      const d = angleBetween(pinch.angle, degrees(b.y - a.y, b.x - a.x));
      const twist = Math.sign(d) * Math.max(0, Math.abs(d) - TWIST_DEAD_DEG);
      const rot = snapRotation(pinch.rot + twist);
      const off = turned(pinch.lx * w, pinch.ly * w, rot);
      put((a.x + b.x) / 2 - o.left - off.x, (a.y + b.y) / 2 - o.top - off.y, w, rot);
    } else if (spin && e.pointerId === spin.id) {
      if (!spin.moved && Math.hypot(e.clientX - spin.x0, e.clientY - spin.y0) < 4) return;
      spin.moved = true;
      const ang = degrees(e.clientY - o.top - spin.cy, e.clientX - o.left - spin.cx);
      view.setRotation(id, snapRotation(spin.r0 + angleBetween(spin.a0, ang), e.shiftKey));
    } else if (resize && e.pointerId === resize.id) {
      const st = view.frameState(id);
      if (!st) return;
      const rot = st.place.rotation ?? 0;
      const v = turned(e.clientX - o.left - resize.ax, e.clientY - o.top - resize.ay, -rot);
      const w = Math.max(24, Math.abs(v.x));
      const h = w * (st.item.height / st.item.width);
      const near = turned((resize.sx * w) / 2, (resize.sy * h) / 2, rot);
      put(resize.ax + near.x, resize.ay + near.y, w);
    } else if (move && e.pointerId === move.id) {
      const st = view.frameState(id);
      if (!st) return;
      put(e.clientX - o.left - move.dx, e.clientY - o.top - move.dy, st.box.width);
    }
  });
  const up = (e: PointerEvent): void => {
    if (!pointers.delete(e.pointerId)) return;
    if (el.hasPointerCapture(e.pointerId)) el.releasePointerCapture(e.pointerId);
    if (move?.id === e.pointerId) move = null;
    if (resize?.id === e.pointerId) resize = null;
    if (spin?.id === e.pointerId) {
      spin = null;
      knobEl?.classList.remove('ref-frame__rotate--on');
    }
    startPinch();
    // One finger left of a pinch carries on as a drag from where it is.
    if (pointers.size === 1 && !move && !resize && !spin) {
      const st = view.frameState(id);
      const [[pid, p]] = [...pointers.entries()];
      const o = root();
      if (st) {
        const c = centreOf(st.box);
        move = { id: pid, dx: p.x - o.left - c.x, dy: p.y - o.top - c.y };
      }
    }
  };
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener(
    'wheel',
    (e) => {
      if ((e.target as Element).closest('.ref-frame__opacity')) return;
      e.preventDefault();
      const st = view.frameState(id);
      if (!st) return;
      const o = root();
      const k = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
      const px = e.clientX - o.left;
      const py = e.clientY - o.top;
      const c = centreOf(st.box);
      put(px - (px - c.x) * k, py - (py - c.y) * k, st.box.width * k);
    },
    { passive: false },
  );
}
