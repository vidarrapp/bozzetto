// Which way a stroke goes, and what the keys held under it do.
//
// - carveSetting: every brush that adds or takes away has a Carve (negative) switch in the Tool panel,
//   off for Clay and Inflate, on for Crease; the stroke follows it, Alt turns it over, and it is saved
//   with the scene. A scene from before the switch opens with the brushes' own defaults.
// - carveAlt: Alt held turns a stroke over on Windows, Linux and a Mac (where it is Option, and the
//   guide says so), and pressed alone it does not open the browser's menu bar.
// - ctrlMask: Ctrl and the left button held paint the mask, with any brush, and Ctrl + Alt takes it
//   away; the same press as Firefox on a Mac sends it (button 2, as a right click) masks too.
// - detailsDefault: the details overlay is hidden until View > Details or its key shows it.
import { openSculpt, pickTool } from './lib.mjs';

const show = (o) => JSON.stringify(o);

/** The mean travel along the normals of the vertices a real mouse stroke moved (positive: out), and the mask it left. */
async function stroke(page, { keys = [], y = 400, act } = {}) {
  await page.evaluate(() => {
    const m = window.__sculpt.session.getMesh();
    window.__from = { v: m.getVertices().slice(), n: m.getNormals().slice(), k: m.getMaterials().slice() };
  });
  for (const k of keys) await page.keyboard.down(k);
  if (act) await act();
  else {
    await page.mouse.move(600, y);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(600 + i * 8, y);
    await page.mouse.up();
  }
  for (const k of keys) await page.keyboard.up(k);
  return page.evaluate(() => {
    const m = window.__sculpt.session.getMesh();
    const { v: v0, n, k: k0 } = window.__from;
    const v = m.getVertices();
    const k = m.getMaterials();
    let moved = 0;
    let sum = 0;
    let masked = 0;
    let freed = 0;
    for (let i = 0; i < v0.length; i += 3) {
      const d = [v[i] - v0[i], v[i + 1] - v0[i + 1], v[i + 2] - v0[i + 2]];
      if (Math.hypot(...d) > 1e-6) {
        moved++;
        sum += d[0] * n[i] + d[1] * n[i + 1] + d[2] * n[i + 2];
      }
      if (k[i + 2] < k0[i + 2] - 1e-4) masked++;
      if (k[i + 2] > k0[i + 2] + 1e-4) freed++;
    }
    return { moved, along: moved ? sum / moved : 0, masked, freed };
  });
}
const said = (r) => `${r.moved} vertices by ${r.along.toFixed(4)}`;
const out = (r) => r.moved > 0 && r.along > 0;
const inward = (r) => r.moved > 0 && r.along < 0;

const box = (page) =>
  page.evaluate(() => {
    const el = document.querySelector('.panel--sculpt [data-setting="carve"]');
    return el ? { on: el.querySelector('input').checked, label: el.textContent.trim() } : null;
  });
/** Press the switch as a person's click does, whether or not the panel is on screen. */
const flip = (page) => page.evaluate(() => document.querySelector('.panel--sculpt [data-setting="carve"] input').click());
const undo = (page) => page.evaluate(() => window.__sculpt.session.undo());

export const suites = {
  async carveSetting(page, base, t) {
    await openSculpt(page, base);
    const want = { 'bz.clay': false, 'bz.inflate': false, 'bz.crease': true };
    for (const [id, on] of Object.entries(want)) {
      await pickTool(page, id);
      const b = await box(page);
      t.ok(b?.on === on && b.label === 'Carve (negative)', `${id}: the Tool panel has the switch, ${on ? 'on' : 'off'} by default (${show(b)})`);
      const plain = await stroke(page);
      await undo(page);
      t.ok(on ? inward(plain) : out(plain), `${id}: a plain stroke ${on ? 'carves' : 'adds'} (${said(plain)})`);
      const alt = await stroke(page, { keys: ['Alt'] });
      await undo(page);
      t.ok(on ? out(alt) : inward(alt), `${id}: with Alt held it does the opposite (${said(alt)})`);
      await flip(page);
      const turned = await stroke(page);
      await undo(page);
      t.ok(on ? out(turned) : inward(turned), `${id}: with the switch turned, a plain stroke ${on ? 'adds' : 'carves'} (${said(turned)})`);
    }
    // Saved with the scene: all three are turned now.
    const read = () =>
      page.evaluate(() => {
        const m = window.__sculpt.session.getSculptManager();
        return [0, 1, 6].map((i) => m.getTool(i)._negative);
      });
    const saved = await page.evaluate(async () => {
      const { file } = window.__sculpt;
      window.__bytes = await file.pack();
      const rec = await file.unpack(window.__bytes);
      const own = ['bz.clay', 'bz.inflate', 'bz.crease'].map((id) => rec.settings.tools[id]?.own?.carve ?? null);
      // As a build from before the switch wrote it.
      for (const id of Object.keys(rec.settings.tools)) delete rec.settings.tools[id].own?.carve;
      window.__older = await file.packRecord(rec);
      return own;
    });
    t.eq(show(saved), show([true, true, false]), 'the scene keeps each brush its own way');
    await page.evaluate(() => window.__sculpt.file.open(window.__older));
    t.eq(show(await read()), show([false, false, true]), 'a scene from before the switch opens with the defaults');
    await page.evaluate(() => window.__sculpt.file.open(window.__bytes));
    t.eq(show(await read()), show([true, true, false]), 'and the saved one as it was left');
    await pickTool(page, 'bz.clay');
    t.eq((await box(page))?.on, true, "with the panel's switch following");
  },

  async carveAlt(page, base, t) {
    for (const [platform, key] of [['Win32', 'Alt'], ['Linux x86_64', 'Alt'], ['MacIntel', 'Option']]) {
      const q = await page.context().newPage();
      await q.addInitScript((p) => Object.defineProperty(Navigator.prototype, 'platform', { get: () => p, configurable: true }), platform);
      await openSculpt(q, base);
      for (const id of ['bz.clay', 'bz.inflate', 'bz.crease']) {
        await pickTool(q, id);
        const plain = await stroke(q);
        await undo(q);
        const alt = await stroke(q, { keys: ['Alt'] });
        await undo(q);
        t.ok(id === 'bz.crease' ? inward(plain) && out(alt) : out(plain) && inward(alt), `${platform}, ${id}: Alt held turns the stroke over (${said(plain)}, then ${said(alt)})`);
      }
      // A lone Alt, down and up, would open the menu bar of Firefox and of Chromium on Windows: the page keeps both.
      await q.evaluate(() => {
        window.__alt = [];
        for (const type of ['keydown', 'keyup']) window.addEventListener(type, (e) => setTimeout(() => window.__alt.push(`${e.key} ${type} ${e.defaultPrevented}`)), true);
      });
      await q.keyboard.press('Alt');
      await q.waitForTimeout(200);
      t.eq(show(await q.evaluate(() => window.__alt)), show(['Alt keydown true', 'Alt keyup true']), `${platform}: a lone Alt does not go to the browser`);
      await q.keyboard.press('h');
      const row = await q.waitForFunction(() => [...document.querySelectorAll('.help-guide .help-row')].map((x) => x.textContent.trim()).find((x) => /Negative \(carve/.test(x)), null, { timeout: 10_000 }).then((h) => h.jsonValue()).catch(() => null);
      t.ok(!!row?.includes(`${key} + drag`), `${platform}: the hotkey guide says ${key} (${row})`);
      await q.close();
    }
  },

  async ctrlMask(page, base, t) {
    await openSculpt(page, base);
    for (const id of ['bz.clay', 'bz.crease', 'bz.move']) {
      await pickTool(page, id);
      const r = await stroke(page, { keys: ['Control'] });
      t.ok(r.masked > 0 && r.moved === 0, `${id}: Ctrl + left button drag masks and moves nothing (${show(r)})`);
      const back = await page.evaluate(() => window.__sculpt.input.currentToolIndex());
      const free = await stroke(page, { keys: ['Control', 'Alt'] });
      t.ok(free.freed > 0 && free.moved === 0, `${id}: Ctrl + Alt unmasks (${show(free)})`);
      t.eq(await page.evaluate(() => window.__sculpt.input.currentToolIndex()), back, 'the brush is back after it');
    }
    // Firefox on a Mac reports Ctrl + the left button as the right one.
    const asRight = await stroke(page, {
      act: () =>
        page.evaluate(() => {
          const canvas = window.__sculpt.session.getCanvas();
          const send = (type, x, buttons) =>
            canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: type === 'pointermove' ? -1 : 2, buttons, clientX: x, clientY: 460, ctrlKey: true, pressure: buttons ? 0.5 : 0 }));
          Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
          send('pointerdown', 600, 2);
          for (let i = 1; i <= 10; i++) send('pointermove', 600 + i * 8, 2);
          send('pointerup', 680, 0);
        }),
    });
    t.ok(asRight.masked > 0, `sent as a right click with Ctrl on a Mac, it masks as well (${show(asRight)})`);
  },

  async detailsDefault(page, base, t) {
    await openSculpt(page, base);
    const hidden = () => page.evaluate(() => document.querySelector('.bz-details')?.hidden ?? null);
    t.eq(await hidden(), true, 'the details are hidden on a device that has not chosen');
    await page.keyboard.press('Shift+I');
    t.eq(await hidden(), false, 'Shift + I shows them');
    await page.goto(`${base}/?sculpt=1&start=sphere`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
    t.eq(await hidden(), false, 'and the choice is kept');
  },
};
