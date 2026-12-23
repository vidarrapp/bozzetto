// Which way a stroke goes, and what the keys held under it do.
//
// - carveSetting: every brush that adds or takes away has a Carve (negative) switch in the Tool panel,
//   off for Clay and Inflate, on for Crease; the stroke follows it, Alt turns it over, and it is saved
//   with the scene. A scene from before the switch opens with the brushes' own defaults.
// - carveAlt: Alt held turns a stroke over on Windows, Linux and a Mac (where it is Option, and the
//   guide says so), and pressed alone it does not open the browser's menu bar, wherever the focus is.
// - carveKeys: Carve has no key of its own, and the keys a person saved are read as they were.
// - carveMidStroke: a save made while a stroke is turned over keeps the brush as it was set.
// - ctrlMask: Ctrl and the left button held paint the mask, with any brush, and Ctrl + Alt takes it away.
// - ctrlFirefoxMac: every Ctrl gesture as Firefox on a Mac sends it, a press with no pointerdown; the
//   right button itself still zooms, and a press other browsers send is left as it is.
// - ctrlFirefoxElsewhere: on Windows and Linux nothing is made of such a move.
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
    const version = page.context().browser().version();
    for (const [platform, key, system] of [
      ['Win32', 'Alt', 'Windows NT 10.0; Win64; x64'],
      ['Linux x86_64', 'Alt', 'X11; Linux x86_64'],
      ['MacIntel', 'Option', 'Macintosh; Intel Mac OS X 10_15_7'],
    ]) {
      const q = await page.context().newPage();
      const cdp = await page.context().newCDPSession(q);
      const userAgent = `Mozilla/5.0 (${system}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Safari/537.36`;
      await cdp.send('Emulation.setUserAgentOverride', { userAgent, platform });
      await openSculpt(q, base);
      t.eq(await q.evaluate(() => `${navigator.platform} ${navigator.userAgent}`), `${platform} ${userAgent}`, `${platform}: the page is told so`);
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
      // And with the focus where a press on the Tool panel leaves it: its switch, a slider, a field typed into.
      const focus = {
        'the page': () => q.evaluate(() => (document.activeElement?.blur?.(), document.activeElement === document.body)),
        'the Carve switch': async () => {
          await q.click('.panel--sculpt [data-setting="carve"] input');
          return q.evaluate(() => document.activeElement?.type === 'checkbox');
        },
        'a slider': async () => {
          await q.focus('.panel--sculpt input[type="range"]');
          return q.evaluate(() => document.activeElement?.type === 'range');
        },
        'a field typed into': async () => {
          await q.dblclick('.panel--sculpt input[type="range"]');
          await q.waitForTimeout(300);
          return q.evaluate(() => document.activeElement?.type === 'text');
        },
      };
      await q.evaluate(() => {
        const panel = document.querySelector('.panel--sculpt');
        if (panel.classList.contains('panel--collapsed')) panel.querySelector('.panel__handle').click();
      });
      await q.waitForTimeout(400);
      for (const [where, put] of Object.entries(focus)) {
        // Where the focus is does not hang on the platform: all of them once, the page's own on each.
        if (where !== 'the page' && platform !== 'Win32') continue;
        const there = await put();
        await q.evaluate(() => (window.__alt = []));
        await q.keyboard.press('Alt');
        await q.waitForTimeout(200);
        t.eq(show([there, await q.evaluate(() => window.__alt)]), show([true, ['Alt keydown true', 'Alt keyup true']]), `${platform}: a lone Alt with the focus on ${where} does not go to the browser`);
      }
      await q.evaluate(() => document.activeElement?.blur?.());
      await q.keyboard.press('h');
      const row = await q.waitForFunction(() => [...document.querySelectorAll('.help-guide .help-row')].map((x) => x.textContent.trim()).find((x) => /Negative \(carve/.test(x)), null, { timeout: 10_000 }).then((h) => h.jsonValue()).catch(() => null);
      t.ok(!!row?.includes(`${key} + drag`), `${platform}: the hotkey guide says ${key} (${row})`);
      await q.close();
    }
  },

  async carveKeys(page, base, t) {
    const boot = async (keys) => {
      await openSculpt(page, base);
      await page.evaluate((k) => (k ? localStorage.setItem('bozzetto-keymap', JSON.stringify(k)) : localStorage.removeItem('bozzetto-keymap')), keys);
      await openSculpt(page, base);
      await pickTool(page, 'bz.clay');
    };
    const latched = () => page.evaluate(() => document.querySelector('.sculpt-toolbar__neg').className.replace(/.*sculpt-toolbar__neg/, '').trim());
    await boot(null);
    await page.keyboard.press('n');
    const plain = await stroke(page);
    await undo(page);
    t.ok((await latched()) === '' && out(plain), `N is nobody's: the Carve button stays up and the stroke adds (${show(await latched())}, ${said(plain)})`);
    // Saved keys: one given to N, one of an action there is no more, one taken away, one of a shared kind.
    const mine = { 'edit.undo': 'n', 'brush.carve': 'j', 'brush.size': null, 'mask.invert': 'alt+n' };
    await boot(mine);
    const from = await page.evaluate(() => window.__sculpt.session.getMesh().getVertices().slice(0, 3000).join());
    await stroke(page);
    await page.keyboard.press('j');
    const cut = await latched();
    await page.keyboard.press('n');
    const back = await page.evaluate(() => window.__sculpt.session.getMesh().getVertices().slice(0, 3000).join());
    t.ok(from === back, 'a person who gave N to Undo undoes with it');
    t.eq(cut, '', 'and a key saved for an action there is no more does nothing');
    await page.keyboard.press('h');
    await page.waitForSelector('.help-guide .help-row', { timeout: 10_000 });
    const rows = await page.evaluate(() => [...document.querySelectorAll('.help-guide .help-row')].map((x) => x.textContent.trim()));
    t.ok(rows.includes('NUndo'), `the guide lists it (${rows.filter((x) => /undo/i.test(x)).join(' | ')})`);
    t.eq(rows.filter((x) => /carve/i.test(x) && !/drag/i.test(x)).join(' | '), '', 'and no key for Carve');
    await page.evaluate(() => localStorage.removeItem('bozzetto-keymap'));
  },

  async carveMidStroke(page, base, t) {
    await openSculpt(page, base);
    await pickTool(page, 'bz.clay');
    await page.keyboard.down('Alt');
    await page.mouse.move(600, 400);
    await page.mouse.down();
    await page.mouse.move(620, 400);
    const during = await page.evaluate(async () => {
      const { file, session, input } = window.__sculpt;
      const rec = await file.unpack(await file.pack());
      return { stroking: input.isStroking(), turned: session.getSculptManager().getTool(0)._negative, saved: rec.settings.tools['bz.clay'].own.carve };
    });
    await page.mouse.up();
    await page.keyboard.up('Alt');
    t.eq(show(during), show({ stroking: true, turned: true, saved: false }), 'a save under an Alt stroke keeps Clay as it is set');
    t.eq(await page.evaluate(() => window.__sculpt.session.getSculptManager().getTool(0)._negative), false, 'and the brush is itself again after it');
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
  },

  async ctrlFirefoxMac(page, base, t) {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
      window.__presses = [];
      window.addEventListener('pointerdown', (e) => window.__presses.push(`${e.button}/${e.buttons}`), true);
    });
    await openSculpt(page, base);
    const state = () =>
      page.evaluate(() => {
        const m = window.__sculpt.session.getMesh();
        const k = m.getMaterials();
        let masked = 0;
        for (let i = 0; i < m.getNbVertices(); i++) if (k[i * 3 + 2] < 0.5) masked++;
        const c = window.__bozzetto.controls.controls;
        return { masked, n: m.getNbVertices(), far: Math.hypot(...c.object.position.toArray().map((v, i) => v - c.target.toArray()[i])), presses: window.__presses.splice(0) };
      });
    const send = (events, keys = {}, pointerType = 'mouse') =>
      page.evaluate(
        ({ events, keys, pointerType }) => {
          const canvas = window.__sculpt.session.getCanvas();
          for (const [type, x, y, button, buttons] of events)
            canvas.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType, isPrimary: true, button, buttons, clientX: x, clientY: y, pressure: buttons ? 0.5 : 0, ctrlKey: true, ...keys }));
        },
        { events, keys, pointerType },
      );
    // As Firefox sends Ctrl and the left button (its bug 1504210): button says right, buttons says left, and
    // so the press is a pointermove. `buttons` 2 is a true right press, which has its pointerdown.
    const drag = ([x, y], [dx, dy], buttons = 1) => {
      const moves = dx || dy ? Array.from({ length: 10 }, (_, i) => ['pointermove', x + (dx * (i + 1)) / 10, y + (dy * (i + 1)) / 10, -1, buttons]) : [];
      return [['pointermove', x, y, -1, 0], [buttons === 1 ? 'pointermove' : 'pointerdown', x, y, 2, buttons], ...moves, ['pointerup', x + dx, y + dy, 2, 0]];
    };
    const box = await page.evaluate(() => {
      const r = window.__sculpt.session.getCanvas().getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, h: r.height };
    });
    const on = [box.x, box.y];
    const off = [box.x - box.h * 0.4, box.y - box.h * 0.3];

    let was = await state();
    const step = async (events, keys, pointerType) => {
      const before = was;
      await send(events, keys, pointerType);
      await page.waitForTimeout(120);
      was = await state();
      return { from: before.masked, masked: was.masked, zoom: was.far / before.far, presses: was.presses.join() };
    };
    let r = await step(drag(on, [80, 0]));
    t.ok(r.masked > 0 && r.presses === '0/1', `a drag on the model masks, and the app has one press of the left button (${show(r)})`);
    r = await step(drag(on, [80, 0]), { altKey: true });
    t.ok(r.masked < r.from, `with Alt it unmasks (${show(r)})`);
    await page.evaluate(() => window.__sculpt.session.maskOperation('clear'));
    was = await state();
    r = await step(drag(off, [0, 100]));
    t.ok(r.zoom > 1.05 && r.masked === 0, `a drag down off the model zooms out and masks nothing (${show(r)})`);
    r = await step(drag(off, [0, -100]));
    t.ok(r.zoom < 0.95 && r.masked === 0, `a drag up zooms in (${show(r)})`);
    r = await step(drag(off, [0, 0]));
    t.ok(r.masked === was.n && Math.abs(r.zoom - 1) < 1e-6, `a click off the model inverts the mask (${show(r)})`);
    r = await step(drag(off, [0, 0]));
    t.eq(r.masked, 0, 'and once more, back');
    r = await step(drag(on, [0, 0]));
    t.eq(r.masked, was.n, 'a click on the model masks its poly group');
    r = await step(drag(off, [0, 0]));
    r = await step(drag(on, [0, 90]), { shiftKey: true });
    t.ok(r.masked > was.n * 0.2 && r.masked < was.n * 0.8, `Ctrl + Shift + drag masks a side of an edge loop (${show(r)})`);
    await page.evaluate(() => window.__sculpt.session.maskOperation('clear'));
    was = await state();
    r = await step(drag(on, [80, 0]), {}, 'pen');
    t.ok(r.masked > 0, `a pen's tip with Ctrl masks as the mouse does (${show(r)})`);
    await page.evaluate(() => window.__sculpt.session.maskOperation('clear'));
    was = await state();

    // Firefox gives no capture for a pointer it never sent down, so what goes on over a panel has to be brought back.
    await send(drag(on, [80, 0]).slice(0, -1));
    await page.evaluate(([x, y]) => {
      const bar = document.createElement('div');
      bar.id = 'elsewhere';
      document.body.append(bar);
      for (const [type, dx, button, buttons] of [['pointermove', 120, -1, 1], ['pointerup', 120, 2, 0]])
        bar.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button, buttons, clientX: x + dx, clientY: y, ctrlKey: true }));
    }, on);
    r = await step([]);
    t.ok(r.masked > 0 && !(await page.evaluate(() => window.__sculpt.input.penBusy())), `a drag let go over a panel is over (${show(r)})`);
    await page.evaluate(() => window.__sculpt.session.maskOperation('clear'));
    was = await state();

    // The browser's own menu, which Shift asks for whatever the page says, can take the release.
    r = await step([...drag(on, [0, 90]).slice(0, -1), ['pointermove', on[0], on[1] + 120, -1, 0]], { shiftKey: true });
    t.eq(r.masked, 0, 'a press whose release never came is over at the next move, and masks nothing');
    r = await step([...drag(off, [0, 60]).slice(0, -1), ['pointermove', off[0], off[1] + 60, -1, 0]]);
    const left = was.far;
    r = await step([['pointermove', off[0], off[1] + 200, -1, 0]]);
    t.ok(Math.abs(was.far - left) < 1e-6, 'nor does a zoom go on after it');
    r = await step([...drag(on, [0, 90]).slice(0, -1), ...drag(on, [80, 0]).slice(1)]);
    t.ok(r.masked > 0 && r.presses === '0/1,0/1', `and the press after it is a press (${show(r)})`);
    await page.evaluate(() => window.__sculpt.session.maskOperation('clear'));
    was = await state();

    // The right button is still the right button's.
    r = await step(drag(on, [0, 100], 2));
    t.ok(r.masked === 0 && r.zoom > 1.02 && r.presses === '2/2', `Ctrl and the right button itself zooms, on the model too (${show(r)})`);
    r = await step(drag(on, [0, -100], 2), { ctrlKey: false });
    t.ok(r.masked === 0 && r.zoom < 0.98 && r.presses === '2/2', `and so does the right button alone (${show(r)})`);
    // Left down, right down, right up: the last is 2/1 too, and no press.
    r = await step([['pointerdown', ...off, 0, 1], ['pointermove', ...off, 2, 3], ['pointermove', ...off, 2, 1], ['pointerup', ...off, 0, 0]]);
    t.eq(r.presses, '0/1', 'the right button let go while the left is held is no press');

    // Chrome and Safari give Ctrl and the left button its pointerdown, and nothing is made of that.
    await page.evaluate(() => window.__sculpt.session.maskOperation('clear'));
    was = await state();
    const real = await stroke(page, { keys: ['Control'] });
    was = await state();
    t.ok(real.masked > 0 && was.presses.join() === '0/1', `the press other browsers send masks once, as it did (${show(real)}, ${was.presses.join()})`);
  },

  async ctrlFirefoxElsewhere(page, base, t) {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'platform', { value: 'Win32', configurable: true });
      window.__presses = 0;
      window.addEventListener('pointerdown', () => window.__presses++, true);
    });
    await openSculpt(page, base);
    const r = await stroke(page, {
      act: () =>
        page.evaluate(() => {
          const canvas = window.__sculpt.session.getCanvas();
          for (const [x, button, buttons] of [[600, -1, 0], [600, 2, 1], [640, -1, 1], [680, -1, 1]])
            canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, cancelable: true, composed: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button, buttons, clientX: x, clientY: 460, ctrlKey: true }));
        }),
    });
    t.ok(r.masked === 0 && (await page.evaluate(() => window.__presses)) === 0, `on Windows and Linux nothing is made of such a move (${show(r)})`);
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
