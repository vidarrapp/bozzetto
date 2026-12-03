// Lit sphere pictures of materials and light rigs (package matthumbs):
//   - the Material tab opens with a picture of the active material on a lit ball, above the Surface section, that
//     changes with Roughness, Subsurface and Clear coat, is the same for the same values, and builds nothing in
//     the view while a slider is dragged;
//   - the asset library's Scene side shows the scene's materials as the same pictures (the swatch only until
//     they are drawn), a material change redraws its tile, equal values give equal pictures, and a preset and a
//     scene material with the preset's values look alike;
//   - the line about Lit under the library's materials is gone;
//   - saving a light rig keeps a picture of it, and the library's Lighting tab shows it under Scene.
import { mkdirSync } from 'node:fs';
import { openSculpt } from './lib.mjs';

const SHOTS = '/tmp/claude-0/-home-user-bozzetto/6fb1e4da-2bbc-5c1e-9aed-93e15a9835c4/scratchpad/app/matthumbs';
mkdirSync(SHOTS, { recursive: true });

const PREVIEW = '.panel--material [data-role="material-preview"]';

const tapTab = (page, cls) => page.evaluate((c) => document.querySelector(`.${c} > .panel__handle`).click(), cls);

/** The panel picture's pixels, with the key of the values they were drawn for. */
const panelPicture = (page) =>
  page.evaluate((sel) => {
    const c = document.querySelector(`${sel} canvas`);
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    return { key: c.dataset.key ?? '', w: c.width, data: Array.from(d) };
  }, PREVIEW);

const settled = (page, key) =>
  page.waitForFunction(([sel, k]) => (document.querySelector(`${sel} canvas`)?.dataset.key ?? '') !== k && !!document.querySelector(`${sel} canvas`)?.dataset.key, [PREVIEW, key], { timeout: 60_000 });

/** How far apart two pictures are: the biggest and the mean channel difference over the pixels both cover. */
const distance = (a, b) => {
  let max = 0;
  let sum = 0;
  let n = 0;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i + 3] < 250 || b[i + 3] < 250) continue;
    for (let k = 0; k < 3; k++) {
      const d = Math.abs(a[i + k] - b[i + k]);
      max = Math.max(max, d);
      sum += d;
    }
    n += 3;
  }
  return { max, mean: n ? sum / n : 0, n };
};

const counters = (page) => page.evaluate(() => window.__bozzetto.renderCounters());

/** Read any data URL or image URL into pixels at `size` (drawn as the tile shows it). */
const pixelsOf = (page, src, size) =>
  page.evaluate(
    async ([url, s]) => {
      const im = await new Promise((ok, no) => {
        const i = new Image();
        i.onload = () => ok(i);
        i.onerror = () => no(new Error('no picture'));
        i.src = url;
      });
      const c = document.createElement('canvas');
      c.width = s;
      c.height = s;
      const g = c.getContext('2d');
      g.imageSmoothingQuality = 'high';
      g.drawImage(im, 0, 0, s, s);
      return Array.from(g.getImageData(0, 0, s, s).data);
    },
    [src, size],
  );

const tileSrc = (page, id) => page.evaluate((i) => document.querySelector(`.lib-body[data-tab="materials"] .lib-tile[data-asset="${i}"] img[data-lit]`)?.src ?? '', id);

export const suites = {
  async materialPreview(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1180, height: 820 });
    await openSculpt(page, base);
    await page.addStyleTag({ content: '.panel, .panel * { transition: none !important; }' });

    // --- the Material tab's picture ---
    t.ok(await page.evaluate((sel) => !!document.querySelector(sel), PREVIEW), 'the Material panel has a preview');
    await tapTab(page, 'panel--material');
    await page.waitForFunction((sel) => !!document.querySelector(`${sel} canvas`)?.dataset.key, PREVIEW, { timeout: 60_000 });
    const shape = await page.evaluate((sel) => {
      const box = document.querySelector(sel);
      const r = box.querySelector('canvas').getBoundingClientRect();
      const body = box.parentElement.getBoundingClientRect();
      const surface = [...document.querySelectorAll('.panel--material .section')].find((s) => s.querySelector('h3').textContent === 'Surface');
      return { hidden: box.hidden, h: r.height, w: r.width, off: Math.abs(r.left + r.width / 2 - (body.left + body.width / 2)), above: !!(box.compareDocumentPosition(surface) & Node.DOCUMENT_POSITION_FOLLOWING), controls: box.querySelectorAll('input, button, select').length };
    }, PREVIEW);
    t.ok(!shape.hidden && shape.h >= 96 && shape.h <= 120 && shape.w === shape.h, `it shows, about 96 to 120 px tall (${shape.w} x ${shape.h})`);
    t.ok(shape.off < 3, `centred in the panel (${shape.off.toFixed(1)} px off)`);
    t.ok(shape.above && shape.controls === 0, 'above the Surface section, and a picture with no controls');
    const a = await panelPicture(page);
    const mid = (a.w / 2 + (a.w / 2) * a.w) * 4;
    t.ok(a.data[3] === 0 && a.data[mid + 3] === 255, 'a ball: the corner is clear, the middle is covered');
    await page.screenshot({ path: `${SHOTS}/panel-wax.png` });

    const set = (code) => page.evaluate(code);
    const base0 = await page.evaluate(() => window.__bozzetto.materials.getMaterialState().roughness);
    await set(() => window.__bozzetto.materials.setRoughness(0.95));
    await settled(page, a.key);
    const rough = await panelPicture(page);
    t.ok(distance(a.data, rough.data).max > 8, `Roughness changes the picture (up to ${distance(a.data, rough.data).max} levels)`);
    await page.evaluate((v) => window.__bozzetto.materials.setRoughness(v), base0);
    await settled(page, rough.key);
    const back = await panelPicture(page);
    t.ok(back.key === a.key && distance(a.data, back.data).max === 0, 'the same values give the same picture, to the bit');

    await page.evaluate(() => window.__bozzetto.materials.setSurfaceValues({ subsurface: 0.9 }));
    await settled(page, back.key);
    const sub = await panelPicture(page);
    t.ok(distance(a.data, sub.data).max > 4, `Subsurface changes the picture (up to ${distance(a.data, sub.data).max} levels)`);
    await page.evaluate(() => window.__bozzetto.materials.setSurfaceValues({ subsurface: 0, clearcoat: 0.6 }));
    await settled(page, sub.key);
    const coat = await panelPicture(page);
    t.ok(distance(a.data, coat.data).max > 8, `and so does Clear coat (up to ${distance(a.data, coat.data).max} levels)`);

    // No build in the view while a slider moves; the preview's own shader is built already.
    const before = await counters(page);
    for (const v of [0.1, 0.3, 0.55, 0.8]) {
      const key = (await panelPicture(page)).key;
      await page.evaluate((x) => window.__bozzetto.materials.setRoughness(x), v);
      await settled(page, key);
    }
    const after = await counters(page);
    t.ok(after.nodeBuilds === before.nodeBuilds && after.programs === before.programs && after.pipelines === before.pipelines, `no shader or pipeline is built in the view while the slider moves (${JSON.stringify([before.nodeBuilds, before.programs, before.pipelines])} to ${JSON.stringify([after.nodeBuilds, after.programs, after.pipelines])})`);

    // Dry clay, then wax clay with the coat, for the pictures.
    await page.evaluate(() => {
      const { library, session } = window.__sculpt;
      library.update(library.materialFor(session.getMesh()).id, { albedo: '#b3a797', roughness: 0.85, metalness: 0, subsurface: 0, clearcoat: 0.6 });
      window.__sculpt.viewer.materials.setRoughness(0.85);
      window.__sculpt.viewer.materials.setAlbedo('#b3a797');
      window.__sculpt.viewer.materials.setSurfaceValues({ clearcoat: 0.6 });
    });
    await page.waitForTimeout(2500);
    await page.screenshot({ path: `${SHOTS}/panel-dry-coat.png` });

    // --- the library's Scene side ---
    await tapTab(page, 'panel--material');
    const ids = await page.evaluate(() => {
      const { library } = window.__sculpt;
      const a = library.create('Wax');
      library.update(a.id, { albedo: '#a8794f', roughness: 0.45, metalness: 0, subsurface: 0.4 });
      const b = library.create('Gold');
      library.update(b.id, { albedo: '#ffe29b', roughness: 0.25, metalness: 1 });
      const c = library.create('Wax again');
      library.update(c.id, { albedo: '#a8794f', roughness: 0.45, metalness: 0, subsurface: 0.4 });
      return [a.id, b.id, c.id];
    });
    await page.evaluate(() => window.__sculpt.studio.library.open('materials'));
    await page.waitForSelector('.lib-window:not([hidden])');
    await page.click('.lib-where:text-is("Scene")');
    await page.waitForFunction((list) => list.every((i) => !!document.querySelector(`.lib-body[data-tab="materials"] .lib-tile[data-asset="${i}"] img[data-lit]`)), ids, { timeout: 90_000 });
    const tiles = await page.evaluate(() =>
      [...document.querySelectorAll('.lib-body[data-tab="materials"] .lib-tile:not([hidden])')]
        .filter((b) => /^m\d+$/.test(b.dataset.asset))
        .map((b) => ({ id: b.dataset.asset, lit: !!b.querySelector('img[data-lit]'), swatch: !!b.querySelector('.lib-tile__swatch:not([hidden])') })),
    );
    t.ok(tiles.length >= 4 && tiles.every((x) => x.lit && !x.swatch), `every scene material tile is a lit sphere, no swatch left (${JSON.stringify(tiles)})`);
    const src0 = await tileSrc(page, ids[0]);
    const src2 = await tileSrc(page, ids[2]);
    t.ok(src0 === src2 && src0.startsWith('data:image/png'), 'two materials with the same values show the same picture');
    t.ok((await tileSrc(page, ids[1])) !== src0, 'and another material another one');
    await page.screenshot({ path: `${SHOTS}/library-scene.png` });

    // A change redraws that tile only.
    const others = [await tileSrc(page, ids[1]), src2];
    await page.evaluate((id) => window.__sculpt.library.update(id, { roughness: 0.9, clearcoat: 0.5 }), ids[0]);
    await page.waitForFunction(([id, was]) => document.querySelector(`.lib-body[data-tab="materials"] .lib-tile[data-asset="${id}"] img[data-lit]`)?.src !== was, [ids[0], src0], { timeout: 60_000 });
    t.ok((await tileSrc(page, ids[0])) !== src0, 'a changed material has its tile drawn again');
    t.ok((await tileSrc(page, ids[1])) === others[0] && (await tileSrc(page, ids[2])) === others[1], 'and the others stay as they were');

    // A preset and a scene material with the preset's values look alike (the preset's picture is the offline one).
    await page.evaluate(() => window.__sculpt.studio.library.open('materials'));
    await page.click('.lib-where:text-is("Library")');
    await page.evaluate(() => document.querySelector('.lib-body[data-tab="materials"] .lib-tile[data-asset="wax-clay"]').click());
    await page.waitForTimeout(500);
    await page.click('.lib-where:text-is("Scene")');
    const waxId = await page.evaluate(() => window.__sculpt.library.list().find((m) => m.name === 'Wax clay')?.id);
    await page.waitForFunction((id) => !!document.querySelector(`.lib-body[data-tab="materials"] .lib-tile[data-asset="${id}"] img[data-lit]`), waxId, { timeout: 60_000 });
    const lit = await pixelsOf(page, await tileSrc(page, waxId), 96);
    const offline = await pixelsOf(page, '/assets/materials/wax-clay.png', 96);
    const likeness = distance(lit, offline);
    t.ok(likeness.n > 15000 && likeness.mean < 6, `the Wax clay preset's picture and the scene material's are near-identical (mean ${likeness.mean.toFixed(1)}, biggest ${likeness.max} levels, over ${likeness.n / 3} pixels)`);
    for (const id of ['steel', 'gold', 'wet-clay']) {
      await page.click('.lib-where:text-is("Library")');
      await page.evaluate((i) => document.querySelector(`.lib-body[data-tab="materials"] .lib-tile[data-asset="${i}"]`).click(), id);
      await page.waitForTimeout(400);
      await page.click('.lib-where:text-is("Scene")');
      const mid2 = await page.evaluate((n) => window.__sculpt.library.list().find((m) => m.name === n)?.id, { steel: 'Steel', gold: 'Gold', 'wet-clay': 'Wet clay' }[id]);
      await page.waitForFunction((x) => !!document.querySelector(`.lib-body[data-tab="materials"] .lib-tile[data-asset="${x}"] img[data-lit]`), mid2, { timeout: 60_000 });
      const d = distance(await pixelsOf(page, await tileSrc(page, mid2), 96), await pixelsOf(page, `/assets/materials/${id}.png`, 96));
      // A clay is within a few levels. A metal is all reflection of the environment, which the library's own pictures were drawn with (and its ambient occlusion) a little darker.
      const limit = id === 'wet-clay' ? 8 : 18;
      t.ok(d.mean < limit, `${id}: the scene material's picture is close to the preset's (mean ${d.mean.toFixed(1)}, biggest ${d.max})`);
    }

    // The tail line is gone, on both sides.
    t.ok(await page.evaluate(() => !document.querySelector('[data-role="library-tail"]') && !/Lit shows the materials/.test(document.querySelector('.lib-window').textContent)), "the line 'Lit shows the materials again' is gone");
    await page.click('.lib-where:text-is("Library")');
    t.ok(await page.evaluate(() => !document.querySelector('[data-role="library-tail"]')), 'on the Library side too');

    // Closing the library and the panel gives the previewer's memory back.
    await page.evaluate(() => window.__sculpt.studio.library.close?.());
    await page.waitForTimeout(1500);
    const mem = await page.evaluate(() => window.__bozzetto.preview.memory());
    t.ok(mem.targets === 0 && !mem.environment && mem.queued === 0, `with the panel and the library shut, no targets or environment are kept (${JSON.stringify(mem)})`);
    t.eq(errors.length, 0, `no page errors (${errors.join(' | ')})`);
  },

  async rigPreview(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1180, height: 820 });
    await openSculpt(page, base);
    await page.evaluate(() => window.__sculpt.present.enter());
    await page.waitForFunction(() => document.body.classList.contains('presenting'), null, { timeout: 5000 });
    await tapTab(page, 'panel--lighting');
    const save = async (rigId, name, angle) => {
      await page.selectOption('.panel--lighting select', `built:${rigId}`);
      if (angle) await page.evaluate(([az, el]) => window.__bozzetto.lighting.setAngles('key', az, el), angle);
      page.once('dialog', (d) => d.accept(name));
      await page.evaluate(() => [...document.querySelectorAll('.panel--lighting button')].find((b) => b.textContent === 'Save rig…').click());
      await page.waitForFunction((n) => Object.keys(JSON.parse(localStorage.getItem('bz.rigthumbs') ?? '{}')).length >= n, name === 'Rig one' ? 1 : 2, { timeout: 60_000 });
    };
    await save('three_point', 'Rig one', null);
    await save('split', 'Rig two', null);
    const thumbs = await page.evaluate(() => {
      const rigs = JSON.parse(localStorage.getItem('bz.rigs'));
      const all = JSON.parse(localStorage.getItem('bz.rigthumbs'));
      return rigs.map((r) => ({ name: r.name, id: r.id, url: all[r.id] ?? '' }));
    });
    t.ok(thumbs.length === 2 && thumbs.every((x) => x.url.startsWith('data:image/png;base64,')), 'saving a rig keeps a picture with it');
    const px = await Promise.all(thumbs.map((x) => pixelsOf(page, x.url, 96)));
    t.ok(px.every((d) => d[3] === 0 && d[(48 + 48 * 96) * 4 + 3] === 255), 'each is a ball on a clear surround');
    t.ok(distance(px[0], px[1]).max > 30, `and the two rigs have different pictures (up to ${distance(px[0], px[1]).max} levels)`);
    // The three-point picture is close to the built-in rig's own offline one.
    const offline = await pixelsOf(page, '/assets/rigs/three_point.png', 96);
    const d = distance(px[0], offline);
    t.ok(d.mean < 14, `a saved Three-point looks like the built-in rig's picture (mean ${d.mean.toFixed(1)}, biggest ${d.max})`);

    // The library's Lighting tab, Scene side, shows them.
    await page.evaluate(() => window.__sculpt.studio.library.open('lighting'));
    await page.waitForSelector('.lib-window:not([hidden])');
    await page.click('.lib-where:text-is("Scene")');
    await page.waitForTimeout(600);
    const shown = await page.evaluate(() => [...document.querySelectorAll('.lib-body[data-tab="lighting"] .lib-tile:not([hidden])')].map((b) => ({ id: b.dataset.asset, src: b.querySelector('img')?.src ?? '' })));
    t.ok(shown.length === 2 && shown.every((x) => x.src.startsWith('data:image/png')), `its tiles show the pictures (${shown.map((x) => x.id).join()})`);
    await page.screenshot({ path: `${SHOTS}/library-rigs.png` });

    // A rig saved before there were pictures gets one when the tab shows it.
    await page.evaluate(() => localStorage.removeItem('bz.rigthumbs'));
    await page.click('.lib-where:text-is("Library")');
    await page.click('.lib-where:text-is("Scene")');
    await page.waitForFunction(() => Object.keys(JSON.parse(localStorage.getItem('bz.rigthumbs') ?? '{}')).length === 2, null, { timeout: 60_000 });
    t.ok(true, 'a rig with no picture has one made when the library shows it');
    t.eq(errors.length, 0, `no page errors (${errors.join(' | ')})`);
  },
};
