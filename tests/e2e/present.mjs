// Present mode in Sculpt (sculpt/ui/Present.ts): in and out by the hotkey,
// the chip and Esc with the interface put back as it was; the brushes, the
// gizmo and the keys that edit locked while orbit still turns the view;
// the Render panel reachable, and Tab's interplay with it (Tab and the
// toolbar's hide button hide everything, the bar too); the turntable,
// started and stopped by Space (the play/pause key, rebindable, not while
// typing), stopped by a press or a touch and no edit to the scene; Save image's
// PNG, at twice the window with nothing of the interface in it; Save
// turntable's MP4 and GIF, one turn at the slider's speed, at the size and
// frame rate asked, Cancel leaving no file and the view as it was, the
// live turntable carrying on and no edit made; a publish and a
// Save to library from Present storing the camera and the look, the viewer
// opening the published model at them, and the thumbnail of the presented
// view; and the iPad's portrait screen, fingers navigating.
import { readFileSync } from 'node:fs';
import {
  camMoved,
  camera,
  chooseFile,
  devices,
  fakeProjects,
  line,
  meshSum,
  openForInput,
  savedToast,
  screenOf,
  settle,
  strokeCount,
} from './smoke.mjs';

/** What is up on screen and in the shell, for before-and-after comparisons. */
const ui = (page) =>
  page.evaluate(() => {
    const shown = (sel) => {
      const el = document.querySelector(sel);
      if (!el || el.closest('[hidden]')) return false;
      const cs = getComputedStyle(el);
      return el.getClientRects().length > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && Number(cs.opacity) > 0;
    };
    const { scenePanel, modelPanel, sculptPanel, input, gizmo, present } = window.__sculpt;
    const render = document.querySelector('.panel--render');
    const output = document.querySelector('.panel--output');
    return {
      presenting: document.body.classList.contains('presenting') && present.isActive(),
      chrome: document.body.classList.contains('chrome-hidden'),
      open: {
        scene: !scenePanel.isCollapsed(),
        model: !modelPanel.isCollapsed(),
        tool: !sculptPanel.isCollapsed(),
        material: !document.querySelector('.panel--material').classList.contains('panel--collapsed'),
        render: !render.classList.contains('panel--collapsed'),
        // Output is its own tab again, at the right after Render (owner, 2026-12-04).
        output: !output.classList.contains('panel--collapsed'),
      },
      path: [...document.querySelectorAll('.bz-ws__step')].map((b) => `${b.textContent}${b.getAttribute('aria-current') === 'step' ? '*' : ''}`).join(' > '),
      shown: {
        toolbar: shown('.sculpt-toolbar__brushes'),
        rail: shown('.sculpt-sliders'),
        strip: shown('.bz-readout'),
        scene: shown('.panel--scene .panel__handle'),
        model: shown('.panel--model .panel__handle'),
        tool: shown('.panel--sculpt .panel__handle'),
        material: shown('.panel--material .panel__handle'),
        render: shown('.panel--render .panel__handle') || shown('.panel--render .panel__header'),
        output: shown('.panel--output .panel__handle'),
        reference: shown('.panel--reference .panel__handle'),
        publish: shown('.publish-window__chip'),
        bar: shown('.present-bar'),
        menus: shown('.bz-menuname'),
        hide: shown('.bz-strip__hide'),
      },
      tool: input.currentToolIndex(),
      selecting: input.isSelecting(),
      gizmo: gizmo.isActive() ? gizmo.getMode() : null,
      maskTint: window.__sculpt.viewer.materials.getSculptMaskTint(),
    };
  });

const show = (o) => JSON.stringify(o);

/** ui() once `ok` holds of it, or as it is after a few seconds: hiding fades out over a few slow frames. */
const uiOnce = async (page, ok) => {
  let now = await ui(page);
  for (let i = 0; i < 25 && !ok(now); i++) {
    await page.waitForTimeout(200);
    now = await ui(page);
  }
  return now;
};
const same = (a, b) => show(a) === show(b);

/** The PNG's own size, from its IHDR. */
const pngSize = (bytes) => ({ w: bytes.readUInt32BE(16), h: bytes.readUInt32BE(20) });

/**
 * Pixels of an image (PNG or JPEG bytes) at fractions of its size, as
 * [r, g, b] - decoded in the page, which has the codecs.
 */
const pixelsOf = (page, bytes, at) =>
  page.evaluate(
    async ([b64, points]) => {
      const raw = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([raw]));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext('2d');
      ctx.drawImage(bmp, 0, 0);
      return points.map(([fx, fy]) => {
        const x = Math.min(bmp.width - 1, Math.max(0, Math.round(fx * (bmp.width - 1))));
        const y = Math.min(bmp.height - 1, Math.max(0, Math.round(fy * (bmp.height - 1))));
        return [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)];
      });
    },
    [bytes.toString('base64'), at],
  );

/** Mean absolute difference of two images (0..255), both scaled to 64 wide. */
const imageDiff = (page, a, b) =>
  page.evaluate(
    async ([x, y]) => {
      const load = async (b64) => createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
      const [ia, ib] = [await load(x), await load(y)];
      const w = 64;
      const h = Math.max(1, Math.round((ia.height / ia.width) * w));
      const px = (img) => {
        const c = new OffscreenCanvas(w, h);
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        return ctx.getImageData(0, 0, w, h).data;
      };
      const [pa, pb] = [px(ia), px(ib)];
      let sum = 0;
      for (let i = 0; i < pa.length; i += 4) for (let k = 0; k < 3; k++) sum += Math.abs(pa[i + k] - pb[i + k]);
      return sum / ((pa.length / 4) * 3);
    },
    [a.toString('base64'), b.toString('base64')],
  );

/** An image's own size, decoded in the page. */
const imageSize = (page, bytes) =>
  page.evaluate(async (b64) => {
    const bmp = await createImageBitmap(new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]));
    return { w: bmp.width, h: bmp.height };
  }, bytes.toString('base64'));

/** Every card picture frame on the gallery page: its box's width over height, and its image's own size. */
const cardShapes = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('#landing-grid .card__thumb')].map((th) => {
      const r = th.getBoundingClientRect();
      const img = th.querySelector('.card__img');
      return {
        project: th.closest('.card')?.dataset.project ?? th.closest('.card')?.className ?? '',
        ratio: r.width / r.height,
        img: img && img.naturalWidth ? { w: img.naturalWidth, h: img.naturalHeight, fit: getComputedStyle(img).objectFit } : null,
      };
    }),
  );

const near = (a, b, tol) => a.every((v, i) => Math.abs(v - b[i]) <= tol);
const close3 = (a, b, eps = 1e-4) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) <= eps * Math.max(1, Math.abs(b[i])));

/** The Render panel's handle or close, as a tap on it would. */
const setRender = (page, open) =>
  page.evaluate((o) => {
    const render = document.querySelector('.panel--render');
    if (render.classList.contains('panel--collapsed') === o) render.querySelector('.panel__handle').click();
  }, open);

const press = async (page, key) => {
  await page.keyboard.press(key);
  await page.waitForTimeout(60);
};

/**
 * A stand-in for the publish and the viewer, over the library fake: the
 * frames a publish uploads and the look its update sends are kept, and
 * the public manifest of a published model, with its frame, is served
 * from them as the server would (toManifest), so the viewer can open it.
 */
function publishFake() {
  const fake = fakeProjects();
  const frames = new Map();
  const data = new Map();
  const handle = async (route) => {
    const req = route.request();
    const u = new URL(req.url());
    const method = req.method();
    let m;
    if ((m = u.pathname.match(/^\/admin\/api\/projects\/([^/]+)\/frames$/)) && method === 'POST') {
      frames.set(decodeURIComponent(m[1]), req.postDataBuffer());
    } else if ((m = u.pathname.match(/^\/admin\/api\/projects\/([^/]+)$/)) && method === 'PUT') {
      const id = decodeURIComponent(m[1]);
      const patch = JSON.parse(req.postData() ?? '{}');
      const was = data.get(id) ?? { defaults: { frame: 0, playing: true, material: 'lit', lightingPreset: 'three_point' }, camera: { autoFrame: true } };
      data.set(id, {
        ...was,
        ...patch,
        defaults: { ...was.defaults, ...(patch.defaults ?? {}) },
        camera: { ...was.camera, ...(patch.camera ?? {}) },
      });
    } else if ((m = u.pathname.match(/^\/api\/projects\/([^/]+)$/)) && frames.has(decodeURIComponent(m[1]))) {
      const id = decodeURIComponent(m[1]);
      const p = fake.projects.get(id);
      const d = data.get(id) ?? {};
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id,
          title: p?.title ?? id,
          mode: 'model',
          visibility: 'public',
          template: true,
          media: `/media/${id}`,
          updated_at: 1,
          config: { frameCount: 1, fps: 4, ext: 'glb', tiers: ['sd'], frameStartIndex: 0 },
          defaults: d.defaults,
          camera: d.camera,
          lighting: d.lighting ?? null,
          material: d.material ?? null,
          environment: d.environment ?? null,
          ao: d.ao ?? null,
          presentation: d.presentation ?? null,
          frames: [{ index: 0, sd: `/media/${id}/frames/sd/0000.glb?v=1`, hd: null, tris: 0 }],
          stages: [],
        }),
      });
    } else if ((m = u.pathname.match(/^\/media\/([^/]+)\/frames\/sd\/0000\.glb$/)) && frames.has(decodeURIComponent(m[1]))) {
      return route.fulfill({ status: 200, contentType: 'model/gltf-binary', body: frames.get(decodeURIComponent(m[1])) });
    }
    return fake.handle(route);
  };
  return { fake, frames, data, handle };
}

export const suites = {
  async present(page, base, t) {
    await openForInput(page, base);
    await page.addStyleTag({ content: '.panel { transition: none !important; }' });

    // --- in and out, the interface as it was ------------------------------
    // A brush picked, the Scene and Tool panels open, then the Select tool.
    await press(page, '4');
    await page.evaluate(() => {
      window.__sculpt.scenePanel.setCollapsed(false);
      window.__sculpt.sculptPanel.setCollapsed(false);
    });
    await press(page, 'q');
    const before = await ui(page);
    t.ok(before.open.scene && before.open.tool && before.selecting && !before.presenting && before.shown.menus, `set up: Scene and Tool open, the Select tool up, the strip's menus showing (${show(before)})`);
    // Present is a View item now, with its hotkey beside it.
    await page.click('.bz-menuname:text-is("View")');
    const presentItem = await page.evaluate(() => {
      const item = [...document.querySelectorAll('.file-menu--view .file-menu__item')].find((b) => b.querySelector('.file-menu__label')?.textContent === 'Present');
      return item ? item.querySelector('.file-menu__key')?.textContent : null;
    });
    t.ok(presentItem && /Shift \+ 4|Shift\+4/.test(presentItem), `View has Present, and shows the hotkey ("${presentItem}")`);
    await press(page, 'Escape');

    await press(page, 'Shift+4');
    let now = await ui(page);
    t.ok(now.presenting && now.shown.bar && now.shown.render && now.shown.output && now.shown.menus, `Shift+4 presents: the bar and the Render and Output tabs up (${show(now.shown)})`);
    t.ok(now.shown.material && !now.shown.reference, `the Material tab stays (its Display section is Render's) and the Reference tab is put away in Present (${show(now.shown)})`);
    t.ok(now.open.render && !now.open.output, `the Render panel opens with it, and Output waits to be asked (${show(now.open)})`);
    t.eq(now.path, 'Armature > Sculpt > Paint > Present*', 'the path shows Present as the current step');
    t.ok(
      !now.shown.toolbar && !now.shown.rail && !now.shown.model && !now.shown.tool,
      `the toolbar, the brush rail and the Model and Tool panels are hidden (the Scene tab stays, for lights and cameras), the strip stays (${show(now.shown)})`,
    );
    t.ok(!now.selecting && now.gizmo === null && !now.open.scene && !now.open.tool, `the Select tool and the side panels are put away (${show(now)})`);
    const highlighted = await page.evaluate(() => window.__sculpt.viewer.isSculptHighlighted('primary'));
    t.ok(!highlighted, 'and no selection outline is drawn');
    // Esc with nothing open and the interface showing changes nothing: Present is left by a workspace key.
    const inPresent = await ui(page);
    await press(page, 'Escape');
    await page.waitForTimeout(300);
    t.ok(same(await ui(page), inPresent), 'Esc in Present with nothing open changes nothing');
    await press(page, 'Shift+2');
    let after = await uiOnce(page, (u) => !u.presenting && u.shown.toolbar && u.shown.rail);
    t.ok(same(after, before), `Shift+2 puts everything back as it was (${show(after)})`);

    // The chip in, Esc out; then the gizmo, in its mode, comes back too.
    await press(page, 'q');
    await press(page, 'e'); // the rotate gizmo
    const gizmoBefore = await ui(page);
    await page.click('.bz-menuname:text-is("View")');
    await page.click('.file-menu--view .file-menu__item:has(.file-menu__label:text-is("Present"))');
    now = await ui(page);
    t.ok(now.presenting && now.gizmo === null, `View > Present presents too, the gizmo put away (${show(now)})`);
    // The menu shuts as its item runs; Esc must reach Present, not a menu still closing.
    await page.waitForFunction(() => !document.querySelector('.bz-menuname.is-open, .file-menu:not([hidden]) .file-menu__item:focus'), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(150);
    await press(page, 'Shift+2');
    // Leaving takes a few frames on a busy machine (the slide back, the panels coming up).
    await page.waitForFunction(() => !document.body.classList.contains('presenting'), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300);
    after = await uiOnce(page, (u) => same(u, gizmoBefore));
    t.ok(same(after, gizmoBefore) && after.gizmo === 'rotate' && !after.shown.output, `Shift+2 leaves, the rotate gizmo back (${show(after)})`);
    await press(page, '3'); // a brush again: Standard clay

    // --- locked: brushes, gizmo and edits; orbit still turns ----------------
    await press(page, 'f');
    await settle(page);
    const [cx, cy] = await screenOf(page, 'Sphere');
    const path = line([cx - 90, cy - 20], [cx + 90, cy + 20]);
    await press(page, 'Shift+4');
    const tool = (await ui(page)).tool;
    let sum = await meshSum(page);
    let strokes = await strokeCount(page);
    let home = await camera(page);
    await page.mouse.move(...path[0]);
    await page.mouse.down();
    for (const p of path.slice(1)) await page.mouse.move(...p, { steps: 2 });
    await page.mouse.up();
    await settle(page);
    t.eq(await meshSum(page), sum, 'presenting, a drag across the model leaves every vertex where it was');
    t.eq(await strokeCount(page), strokes, 'and starts no stroke');
    t.ok(camMoved(home, await camera(page)) > 3e-4, `while it orbits the view (moved ${camMoved(home, await camera(page)).toExponential(1)} of its distance)`);
    for (const k of ['2', 't', 'w', 'q', 'x', 'Control+z', 'Control+d', 'Delete', 'ArrowDown']) await press(page, k);
    now = await ui(page);
    t.ok(now.tool === tool && now.gizmo === null && !now.selecting && now.presenting, `the brush, gizmo, select and edit keys do nothing (${show(now)})`);
    t.eq(await meshSum(page), sum, 'nor does undo, subdivide or delete touch the scene');
    t.eq(await page.evaluate(() => window.__sculpt.session.getMeshes().length), 1, 'the object is still there');
    const zoomFrom = await camera(page);
    await page.mouse.move(cx, cy);
    await page.mouse.wheel(0, -400);
    await page.waitForTimeout(300);
    await settle(page);
    t.ok((await camera(page)).distance < zoomFrom.distance, 'the wheel still zooms');

    // --- the Render panel, and Tab -----------------------------------------
    await setRender(page, true);
    now = await ui(page);
    t.ok(now.open.render && now.shown.render, 'the Render panel opens in Present');
    // The Display section is Render's in Present (owner, 2026-12-04), at its top, with the Colour choice it has in Sculpt and Paint.
    t.eq(
      await page.evaluate(() => document.querySelector('.panel--render .panel__body .section h3').textContent),
      'Display',
      'Render starts with the Display section in Present',
    );
    // The Material tab stays: its picture of the material and its Surface section, without the Display Render has.
    await page.evaluate(() => document.querySelector('.panel--material .panel__handle').click());
    t.eq(
      JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('.panel--material .section')].filter((s) => !s.hidden).map((s) => s.querySelector('h3').textContent))),
      '["Surface"]',
      "the Material panel keeps its Surface section in Present, its Display section being Render's",
    );
    await page.evaluate(() => document.querySelector('.panel--material .panel__handle').click());
    const plain = await page.evaluate(async () => {
      const mats = window.__sculpt.viewer.materials;
      const sel = [...document.querySelectorAll('.panel--render select')].find((x) => [...x.options].some((o) => o.textContent === 'Albedo only'));
      if (!sel) return null;
      sel.value = 'albedo';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      const set = mats.getMaterialState().vertexColors;
      sel.value = 'both';
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return { set, back: mats.getMaterialState().vertexColors };
    });
    t.ok(plain?.set === false && plain.back === true, `with the material's Sculpt colours / Plain colour switch, which the look takes (${show(plain)})`);
    await setRender(page, false);
    // A panel is opened at the left for Tab to close first.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('bozzetto:panel-set', { detail: { id: 'lighting', open: true } })));
    await page.waitForFunction(() => !document.querySelector('.panel--lighting').classList.contains('panel--collapsed'), null, { timeout: 5000 });
    await press(page, 'Tab');
    now = await ui(page);
    t.ok(!(await page.evaluate(() => !document.querySelector('.panel--lighting').classList.contains('panel--collapsed'))) && !now.chrome && now.presenting, `Tab first closes the open panel (${show(now)})`);
    await press(page, 'Tab');
    const allHidden = (u) => u.chrome && !u.shown.render && !u.shown.bar && !u.shown.menus && u.presenting;
    now = await uiOnce(page, allHidden);
    t.ok(allHidden(now), `Tab again hides everything, the bar included (${show(now.shown)})`);
    t.ok(now.shown.hide, "but the strip's hide button, in its corner");
    t.eq(await page.evaluate(() => document.querySelector('.present-bar__chrome')), null, 'the bar has no hide switch of its own');
    const allBack = (u) => !u.chrome && u.shown.render && u.shown.bar && u.shown.menus && u.presenting;
    await page.click('.bz-strip__hide');
    now = await uiOnce(page, allBack);
    t.ok(allBack(now), `the hide button brings it all back, still presenting (${show(now.shown)})`);
    await page.click('.bz-strip__hide');
    now = await uiOnce(page, allHidden);
    t.ok(allHidden(now), `and hides it all again (${show(now.shown)})`);
    await press(page, 'Tab');
    now = await uiOnce(page, allBack);
    t.ok(allBack(now), `as Tab brings it back (${show(now.shown)})`);
    t.ok(now.shown.hide, `the hide button shows in Present (${show(now.shown)})`);
    // Tab closes what is open, then hides the interface: up to two presses.
    for (let i = 0; i < 3 && !(await ui(page)).chrome; i++) {
      await press(page, 'Tab');
      await page.waitForTimeout(500);
    }
    now = await uiOnce(page, (u) => u.chrome && u.presenting);
    t.ok(now.chrome && now.presenting, 'hidden again');
    await press(page, 'Escape');
    now = await uiOnce(page, allBack);
    t.ok(allBack(now), `Esc brings the hidden interface back and does not leave Present (${show(now.shown)})`);
    await press(page, 'Shift+2');
    // The interface slides back in: wait for its end.
    now = await uiOnce(page, (u) => !u.presenting && !u.chrome && u.shown.toolbar && u.shown.rail);
    t.ok(!now.presenting && !now.chrome && now.shown.toolbar && now.shown.rail, `Shift+2 leaves Present with the interface as it was (${show(now)})`);
    // Hidden before Present, hidden after.
    await press(page, 'Tab');
    await press(page, 'Tab');
    const hiddenBefore = await ui(page);
    await press(page, 'Shift+4');
    await press(page, 'Shift+2');
    after = await ui(page);
    t.ok(hiddenBefore.chrome && after.chrome && !after.presenting, 'Tab-hidden going in, Tab-hidden coming out');
    await press(page, 'Tab');

    // --- the turntable -----------------------------------------------------
    await press(page, 'Shift+4');
    // The turntable moves the camera only: the autosave counts no edit for it.
    const edits0 = await page.evaluate(() => window.__sculpt.persist.editCount());
    home = await camera(page);
    await page.click('.present-bar__play');
    t.ok(await page.evaluate(() => window.__sculpt.present.isTurning()), 'the play button starts the turntable');
    await page.waitForTimeout(1500);
    const turned = await camera(page);
    const yOf = (c) => c.position[1] - c.target[1];
    t.ok(camMoved(home, turned) > 1e-4 && Math.abs(turned.distance - home.distance) < 1e-3 * home.distance && Math.abs(yOf(turned) - yOf(home)) < 1e-3, `it turns the view about the vertical axis, at the same distance and height (moved ${camMoved(home, turned).toExponential(1)} of its distance)`);
    await page.evaluate(() => window.__sculpt.present.setSpeed(40));
    t.eq(await page.evaluate(() => document.querySelector('.present-bar__val').textContent), '40°/s', 'the speed slider reads in degrees a second');
    await page.mouse.click(cx + 200, cy + 150);
    t.ok(!(await page.evaluate(() => window.__sculpt.present.isTurning())), 'a press on the view stops it');
    await page.click('.present-bar__play');
    await page.mouse.move(cx, cy);
    await page.mouse.wheel(0, 100);
    await page.waitForTimeout(100);
    t.ok(!(await page.evaluate(() => window.__sculpt.present.isTurning())), 'and so does the wheel');
    const turning = () => page.evaluate(() => window.__sculpt.present.isTurning());
    await press(page, 'Space');
    t.ok(await turning(), 'Space starts the turntable');
    await press(page, 'Space');
    t.ok(!(await turning()), 'and stops it');
    await page.evaluate(() => {
      const f = document.createElement('input');
      f.type = 'text';
      f.id = 'space-field';
      f.style.cssText = 'position:fixed;left:8px;top:120px;z-index:99';
      document.body.appendChild(f);
      f.focus();
    });
    await press(page, 'Space');
    const typed = await page.evaluate(() => document.getElementById('space-field').value);
    t.ok(!(await turning()) && typed === ' ', `not while typing in a field (${JSON.stringify(typed)})`);
    await page.evaluate(() => document.getElementById('space-field').remove());
    const edits1 = await page.evaluate(async () => {
      await new Promise((ok) => setTimeout(ok, 800));
      return window.__sculpt.persist.editCount();
    });
    t.eq(edits1, edits0, 'the turntable is no edit to the scene');

    // --- Save image ----------------------------------------------------------
    await page.evaluate(() => window.__sculpt.present.setSpeed(12));
    // Present opens as it was left (the Tab presses above shut its panels): Output is opened for the save.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('bozzetto:panel-set', { detail: { id: 'output', open: true } })));
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 180_000 }), page.click('.present-out__save')]);
    const saved = await page.waitForFunction(() => [...document.querySelectorAll('.file-menu__progress')].some((n) => n.dataset.state === 'done' && /^Saved Sculpt\.png$/.test(n.textContent)), null, { timeout: 10_000 }).then(() => true).catch(() => false);
    t.ok(saved, 'Save image says it saved the file');
    const name = download.suggestedFilename();
    const png = readFileSync(await download.path());
    const size = pngSize(png);
    const view = await page.evaluate(() => window.__sculpt.viewer.viewportSize());
    t.eq(name, 'Sculpt.png', 'Save image downloads <title>.png');
    t.ok(png.subarray(1, 4).toString() === 'PNG' && size.w === view.w * 2 && size.h === view.h * 2, `a PNG at twice the window (${size.w}x${size.h} for ${view.w}x${view.h})`);
    const corners = [
      [0.002, 0.002],
      [0.998, 0.002],
      [0.002, 0.998],
      [0.998, 0.998],
    ];
    // Where the top row's chips sit over the view: the first on the left,
    // the last on the right, as fractions of the canvas.
    const chipsAt = await page.evaluate(() => {
      const r = window.__sculpt.viewer.captureCanvas.getBoundingClientRect();
      const at = (el) => {
        const b = el.getBoundingClientRect();
        return [(b.left + b.width / 2 - r.left) / r.width, (b.top + b.height / 2 - r.top) / r.height];
      };
      return [at(document.querySelector('.bz-menuname')), at(document.querySelector('.bz-strip__hide'))];
    });
    const got = await pixelsOf(page, png, [...corners, [0.5, 0.5], ...chipsAt]);
    const bg = got[0];
    const clean = [...got.slice(0, 4), ...got.slice(5)].every((p) => near(p, bg, 4));
    t.ok(clean, `its corners and the places under the top row's chips are all the backdrop, no interface in them (${show(got)})`);
    t.ok(!near(got[4], got[0], 12), `and the model is in the middle (${show(got[4])})`);
    const live = await page.evaluate(() => ({ w: window.__sculpt.viewer.captureCanvas.width, ratio: window.devicePixelRatio }));
    t.eq(live.w, Math.round(view.w * Math.min(live.ratio, 2)), 'the screen goes back to its own resolution afterwards');
    await press(page, 'Shift+2');

    // --- Save turntable --------------------------------------------------------
    await clipChecks(page, base, t);

    // --- publishing from Present -------------------------------------------
    await publishChecks(page, base, t);

    // --- the iPad, upright --------------------------------------------------
    await ipadChecks(page, base, t);
  },
};

/** An MP4's duration, track size, frame count and codec, from its boxes. */
function mp4Info(buf) {
  const boxes = (start, end) => {
    const out = [];
    for (let o = start; o + 8 <= end; ) {
      let size = buf.readUInt32BE(o);
      let head = 8;
      if (size === 1) {
        size = Number(buf.readBigUInt64BE(o + 8));
        head = 16;
      } else if (size === 0) size = end - o;
      out.push({ type: buf.toString('latin1', o + 4, o + 8), body: o + head, end: o + size });
      o += size;
    }
    return out;
  };
  const inside = (box, type) => boxes(box.body, box.end).find((b) => b.type === type);
  const top = boxes(0, buf.length);
  const moov = top.find((b) => b.type === 'moov');
  const mvhd = inside(moov, 'mvhd');
  const v1 = buf[mvhd.body] === 1;
  const timescale = buf.readUInt32BE(mvhd.body + (v1 ? 20 : 12));
  const duration = v1 ? Number(buf.readBigUInt64BE(mvhd.body + 24)) : buf.readUInt32BE(mvhd.body + 16);
  const trak = inside(moov, 'trak');
  const tkhd = inside(trak, 'tkhd');
  const stbl = inside(inside(inside(trak, 'mdia'), 'minf'), 'stbl');
  const stsz = inside(stbl, 'stsz');
  const stsd = inside(stbl, 'stsd');
  return {
    brand: top[0]?.type === 'ftyp' ? buf.toString('latin1', top[0].body, top[0].body + 4) : null,
    seconds: duration / timescale,
    w: buf.readUInt32BE(tkhd.end - 8) / 65536,
    h: buf.readUInt32BE(tkhd.end - 4) / 65536,
    frames: buf.readUInt32BE(stsz.body + 8),
    codec: buf.toString('latin1', stsd.body + 12, stsd.body + 16),
  };
}

/** A GIF's size, frame count and length (its frames' delays), from its blocks. */
function gifInfo(b) {
  const w = b.readUInt16LE(6);
  const h = b.readUInt16LE(8);
  const table = (packed) => (packed & 0x80 ? 3 * (1 << ((packed & 7) + 1)) : 0);
  const subBlocks = (o) => {
    while (b[o] !== 0) o += b[o] + 1;
    return o + 1;
  };
  let o = 13 + table(b[10]);
  let frames = 0;
  let centis = 0;
  while (o < b.length && b[o] !== 0x3b) {
    if (b[o] === 0x21) {
      if (b[o + 1] === 0xf9) centis += b.readUInt16LE(o + 4);
      o = subBlocks(o + 2);
    } else if (b[o] === 0x2c) {
      frames++;
      o = subBlocks(o + 11 + table(b[o + 9]));
    } else throw new Error(`not a GIF block at ${o}: ${b[o]}`);
  }
  return { w, h, frames, seconds: centis / 100, trailer: b[o] === 0x3b };
}

/**
 * Save turntable, in a small window of its own: frames here are software
 * renders, each a second or so, and the clip's length is the turntable's
 * (one turn at 60°/s, six seconds, is the shortest there is). Its keymap
 * has play/pause on K, as Preferences would leave it.
 */
async function clipChecks(page, base, t) {
  const W = 480;
  const H = 320;
  const ctx = await page.context().browser().newContext({ viewport: { width: W, height: H }, serviceWorkers: 'block' });
  await ctx.addInitScript(() => localStorage.setItem('bozzetto-keymap', JSON.stringify({ 'play.toggle': 'k' })));
  try {
    const p = await ctx.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(String(e)));
    await openForInput(p, base);
    await p.addStyleTag({ content: '.panel { transition: none !important; }' });
    await p.keyboard.press('Shift+4');
    await p.waitForTimeout(100);
    // The saves are in the Output tab, which opens when asked (Render is the one that opens with Present).
    await p.evaluate(() => window.dispatchEvent(new CustomEvent('bozzetto:panel-set', { detail: { id: 'output', open: true } })));
    const turning = () => p.evaluate(() => window.__sculpt.present.isTurning());
    await press(p, 'Space');
    const bySpace = await turning();
    await press(p, 'k');
    t.ok(!bySpace && (await turning()), 'play/pause is one keymap action: rebound to K, K turns the turntable and Space does not');
    await press(p, 'k');

    // The autosave's edit count, to show the clip adds no edit to the scene.
    const edits0 = await p.evaluate(() => window.__sculpt.persist.editCount());
    const row = await p.evaluate(() => {
      const sel = (c) => document.querySelector(c);
      const label = (c) => sel(c).selectedOptions[0].textContent;
      return {
        open: !sel('.panel--output').classList.contains('panel--collapsed'),
        format: label('.present-out__format'),
        size: label('.present-out__size'),
        clip: sel('.present-out__clip').textContent,
        progress: !sel('.present-out__progress').closest('[hidden]'),
      };
    });
    t.ok(row.open && row.format === 'MP4' && row.size === 'Window, 1x' && row.clip === 'Save turntable' && !row.progress, `the Output panel's Turntable section: MP4, Window 1x, Save turntable, no progress bar yet (${show(row)})`);

    // MP4, 1x, at 60°/s: six seconds, 30 fps, the window's size.
    await p.evaluate(() => window.__sculpt.present.setSpeed(60));
    const home = await camera(p);
    const t0 = Date.now();
    const [mp4dl] = await Promise.all([
      p.waitForEvent('download', { timeout: 900_000 }),
      (async () => {
        await p.click('.present-out__clip');
        const shown = await p.evaluate(() => ({
          saving: window.__sculpt.present.isSavingClip(),
          progress: !document.querySelector('.present-out__progress').closest('[hidden]'),
          row: !document.querySelector('.present-out__clip').closest('[hidden]'),
        }));
        t.ok(shown.saving && shown.progress && !shown.row, `while it renders the row is a progress bar with Cancel (${show(shown)})`);
      })(),
    ]);
    const mp4ms = Date.now() - t0;
    const mp4 = readFileSync(await mp4dl.path());
    const info = mp4Info(mp4);
    t.eq(mp4dl.suggestedFilename(), 'Sculpt-turntable.mp4', 'Save turntable downloads <title>-turntable.mp4');
    t.ok(
      info.frames === 180 && Math.abs(info.seconds - 6) < 0.05 && info.w === W && info.h === H,
      `an MP4 of one turn at 60°/s: 180 frames, 6 s, the window at 1x (${show(info)}; ${mp4.length} bytes in ${(mp4ms / 1000).toFixed(0)} s)`,
    );
    t.ok(['avc1', 'vp09', 'av01'].includes(info.codec), `in H.264, or VP9/AV1 where the browser has no H.264 encoder (${info.codec})`);
    let back = await camera(p);
    t.ok(camMoved(home, back) < 1e-4, `the view is back where the turn began (off by ${camMoved(home, back).toExponential(1)})`);
    const said = await p.waitForFunction(() => [...document.querySelectorAll('.file-menu__progress')].some((n) => n.dataset.state === 'done' && /^Saved Sculpt-turntable\.mp4$/.test(n.textContent)), null, { timeout: 10_000 }).then(() => true).catch(() => false);
    t.ok(said, 'and it says it saved the file');

    // GIF, 2x: 15 fps, twice the window (under the GIF's 1080 cap).
    await p.selectOption('.present-out__format', 'gif');
    await p.selectOption('.present-out__size', '2');
    t.ok(await p.evaluate(() => window.__sculpt.present.getClipFormat() === 'gif' && window.__sculpt.present.getClipScale() === 2), 'the format and size selects set the clip: GIF, 2x');
    const g0 = Date.now();
    const [gifdl] = await Promise.all([p.waitForEvent('download', { timeout: 900_000 }), p.click('.present-out__clip')]);
    const gif = readFileSync(await gifdl.path());
    const ginfo = gifInfo(gif);
    t.eq(gifdl.suggestedFilename(), 'Sculpt-turntable.gif', 'as GIF, <title>-turntable.gif');
    t.ok(
      gif.subarray(0, 6).toString() === 'GIF89a' && ginfo.trailer && ginfo.frames === 90 && Math.abs(ginfo.seconds - 6) < 0.05 && ginfo.w === 2 * W && ginfo.h === 2 * H,
      `a GIF of the same turn: 90 frames at 15 fps adding up to 6 s, the window at 2x (${show(ginfo)}; ${gif.length} bytes in ${((Date.now() - g0) / 1000).toFixed(0)} s)`,
    );

    // Cancel: no file, and the view as it was.
    await p.evaluate(() => window.__sculpt.present.setClipFormat('mp4'));
    await p.evaluate(() => window.__sculpt.present.setClipScale(1));
    const before = await camera(p);
    const downloads = [];
    p.on('download', (d) => downloads.push(d.suggestedFilename()));
    await p.click('.present-out__clip');
    await p.waitForFunction(() => document.querySelector('.present-out__progress').value > 0.03, null, { timeout: 120_000 });
    const mid = await camera(p);
    await p.click('.present-out__cancel');
    await p.waitForFunction(() => !window.__sculpt.present.isSavingClip(), null, { timeout: 30_000 });
    await p.waitForTimeout(1500);
    back = await camera(p);
    const rowBack = await p.evaluate(() => !document.querySelector('.present-out__clip').closest('[hidden]') && !!document.querySelector('.present-out__progress').closest('[hidden]'));
    t.ok(camMoved(before, mid) > 5e-5 && camMoved(before, back) < 1e-4, `Cancel puts the view back where it was (moved ${camMoved(before, mid).toExponential(1)} mid-turn, then off by ${camMoved(before, back).toExponential(1)})`);
    t.ok(downloads.length === 0 && rowBack, `and leaves no download, the row back (${show(downloads)})`);

    // The live loop runs on: the turntable turns the view.
    await p.click('.present-bar__play');
    await p.waitForTimeout(1500);
    const live = await camera(p);
    await p.click('.present-bar__play');
    t.ok(camMoved(back, live) > 1e-4, `afterwards the live turntable turns the view as before (moved ${camMoved(back, live).toExponential(1)})`);
    const edits1 = await p.evaluate(async () => {
      await new Promise((ok) => setTimeout(ok, 800));
      return window.__sculpt.persist.editCount();
    });
    t.eq(edits1, edits0, 'nothing of the clips was an edit to the scene');
    t.ok(!errors.length, `no page errors saving turntables${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } finally {
    await ctx.close();
  }
}

async function publishChecks(page, base, t) {
  const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const { fake, data, frames, handle } = publishFake();
  try {
    await ctx.route(fake.serves, handle);
    const owner = await ctx.newPage();
    const errors = [];
    owner.on('pageerror', (e) => errors.push(String(e)));
    owner.on('dialog', (d) => void d.dismiss());
    await openForInput(owner, base);
    await owner.waitForFunction(() => [...document.querySelectorAll('.gallery-form__fields')].some((f) => !f.hidden), null, { timeout: 30_000 });

    // Outside Present a Save to library is as it was: the file, no look blocks.
    await chooseFile(owner, 'Save to library');
    let end = await savedToast(owner);
    const sceneId = 'scene-test1';
    const plainPut = fake.calls.filter((c) => c.method === 'PUT' && c.path === `/admin/api/projects/${sceneId}`);
    t.ok(end.state === 'done' && plainPut.length === 0, `outside Present, Save to library writes no look blocks (${end.text}; ${plainPut.length} updates)`);

    // Present, a view of its own and a look: the lens, the grade, the backdrop.
    await owner.keyboard.press('Shift+4');
    await owner.evaluate(() => {
      const v = window.__sculpt.viewer;
      v.setFocalLength(85);
      v.setToneMapping('agx');
      v.environment.setBackgroundColor('#224466');
    });
    const [cx, cy] = await screenOf(owner, 'Sphere');
    await owner.mouse.move(cx + 220, cy);
    await owner.mouse.down();
    for (const p of line([cx + 220, cy], [cx + 120, cy - 60]).slice(1)) await owner.mouse.move(...p, { steps: 2 });
    await owner.mouse.up();
    await settle(owner);
    const look = await owner.evaluate(() => window.__sculpt.viewer.getLook());

    // Save to library from Present: the file, then the blocks beside it.
    let mark = fake.calls.length;
    await chooseFile(owner, 'Save to library');
    end = await savedToast(owner);
    const put = fake.calls.slice(mark).find((c) => c.method === 'PUT' && c.path === `/admin/api/projects/${sceneId}`);
    const sent = put ? fake.body(put.body) : null;
    t.ok(
      end.state === 'done' && !!sent && close3(sent.camera?.position ?? [], look.camera.position) && close3(sent.camera?.target ?? [], look.camera.target) && sent.camera.focalLength === 85,
      `from Present, Save to library stores the camera: position, target and lens (${show(sent?.camera)})`,
    );
    t.ok(
      !!sent && sent.defaults?.toneMapping === 'agx' && sent.defaults.material === look.materialMode && same(sent.lighting, look.lighting) && same(sent.environment, look.environment) && same(sent.material, look.material) && same(sent.presentation, look.presentation) && !!sent.ao,
      `and the whole look: lighting, material, environment, AO, stage, mode and grade (${show(sent?.defaults)})`,
    );
    t.eq(sent?.environment?.bgColor ?? sent?.environment?.backgroundColor ?? null, look.environment.bgColor ?? look.environment.backgroundColor ?? null, 'the backdrop among it');

    // Publish model from Present: the camera and the look, and the picture of this view.
    mark = fake.calls.length;
    await owner.evaluate(() => {
      const form = document.querySelector('.sculpt-panel__slot[data-slot="model"] .gallery-form');
      form.querySelector('.gallery-form__input[placeholder="project-id"]').value = 'present-model';
      [...form.querySelectorAll('button')].find((b) => b.textContent === 'Publish model').click();
    });
    await owner
      .waitForFunction(() => /^Saved/.test(document.querySelector('.sculpt-panel__slot[data-slot="model"] .gallery-form__status')?.textContent ?? ''), null, { timeout: 120_000 })
      .catch(() => {});
    const stored = data.get('present-model');
    t.ok(!!frames.get('present-model') && !!stored, 'Publish model from Present uploads the model and its look');
    t.ok(
      !!stored && close3(stored.camera.position, look.camera.position) && close3(stored.camera.target, look.camera.target) && stored.camera.focalLength === 85 && stored.defaults.toneMapping === 'agx',
      `its manifest holds the presented camera and grade (${show(stored?.camera)}; ${stored?.defaults?.toneMapping})`,
    );
    const thumbCall = fake.calls.slice(mark).find((c) => c.method === 'POST' && c.path === '/admin/api/projects/present-model/thumb');
    t.ok(thumbCall?.type === 'image/jpeg' && thumbCall.body.length > 0, `a thumbnail goes up (${thumbCall?.body.length ?? 0} bytes)`);
    if (thumbCall) {
      const dims = await imageSize(owner, thumbCall.body);
      t.ok(dims.w === 800 && dims.h === 1000, `the thumbnail is the gallery's 4:5 portrait, 800x1000 (${dims.w}x${dims.h})`);
    }
    const sceneThumb = [...fake.calls].reverse().find((c) => c.method === 'POST' && c.path === `/admin/api/projects/${sceneId}/thumb`);
    if (sceneThumb) {
      const dims = await imageSize(owner, sceneThumb.body);
      t.ok(dims.w === 800 && dims.h === 1000, `so is Save to library's (${dims.w}x${dims.h})`);
    } else t.ok(false, 'Save to library sends a thumbnail');
    if (thumbCall) {
      const presentedThumb = Buffer.from(await owner.evaluate(async () => {
        const b = await window.__sculpt.viewer.captureThumbnail();
        return [...new Uint8Array(await b.arrayBuffer())];
      }));
      const elsewhere = Buffer.from(await owner.evaluate(async () => {
        const v = window.__sculpt.viewer;
        const s = v.getCameraState();
        const back = s.position.map((p, i) => 2 * s.target[i] - p);
        v.controls.setState([back[0], s.position[1], back[2]], s.target);
        const b = await v.captureThumbnail();
        v.controls.setState(s.position, s.target);
        return [...new Uint8Array(await b.arrayBuffer())];
      }));
      const dSame = await imageDiff(owner, thumbCall.body, presentedThumb);
      const dOther = await imageDiff(owner, thumbCall.body, elsewhere);
      t.ok(dSame < 4 && dOther > dSame * 2, `the thumbnail is of the presented view (differs by ${dSame.toFixed(2)} from it, ${dOther.toFixed(2)} from the other side)`);
    }

    // The viewer opens the published model at the camera and the look.
    const viewer = await ctx.newPage();
    viewer.on('pageerror', (e) => errors.push(`viewer: ${e}`));
    await viewer.goto(`${base}/?tl=present-model`, { waitUntil: 'domcontentloaded' });
    await viewer.waitForFunction(() => !!window.__bozzetto && !document.getElementById('overlay'), null, { timeout: 90_000 });
    const opened = await viewer.evaluate(() => {
      const v = window.__bozzetto;
      return { cam: v.getCameraState(), tone: v.getToneMapping(), env: v.environment.getState(), lighting: v.lighting.serialize() };
    });
    t.ok(
      close3(opened.cam.position, look.camera.position, 1e-3) && close3(opened.cam.target, look.camera.target, 1e-3) && opened.cam.focalLength === 85,
      `the viewer opens at the presented camera (${show(opened.cam.position)} vs ${show(look.camera.position)}, ${opened.cam.focalLength} mm)`,
    );
    t.ok(opened.tone === 'agx' && same(opened.env, look.environment), `under its grade and environment (${opened.tone})`);
    await owner.keyboard.press('Shift+2');

    // The gallery: every card's picture frame is 4:5, the shape the pictures are captured at, and the pictures sit in it.
    await owner.evaluate(() => window.__sculpt.persist.flush());
    await owner.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await owner.waitForSelector('.card[data-project="present-model"] .card__img', { timeout: 30_000 }).catch(() => {});
    await owner.waitForFunction(() => document.querySelector('.card[data-project="present-model"] .card__img')?.naturalWidth > 0, null, { timeout: 15_000 }).catch(() => {});
    const cards = await cardShapes(owner);
    const published = cards.find((c) => c.project === 'present-model');
    t.ok(cards.length > 1 && cards.every((c) => Math.abs(c.ratio - 0.8) < 0.01), `on the desktop every gallery card's picture frame is 4:5 (${cards.map((c) => c.ratio.toFixed(3)).join(', ')})`);
    t.ok(published?.img?.w === 800 && published.img.h === 1000, `and the presented model's card shows its 800x1000 picture (${show(published?.img)})`);
    t.ok(!errors.length, `no page errors publishing${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } finally {
    await ctx.close();
  }
}

async function ipadChecks(page, base, t) {
  const ctx = await page.context().browser().newContext({ viewport: { width: 744, height: 1133 }, hasTouch: true, serviceWorkers: 'block' });
  try {
    const ipad = await ctx.newPage();
    const errors = [];
    ipad.on('pageerror', (e) => errors.push(String(e)));
    await openForInput(ipad, base);
    await ipad.addStyleTag({ content: '.panel { transition: none !important; }' });
    const dev = await devices(ipad);
    const centre = (sel) =>
      ipad.evaluate((s) => {
        const r = document.querySelector(s).getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      }, sel);
    await dev.tap(await centre('.bz-menuname:nth-child(3)'));
    await dev.tap(await ipad.evaluate(() => {
      const r = [...document.querySelectorAll('.file-menu--view .file-menu__item')].find((b) => b.querySelector('.file-menu__label')?.textContent === 'Present').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    }));
    await ipad.waitForTimeout(100);
    t.ok((await ui(ipad)).presenting, 'on an upright iPad a tap on View, then Present, presents');
    const outputOpen = await ipad.evaluate(() => !document.querySelector('.panel--render').classList.contains('panel--collapsed'));
    t.ok(outputOpen, 'the Render panel is open on entering');
    const layout = await ipad.evaluate(() => {
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { l: r.left, t: r.top, r: r.right, b: r.bottom };
      };
      return {
        bar: box(document.querySelector('.present-bar')),
        render: box(document.querySelector('.panel--render')),
        hide: box(document.querySelector('.bz-strip__hide')),
        chips: [...document.querySelectorAll('.bz-menuname, .bz-strip__hide')].map(box),
        w: innerWidth,
        h: innerHeight,
      };
    });
    const meets = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
    const inside = (a) => a.l >= 0 && a.t >= 0 && a.r <= layout.w && a.b <= layout.h;
    t.ok(inside(layout.bar) && inside(layout.render), `the bar and the open Render panel fit the 744x1133 screen (${show(layout.bar)})`);
    t.ok(!meets(layout.bar, layout.render) && !layout.chips.some((c) => meets(c, layout.bar) || meets(c, layout.render)), 'and overlap neither each other nor the strip');
    t.ok(inside(layout.hide) && !meets(layout.hide, layout.bar) && !meets(layout.hide, layout.render), `the hide button sits clear of the bar and the panel (${show(layout.hide)})`);
    await ipad.keyboard.press('3');
    const [cx, cy] = await screenOf(ipad, 'Sphere');
    const path = line([cx - 90, cy - 20], [cx + 90, cy + 20]);
    const sum = await meshSum(ipad);
    const strokes = await strokeCount(ipad);
    let home = await camera(ipad);
    await dev.finger(path);
    await settle(ipad);
    t.ok(camMoved(home, await camera(ipad)) > 3e-4 && (await meshSum(ipad)) === sum, 'a finger across the model orbits and edits nothing');
    home = await camera(ipad);
    await dev.penDrag(path);
    await settle(ipad);
    t.ok(camMoved(home, await camera(ipad)) > 3e-4 && (await meshSum(ipad)) === sum && (await strokeCount(ipad)) === strokes, 'and so does the pen: no stroke in Present');
    home = await camera(ipad);
    await dev.pair(line([cx - 30, cy + 60], [cx - 150, cy + 60], 3), line([cx + 30, cy + 60], [cx + 150, cy + 60], 3));
    await settle(ipad);
    t.ok((await camera(ipad)).distance < home.distance, 'two fingers still zoom');
    await dev.tap(await centre('.present-bar__play'));
    t.ok(await ipad.evaluate(() => window.__sculpt.present.isTurning()), 'a tap on play turns the model');
    // At the left of the model: the open Render panel is taller now (it starts with Display) and reaches further down the right side.
    await dev.tap([cx - 150, cy + 250]);
    t.ok(!(await ipad.evaluate(() => window.__sculpt.present.isTurning())), 'and a touch on the view stops it');
    await dev.tap(await centre('.bz-ws__step[data-workspace="sculpt"]'));
    await ipad.waitForTimeout(100);
    const back = await uiOnce(ipad, (u) => !u.presenting && u.shown.toolbar);
    t.ok(!back.presenting && back.shown.toolbar && back.path === 'Armature > Sculpt* > Paint > Present', 'the path\'s Sculpt step leaves Present, the toolbar back');

    // The gallery on the iPad: the In progress card's picture, 4:5 too.
    // Some work to come back to, so the gallery has an In progress card.
    await ipad.evaluate(async () => {
      window.__sculpt.session.addPrimitive('cube');
      window.__sculpt.persist.markDirty();
      await window.__sculpt.persist.flush();
    });
    await ipad.click('.bz-menuname:text-is("File")');
    await ipad.click('.file-menu--file .file-menu__item:has-text("Close")');
    await ipad.waitForURL((u) => u.pathname === '/' && !u.search.includes('sculpt'), { timeout: 30_000 }).catch(() => {});
    const found = await ipad.waitForSelector('#landing-grid .card__thumb .card__img', { timeout: 30_000 }).then(() => true).catch(() => false);
    if (!found) {
      const grid = await ipad.evaluate(() => `${location.href}: ${[...document.querySelectorAll('#landing-grid > *')].map((c) => c.className).join(' | ')}`);
      t.ok(false, `the gallery shows the In progress card (${grid})`);
    }
    await ipad.waitForTimeout(500);
    const cards = await cardShapes(ipad);
    const progress = cards.find((c) => c.img);
    t.ok(cards.length > 0 && cards.every((c) => Math.abs(c.ratio - 0.8) < 0.01), `on the iPad every gallery card's picture frame is 4:5 (${cards.map((c) => c.ratio.toFixed(3)).join(', ')})`);
    t.ok(!!progress && progress.img.w === 800 && progress.img.h === 1000, `and the In progress card's snapshot is the 800x1000 portrait (${show(progress?.img)})`);
    t.ok(!errors.length, `no page errors on the iPad${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } finally {
    await ctx.close();
  }
}

