// The hip box is level: the pelvis's frame is the figure's frame, upright on
// every figure, the block presets and the mannequins alike.
//
// The owner, 2026-12-10: the hip box on the mannequins was rotated way too
// much in the default pose. glTF stores joints, not bone tails, and the rig
// reader derived the pelvis's tail from the spine joint - which sits forward
// of the hip centre line - pitching the figure's frame, and the hip box, the
// part highlight and the turn gizmo with it, 10 to 24 degrees on the four
// mannequins. The root's tail is now a step along the bone's own axis, the
// direction the file itself carries and the one the Blender rig sets
// (tools/build-mannequins.py): "The root points straight up, as the app's own
// rig does, whatever the spine above it leans."

import { openArmature } from './lib.mjs';

const wait = (page, ms) => page.waitForTimeout(ms);

async function boot(page, base) {
  await page.setViewportSize({ width: 1180, height: 820 });
  await openArmature(page, base);
  await wait(page, 600);
}

/** The box's own axes in the world, off rootBoxMatrix, as angles from the world axes. */
const boxTilt = (page) =>
  page.evaluate(() => {
    const arm = window.__armature.armature;
    const m = new (arm.root.matrixWorld.constructor)();
    const ok = arm.rootBoxMatrix(m);
    const e = m.elements; // column-major: each column is one of the box's axes in the world
    const len = (a) => Math.hypot(a[0], a[1], a[2]);
    const ang = (v, from) => Math.acos(Math.min(1, Math.max(-1, v / len(from)))) * (180 / Math.PI);
    return {
      ok,
      pitch: ang(e[5], [e[4], e[5], e[6]]), // the box's Y against world up
      roll: ang(e[0], [e[0], e[1], e[2]]), // the box's X against world X
    };
  });

async function armatureHipFrame(page, base, t) {
  await boot(page, base);
  const level = async (label) => {
    const f = await boxTilt(page);
    t.ok(f.ok && f.pitch < 0.5 && f.roll < 0.5, `${label}: the hip box is level in the default pose (${f.pitch.toFixed(1)} degrees of pitch, ${f.roll.toFixed(1)} of roll)`);
  };
  const use = async (id) => {
    await page.evaluate((fig) => window.__armature.figure(fig), id);
    await page.waitForFunction((fig) => window.__armature.armature.rig.id === fig, id, { timeout: 60_000 });
    await wait(page, 300);
  };
  // The page opens on the mannequin of mode.ts DEFAULT_FIGURE, the figure the
  // owner's screenshot showed; then a block preset, which the fix must leave
  // alone, then the rest of the mannequins.
  await level('the default figure');
  await use('placeholder-male');
  await level('the block figure');
  for (const fig of ['mannequin-female-realistic', 'mannequin-male-stylized', 'mannequin-female-stylized']) {
    await use(fig);
    await level(fig);
  }
}

export const suites = { armatureHipFrame };