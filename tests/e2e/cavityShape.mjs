// The cavity shading finds creases, not outlines (owner report, 2026-11-25:
// "it doesn't show in the cavities on the forehead (except at grazing
// angles) but it does show on the edge of the nose and the side of the eye
// ... it's more of an outline shader"). Each case builds its own geometry
// in the page (the sculpt's mesh hidden), draws it with the cavity off and
// on through the viewer's own still capture (the one Present's Save image
// takes), and reads the pixels.
//
//   - a groove carved across a sphere darkens at three zooms by a similar
//     amount, and in a capture at twice the image size;
//   - a cube floating in front of a sphere leaves everything undarkened:
//     the sphere's pixels along its silhouette, the model's edge against the
//     background (no halo), the cube itself;
//   - a smooth sphere and a flat-shaded low-poly one show no darkening;
//   - two cubes meeting at a right angle darken the inner corner;
//   - strength 0 is the cavity off; moving the sliders builds nothing;
//   - Softness smooths the shading (smaller steps from pixel to pixel across a groove) with the crease
//     still darkest in the middle, and brings no halo at an edge; a look saved without it loads with 0.
import { openSculpt } from './lib.mjs';

const frames = (page, n = 2) => page.evaluate((k) => window.__bozzetto.whenFramesDrawn(k), n);

/** Hide what the sculpt shows, and put the page's own geometry helpers on window.__cav. */
export const prepare = (page) =>
  page.evaluate(() => {
    const v = window.__bozzetto;
    v.setGround('none');
    v.setAO({ enabled: false });
    // The sculpt's own surface mesh, for its class and material (the ground's shadow catcher is no use).
    let Mesh = null;
    v.scene.traverse((o) => {
      if (!o.isMesh) return;
      if (!Mesh && !String(o.material?.type).startsWith('Shadow')) Mesh = o;
    });
    const sample = Mesh;
    if (!sample) throw new Error(`no surface mesh to copy the material of`);
    v.scene.traverse((o) => {
      if (o.isMesh) o.visible = false;
    });
    const Geometry = sample.geometry.constructor;
    const Attr = sample.geometry.attributes.position.constructor;
    // Drawn from both sides, so the winding of a hand-made face does not matter.
    const material = sample.material.clone();
    material.side = 2;
    const own = [];
    const add = (pos, index, flat = false) => {
      let g = new Geometry();
      g.setAttribute('position', new Attr(new Float32Array(pos), 3));
      if (index) g.setIndex(index);
      // Flat: every triangle apart, with its own face normal.
      if (flat) g = g.toNonIndexed();
      g.setAttribute('color', new Attr(new Float32Array(g.attributes.position.count * 3).fill(0.85), 3));
      g.computeVertexNormals();
      const m = new sample.constructor(g, material);
      m.frustumCulled = false;
      v.scene.add(m);
      own.push(m);
      return m;
    };
    /** A sphere of radius r at c, a groove (depth, width) round it along x at height 0 when asked. */
    const sphere = (c, r, groove, nu = 220, nv = 150, flat = false) => {
      const pos = [];
      for (let j = 0; j <= nv; j++) {
        const phi = (j / nv) * Math.PI;
        for (let i = 0; i <= nu; i++) {
          const th = (i / nu) * Math.PI * 2;
          const x = Math.sin(phi) * Math.cos(th);
          const y = Math.cos(phi);
          const z = Math.sin(phi) * Math.sin(th);
          const rr = r - (groove ? groove.depth * Math.exp(-(((y * r) / groove.width) ** 2)) : 0);
          pos.push(c[0] + x * rr, c[1] + y * rr, c[2] + z * rr);
        }
      }
      const idx = [];
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          const a = j * (nu + 1) + i;
          const b = a + nu + 1;
          idx.push(a, a + 1, b, a + 1, b + 1, b);
        }
      }
      return add(pos, idx, flat);
    };
    /** An axis-aligned cube, a centre and a half size, its faces apart (flat). */
    const cube = (c, h) => {
      const pos = [];
      for (const [x, y, z] of [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]]) pos.push(c[0] + x * h, c[1] + y * h, c[2] + z * h);
      const faces = [[1, 2, 6, 5], [0, 4, 7, 3], [3, 7, 6, 2], [0, 1, 5, 4], [4, 5, 6, 7], [0, 3, 2, 1]];
      const idx = [];
      for (const [a, b, d, e] of faces) idx.push(a, b, d, a, d, e);
      return add(pos, idx, true);
    };
    /** A flat-shaded low-poly sphere (sixteen by ten), the faces apart: every facet edge a convex ridge. */
    const lowPoly = (c, r) => sphere(c, r, null, 16, 10, true);
    window.__cav = {
      sphere,
      cube,
      lowPoly,
      clear() {
        for (const m of own.splice(0)) {
          v.scene.remove(m);
          m.geometry.dispose();
        }
      },
    };
  });

/** The camera: `dist` from the origin along +z, looking at the origin. */
export const view = (page, dist, at = [0, 0, 0]) =>
  page.evaluate(
    ([d, a]) => {
      const v = window.__bozzetto;
      v.controls.setState([a[0], a[1], a[2] + d], a);
      v.controls.haltOrbit?.();
    },
    [dist, at],
  );

/**
 * The picture at `ratio` device pixels to the CSS pixel, from the viewer's own capture, with the
 * cavity at `strength` and `radius`: its luminance (0 to 255) and size.
 */
const shot = (page, { strength, radius = 8, ratio = 1, softness = 0 }) =>
  page.evaluate(
    async ([s, r, k, f]) => {
      const v = window.__bozzetto;
      v.setSculptAO({ strength: s, radius: r, softness: f });
      await v.whenFramesDrawn(2);
      const { width, height } = v.beginStills(k);
      try {
        const c = document.createElement('canvas');
        c.width = width;
        c.height = height;
        const ctx = c.getContext('2d', { willReadFrequently: true });
        await v.drawStill(ctx, 1);
        const d = ctx.getImageData(0, 0, width, height).data;
        const lum = new Float32Array(width * height);
        for (let i = 0; i < lum.length; i++) lum[i] = Math.max(d[i * 4], d[i * 4 + 1], d[i * 4 + 2]);
        return { lum: Array.from(lum), width, height };
      } finally {
        v.endStills();
      }
    },
    [strength, radius, ratio, softness],
  );

/**
 * How far the cavity darkens, from the two pictures: the biggest drop in a pixel's level as a share of
 * what it was (pixels under 40 of 255 are left out, where one level is over 2%), how many pixels
 * dropped over 8%, the mean drop of those over 2%, the brightest picture's level, and the biggest drop of any pixel in levels of 255.
 */
const darkening = (off, on) => {
  let frac = 0;
  let count = 0;
  let where = [0, 0];
  let peak = 0;
  let abs = 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < off.lum.length; i++) {
    if (off.lum[i] > peak) peak = off.lum[i];
    abs = Math.max(abs, off.lum[i] - on.lum[i]);
    if (off.lum[i] < 40) continue;
    const d = (off.lum[i] - on.lum[i]) / off.lum[i];
    if (d > frac) {
      frac = d;
      where = [i % off.width, Math.floor(i / off.width)];
    }
    if (d > 0.08) count++;
    if (d > 0.02) {
      sum += d;
      n++;
    }
  }
  return { max: frac, frac, count, where, peak, abs, mean: n ? sum / n : 0 };
};

const pair = async (page, opts = {}) => {
  const off = await shot(page, { ...opts, strength: 0 });
  const on = await shot(page, { ...opts, strength: 1 });
  return darkening(off, on);
};

/**
 * How rough the darkening is: the steepest step between neighbouring pixels of (off - on) along one
 * column (the one where the darkening is greatest, unless `col` is given), as a share of its peak; and
 * the darkening (in levels) of each pixel of that column.
 */
const roughness = (off, on, col) => {
  const { width: w, height: h } = off;
  let x = col;
  if (x === undefined) {
    let best = -1;
    for (let i = 0; i < off.lum.length; i++) {
      const d = off.lum[i] - on.lum[i];
      if (d > best) {
        best = d;
        x = i % w;
      }
    }
  }
  const profile = [];
  for (let y = 0; y < h; y++) profile.push(Math.max(0, off.lum[y * w + x] - on.lum[y * w + x]));
  let peak = 0;
  let step = 0;
  for (let y = 0; y < h; y++) {
    peak = Math.max(peak, profile[y]);
    if (y) step = Math.max(step, Math.abs(profile[y] - profile[y - 1]));
  }
  return { rough: peak > 0 ? step / peak : Infinity, peak, profile, col: x };
};

const setup = async (page, base) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openSculpt(page, base);
  await prepare(page);
};

export const suites = {
  async cavityShape(page, base, t) {
    await setup(page, base);

    // A groove carved across a sphere (about 3 cm wide, 3 mm deep, 25 cm sphere): the same at three zooms and at twice the size.
    await page.evaluate(() => window.__cav.sphere([0, 0, 0], 0.125, { depth: 0.003, width: 0.015 }));
    const seen = [];
    for (const d of [0.9, 0.55, 0.35]) {
      await view(page, d);
      await frames(page);
      const m = await pair(page);
      seen.push(m);
      t.ok(m.frac > 0.1, `a carved groove darkens at ${d} m (by up to ${(m.frac * 100).toFixed(0)}%, ${m.mean > 0 ? (m.mean * 100).toFixed(0) : 0}% on average, ${m.count} pixels over 8%)`);
    }
    const hi = Math.max(...seen.map((m) => m.mean));
    const lo = Math.min(...seen.map((m) => m.mean));
    t.ok(lo > 0 && hi / lo < 2, `by a similar amount at the three zooms (on average over what it darkens ${seen.map((m) => (m.mean * 100).toFixed(0)).join(', ')}%: within a factor of two)`);
    await view(page, 0.55);
    await frames(page);
    const x1 = await pair(page, { ratio: 1 });
    const x2 = await pair(page, { ratio: 2 });
    t.ok(x1.mean > 0 && x2.mean / x1.mean < 2 && x1.mean / x2.mean < 2, `and in a capture at twice the image size (${(x1.mean * 100).toFixed(0)}% at 1x, ${(x2.mean * 100).toFixed(0)}% at 2x on average, peaks ${(x1.max * 100).toFixed(0)}% and ${(x2.max * 100).toFixed(0)}%)`);
    await page.evaluate(() => window.__cav.clear());

    // Softness: the same groove at 0 and at 1. The darkening steps less from pixel to pixel, the middle is still the darkest, and the flanks are not darker than the middle.
    await view(page, 0.9);
    await page.evaluate(() => window.__cav.sphere([0, 0, 0], 0.125, { depth: 0.003, width: 0.015 }));
    await frames(page);
    const flat = await shot(page, { strength: 0 });
    const hard = roughness(flat, await shot(page, { strength: 1, softness: 0 }));
    const soft = roughness(flat, await shot(page, { strength: 1, softness: 1 }), hard.col);
    t.ok(hard.peak >= 8 && soft.peak >= 3 && soft.rough < hard.rough * 0.8, `Softness 1 steps less from pixel to pixel across a groove (steepest step ${(soft.rough * 100).toFixed(0)}% of the peak, against ${(hard.rough * 100).toFixed(0)}% at 0; peaks ${soft.peak} and ${hard.peak} levels)`);
    const mid = hard.profile.indexOf(hard.peak);
    const around = (p, lo, hi) => {
      let m = 0;
      for (let y = mid + lo; y <= mid + hi; y++) m = Math.max(m, p[y] ?? 0);
      return m;
    };
    const centreLoss = around(soft.profile, -4, 4);
    const flankLoss = Math.max(around(soft.profile, -45, -30), around(soft.profile, 30, 45));
    t.ok(centreLoss >= 3 && centreLoss > flankLoss * 2, `at Softness 1 the groove is still darkest in the middle (${centreLoss} levels against ${flankLoss} on its flanks)`);
    const again0 = await shot(page, { strength: 1, softness: 0 });
    const was0 = await shot(page, { strength: 1, softness: 0, radius: 8 });
    let same0 = 0;
    for (let i = 0; i < again0.lum.length; i++) same0 = Math.max(same0, Math.abs(again0.lum[i] - was0.lum[i]));
    t.ok(same0 === 0, `Softness 0 draws the same twice (${same0} levels)`);
    await page.evaluate(() => window.__cav.clear());

    // A smooth sphere, and a flat-shaded low-poly one: no darkening (the model well inside the picture).
    await view(page, 1);
    await page.evaluate(() => window.__cav.sphere([0, 0, 0], 0.125));
    await frames(page);
    const smooth = await pair(page);
    t.ok(smooth.peak > 100 && smooth.frac < 0.02 && smooth.abs <= 5, `a smooth sphere reads no darkening (${(smooth.max * 100).toFixed(1)}%)`);
    await page.evaluate(() => {
      window.__cav.clear();
      window.__cav.lowPoly([0, 0, 0], 0.125);
    });
    await frames(page);
    const poly = await pair(page);
    t.ok(poly.peak > 100 && poly.frac < 0.02 && poly.abs <= 5, `a flat-shaded low-poly sphere shows no grid at its facet edges (${(poly.max * 100).toFixed(1)}%)`);
    await page.evaluate(() => window.__cav.clear());

    // A cube floating in front of a sphere: nothing along its silhouette, none round the model's edge.
    await view(page, 1);
    await page.evaluate(() => {
      window.__cav.sphere([0, 0, 0], 0.125);
      window.__cav.cube([0.04, 0.02, 0.2], 0.04);
    });
    await frames(page);
    const front = await pair(page);
    t.ok(front.peak > 100 && front.frac < 0.02 && front.abs <= 5, `a cube in front of a sphere leaves the sphere undarkened along its silhouette, and no halo at the model's edge (${(front.max * 100).toFixed(1)}%, at ${front.where})`);
    await page.evaluate(() => window.__cav.clear());

    await page.evaluate(() => {
      window.__cav.sphere([0, 0, 0], 0.125);
      window.__cav.cube([0.04, 0.02, 0.2], 0.04);
    });
    await view(page, 1);
    await frames(page);
    const softFront = await pair(page, { softness: 1 });
    t.ok(softFront.peak > 100 && softFront.frac < 0.02 && softFront.abs <= 5, `at Softness 1 too, no darkening along the silhouette of a cube in front, or round the model's edge (${(softFront.max * 100).toFixed(1)}%, at ${softFront.where})`);
    await page.evaluate(() => window.__cav.clear());

    // Two cubes meeting at a right angle: B stands beside A and a cube's depth nearer, so its side wall meets A's front face in an inner corner.
    await page.evaluate(() => {
      window.__cav.cube([0, 0, 0], 0.06);
      window.__cav.cube([0.12, 0, 0.06], 0.06);
      window.__bozzetto.controls.setState([-0.12, 0.2, 0.5], [0.06, 0, 0.06]);
    });
    await frames(page);
    const corner = await pair(page);
    t.ok(corner.frac > 0.1, `two cubes meeting at a right angle darken the inner corner (by ${(corner.max * 100).toFixed(0)}%, ${corner.count} pixels)`);
    await page.evaluate(() => window.__cav.clear());

    // Strength 0 is the cavity off, and the sliders build nothing.
    await view(page, 0.55);
    await page.evaluate(() => window.__cav.sphere([0, 0, 0], 0.125, { depth: 0.003, width: 0.015 }));
    await frames(page);
    const none = await shot(page, { strength: 0 });
    const off = await page.evaluate(async () => {
      const v = window.__bozzetto;
      v.setSculptAO({ strength: 0, radius: 8 });
      await v.whenFramesDrawn(2);
      return v.renderCounters();
    });
    const again = await shot(page, { strength: 0, radius: 3 });
    let diff = 0;
    for (let i = 0; i < none.lum.length; i++) diff = Math.max(diff, Math.abs(none.lum[i] - again.lum[i]));
    t.ok(diff <= 1, `strength 0 draws the same at any radius: the cavity off (${diff} levels)`);
    await shot(page, { strength: 2, radius: 8 });
    const c0 = await page.evaluate(() => window.__bozzetto.renderCounters());
    for (const [s, r, f] of [[1, 5, 0.2], [0.4, 12, 1], [2, 2, 0], [0, 8, 0.5], [0.9, 8, 0.3]]) {
      await page.evaluate(([a, b, c]) => window.__bozzetto.setSculptAO({ strength: a, radius: b, softness: c }), [s, r, f]);
      await frames(page);
    }
    const c1 = await page.evaluate(() => window.__bozzetto.renderCounters());
    t.ok(c1.nodeBuilds === c0.nodeBuilds && c1.programs === c0.programs && c1.pipelines === c0.pipelines, `moving Strength, Radius and Softness builds nothing (${JSON.stringify(c0)} then ${JSON.stringify(c1)})`);
    void off;

    // A look saved without Softness loads with 0, one with it keeps it.
    const loaded = await page.evaluate(async () => {
      const v = window.__bozzetto;
      v.setSculptAO({ softness: 0.7 });
      await v.applyLook({ sculptAO: { strength: 0.6, radius: 5 } });
      const old = v.getSculptAO();
      await v.applyLook({ sculptAO: { strength: 0.6, radius: 5, softness: 0.4 } });
      return { old, now: v.getSculptAO(), saved: v.getLook().sculptAO };
    });
    t.ok(loaded.old.softness === 0 && loaded.old.strength === 0.6 && loaded.old.radius === 5, `a look saved without Softness loads with 0 (${JSON.stringify(loaded.old)})`);
    t.ok(loaded.now.softness === 0.4 && loaded.saved.softness === 0.4, `a look with Softness keeps it, and saves it (${JSON.stringify(loaded.saved)})`);
  },
};
