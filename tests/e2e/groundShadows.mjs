// Shadows on the ground (owner report, 2026-12-23): on Floor a long shadow was cut along a straight line,
// with a faint line running on across the floor beside it, and on Shadow the shadow was gone just past
// the feet. The subject here is a tall narrow one, 40 by 180 cm, whose shadow under a low key is long.
//
// Each picture is read as the difference between two frames, the key's shadow on and off (its intensity,
// a uniform), at every floor pixel the subject does not hide; where the shadow belongs is worked out from
// the light and the subject's shape. So:
//
// groundShadowKeys, groundShadowViews: the shadow is as deep a share of the floor's own colour all the way
//   out to where the floor has faded, and nothing is darkened where no shadow belongs: at any key height,
//   near, far and close up, with the floor held and with it under the subject, and for a small subject.
// groundShadowOnly: on Shadow the ground is the floor's own plane, and its shadow thins by the floor's alpha.
// groundShadowSpot: the same of a spot's shadow.
import { openSculpt } from './lib.mjs';

const frames = (page, n = 3) => page.evaluate((k) => window.__bozzetto.whenFramesDrawn(k), n);
const r3 = (x) => +x.toPrecision(3);
/** The floor's fade in its plane's uv radius (ground.ts GROUND_FADE_INNER and GROUND_FADE_OUTER). */
const FADE = [0.2, 0.36];

/** The Sculpt page with the sphere made a standing subject `wide` by `tall` cm, its soles on the floor, no occlusion shading. */
async function standing(page, base, wide = 40, tall = 180) {
  await page.setViewportSize({ width: 800, height: 600 });
  await openSculpt(page, base, '&q=high');
  await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 60_000 });
  await page.evaluate(([w, h]) => {
    const { session, viewer, input } = window.__sculpt;
    const b = viewer.subjectBoundsNow();
    const m = session.getMeshes()[0].getMatrix();
    const across = w / (b.max.x - b.min.x);
    const up = h / (b.max.y - b.min.y);
    m[0] *= across;
    m[5] *= up;
    m[10] *= across;
    m[12] = m[14] = 0;
    m[13] = h / 2;
    viewer.setSculptMatrix(viewer.camera.matrix.clone().fromArray(m));
    input.hooks.frameAll();
    viewer.haltOrbit();
    viewer.setSculptAO({ ...viewer.getSculptAO(), strength: 0 });
    viewer.setAntialias('off');
    const L = viewer.lighting;
    const rig = L.rigValues();
    rig.lights = rig.lights.map((l, i) => ({ ...l, enabled: i === 0, intensity: 3, castShadow: i === 0, softness: 5 }));
    L.applyRig(rig);
  }, [wide, tall]);
  await frames(page, 6);
}

const place = async (page, pos, target) => {
  await page.evaluate(
    ([p, q]) => {
      const v = window.__bozzetto;
      v.haltOrbit();
      v.setCameraState(v.camera.position.clone().fromArray(p), v.camera.position.clone().fromArray(q));
    },
    [pos, target],
  );
  await frames(page, 4);
};

const snapshot = async (page, key) => {
  await page.evaluate(async (k) => {
    await window.__bozzetto.whenFramesDrawn(3);
    const src = window.__bozzetto.captureCanvas;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0);
    (window.__shots ??= {})[k] = { w: c.width, h: c.height, d: ctx.getImageData(0, 0, c.width, c.height).data };
  }, key);
};

/**
 * What the light's shadow does to the ground in this view. For every floor pixel the subject leaves in
 * sight, by its distance from the ground's middle:
 *   lit: the most any pixel no shadow falls on is darkened, in levels of 255;
 *   bands: the middle of the shadow, in rings a fortieth of the fade's end wide: [distance, how deep the
 *     shadow is (linear light), how much the ground adds to the background there (linear light)].
 */
async function measure(page, { light = 'key', ground }) {
  const depth = (v) =>
    page.evaluate(
      ([id, x]) => {
        const v3 = window.__bozzetto;
        (v3.lighting.lights[id] ?? v3.lighting.spotLights[id]).shadow.intensity = x;
        v3.invalidate();
      },
      [light, v],
    );
  await page.evaluate((g) => window.__bozzetto.setGround(g), ground);
  await depth(1);
  await snapshot(page, 'on');
  await depth(0);
  await snapshot(page, 'off');
  await page.evaluate(() => window.__bozzetto.setGround('off'));
  await snapshot(page, 'bare');
  await page.evaluate((g) => window.__bozzetto.setGround(g), ground);
  await depth(1);
  await frames(page, 3);
  return page.evaluate(
    ([id, FADED]) => {
      const v = window.__bozzetto;
      const V = () => v.camera.position.clone();
      const { on, off, bare } = window.__shots;
      const g = { at: v.ground.position.toArray(), span: v.ground.scale.x };
      const box = v.subjectBoundsNow();
      const subject = { min: box.min.toArray(), max: box.max.toArray() };
      const fit = v.lighting.fitInfo();
      const lin = (x) => ((x /= 255) <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
      const lum = (s, j, f) => 0.2126 * f(s.d[j]) + 0.7152 * f(s.d[j + 1]) + 0.0722 * f(s.d[j + 2]);
      const same = (x) => x;
      const L = v.lighting.lights[id] ?? v.lighting.spotLights[id];
      const from = V().setFromMatrixPosition(L.matrixWorld);
      const sun = from.clone().sub(V().setFromMatrixPosition(L.target.matrixWorld)).normalize();
      const c = [0, 1, 2].map((i) => (subject.min[i] + subject.max[i]) / 2);
      const h = [0, 1, 2].map((i) => (subject.max[i] - subject.min[i]) / 2);
      // How near the ray from p along d passes to the subject (an ellipsoid): under 1 it goes through it. Infinity when it is behind p.
      const pass = (p, d) => {
        const o = [(p.x - c[0]) / h[0], (p.y - c[1]) / h[1], (p.z - c[2]) / h[2]];
        const e = [d.x / h[0], d.y / h[1], d.z / h[2]];
        const t = -(o[0] * e[0] + o[1] * e[1] + o[2] * e[2]) / (e[0] ** 2 + e[1] ** 2 + e[2] ** 2);
        return t <= 0 ? Infinity : Math.hypot(o[0] + t * e[0], o[1] + t * e[1], o[2] + t * e[2]);
      };
      const end = g.span * FADED[1];
      const eye = V();
      let lit = 0;
      let litAt = null;
      const rings = Array.from({ length: 40 }, () => ({ n: 0, d: 0, a: 0 }));
      for (let y = 0; y < on.h; y += 1) {
        for (let x = 0; x < on.w; x += 2) {
          const ray = V().set(((x + 0.5) / on.w) * 2 - 1, 1 - ((y + 0.5) / on.h) * 2, 0.5).unproject(v.camera).sub(eye).normalize();
          if (ray.y > -1e-4) continue;
          const p = eye.clone().addScaledVector(ray, (g.at[1] - eye.y) / ray.y);
          const r = Math.hypot(p.x - g.at[0], p.z - g.at[2]);
          if (r > end || pass(eye, ray) < 1.15) continue;
          const to = id === 'spot1' ? from.clone().sub(p).normalize() : sun;
          const m = pass(p, to);
          const j = (y * on.w + x) * 4;
          if (m > 1.3) {
            const by = lum(off, j, same) - lum(on, j, same);
            if (by > lit) {
              lit = by;
              litAt = [Math.round(p.x), Math.round(p.z)];
            }
          } else if (m < 0.8) {
            const ring = rings[Math.min(39, Math.floor((r / end) * 40))];
            ring.n++;
            ring.d += lum(off, j, lin) - lum(on, j, lin);
            ring.a += lum(off, j, lin) - lum(bare, j, lin);
          }
        }
      }
      return {
        lit,
        litAt,
        end,
        at: g.at,
        span: g.span,
        bands: rings.map((b, i) => [((i + 0.5) / 40) * end, b.d / b.n, b.a / b.n, b.n]).filter((b) => b[3] >= 12).map((b) => b.slice(0, 3)),
        closeUp: fit.closeUp,
        texel: fit.lights.key.texel,
        reach: (fit.lights.key.far - fit.lights.key.near) / fit.subjectRadius,
      };
    },
    [light, FADE],
  );
}

/** The floor's alpha at r of a plane `span` across. */
const alphaAt = (r, span) => {
  const x = Math.min(1, Math.max(0, (r / span - FADE[0]) / (FADE[1] - FADE[0])));
  return 1 - x * x * (3 - 2 * x);
};

/** Holds a Floor picture: the shadow a steady share of the floor out to where the floor is a tenth there, and nothing else darkened. */
function holdFloor(t, name, m) {
  const seen = m.bands.filter(([r]) => alphaAt(r, m.span) > 0.1);
  const share = seen.map(([r, d, a]) => [r, d / a]);
  const first = Math.max(...share.map(([, s]) => s));
  const least = share.reduce((a, b) => (b[1] < a[1] ? b : a), [0, Infinity]);
  const cut = share.find(([, s]) => s < first * 0.75);
  t.ok(share.length >= 5, `${name}: the shadow is in the picture (${share.length} rings, ${r3(share[0]?.[0] ?? 0)} to ${r3(share.at(-1)?.[0] ?? 0)} cm; the floor ends at ${r3(m.end)}${m.closeUp ? '; close up' : ''})`);
  t.ok(!cut && first > 0.2, `${name}: it takes the same share of the floor all the way out (${r3(first)} at most, ${r3(least[1])} at ${r3(least[0])} cm${cut ? `; cut at ${r3(cut[0])} cm` : ''})`);
  t.ok(m.lit <= 2, `${name}: and no line or patch where no shadow falls (at most ${r3(m.lit)} levels${m.lit > 2 ? ` at ${m.litAt}` : ''})`);
}

/** The key light from `elevation` degrees over the floor, `azimuth` round from the front, in the world: the rig rides the view, so it is set after the camera is. */
const keyAt = async (page, elevation, azimuth = 40) => {
  await page.evaluate(
    ([el, az]) => {
      const v = window.__bozzetto;
      const [e, a] = [el, az].map((d) => (d * Math.PI) / 180);
      v.lighting.aimLightFromWorld('key', v.camera.position.clone().set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)));
    },
    [elevation, azimuth],
  );
  await frames(page, 3);
};

/** A view down on the feet and along the shadow, out to where the floor has faded. */
const ALONG = [[0, 230, 560], [-60, 40, 0]];

/** Measures the Floor in the view as it is, and holds it; the texel and the map's depth on the model are said, for a comparison from build to build. */
async function hold(page, t, name, light = 'key') {
  const m = await measure(page, { light, ground: 'floor' });
  console.log(`    ${name}: ${light === 'key' ? `texel ${r3(m.texel)} cm, the map ${r3(m.reach)} radii deep, ` : ''}the floor's fade ends at ${r3(m.end)} cm`);
  holdFloor(t, name, m);
  return m;
}

export const suites = {
  async groundShadowKeys(page, base, t) {
    await standing(page, base);
    await place(page, ...ALONG);
    for (const el of [38, 20, 10, 4, 1.5]) {
      await keyAt(page, el);
      await hold(page, t, `key at ${el} degrees`);
    }
    // A soft key, whose blur reaches past the shadow map's own edge out on the floor.
    await page.evaluate(() => window.__bozzetto.lighting.setSoftness('key', 12));
    await keyAt(page, 30);
    await hold(page, t, 'a soft key at 30 degrees');
  },

  async groundShadowViews(page, base, t) {
    await standing(page, base);
    const look = async (name, pos, target, el = 10) => {
      await place(page, pos, target);
      await keyAt(page, el);
      return hold(page, t, name);
    };
    await look('from 9 m', [0, 260, 850], [0, 60, 0]);
    // At the feet, the shadow running off into the distance: the close-up fit covers what is in view of it.
    t.ok((await look('at the feet', [40, 45, 130], [-20, 15, 0])).closeUp, 'at the feet the close-up fit is on');
    t.ok((await look('low over the floor', [60, 60, 230], [-40, 10, 0], 4)).closeUp, 'and low over the floor');
    await page.evaluate(() => window.__bozzetto.lockFloor(null));
    await look('the floor under the subject', [0, 130, 420], [0, 40, 0]);
    // The default sphere, 25 cm.
    await page.evaluate(() => window.__bozzetto.lockFloor(0));
    await standing(page, base, 25, 25);
    await look('a 25 cm sphere', [0, 80, 190], [-20, 0, 0]);
  },

  async groundShadowOnly(page, base, t) {
    await standing(page, base);
    for (const [name, pos, target, held] of [
      ['from 6 m', ...ALONG, true],
      ['from 9 m', [0, 260, 850], [0, 60, 0], true],
      ['the ground under the subject', [0, 130, 420], [0, 40, 0], false],
    ]) {
      await page.evaluate((y) => window.__bozzetto.lockFloor(y), held ? 0 : null);
      await place(page, pos, target);
      await keyAt(page, 10);
      const floor = await measure(page, { ground: 'floor' });
      const only = await measure(page, { ground: 'shadow' });
      t.ok(
        Math.abs(only.end - floor.end) < floor.end * 1e-3 && Math.hypot(only.at[0] - floor.at[0], only.at[2] - floor.at[2]) < 1e-3,
        `${name}: the shadow ground is the floor's size and round its middle (its fade ends at ${r3(only.end)} cm, the floor's at ${r3(floor.end)})`,
      );
      // The shadow against the floor's alpha at the same distances from the same middle.
      const full = Math.max(...only.bands.map(([, d]) => d));
      const worst = only.bands.map(([r, d]) => [r, d / full - alphaAt(r, floor.span)]).reduce((a, b) => (Math.abs(b[1]) > Math.abs(a[1]) ? b : a), [0, 0]);
      t.ok(only.bands.length >= 5 && Math.abs(worst[1]) < 0.12, `${name}: and its shadow thins as the floor does (${only.bands.length} rings; furthest from the floor's alpha by ${r3(worst[1])} at ${r3(worst[0])} cm)`);
      t.ok(only.lit <= 2, `${name}: nothing is darkened where no shadow falls (${r3(only.lit)} levels)`);
      t.eq(await page.evaluate(() => window.__bozzetto.ground.material.depthWrite), false, `${name}: and it writes no depth, so the cavity does not see it`);
    }
  },

  async groundShadowSpot(page, base, t) {
    await standing(page, base);
    await page.evaluate(() => {
      const L = window.__bozzetto.lighting;
      const rig = L.rigValues();
      rig.lights = rig.lights.map((l) => ({ ...l, enabled: false }));
      L.applyRig(rig);
      L.addSpot();
      L.setSpot('spot1', { enabled: true, castShadow: true, intensity: 6, position: [200, 230, 240], aim: [0, 80, 0], angle: 50, penumbra: 0.2, softness: 5 });
    });
    await place(page, ...ALONG);
    await hold(page, t, 'a spot 3.5 m off', 'spot1');
    await page.evaluate(() => window.__bozzetto.lighting.setSpot('spot1', { position: [110, 200, 130] }));
    await hold(page, t, 'a spot near by', 'spot1');
  },
};
