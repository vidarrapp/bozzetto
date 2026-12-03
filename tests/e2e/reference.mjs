// References (src/reference/): the Reference tab, the board of pictures, the Beside window and
// the picture Over the view, and where the pictures are kept.
//
// refBoard: the tab stands after Tool and before Render, the View and Edit menus name it, a
//   picture is added from the picker (no capture attribute), by paste (only while the panel is
//   open) and by drop, newest first; the row menu has its five actions; Delete asks first.
// refImport: a picture is scaled to 2048 on its long side, written as JPEG (PNG only with
//   transparency), and the metadata is gone: a JPEG carrying an EXIF GPS block comes out without it.
// refShow: the Beside picture has no title bar, drags by itself (finger, mouse, Pencil), zooms, resizes by its corner and toggles from the tile and View; Over the view: Behind (the
//   backdrop) or a blend mode over the view (Multiply changes the pixels) at an opacity; Mirror and Greyscale change what is drawn
//   in each; the View switch takes the over-the-view picture off.
// refInput: a pen stroke through a picture in any front mode still sculpts and the picture never takes the
//   pointer; the beside window takes input only on itself; Tab hides the Beside window and keeps
//   the over-the-view picture.
// refKeep: pictures come back after a reload when keeping on the device is on, and are gone
//   when it is off; New sculpt starts with none; a library project's are found again by its id.
// refFile: Save file carries them with Include references on and not with it off; opening a
//   file brings its own pictures, and one without them an empty board.
// refNoUpload: Save to library sends the scene alone (the network is watched: no reference
//   bytes, no references block), and a thumbnail has no backdrop in it.
// refRotate: a picture turns (knob, twist, Rotate 90, drawn turned); see it below.
// refBlend, refBlendEdges: the pictures are drawn in the viewer's own frame; see each below.
// refPhone: at 390 wide the page loads and a picture can be put in the view without errors.
// Each gets (page, base, t).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openArmature, openSculpt } from './lib.mjs';

const SHOTS = process.env.E2E_SHOTS ?? '';
const shot = async (page, name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
};

async function openForInput(page, base) {
  await openSculpt(page, base, '&q=low');
  await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 30_000 });
}

/** A PNG as bytes: red on the left, blue on the right, a white bar in the middle (or transparent on the left). */
const png = async (page, w, h, { transparent = false, left = '#d02020', right = '#2040d0' } = {}) =>
  Buffer.from(
    await page.evaluate(
      ([w, h, tr, l, r]) => {
        const c = document.createElement('canvas');
        c.width = w;
        c.height = h;
        const x = c.getContext('2d');
        if (!tr) {
          x.fillStyle = l;
          x.fillRect(0, 0, w / 2, h);
        }
        x.fillStyle = r;
        x.fillRect(w / 2, 0, w / 2, h);
        x.fillStyle = '#fff';
        x.fillRect(w / 2 - 20, h / 2 - 60, 40, 120);
        return c.toDataURL('image/png').split(',')[1];
      },
      [w, h, transparent, left, right],
    ),
    'base64',
  );

/** A JPEG with an EXIF APP1 block that holds a GPS IFD and a recognisable description. */
async function exifJpeg(page) {
  const jpeg = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 320;
      c.height = 240;
      const x = c.getContext('2d');
      x.fillStyle = '#e0b030';
      x.fillRect(0, 0, 320, 240);
      x.fillStyle = '#204080';
      x.fillRect(160, 0, 160, 240);
      return c.toDataURL('image/jpeg', 0.9).split(',')[1];
    }),
    'base64',
  );
  const marker = Buffer.from('SECRET-PLACE-59.3293N-18.0686E\0');
  // TIFF, little endian: IFD0 with ImageDescription (0x010E) and a GPS IFD pointer (0x8825); the GPS IFD has latitude ref.
  const ifd0Entries = 2;
  const ifd0Len = 2 + ifd0Entries * 12 + 4;
  const descOff = 8 + ifd0Len;
  const gpsOff = descOff + marker.length + (marker.length % 2);
  const tiff = Buffer.alloc(gpsOff + 2 + 12 + 4);
  tiff.write('II', 0);
  tiff.writeUInt16LE(42, 2);
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(ifd0Entries, 8);
  let o = 10;
  tiff.writeUInt16LE(0x010e, o);
  tiff.writeUInt16LE(2, o + 2);
  tiff.writeUInt32LE(marker.length, o + 4);
  tiff.writeUInt32LE(descOff, o + 8);
  o += 12;
  tiff.writeUInt16LE(0x8825, o);
  tiff.writeUInt16LE(4, o + 2);
  tiff.writeUInt32LE(1, o + 4);
  tiff.writeUInt32LE(gpsOff, o + 8);
  o += 12;
  tiff.writeUInt32LE(0, o);
  marker.copy(tiff, descOff);
  tiff.writeUInt16LE(1, gpsOff);
  tiff.writeUInt16LE(0x0001, gpsOff + 2); // GPSLatitudeRef
  tiff.writeUInt16LE(2, gpsOff + 4);
  tiff.writeUInt32LE(2, gpsOff + 6);
  tiff.write('N\0', gpsOff + 10);
  const exif = Buffer.concat([Buffer.from('Exif\0\0'), tiff]);
  const app1 = Buffer.alloc(4);
  app1.writeUInt16BE(0xffe1, 0);
  app1.writeUInt16BE(exif.length + 2, 2);
  return { bytes: Buffer.concat([jpeg.subarray(0, 2), app1, exif, jpeg.subarray(2)]), marker: marker.toString('latin1').replace(/\0/g, '') };
}

const addFiles = async (page, files) => {
  const before = await count(page);
  await page.setInputFiles('.ref-file', files);
  await page.waitForFunction((n) => window.__sculpt.reference.board.list().length >= n, before + files.length, { timeout: 15_000 });
  await page.waitForTimeout(150);
};

const count = (page) => page.evaluate(() => window.__sculpt.reference.board.list().length);
const names = (page) => page.evaluate(() => window.__sculpt.reference.board.list().map((i) => i.name));
const board = (page) =>
  page.evaluate(() =>
    window.__sculpt.reference.board.list().map((i) => ({ name: i.name, w: i.width, h: i.height, type: i.blob.type, mirror: i.mirror, grey: i.grey })),
  );

async function openPanel(page, open = true) {
  const now = await page.evaluate(() => !document.querySelector('.panel--reference').classList.contains('panel--collapsed'));
  if (now !== open) await page.evaluate(() => document.querySelector('.panel--reference .panel__handle').click());
  await page.waitForTimeout(120);
}

/** Press one of the icons under the nth card's thumbnail (1 is the first, the newest): view, match, flip, grey, delete. */
async function cardAction(page, n, id) {
  await page.locator(`.ref-card:nth-child(${n}) .ref-act--${id}`).click({ force: true }); // Match view is greyed (aria-disabled) until a picture was locked, and a press then does nothing
  await page.waitForTimeout(250);
}

const meshSum = (page) =>
  page.evaluate(() => {
    let sum = 0;
    for (const m of window.__sculpt.session.getMeshes()) for (const v of m.getVertices()) sum += v;
    return sum;
  });

/** Where the middle of the active object is on the page, in CSS px. */
const meshCentre = (page) =>
  page.evaluate(() => {
    const { session, viewer } = window.__sculpt;
    const b = session.getMesh().computeWorldBound();
    const [px, py] = session.getCamera().project([(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2]);
    const r = viewer.captureCanvas.getBoundingClientRect();
    const pr = session.getPixelRatio();
    return [r.left + px / pr, r.top + py / pr];
  });

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const isRed = ([r, g, b]) => r > 150 && g < 90 && b < 90;
const isBlue = ([r, g, b]) => b > 150 && r < 100 && g < 130;
const isGrey = ([r, g, b]) => Math.abs(r - g) < 10 && Math.abs(g - b) < 10;

/** The colour the viewer draws at a page point (the backdrop shows through where no model is). */
const sample = (page, x, y) => page.evaluate(([x, y]) => window.__sculpt.viewer.samplePixel(x, y), [x, y]).then(rgb);

const visible = (page, sel) =>
  page.evaluate((s) => {
    const e = document.querySelector(s);
    return !!e && !e.hidden && e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden';
  }, sel);

/** The names of the pictures in the view, lowest first. */
const inViewNames = (page) => page.evaluate(() => window.__sculpt.reference.board.inView().map((i) => i.name).join(','));

/** A pixel of the first picture in the view, read from the viewer's own frame, at a fraction of its width and height. */
const picPixel = (page, fx, fy) =>
  page
    .evaluate(
      ([fx, fy]) => {
        const p = window.__sculpt.reference.view.picturesInView()[0];
        return p ? window.__sculpt.viewer.samplePixel(p.left + p.width * fx, p.top + p.height * fy) : null;
      },
      [fx, fy],
    )
    .then((h) => (h ? rgb(h) : null));

/** How many pictures the viewer draws over the model now (no page element is one). */
const drawnOver = (page) => page.evaluate(() => window.__sculpt.reference.view.describe().pictures.filter((p) => p.drawn === 'over').length);

/** Drag the nth tile to a page point, as a mouse, the Pencil, or a finger that holds first. */
async function dragTile(page, n, to, kind = 'mouse') {
  await openPanel(page);
  const from = await page.evaluate((n) => {
    const r = document.querySelector(`.ref-card:nth-child(${n}) .ref-card__thumb`).getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }, n);
  const lerp = (i, steps) => [from[0] + ((to[0] - from[0]) * i) / steps, from[1] + ((to[1] - from[1]) * i) / steps];
  if (kind === 'mouse') {
    await page.mouse.move(from[0], from[1]);
    await page.mouse.down();
    for (let i = 1; i <= 10; i++) await page.mouse.move(...lerp(i, 10));
    await page.mouse.up();
  } else if (kind === 'pen') {
    const cdp = await page.context().newCDPSession(page);
    const pen = (type, x, y, buttons) =>
      cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.6 });
    await pen('mouseMoved', from[0], from[1], 0);
    await pen('mousePressed', from[0], from[1], 1);
    for (let i = 1; i <= 10; i++) await pen('mouseMoved', ...lerp(i, 10), 1);
    await pen('mouseReleased', to[0], to[1], 0);
  } else {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
    await touch('touchStart', [{ x: from[0], y: from[1], id: 1 }]);
    if (kind === 'touch-hold') await page.waitForTimeout(450);
    for (let i = 1; i <= 10; i++) {
      const [x, y] = lerp(i, 10);
      await touch('touchMove', [{ x, y, id: 1 }]);
    }
    await touch('touchEnd', []);
  }
  await page.waitForTimeout(400);
}

/** Press one of the buttons in the first picture's row while arranging. */
const frameButton = (page, action) => frameButtonOf(page, null, action);
async function frameButtonOf(page, name, action) {
  await page.evaluate(
    ([name, action]) => {
      const { board } = window.__sculpt.reference;
      const item = name ? board.list().find((i) => i.name === name) : board.inView()[0];
      document.querySelector(`.ref-frame[data-id="${item.id}"] .ref-frame__btn--${action}`).click();
    },
    [name, action],
  );
  await page.waitForTimeout(350);
}

/** Choose the blend on a picture's card in the Reference panel (the first picture in the view, or the named one), whether or not the panel is open. */
const setLookBlend = async (page, id, name = null) => {
  const fid = await page.evaluate((name) => {
    const { board } = window.__sculpt.reference;
    return (name ? board.list().find((i) => i.name === name) : board.inView()[0]).id;
  }, name);
  await page.evaluate(
    ([fid, id]) => {
      const sel = document.querySelector(`.ref-card[data-id="${fid}"] .ref-card__blend`);
      sel.value = id;
      sel.dispatchEvent(new Event('change', { bubbles: true }));
    },
    [fid, id],
  );
  await page.waitForTimeout(450);
};

const arrangingNow = (page) => page.evaluate(() => window.__sculpt.reference.view.describe().arranging);
async function lock(page) {
  if (await arrangingNow(page)) await page.click('.ref-arrangebtn');
  await page.waitForTimeout(350);
}
async function unlock(page) {
  if (!(await arrangingNow(page))) await page.click('.ref-arrangebtn');
  await page.waitForTimeout(350);
}

/** What the page shows at a point, from a real screenshot (the canvas and the pictures as composed). */
async function shotPixel(page, x, y) {
  const buf = await page.screenshot({ clip: { x: Math.round(x), y: Math.round(y), width: 1, height: 1 } });
  return page.evaluate(async (b64) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
  }, buf.toString('base64'));
}

async function pickView(page, label) {
  if (!(await page.evaluate(() => !!document.querySelector('.bz-menuname.is-open')))) {
    await page.evaluate(() => [...document.querySelectorAll('.bz-menuname')].find((b) => b.textContent === 'View')?.click());
    await page.waitForFunction(() => document.querySelector('.bz-menuname.is-open'), null, { timeout: 5000 });
  }
  await page.evaluate((l) => [...document.querySelectorAll('.file-menu--view .file-menu__item')].find((b) => (b.querySelector('.file-menu__label')?.textContent ?? '') === l)?.click(), label);
  await page.waitForTimeout(250);
}
const viewChecked = (page, label) =>
  page.evaluate((l) => [...document.querySelectorAll('.file-menu--view .file-menu__item')].find((b) => (b.querySelector('.file-menu__label')?.textContent ?? '') === l)?.getAttribute('aria-checked'), label);

export const suites = {
  async refBoard(page, base, t) {
    await openForInput(page, base);

    // The tab: after Tool and Material, the last on the right.
    const tabs = await page.evaluate(() => {
      const x = (cls) => document.querySelector(`.panel--${cls} > .panel__handle`)?.getBoundingClientRect().left ?? null;
      return { tool: x('sculpt'), material: x('material'), ref: x('reference') };
    });
    t.ok(tabs.ref !== null && tabs.tool < tabs.material && tabs.material < tabs.ref, `the Reference tab stands after Tool and Material (${JSON.stringify(tabs)})`);
    t.eq(await page.evaluate(() => document.querySelector('.panel--reference .panel__handle').textContent.trim()), 'Reference', 'the tab says Reference');

    // The View menu has the panel and the switch; the Edit menu has Paste picture.
    const menus = await page.evaluate(() => ({
      view: window.__sculpt.viewMenu.pop.textContent,
      edit: window.__sculpt.editMenu.pop.textContent,
    }));
    t.ok(menus.view.includes('Reference panel'), 'the View menu has "Reference panel"');
    t.ok(menus.view.includes('Arrange references') && menus.view.includes('References'), 'the View menu has "References" and "Arrange references"');
    t.ok(menus.edit.includes('Paste picture'), 'the Edit menu has "Paste picture"');

    // The panel opens from the View menu's command.
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('bozzetto:panel-set', { detail: { id: 'reference', open: true } })));
    await page.waitForTimeout(150);
    t.ok(await visible(page, '.panel--reference'), 'the View menu command opens the panel');
    t.ok(await visible(page, '.ref-empty'), 'an empty board says how to add a picture');

    // The picker: a file input for pictures that leaves the choice (Photo Library, Take Photo, Choose File) to the system.
    const input = await page.evaluate(() => {
      const i = document.querySelector('.ref-file');
      return { accept: i.accept, capture: i.hasAttribute('capture'), type: i.type, multiple: i.multiple };
    });
    t.ok(input.type === 'file' && input.accept === 'image/*' && !input.capture, `Add picture… is a file input accepting image/* with no capture attribute (${JSON.stringify(input)})`);
    t.eq(await page.evaluate(() => document.querySelector('.ref-add').textContent), 'Add picture…', 'the button says Add picture…');

    await addFiles(page, [{ name: 'first.png', mimeType: 'image/png', buffer: await png(page, 400, 300) }]);
    await addFiles(page, [{ name: 'second.png', mimeType: 'image/png', buffer: await png(page, 300, 400) }]);
    t.eq((await names(page)).join(','), 'second,first', 'the board lists the newest first');
    const cards = await page.evaluate(() => [...document.querySelectorAll('.ref-card .ref-card__name')].map((e) => e.textContent));
    t.eq(cards.join(','), 'second,first', 'and so does the grid');
    await shot(page, 'board-two');

    // Paste: while the panel is open, a picture on the clipboard is added; with it closed, not.
    const paste = async (name, expectAdded = false) => {
      const before = await count(page);
      const bytes = [...(await png(page, 200, 200, { left: '#20c040' }))];
      await page.evaluate(
        ([bytes, name]) => {
          const dt = new DataTransfer();
          dt.items.add(new File([new Uint8Array(bytes)], name, { type: 'image/png' }));
          document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
        },
        [bytes, name],
      );
      // Adding scales and re-encodes the picture, which takes a while in a slow browser: wait for the
      // board to grow when it should, and a fixed moment when it should not.
      if (expectAdded) await page.waitForFunction((n) => window.__sculpt.reference.board.list().length > n, before, { timeout: 15000 }).catch(() => {});
      else await page.waitForTimeout(2500);
    };
    await paste('pasted.png', true);
    t.eq(await count(page), 3, 'a paste with the panel open adds the picture');
    t.eq((await names(page))[0], 'pasted', 'and it is first');
    await openPanel(page, false);
    await paste('ignored.png');
    t.eq(await count(page), 3, 'a paste with the panel closed is left alone');

    // Drop: onto the view, the picture is added to the board and placed where it fell.
    await openPanel(page);
    {
      const bytes = [...(await png(page, 160, 90, { left: '#c0c020' }))];
      await page.evaluate((bytes) => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(bytes)], 'dropped.png', { type: 'image/png' }));
        const target = window.__sculpt.viewer.captureCanvas;
        const init = { dataTransfer: dt, bubbles: true, cancelable: true, clientX: 420, clientY: 330 };
        target.dispatchEvent(new DragEvent('dragover', init));
        target.dispatchEvent(new DragEvent('drop', init));
      }, bytes);
      await page.waitForFunction(() => window.__sculpt.reference.board.list().length === 4, null, { timeout: 10_000 });
      await page.waitForTimeout(500);
      t.eq((await names(page))[0], 'dropped', 'a picture dropped on the view is added to the board');
      t.eq(await inViewNames(page), 'dropped', 'and placed in the view');
      const at = await page.evaluate(() => {
        const f = document.querySelector('.ref-frame').getBoundingClientRect();
        return [f.left + f.width / 2, f.top + f.height / 2];
      });
      t.ok(Math.abs(at[0] - 420) < 4 && Math.abs(at[1] - 330) < 4, `where it was dropped (${at.map(Math.round)})`);
      t.ok(await page.evaluate(() => window.__sculpt.reference.view.describe().arranging), 'with Arrange on');
      // Dropped on the panel: a tile only.
      await page.evaluate((bytes) => {
        const dt = new DataTransfer();
        dt.items.add(new File([new Uint8Array(bytes)], 'ontile.png', { type: 'image/png' }));
        const r = document.querySelector('.panel--reference').getBoundingClientRect();
        const target = document.querySelector('.panel--reference');
        const init = { dataTransfer: dt, bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 200 };
        target.dispatchEvent(new DragEvent('dragover', init));
        target.dispatchEvent(new DragEvent('drop', init));
      }, bytes);
      await page.waitForFunction(() => window.__sculpt.reference.board.list().length === 5, null, { timeout: 10_000 });
      t.eq(await inViewNames(page), 'dropped', 'a picture dropped on the panel is a tile on the board, not in the view');
      await page.evaluate(() => window.__sculpt.reference.board.remove(window.__sculpt.reference.board.list()[0].id));
      await page.waitForTimeout(150);
    }

    // The row of icons under the thumbnail (no menu): In view, Match view, Flip, Greyscale, Delete.
    t.eq(await page.evaluate(() => document.querySelectorAll('.ref-card .row-more').length), 0, 'a card has no More menu');
    const acts = await page.evaluate(() =>
      [...document.querySelectorAll('.ref-card:nth-child(1) .ref-act')].map((b) => ({
        name: b.getAttribute('aria-label'),
        title: b.title,
        w: b.getBoundingClientRect().width,
        h: b.getBoundingClientRect().height,
        icon: !!b.querySelector('.fi'),
        tip: b.querySelector('.bz-tip')?.textContent ?? '',
        pressed: b.getAttribute('aria-pressed'),
        disabled: b.getAttribute('aria-disabled'),
      })),
    );
    t.eq(acts.map((b) => b.name).join(','), 'In view,Match view,Flip,Greyscale,Delete', 'each card has the icons In view, Match view, Flip, Greyscale and Delete');
    t.ok(acts.every((b) => b.w >= 44 && b.h >= 44 && b.icon && b.tip && b.title.startsWith(b.name)), `each is an icon of at least 44px with its name (${JSON.stringify(acts.map((b) => [b.w, b.h]))})`);
    t.ok(acts[0].pressed === 'true' && acts[2].pressed === 'false' && acts[3].pressed === 'false', 'In view is on for a picture in the view; Flip and Greyscale are off');
    t.ok(acts[1].disabled === 'true' && acts[1].tip.includes('Lock the picture first'.toLowerCase()), `Match view is greyed, with the reason as its tip (${acts[1].tip})`);
    t.eq(
      await page.evaluate(() => document.querySelector('.ref-card:nth-child(1) .ref-card__meta').textContent),
      await page.evaluate(() => `${window.__sculpt.reference.board.list()[0].width} × ${window.__sculpt.reference.board.list()[0].height}`),
      'the card keeps its size line and no line of flags');

    // Delete asks first; Cancel keeps it, Delete removes it.
    await cardAction(page, 1, 'delete');
    t.ok(await visible(page, '.bz-ask'), 'Delete asks first');
    t.ok(await page.evaluate(() => document.querySelector('.bz-ask-yes').classList.contains('btn--danger')), 'and its button is the red one');
    await page.click('.bz-ask-cancel');
    t.eq(await count(page), 4, 'Cancel keeps the picture');
    await cardAction(page, 1, 'delete');
    await page.click('.bz-ask-yes');
    await page.waitForTimeout(200);
    t.eq(await count(page), 3, 'Delete removes it');
    await shot(page, 'board-after-delete');

    // Armature has the same tab, after its own.
    await openArmature(page, base);
    const arm = await page.evaluate(() => ({
      has: !!document.querySelector('.panel--reference'),
      view: window.__armature.viewMenu?.pop?.textContent ?? '',
    }));
    t.ok(arm.has, 'Armature has the Reference tab too');
  },

  async refImport(page, base, t) {
    await openForInput(page, base);
    await openPanel(page);
    // A large picture is scaled to 2048 on its long side and written as JPEG.
    await addFiles(page, [{ name: 'big.png', mimeType: 'image/png', buffer: await png(page, 3000, 1500) }]);
    let b = await board(page);
    t.ok(b[0].w === 2048 && b[0].h === 1024 && b[0].type === 'image/jpeg', `3000x1500 comes in as 2048x1024 JPEG (${JSON.stringify(b[0])})`);
    // A small one keeps its size.
    await addFiles(page, [{ name: 'small.png', mimeType: 'image/png', buffer: await png(page, 200, 100) }]);
    b = await board(page);
    t.ok(b[0].w === 200 && b[0].h === 100 && b[0].type === 'image/jpeg', `an opaque PNG becomes a JPEG at its own size (${JSON.stringify(b[0])})`);
    // Transparency keeps PNG.
    await addFiles(page, [{ name: 'clear.png', mimeType: 'image/png', buffer: await png(page, 200, 100, { transparent: true }) }]);
    b = await board(page);
    t.eq(b[0].type, 'image/png', 'a picture with transparency stays a PNG');
    const heads = await page.evaluate(async () =>
      Promise.all(window.__sculpt.reference.board.list().map(async (i) => [...new Uint8Array(await i.blob.slice(0, 4).arrayBuffer())])),
    );
    t.ok(heads[0][0] === 0x89 && heads[0][1] === 0x50 && heads[1][0] === 0xff && heads[1][1] === 0xd8, 'the stored bytes are a PNG and a JPEG');

    // EXIF is gone: a JPEG with a GPS block and a description goes in, none of it comes out.
    const { bytes, marker } = await exifJpeg(page);
    t.ok(bytes.includes(Buffer.from('Exif')) && bytes.includes(Buffer.from(marker)), 'the test file does carry an EXIF block and its text');
    await addFiles(page, [{ name: 'photo.jpg', mimeType: 'image/jpeg', buffer: bytes }]);
    const out = await page.evaluate(async () => {
      const item = window.__sculpt.reference.board.list()[0];
      return { type: item.blob.type, bytes: [...new Uint8Array(await item.blob.arrayBuffer())] };
    });
    const stored = Buffer.from(out.bytes);
    t.eq(out.type, 'image/jpeg', 'the photo is stored as a JPEG');
    t.ok(!stored.includes(Buffer.from('Exif')), 'no EXIF block is left in the stored picture');
    t.ok(!stored.includes(Buffer.from(marker)) && !stored.includes(Buffer.from('SECRET-PLACE')), 'nor the description or the place in it');
    let app1 = false;
    for (let i = 2; i + 3 < stored.length && stored[i] === 0xff; ) {
      const m = stored[i + 1];
      if (m === 0xe1) app1 = true;
      if (m === 0xda) break;
      i += 2 + stored.readUInt16BE(i + 2);
    }
    t.ok(!app1, 'and no APP1 segment');

    // Not a picture: said, and nothing added.
    const before = await count(page);
    await page.setInputFiles('.ref-file', [{ name: 'notes.png', mimeType: 'image/png', buffer: Buffer.from('this is not a picture') }]);
    await page.waitForTimeout(800);
    t.eq(await count(page), before, 'a file that is not a picture adds nothing');
    t.ok(await page.evaluate(() => !!document.querySelector('.sculpt-toast')), 'and says so');
  },

  async refShow(page, base, t) {
    await page.setViewportSize({ width: 1180, height: 820 });
    await openForInput(page, base);
    await openPanel(page);
    await addFiles(page, [{ name: 'first.png', mimeType: 'image/png', buffer: await png(page, 400, 300) }]);
    await addFiles(page, [{ name: 'second.png', mimeType: 'image/png', buffer: await png(page, 300, 400) }]);
    t.eq(await inViewNames(page), '', 'nothing is in the view until a picture is put there');
    t.ok(!(await visible(page, '.ref-frame')), 'no frames, no outline');
    t.ok(!(await visible(page, '.ref-arrangebtn')), 'and the Arrange button is not on the edge');
    t.ok(await page.evaluate(() => document.querySelector('.ref-arrange').disabled), 'the panel’s Arrange button waits for a picture in the view');

    // A tap on a tile only selects: it does not put the picture in the view.
    await page.locator('.ref-card:nth-child(2) .ref-card__thumb').click();
    await page.waitForTimeout(200);
    t.eq(await inViewNames(page), '', 'a tap on a tile does not put it in the view');

    // Drag a tile (first.png, the second tile) into the view with the mouse.
    await dragTile(page, 2, [480, 300], 'mouse');
    t.eq(await inViewNames(page), 'first', 'dragging a tile into the view puts the picture there');
    t.ok(await page.evaluate(() => window.__sculpt.reference.view.describe().arranging), 'and Arrange turns on');
    const place = await page.evaluate(() => {
      const id = window.__sculpt.reference.board.inView()[0].id;
      const f = document.querySelector(`.ref-frame[data-id="${id}"]`).getBoundingClientRect();
      return { cx: f.left + f.width / 2, cy: f.top + f.height / 2, w: f.width };
    });
    t.ok(Math.abs(place.cx - 480) < 3 && Math.abs(place.cy - 300) < 3, `the picture is placed where it was let go (${Math.round(place.cx)},${Math.round(place.cy)})`);
    t.ok(place.w > 150 && place.w < 500, `at a sensible default size (${Math.round(place.w)}px wide)`);
    await page.waitForTimeout(300);
    t.ok(isRed(await picPixel(page, 0.2, 0.2)) && isBlue(await picPixel(page, 0.8, 0.2)), 'the picture is drawn (red left, blue right)');

    // The selected tile is the grey fill, not an orange outline.
    const grey = await page.evaluate(() => {
      const c = document.querySelector('.ref-card:nth-child(2)');
      const cs = getComputedStyle(c);
      const row = document.createElement('div');
      row.style.background = 'var(--bz-hover)';
      document.body.appendChild(row);
      const hover = getComputedStyle(row).backgroundColor;
      row.remove();
      const off = getComputedStyle(document.querySelector('.ref-card:nth-child(1)')).backgroundColor;
      return { on: c.classList.contains('ref-card--on'), bg: cs.backgroundColor, hover, off, outline: cs.outlineStyle, pressed: c.querySelector('.ref-card__thumb').getAttribute('aria-pressed') };
    });
    t.ok(grey.on && grey.bg === grey.hover && grey.off !== grey.hover && grey.pressed === 'true', `the tile in the view has the grey selected fill (${JSON.stringify(grey)})`);
    t.eq(grey.outline, 'none', 'and no orange outline');

    // Arranging: an outline, corner marks and a row of six 44px buttons, named, and a round knob that turns the picture.
    const arr = await page.evaluate(() => {
      const f = document.querySelector('.ref-frame');
      const btns = [...f.querySelectorAll('.ref-frame__btn')].map((b) => ({ name: b.getAttribute('aria-label'), title: b.title, w: b.getBoundingClientRect().width, h: b.getBoundingClientRect().height, icon: !!b.querySelector('.fi') }));
      const cs = getComputedStyle(f);
      return { corners: f.querySelectorAll('.ref-frame__corner').length, border: cs.borderTopWidth, btns };
    });
    t.eq(arr.btns.map((b) => b.name).join(','), 'Lock,Fit,Flip,Rotate 90°,Greyscale,Remove from view', 'the row has Lock, Fit, Flip, Rotate 90°, Greyscale and Remove from view');
    t.ok(arr.btns.every((b) => b.w >= 44 && b.h >= 44 && b.icon && b.title === b.name), 'each is an icon, 44px, with its name');
    t.ok(arr.corners === 4 && arr.border === '1px', 'a thin outline and four corner marks');
    await shot(page, 'arranging');

    // The edge button: shown now, orange while arranging, toggles.
    const edge = () =>
      page.evaluate(() => {
        const b = document.querySelector('.ref-arrangebtn');
        const probe = document.createElement('i');
        probe.style.color = 'var(--bz-orange)';
        document.body.appendChild(probe);
        const orange = getComputedStyle(probe).color;
        probe.remove();
        const bg = getComputedStyle(b).backgroundColor;
        return { shown: !!b && b.getClientRects().length > 0, pressed: b?.getAttribute('aria-pressed'), orange: getComputedStyle(b).color === orange, noSquare: bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent', inColumn: !!b.closest('.bz-edge') };
      });
    let e = await edge();
    t.ok(e.shown && e.inColumn && e.pressed === 'true' && e.orange && e.noSquare, `the edge button is there, orange with no square, while arranging (${JSON.stringify(e)})`);

    // Drag by the mouse and by the Pencil; wheel and corner scale.
    const frame = () => page.evaluate(() => document.querySelector('.ref-frame').getBoundingClientRect().toJSON());
    const f0 = await frame();
    await page.mouse.move(f0.left + f0.width / 2, f0.top + f0.height / 2);
    await page.mouse.down();
    await page.mouse.move(f0.left + f0.width / 2 + 120, f0.top + f0.height / 2 + 80, { steps: 8 });
    await page.mouse.up();
    const f1 = await frame();
    t.ok(Math.abs(f1.left - f0.left - 120) < 3 && Math.abs(f1.top - f0.top - 80) < 3, 'dragging the picture with the mouse moves it');
    const cdp = await page.context().newCDPSession(page);
    const pen = (type, x, y, buttons) =>
      cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.6 });
    const px = f1.left + f1.width / 2;
    const py = f1.top + f1.height / 2;
    await pen('mouseMoved', px, py, 0);
    await pen('mousePressed', px, py, 1);
    for (let i = 1; i <= 6; i++) await pen('mouseMoved', px - i * 10, py + i * 5, 1);
    await pen('mouseReleased', px - 60, py + 30, 0);
    const f2 = await frame();
    t.ok(Math.abs(f2.left - f1.left + 60) < 3 && Math.abs(f2.top - f1.top - 30) < 3, 'the Pencil on the picture moves it too');
    await page.mouse.move(f2.left + f2.width / 2, f2.top + f2.height / 2);
    await page.mouse.wheel(0, -300);
    await page.waitForTimeout(100);
    const f3 = await frame();
    t.ok(f3.width > f2.width * 1.2, `the wheel scales it (${Math.round(f2.width)} to ${Math.round(f3.width)})`);
    // The south east corner: the north west corner stays.
    await page.mouse.move(f3.right - 2, f3.bottom - 2);
    await page.mouse.down();
    await page.mouse.move(f3.right - 2 - 60, f3.bottom - 2, { steps: 5 });
    await page.mouse.up();
    const f4 = await frame();
    t.ok(f4.width < f3.width - 40 && Math.abs(f4.left - f3.left) < 2 && Math.abs(f4.top - f3.top) < 2, `dragging a corner resizes it, the opposite corner staying (${Math.round(f3.width)} to ${Math.round(f4.width)})`);
    // The north west corner moves the other way: the south east corner stays.
    await page.mouse.move(f4.left + 1, f4.top + 1);
    await page.mouse.down();
    await page.mouse.move(f4.left + 1 + 30, f4.top + 1 + 30, { steps: 5 });
    await page.mouse.up();
    const f5 = await frame();
    t.ok(f5.width < f4.width - 10 && Math.abs(f5.right - f4.right) < 2 && Math.abs(f5.bottom - f4.bottom) < 2, 'and the north west corner works the same');

    // Fit: the picture fills the view, its aspect kept.
    await frameButton(page, 'fit');
    const fit = await page.evaluate(() => {
      const v = window.__sculpt.viewer.captureCanvas.getBoundingClientRect();
      const f = document.querySelector('.ref-frame').getBoundingClientRect();
      return { fw: f.width, fh: f.height, vw: v.width, vh: v.height, cx: f.left + f.width / 2 - (v.left + v.width / 2), cy: f.top + f.height / 2 - (v.top + v.height / 2) };
    });
    t.ok((Math.abs(fit.fh - fit.vh) < 2 || Math.abs(fit.fw - fit.vw) < 2) && fit.fw <= fit.vw + 1 && fit.fh <= fit.vh + 1 && Math.abs(fit.cx) < 2 && Math.abs(fit.cy) < 2, `Fit fills the view, centred (${JSON.stringify(fit)})`);
    t.near(fit.fw / fit.fh, 4 / 3, 0.02, 'and keeps the aspect');

    // Flip mirrors.
    await frameButton(page, 'flip');
    await page.waitForTimeout(300);
    t.ok(isBlue(await picPixel(page, 0.2, 0.2)) && isRed(await picPixel(page, 0.8, 0.2)), 'Flip swaps left and right');

    // One row of tools over the picture: the icons, then Opacity to their right. No row under it, and no blend select in the view.
    const row = await page.evaluate(() => {
      const bar = document.querySelector('.ref-frame__bar').getBoundingClientRect();
      const last = document.querySelector('.ref-frame__btn--remove').getBoundingClientRect();
      const op = document.querySelector('.ref-frame__bar .ref-frame__opacity')?.getBoundingClientRect();
      return {
        under: !!document.querySelector('.ref-frame__under'),
        blend: !!document.querySelector('.ref-frame select'),
        look: !!document.querySelector('.ref-look'),
        slider: !!document.querySelector('.ref-frame__bar .ref-frame__opacity input[type=range]'),
        right: !!op && op.left >= last.right - 1,
        inRow: !!op && op.top >= bar.top - 1 && op.bottom <= bar.bottom + 1,
      };
    });
    t.ok(row.slider && row.right && row.inRow, `Opacity is in the row of icons, to their right (${JSON.stringify(row)})`);
    t.ok(!row.under && !row.blend && !row.look, 'and there is no row under the picture, no blend select in the view and no Look pop-up');
    // The blend is chosen on the picture's card in the Reference panel: Behind the model, Normal, the modes in Photoshop's order.
    const panelWasOpen = await page.evaluate(() => !document.querySelector('.panel--reference').classList.contains('panel--collapsed'));
    await openPanel(page);
    const card = await page.evaluate(() => `.ref-card[data-id="${window.__sculpt.reference.board.inView()[0].id}"] .ref-card__blend`);
    t.ok(await visible(page, card), 'the card in the Reference panel has the blend select');
    const opts = await page.evaluate((card) => {
      const g = [[]];
      for (const o of document.querySelectorAll(`${card} option`)) {
        if (o.disabled) g.push([]);
        else g[g.length - 1].push(o.textContent);
      }
      return g.map((x) => x.join(',')).join('|');
    }, card);
    t.eq(
      opts,
      'Behind the model,Normal|Darken,Multiply,Color Burn|Lighten,Screen,Color Dodge,Linear Dodge (Add)|Overlay,Soft Light,Hard Light|Difference,Exclusion|Hue,Saturation,Color,Luminosity',
      'the blend select lists Behind the model, Normal and the CSS-matched modes in Photoshop’s order, groups between lines',
    );
    await page.selectOption(card, 'multiply');
    await page.waitForTimeout(300);
    t.eq(await page.evaluate(() => window.__sculpt.reference.board.inView()[0].blend), 'multiply', 'choosing there sets the blend on the picture');
    await shot(page, 'panel-blend');
    await openPanel(page, false);
    await shot(page, 'one-row');
    await openPanel(page, panelWasOpen);
    // Pixels: Normal against Multiply, read from a real screenshot of the view as composed. Locked first, so no outline is in it.
    await setLookBlend(page, 'normal');
    await lock(page);
    const spot = [300, 700];
    const normalPx = await shotPixel(page, ...spot);
    t.ok(isBlue(normalPx) || isRed(normalPx), `Normal at full strength shows the picture (${normalPx})`);
    await unlock(page);
    await setLookBlend(page, 'multiply');
    t.eq(await page.evaluate(() => window.__sculpt.reference.view.describe().pictures[0].blend), 'multiply', 'Multiply is the blend the view draws the picture with');
    await lock(page);
    const mulPx = await shotPixel(page, ...spot);
    t.ok(Math.abs(mulPx[0] - normalPx[0]) + Math.abs(mulPx[2] - normalPx[2]) > 60, `Multiply changes the pixels of the view compared with Normal (${normalPx} to ${mulPx})`);
    const mm = await meshCentre(page);
    await unlock(page);
    await setLookBlend(page, 'normal');
    await lock(page);
    const modelNormal = await shotPixel(page, mm[0] - 120, mm[1]);
    await unlock(page);
    await setLookBlend(page, 'screen');
    await lock(page);
    const modelScreen = await shotPixel(page, mm[0] - 120, mm[1]);
    t.ok(modelNormal.some((v, i) => Math.abs(v - modelScreen[i]) > 20), `a mode blends with the model too (${modelNormal} to ${modelScreen})`);
    await unlock(page);
    // Opacity.
    await setLookBlend(page, 'normal');
    await page.evaluate(() => {
      const s = document.querySelector('.ref-frame__opacity input[type=range]');
      s.value = '30';
      s.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(300);
    t.near(await page.evaluate(() => window.__sculpt.reference.view.describe().pictures[0].opacity), 0.3, 0.02, 'Opacity sets how strongly it shows');
    // Greyscale: a toggle in the row over the picture, orange while on.
    // The button shows its state the moment it is tapped; only the pixels wait for the picture to be drawn again.
    await page.evaluate(() => document.querySelector('.ref-frame__btn--grey').click());
    t.eq(await page.evaluate(() => document.querySelector('.ref-frame__btn--grey').getAttribute('aria-pressed')), 'true', 'the button shows Greyscale is on at once');
    let greyOk = false;
    for (let i = 0; i < 20 && !greyOk; i++) {
      greyOk = isGrey(await picPixel(page, 0.2, 0.2)) && isGrey(await picPixel(page, 0.8, 0.2));
      if (!greyOk) await page.waitForTimeout(500);
    }
    t.ok(greyOk, 'Greyscale takes the colour out');
    await page.evaluate(() => document.querySelector('.ref-frame__btn--grey').click());
    t.eq(await page.evaluate(() => document.querySelector('.ref-frame__btn--grey').getAttribute('aria-pressed')), 'false', 'and off again, at once');
    await page.waitForTimeout(350);
    // Behind: under the model, no overlay element; Opacity applies to it too.
    await setLookBlend(page, 'behind');
    const dBehind = await page.evaluate(() => window.__sculpt.reference.view.describe());
    t.ok(dBehind.behind && dBehind.pictures[0].drawn === 'behind' && (await drawnOver(page)) === 0, `Behind draws under the model, as no overlay (${JSON.stringify(dBehind)})`);
    t.near(dBehind.pictures[0].opacity, 0.3, 0.02, 'with the same opacity');
    await lock(page);
    await page.waitForTimeout(400);
    const midBehind = await sample(page, mm[0], mm[1]);
    t.ok(!isRed(midBehind) && !isBlue(midBehind), 'the model stands in front of a picture behind it');
    await unlock(page);
    await setLookBlend(page, 'normal');
    t.eq(await page.evaluate(() => window.__sculpt.reference.board.list().find((i) => i.name === 'first').blend), 'normal', 'the blend is kept with the picture');
    await shot(page, 'look-normal');

    // Remove from view: it stays on the board.
    await frameButton(page, 'remove');
    t.eq(await inViewNames(page), '', 'Remove from view takes it out of the view');
    t.eq(await count(page), 2, 'and the tile stays on the board');
    t.ok(!(await visible(page, '.ref-frame')) && !(await visible(page, '.ref-arrangebtn')), 'the frame and the edge button go');
    t.ok(!(await page.evaluate(() => document.querySelector('.ref-card:nth-child(2)').classList.contains('ref-card--on'))), 'and the tile is not grey');

    // Place in view (the row menu), for a hand that cannot drag.
    await cardAction(page, 2, 'view');
    t.eq(await inViewNames(page), 'first', 'Place in view puts it in the view');
    t.ok(await page.evaluate(() => window.__sculpt.reference.view.describe().arranging), 'and Arrange turns on');
    // Two pictures at once.
    await dragTile(page, 1, [520, 560], 'mouse');
    t.eq(await inViewNames(page), 'first,second', 'two pictures are in the view at once');
    t.eq(await page.evaluate(() => document.querySelectorAll('.ref-frame').length), 2, 'each with its own frame');

    // Lock: no outline, no icons, and the pictures pass everything through.
    await lock(page);
    t.ok(!(await visible(page, '.ref-frame')), 'Lock removes the outlines and icons');
    t.eq(await page.evaluate(() => window.__sculpt.reference.view.describe().arranging), false, 'and arranging is off');
    t.eq(await inViewNames(page), 'first,second', 'the pictures stay');
    e = await edge();
    t.ok(e.shown && e.pressed === 'false' && !e.orange, `the edge button is neutral while locked (${JSON.stringify(e)})`);
    const pass = await page.evaluate(() => {
      const p = window.__sculpt.reference.view.picturesInView()[0];
      const e = document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2);
      return { els: document.querySelectorAll('.ref-pic').length, layer: getComputedStyle(document.querySelector('.ref-layer')).pointerEvents, tag: e?.tagName, inPic: !!e?.closest('.ref-layer') };
    });
    t.ok(pass.els === 0 && pass.layer === 'none' && pass.tag === 'CANVAS' && !pass.inPic, `locked pictures are pass-through: no page element is a picture, and the element under them is the view's canvas (${JSON.stringify(pass)})`);
    await shot(page, 'locked');

    // The edge button unlocks again and the panel's button locks.
    await page.click('.ref-arrangebtn');
    t.ok(await page.evaluate(() => window.__sculpt.reference.view.describe().arranging), 'the edge button unlocks');
    t.eq(await page.evaluate(() => document.querySelector('.ref-arrange').textContent), 'Lock', 'and the panel button then says Lock');
    await page.click('.ref-arrange');
    t.eq(await page.evaluate(() => window.__sculpt.reference.view.describe().arranging), false, 'the panel button locks');
    t.eq(await page.evaluate(() => document.querySelector('.ref-arrange').textContent), 'Arrange', 'and says Arrange');

    // The View menu.
    const viewLabels = await page.evaluate(() => window.__sculpt.viewMenu.pop.textContent);
    t.ok(viewLabels.includes('References') && viewLabels.includes('Arrange references'), 'View has References and Arrange references');
    t.ok(!viewLabels.includes('Reference beside the view') && !viewLabels.includes('Reference over the view'), 'and the old beside and over items are gone');
    await pickView(page, 'Arrange references');
    t.ok(await page.evaluate(() => window.__sculpt.reference.view.describe().arranging), 'View > Arrange references unlocks');
    t.eq(await viewChecked(page, 'Arrange references'), 'true', 'with a check');
    await page.keyboard.press('Escape');
    await pickView(page, 'Arrange references');
    t.eq(await page.evaluate(() => window.__sculpt.reference.view.describe().arranging), false, 'and locks again');
    await page.keyboard.press('Escape');
    await pickView(page, 'References');
    await page.waitForTimeout(300);
    t.eq(await drawnOver(page), 0, 'View > References off hides all the pictures');
    await page.keyboard.press('Escape');
    await pickView(page, 'References');
    await page.waitForTimeout(400);
    t.ok((await drawnOver(page)) > 0, 'and on brings them back');
    await page.keyboard.press('Escape');

    // The picture and the pixel under a point: what a projection tool asks.
    const hit = await page.evaluate(() => {
      const pics = window.__sculpt.reference.view.picturesInView();
      const top = pics[pics.length - 1];
      const h = window.__sculpt.reference.view.imageAt(top.left + top.width / 2, top.top + top.height / 2);
      return { n: pics.length, name: h?.item.name, x: h?.x, y: h?.y, w: h?.item.width, h: h?.item.height };
    });
    t.ok(hit.n === 2 && hit.name === 'second' && Math.abs(hit.x - hit.w / 2) <= 1 && Math.abs(hit.y - hit.h / 2) <= 1, `imageAt names the topmost picture and the image pixel under a point (${JSON.stringify(hit)})`);

    // Match view: disabled until a picture was locked; locking keeps the camera; it brings it back.
    await page.evaluate(() => window.__sculpt.reference.board.clear());
    await page.waitForTimeout(200);
    await addFiles(page, [{ name: 'cam.png', mimeType: 'image/png', buffer: await png(page, 400, 300) }]);
    const matchOff = await page.evaluate(() => {
      const b = document.querySelector('.ref-card:nth-child(1) .ref-act--match');
      return { disabled: b.getAttribute('aria-disabled') === 'true', text: b.querySelector('.bz-tip').textContent };
    });
    await cardAction(page, 1, 'match'); // greyed: a press does nothing
    t.ok(await page.evaluate(() => !!window.__sculpt.reference.board.list()[0] && !window.__sculpt.reference.board.list()[0].camera), 'a press on the greyed Match view does nothing');
    t.ok(matchOff.disabled && matchOff.text.includes('Match view') && matchOff.text.includes('lock the picture first'), `Match view is greyed with the reason as its tip until a picture is locked (${JSON.stringify(matchOff)})`);
    await cardAction(page, 1, 'view');
    const cam0 = await page.evaluate(() => window.__sculpt.viewer.camera.position.toArray());
    await lock(page);
    t.ok(await page.evaluate(() => !!window.__sculpt.reference.board.list()[0].camera), 'locking keeps the camera with the picture');
    await page.evaluate(() => window.__sculpt.viewer.orbitAzimuth(50));
    await page.waitForTimeout(500);
    const camAway = await page.evaluate(() => window.__sculpt.viewer.camera.position.toArray());
    t.ok(camAway.some((v, i) => Math.abs(v - cam0[i]) > 0.05), 'the camera was moved away');
    await cardAction(page, 1, 'match');
    await page.waitForTimeout(500);
    const camBack = await page.evaluate(() => window.__sculpt.viewer.camera.position.toArray());
    t.ok(camBack.every((v, i) => Math.abs(v - cam0[i]) < 0.02), `Match view puts the camera back (${cam0.map((v) => v.toFixed(2))} against ${camBack.map((v) => v.toFixed(2))})`);

    // The same drag with the Pencil, and with a finger (held, and at once sideways).
    await page.evaluate(() => window.__sculpt.reference.board.clear());
    await page.waitForTimeout(200);
    await addFiles(page, [{ name: 'p1.png', mimeType: 'image/png', buffer: await png(page, 400, 300) }]);
    await dragTile(page, 1, [480, 300], 'pen');
    t.eq(await inViewNames(page), 'p1', 'the Pencil drags a tile into the view');
    await page.evaluate(() => window.__sculpt.reference.board.takeOut(window.__sculpt.reference.board.list()[0].id));
    await dragTile(page, 1, [480, 300], 'touch-hold');
    t.eq(await inViewNames(page), 'p1', 'a finger that holds a tile then drags puts it in the view');
    await page.evaluate(() => window.__sculpt.reference.board.takeOut(window.__sculpt.reference.board.list()[0].id));
    await dragTile(page, 1, [20, 300], 'touch-side').catch(() => {});
    await page.evaluate(() => window.__sculpt.reference.board.takeOut(window.__sculpt.reference.board.list()[0]?.id));
  },

  async refInput(page, base, t) {
    await page.setViewportSize({ width: 1180, height: 820 });
    await openForInput(page, base);
    await openPanel(page);
    await addFiles(page, [{ name: 'first.png', mimeType: 'image/png', buffer: await png(page, 400, 300) }]);
    await addFiles(page, [{ name: 'second.png', mimeType: 'image/png', buffer: await png(page, 300, 400) }]);
    // Both pictures in the view, one fitted over the model: a film across the whole view.
    await dragTile(page, 1, [480, 640], 'mouse');
    await dragTile(page, 2, [480, 300], 'mouse');
    await frameButtonOf(page, 'first', 'fit');
    await setLookBlend(page, 'normal', 'first');
    await openPanel(page, false);
    t.eq(await inViewNames(page), 'second,first', 'two pictures are in the view');
    t.ok(await page.evaluate(() => window.__sculpt.reference.view.describe().arranging), 'and Arrange is on');

    // Arranging: the model outside the pictures is worked as always.
    const [cx, cy] = await meshCentre(page);
    const cdp = await page.context().newCDPSession(page);
    const pen = (type, x, y, buttons) =>
      cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !buttons ? 'none' : 'left', buttons, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.6 });
    const stroke = async (x, y) => {
      await pen('mouseMoved', x - 40, y, 0);
      await pen('mousePressed', x - 40, y, 1);
      for (let i = 1; i <= 8; i++) await pen('mouseMoved', x - 40 + i * 10, y + i * 2, 1);
      await pen('mouseReleased', x + 40, y + 16, 0);
      await page.waitForTimeout(350);
    };
    // Put the fitted picture away from the model while arranging: shrink it to the corner.
    await page.evaluate(() => {
      const { board, view } = window.__sculpt.reference;
      const item = board.list().find((i) => i.name === 'first');
      board.setPlace(item.id, { x: -0.5, y: -0.3, w: 0.2 });
      board.setPlace(board.list().find((i) => i.name === 'second').id, { x: 0.45, y: -0.3, w: 0.12 });
    });
    await page.keyboard.press('3');
    const before = await meshSum(page);
    await stroke(cx, cy);
    t.ok((await meshSum(page)) !== before, 'while arranging, a Pencil stroke on the model outside the pictures sculpts');
    const top = await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.tagName, [cx, cy]);
    t.eq(top, 'CANVAS', 'the element under the model is the canvas');

    // Locked, with a picture fitted across the model: every mode passes everything through.
    await page.evaluate(() => {
      const { board, view } = window.__sculpt.reference;
      const item = board.list().find((i) => i.name === 'first');
      board.setPlace(item.id, view.fitPlace(item));
    });
    await lock(page);
    t.ok(!(await visible(page, '.ref-frame')), 'locked: no outlines or icons');
    for (const mode of ['normal', 'multiply', 'screen', 'overlay', 'difference', 'luminosity']) {
      await page.evaluate((m) => {
        const { board } = window.__sculpt.reference;
        board.setLook(board.list().find((i) => i.name === 'first').id, { blend: m });
      }, mode);
      await page.waitForTimeout(250);
      const under = await page.evaluate(([x, y]) => {
        const e = document.elementFromPoint(x, y);
        return { tag: e?.tagName, inLayer: !!e?.closest('.ref-layer, .ref-chrome') };
      }, [cx, cy]);
      t.ok(under.tag === 'CANVAS' && !under.inLayer, `a locked picture in ${mode} takes no pointer (${JSON.stringify(under)})`);
      const strokes0 = await page.evaluate(() => window.__sculpt.input.strokeCount());
      const m0 = await meshSum(page);
      await stroke(cx, cy + 20);
      t.ok((await meshSum(page)) !== m0, `a Pencil stroke through the locked picture in ${mode} sculpts`);
      t.eq(await page.evaluate(() => window.__sculpt.input.strokeCount()), strokes0 + 1, `and is one stroke, begun and ended (${mode})`);
    }
    // A finger orbits through it; two fingers too.
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts });
    const cam = () => page.evaluate(() => window.__sculpt.viewer.camera.position.toArray());
    const c0 = await cam();
    await touch('touchStart', [{ x: 200, y: 600, id: 1 }]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: 200 + i * 12, y: 600, id: 1 }]);
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
    const c1 = await cam();
    t.ok(c1.some((v, i) => Math.abs(v - c0[i]) > 1e-4), 'a finger drag through the locked picture orbits the view');
    await touch('touchStart', [{ x: 300, y: 500, id: 1 }, { x: 400, y: 500, id: 2 }]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [{ x: 300 - i * 8, y: 500, id: 1 }, { x: 400 + i * 8, y: 500, id: 2 }]);
    await touch('touchEnd', []);
    await page.waitForTimeout(400);
    const c2 = await cam();
    t.ok(c2.some((v, i) => Math.abs(v - c1[i]) > 1e-4), 'a two-finger gesture through the locked picture reaches the view');
    t.eq(await page.evaluate(() => window.__sculpt.reference.board.inView().length), 2, 'and both pictures are still there');

    // Tab: the outlines and icons go with the interface, the pictures stay.
    await page.evaluate(() => window.__sculpt.reference.board.setArranging(true));
    await page.waitForTimeout(300);
    t.ok(await visible(page, '.ref-frame'), 'arranging shows the frames');
    await page.evaluate(() => document.activeElement?.blur());
    await page.keyboard.press('Tab');
    await page.waitForTimeout(500);
    t.ok(await page.evaluate(() => document.body.classList.contains('chrome-hidden')), 'Tab hides the interface');
    // The outlines fade out (180ms, then visibility flips): wait for the end of it, a real fault stays visible.
    await page
      .waitForFunction(() => { const c = document.querySelector('.ref-chrome'); return !c || getComputedStyle(c).visibility === 'hidden'; }, null, { timeout: 5000 })
      .catch(() => {});
    t.ok(!(await visible(page, '.ref-frame')), `the outlines and icons go with it ${await page.evaluate(() => { const c = document.querySelector('.ref-chrome'); const f = document.querySelector('.ref-frame'); return JSON.stringify({ c: c && [getComputedStyle(c).visibility, getComputedStyle(c).opacity, c.parentElement.tagName], f: f && getComputedStyle(f).visibility }); })}`);
    t.ok((await drawnOver(page)) > 0, 'the pictures stay');
    await shot(page, 'chrome-hidden');
    await page.keyboard.press('Tab');
    await page.waitForTimeout(500);
    t.ok(await visible(page, '.ref-frame'), 'and the outlines come back with it');
  },

  async refKeep(page, base, t) {
    await openForInput(page, base);
    await openPanel(page);
    await addFiles(page, [{ name: 'one.png', mimeType: 'image/png', buffer: await png(page, 400, 300) }]);
    await addFiles(page, [{ name: 'two.png', mimeType: 'image/png', buffer: await png(page, 300, 400) }]);
    await cardAction(page, 1, 'flip');
    await cardAction(page, 1, 'view');
    await page.evaluate(() => {
      const { board } = window.__sculpt.reference;
      const item = board.list()[0];
      board.setPlace(item.id, { x: 0.21, y: -0.13, w: 0.37 });
      board.setLook(item.id, { blend: 'multiply', opacity: 0.4 });
    });
    await lock(page);
    const camKept = await page.evaluate(() => window.__sculpt.reference.board.list()[0].camera);
    await page.evaluate(() => window.__sculpt.reference.board.flush());
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
    await page.waitForFunction(() => window.__sculpt.reference.board.list().length === 2, null, { timeout: 15_000 }).catch(() => {});
    const after = await board(page);
    t.eq(after.map((b) => b.name).join(','), 'two,one', 'a reload brings the pictures back, in the same order');
    t.ok(after[0].mirror && !after[1].mirror, 'with how each was drawn');
    await page.waitForTimeout(600);
    t.eq(await inViewNames(page), 'two', 'and the one that was in the view is in it');
    const kept = await page.evaluate(() => {
      const i = window.__sculpt.reference.board.list()[0];
      return { place: i.place, blend: i.blend, opacity: i.opacity, camera: i.camera };
    });
    t.ok(kept.place && Math.abs(kept.place.x - 0.21) < 1e-6 && Math.abs(kept.place.y + 0.13) < 1e-6 && Math.abs(kept.place.w - 0.37) < 1e-6, `with its place (${JSON.stringify(kept.place)})`);
    t.ok(kept.blend === 'multiply' && Math.abs(kept.opacity - 0.4) < 1e-6, 'its blend mode and opacity');
    t.eq(JSON.stringify(kept.camera), JSON.stringify(camKept), 'and the camera kept when it was locked');
    t.eq(await arrangingNow(page), false, 'a scene opens locked');
    t.ok(!(await visible(page, '.ref-frame')), 'with no outlines');
    t.ok((await drawnOver(page)) > 0, 'and the picture drawn');

    // Pictures kept from an earlier visit outlive ones added and removed after them (owner report, 2026-11-24, on
    // Safari: removing the later ones lost the first, whose bytes still pointed at the database's file, which the
    // next write deleted). What is read back is held in memory, apart from the database, and still there after
    // more writes and a reload. (This browser keeps the file either way: the check here is that they are copies
    // that can be read and drawn, the order of events being the reported one.)
    const copied = await page.evaluate(async () => {
      const { board } = window.__sculpt.reference;
      const sizes = [];
      for (const i of board.list()) sizes.push((await i.blob.arrayBuffer()).byteLength === i.blob.size && i.blob.size > 0);
      return sizes;
    });
    t.ok(copied.length === 2 && copied.every(Boolean), 'the pictures read back can be read in full');
    await addFiles(page, [{ name: 'later-a.png', mimeType: 'image/png', buffer: await png(page, 300, 200) }]);
    await addFiles(page, [{ name: 'later-b.png', mimeType: 'image/png', buffer: await png(page, 200, 300) }]);
    await page.evaluate(() => window.__sculpt.reference.board.flush());
    await page.evaluate(async () => {
      const { board } = window.__sculpt.reference;
      for (const i of board.list().filter((x) => x.name.startsWith('later-'))) {
        board.remove(i.id);
        await board.flush();
      }
    });
    await page.waitForTimeout(500);
    const thumbs = async () => {
      await openPanel(page);
      await page.waitForFunction(() => [...document.querySelectorAll('.ref-card img')].every((i) => i.complete), null, { timeout: 10_000 }).catch(() => {});
      return page.evaluate(() => [...document.querySelectorAll('.ref-card')].map((c) => `${c.querySelector('.ref-card__name').textContent}:${c.querySelector('img').naturalWidth > 0}`).join(','));
    };
    t.eq(await thumbs(), 'two:true,one:true', 'with later pictures added and removed, the earlier ones keep their thumbnails');
    await openPanel(page, false);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
    await page.waitForFunction(() => window.__sculpt.reference.board.list().length === 2, null, { timeout: 15_000 }).catch(() => {});
    t.eq(await thumbs(), 'two:true,one:true', 'and are still there, with their thumbnails, after a reload');
    await openPanel(page, false);
    await page.waitForTimeout(400);

    // New sculpt starts with an empty board, and a reload after it has none.
    await page.evaluate(() => window.__sculpt.fileActions.newScene());
    await page.waitForTimeout(500);
    t.eq(await count(page), 0, 'New sculpt starts with an empty board');
    t.eq(await inViewNames(page), '', 'and nothing in the view');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
    await page.waitForTimeout(800);
    t.eq(await count(page), 0, 'a reload after it brings none back');

    // A library project: kept under its id as well, so reopening it here brings them back; another device has none.
    await openPanel(page);
    await addFiles(page, [{ name: 'proj.png', mimeType: 'image/png', buffer: await png(page, 400, 300) }]);
    await page.evaluate(() => {
      window.__sculpt.fileActions.setLink({ id: 'proj-a', title: 'Project A' });
    });
    await page.waitForTimeout(200);
    t.ok(await page.evaluate(() => document.querySelector('.ref-note').textContent.includes('never uploaded')), 'a library project’s panel says they are never uploaded');
    t.eq(await page.evaluate(() => document.querySelector('.ref-note').textContent), 'References stay on the device they were added on and are never uploaded.', 'the panel says where they stay');
    await page.evaluate(() => window.__sculpt.reference.board.flush());
    await page.evaluate(async () => {
      const { board } = window.__sculpt.reference;
      await board.clear(); // the autosave's pictures go, as a new scene's do
    });
    t.eq(await count(page), 0, 'the board is empty');
    await page.evaluate(() => window.__sculpt.reference.board.restore({ project: 'proj-a' }));
    t.eq(await count(page), 1, 'reopening the project on this device brings its pictures back');
    await page.evaluate(() => window.__sculpt.reference.board.restore({ project: 'proj-b' }));
    t.eq(await count(page), 0, 'a project that was never opened here has none');

    // Keeping off: they last for the page only.
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, askAboutDevice: true });
    const p2 = await ctx.newPage();
    const errors = [];
    p2.on('pageerror', (e) => errors.push(String(e)));
    try {
      // Declined, as a visitor says no (the question is the device suite's own).
      await p2.goto(`${base}/?sculpt=1&q=low&start=sphere`, { waitUntil: 'domcontentloaded' });
      await p2.waitForSelector('.bz-device', { timeout: 60_000 });
      await p2.click('.bz-device-decline');
      await p2.click('.bz-device-off');
      await p2.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
      await p2.waitForTimeout(500);
      await openPanel(p2);
      await addFiles(p2, [{ name: 'temp.png', mimeType: 'image/png', buffer: await png(p2, 300, 300) }]);
      t.eq(await count(p2), 1, 'with keeping off a picture can still be added');
      t.ok((await p2.evaluate(() => document.querySelector('.ref-note').textContent)).includes('Saving on this device is off'), 'and the panel says it lasts until the page closes');
      await p2.evaluate(() => window.__sculpt.reference.board.flush());
      t.eq(await p2.evaluate(async () => (await indexedDB.databases()).length), 0, 'nothing was written to the device');
      await p2.reload({ waitUntil: 'domcontentloaded' });
      await p2.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
      await p2.waitForTimeout(800);
      t.eq(await count(p2), 0, 'and a reload loses it');
    } finally {
      await ctx.close();
    }
    t.ok(errors.length === 0, `no page errors with keeping off${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  },

  async refFile(page, base, t) {
    await openForInput(page, base);
    await openPanel(page);
    await addFiles(page, [{ name: 'one.png', mimeType: 'image/png', buffer: await png(page, 400, 300) }]);
    await addFiles(page, [{ name: 'two.png', mimeType: 'image/png', buffer: await png(page, 300, 400) }]);
    await cardAction(page, 1, 'grey');
    await cardAction(page, 2, 'flip');
    await cardAction(page, 1, 'view');
    await page.evaluate(() => {
      const { board } = window.__sculpt.reference;
      board.setPlace(board.list()[0].id, { x: 0.1, y: 0.2, w: 0.3 });
      board.setLook(board.list()[0].id, { blend: 'overlay', opacity: 0.6 });
    });
    await lock(page);

    const packed = async (include) =>
      page.evaluate(async (inc) => {
        const blob = await window.__sculpt.fileActions.packFile(inc);
        const bytes = await blob.arrayBuffer();
        const scene = await window.__sculpt.file.unpack(bytes);
        return { bytes: [...new Uint8Array(bytes)], refs: scene.references ? { n: scene.references.items.length, names: scene.references.items.map((i) => i.name), first: { inView: scene.references.items[0].inView, place: scene.references.items[0].place, blend: scene.references.items[0].blend, opacity: scene.references.items[0].opacity, camera: !!scene.references.items[0].camera } } : null };
      }, include);
    const withRefs = await packed(true);
    t.ok(withRefs.refs && withRefs.refs.n === 2, `Save file with Include references carries the two pictures (${JSON.stringify(withRefs.refs)})`);
    t.eq(withRefs.refs?.names.join(','), 'two,one', 'in order');
    t.ok(withRefs.refs?.first.inView && withRefs.refs.first.place?.w === 0.3 && withRefs.refs.first.blend === 'overlay' && withRefs.refs.first.opacity === 0.6 && withRefs.refs.first.camera, `with where the picture stands, its blend and the camera (${JSON.stringify(withRefs.refs?.first)})`);
    const without = await packed(false);
    t.eq(without.refs, null, 'with it off the file has none');
    const plain = await page.evaluate(async () => {
      const bytes = await window.__sculpt.file.pack();
      return !(await window.__sculpt.file.unpack(bytes)).references;
    });
    t.ok(plain, 'and the plain pack (what Save to library uses) never has them');

    // The File menu: the switch, on by default, and the real download.
    const item = async () => {
      await page.evaluate(() => window.__sculpt.fileMenu.chip.click());
      const got = await page.evaluate(() => {
        const rows = [...document.querySelectorAll('.file-menu--file .file-menu__item')];
        const row = rows.find((r) => r.textContent.includes('Include references'));
        return row ? { checked: row.getAttribute('aria-checked'), disabled: row.disabled } : null;
      });
      await page.keyboard.press('Escape');
      return got;
    };
    const menuRow = await item();
    t.ok(menuRow !== null && menuRow.checked === 'true' && !menuRow.disabled, `File has an Include references switch, on by default (${JSON.stringify(menuRow)})`);
    const download = async () => {
      await page.evaluate(() => window.__sculpt.fileMenu.chip.click());
      const [dl] = await Promise.all([
        page.waitForEvent('download'),
        page.evaluate(() => [...document.querySelectorAll('.file-menu--file .file-menu__item')].find((r) => r.textContent.startsWith('Save file')).click()),
      ]);
      const path = await dl.path();
      const bytes = (await import('node:fs')).readFileSync(path);
      return page.evaluate(async (b) => {
        const scene = await window.__sculpt.file.unpack(new Uint8Array(b).buffer);
        return scene.references ? scene.references.items.length : 0;
      }, [...bytes]);
    };
    t.eq(await download(), 2, 'File > Save file includes them');
    await page.evaluate(() => window.__sculpt.fileMenu.chip.click());
    await page.evaluate(() => [...document.querySelectorAll('.file-menu--file .file-menu__item')].find((r) => r.textContent.includes('Include references')).click());
    await page.keyboard.press('Escape');
    t.eq((await item())?.checked, 'false', 'the switch turns off');
    t.eq(await download(), 0, 'with the switch off it does not');
    await page.evaluate(() => window.__sculpt.fileMenu.chip.click());
    await page.evaluate(() => [...document.querySelectorAll('.file-menu--file .file-menu__item')].find((r) => r.textContent.includes('Include references')).click());
    await page.keyboard.press('Escape');

    // Open: a file's own pictures replace the board; a file without them leaves it empty.
    await page.evaluate(() => window.__sculpt.reference.board.clear());
    t.eq(await count(page), 0, 'the board is emptied');
    await page.evaluate((b) => window.__sculpt.file.open(new Uint8Array(b).buffer), withRefs.bytes);
    await page.waitForTimeout(500);
    const got = await board(page);
    t.eq(got.map((b) => b.name).join(','), 'two,one', 'opening the file brings its pictures');
    t.ok(got[0].grey && got[1].mirror, 'with how each was drawn');
    t.eq(await inViewNames(page), 'two', 'and the one that was in the view is in it');
    t.eq(await arrangingNow(page), false, 'locked');
    await page.evaluate((b) => window.__sculpt.file.open(new Uint8Array(b).buffer), without.bytes);
    await page.waitForTimeout(500);
    t.eq(await count(page), 0, 'opening a file saved without them leaves the board empty');
    t.eq(await inViewNames(page), '', 'and nothing in the view');
  },

  async refNoUpload(page, base, t) {
    await openForInput(page, base);
    await openPanel(page);
    const marker = 'REFMARK-' + Math.random().toString(36).slice(2, 10);
    // A picture with a distinct stretch of bytes: a JPEG's own, found again in anything that carries it.
    await addFiles(page, [{ name: `${marker}.png`, mimeType: 'image/png', buffer: await png(page, 600, 400, { left: '#33aa55', right: '#aa3355' }) }]);
    await cardAction(page, 1, 'view');
    await page.evaluate(() => {
      const { board } = window.__sculpt.reference;
      board.setLook(board.list()[0].id, { blend: 'behind' });
      board.setPlace(board.list()[0].id, { x: 0, y: 0, w: 1 });
    }); // behind: the backdrop is up while the scene is saved
    await page.waitForTimeout(500);
    const refBytes = Buffer.from(await page.evaluate(async () => [...new Uint8Array(await window.__sculpt.reference.board.list()[0].blob.arrayBuffer())]));
    const slice = refBytes.subarray(Math.floor(refBytes.length / 3), Math.floor(refBytes.length / 3) + 48);
    t.ok(refBytes.length > 500, `the picture has bytes to look for (${refBytes.length})`);

    // The network: every request is kept, and the project routes answer as a server would.
    const seen = [];
    let n = 0;
    await page.route(
      (u) => /^\/(admin\/)?api\//.test(u.pathname) && !u.pathname.endsWith('/config'),
      async (route) => {
        const req = route.request();
        const url = new URL(req.url());
        const body = req.postDataBuffer();
        seen.push({ method: req.method(), path: url.pathname + url.search, body: body ? Buffer.from(body) : null });
        const json = (o) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(o) });
        if (/\/projects$/.test(url.pathname) && req.method() === 'POST') return json({ id: 'testproj', title: 'Sculpt test' });
        if (url.pathname.endsWith('/scene') && req.method() === 'POST' && !url.searchParams.has('upload')) return json({ uploadId: 'u1', partSize: 64 * 1024 * 1024 });
        if (url.pathname.endsWith('/scene') && req.method() === 'PUT') return json({ part: Number(url.searchParams.get('part')), etag: `e${++n}` });
        if (url.pathname.endsWith('/scene') && req.method() === 'POST') return json({ id: 'testproj', title: 'Sculpt test', mode: 'scene' });
        return json({ ok: true });
      },
    );
    await page.evaluate(() => window.__sculpt.fileMenu.setRole('owner', '', false));
    await page.evaluate(() => window.__sculpt.fileMenu.saveToLibrary());
    await page.waitForTimeout(800);
    const parts = seen.filter((r) => r.method === 'PUT' && r.path.includes('/scene?'));
    t.ok(parts.length >= 1, `Save to library uploaded the scene (${seen.map((r) => `${r.method} ${r.path.slice(0, 40)}`).join('; ')})`);
    const all = Buffer.concat(seen.map((r) => r.body ?? Buffer.alloc(0)));
    t.ok(all.length > 1000, `the requests carried bytes to look through (${all.length})`);
    t.ok(!all.includes(slice), 'no request carries the picture’s bytes');
    t.ok(!all.includes(Buffer.from(marker)), 'nor its name');
    t.ok(!seen.some((r) => /ref/i.test(r.path.replace(/\/projects\/|\/scene|\/thumb|testproj|upload|part/g, ''))), 'nor does any address name references');
    // The scene part, opened: no references block, in the container's header or after unpacking.
    const inspected = await page.evaluate(async (bytes) => {
      const buf = new Uint8Array(bytes).buffer;
      const scene = await window.__sculpt.file.unpack(buf);
      const raw = new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
      const head = new TextDecoder().decode(raw.subarray(8, 8 + new DataView(raw.buffer).getUint32(4, true)));
      return { refs: !!scene.references, header: head.includes('references'), size: raw.length };
    }, [...parts[0].body]);
    t.ok(!inspected.refs && !inspected.header, `the uploaded scene has no references block (${JSON.stringify(inspected)})`);
    // The thumbnail uploaded beside it has no backdrop in it.
    const thumb = seen.find((r) => r.path.endsWith('/thumb'));
    const green = await page.evaluate(async (bytes) => {
      const bmp = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: 'image/jpeg' }));
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const x = c.getContext('2d');
      x.drawImage(bmp, 0, 0);
      // The corners of the picture: the view's background, where a backdrop would have been the picture's green and pink.
      const px = [x.getImageData(2, 2, 1, 1).data, x.getImageData(c.width - 3, c.height - 3, 1, 1).data];
      return px.map((d) => [d[0], d[1], d[2]]);
    }, [...(thumb?.body ?? [])]);
    t.ok(thumb && green.every(([r, g, b]) => !(g > r + 40 && g > b + 20) && !(r > g + 60 && b > g)), `the uploaded thumbnail has no backdrop in it (${JSON.stringify(green)})`);
    // The same for a thumbnail taken on screen now.
    const local = await page.evaluate(async () => {
      const blob = await window.__sculpt.viewer.captureThumbnail();
      const bmp = await createImageBitmap(blob);
      const c = document.createElement('canvas');
      c.width = bmp.width;
      c.height = bmp.height;
      const x = c.getContext('2d');
      x.drawImage(bmp, 0, 0);
      const d = x.getImageData(4, 4, 1, 1).data;
      return [d[0], d[1], d[2]];
    });
    t.ok(!(local[1] > local[0] + 40), `a thumbnail has no backdrop (${local})`);
    t.ok(await page.evaluate(() => window.__sculpt.reference.view.describe().behind), 'while the backdrop is still up on screen afterwards');
    // Keep on this device (the shelf) takes the scene alone too.
    const shelf = await page.evaluate(async () => {
      const entry = await window.__sculpt.fileActions.keepOnDevice();
      return !!entry.id;
    });
    t.ok(shelf, 'the device shelf copy is made');
  },

  async refPhone(page, base, t) {
    const ctx = await page.context().browser().newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const p = await ctx.newPage();
    const errors = [];
    p.on('pageerror', (e) => errors.push(String(e)));
    try {
      await p.addInitScript(() => {
        window.__bozzettoAdaptiveOff = true;
        try {
          localStorage.setItem('bozzetto-device-choice', 'keep');
        } catch {
          /* none */
        }
      });
      // Phones are not a target: the page only has to load and work without errors at phone width.
      await openForInput(p, base);
      await p.evaluate(() => document.querySelector('.panel--reference .panel__handle').click());
      await p.waitForTimeout(200);
      await addFiles(p, [{ name: 'a.png', mimeType: 'image/png', buffer: await png(p, 400, 300) }]);
      await cardAction(p, 1, 'view');
      t.eq(await p.evaluate(() => window.__sculpt.reference.board.inView().length), 1, 'a picture can be put in the view at phone width');
      await p.click('.ref-arrange');
      await p.waitForTimeout(300);
      t.eq(await p.evaluate(() => window.__sculpt.reference.view.describe().arranging), false, 'and locked again');
    } finally {
      await ctx.close();
    }
    t.ok(errors.length === 0, `no page errors on the phone${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  },

  // A finger on a picture's rows while arranging (the row of buttons over it,
  // Opacity beside them) and on the Reference panel's icons:
  // the frame takes the touch for its drags, and once cancelled every touch on
  // it, the buttons' included. Real taps and drags, through the browser's touch.
  async refTouchBar(page, base, t) {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1180, height: 820 }, hasTouch: true });
    const errors = [];
    try {
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errors.push(String(e)));
      await openSculpt(p, base, '&q=low');
      await openPanel(p);
      await addFiles(p, [{ name: 'first.png', mimeType: 'image/png', buffer: await png(p, 400, 300) }]);
      await p.evaluate(() => {
        const { board, view } = window.__sculpt.reference;
        const id = board.list()[0].id;
        board.putInView(id);
        board.setArranging(true);
        // Small, in the middle of the view: its row of buttons clear of the tabs and the bars.
        view.setPlace(id, { x: 0, y: 0, w: view.frameState(id).place.w * 0.35 });
      });
      await openPanel(p, false);
      await p.waitForSelector('.ref-frame .ref-frame__btn--flip', { timeout: 10_000 });
      await p.waitForTimeout(300);
      const under = await p.evaluate(() => {
        const r = document.querySelector('.ref-frame .ref-frame__btn--flip').getBoundingClientRect();
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return at?.closest('.ref-frame__btn--flip') ? '' : `${at?.className}`;
      });
      t.eq(under, '', 'the Flip button is the thing under the finger');
      const state = () =>
        p.evaluate(() => {
          const { board, view } = window.__sculpt.reference;
          const i = board.list()[0];
          const pic = view.picturesInView()[0];
          return { mirror: i.mirror, grey: i.grey, blend: i.blend, opacity: i.opacity, inView: board.inView().length, arranging: view.describe().arranging, left: pic?.left, top: pic?.top, width: pic?.width, camera: !!i.camera };
        });
      const centre = (sel) =>
        p.evaluate((s) => {
          const r = document.querySelector(s).getBoundingClientRect();
          return [r.left + r.width / 2, r.top + r.height / 2];
        }, sel);
      const tap = async (sel) => {
        const at = await centre(sel);
        await p.touchscreen.tap(at[0], at[1]);
        await p.waitForTimeout(350);
      };
      /** Is an icon orange by colour alone (no filled square)? */
      const orange = (sel) =>
        p.evaluate((s) => {
          const probe = document.createElement('i');
          probe.style.color = 'var(--bz-orange)';
          document.body.appendChild(probe);
          const o = getComputedStyle(probe).color;
          probe.remove();
          const b = document.querySelector(s);
          const bg = getComputedStyle(b).backgroundColor;
          return getComputedStyle(b).color === o && (bg === 'rgba(0, 0, 0, 0)' || bg === 'transparent');
        }, sel);
      // A finger drags from one point to another, through the browser's touch input.
      const swipe = async (from, to) => {
        const cdp = (swipe.cdp ??= await p.context().newCDPSession(p));
        const pt = (x, y) => ({ x, y, id: 1 });
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [pt(from[0], from[1])] });
        for (let k = 1; k <= 10; k++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [pt(from[0] + ((to[0] - from[0]) * k) / 10, from[1] + ((to[1] - from[1]) * k) / 10)] });
        }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await p.waitForTimeout(350);
      };

      await shot(p, 'view-both-rows');
      const before = await state();
      await tap('.ref-frame .ref-frame__btn--flip');
      let s = await state();
      t.ok(!before.mirror && s.mirror, `a finger's tap on Flip mirrors the picture (${before.mirror} to ${s.mirror})`);
      t.ok(await orange('.ref-frame .ref-frame__btn--flip'), 'Flip is orange by colour alone while it is on');
      await tap('.ref-frame .ref-frame__btn--flip');
      t.ok(!(await orange('.ref-frame .ref-frame__btn--flip')) && !(await state()).mirror, 'and not orange when it is off');
      t.ok(await p.evaluate(() => !document.querySelector('.ref-look')), 'there is no Look pop-up');
      await tap('.ref-frame .ref-frame__btn--grey');
      s = await state();
      t.ok(s.grey, 'a tap on Greyscale turns the picture grey');
      t.ok(await orange('.ref-frame .ref-frame__btn--grey'), 'and its icon is orange');
      await tap('.ref-frame .ref-frame__btn--grey');
      t.ok(!(await state()).grey && !(await orange('.ref-frame .ref-frame__btn--grey')), 'a second tap turns it off, and the orange goes');

      await p.evaluate(() => {
        const { board } = window.__sculpt.reference;
        board.setLook(board.list()[0].id, { mirror: true, grey: true, opacity: 0.4 });
      });
      await p.waitForTimeout(400);
      await shot(p, 'view-flip-grey-40');
      await p.evaluate(() => {
        const { board } = window.__sculpt.reference;
        board.setLook(board.list()[0].id, { mirror: false, grey: false, opacity: 1 });
      });
      await p.waitForTimeout(300);

      // Opacity, in the row of icons: dragged by a finger it changes the opacity and leaves the picture where it is.
      const where = await state();
      const row = await p.evaluate(() => {
        const r = document.querySelector('.ref-frame__opacity').getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      });
      t.ok(row.width > 80 && row.height >= 24, `the Opacity row is there (${Math.round(row.width)}x${Math.round(row.height)})`);
      await swipe([row.left + row.width * 0.9, row.top + row.height / 2], [row.left + row.width * 0.35, row.top + row.height / 2]);
      s = await state();
      t.ok(s.opacity < 0.8 && s.opacity > 0, `a finger dragged across the Opacity row lowers the opacity (${s.opacity})`);
      t.ok(Math.abs(s.left - where.left) < 1 && Math.abs(s.top - where.top) < 1 && Math.abs(s.width - where.width) < 1, 'and the picture stays where it was');
      const was = s.opacity;
      await tap('.ref-frame__opacity');
      t.near((await state()).opacity, was, 0.001, 'a tap on the row changes nothing');
      await swipe([row.left + 12, row.top + 6], [row.left + row.width - 6, row.top + 6]);
      t.ok((await state()).opacity > was, 'a drag that starts on the word Opacity scrubs too');

      // The row's place: beside a narrow picture the whole row still shows, and at the bottom edge it stays inside the view.
      const geometry = () =>
        p.evaluate(() => {
          const f = document.querySelector('.ref-frame').getBoundingClientRect();
          const bar = document.querySelector('.ref-frame__bar').getBoundingClientRect();
          const op = document.querySelector('.ref-frame__opacity').getBoundingClientRect();
          const v = window.__sculpt.viewer.captureCanvas.getBoundingClientRect();
          return { f: f.toJSON(), bar: bar.toJSON(), op: op.toJSON(), v: v.toJSON() };
        });
      const whole = (g) => g.bar.left >= g.v.left && g.op.right <= g.v.right + 0.5 && g.bar.top >= g.v.top && g.bar.bottom <= g.v.bottom + 0.5;
      await p.evaluate(() => {
        const { board } = window.__sculpt.reference;
        board.setPlace(board.list()[0].id, { x: 0, y: -0.1, w: 0.15 });
      });
      await p.waitForTimeout(300);
      let g = await geometry();
      t.ok(g.f.width < g.op.right - g.bar.left, `the picture is narrower than its row (${Math.round(g.f.width)}px)`);
      t.ok(whole(g) && g.op.width > 120, `and the whole row shows, Opacity included (${Math.round(g.op.width)}px)`);
      await shot(p, 'view-narrow');
      await p.evaluate(() => {
        const { board } = window.__sculpt.reference;
        board.setPlace(board.list()[0].id, { x: 0, y: 0.5, w: 0.3 });
      });
      await p.waitForTimeout(300);
      g = await geometry();
      t.ok(whole(g), `at the bottom edge the row stays inside the view (${Math.round(g.bar.bottom)} of ${Math.round(g.v.bottom)})`);
      await shot(p, 'view-bottom-edge');
      await p.evaluate(() => {
        const { board } = window.__sculpt.reference;
        board.setPlace(board.list()[0].id, { x: 0, y: -0.1, w: 0.3 });
      });
      await p.waitForTimeout(300);

      await tap('.ref-frame .ref-frame__btn--lock');
      s = await state();
      t.ok(!s.arranging && s.inView === 1, 'a tap on Lock ends arranging, the picture still in the view');
      t.ok(
        await p.evaluate(() => {
          const chrome = document.querySelector('.ref-chrome');
          return (!chrome || chrome.hidden) && !document.querySelector('.ref-frame') && !document.querySelector('.ref-frame__opacity') && !document.querySelector('.ref-pic');
        }),
        'locked, neither row shows and the picture lets everything through',
      );
      await p.evaluate(() => window.__sculpt.reference.board.setArranging(true));
      await p.waitForTimeout(300);
      await tap('.ref-frame .ref-frame__btn--remove');
      s = await state();
      t.eq(s.inView, 0, 'a tap on Remove takes it out of the view');

      // Both rows are always reachable: at the default place and with the picture dragged to each edge of the view, every icon and the
      // blend and Opacity controls are the topmost thing at their own centre, and a finger's tap reaches the Greyscale icon.
      await p.evaluate(() => window.__sculpt.reference.board.clear());
      await addFiles(p, [{ name: 'edge.png', mimeType: 'image/png', buffer: await png(p, 400, 300) }]);
      await openPanel(p);
      await p.evaluate(() => window.__sculpt.reference.board.putInView(window.__sculpt.reference.board.list()[0].id)); // Place in view: the default place
      await openPanel(p, false);
      await p.waitForSelector('.ref-frame .ref-frame__btn--grey', { timeout: 10_000 });
      await p.waitForTimeout(400);
      const reach = () =>
        p.evaluate(() => {
          const out = [];
          const want = [
            ...['lock', 'fit', 'flip', 'rotate90', 'grey', 'remove'].map((a) => `.ref-frame__btn--${a}`),
            '.ref-frame__opacity',
          ];
          for (const sel of want) {
            const el = document.querySelector(`.ref-frame ${sel}`);
            const r = el.getBoundingClientRect();
            const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            if (!at || !at.closest(`.ref-frame ${sel}`)) out.push(`${sel} under ${at?.className || at?.tagName}`);
          }
          return out;
        });
      const places = [
        ['the default place', null],
        ['the left edge', { x: -9, y: 0, w: 0.3 }],
        ['the right edge', { x: 9, y: 0, w: 0.3 }],
        ['the top edge', { x: 0, y: -9, w: 0.3 }],
        ['the bottom edge', { x: 0, y: 9, w: 0.3 }],
        ['the top left corner', { x: -9, y: -9, w: 0.3 }],
        ['the bottom right corner', { x: 9, y: 9, w: 0.3 }],
      ];
      for (const [name, place] of places) {
        if (place) {
          await p.evaluate((pl) => {
            const { board, view } = window.__sculpt.reference;
            view.setPlace(board.list()[0].id, pl);
          }, place);
          await p.waitForTimeout(300);
        }
        const bad = await reach();
        t.ok(bad.length === 0, `at ${name}, every icon and the blend and Opacity controls are on top (${bad.join('; ') || 'all'})`);
        await shot(p, `reach-${name.replaceAll(' ', '-')}`);
        const g0 = (await state()).grey;
        await tap('.ref-frame .ref-frame__btn--grey');
        const g1 = (await state()).grey;
        await tap('.ref-frame .ref-frame__btn--grey');
        t.ok(g0 !== g1 && (await state()).grey === g0, `and a finger's tap on Greyscale works there (${g0} to ${g1})`);
      }
      await p.evaluate(() => window.__sculpt.reference.board.clear());

      // The Reference panel's icons, by a finger. A fresh picture, which has no camera kept yet.
      await p.evaluate(() => window.__sculpt.reference.board.clear());
      await addFiles(p, [{ name: 'second.png', mimeType: 'image/png', buffer: await png(p, 300, 400) }]);
      await openPanel(p);
      await p.waitForTimeout(300);
      t.eq(await p.evaluate(() => document.querySelectorAll('.ref-card .ref-act').length), 5, 'the card has its five icons');
      t.ok(await p.evaluate(() => document.querySelector('.ref-act--match').getAttribute('aria-disabled') === 'true'), 'Match view is greyed: the picture has no camera kept');
      await tap('.ref-act--match');
      t.ok(!(await state()).camera, 'a tap on the greyed Match view does nothing');
      await tap('.ref-act--view');
      s = await state();
      t.ok(s.inView === 1, 'a tap on In view puts the picture in the view');
      t.ok(await orange('.ref-act--view'), 'and the icon is orange while it is in the view');
      await tap('.ref-act--flip');
      t.ok((await state()).mirror && (await orange('.ref-act--flip')), 'a tap on Flip mirrors it, the icon orange');
      await tap('.ref-act--flip');
      t.ok(!(await state()).mirror && !(await orange('.ref-act--flip')), 'and again unmirrors it, not orange');
      await tap('.ref-act--grey');
      t.ok((await state()).grey && (await orange('.ref-act--grey')), 'a tap on Greyscale turns it grey, the icon orange');
      await tap('.ref-act--grey');
      t.ok(!(await state()).grey, 'and again turns it back');
      // Match view with a camera kept: lock the picture (the camera is kept), move away, tap.
      await p.evaluate(() => window.__sculpt.reference.board.setArranging(false));
      await p.waitForTimeout(300);
      t.ok((await state()).camera, 'locking kept the camera with the picture');
      t.ok(await p.evaluate(() => document.querySelector('.ref-act--match').getAttribute('aria-disabled') !== 'true'), 'Match view is no longer greyed');
      const cam0 = await p.evaluate(() => window.__sculpt.viewer.camera.position.toArray());
      await p.evaluate(() => window.__sculpt.viewer.orbitAzimuth(50));
      await p.waitForTimeout(400);
      await tap('.ref-act--match');
      await p.waitForTimeout(500);
      const cam1 = await p.evaluate(() => window.__sculpt.viewer.camera.position.toArray());
      t.ok(cam1.every((v, i) => Math.abs(v - cam0[i]) < 0.02), 'a tap on Match view puts the camera back');
      // Delete asks first, in the red window; a finger answers it.
      await tap('.ref-act--delete');
      t.ok(await visible(p, '.bz-ask'), 'a tap on Delete asks first');
      await tap('.bz-ask-cancel');
      t.eq(await p.evaluate(() => window.__sculpt.reference.board.list().length), 1, 'Cancel keeps the picture');
      await tap('.ref-act--delete');
      await tap('.bz-ask-yes');
      t.eq(await p.evaluate(() => window.__sculpt.reference.board.list().length), 0, 'and Delete removes it');

      // The panel with three cards, for a look.
      for (const [name, w, h] of [['one.png', 400, 300], ['two.png', 300, 400], ['three.png', 400, 300]]) {
        await addFiles(p, [{ name, mimeType: 'image/png', buffer: await png(p, w, h) }]);
      }
      await p.evaluate(() => {
        const { board } = window.__sculpt.reference;
        const [c, b] = board.list();
        board.putInView(b.id);
        board.setLook(b.id, { mirror: true });
        board.setLook(c.id, { grey: true });
      });
      await p.waitForTimeout(400);
      await shot(p, 'panel-three-cards');
    } finally {
      await ctx.close();
    }
    t.ok(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  },

  // A picture behind the model is drawn the right way up and where its frame is (owner report, 2026-11-18:
  // it stood on its head, and moving the frame up moved the picture down). The other suites' pictures are
  // split left from right, which a picture on its head passes; this one is red over blue.
  async refBehindUp(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewportSize({ width: 1180, height: 820 });
    await openSculpt(page, base, '&q=low');
    await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 200;
      c.height = 300;
      const g = c.getContext('2d');
      g.fillStyle = '#e02020';
      g.fillRect(0, 0, 200, 150);
      g.fillStyle = '#2030e0';
      g.fillRect(0, 150, 200, 150);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const { board } = window.__sculpt.reference;
      const item = await board.add(blob, 'up');
      board.putInView(item.id, { x: -0.45, y: 0, w: 0.25 });
      board.setLook(item.id, { blend: 'behind' });
    });
    await page.waitForTimeout(700);
    t.ok(await page.evaluate(() => window.__sculpt.reference.view.describe().behind), 'the picture is drawn behind the model');
    const frame = () =>
      page.evaluate(() => {
        const r = document.querySelector('.ref-frame').getBoundingClientRect();
        return { left: r.left, top: r.top, width: r.width, height: r.height };
      });
    const quarters = async () => {
      const f = await frame();
      const x = f.left + f.width / 2;
      return {
        f,
        top: await sample(page, x, f.top + f.height * 0.25),
        bottom: await sample(page, x, f.top + f.height * 0.75),
        above: await sample(page, x, f.top - 12),
        below: await sample(page, x, f.top + f.height + 12),
      };
    };
    let q = await quarters();
    t.ok(isRed(q.top) && isBlue(q.bottom), `the top of the picture is at the top of its frame (top ${q.top}, bottom ${q.bottom})`);
    t.ok(!isRed(q.above) && !isBlue(q.above) && !isRed(q.below) && !isBlue(q.below), `and it ends where the frame ends (above ${q.above}, below ${q.below})`);
    await shot(page, 'behind-up');
    // Up and down: the picture goes the way the frame goes.
    for (const [y, where] of [[-0.25, 'up'], [0.2, 'down']]) {
      await page.evaluate((y) => {
        const { board } = window.__sculpt.reference;
        board.setPlace(board.list()[0].id, { x: -0.45, y, w: 0.25 });
      }, y);
      await page.waitForTimeout(500);
      const before = q.f.top;
      q = await quarters();
      t.ok(where === 'up' ? q.f.top < before - 40 : q.f.top > before + 40, `the frame moved ${where} (${Math.round(before)} to ${Math.round(q.f.top)})`);
      t.ok(isRed(q.top) && isBlue(q.bottom) && !isRed(q.above) && !isBlue(q.below), `and the picture is under it, the right way up (top ${q.top}, bottom ${q.bottom}, above ${q.above}, below ${q.below})`);
    }
    // Sideways as well, and with the opacity down the background shows through evenly.
    await page.evaluate(() => {
      const { board } = window.__sculpt.reference;
      board.setPlace(board.list()[0].id, { x: 0.45, y: 0.2, w: 0.25 });
    });
    await page.waitForTimeout(500);
    q = await quarters();
    t.ok(isRed(q.top) && isBlue(q.bottom), `moved across, still under its frame (top ${q.top}, bottom ${q.bottom})`);
    t.ok(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  },
  // refBlend: the pictures in the view are drawn inside the viewer's own frame (viewer/refBlend.ts), so
  // they blend with the model in every browser. Read with viewer.samplePixel, the view's own pixels:
  // Normal shows the picture's colours; every mode the panel offers matches what CSS gives for the same
  // pair of colours (a page element blended by the browser is the reference); opacity mixes; pictures
  // stack in order; a picture lines up with its frame at device scale 1 and 2 and at a lowered render
  // scale; flip and greyscale show; a thumbnail and Present have none of it; five pictures blend the
  // topmost four; a mode, an opacity or a place builds no shader; no page element is a picture.
  async refBlend(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1180, height: 820 });
    await openForInput(page, base);
    await openPanel(page);
    const two = (a, b) =>
      page.evaluate(([a, b]) => {
        const c = document.createElement('canvas');
        c.width = 400;
        c.height = 300;
        const x = c.getContext('2d');
        x.fillStyle = a;
        x.fillRect(0, 0, 200, 300);
        x.fillStyle = b;
        x.fillRect(200, 0, 200, 300);
        return c.toDataURL('image/png').split(',')[1];
      }, [a, b]).then((s) => Buffer.from(s, 'base64'));
    // A still view: straight multisampling and no ambient occlusion, so a read of the model does not drift between frames.
    await page.evaluate(() => {
      window.__sculpt.viewer.setAntialias('always');
      window.__sculpt.viewer.setAO({ enabled: false });
    });
    await page.waitForTimeout(500);
    await addFiles(page, [{ name: 'tone.png', mimeType: 'image/png', buffer: await two('#d03828', '#2848d0') }]);
    await openPanel(page, false);
    const id0 = await page.evaluate(() => {
      const { board, view } = window.__sculpt.reference;
      const id = board.list()[0].id;
      board.putInView(id, view.fitPlace(board.get(id)));
      board.setArranging(false);
      return id;
    });
    await page.waitForTimeout(600);
    const mm = await meshCentre(page);
    const view = await page.evaluate(() => {
      const r = window.__sculpt.viewer.captureCanvas.getBoundingClientRect();
      return { l: r.left, t: r.top, w: r.width, h: r.height };
    });
    // Over the model (both halves) and over the bare background (both halves).
    const pts = [
      [mm[0] - 50, mm[1]],
      [mm[0] + 50, mm[1]],
      [view.l + 100, view.t + view.h / 2],
      [view.l + view.w - 100, view.t + view.h / 2],
    ];
    const look = (opts) => page.evaluate(([id, o]) => window.__sculpt.reference.board.setLook(id, o), [id0, opts]).then(() => page.waitForTimeout(200));
    const px = (p) => sample(page, p[0], p[1]);
    const readAll = async () => {
      const out = [];
      for (const p of pts) out.push(await px(p));
      return out;
    };
    const counters = () => page.evaluate(() => { const c = window.__bozzetto.counters; return c.nodeBuilds + c.programs + c.pipelines; });
    const frames = (n = 3) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)); }, n);

    // What the page itself would give for a pair of colours: a page element blended by the browser.
    const cssBlend = async (mode, cb, cs, opacity) => {
      await page.evaluate(([mode, cb, cs, op]) => {
        const d = document.createElement('div');
        d.id = 'refblend-css';
        d.style.cssText = `position:fixed;left:0;top:0;width:8px;height:8px;z-index:2147483647;isolation:isolate;background:rgb(${cb.join(',')})`;
        const e = document.createElement('div');
        e.style.cssText = `width:100%;height:100%;background:rgb(${cs.join(',')});mix-blend-mode:${mode};opacity:${op}`;
        d.append(e);
        document.body.append(d);
      }, [mode, cb, cs, opacity]);
      const out = await shotPixel(page, 3, 3);
      await page.evaluate(() => document.getElementById('refblend-css').remove());
      return out;
    };
    const near = (a, b, tol) => a.every((v, i) => Math.abs(v - b[i]) <= tol);

    // Without the picture, then at Normal: the picture's own colours, and no element for it.
    await page.evaluate(() => window.__sculpt.reference.view.setShown(false));
    await page.waitForTimeout(300);
    t.eq(await page.evaluate(() => window.__sculpt.viewer.overlayCount()), 0, 'with References off the view blends no picture');
    // The view settles for a while after it opens (lighting, shadows): read it until two reads in a row agree.
    let cbs = await readAll();
    for (let i = 0; i < 12; i++) {
      await page.waitForTimeout(1000);
      const again = await readAll();
      const same = again.every((c, k) => near(c, cbs[k], 0));
      cbs = again;
      if (same) break;
    }
    await page.evaluate(() => window.__sculpt.reference.view.setShown(true));
    await page.waitForTimeout(400);
    await look({ blend: 'normal', opacity: 1 });
    const css0 = await counters();
    const cs = await readAll();
    t.ok(isRed(cs[0]) && isBlue(cs[1]) && isRed(cs[2]) && isBlue(cs[3]), `Normal at 100% shows the picture's colours over the model and the background (${JSON.stringify(cs)})`);
    t.ok(cs.every((c, i) => !near(c, cbs[i], 20)), 'and not the view under it');
    t.eq(await page.evaluate(() => document.querySelectorAll('.ref-pic').length), 0, 'no page element is a picture');
    const d0 = await page.evaluate(() => window.__sculpt.reference.view.describe());
    t.ok(d0.pictures[0].drawn === 'over' && (await page.evaluate(() => window.__sculpt.viewer.overlayCount())) === 1, `describe says it is drawn over, in the view's frame (${JSON.stringify(d0.pictures[0])})`);
    await shot(page, 'normal');

    // Every mode, against the browser's own blend of the same colours.
    const modes = await page.evaluate(() => [...document.querySelectorAll('.ref-card .ref-card__blend option')].map((o) => o.value).filter((v) => v && v !== '-' && v !== 'behind' && v !== 'normal'));
    t.ok(modes.length >= 16, `the panel offers ${modes.length} modes besides Behind and Normal`);
    const misses = [];
    for (const mode of modes) {
      await look({ blend: mode });
      const got = await readAll();
      for (let i = 0; i < pts.length; i++) {
        // Linear Dodge is a sum clamped at white; the browser's plus-lighter is the same sum, but a page element cannot be set up to show it against an opaque backdrop here.
        const want = mode === 'linear-dodge' ? cbs[i].map((v, k) => Math.min(255, v + cs[i][k])) : await cssBlend(mode, cbs[i], cs[i], 1);
        if (!near(got[i], want, 6)) misses.push(`${mode}@${i}: got ${got[i]} want ${want} (backdrop ${cbs[i]}, picture ${cs[i]})`);
      }
      if (mode === 'multiply') await shot(page, 'multiply');
      if (mode === 'screen') await shot(page, 'screen');
      if (mode === 'luminosity') await shot(page, 'luminosity');
    }
    t.eq(misses.join('\n'), '', 'every mode gives what the browser gives for the same colours (within 6 levels)');

    // Known pairs, by hand.
    await look({ blend: 'multiply' });
    const mul = await px(pts[2]);
    t.ok(near(mul, cbs[2].map((v, k) => Math.round((v * cs[2][k]) / 255)), 6), `Multiply darkens the view by the picture's colour (${cbs[2]} x ${cs[2]} = ${mul})`);
    await look({ blend: 'screen' });
    const scr = await px(pts[2]);
    t.ok(scr.every((v, k) => v >= cbs[2][k] - 2) && scr.some((v, k) => v > cbs[2][k] + 10), `Screen lightens it (${cbs[2]} to ${scr})`);
    await look({ blend: 'difference' });
    t.ok(near(await px(pts[2]), cbs[2].map((v, k) => Math.abs(v - cs[2][k])), 6), 'Difference is the distance between the two');

    // Opacity: 30% of the way from the view to the picture.
    await look({ blend: 'normal', opacity: 0.3 });
    const o30 = await px(pts[2]);
    t.ok(near(o30, cbs[2].map((v, k) => Math.round(v * 0.7 + cs[2][k] * 0.3)), 6), `30% Normal mixes the picture with the view (${cbs[2]}, ${cs[2]}, ${o30})`);
    await look({ blend: 'multiply', opacity: 0.3 });
    t.ok(near(await px(pts[2]), await cssBlend('multiply', cbs[2], cs[2], 0.3), 6), '30% Multiply matches the browser too');
    await look({ blend: 'normal', opacity: 1 });

    // Moving, sizing, a mode, an opacity, flip and greyscale build no shader.
    const before = await counters();
    for (const [x, y, w] of [[0.1, 0.05, 0.9], [-0.2, 0.1, 0.7], [0, 0, 1.1]]) {
      await page.evaluate(([id, x, y, w]) => window.__sculpt.reference.board.setPlace(id, { x, y, w }), [id0, x, y, w]);
      await frames();
    }
    for (const b of ['overlay', 'hue', 'color-dodge', 'soft-light', 'normal']) await look({ blend: b, opacity: 0.6 });
    await look({ mirror: true });
    await look({ grey: true });
    await look({ mirror: false, grey: false, opacity: 1 });
    await frames(4);
    t.eq((await counters()) - before, 0, `a move, a size, a mode, an opacity, flip and greyscale build nothing (counters ${before} to ${await counters()}; ${css0} before the first reads)`);
    await page.evaluate(([id, p]) => window.__sculpt.reference.board.setPlace(id, p), [id0, await page.evaluate((id) => window.__sculpt.reference.view.fitPlace(window.__sculpt.reference.board.get(id)), id0)]);
    await frames();

    // Flip and greyscale, in the view's own pixels.
    // The view draws a frame only every second or two here: read again until the look shows, or a while.
    const settled = async (ok) => {
      let got = await readAll();
      for (let i = 0; i < 20 && !ok(got); i++) {
        await page.waitForTimeout(750);
        got = await readAll();
      }
      return got;
    };
    await look({ mirror: true });
    const fl = await settled((c) => isBlue(c[0]) && isRed(c[1]));
    t.ok(isBlue(fl[0]) && isRed(fl[1]), `Flip swaps the halves (${JSON.stringify(fl)})`);
    await look({ mirror: false, grey: true });
    const gr = await settled((c) => c.every(isGrey));
    t.ok(gr.every(isGrey), `Greyscale takes the colour out (${JSON.stringify(gr)})`);
    await look({ grey: false });

    // A thumbnail has none of it, nor has Present.
    const thumbPx = async () =>
      page.evaluate(async () => {
        const blob = await window.__sculpt.viewer.captureThumbnail(200, false);
        const bmp = await createImageBitmap(blob);
        const c = document.createElement('canvas');
        c.width = bmp.width;
        c.height = bmp.height;
        const x = c.getContext('2d');
        x.drawImage(bmp, 0, 0);
        const d = x.getImageData(Math.floor(c.width * 0.5), Math.floor(c.height * 0.1), 1, 1).data;
        return { px: [d[0], d[1], d[2]], count: window.__sculpt.viewer.overlayCount() };
      });
    const th = await thumbPx();
    t.ok(!isRed(th.px) && !isBlue(th.px), `a thumbnail has no picture in it (${th.px})`);
    t.eq((await page.evaluate(() => window.__sculpt.viewer.overlayCount())), 1, 'and the picture is back on screen afterwards');
    t.ok((await px(pts[2])).every((v, k) => Math.abs(v - cs[2][k]) <= 8), 'and the view still shows it');
    await page.evaluate(() => {
      const w = window.__sculpt;
      if (w.present?.enter) w.present.enter();
      else window.dispatchEvent(new CustomEvent('bozzetto:present', { detail: { active: true } }));
    });
    await page.waitForTimeout(700);
    const pres = await page.evaluate(() => ({ n: window.__sculpt.viewer.overlayCount(), body: document.body.classList.contains('presenting') }));
    t.eq(pres.n, 0, `Present shows none (presenting ${pres.body})`);
    await page.evaluate(() => {
      const w = window.__sculpt;
      if (w.present?.leave) w.present.leave();
      else window.dispatchEvent(new CustomEvent('bozzetto:present', { detail: { active: false } }));
    });
    await page.waitForTimeout(700);
    t.eq(await page.evaluate(() => window.__sculpt.viewer.overlayCount()), 1, 'and leaving Present brings it back');

    // Two overlapping pictures stack in order: the later is above, and blends with what is below.
    await page.evaluate(() => window.__sculpt.reference.board.takeOut(window.__sculpt.reference.board.list()[0].id));
    await openPanel(page);
    await addFiles(page, [{ name: 'a.png', mimeType: 'image/png', buffer: await two('#c83228', '#c83228') }]);
    await addFiles(page, [{ name: 'b.png', mimeType: 'image/png', buffer: await two('#28a03c', '#28a03c') }]);
    await openPanel(page, false);
    const ids = await page.evaluate(() => {
      const { board } = window.__sculpt.reference;
      const byName = (n) => board.list().find((i) => i.name === n || i.name === n.replace('.png', '')).id;
      const a = byName('a.png');
      const b = byName('b.png');
      board.putInView(a, { x: -0.35, y: -0.3, w: 0.4 });
      board.putInView(b, { x: -0.2, y: -0.3, w: 0.4 });
      board.setArranging(false);
      return { a, b };
    });
    await page.waitForFunction(() => window.__sculpt.viewer.overlayCount() === 2, null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const geo = await page.evaluate(() => window.__sculpt.reference.view.picturesInView().map((p) => ({ l: p.left, t: p.top, w: p.width, h: p.height })));
    const onlyA = [geo[0].l + 8, geo[0].t + geo[0].h / 2];
    const both = [geo[1].l + 8, geo[1].t + geo[1].h / 2];
    const onlyB = [geo[1].l + geo[1].w - 8, geo[1].t + geo[1].h / 2];
    const cbA = await sample(page, ...onlyA); // A alone
    t.ok(isRed(cbA), `the lower picture shows where the upper does not reach (${cbA})`);
    const cbB = await sample(page, ...onlyB);
    const upper = await sample(page, ...both);
    t.ok(near(upper, cbB, 8) && !isRed(upper), `where they overlap the later picture is on top (${upper})`);
    await shot(page, 'two-pictures');
    await page.evaluate((b) => window.__sculpt.reference.board.setLook(b, { blend: 'multiply' }), ids.b);
    await page.waitForTimeout(3000);
    const stacked = await sample(page, ...both);
    t.ok(near(stacked, cbA.map((v, k) => Math.round((v * cbB[k]) / 255)), 6), `a Multiply picture blends with the one below it (${cbA} x ${cbB} = ${stacked})`);

    // Five pictures: the topmost four are blended.
    await page.evaluate(() => window.__sculpt.reference.board.clear());
    await openPanel(page);
    const cols = ['#d02020', '#20a020', '#2030d0', '#d0c020', '#c020c0'];
    for (let i = 0; i < 5; i++) await addFiles(page, [{ name: `f${i}.png`, mimeType: 'image/png', buffer: await two(cols[i], cols[i]) }]);
    await openPanel(page, false);
    await page.evaluate(() => {
      const { board } = window.__sculpt.reference;
      for (let i = 0; i < 5; i++) board.putInView(board.list().find((x) => x.name === `f${i}.png` || x.name === `f${i}`).id, { x: -0.4 + i * 0.2, y: -0.33, w: 0.17 });
      board.setArranging(false);
    });
    await page.waitForFunction(() => window.__sculpt.viewer.overlayCount() === 4, null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(3000);
    const five = await page.evaluate(() => ({ drawn: window.__sculpt.reference.view.describe().pictures.map((p) => p.drawn).join(','), n: window.__sculpt.viewer.overlayCount() }));
    t.eq(five.drawn, 'none,over,over,over,over', 'with five pictures in the view the topmost four are blended');
    t.eq(five.n, 4, 'and the viewer blends four');
    const g5 = await page.evaluate(() => window.__sculpt.reference.view.picturesInView().map((p) => [p.left + p.width / 2, p.top + p.height / 2]));
    const got5 = [];
    for (const g of g5) got5.push(await sample(page, g[0], g[1]));
    t.ok(!isRed(got5[0]) && isRed(got5[1]) === false && got5[1][1] > 120 && isBlue(got5[2]), `the lowest is not drawn, the other four are (${JSON.stringify(got5)})`);
    await page.evaluate(() => window.__sculpt.reference.board.clear());
    await page.waitForTimeout(400);
    t.eq(await page.evaluate(() => window.__sculpt.viewer.overlayCount()), 0, 'with none in the view no slot is in use');

    t.ok(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  },

  // refBlendEdges: a picture lines up with its frame at device scale 1 and 2, and with the render
  // scale lowered (what adaptive quality does while drawing): just inside each edge is the picture,
  // just outside is not.
  async refBlendEdges(page, base, t) {
    const errors = [];
    for (const scale of [1, 2]) {
      const ctx = await page.context().browser().newContext({ viewport: { width: 1180, height: 820 }, deviceScaleFactor: scale });
      try {
        const p = await ctx.newPage();
        p.on('pageerror', (e) => errors.push(String(e)));
        await openSculpt(p, base, '&q=low');
        await p.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 30_000 });
        await openPanel(p);
        const green = Buffer.from(
          await p.evaluate(() => {
            const c = document.createElement('canvas');
            c.width = 300;
            c.height = 200;
            const x = c.getContext('2d');
            x.fillStyle = '#00c800';
            x.fillRect(0, 0, 300, 200);
            return c.toDataURL('image/png').split(',')[1];
          }),
          'base64',
        );
        await addFiles(p, [{ name: 'edge.png', mimeType: 'image/png', buffer: green }]);
        await openPanel(p, false);
        await p.evaluate(() => {
          const { board } = window.__sculpt.reference;
          board.putInView(board.list()[0].id, { x: -0.42, y: -0.2, w: 0.23 });
          board.setArranging(true);
        });
        await p.waitForTimeout(700);
        const isGreen = ([r, g, b]) => g > 150 && r < 60 && b < 60;
        const check = async (label) => {
          const f = await p.evaluate(() => {
            const r = document.querySelector('.ref-frame').getBoundingClientRect();
            return { l: r.left, t: r.top, r: r.right, b: r.bottom };
          });
          const mx = (f.l + f.r) / 2;
          const my = (f.t + f.b) / 2;
          const at = (x, y) => sample(p, x, y);
          const m = 1.5;
          const inside = [await at(f.l + m, my), await at(f.r - m, my), await at(mx, f.t + m), await at(mx, f.b - m)];
          const outside = [await at(f.l - m, my), await at(f.r + m, my), await at(mx, f.t - m), await at(mx, f.b + m)];
          t.ok(inside.every(isGreen), `${label}: just inside each edge of the frame is the picture (${JSON.stringify(inside)})`);
          t.ok(outside.every((c) => !isGreen(c)), `${label}: just outside each edge it is not (${JSON.stringify(outside)})`);
        };
        await check(`device scale ${scale}`);
        await p.evaluate(() => window.__sculpt.reference.board.setArranging(false));
        if (scale === 2) {
          // The render scale lowered, as adaptive quality does while drawing.
          const ratios = await p.evaluate(async () => {
            const v = window.__bozzetto;
            const c = v.renderer.domElement;
            const full = c.width / c.clientWidth;
            v.adaptive.apply(6);
            await new Promise((r) => setTimeout(r, 500));
            return { full, low: c.width / c.clientWidth };
          });
          t.ok(ratios.low < ratios.full, `adaptive quality lowers the render scale (${ratios.full} to ${ratios.low})`);
          await p.evaluate(() => window.__sculpt.reference.board.setArranging(true));
          await p.waitForTimeout(400);
          await check(`render scale ${ratios.low}`);
        }
      } finally {
        await ctx.close();
      }
    }
    t.ok(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  },

  // refRotate: a picture in the view turns. The knob outside its top right corner turns it about its centre
  // (the turn is stored in the place, the viewer draws it turned, with the model around it worked as before),
  // snapping to quarter turns within 4 degrees and to 15 degree steps with Shift; a double tap on it sets it
  // upright. Rotate 90 in the row turns a quarter each tap and the row stays level. Two fingers twist as they
  // scale. A corner resize keeps the opposite corner. A press just outside a turned edge but inside the
  // unturned box is not on the picture. A place without a turn is upright. Turning builds nothing.
  async refRotate(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1180, height: 820 });
    await openForInput(page, base);
    await page.evaluate(() => {
      window.__sculpt.viewer.setAntialias('always');
      window.__sculpt.viewer.setAO({ enabled: false });
    });
    const id = await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 400;
      c.height = 300;
      const g = c.getContext('2d');
      g.fillStyle = '#d02020';
      g.fillRect(0, 0, 200, 300);
      g.fillStyle = '#2040d0';
      g.fillRect(200, 0, 200, 300);
      const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
      const { board } = window.__sculpt.reference;
      const item = await board.add(blob, 'turn');
      board.putInView(item.id, { x: 0.3, y: 0.05, w: 0.28 });
      board.setLook(item.id, { blend: 'normal', opacity: 1 });
      board.setArranging(true);
      return item.id;
    });
    await page.waitForSelector('.ref-frame__rotate', { timeout: 10_000 });
    await page.waitForTimeout(600);

    const placeNow = () => page.evaluate((id) => window.__sculpt.reference.board.get(id).place, id);
    const rotNow = async () => (await placeNow()).rotation ?? 0;
    const pic = () =>
      page.evaluate(() => {
        const p = window.__sculpt.reference.view.picturesInView()[0];
        return { left: p.left, top: p.top, width: p.width, height: p.height, rotation: p.rotation };
      });
    const turnPt = (p, lx, ly) => {
      const a = (p.rotation * Math.PI) / 180;
      return [p.left + p.width / 2 + Math.cos(a) * lx - Math.sin(a) * ly, p.top + p.height / 2 + Math.sin(a) * lx + Math.cos(a) * ly];
    };
    const centreOfEl = (sel) =>
      page.evaluate((s) => {
        const r = document.querySelector(s).getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      }, sel);
    const counters = () => page.evaluate(() => { const c = window.__bozzetto.counters; return c.nodeBuilds + c.programs + c.pipelines; });
    const near = (a, b, tol) => Math.abs(a - b) <= tol;
    /** Drag the knob so the pointer's angle about the picture's centre moves by this many degrees. */
    const dragKnob = async (deg, { shift = false } = {}) => {
      const p = await pic();
      const c = [p.left + p.width / 2, p.top + p.height / 2];
      const k = await centreOfEl('.ref-frame__rotate');
      const r = Math.hypot(k[0] - c[0], k[1] - c[1]);
      const a0 = Math.atan2(k[1] - c[1], k[0] - c[0]);
      await page.mouse.move(k[0], k[1]);
      await page.mouse.down();
      if (shift) await page.keyboard.down('Shift');
      for (let s = 1; s <= 8; s++) {
        const a = a0 + ((deg * Math.PI) / 180) * (s / 8);
        await page.mouse.move(c[0] + Math.cos(a) * r, c[1] + Math.sin(a) * r);
      }
      if (shift) await page.keyboard.up('Shift');
      await page.mouse.up();
      await page.waitForTimeout(120);
    };

    // The knob: named, a finger's size, outside the top right corner and clear of that corner's mark.
    const knob = await page.evaluate(() => {
      const k = document.querySelector('.ref-frame__rotate');
      const ne = document.querySelector('.ref-frame__corner--ne');
      const r = k.getBoundingClientRect();
      const n = ne.getBoundingClientRect();
      const f = document.querySelector('.ref-frame').getBoundingClientRect();
      const d = Math.hypot(r.left + r.width / 2 - (n.left + n.width / 2), r.top + r.height / 2 - (n.top + n.height / 2));
      return { name: k.getAttribute('aria-label'), title: k.title, w: r.width, h: r.height, icon: !!k.querySelector('.fi'), apart: d, outside: r.left + r.width / 2 > f.right && r.top + r.height / 2 < f.top };
    });
    t.ok(knob.name === 'Rotate' && knob.title === 'Rotate' && knob.icon, `the knob is named Rotate and has an icon (${JSON.stringify(knob)})`);
    t.ok(knob.w >= 44 && knob.h >= 44 && knob.outside && knob.apart >= 44, `it is 44px, outside the top right corner and clear of the corner's own mark (${JSON.stringify(knob)})`);
    t.eq(await rotNow(), 0, 'a picture starts upright');
    const reach = await page.evaluate(() => {
      const r = document.querySelector('.ref-frame__rotate').getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return at?.closest('.ref-frame__rotate') ? '' : `${at?.className || at?.tagName}`;
    });
    t.eq(reach, '', 'a press on the knob reaches it (nothing stands over it)');
    await shot(page, 'rotate-knob');

    // Dragging the knob turns the picture, and nothing is built while it does.
    const built0 = await counters();
    await dragKnob(30);
    const r30 = await rotNow();
    t.ok(near(r30, 30, 1.5), `dragging the knob 30 degrees turns the picture 30 degrees (${r30})`);
    t.ok((await page.evaluate(() => document.querySelector('.ref-frame').style.transform)).includes('rotate('), 'the outline and the corners turn with it');
    let p = await pic();
    const sampled = async (lx, ly) => {
      const [x, y] = turnPt(p, lx, ly);
      const c = await sample(page, x, y);
      return c;
    };
    // The drawn picture is turned: its turned corners are the picture, the unturned box's corner is not.
    const inset = 10;
    const hw = p.width / 2;
    const hh = p.height / 2;
    t.ok(isRed(await sampled(-hw + inset, -hh + inset)), 'the turned top left corner of the drawn picture is the picture (red half)');
    t.ok(isBlue(await sampled(hw - inset, -hh + inset)), 'and the turned top right corner is its blue half');
    t.ok(isBlue(await sampled(hw - inset, hh - inset)) && isRed(await sampled(-hw + inset, hh - inset)), 'and the lower corners are as turned');
    const corner = await sample(page, p.left + 4, p.top + 4);
    t.ok(!isRed(corner) && !isBlue(corner), `the unturned box's corner is no longer the picture (${JSON.stringify(corner)})`);
    // The turned edge is smooth: across it, from 4 px outside to 4 px inside, the colour passes through in-between values.
    // The frame is read back once; the profile is taken along the edge's outward normal at three places on it.
    const profiles = await page.evaluate(async ([p, hw, hh]) => {
      const pick = await window.__sculpt.viewer.frameSampler();
      const a = (p.rotation * Math.PI) / 180;
      const turn = (lx, ly) => [p.left + p.width / 2 + Math.cos(a) * lx - Math.sin(a) * ly, p.top + p.height / 2 + Math.sin(a) * lx + Math.cos(a) * ly];
      const nx = -Math.cos(a);
      const ny = -Math.sin(a);
      const out = [];
      for (const f of [-0.4, 0, 0.4]) {
        const [ex, ey] = turn(-hw, hh * f);
        const row = [];
        for (let k = 4; k >= -4; k--) {
          const hex = pick(Math.floor(ex + nx * k) + 0.5, Math.floor(ey + ny * k) + 0.5);
          row.push(hex ? parseInt(hex.slice(3, 5), 16) : -1); // green: the picture's red half has little, the model behind it (here its edge) and the background have much more or about the same as dark
        }
        out.push(row);
      }
      const c = window.__sculpt.viewer.captureCanvas;
      return { out, buffer: [c.width, c.height], css: [c.clientWidth, c.clientHeight], dpr: window.devicePixelRatio };
    }, [p, hw, hh]);
    // A profile steps from the model or background to the picture's own green (about 32); a smooth edge has a value between them.
    const smooth = (row) => {
      const lo = Math.min(...row);
      const hi = Math.max(...row);
      return hi - lo > 60 && row.some((g) => g > lo + 20 && g < hi - 20);
    };
    t.ok(profiles.out.some(smooth), `a turned edge is smoothed, not stepped: green across the edge, outside to inside, ${JSON.stringify(profiles)}`);
    await shot(page, 'rotate-30');

    // The row of buttons stays level and clear of the turned picture.
    const bar = await page.evaluate(() => {
      const b = document.querySelector('.ref-frame__bar').getBoundingClientRect();
      return { w: b.width, h: b.height, l: b.left, t: b.top, r: b.right, b: b.bottom };
    });
    t.ok(near(bar.w, 440, 2) && near(bar.h, 44, 2), `the row stays level (${bar.w} by ${bar.h})`);
    p = await pic();
    const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => turnPt(p, x, y));
    const lowest = Math.max(...corners.map((c) => c[1]));
    const highest = Math.min(...corners.map((c) => c[1]));
    t.ok(bar.t >= lowest - 1 || bar.b <= highest + 1 || (await page.evaluate(() => document.querySelector('.ref-frame__bar').dataset.inside)) === 'true', 'and it stands outside the turned picture (or inside its edge when there is no room)');

    // Snapping: within 4 degrees of a quarter turn it lands on it.
    await dragKnob(58);
    t.eq(await rotNow(), 90, `88 degrees lands on 90 (${await rotNow()})`);
    await dragKnob(40, { shift: true });
    t.eq(await rotNow(), 135, `with Shift the steps are 15 degrees: 130 gives 135 (${await rotNow()})`);
    await dragKnob(-37);
    t.ok(near(await rotNow(), 98, 1.5), `away from a quarter turn it is free (${await rotNow()})`);

    // A single tap leaves it; a double tap sets it upright.
    const k = await centreOfEl('.ref-frame__rotate');
    const before = await rotNow();
    await page.mouse.click(k[0], k[1]);
    await page.waitForTimeout(700);
    t.eq(await rotNow(), before, 'one tap on the knob leaves the turn alone');
    await page.mouse.dblclick(k[0], k[1]);
    await page.waitForTimeout(150);
    t.eq(await rotNow(), 0, 'a double tap sets it back to 0');
    t.ok(!(await placeNow()).rotation, 'and the place carries no turn');

    // Rotate 90 in the row: a quarter clockwise each tap, after Flip.
    const names = await page.evaluate(() => [...document.querySelectorAll('.ref-frame__btn')].map((b) => b.getAttribute('aria-label')).join(','));
    t.eq(names, 'Lock,Fit,Flip,Rotate 90°,Greyscale,Remove from view', 'the row has Rotate 90° after Flip');
    const q = () => page.evaluate(() => document.querySelector('.ref-frame__btn--rotate90').click());
    const seen = [];
    for (let n = 0; n < 4; n++) {
      await q();
      await page.waitForTimeout(80);
      seen.push(await rotNow());
    }
    t.eq(seen.join(','), '90,180,270,0', 'Rotate 90° turns a quarter each tap and comes round to 0');
    await q();
    await page.waitForTimeout(150);
    p = await pic();
    // At a quarter turn the left half (red) is the top half.
    const topHalf = await sample(page, ...turnPt(p, -p.width / 2 + 12, 0));
    const bottomHalf = await sample(page, ...turnPt(p, p.width / 2 - 12, 0));
    t.ok(isRed(topHalf) && isBlue(bottomHalf), `at 90 the picture's left half is drawn on top (${JSON.stringify([topHalf, bottomHalf])})`);
    await shot(page, 'rotate-90');
    await page.evaluate((id) => window.__sculpt.reference.view.setRotation(id, 0), id);

    // Two fingers twist as they scale, about their middle.
    const touch = (type, pid, x, y) =>
      page.evaluate(([type, pid, x, y]) => {
        const f = document.querySelector('.ref-frame');
        f.dispatchEvent(new PointerEvent(type, { pointerId: pid, pointerType: 'touch', isPrimary: pid === 1, clientX: x, clientY: y, bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
      }, [type, pid, x, y]);
    const twist = async (deg, scale) => {
      const q0 = await pic();
      const c = [q0.left + q0.width / 2, q0.top + q0.height / 2];
      const d = 90;
      await touch('pointerdown', 1, c[0] - d, c[1]);
      await touch('pointerdown', 2, c[0] + d, c[1]);
      for (let s = 1; s <= 6; s++) {
        const a = ((deg * Math.PI) / 180) * (s / 6);
        const e = d * (1 + (scale - 1) * (s / 6));
        await touch('pointermove', 1, c[0] - Math.cos(a) * e, c[1] - Math.sin(a) * e);
        await touch('pointermove', 2, c[0] + Math.cos(a) * e, c[1] + Math.sin(a) * e);
      }
      await touch('pointerup', 1, c[0], c[1]);
      await touch('pointerup', 2, c[0], c[1]);
      await page.waitForTimeout(100);
      return { before: q0, after: await pic() };
    };
    const tw = await twist(35, 1.25);
    t.ok(tw.after.rotation > 28 && tw.after.rotation < 36, `a twist of 35 degrees turns the picture (${tw.after.rotation})`);
    t.ok(near(tw.after.width / tw.before.width, 1.25, 0.03), `while it scales (${tw.after.width / tw.before.width})`);
    t.ok(near(tw.after.left + tw.after.width / 2, tw.before.left + tw.before.width / 2, 2), 'about the fingers middle (here the centre)');
    await page.evaluate((id) => window.__sculpt.reference.view.setRotation(id, 0), id);
    await page.waitForTimeout(100);
    const tw2 = await twist(89, 1);
    t.eq(tw2.after.rotation, 90, `a twist within a few degrees of a quarter turn lands on it (${tw2.after.rotation})`);
    const pin = await twist(2, 1.1);
    t.ok(near(pin.after.rotation, 90, 0.001), 'a plain pinch with a little wobble does not turn the picture');
    t.eq(await counters(), built0, 'turning builds nothing: not by the knob, the quarter turns or a twist');

    // Resizing a turned picture keeps the opposite corner where it was, in the turned frame.
    await page.evaluate((id) => {
      const { board, view } = window.__sculpt.reference;
      view.setRotation(id, 30);
    }, id);
    await page.waitForTimeout(150);
    p = await pic();
    const nw0 = turnPt(p, -p.width / 2, -p.height / 2);
    const se0 = await centreOfEl('.ref-frame__corner--se');
    const a30 = (30 * Math.PI) / 180;
    await page.mouse.move(se0[0], se0[1]);
    await page.mouse.down();
    for (let s = 1; s <= 6; s++) await page.mouse.move(se0[0] + Math.cos(a30) * 12 * s, se0[1] + Math.sin(a30) * 12 * s);
    await page.mouse.up();
    await page.waitForTimeout(120);
    const p2 = await pic();
    const nw1 = turnPt(p2, -p2.width / 2, -p2.height / 2);
    t.ok(p2.width > p.width + 40 && p2.rotation === 30, `the corner drag sizes the turned picture (${p.width} to ${p2.width}) and keeps its turn`);
    t.ok(near(nw0[0], nw1[0], 1.5) && near(nw0[1], nw1[1], 1.5), `the opposite corner stays put (${nw0.map(Math.round)} then ${nw1.map(Math.round)})`);

    // A press inside the unturned box but outside the turned edge is not on the picture.
    p = await pic();
    const out = [p.left + 6, p.top + 6];
    const inn = turnPt(p, 0, 0);
    const hit = await page.evaluate(([o, i]) => ({ out: !!document.elementFromPoint(o[0], o[1])?.closest('.ref-frame'), inn: !!document.elementFromPoint(i[0], i[1])?.closest('.ref-frame') }), [out, inn]);
    t.ok(!hit.out && hit.inn, `outside the turned edge (inside the unturned box) the press is not on the picture; inside it is (${JSON.stringify(hit)})`);
    const placeBefore = await placeNow();
    await page.mouse.move(out[0], out[1]);
    await page.mouse.down();
    await page.mouse.move(out[0] + 20, out[1] + 14, { steps: 4 });
    await page.mouse.up();
    await page.waitForTimeout(150);
    t.eq(JSON.stringify(await placeNow()), JSON.stringify(placeBefore), 'and a drag from there leaves the picture where it was');
    // The image under a point follows the turn (what Project reads).
    const at = await page.evaluate(([i, o]) => {
      const v = window.__sculpt.reference.view;
      return { inn: !!v.imageAt(i[0], i[1]), out: !!v.imageAt(o[0], o[1]) };
    }, [inn, out]);
    t.ok(at.inn && !at.out, `the picture under a point is found by its turned shape (${JSON.stringify(at)})`);

    // Fit fits the turned picture's bounds into the view and keeps the turn.
    await page.evaluate(() => document.querySelector('.ref-frame__btn--fit').click());
    await page.waitForTimeout(200);
    const fitted = await page.evaluate(() => {
      const f = document.querySelector('.ref-frame').getBoundingClientRect();
      const v = window.__sculpt.viewer.captureCanvas.getBoundingClientRect();
      return { l: f.left - v.left, r: v.right - f.right, t: f.top - v.top, b: v.bottom - f.bottom };
    });
    t.eq(await rotNow(), 30, 'Fit keeps the turn');
    t.ok(fitted.l > -2 && fitted.r > -2 && fitted.t > -2 && fitted.b > -2 && (fitted.l < 3 || fitted.t < 3), `and the turned bounds fit the view, touching it on one side (${JSON.stringify(fitted)})`);
    await page.evaluate((id) => {
      const { board, view } = window.__sculpt.reference;
      board.setPlace(id, { x: 0.3, y: 0.05, w: 0.28, rotation: 30 });
    }, id);

    // Multiply over the model, arranging off: the turn is drawn the same, unchanged mode.
    await page.evaluate((id) => {
      const { board } = window.__sculpt.reference;
      board.setLook(id, { blend: 'multiply', opacity: 0.8 });
      board.setPlace(id, { x: 0, y: 0, w: 0.5, rotation: 30 });
      board.setArranging(false);
    }, id);
    await page.waitForTimeout(700);
    await shot(page, 'rotate-multiply');
    const mid = await sample(page, ...(await page.evaluate(() => { const r = window.__sculpt.viewer.captureCanvas.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })));
    t.ok(mid.every((v) => v < 255), 'Multiply over the model still darkens it, turned');
    await page.evaluate((id) => window.__sculpt.reference.board.setLook(id, { blend: 'normal', opacity: 1 }), id);

    // Behind: drawn under the model, turned as well.
    await page.evaluate((id) => {
      const { board } = window.__sculpt.reference;
      board.setLook(id, { blend: 'behind', opacity: 1 });
      board.setPlace(id, { x: 0.3, y: 0.05, w: 0.28, rotation: 30 });
    }, id);
    await page.waitForTimeout(700);
    p = await pic();
    t.ok(isRed(await sample(page, ...turnPt(p, -p.width / 2 + 10, -p.height / 2 + 10))) && isBlue(await sample(page, ...turnPt(p, p.width / 2 - 10, -p.height / 2 + 10))), 'Behind draws the picture turned too');
    const bc = await sample(page, p.left + 4, p.top + 4);
    t.ok(!isRed(bc) && !isBlue(bc), 'and not in the unturned box corner');

    // A place stored before turning existed (no rotation) stands upright.
    await page.evaluate((id) => {
      const { board } = window.__sculpt.reference;
      board.setLook(id, { blend: 'normal' });
      board.setPlace(id, { x: 0.3, y: 0.05, w: 0.28 });
      board.setArranging(true);
    }, id);
    await page.waitForTimeout(400);
    t.eq((await pic()).rotation, 0, 'a place without a turn loads upright');
    t.eq(await page.evaluate(() => document.querySelector('.ref-frame').style.transform), '', 'with no turn on its frame');
    await page.evaluate((id) => window.__sculpt.reference.board.setPlace(id, { x: 0.3, y: 0.05, w: 0.28, rotation: 450 }), id);
    t.eq(await rotNow(), 90, 'a turn is held to 0..360 (450 is 90)');

    // The row fits an iPad held upright.
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.waitForTimeout(500);
    await page.evaluate((id) => window.__sculpt.reference.board.setPlace(id, { x: 0, y: 0, w: 0.5, rotation: 30 }), id);
    await page.waitForTimeout(300);
    const fit = await page.evaluate(() => {
      const b = document.querySelector('.ref-frame__bar').getBoundingClientRect();
      return { l: b.left, r: b.right, w: innerWidth };
    });
    t.ok(fit.l >= 0 && fit.r <= fit.w, `at 768 wide the row of six buttons and Opacity fits (${JSON.stringify(fit)})`);
    t.ok(errors.length === 0, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  },
};
