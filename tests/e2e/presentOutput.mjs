// Present's Output (package output): the Render tab's Image size, and the turntable's Frame rate, Speed
// and Frames rows. Each image size gives a PNG of that size and the strip's Image readout follows it; typing
// Frames sets the speed and the bar shows it; moving the bar's speed updates Frames; the frame rate changes
// Frames and keeps the speed; the clip's plan and the rows agree, and a short real capture matches the plan;
// the choices come back after a reload and a stored value out of range falls back to the default.
//
// presentOutput: all of that.
import { readFileSync } from 'node:fs';
import { openSculpt } from './lib.mjs';
import { mp4Info } from './present.mjs';

const KEYS = ['image-size', 'clip-format', 'clip-size', 'clip-fps'].map((k) => `bozzetto-present-${k}`);
const pngSize = (bytes) => ({ w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) });
const readout = (page) => page.evaluate(() => document.querySelector('.bz-readout__frame')?.textContent ?? '');
const rows = (page) => page.evaluate(() => [...document.querySelectorAll('.present-output .section')].map((s) => [...s.querySelectorAll('.label-row > span:first-child')].map((e) => e.textContent).join(',')));
const note = (page) => page.evaluate(() => document.querySelector('.present-out__note').textContent);
const framesField = (page) => page.evaluate(() => Number(document.querySelector('.present-out__frames').value));
const barSpeed = (page) => page.evaluate(() => ({ value: Number(document.querySelector('.present-bar__speed-input').value), text: document.querySelector('.present-bar__val').textContent }));
const speedNow = (page) => page.evaluate(() => window.__sculpt.present.getSpeed());

async function enterPresent(page) {
  await page.evaluate(() => window.__sculpt.present.enter());
  await page.waitForFunction(() => document.body.classList.contains('presenting'), null, { timeout: 10_000 });
  await page.addStyleTag({ content: '.panel { transition: none !important; }' });
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('bozzetto:panel-set', { detail: { id: 'render', open: true } })));
  await page.waitForSelector('.present-out__image-size', { state: 'attached' });
}

/** Type into the Frames field the way a person does: the value, then the change (Enter or leaving). */
async function typeFrames(page, n) {
  await page.fill('.present-out__frames', String(n));
  await page.evaluate(() => document.querySelector('.present-out__frames').dispatchEvent(new Event('change', { bubbles: true })));
}

async function moveBar(page, v) {
  await page.evaluate((x) => {
    const i = document.querySelector('.present-bar__speed-input');
    i.value = String(x);
    i.dispatchEvent(new Event('input', { bubbles: true }));
  }, v);
}

export const suites = {
  async presentOutput(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    const W = 800;
    const H = 560;
    await page.setViewportSize({ width: W, height: H });
    await openSculpt(page, base, '&nosplash=1');
    await page.evaluate((keys) => keys.forEach((k) => localStorage.removeItem(k)), KEYS);
    await page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 60_000 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
    await page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 60_000 });
    await enterPresent(page);
    const view = await page.evaluate(() => window.__sculpt.viewer.viewportSize());

    // --- the rows ----------------------------------------------------------------------------
    t.eq((await rows(page)).join(' | '), 'Size | Format,Size,Frame rate,Speed,Frames', "the Render tab's Image section has a Size row, and the Turntable section is Format, Size, Frame rate, Speed, Frames");
    const first = await page.evaluate(() => ({
      image: document.querySelector('.present-out__image-size').selectedOptions[0].textContent,
      fps: document.querySelector('.present-out__fps').value,
      fpsList: [...document.querySelector('.present-out__fps').options].map((o) => o.value).join(),
    }));
    t.ok(first.image === 'Window, 2x' && first.fps === '30' && first.fpsList === '12,15,24,25,30,60', `Image starts at Window, 2x; an MP4 at 30 fps, with 12 to 60 offered (${JSON.stringify(first)})`);
    t.eq(await readout(page), `${view.w * 2} × ${view.h * 2}`, 'the strip reads the 2x size');

    // --- image sizes: a PNG of that size, and the strip says so first ---------------------------
    const expected = {
      window: [view.w, view.h],
      window2: [view.w * 2, view.h * 2],
      long1920: [1920, Math.floor((view.h * 1920.01) / view.w)],
      long3840: [3840, Math.floor((view.h * 3840.01) / view.w)],
    };
    for (const size of ['window', 'window2', 'long1920', 'long3840']) {
      await page.selectOption('.present-out__image-size', size);
      const [w, h] = expected[size];
      t.eq(await readout(page), `${w} × ${h}`, `${size}: the strip's Image readout follows the choice`);
      const [download] = await Promise.all([page.waitForEvent('download', { timeout: 300_000 }), page.click('.present-out__save')]);
      const png = readFileSync(await download.path());
      const got = pngSize(png);
      t.ok(png.subarray(1, 4).toString() === 'PNG' && got.w === w && got.h === h, `${size}: Save image writes a PNG of ${w} x ${h} (${got.w} x ${got.h})`);
      await page.waitForFunction(() => !window.__sculpt.present.isSavingClip() && !document.querySelector('.present-out__save').disabled, null, { timeout: 30_000 });
    }

    // A device that draws less: the choices it cannot draw are dim, with the reason, and a stored one falls back.
    await page.evaluate(() => {
      window.__realMax = window.__sculpt.viewer.maxRenderSide;
      window.__sculpt.viewer.maxRenderSide = () => 2000;
      window.__sculpt.present.setSpeed(window.__sculpt.present.getSpeed());
    });
    const dim = await page.evaluate(() => [...document.querySelectorAll('.present-out__image-size option')].map((o) => `${o.value}:${o.disabled ? o.title : 'ok'}`));
    t.eq(dim.join(' | '), 'window:ok | window2:ok | long1920:ok | long3840:This device draws at most 2000 pixels on a side.', `with a limit of 2000, only 3840 long side is dim, and says why (${dim.join(' | ')})`);
    t.eq(await readout(page), `${view.w * 2} × ${view.h * 2}`, 'the choice it cannot draw falls back to Window, 2x in the strip');
    await page.evaluate(() => {
      window.__sculpt.viewer.maxRenderSide = window.__realMax;
      window.__sculpt.present.setSpeed(window.__sculpt.present.getSpeed());
    });
    t.eq(await readout(page), `3840 × ${expected.long3840[1]}`, 'and the choice is back when the device allows it');
    await page.selectOption('.present-out__image-size', 'long1920');

    // --- Frames, Speed, Frame rate -----------------------------------------------------------------
    await page.evaluate(() => window.__sculpt.present.setSpeed(12));
    t.eq(await framesField(page), 900, 'at 12 degrees a second and 30 fps one turn is 900 frames');
    t.eq(await note(page), `One full turn: 30 seconds, 900 frames, ${view.w} x ${view.h}.`, 'the info line says so, with the clip size');
    await typeFrames(page, 600);
    t.ok((await speedNow(page)) === 18 && (await framesField(page)) === 600, 'typing 600 Frames sets the speed to 18 degrees a second');
    const bar = await barSpeed(page);
    t.ok(bar.value === 18 && bar.text === '18°/s', `and the bar shows it (${JSON.stringify(bar)})`);
    const panelSpeed = await page.evaluate(() => document.querySelector('.present-output .range-wrap input, .present-output input[type="range"]')?.value);
    t.eq(Number(panelSpeed), 18, "and so does the Turntable section's Speed row");
    await typeFrames(page, 1000);
    const odd = await speedNow(page);
    t.ok(Math.abs(odd - 10.8) < 1e-9 && (await framesField(page)) === 1000, `1000 Frames is a speed of ${odd}, and shows 1000`);
    await typeFrames(page, 10);
    t.ok((await speedNow(page)) === 60 && (await framesField(page)) === 180, 'too few Frames is held to the fastest speed: 180 frames');
    await typeFrames(page, 99999);
    t.ok((await speedNow(page)) === 2 && (await framesField(page)) === 5400, 'too many is held to the slowest: 5400 frames');
    await moveBar(page, 30);
    t.ok((await framesField(page)) === 360 && /360 frames/.test(await note(page)), "moving the bar's speed to 30 updates Frames to 360 and the info line");
    await page.selectOption('.present-out__fps', '60');
    t.ok((await speedNow(page)) === 30 && (await framesField(page)) === 720, 'a frame rate of 60 keeps the speed (30) and doubles the frames: 720');
    await page.selectOption('.present-out__fps', '24');
    t.ok((await speedNow(page)) === 30 && (await framesField(page)) === 288 && /12 seconds, 288 frames/.test(await note(page)), 'at 24 fps the speed is kept and the frames follow: 288, still 12 seconds');
    // Frames now are counted at 24 fps.
    await typeFrames(page, 480);
    t.ok((await speedNow(page)) === 18, 'typing Frames uses the frame rate shown (480 frames at 24 fps is 18 degrees a second)');

    // GIF: offered up to 30, the rate chosen is held to it; the format's own default only when none was chosen.
    await page.selectOption('.present-out__fps', '60');
    await page.selectOption('.present-out__format', 'gif');
    const gif = await page.evaluate(() => ({ list: [...document.querySelector('.present-out__fps').options].map((o) => o.value).join(), fps: document.querySelector('.present-out__fps').value, long: document.querySelector('.present-out__size option[value="long1920"]').disabled }));
    t.ok(gif.list === '12,15,24,25,30' && gif.fps === '30' && gif.long, `a GIF offers 12 to 30 fps, holds a chosen 60 to 30, and has no 1920 clip (${JSON.stringify(gif)})`);
    await page.selectOption('.present-out__format', 'mp4');
    t.eq(await page.evaluate(() => document.querySelector('.present-out__fps').value), '60', 'back to MP4 the chosen 60 is there again');

    // --- the plan equals the rows ----------------------------------------------------------------
    await page.selectOption('.present-out__fps', '25');
    await page.evaluate(() => window.__sculpt.present.setSpeed(20));
    const plan = await page.evaluate(() => ({ plan: window.__sculpt.present.clipPlan(), frames: Number(document.querySelector('.present-out__frames').value), fps: Number(document.querySelector('.present-out__fps').value), line: document.querySelector('.present-out__note').textContent }));
    t.ok(plan.plan.frames === plan.frames && plan.plan.fps === plan.fps && plan.plan.frames === 450 && plan.line === `One full turn: 18 seconds, 450 frames, ${plan.plan.width} x ${plan.plan.height}.`, `the plan's frames and fps are the rows' (${JSON.stringify(plan.plan)})`);
    await page.selectOption('.present-out__size', '2x');
    const two = await page.evaluate(() => window.__sculpt.present.clipPlan());
    t.ok(two.width === 2 * view.w - (2 * view.w % 2) && two.height === 2 * view.h, `Window, 2x plans ${two.width} x ${two.height}`);
    const longOk = await page.evaluate(() => !document.querySelector('.present-out__size option[value="long1920"]').disabled);
    if (longOk) {
      await page.selectOption('.present-out__size', 'long1920');
      const long = await page.evaluate(() => window.__sculpt.present.clipPlan());
      t.ok(long.width === 1920 && long.height === 2 * Math.floor((view.h * 1920.01) / view.w / 2), `1920 long side plans ${long.width} x ${long.height}`);
    } else {
      const why = await page.evaluate(() => document.querySelector('.present-out__size option[value="long1920"]').title);
      t.ok(!!why, `this browser's encoder does not take a 1920 clip, so the choice is dim and says why (${why})`);
    }

    // --- stored choices come back; a value out of range falls back ------------------------------------
    await page.selectOption('.present-out__image-size', 'long3840');
    await page.selectOption('.present-out__format', 'gif');
    await page.selectOption('.present-out__size', '2x');
    await page.selectOption('.present-out__fps', '12');
    await page.evaluate(() => window.__sculpt.present.setSpeed(24));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
    await page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 60_000 });
    await enterPresent(page);
    const back = await page.evaluate(() => ({
      image: document.querySelector('.present-out__image-size').value,
      format: document.querySelector('.present-out__format').value,
      size: document.querySelector('.present-out__size').value,
      fps: document.querySelector('.present-out__fps').value,
      speed: window.__sculpt.present.getSpeed(),
      frames: Number(document.querySelector('.present-out__frames').value),
    }));
    t.eq(JSON.stringify(back), JSON.stringify({ image: 'long3840', format: 'gif', size: '2x', fps: '12', speed: 24, frames: 180 }), `after a reload the choices are back (${JSON.stringify(back)})`);
    await page.evaluate(() => {
      localStorage.setItem('bozzetto-present-image-size', 'huge');
      localStorage.setItem('bozzetto-present-clip-format', 'avi');
      localStorage.setItem('bozzetto-present-clip-size', '9x');
      localStorage.setItem('bozzetto-present-clip-fps', '7');
      localStorage.setItem('bozzetto-present-speed', '500');
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
    await page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 60_000 });
    await enterPresent(page);
    const fell = await page.evaluate(() => ({
      image: document.querySelector('.present-out__image-size').value,
      format: document.querySelector('.present-out__format').value,
      size: document.querySelector('.present-out__size').value,
      fps: document.querySelector('.present-out__fps').value,
      speed: window.__sculpt.present.getSpeed(),
    }));
    t.eq(JSON.stringify(fell), JSON.stringify({ image: 'window2', format: 'mp4', size: '1x', fps: '30', speed: 12 }), `values out of range fall back to the defaults (${JSON.stringify(fell)})`);
    t.ok(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  },

  async presentOutputClip(page, base, t) {
    // One short real capture: 12 fps at 60 degrees a second is 72 frames over six seconds, in a small window.
    const W = 480;
    const H = 320;
    const ctx = await page.context().browser().newContext({ viewport: { width: W, height: H }, serviceWorkers: 'block' });
    try {
      const p = await ctx.newPage();
      const errors = [];
      p.on('pageerror', (e) => errors.push(String(e)));
      await openSculpt(p, base, '&nosplash=1');
      await p.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 60_000 });
      await enterPresent(p);
      await p.selectOption('.present-out__fps', '12');
      await p.evaluate(() => window.__sculpt.present.setSpeed(60));
      const plan = await p.evaluate(() => window.__sculpt.present.clipPlan());
      const rows = await p.evaluate(() => ({ frames: Number(document.querySelector('.present-out__frames').value), fps: Number(document.querySelector('.present-out__fps').value) }));
      t.ok(plan.frames === 72 && plan.fps === 12 && rows.frames === 72 && rows.fps === 12, `the plan is 72 frames at 12 fps, as the rows say (${JSON.stringify(plan)})`);
      const [dl] = await Promise.all([p.waitForEvent('download', { timeout: 900_000 }), p.click('.present-out__clip')]);
      const info = mp4Info(readFileSync(await dl.path()));
      t.ok(info.frames === plan.frames && Math.abs(info.seconds - plan.seconds) < 0.05 && info.w === plan.width && info.h === plan.height, `the MP4 is what the plan said: ${plan.frames} frames, ${plan.seconds} s, ${plan.width} x ${plan.height} (${JSON.stringify(info)})`);
      t.ok(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    } finally {
      await ctx.close();
    }
  },
};
