// The shadow-only ground and a spot light (package spotline): a spot's shadow showed a thin dark
// line along the ground's edge, over the whole width of the light's shadow frustum, and a long
// shadow stopped at the edge as a hard line. The catcher is now wider than before and its shadow
// thins out towards its edge.
//
// spotLine: no line along the edge outside the shadow (and none with the spot off), the shadow
// still dark near the model and thinning to nothing at the edge, the catcher wider than the floor.
import { openSculpt } from './lib.mjs';

const SHOTS = '/tmp/claude-0/-home-user-bozzetto/6fb1e4da-2bbc-5c1e-9aed-93e15a9835c4/scratchpad/app/spotline';

const ready = (page) => page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 90_000 });
const frames = (page, n = 3) => page.evaluate((k) => window.__bozzetto.whenFramesDrawn(k), n);

/** The next frame drawn, kept in the page under `key`. */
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

/** Luminance (0..255) along a world segment in a kept frame: [share of the segment, luminance], each the mean of a small square. */
const profile = (page, key, a, b, n = 60) =>
  page.evaluate(
    ([k, A, B, N]) => {
      const v = window.__bozzetto;
      const shot = window.__shots[k];
      const out = [];
      const p = v.camera.position.clone();
      for (let i = 0; i <= N; i++) {
        const s = i / N;
        p.set(A[0] + (B[0] - A[0]) * s, A[1] + (B[1] - A[1]) * s, A[2] + (B[2] - A[2]) * s).project(v.camera);
        const x = Math.round(((p.x + 1) / 2) * shot.w);
        const y = Math.round(((1 - p.y) / 2) * shot.h);
        let sum = 0;
        let cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= shot.w || yy >= shot.h) continue;
            const j = (yy * shot.w + xx) * 4;
            sum += 0.2126 * shot.d[j] + 0.7152 * shot.d[j + 1] + 0.0722 * shot.d[j + 2];
            cnt++;
          }
        }
        if (cnt) out.push([s, sum / cnt]);
      }
      return out;
    },
    [key, a, b, n],
  );

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

export const suites = {
  async spotLine(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1180, height: 820 });
    await openSculpt(page, base, '&nosplash=1');
    await ready(page);
    await page.evaluate(() => window.__sculpt.stage.enter());
    await page.waitForFunction(() => document.body.classList.contains('stageActive'), null, { timeout: 8000 });
    // The ground in shadow-only mode over a plain light background, the rig's lights off, one spot.
    await page.evaluate(() => {
      const v = window.__bozzetto;
      v.setAntialias('always');
      v.setGround('shadow');
      v.scene.background?.setRGB?.(0.6, 0.6, 0.65);
      const L = v.lighting;
      const rig = L.rigValues();
      rig.lights = rig.lights.map((l) => ({ ...l, enabled: false }));
      rig.ambient = { ...rig.ambient, intensity: 0.15 };
      L.applyRig(rig);
      L.addSpot();
    });
    const R = await page.evaluate(() => {
      const b = window.__bozzetto.subjectBoundsNow();
      return (b.max.x - b.min.x) / 2;
    });
    // The camera looks towards the ground's edge, which is brought in to 7 R from the middle so a small
    // sphere and the edge share a picture (the size of the ground itself is checked at the end).
    await page.evaluate((r) => {
      const v = window.__bozzetto;
      const V = v.camera.position.clone();
      v.setCameraState(V.set(-2 * r, 10 * r, 15 * r), V.clone().set(4 * r, 0, 0));
    }, R);
    await frames(page, 3);
    const E = 7 * R;
    await page.evaluate((span) => {
      const v = window.__bozzetto;
      v.ground.scale.set(span, span, 1);
      v.invalidate();
    }, 2 * E);
    const spot = (patch) => page.evaluate((p) => window.__bozzetto.lighting.setSpot('spot1', p), patch);
    const bgOf = (key) =>
      page.evaluate((k) => {
        const s = window.__shots[k];
        const all = [];
        for (let i = 0; i < s.d.length; i += 4 * 97) all.push(0.2126 * s.d[i] + 0.7152 * s.d[i + 1] + 0.0722 * s.d[i + 2]);
        return all.sort((a, b) => a - b)[all.length >> 1];
      }, key);
    /** Pixels of a kept frame darker than the plain background by more than `by` levels, as a count and the deepest. */
    const darker = (key, bg, by = 2.5) =>
      page.evaluate(
        ([k, b, d]) => {
          const s = window.__shots[k];
          let n = 0;
          let deep = 0;
          for (let i = 0; i < s.d.length; i += 4) {
            const l = 0.2126 * s.d[i] + 0.7152 * s.d[i + 1] + 0.0722 * s.d[i + 2];
            if (l < b - d) {
              n++;
              deep = Math.max(deep, b - l);
            }
          }
          return { n, deep };
        },
        [key, bg, by],
      );
    /** The darkest luminance along a world segment. */
    const lowest = async (key, a, b) => Math.min(...(await profile(page, key, a, b, 120)).map(([, l]) => l));
    const subjectShown = (on) =>
      page.evaluate((show) => {
        window.__bozzetto.scene.traverse((o) => {
          if (o.isMesh && o.castShadow && !o.name.startsWith('spot-')) o.visible = show;
        });
        window.__bozzetto.invalidate();
      }, on);

    // A low spot to the side, a wide cone, its shadow towards the edge.
    await spot({ enabled: true, castShadow: true, intensity: 6, position: [-9 * R, 1.3 * R, 3 * R], aim: [0, R, 0], angle: 60, penumbra: 0.2 });
    await frames(page, 3);
    await snapshot(page, 'on');
    await page.screenshot({ path: `${SHOTS}/spotline-test-on.png` });
    const bg = await bgOf('on');

    // The shadow is dark near the model and has thinned out at the edge (the rows are scanned, as where the shadow lands depends on the light).
    const near = bg - (await lowest('on', [2.5 * R, 0, -4 * R], [2.5 * R, 0, 4 * R]));
    const edge = bg - (await lowest('on', [E - 0.15 * R, 0, -6 * R], [E - 0.15 * R, 0, 6 * R]));
    t.ok(near > 6, `the shadow near the model is dark (${near.toFixed(1)} levels under the ground)`);
    t.ok(edge < near * 0.35, `and it has thinned out at the edge (${edge.toFixed(1)} against ${near.toFixed(1)})`);

    // With the model gone there is no shadow, so what is left dark is the edge alone: no line, with the spot on or off.
    await subjectShown(false);
    await spot({ position: [-9 * R, 1.3 * R, 3.1 * R] });
    await frames(page, 4);
    await snapshot(page, 'bare');
    const bare = await darker('bare', bg);
    await page.screenshot({ path: `${SHOTS}/spotline-test-bare.png` });
    t.eq(bare.n, 0, `a spot's light on the bare ground leaves no line along its edge (${bare.n} pixels darker, up to ${bare.deep.toFixed(1)} levels)`);
    await spot({ enabled: false });
    await frames(page, 3);
    await snapshot(page, 'bareOff');
    const bareOff = await darker('bareOff', bg);
    t.eq(bareOff.n, 0, `and none with the spot off (${bareOff.n})`);
    await subjectShown(true);

    // The plane itself: the shadow-only ground is four times the subject's largest side across
    // (Vidar, 2026-12-18: a metre for the 25 cm sphere, where it was 5.3 m). Floor and back lays it out
    // again, after the size set by hand above.
    await page.evaluate(() => window.__bozzetto.setGround('floor'));
    await frames(page, 3);
    await page.evaluate(() => window.__bozzetto.setGround('shadow'));
    await frames(page, 3);
    const sized = await page.evaluate(() => {
      const v = window.__bozzetto;
      const size = v.subjectBox.getSize(v.ground.position.clone());
      return { span: v.ground.scale.x, side: Math.max(size.x, size.z) };
    });
    t.ok(Math.abs(sized.span - sized.side * 4) < 0.01, `the shadow ground is four times the subject's largest side (${sized.span.toFixed(1)} cm for ${sized.side.toFixed(1)} cm)`);
    t.eq(await page.evaluate(() => window.__bozzetto.ground.material.depthWrite), false, 'and it writes no depth, so the cavity does not see it');

    t.eq(errors.length, 0, `no page errors (${errors.join('; ').slice(0, 200)})`);
  },
};
