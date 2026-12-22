// Which way a stroke goes, and what the keys held under it do.
//
// - carveSetting: every brush that adds or takes away has a Carve (negative) switch in the Tool panel,
//   off for Clay and Inflate, on for Crease; the stroke follows it, Alt turns it over, and it is saved
//   with the scene. A scene from before the switch opens with the brushes' own defaults.
// - carveAlt: Alt held turns a stroke over on Windows, Linux and a Mac (where it is Option, and the
//   guide says so), and pressed alone it does not open the browser's menu bar, wherever the focus is.
// - carveKeys: Carve has no key of its own, and the keys a person saved are read as they were.
// - carveMidStroke: a save made while a stroke is turned over keeps the brush as it was set.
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
