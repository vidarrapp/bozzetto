// The environment background (package envbg): a 2k picture for it, and a proper blur.
//
// envBackground:
//   - the 2k is asked for only once the HDRI is the background, and not for an environment without one; the
//     1k stands in first; switching the background off, or choosing another environment, lets it go; a 2k
//     that cannot be fetched leaves the 1k and says so quietly. Served from small fixtures by the test.
//   - the blur: Blur 0 is the sharp picture; a blurred gradient is smooth (measured on a capture) at 0.1
//     and 0.5; the model's pixels are the same at Blur 0 and 0.5 and none of its colour is in the
//     background at the silhouette; with depth of field on the background is more blurred than with it off,
//     and more at a wider aperture; dragging Blur builds nothing; with no background picture nothing is drawn.
import { openSculpt } from './lib.mjs';

// A Radiance picture of 4 x 2 flat pixels (the loader reads a width under 8 without run lengths).
function hdrFixture(r, g, b) {
  const head = Buffer.from('#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 4\n', 'latin1');
  const px = Buffer.alloc(4 * 2 * 4);
  for (let i = 0; i < 8; i++) {
    px[i * 4] = r;
    px[i * 4 + 1] = g;
    px[i * 4 + 2] = b;
    px[i * 4 + 3] = 129;
  }
  return Buffer.concat([head, px]);
}

const env = (page, fn, arg) => page.evaluate(fn, arg);
const settle = (page, ms) => page.waitForTimeout(ms);

export const suites = {
  async envBackground(page, base, t) {
    await page.setViewportSize({ width: 640, height: 480 });
    const asked = { fixture: 0, slow: 0, missing: 0, plaza: 0, overcast: 0 };
    await page.route('**/assets/env/fixture-2k.hdr', (route) => {
      asked.fixture++;
      route.fulfill({ status: 200, contentType: 'image/vnd.radiance', body: hdrFixture(200, 120, 60) });
    });
    await page.route('**/assets/env/slow-2k.hdr', async (route) => {
      asked.slow++;
      await new Promise((ok) => setTimeout(ok, 1800));
      route.fulfill({ status: 200, contentType: 'image/vnd.radiance', body: hdrFixture(60, 120, 200) });
    });
    await page.route('**/assets/env/missing-2k.hdr', (route) => {
      asked.missing++;
      route.fulfill({ status: 404, body: 'no' });
    });
    page.on('request', (req) => {
      const u = req.url();
      if (/\/assets\/env\/plaza\.hdr/.test(u)) asked.plaza++;
      if (/\/assets\/env\/overcast\.hdr/.test(u)) asked.overcast++;
    });
    await openSculpt(page, base, '&q=low');
    await page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 90_000 });

    // --- the 2k is for the background only -------------------------------------------------------
    const none = await env(page, () => {
      const e = window.__bozzetto.environment;
      return { list: ['plaza', 'overcast'].map((id) => e.list().some((x) => x.id === id)) };
    });
    t.ok(none.list.every(Boolean), 'the environments are listed as before');
    await env(page, async () => {
      const e = window.__bozzetto.environment;
      e.setLargeFile('plaza', '/assets/env/fixture-2k.hdr');
      await e.applyState({ v: 2, id: 'plaza', intensity: 1, background: 'theme' });
    });
    await page.waitForFunction(() => !!window.__bozzetto.scene.environment, null, { timeout: 60_000 });
    await settle(page, 700);
    let s = await env(page, () => ({ map: window.__bozzetto.environment.backgroundMap(), held: window.__bozzetto.environment.holdsLarge() }));
    t.ok(asked.fixture === 0 && s.map === null && !s.held, `lighting alone asks for no 2k (asked ${asked.fixture}, map ${s.map}, held ${s.held})`);
    t.ok(asked.plaza === 1, `the 1k is what lights it (asked ${asked.plaza} time)`);

    const first = await env(page, () => {
      const e = window.__bozzetto.environment;
      e.setBackgroundMode('hdri');
      return e.backgroundMap();
    });
    t.eq(first, '1k', 'switching the background on shows the 1k first');
    await page.waitForFunction(() => window.__bozzetto.environment.backgroundMap() === '2k', null, { timeout: 30_000 });
    s = await env(page, () => ({ held: window.__bozzetto.environment.holdsLarge() }));
    t.ok(asked.fixture === 1 && s.held, `and the 2k arrives, asked once (asked ${asked.fixture}, held ${s.held})`);

    await env(page, () => window.__bozzetto.environment.setBackgroundMode('theme'));
    s = await env(page, () => ({ map: window.__bozzetto.environment.backgroundMap(), held: window.__bozzetto.environment.holdsLarge() }));
    t.ok(s.map === null && !s.held, `switching the background off lets the 2k go (map ${s.map}, held ${s.held})`);
    await env(page, () => window.__bozzetto.environment.setBackgroundMode('hdri'));
    await page.waitForFunction(() => window.__bozzetto.environment.backgroundMap() === '2k', null, { timeout: 30_000 });
    t.ok(asked.fixture === 2, `and on again fetches it again (asked ${asked.fixture})`);

    await env(page, () => window.__bozzetto.environment.setEnvironment('overcast'));
    await settle(page, 900);
    s = await env(page, () => ({ map: window.__bozzetto.environment.backgroundMap(), held: window.__bozzetto.environment.holdsLarge() }));
    t.ok(asked.fixture === 2 && s.map === '1k' && !s.held && asked.overcast === 1, `an environment with no 2k shows its 1k and asks for none, and the other's 2k is let go (map ${s.map}, asked ${asked.fixture}, held ${s.held})`);
    await env(page, () => window.__bozzetto.environment.setEnvironment('plaza'));
    await page.waitForFunction(() => window.__bozzetto.environment.backgroundMap() === '2k', null, { timeout: 30_000 });
    t.ok(asked.fixture === 3, `choosing one that has a 2k with the background already on fetches it (asked ${asked.fixture})`);

    // Off while it is still coming: it arrives and is dropped.
    await env(page, async () => {
      const e = window.__bozzetto.environment;
      e.setBackgroundMode('theme');
      e.setLargeFile('plaza', '/assets/env/slow-2k.hdr');
      e.setBackgroundMode('hdri');
    });
    await settle(page, 400);
    await env(page, () => window.__bozzetto.environment.setBackgroundMode('theme'));
    await settle(page, 2600);
    s = await env(page, () => ({ map: window.__bozzetto.environment.backgroundMap(), held: window.__bozzetto.environment.holdsLarge() }));
    t.ok(asked.slow === 1 && s.map === null && !s.held, `a 2k that arrives after the background went off is not kept (asked ${asked.slow}, held ${s.held})`);

    // A 2k that cannot be fetched.
    await env(page, async () => {
      const e = window.__bozzetto.environment;
      e.setLargeFile('plaza', '/assets/env/missing-2k.hdr');
      e.setBackgroundMode('hdri');
    });
    await page.waitForFunction(() => /larger background/i.test(document.querySelector('.env-loading')?.textContent ?? ''), null, { timeout: 15_000 });
    s = await env(page, () => ({ map: window.__bozzetto.environment.backgroundMap(), shown: !document.querySelector('.env-loading').hidden }));
    t.ok(s.map === '1k' && s.shown, `one that fails leaves the 1k and says so quietly (map ${s.map})`);
    await settle(page, 600);
    t.eq(asked.missing, 1, 'and is not asked for again at once');
    await env(page, () => {
      const e = window.__bozzetto.environment;
      e.setLargeFile('plaza', null);
    });
    s = await env(page, () => window.__bozzetto.environment.backgroundMap());
    t.eq(s, '1k', 'an environment with no 2k, with the background on, shows the 1k as it did');
  },

  async envBackgroundLook(page, base, t) {
    await page.setViewportSize({ width: 640, height: 480 });
    await openSculpt(page, base, '&q=low');
    await page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 90_000 });
    await env(page, async () => {
      const v = window.__bozzetto;
      v.setAntialias('always');
      await v.environment.applyState({ v: 2, id: 'plaza', intensity: 1, background: 'hdri', bgBrightness: 1, rotation: 0, blur: 0 });
    });
    await page.waitForFunction(() => !!window.__bozzetto.scene.environment, null, { timeout: 60_000 });

    // Read a capture into the page, by name: { w, h, data }.
    const grab = async (name) => {
      await page.evaluate(async (n) => {
        const blob = await window.__bozzetto.captureStill(1);
        const bmp = await createImageBitmap(blob);
        const c = new OffscreenCanvas(bmp.width, bmp.height);
        const g = c.getContext('2d');
        g.drawImage(bmp, 0, 0);
        const d = g.getImageData(0, 0, bmp.width, bmp.height);
        (window.__shots ??= {})[n] = { w: bmp.width, h: bmp.height, data: d.data };
      }, name);
    };
    const blur = (v) => page.evaluate((b) => window.__bozzetto.environment.setBackgroundBlur(b), v);
    const info = () => page.evaluate(() => window.__bozzetto.plateInfo());

    // The model's own mask: what differs from a flat background colour.
    await env(page, () => {
      const e = window.__bozzetto.environment;
      e.setBackgroundMode('color');
      e.setBackgroundColor('#ff00ff');
    });
    await grab('flat');
    await env(page, () => window.__bozzetto.environment.setBackgroundMode('hdri'));
    await blur(0);
    await grab('b0');
    t.ok((await info()).sigmaPx === 0 && (await info()).passes === 1, `Blur 0 is the sharp picture alone: no blur pass (${JSON.stringify(await info())})`);
    await blur(0.003);
    await grab('b002');
    await blur(0.1);
    await grab('b01');
    await blur(0.5);
    await grab('b05');

    const stats = await page.evaluate(() => {
      const S = window.__shots;
      const { w, h } = S.flat;
      const px = (n, x, y) => {
        const i = (y * w + x) * 4;
        return [S[n].data[i], S[n].data[i + 1], S[n].data[i + 2]];
      };
      const corner = px('flat', 2, 2);
      // The model: not the flat colour; grown by `grow` pixels (negative: shrunk) for a margin.
      const model = new Uint8Array(w * h);
      for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++) {
          const p = px('flat', x, y);
          if (Math.abs(p[0] - corner[0]) + Math.abs(p[1] - corner[1]) + Math.abs(p[2] - corner[2]) > 6) model[y * w + x] = 1;
        }
      const dist = (grow, test) => {
        // Chebyshev-ish distance to the nearest model pixel, by a box window of radius `grow`.
        const out = new Uint8Array(w * h);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            let any = false;
            for (let dy = -grow; dy <= grow && !any; dy++)
              for (let dx = -grow; dx <= grow; dx++) {
                const xx = x + dx;
                const yy = y + dy;
                if (xx >= 0 && yy >= 0 && xx < w && yy < h && model[yy * w + xx] === test) {
                  any = true;
                  break;
                }
              }
            out[y * w + x] = any ? 1 : 0;
          }
        return out;
      };
      const near = dist(4, 1); // within 4 px of the model (or in it)
      const inside = dist(4, 0); // within 4 px of non-model: the model's rim is out
      const maxDiff = (a, b, pick) => {
        let m = 0;
        let n = 0;
        for (let i = 0; i < w * h; i++)
          if (pick(i)) {
            n++;
            for (let c = 0; c < 3; c++) m = Math.max(m, Math.abs(S[a].data[i * 4 + c] - S[b].data[i * 4 + c]));
          }
        return { m, n };
      };
      let modelPixels = 0;
      for (let i = 0; i < w * h; i++) modelPixels += model[i];
      return {
        w,
        h,
        modelPixels,
        core: { b0b05: maxDiff('b0', 'b05', (i) => !inside[i]), b0b01: maxDiff('b0', 'b01', (i) => !inside[i]) },
        sharpSame: maxDiff('b0', 'b002', () => true),
        bgMoved: maxDiff('b0', 'b05', (i) => !near[i]),
      };
    });
    t.ok(stats.modelPixels > 2000, `the model is in the picture (${stats.modelPixels} pixels of ${stats.w} x ${stats.h})`);
    t.ok(stats.core.b0b05.n > 1000 && stats.core.b0b05.m === 0, `the model's pixels are the same at Blur 0 and 0.5 (${stats.core.b0b05.n} pixels, largest difference ${stats.core.b0b05.m})`);
    t.ok(stats.core.b0b01.m === 0, `and at 0.1 (largest difference ${stats.core.b0b01.m})`);
    t.ok(stats.sharpSame.m <= 1, `Blur 0.003 is the sharp picture to within one level (largest difference ${stats.sharpSame.m})`);
    t.ok(stats.bgMoved.m > 8, `Blur 0.5 does change the background (largest difference ${stats.bgMoved.m})`);

    // Smooth: second differences along the profile of the background band at the top, away from the
    // model, each column averaged over the band's rows (the fixed dither noise averages out; a step or a
    // texel grid does not).
    const rough = (name) =>
      page.evaluate((n) => {
        const { w, data } = window.__shots[n];
        const prof = [];
        for (let x = 10; x < w - 10; x++) {
          let sum = 0;
          let cnt = 0;
          for (let y = 12; y < 70; y++) {
            const i = (y * w + x) * 4;
            sum += data[i] + data[i + 1] + data[i + 2];
            cnt += 3;
          }
          prof.push(sum / cnt);
        }
        // What is left of the profile once a 5 px average is taken out: the fixed dither noise is
        // about 0.1 level; a step, a block or a texel grid is more, and so is the picture's own detail.
        let sum = 0;
        let max = 0;
        let cnt = 0;
        for (let k = 2; k < prof.length - 2; k++) {
          let avg = 0;
          for (let j = -2; j <= 2; j++) avg += prof[k + j];
          const r = Math.abs(prof[k] - avg / 5);
          sum += r;
          max = Math.max(max, r);
          cnt++;
        }
        return { mean: sum / cnt, max };
      }, name);
    const r0 = await rough('b0');
    const r05 = await rough('b05');
    t.ok(r05.max <= 0.6 && r05.mean < 0.2, `a gradient blurred at 0.5 is smooth: no step, block or grid in it (detail left ${r05.mean.toFixed(3)} mean, ${r05.max.toFixed(2)} largest, in levels)`);

    // Depth of field: the background is more blurred than with it off, and more at a wider aperture.
    const grad = (name) =>
      page.evaluate((n) => {
        const { w, data } = window.__shots[n];
        let sum = 0;
        let cnt = 0;
        for (let y = 12; y < 70; y += 2)
          for (let x = 10; x < w - 10; x++) {
            const i = (y * w + x) * 4;
            sum += Math.abs(data[i + 4] - data[i]) + Math.abs(data[i + 5] - data[i + 1]) + Math.abs(data[i + 6] - data[i + 2]);
            cnt++;
          }
        return sum / cnt;
      }, name);
    // How far each blur moves the background band from the sharp picture: more blur, more change.
    const away = (n) =>
      page.evaluate((n) => {
        const a = window.__shots.b0;
        const b = window.__shots[n];
        let sum = 0;
        let cnt = 0;
        for (let y = 12; y < 70; y += 2)
          for (let x = 10; x < a.w - 10; x++) {
            const i = (y * a.w + x) * 4;
            sum += Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]);
            cnt++;
          }
        return sum / cnt;
      }, n);
    const m01 = await away('b01');
    const m05 = await away('b05');
    t.ok(m01 > 0.8 && m05 > m01, `Blur 0.1 softens the background and 0.5 softens it more (mean change from the sharp picture ${m01.toFixed(2)} and ${m05.toFixed(2)} levels)`);
    await blur(0);
    await env(page, () => window.__bozzetto.setDoF({ enabled: true, fStop: 8 }));
    await grab('dof8');
    await env(page, () => window.__bozzetto.setDoF({ enabled: true, fStop: 1.4 }));
    await grab('dof14');
    await env(page, () => window.__bozzetto.setDoF({ enabled: false }));
    const g = { off: await grab('b0').then(() => grad('b0')), f8: await grad('dof8'), f14: await grad('dof14') };
    t.ok(g.f8 < g.off * 0.95 && g.f14 < g.f8 * 0.95, `with depth of field on the background is more blurred than off, and more at a wider aperture (sharpness ${g.off.toFixed(2)} off, ${g.f8.toFixed(2)} at f/8, ${g.f14.toFixed(2)} at f/1.4)`);

    // Orthographic is a very long lens: the picture is drawn through the lens the view had, so it looks as it did
    // and not like a few texels of the map spread over the view.
    await env(page, () => window.__bozzetto.setOrthographic(true));
    await grab('ortho');
    await env(page, () => window.__bozzetto.setOrthographic(false));
    const orthoDiff = await page.evaluate(() => {
      const S = window.__shots;
      const { w } = S.b0;
      let sum = 0;
      let n = 0;
      for (let y = 4; y < 64; y++)
        for (let x = 4; x < 124; x++) {
          const i = (y * w + x) * 4;
          for (let c = 0; c < 3; c++) sum += Math.abs(S.b0.data[i + c] - S.ortho.data[i + c]);
          n += 3;
        }
      return sum / n;
    });
    t.ok(orthoDiff < 4, `in orthographic the background looks as it does in perspective (mean difference ${orthoDiff.toFixed(2)} levels in the top corner)`);

    // Dragging Blur builds nothing; a plate that is off draws nothing.
    await blur(0.3);
    await page.waitForFunction(() => window.__bozzetto.plateInfo().sigmaPx > 0, null, { timeout: 30_000 });
    const c0 = await page.evaluate(() => window.__bozzetto.renderCounters());
    const f0 = (await info()).frames;
    for (const b of [0.15, 0.6, 0.9, 0.05, 0.4]) {
      await blur(b);
      const f = (await info()).frames;
      await page.waitForFunction((n) => window.__bozzetto.plateInfo().frames >= n + 2, f, { timeout: 30_000 });
    }
    const c1 = await page.evaluate(() => window.__bozzetto.renderCounters());
    t.ok(c1.nodeBuilds === c0.nodeBuilds && c1.programs === c0.programs && c1.pipelines === c0.pipelines, `dragging Blur builds nothing (${JSON.stringify(c0)} then ${JSON.stringify(c1)}, ${(await info()).frames - f0} frames)`);
    await env(page, () => window.__bozzetto.environment.setBackgroundMode('theme'));
    await page.waitForTimeout(2500);
    const o0 = await info();
    await page.waitForTimeout(2500);
    const o1 = await info();
    t.ok(o1.frames === o0.frames && o1.passes === 0, `with the background off no plate pass is drawn (${o0.frames} frames, then ${o1.frames}; ${o1.passes} passes)`);
  },
};
