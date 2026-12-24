// A saved picture is smoothed, in Stage and out of it: sixteen samples are drawn, each at an offset
// of its own, and their average is what is read. The average waits a frame to be read, and nothing
// that comes in that frame may take its place with a plain one: not the spots' lamps coming back
// after the picture, and not the pointer moving over the view.
import { openForInput } from './smoke.mjs';

/** Save image's picture and the plain frame, both at the view's size: how many pixels the smoothing changed. */
const smoothed = (page) =>
  page.evaluate(async () => {
    const { viewer: v } = window.__sculpt;
    const canvas = v.captureCanvas;
    const { width, height } = canvas;
    const pixels = (source) => {
      const ctx = Object.assign(document.createElement('canvas'), { width, height }).getContext('2d', { willReadFrequently: true });
      ctx.drawImage(source, 0, 0);
      return ctx.getImageData(0, 0, width, height).data;
    };
    v.setAntialias('off');
    await v.whenFramesDrawn(2);
    // The canvas is read in the same task as it is drawn in: it may be cleared after.
    v.renderOnce();
    const plain = pixels(canvas);
    const picture = await createImageBitmap(await v.captureStill(v.renderer.getPixelRatio()));
    const smooth = pixels(picture);
    let changed = 0;
    for (let i = 0; i < plain.length; i += 4) if (Math.max(...[0, 1, 2].map((k) => Math.abs(plain[i + k] - smooth[i + k]))) > 8) changed++;
    return { picture: `${picture.width}x${picture.height}`, view: `${width}x${height}`, changed };
  });

/**
 * What the canvas held as each picture was read, an image and then a thumbnail: the frame's mode and how many
 * samples it is divided by. `moving`: the pointer moves over the view as soon as the sixteen are drawn.
 */
const reads = (page, moving) =>
  page.evaluate(async (moving) => {
    const { viewer: v } = window.__sculpt;
    const { renderOnce, endReadback } = v;
    const got = [];
    let last = '';
    let moved = false;
    v.renderOnce = function () {
      renderOnce.call(this);
      last = `${this.accumulate.mode} ${this.aaCountU.value}`;
      if (!moving || moved || this.accumulate.mode !== 'hold') return;
      moved = true;
      this.captureCanvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerId: 1, pointerType: 'mouse', clientX: 300, clientY: 200 }));
    };
    v.endReadback = function () {
      if (this.readbackHold) got.push(moved ? `${last}, moved` : last);
      endReadback.call(this);
    };
    try {
      await v.captureStill(v.renderer.getPixelRatio());
      moved = false;
      await v.captureThumbnail();
    } finally {
      delete v.renderOnce;
      delete v.endReadback;
    }
    return got.join('; ');
  }, moving);

export const suites = {
  async stageStill(page, base, t) {
    await page.setViewportSize({ width: 700, height: 500 });
    await openForInput(page, base);
    for (const where of ['Sculpt', 'Stage']) {
      if (where === 'Stage') {
        await page.evaluate(() => window.__sculpt.stage.enter());
        await page.waitForTimeout(500);
      }
      const s = await smoothed(page);
      t.ok(s.picture === s.view && s.changed > 150, `${where}: a saved image is smoothed (${JSON.stringify(s)})`);
      t.eq(await reads(page, false), 'hold 16; hold 16', `${where}: an image and a thumbnail are read from their sixteen samples`);
      t.eq(await reads(page, true), 'hold 16, moved; hold 16, moved', `${where}: and still are with the pointer moving over the view`);
    }
  },
};
