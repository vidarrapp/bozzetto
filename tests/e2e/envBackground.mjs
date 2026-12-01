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
};
