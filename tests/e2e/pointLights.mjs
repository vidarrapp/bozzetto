// Point lights and any number of local lights (package pointlights): a point light is a second kind of local light
// beside the spot, all kept in one list with ids that stay with them (spot1, spot2, point1...), at most eight in
// all, with a budget on how many shadow maps are drawn at once (a spot takes one, a point six).
//
// pointLights: all of that.
import { openSculpt } from './lib.mjs';
import { tapTab } from './lookTabs.mjs';

const SHOTS = '/tmp/claude-0/-home-user-bozzetto/6fb1e4da-2bbc-5c1e-9aed-93e15a9835c4/scratchpad/app/pointlights';

const ready = (page) => page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 90_000 });
const frames = (page, n = 2) => page.evaluate((k) => window.__bozzetto.whenFramesDrawn(k), n);

const snapshot = async (page, key) => {
  await page.evaluate(async (k) => {
    await window.__bozzetto.whenFramesDrawn(2);
    const src = window.__bozzetto.captureCanvas;
    const c = document.createElement('canvas');
    c.width = src.width;
    c.height = src.height;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(src, 0, 0);
    (window.__shots ??= {})[k] = { w: c.width, h: c.height, d: ctx.getImageData(0, 0, c.width, c.height).data };
  }, key);
};

const lums = (page, key, points, half = 2) =>
  page.evaluate(
    ([k, pts, hf]) => {
      const v = window.__bozzetto;
      const shot = window.__shots[k];
      return pts.map((q) => {
        const p = v.camera.position.clone().set(q[0], q[1], q[2]).project(v.camera);
        const x = Math.round(((p.x + 1) / 2) * shot.w);
        const y = Math.round(((1 - p.y) / 2) * shot.h);
        let sum = 0;
        let n = 0;
        for (let dy = -hf; dy <= hf; dy++) {
          for (let dx = -hf; dx <= hf; dx++) {
            const xx = x + dx;
            const yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= shot.w || yy >= shot.h) continue;
            const j = (yy * shot.w + xx) * 4;
            sum += 0.2126 * shot.d[j] + 0.7152 * shot.d[j + 1] + 0.0722 * shot.d[j + 2];
            n++;
          }
        }
        return n ? sum / n : NaN;
      });
    },
    [key, points, half],
  );

const counters = (page) => page.evaluate(() => window.__bozzetto.renderCounters());
const grew = (a, b) => Object.fromEntries(Object.keys(a).filter((k) => b[k] !== a[k]).map((k) => [k, b[k] - a[k]]));
const ids = (page) => page.evaluate(() => window.__bozzetto.lighting.localIds().join(','));
const state = (page) => page.evaluate(() => window.__bozzetto.lighting.spotState());
const subject = (page) =>
  page.evaluate(() => {
    const v = window.__bozzetto;
    const b = v.subjectBoundsNow();
    return { min: b.min.toArray(), max: b.max.toArray(), c: b.getCenter(b.min.clone()).toArray(), R: (b.max.x - b.min.x) / 2, y: v.ground.position.y };
  });

async function intoPresent(page, base, query = '') {
  await openSculpt(page, base, `&nosplash=1${query}`);
  await ready(page);
  await page.evaluate(() => window.__sculpt.present.enter());
  await page.waitForFunction(() => document.body.classList.contains('presenting'), null, { timeout: 8000 });
  await page.evaluate(() => {
    const v = window.__bozzetto;
    v.setAntialias('always');
    v.setGround('floor');
    const L = v.lighting;
    const rig = L.rigValues();
    rig.lights = rig.lights.map((l) => ({ ...l, enabled: false }));
    rig.ambient = { ...rig.ambient, intensity: 0.05 };
    L.applyRig(rig);
  });
  await frames(page, 3);
}

export const suites = {
  async pointLights(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1180, height: 820 });
    await intoPresent(page, base);
    const s = await subject(page);
    const R = s.R;
    const floorAt = (x, z) => [s.c[0] + x, s.y, s.c[2] + z];

    // --- a point light: names, defaults, placement ---------------------------------------------------
    t.eq(await ids(page), '', 'a fresh scene has no local light');
    const p1 = await page.evaluate(() => window.__bozzetto.lighting.addSpot('point'));
    t.eq(p1, 'point1', 'adding a point makes Point 1');
    await frames(page, 3);
    const d = (await state(page))[0];
    t.ok(d.type === 'point' && d.label === 'Point 1' && d.enabled && d.castShadow === false && d.range === 0, `defaults: on, shadow off, no range limit (${d.label}, ${d.castShadow}, ${d.range})`);
    const H = s.max[1] - s.min[1];
    t.ok(Math.abs(Math.hypot(d.position[0], d.position[1] - H / 2, d.position[2]) - 2 * H) < 0.5 && d.position[1] > H / 2, `above and to the side, twice the height away (${d.position.map((n) => n.toFixed(1))})`);

    // --- it lights the model ---------------------------------------------------------------------------
    const put = (id, patch) => page.evaluate(([i, p]) => window.__bozzetto.lighting.setSpot(i, p), [id, patch]);
    await put('point1', { enabled: false });
    await frames(page, 3);
    await snapshot(page, 'dark');
    const near = floorAt(2 * R, 0);
    const far = floorAt(-6 * R, 0);
    const [darkNear] = await lums(page, 'dark', [near]);
    await put('point1', { enabled: true, position: [2 * R, 3 * R, 0.0001], castShadow: false, intensity: 3 });
    await frames(page, 3);
    await snapshot(page, 'lit');
    const [litNear, litFar] = await lums(page, 'lit', [near, far]);
    t.ok(litNear > darkNear + 20, `pixels near the point light are brighter than without it (${darkNear.toFixed(0)} to ${litNear.toFixed(0)})`);
    // Range: a short range lights what is near and nothing far.
    await put('point1', { range: 4 * R });
    await frames(page, 3);
    await snapshot(page, 'ranged');
    const [rNear, rFar] = await lums(page, 'ranged', [near, far]);
    t.ok(rNear > darkNear + 10 && rFar <= litFar + 1, `a range keeps the light near (${rNear.toFixed(0)} near, ${rFar.toFixed(0)} far, no limit gave ${litFar.toFixed(0)})`);
    await put('point1', { range: 0 });

    // --- shadows off by default, on gives a shadow on the ground -----------------------------------------
    await put('point1', { position: [-4 * R, 4.5 * R, 0.0001], intensity: 4, castShadow: false });
    await frames(page, 3);
    await snapshot(page, 'unshadowed');
    const behind = floorAt(2.2 * R, 0);
    const [lit] = await lums(page, 'unshadowed', [behind]);
    await put('point1', { castShadow: true });
    await frames(page, 4);
    await snapshot(page, 'shadowed');
    const [dark] = await lums(page, 'shadowed', [behind]);
    t.ok(lit > 20 && dark < lit * 0.7, `its shadow falls on the floor: ${dark.toFixed(0)} with it, ${lit.toFixed(0)} without`);
    await page.screenshot({ path: `${SHOTS}/pointlights-test-shadow.png` });
    await put('point1', { castShadow: false });

    // --- no build for a slider move or a drag -------------------------------------------------------------
    await put('point1', { castShadow: true });
    await frames(page, 4);
    const c1 = await counters(page);
    for (const p of [{ intensity: 2 }, { range: 300 }, { softness: 9 }, { position: [R, 5 * R, 3 * R] }, { color: '#aabbff' }]) {
      await put('point1', p);
      await frames(page, 2);
    }
    await page.evaluate(() => {
      for (let i = 0; i < 6; i++) window.__bozzetto.lighting.nudge('point1', 5, 2);
    });
    await frames(page, 3);
    t.eq(JSON.stringify(grew(c1, await counters(page))), '{}', 'moving its sliders or swinging it builds no shader, pipeline, texture or buffer');
    await put('point1', { castShadow: false, range: 0 });

    // --- three spots and two points at once ---------------------------------------------------------------
    await page.evaluate(() => {
      const L = window.__bozzetto.lighting;
      L.addSpot();
      L.addSpot();
      L.addSpot();
      L.addSpot('point');
    });
    await frames(page, 3);
    t.eq(await ids(page), 'point1,spot1,spot2,spot3,point2', 'three spots and two points are five local lights, in the order they were added');
    t.eq(await page.evaluate(() => window.__bozzetto.lamps.shownIds().length), 5, 'five lamps are drawn');
    t.ok(await page.evaluate(() => window.__bozzetto.lighting.canAddSpot()), 'there is room for more');

    // --- keys 4 and up pick local lights in list order ------------------------------------------------------
    await tapTab(page, 'panel--lighting');
    const picked = () => page.evaluate(() => window.__sculpt.present.pickedLight());
    await page.keyboard.press('4');
    t.eq(await picked(), 'point1', '4 picks the first local light');
    await page.keyboard.press('6');
    t.eq(await picked(), 'spot2', '6 picks the third');
    await page.keyboard.press('8');
    t.eq(await picked(), 'point2', '8 picks the fifth');
    await page.keyboard.press('3');
    t.eq(await picked(), 'rim', '3 is still the rim');
    await page.keyboard.press('9');
    t.eq(await picked(), 'rim', '9 with no sixth local light picks nothing');

    // --- delete and undo ------------------------------------------------------------------------------------
    await page.keyboard.press('5');
    t.eq(await picked(), 'spot1', '5 picks Spot 1');
    await page.keyboard.press('Delete');
    t.eq(await ids(page), 'point1,spot2,spot3,point2', 'Delete takes the picked local light out');
    await page.keyboard.press('Control+z');
    await page.waitForFunction(() => window.__bozzetto.lighting.hasSpot('spot1'), null, { timeout: 5000 });
    t.eq(await ids(page), 'point1,spot1,spot2,spot3,point2', 'undo brings it back where it was in the list');

    // --- the total: Create greys both lights --------------------------------------------------------------------
    await page.evaluate(() => {
      const L = window.__bozzetto.lighting;
      while (L.canAddSpot()) L.addSpot('point');
    });
    t.eq(await page.evaluate(() => window.__bozzetto.lighting.spotCount()), 8, 'eight is the total');
    t.eq(await page.evaluate(() => window.__bozzetto.lighting.addSpot()), null, 'a ninth is refused');
    await tapTab(page, 'panel--scene');
    await page.evaluate(() => [...document.querySelectorAll('.panel--scene button')].find((b) => b.textContent === 'Create')?.click());
    const greyed = await page.evaluate(() =>
      ['create-spot', 'create-point'].map((r) => {
        const b = [...document.querySelectorAll(`[data-role="${r}"]`)].find((e) => e.offsetParent !== null);
        return b ? { disabled: b.disabled, title: b.title } : null;
      }),
    );
    t.ok(greyed.every((g) => g && g.disabled && /most is 8/.test(g.title)), `Create greys Spot light and Point light at eight, with the reason (${JSON.stringify(greyed)})`);
    await page.keyboard.press('Escape');

    // --- the shadow budget -----------------------------------------------------------------------------------
    await page.evaluate(() => {
      const L = window.__bozzetto.lighting;
      for (const id of L.localIds()) L.removeSpot(id);
      L.addSpot('point');
      L.addSpot('point');
      L.addSpot('spot');
      L.setSpot('point1', { castShadow: true });
    });
    const info = await page.evaluate(() => window.__bozzetto.lighting.shadowBudgetInfo());
    t.ok(info.budget >= 6 && info.used <= info.budget, `a budget is in force (${JSON.stringify(info)})`);
    // Key, Fill and Rim take a map each; the first point takes six; a second point does not fit on this tier.
    await page.evaluate(() => {
      const L = window.__bozzetto.lighting;
      L.setEnabled('key', true);
      L.setEnabled('fill', true);
      L.setEnabled('rim', true);
      L.setSpot('point2', { castShadow: true });
    });
    const after = await state(page);
    const saved = after.filter((x) => x.castShadow).map((x) => x.id);
    const cast = (await page.evaluate(() => window.__bozzetto.lighting.shadowBudgetInfo())).casting;
    t.ok(cast.includes('point1') && !cast.includes('point2') && saved.includes('point2'), `over the budget the first keeps its shadow and the later one does not, its box kept (casting ${cast}, ticked ${saved})`);
    t.eq(after.find((x) => x.id === 'point2').shadowLocked, 'budget', 'and its row is locked for the budget');
    await tapTab(page, 'panel--lighting');
    await page.keyboard.press('5');
    await page.waitForFunction(() => document.querySelector('[data-role="shadow-locked-why"]'), null, { timeout: 5000 });
    t.eq(
      await page.evaluate(() => document.querySelector('[data-role="shadow-locked-why"]').textContent),
      'Shadows are on for as many lights as this device draws at once. Turn one off to use it here.',
      'the Lighting tab greys Casts shadow and says why',
    );
    await page.screenshot({ path: `${SHOTS}/pointlights-test-locked.png` });
    // A rig over the budget keeps the first lights' shadows and saves all it was given.
    const kept = await page.evaluate(() => {
      const L = window.__bozzetto.lighting;
      const rig = L.rigValues();
      const mk = (n) => ({ ...rig.spots[0], type: 'point', id: `point${n}`, castShadow: true });
      rig.spots = [mk(1), mk(2), mk(3)];
      L.applyRig(rig);
      return { casting: L.shadowBudgetInfo().casting, saved: L.rigValues().spots.map((x) => x.castShadow) };
    });
    t.ok(kept.casting[0] === 'point1' && kept.casting.length < 3 && kept.saved.every(Boolean), `a rig over the budget keeps the first shadows and changes nothing saved (${JSON.stringify(kept)})`);

    // --- an old scene with spot1 and spot2 loads with the same values and names ---------------------------------
    const old = await page.evaluate(() => {
      const L = window.__bozzetto.lighting;
      L.applyState({
        spots: {
          spot2: { enabled: true, intensity: 2.5, color: '#88ccff', position: [11, 22, 33], aim: [1, 2, 3], angle: 20, penumbra: 0.7, castShadow: false, softness: 7 },
          spot1: { enabled: false, intensity: 1.5, color: '#ffeedd', position: [5, 60, 70], aim: null, angle: 33, penumbra: 0.1, castShadow: true, softness: 4 },
        },
      });
      const out = L.spotState().map((x) => ({ id: x.id, label: x.label, type: x.type, enabled: x.enabled, intensity: x.intensity, color: x.color, position: x.position, aim: x.aim, angle: x.angle, penumbra: x.penumbra, softness: x.softness, castShadow: x.castShadow }));
      return { out, written: L.serialize() };
    });
    t.eq(old.out.map((x) => `${x.id}:${x.label}:${x.type}`).join(','), 'spot1:Spot 1:spot,spot2:Spot 2:spot', 'an old scene record loads as Spot 1 and Spot 2');
    const o2 = old.out[1];
    t.ok(o2.intensity === 2.5 && o2.color === '#88ccff' && o2.position.join() === '11,22,33' && o2.aim.join() === '1,2,3' && o2.angle === 20 && o2.penumbra === 0.7 && o2.softness === 7 && o2.castShadow === false, 'with the values it was saved with');
    const o1 = old.out[0];
    t.ok(o1.enabled === false && o1.aim === null && o1.angle === 33 && o1.castShadow === true, 'the first too, switched off, aimed at the centre');
    t.ok(Array.isArray(old.written.locals) && old.written.locals.length === 2 && !('spots' in old.written), 'and it is written in the new form: a list of local lights');

    // --- a rig round trip keeps both types --------------------------------------------------------------------------
    const round = await page.evaluate(() => {
      const L = window.__bozzetto.lighting;
      L.addSpot('point');
      L.setSpot('point1', { position: [9, 8, 7], range: 123, intensity: 1.25, color: '#ccddee', castShadow: true, softness: 3 });
      const rig = JSON.parse(JSON.stringify(L.rigValues()));
      L.applyPreset('three_point');
      const gone = L.spotCount();
      L.applyRig(rig);
      const back = L.rigValues();
      const record = JSON.parse(JSON.stringify(L.serialize()));
      L.applyPreset('three_point');
      L.applyState(record);
      return { gone, ids: back.spots.map((x) => `${x.id}:${x.type}`).join(','), point: back.spots.find((x) => x.id === 'point1'), again: L.localIds().join(',') };
    });
    t.eq(round.gone, 0, 'loading a preset replaces the local lights');
    t.eq(round.ids, 'spot1:spot,spot2:spot,point1:point', 'a saved rig keeps its spots and its point');
    t.ok(round.point.range === 123 && round.point.position.join() === '9,8,7' && round.point.intensity === 1.25 && round.point.color === '#ccddee', "with the point light's values");
    t.eq(round.again, 'spot1,spot2,point1', 'and the record of the scene keeps them too');

    t.eq(errors.length, 0, `no page errors (${errors.join('; ')})`);
  },
};
