// Clear coat and soft subsurface on a material (package matphys). The default sphere is drawn through the
// viewer's own still capture and compared with itself:
//   - the four values save with the scene and load again; an old scene with none loads as it was;
//   - bad values (out of range, the wrong kind) are cleaned on the way in;
//   - strength 0 draws exactly as no value at all;
//   - subsurface lifts and warms the surface, and does not make the lit side brighter;
//   - clear coat adds a highlight;
//   - the Material panel's rows follow (Coat roughness and Subsurface colour only while their strength is
//     above 0), and dragging them builds nothing.
import { openSculpt } from './lib.mjs';

const frames = (page, n = 2) => page.evaluate((k) => window.__bozzetto.whenFramesDrawn(k), n);

/** Draw a still and keep it as `name` in the page (window.__mp): the pictures are compared in the page. */
const keep = (page, name) =>
  page.evaluate(async (n) => {
    const v = window.__bozzetto;
    await v.whenFramesDrawn(2);
    const { width, height } = v.beginStills(1);
    try {
      const c = document.createElement('canvas');
      c.width = width;
      c.height = height;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      await v.drawStill(ctx, 1);
      (window.__mp ??= {})[n] = { d: ctx.getImageData(0, 0, width, height).data, width, height };
    } finally {
      v.endStills();
    }
  }, name);

/** How picture `b` differs from picture `a`: the biggest change, and what the changed pixels did. */
const compare = (page, a, b) =>
  page.evaluate(
    ([an, bn]) => {
      const A = window.__mp[an];
      const B = window.__mp[bn];
      let max = 0;
      let n = 0;
      let dR = 0;
      let dG = 0;
      let dB = 0;
      let lighter = 0;
      let darker = 0;
      let maxA = 0;
      let maxB = 0;
      let bright = 0;
      for (let i = 0; i < A.d.length; i += 4) {
        const r = B.d[i] - A.d[i];
        const g = B.d[i + 1] - A.d[i + 1];
        const b2 = B.d[i + 2] - A.d[i + 2];
        const m = Math.max(Math.abs(r), Math.abs(g), Math.abs(b2));
        max = Math.max(max, m);
        const la = Math.max(A.d[i], A.d[i + 1], A.d[i + 2]);
        const lb = Math.max(B.d[i], B.d[i + 1], B.d[i + 2]);
        maxA = Math.max(maxA, la);
        maxB = Math.max(maxB, lb);
        if (lb > 235) bright++;
        if (m > 2) {
          n++;
          dR += r;
          dG += g;
          dB += b2;
          if (lb > la) lighter++;
          else if (lb < la) darker++;
        }
      }
      return { max, changed: n, meanR: n ? dR / n : 0, meanG: n ? dG / n : 0, meanB: n ? dB / n : 0, lighter, darker, maxA, maxB, bright };
    },
    [a, b],
  );

const setMaterial = (page, patch) =>
  page.evaluate(async (p) => {
    const { library, session } = window.__sculpt;
    library.update(library.materialFor(session.getMesh()).id, p);
    await window.__bozzetto.whenFramesDrawn(2);
  }, patch);

/** A saved scene's record with `edit` (a function body on its first material) applied, written and opened again; the material as it then stands. */
const reopen = (page, edit) =>
  page.evaluate(async (src) => {
    const { file } = window.__sculpt;
    const rec = await file.unpack(await file.pack());
    new Function('m', src)(rec.materials[0]);
    await file.open(await file.packRecord(rec));
    await window.__bozzetto.whenFramesDrawn(2);
    const { library, session } = window.__sculpt;
    return JSON.parse(JSON.stringify(library.materialFor(session.getMesh())));
  }, edit);

const rowsOf = (page) =>
  page.evaluate(() => {
    const out = {};
    for (const r of document.querySelectorAll('.panel--material .section .label-row, .panel--material .section label')) {
      const name = r.querySelector('span')?.textContent?.trim();
      if (name) out[name] = !r.closest('[hidden]') && !r.hidden;
    }
    return out;
  });

const drag = (page, label, values) =>
  page.evaluate(
    async ([l, vs]) => {
      const row = [...document.querySelectorAll('.panel--material label, .panel--material .label-row')].find((e) => e.querySelector('span')?.textContent?.trim() === l);
      const input = row.querySelector('input[type=range]');
      for (const v of vs) {
        input.value = String(v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        await window.__bozzetto.whenFramesDrawn(1);
      }
      input.dispatchEvent(new Event('change', { bubbles: true }));
    },
    [label, values],
  );

export const suites = {
  async materialPhys(page, base, t) {
    await openSculpt(page, base);
    await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 60000 }).catch(() => {});
    // The default material is the library's Plasteline now: the same grey-green clay, subsurface 0.2.
    t.ok(await page.evaluate(() => { const m = window.__sculpt.library.list()[0]; return m.name === 'Plasteline' && m.subsurface === 0.2; }), 'the default material is the library Plasteline (subsurface 0.2)');
    // A matte clay, so the plain picture has no highlight to speak of. The default is no longer
    // value-less, so the four physical values are cleared to give the plain picture its baseline.
    await setMaterial(page, { roughness: 0.7, clearcoat: undefined, clearcoatRoughness: undefined, subsurface: undefined, subsurfaceColor: undefined });
    await keep(page, 'plain');

    // --- no value, and strength 0, draw the same -------------------------------------------------
    await setMaterial(page, { clearcoat: 0, clearcoatRoughness: 0.3, subsurface: 0, subsurfaceColor: '#ff0000' });
    await keep(page, 'zero');
    const zero = await compare(page, 'plain', 'zero');
    t.ok(zero.max === 0, `strength 0 draws exactly as no value (largest change ${zero.max} levels)`);

    // --- subsurface -----------------------------------------------------------------------------
    await setMaterial(page, { subsurface: 0.6, subsurfaceColor: '#e8643c' });
    await keep(page, 'sss');
    const sss = await compare(page, 'plain', 'sss');
    t.ok(sss.changed > 500, `subsurface changes the picture (${sss.changed} pixels)`);
    t.ok(sss.lighter > 0 && sss.darker === 0, `it only lifts the surface (${sss.lighter} lighter, ${sss.darker} darker)`);
    t.ok(sss.meanR > sss.meanB + 1 && sss.meanR > sss.meanG, `and warms it: mean change red ${sss.meanR.toFixed(1)}, green ${sss.meanG.toFixed(1)}, blue ${sss.meanB.toFixed(1)}`);
    t.ok(sss.maxB <= sss.maxA + 2, `the lit side is no brighter than before (brightest ${sss.maxA} then ${sss.maxB})`);
    await setMaterial(page, { subsurfaceColor: '#3c64e8' });
    await keep(page, 'sssBlue');
    const blue = await compare(page, 'plain', 'sssBlue');
    t.ok(blue.meanB > blue.meanR, `the tint decides the colour (blue ${blue.meanB.toFixed(1)} against red ${blue.meanR.toFixed(1)})`);
    await setMaterial(page, { subsurface: 0, subsurfaceColor: '#e8643c' });

    // --- clear coat -----------------------------------------------------------------------------
    await setMaterial(page, { roughness: 0.5, clearcoat: 0 });
    await keep(page, 'noCoat');
    await setMaterial(page, { clearcoat: 0.9, clearcoatRoughness: 0.05 });
    await keep(page, 'coat');
    const coat = await compare(page, 'noCoat', 'coat');
    t.ok(coat.changed > 20 && coat.maxB > coat.maxA, `clear coat adds a highlight (brightest ${coat.maxA} then ${coat.maxB}, ${coat.bright} pixels near white)`);
    await setMaterial(page, { clearcoat: 0 });

    // --- the panel: rows, and a drag builds nothing --------------------------------------------
    await page.evaluate(() => document.querySelector('.panel--material .panel__handle')?.click());
    await page.waitForTimeout(400);
    let r = await rowsOf(page);
    t.ok('Clear coat' in r && 'Coat roughness' in r && 'Subsurface' in r && 'Subsurface colour' in r, `the Surface section has the four rows (${Object.keys(r).join(', ')})`);
    t.ok(r['Clear coat'] && r['Subsurface'] && !r['Coat roughness'] && !r['Subsurface colour'], `Coat roughness and Subsurface colour are hidden while their strength is 0 (${JSON.stringify(r)})`);
    await drag(page, 'Clear coat', [0.3]);
    await drag(page, 'Subsurface', [0.3]);
    await frames(page, 3);
    r = await rowsOf(page);
    t.ok(r['Coat roughness'] && r['Subsurface colour'], `and show once it is above 0 (${JSON.stringify(r)})`);
    t.ok(await page.evaluate(() => { const m = window.__sculpt.library.list()[0]; return Math.abs(m.clearcoat - 0.3) < 0.02 && Math.abs(m.subsurface - 0.3) < 0.02; }), 'the sliders write the material');
    const c0 = await page.evaluate(() => window.__bozzetto.renderCounters());
    await drag(page, 'Clear coat', [0.5, 0.8, 0.2, 0]);
    await drag(page, 'Coat roughness', [0.2, 0.6]);
    await drag(page, 'Subsurface', [0.9, 0.5, 0.1, 0]);
    await drag(page, 'Clear coat', [0.4]);
    await drag(page, 'Subsurface', [0.4]);
    await frames(page, 3);
    const c1 = await page.evaluate(() => window.__bozzetto.renderCounters());
    t.ok(c1.nodeBuilds === c0.nodeBuilds && c1.programs === c0.programs && c1.pipelines === c0.pipelines, `dragging the rows builds nothing (${JSON.stringify(c0)} then ${JSON.stringify(c1)})`);

    // --- save and load --------------------------------------------------------------------------
    await setMaterial(page, { clearcoat: 0.6, clearcoatRoughness: 0.25, subsurface: 0.4, subsurfaceColor: '#d05020' });
    await keep(page, 'before');
    const saved = await reopen(page, '');
    t.ok(saved.clearcoat === 0.6 && saved.clearcoatRoughness === 0.25 && saved.subsurface === 0.4 && saved.subsurfaceColor === '#d05020', `the values save and load (${JSON.stringify(saved)})`);
    await keep(page, 'after');
    const same = await compare(page, 'before', 'after');
    t.ok(same.max <= 1, `and the opened scene draws as it did (largest change ${same.max})`);
    t.ok(await page.evaluate(() => { const u = window.__bozzetto.display.userData; return u.clearcoat === 0.6 && u.subsurface === 0.4; }), "the object's display carries them");
    const slider = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.panel--material label, .panel--material .label-row')].find((e) => e.querySelector('span')?.textContent?.trim() === 'Subsurface');
      return Number(row.querySelector('input[type=range]').value);
    });
    t.ok(Math.abs(slider - 0.4) < 0.02, `the panel reads them (${slider})`);

    // --- an old scene: none of the four ---------------------------------------------------------
    const old = await reopen(page, 'delete m.clearcoat; delete m.clearcoatRoughness; delete m.subsurface; delete m.subsurfaceColor;');
    t.ok(old.clearcoat === undefined && old.subsurface === undefined, `a scene without them loads without them (${JSON.stringify(old)})`);
    await keep(page, 'old');
    const olds = await compare(page, 'noCoat', 'old');
    t.ok(olds.max <= 1, `and draws as a plain material (largest change ${olds.max})`);

    // --- bad values -----------------------------------------------------------------------------
    const bad = await reopen(page, "m.clearcoat = 5; m.clearcoatRoughness = 'x'; m.subsurface = -3; m.subsurfaceColor = 'url(https://elsewhere/p)';");
    t.ok(bad.clearcoat === 1 && bad.clearcoatRoughness === undefined && bad.subsurface === 0 && bad.subsurfaceColor === undefined, `bad values are clamped or dropped (${JSON.stringify(bad)})`);
    const odd = await reopen(page, 'm.clearcoat = null; m.subsurface = 0.5; m.subsurfaceColor = "#ABCDEF";');
    t.ok(odd.clearcoat === undefined && odd.subsurface === 0.5 && odd.subsurfaceColor === '#abcdef', `a missing one is left out and a colour is written plainly (${JSON.stringify(odd)})`);
  },
};
