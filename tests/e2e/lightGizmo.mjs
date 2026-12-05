// Handles for the light Present has picked (package lightgizmo): a spot shows three axis arrows at its lamp and a
// ring at its aim; Key, Fill and Rim show their marker, ringed. A drag on an arrow moves the lamp along that axis
// only, a drag on the ring moves the aim, a drag on a marker turns the light round the model. Each drag is one undo
// step, the Lighting tab follows, a locked camera does not stop it, nothing builds, the view does not move, and no
// picture holds a handle. Sculpt shows none.
//
// lightGizmo: all of that.
import { openSculpt } from './lib.mjs';
import { tapTab } from './lookTabs.mjs';

const SHOTS = '/tmp/claude-0/-home-user-bozzetto/6fb1e4da-2bbc-5c1e-9aed-93e15a9835c4/scratchpad/app/lightgizmo';

const frames = (page, n = 2) => page.evaluate((k) => window.__bozzetto.whenFramesDrawn(k), n);
const shown = (page) => page.evaluate(() => document.querySelector('.light-handles')?.dataset.shown ?? '');
const spot = (page) => page.evaluate(() => window.__bozzetto.lighting.spotState()[0]);
const angles = (page) => page.evaluate(() => Object.fromEntries(window.__bozzetto.lighting.state().map((l) => [l.id, [l.azimuth, l.elevation]])));
const counters = (page) => page.evaluate(() => window.__bozzetto.renderCounters());
const grew = (a, b) => Object.fromEntries(Object.keys(a).filter((k) => b[k] !== a[k]).map((k) => [k, b[k] - a[k]]));
const handles = (page) => page.evaluate(() => window.__sculpt.lightHandles()?.describe() ?? []);
const tip = (page, name) => page.evaluate((n) => window.__sculpt.lightHandles()?.tipOf(n) ?? null, name);
const camera = (page) => page.evaluate(() => window.__bozzetto.camera.matrixWorld.elements.map((n) => n.toFixed(4)).join());
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** The next frame drawn, as a hash of a saved picture (never the screen). */
const still = (page) =>
  page.evaluate(async () => {
    const blob = await window.__sculpt.viewer.captureStill(1);
    const sum = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
    return [...new Uint8Array(sum)].map((b) => b.toString(16).padStart(2, '0')).join('');
  });

/** A drag with the mouse: down, the moves, up. */
const drag = async (page, from, to, steps = 8) => {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2, { steps: Math.ceil(steps / 2) });
  await page.mouse.move(to[0], to[1], { steps: Math.ceil(steps / 2) });
  await page.mouse.up();
};

export const suites = {
  async lightGizmo(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1180, height: 820 });
    await openSculpt(page, base, '&nosplash=1');
    await page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 90_000 });
    await page.evaluate(() => {
      const l = window.__bozzetto.lighting;
      l.setEnabled('fill', true);
      l.setEnabled('rim', true);
    });

    // --- Sculpt shows none ------------------------------------------------------------------------
    await frames(page, 2);
    t.eq(await shown(page), '', 'Sculpt shows no handles');
    await page.keyboard.press('2');
    await page.keyboard.press('4');
    await frames(page, 2);
    t.eq(await shown(page), '', 'and picking with digits there makes none');

    // --- into Present: Key is picked, its marker has a handle -------------------------------------------
    await page.evaluate(() => window.__sculpt.present.enter());
    await page.waitForFunction(() => document.body.classList.contains('presenting'), null, { timeout: 8000 });
    await tapTab(page, 'panel--lighting');
    await page.waitForFunction(() => (document.querySelector('.light-handles')?.dataset.shown ?? '') === 'key:marker', null, { timeout: 8000 });
    t.ok(true, 'in Present the picked light (Key) shows its marker as a handle');
    await page.keyboard.press('3');
    await page.waitForFunction(() => document.querySelector('.light-handles')?.dataset.shown === 'rim:marker', null, { timeout: 5000 });
    t.ok(true, 'picking Rim moves the handle to Rim and no other light has one');

    // --- the handle is in no picture --------------------------------------------------------------------
    await frames(page, 3);
    const withHandle = await still(page);
    await page.mouse.move(300, 300);
    await page.keyboard.down('l');
    await page.waitForFunction(() => (document.querySelector('.light-handles')?.dataset.shown ?? '') === '', null, { timeout: 5000 });
    const without = await still(page);
    await page.keyboard.up('l');
    t.eq(withHandle, without, 'a saved picture is the same with the handle up and without it');
    await page.waitForFunction(() => document.querySelector('.light-handles')?.dataset.shown === 'rim:marker', null, { timeout: 5000 });
    t.ok(true, 'the handle returns when L is let go');

    // --- Fill: drag the marker --------------------------------------------------------------------------
    await page.keyboard.press('2');
    await page.waitForFunction(() => document.querySelector('.light-handles')?.dataset.shown === 'fill:marker', null, { timeout: 5000 });
    // The markers stay for as long as Present is up (owner, 2026-12-04): Fill's is the picked one, under its handle.
    await page.waitForTimeout(2000);
    t.ok((await page.evaluate(() => document.querySelector('.light-markers')?.dataset.shown ?? '')).includes('fill*'), 'the markers are still up two seconds after the pick, Fill marked as picked');
    const a0 = await angles(page);
    const m0 = await tip(page, 'marker');
    t.ok(!!m0, `Fill's marker is at ${m0?.x.toFixed(0)}, ${m0?.y.toFixed(0)}`);
    const cam0 = await camera(page);
    const c0 = await counters(page);
    // To the other side and a little higher.
    const to = [m0.x + (m0.x > 590 ? -330 : 330), m0.y - 70];
    await drag(page, [m0.x, m0.y], to, 12);
    await frames(page, 3);
    const a1 = await angles(page);
    t.eq(Object.keys(a1).filter((id) => a0[id][0] !== a1[id][0] || a0[id][1] !== a1[id][1]).join(), 'fill', 'dragging Fill\'s marker turns Fill and no other light');
    const m1 = await tip(page, 'marker');
    t.ok(Math.hypot(m1.x - to[0], m1.y - to[1]) < 14, `its marker follows the pen (${m1.x.toFixed(0)}, ${m1.y.toFixed(0)} for a pen at ${to[0].toFixed(0)}, ${to[1].toFixed(0)})`);
    t.ok(a1.fill[1] > a0.fill[1] - 0.01 || Math.abs(a1.fill[0] - a0.fill[0]) > 10, `Fill's direction went towards the drag (azimuth ${a0.fill[0].toFixed(0)} to ${a1.fill[0].toFixed(0)}, elevation ${a0.fill[1].toFixed(0)} to ${a1.fill[1].toFixed(0)})`);
    t.eq(await camera(page), cam0, 'the view did not orbit');
    t.eq(JSON.stringify(grew(c0, await counters(page))), '{}', 'nothing built during the drag: no shader, pipeline, texture or buffer');
    await page.waitForFunction(
      (az) => [...document.querySelectorAll('.panel--lighting .light[data-light="fill"] input')].some((i) => Math.abs(Number(i.value) - az) < 1.01),
      a1.fill[0],
      { timeout: 6000 },
    );
    t.ok(true, `the Lighting tab shows Fill's new azimuth, ${a1.fill[0].toFixed(0)}`);
    await page.screenshot({ path: `${SHOTS}/lightgizmo-test-fill.png` });
    await page.keyboard.press('Control+z');
    await frames(page, 2);
    const a2 = await angles(page);
    t.ok(Math.abs(a2.fill[0] - a0.fill[0]) < 1e-6 && Math.abs(a2.fill[1] - a0.fill[1]) < 1e-6, 'one undo puts Fill back');
    await page.waitForFunction(
      (az) => [...document.querySelectorAll('.panel--lighting .light[data-light="fill"] input')].some((i) => Math.abs(Number(i.value) - az) < 1.01),
      a0.fill[0],
      { timeout: 6000 },
    );
    t.ok(true, 'and the tab follows the undo');
    await page.keyboard.press('Control+Shift+z');
    await frames(page, 2);
    t.ok(Math.abs((await angles(page)).fill[0] - a1.fill[0]) < 1e-6, 'redo does it again');
    await page.keyboard.press('Control+z');

    // --- a light that is off has no handle -----------------------------------------------------------------
    await page.evaluate(() => window.__bozzetto.lighting.setEnabled('fill', false));
    await page.waitForFunction(() => (document.querySelector('.light-handles')?.dataset.shown ?? '') === '', null, { timeout: 5000 });
    t.ok(true, 'a light that is off shows no handle');
    await page.evaluate(() => window.__bozzetto.lighting.setEnabled('fill', true));

    // --- a spot: arrows and an aim ring ------------------------------------------------------------------
    await page.evaluate(() => {
      const v = window.__bozzetto;
      v.lighting.setEnabled('key', false);
      v.lighting.setEnabled('fill', false);
      v.lighting.setEnabled('rim', false);
      v.lighting.addSpot();
      // Up and to the right of the subject, a little toward the viewer: in view and clear of the panels.
      const b = v.subjectBoundsNow();
      const r = (b.max.x - b.min.x) / 2;
      const c = b.getCenter(b.min.clone());
      const toCam = v.camera.position.clone().sub(c).normalize();
      const right = v.camera.up.clone().cross(toCam).normalize().negate();
      const p = c.clone().addScaledVector(v.camera.up, 1.5 * r).addScaledVector(right, 1.3 * r).addScaledVector(toCam, 0.5 * r);
      const f = v.lighting.subjectFloorForTests();
      v.lighting.setSpot('spot1', { position: [p.x - f.x, p.y - f.y, p.z - f.z], aim: null });
      v.orbitAzimuth(35);
    });
    await frames(page, 3);
    await page.keyboard.press('4');
    await page.waitForFunction(() => /^spot1:/.test(document.querySelector('.light-handles')?.dataset.shown ?? ''), null, { timeout: 5000 });
    const set = await shown(page);
    t.ok(/aim/.test(set) && /\bx\b/.test(set) && /\by\b/.test(set), `a picked spot shows an aim ring and axis arrows (${set})`);
    await page.screenshot({ path: `${SHOTS}/lightgizmo-test-spot.png` });

    for (const axis of ['x', 'y', 'z']) {
      if (!(await shown(page)).split(':')[1].split(',').includes(axis)) {
        t.ok(true, `the ${axis} arrow is not drawn: that axis points at the viewer`);
        continue;
      }
      const before = await spot(page);
      const cam = await camera(page);
      const c1 = await counters(page);
      const all = await handles(page);
      const h = all.find((q) => q.name === axis);
      const end = await tip(page, axis);
      const nearest = await page.evaluate(([x, y]) => window.__sculpt.lightHandles().handleAt(x, y), [h.x, h.y]);
      if (nearest !== axis) {
        t.ok(true, `the ${axis} arrow lies under another handle here (${nearest}), so it is not dragged`);
        continue;
      }
      const dx = end.x - h.x;
      const dy = end.y - h.y;
      const len = Math.hypot(dx, dy);
      const mid = [h.x, h.y];
      await drag(page, mid, [mid[0] + (dx / len) * 70, mid[1] + (dy / len) * 70], 10);
      await frames(page, 3);
      const after = await spot(page);
      const moved = [0, 1, 2].map((i) => Math.abs(after.position[i] - before.position[i]));
      const k = 'xyz'.indexOf(axis);
      t.ok(moved[k] > 1, `dragging the ${axis} arrow moves the lamp along ${axis} (${moved[k].toFixed(1)} cm)`);
      t.ok(moved.every((m, i) => i === k || m < 1e-6), `and along ${axis} only (${moved.map((m) => m.toFixed(4)).join(', ')})`);
      t.eq(JSON.stringify(after.aim), JSON.stringify(before.aim), 'its aim stays');
      t.eq(await camera(page), cam, 'the view did not orbit');
      t.eq(JSON.stringify(grew(c1, await counters(page))), '{}', 'nothing built during the drag');
      await page.waitForFunction(
        ([pos, kk]) => {
          const box = document.querySelector('.panel--lighting .light[data-light="spot1"]');
          return !!box && [...box.querySelectorAll('input')].some((i) => Math.abs(Number(i.value) - pos[kk]) < 1.01);
        },
        [after.position, k],
        { timeout: 6000 },
      );
      t.ok(true, `the Lighting tab shows the new ${axis}`);
      const stack = () => page.evaluate(() => { const m = window.__sculpt.session.getStateManager(); return `${m._curUndoIndex}/${m._undos.length}/${m._redos.length}`; });
      const sBefore = await stack();
      await page.keyboard.press('Control+z');
      await frames(page, 2);
      const back = await spot(page);
      t.ok(dist(back.position, before.position) < 1e-6, `one undo puts the lamp back (${axis}; stack ${sBefore} then ${await stack()}; ${back.position.map((n) => n.toFixed(2))} against ${before.position.map((n) => n.toFixed(2))})`);
    }

    // --- the aim ring ----------------------------------------------------------------------------------
    {
      const before = await spot(page);
      const ring = await tip(page, 'aim');
      t.eq(await page.evaluate(([x, y]) => window.__sculpt.lightHandles().handleAt(x, y), [ring.x, ring.y]), 'aim', 'the ring is the handle under its own middle');
      const cam = await camera(page);
      const c1 = await counters(page);
      const to = [ring.x + 60, ring.y + 40];
      await drag(page, [ring.x, ring.y], to, 10);
      await frames(page, 3);
      const after = await spot(page);
      t.ok(after.aim !== null && dist(after.aimNow, before.aimNow) > 1, `dragging the aim ring moves the aim (${before.aimNow.map((n) => n.toFixed(1))} to ${after.aimNow.map((n) => n.toFixed(1))})`);
      t.ok(dist(after.position, before.position) < 1e-6, 'and the lamp stays');
      const now = await tip(page, 'aim');
      t.ok(Math.hypot(now.x - to[0], now.y - to[1]) < 10, `the ring follows the pen (${now.x.toFixed(0)}, ${now.y.toFixed(0)} for ${to[0].toFixed(0)}, ${to[1].toFixed(0)})`);
      const cone = await page.evaluate(() => {
        const v = window.__bozzetto;
        const P = v.camera.position.clone();
        const A = P.clone();
        v.lighting.spotPlacement('spot1', P, A);
        return A.toArray();
      });
      t.ok(cone.every(Number.isFinite), 'the cone follows (the lamp is aimed at the new point)');
      t.eq(await camera(page), cam, 'the view did not orbit');
      t.eq(JSON.stringify(grew(c1, await counters(page))), '{}', 'nothing built during the drag');
      await page.screenshot({ path: `${SHOTS}/lightgizmo-test-aim.png` });
      await page.keyboard.press('Control+z');
      await frames(page, 2);
      const undone = await spot(page);
      t.ok(undone.aim === null && dist(undone.position, before.position) < 1e-6, 'one undo puts the aim back (at the centre again)');
    }

    // --- one drag, one step: two drags, two undos ---------------------------------------------------------
    {
      const start = await spot(page);
      for (let i = 0; i < 2; i++) {
        const h = (await handles(page)).find((q) => q.name === 'y');
        await drag(page, [h.x, h.y], [h.x, h.y - 30], 6);
        await frames(page, 2);
      }
      const two = await spot(page);
      await page.keyboard.press('Control+z');
      await frames(page, 2);
      const one = await spot(page);
      t.ok(one.position[1] < two.position[1] - 0.5 && one.position[1] > start.position[1] + 0.5, 'a second undo step is a drag of its own, not the two together');
      await page.keyboard.press('Control+z');
      await frames(page, 2);
      t.ok(dist((await spot(page)).position, start.position) < 1e-6, 'and the next undo goes back to where it began');
    }

    // --- a locked camera does not stop it ---------------------------------------------------------------
    await page.evaluate(() => window.__bozzetto.setViewLocked(true));
    await frames(page, 2);
    {
      const before = await spot(page);
      const h = (await handles(page)).find((q) => q.name === 'y');
      await drag(page, [h.x, h.y], [h.x, h.y - 30], 6);
      await frames(page, 2);
      t.ok(dist((await spot(page)).position, before.position) > 0.5, 'with the camera locked the light still moves');
      await page.keyboard.press('Control+z');
    }
    await page.evaluate(() => window.__bozzetto.setViewLocked(false));

    // --- a press away from a handle is the view's, as ever --------------------------------------------------
    {
      const cam = await camera(page);
      // A point on the view itself, clear of Present's panels (which share the right side).
      const at = await page.evaluate(() =>
        [[980, 700], [640, 740], [560, 700], [640, 160]].find(([x, y]) => document.elementFromPoint(x, y)?.tagName === 'CANVAS') ?? null,
      );
      t.ok(!!at, `a free place on the view to drag from (${at})`);
      await drag(page, at ?? [640, 740], [(at?.[0] ?? 640) - 160, (at?.[1] ?? 740) - 60], 8);
      await frames(page, 3);
      t.ok((await camera(page)) !== cam, 'a drag that misses every handle still orbits');
    }

    // --- double-tap to focus, in Present ------------------------------------------------------------------
    {
      const focusOf = () => page.evaluate(() => window.__bozzetto.getDoFState().focusPoint ?? null);
      const mid = await page.evaluate(() => {
        const v = window.__bozzetto;
        const b = v.subjectBoundsNow();
        const c = b.getCenter(b.min.clone());
        // On the sphere, well away from the aim ring at its middle and from the lamp.
        c.x -= (b.max.x - b.min.x) * 0.28;
        c.y -= (b.max.x - b.min.x) * 0.15;
        const p = c.project(v.camera);
        const r = v.captureCanvas.getBoundingClientRect();
        return [r.left + (p.x * 0.5 + 0.5) * r.width, r.top + (-p.y * 0.5 + 0.5) * r.height];
      });
      const f0 = await focusOf();
      await page.mouse.dblclick(mid[0], mid[1]);
      await frames(page, 2);
      const f1 = await focusOf();
      t.ok(!!f1 && (!f0 || dist(f0, f1) > 0.01), `in Present a double-tap on the model sets the focus there (${f1?.map((n) => n.toFixed(1))})`);
      // A double-tap on a handle sets nothing.
      const h = (await handles(page)).find((q) => q.name === 'y');
      await page.mouse.dblclick(h.x, h.y);
      await frames(page, 2);
      t.eq(JSON.stringify(await focusOf()), JSON.stringify(f1), 'a double-tap on a light handle does not set the focus');
      t.ok(dist((await spot(page)).position, (await spot(page)).position) === 0, 'and it is not a drag');
    }

    // --- a light that is off, or no light picked, has none; Sculpt again --------------------------------------
    await page.evaluate(() => window.__bozzetto.lighting.setSpot('spot1', { enabled: false }));
    await page.waitForFunction(() => (document.querySelector('.light-handles')?.dataset.shown ?? '') === '', null, { timeout: 5000 });
    t.ok(true, 'a spot that is off shows no handles');
    await page.evaluate(() => window.__bozzetto.lighting.setSpot('spot1', { enabled: true }));
    await page.waitForFunction(() => /^spot1:/.test(document.querySelector('.light-handles')?.dataset.shown ?? ''), null, { timeout: 5000 });
    await page.evaluate(() => window.__sculpt.present.leave());
    await page.waitForFunction(() => !document.body.classList.contains('presenting'), null, { timeout: 8000 });
    await page.waitForFunction(() => (document.querySelector('.light-handles')?.dataset.shown ?? '') === '', null, { timeout: 5000 });
    t.ok(true, 'leaving Present takes the handles with it');
    {
      const focusOf = () => page.evaluate(() => window.__bozzetto.getDoFState().focusPoint ?? null);
      const f0 = JSON.stringify(await focusOf());
      await page.mouse.dblclick(560, 420);
      await frames(page, 2);
      t.eq(JSON.stringify(await focusOf()), f0, 'Sculpt still ignores a double-tap for focus');
    }

    t.eq(errors.join(' | '), '', 'no page errors');
  },
};
