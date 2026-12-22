// Work that must not be lost by a save or an open: each suite is one way it was.
//
// - savedWorkOpening: while a scene opens or starts, the new geometry is on screen before the rest
//   of it is (the autosave's slot is cleared, the armature loads). A save in that window goes to the
//   scene on screen, never over the project of the scene before it, and the opened scene is then
//   the autosave's.
// - savedWorkLoading: a save made before Armature has loaded, or after its load failed, carries the
//   scene's armature all the same.
// - savedWorkModel: an armature made from a rigged .glb cannot travel in a scene yet. A save says
//   so, the armature goes on counting as work that is only here, and opening the project again
//   keeps the model.
// - savedWorkOldRecord: a scene saved by a build from before armatures were saved with the scene says
//   nothing of its armature, so that armature is asked about before it is replaced.
// - savedWorkQueue: an armature in the scene writes nothing by standing there. It wrote its figure mark
//   on every frame, and a save, the one of a page that closes too, waited behind all of them.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openSculpt } from './lib.mjs';
import { armatureRec, gallery, goKey, openCard, patchArmature, read, saveToLibrary, sculptUp, show, status } from './sceneState.mjs';
import { fakeProjects } from './smoke.mjs';

const TEMPLATE = '#landing-grid .card--scene[data-project="tpl"]';

/** Every script the page asks for goes by here, and the one that holds Armature's own code (armature/mode.ts) by `then`. */
const SCRIPTS = '**/assets/*.js';
const onArmatureCode = (page, then) =>
  page.route(SCRIPTS, async (route) => {
    const response = await route.fetch();
    if ((await response.text()).includes('__armatureMount')) return then(route, response);
    return route.fulfill({ response });
  });

/** A page of the owner's, with the owner tools' routes stood in for by fakeProjects. */
async function owner(page) {
  const ctx = await page.context().browser().newContext({ viewport: { width: 1000, height: 700 }, serviceWorkers: 'block' });
  const fake = fakeProjects();
  await ctx.route(fake.serves, fake.handle);
  const p = await ctx.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  return { ctx, fake, p, errors };
}

/** The scene on screen as .bozz bytes, in base64. */
const packed = (p) =>
  p.evaluate(async () => {
    const buf = new Uint8Array(await window.__sculpt.file.pack());
    let bin = '';
    for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(bin);
  });

/** What a project's file on the server holds: how many objects, and its armature's posed parts and figure. */
const stored = (p, fake, id) =>
  p.evaluate(async (b64) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const rec = await window.__sculpt.file.unpack(bytes.buffer);
    const arm = rec.armature ?? null;
    return { objects: rec.meshes.length, armature: arm ? { preset: arm.state.preset, posed: Object.keys(arm.state.pose ?? {}).length } : null };
  }, fake.projects.get(id).file.toString('base64'));

/** Go to an address of Sculpt's, saying Replace to the question it may ask first. */
async function openAddress(p, url) {
  await p.goto(url, { waitUntil: 'domcontentloaded' });
  for (let i = 0; i < 600; i++) {
    const at = await p.evaluate(() => (document.querySelector('.bz-ask-yes')?.click(), !!window.__sculpt)).catch(() => false);
    if (at) break;
    await p.waitForTimeout(250);
  }
  await sculptUp(p);
}

const linkOf = (p) => p.evaluate(() => window.__sculpt.fileActions.link?.id ?? null);

/** Pose the armature, so that there is something of it to lose, and let its own record be written. */
async function pose(p) {
  await goKey(p, 'Armature');
  await p.evaluate(async () => {
    window.__armature.turn('upperarm.L', 30, 0, -40);
    window.__armature.commit();
    await window.__armature.save();
  });
  await goKey(p, 'Sculpt');
}

/** Fields of the autosave's status taken away, as a build from before them wrote it. */
const withoutStatus = (p, fields) =>
  p.evaluate(
    (names) =>
      new Promise((ok, fail) => {
        const r = indexedDB.open('bozzetto-sculpt');
        r.onerror = () => fail(r.error);
        r.onsuccess = () => {
          const db = r.result;
          const tx = db.transaction('scene', 'readwrite');
          const st = tx.objectStore('scene');
          const g = st.get('currentStatus');
          g.onsuccess = () => {
            const rec = { ...g.result };
            for (const n of names) delete rec[n];
            st.put(rec, 'currentStatus');
          };
          tx.oncomplete = () => {
            db.close();
            ok(null);
          };
        };
      }),
    fields,
  );

export const suites = {
  async savedWorkOpening(page, base, t) {
    const { ctx, fake, p, errors } = await owner(page);
    try {
      await openSculpt(p, base, '&q=low');
      // The scene to open: two objects.
      await p.evaluate(() => window.__sculpt.session.addPrimitive('cube'));
      const other = await packed(p);
      await openSculpt(p, base, '&q=low&fresh=1');
      await p.evaluate(async () => {
        await window.__sculpt.fileActions.newScene({ sphere: true });
        window.__sculpt.fileActions.rename('Study A');
      });
      await saveToLibrary(p);
      const idA = await linkOf(p);
      const before = fake.projects.get(idA).file;
      t.eq((await stored(p, fake, idA)).objects, 1, 'project A is saved with its one object');

      // Open another scene, with the clearing of the autosave held, as a big write in flight holds it.
      const mid = await p.evaluate(async (b64) => {
        const { fileActions, persist, session } = window.__sculpt;
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        const idle = persist.idle.bind(persist);
        let release;
        const gate = new Promise((r) => (release = r));
        persist.idle = async () => {
          await gate;
          await idle();
        };
        const opening = fileActions.replaceWith(bytes.buffer);
        for (let i = 0; i < 200 && session.getMeshes().length !== 2; i++) await new Promise((r) => setTimeout(r, 20));
        const out = { objects: session.getMeshes().length, link: fileActions.link?.id ?? null, name: fileActions.sceneName };
        // Ctrl+S in the window.
        const saving = fileActions.uploadToProjects().then(
          (l) => ({ saved: l.id }),
          (e) => ({ refused: String(e?.message ?? e) }),
        );
        await new Promise((r) => setTimeout(r, 1500));
        release();
        persist.idle = idle;
        await opening;
        return { ...out, ...(await saving) };
      }, other);
      t.eq(mid.objects, 2, 'the opened scene is on screen while the rest of the open waits');
      t.ok(mid.link === null && mid.name !== 'Study A', `it is nobody's project from the moment it is on screen (${show(mid)})`);
      t.ok(mid.saved !== idA, `a save in that window does not go to the project of the scene before (${show(mid)})`);
      t.ok(before.equals(fake.projects.get(idA).file), 'whose file on the server is what it was');
      const kept = mid.saved ? await stored(p, fake, mid.saved) : null;
      t.ok(!mid.saved || kept.objects === 2, `the save holds the scene on screen (${show(kept)})`);

      // Opened, it is what the autosave has.
      const written = await p.evaluate(async (b64) => {
        const { fileActions, persist, session } = window.__sculpt;
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await fileActions.replaceWith(bytes.buffer);
        await persist.settle();
        return session.getMeshes().length;
      }, other);
      const st = await status(p);
      t.ok(written === 2 && !!st && !st.project, `an opened scene is autosaved as itself (${show(st)})`);

      // New scene, with an armature that takes its time to go.
      await openAddress(p, `${base}/?sculpt=1&q=low&project=${encodeURIComponent(idA)}`);
      await pose(p);
      await saveToLibrary(p);
      const withArm = fake.projects.get(idA).file;
      const fresh = await p.evaluate(async () => {
        const { fileActions, armature, session } = window.__sculpt;
        const remove = armature.remove.bind(armature);
        let release;
        const gate = new Promise((r) => (release = r));
        armature.remove = async () => {
          await gate;
          return remove();
        };
        const starting = fileActions.newScene();
        const out = { objects: session.getMeshes().length, link: fileActions.link?.id ?? null };
        const saving = fileActions.uploadToProjects().then(
          (l) => ({ saved: l.id }),
          (e) => ({ refused: String(e?.message ?? e) }),
        );
        await new Promise((r) => setTimeout(r, 1500));
        release();
        armature.remove = remove;
        await starting;
        return { ...out, ...(await saving) };
      });
      t.ok(fresh.objects === 0 && fresh.link === null, `a new scene is nobody's project from its first moment (${show(fresh)})`);
      t.ok(fresh.saved !== idA && withArm.equals(fake.projects.get(idA).file), `and a save while the old armature goes leaves project A as it was (${show(fresh)})`);
      t.eq(errors.length, 0, `no page error (${errors.join(' | ')})`);
    } finally {
      await ctx.close();
    }
  },

  async savedWorkLoading(page, base, t) {
    const { ctx, fake, p, errors } = await owner(page);
    try {
      await openSculpt(p, base, '&q=low');
      await pose(p);
      await p.evaluate(() => window.__sculpt.fileActions.rename('With armature'));
      await saveToLibrary(p);
      const id = await linkOf(p);
      const first = await stored(p, fake, id);
      t.ok((first.armature?.posed ?? 0) >= 1, `the scene is saved with its posed armature (${show(first)})`);
      await p.evaluate(() => window.__sculpt.persist.settle());

      const saveNow = () =>
        p.evaluate(() =>
          window.__sculpt.fileActions.uploadToProjects().then(
            (l) => ({ saved: l.id }),
            (e) => ({ refused: String(e?.message ?? e) }),
          ),
        );

      // Reloaded, and saved while Armature's code is still on its way.
      let release;
      const gate = new Promise((r) => (release = r));
      await onArmatureCode(p, async (r, response) => {
        await gate;
        await r.fulfill({ response });
      });
      await openAddress(p, `${base}/?sculpt=1&q=low`);
      const early = await saveNow();
      const during = await stored(p, fake, id);
      t.ok(!(await p.evaluate(() => !!window.__armature)), 'Armature has not loaded when the save is made');
      t.ok(early.saved === id && during.armature?.posed === first.armature.posed, `a save before it has loaded keeps the armature in the project (${show({ early, during })})`);
      release();
      await p.waitForFunction(() => !!window.__armature, null, { timeout: 90_000 });
      await p.unroute(SCRIPTS);

      // Reloaded, and the code does not come at all.
      await onArmatureCode(p, (r) => r.abort('failed'));
      await openAddress(p, `${base}/?sculpt=1&q=low`);
      await p.waitForFunction(() => [...document.querySelectorAll('.sculpt-toast')].some((e) => /Armature could not be loaded/.test(e.textContent)), null, { timeout: 60_000 });
      const failed = await saveNow();
      const after = await stored(p, fake, id);
      t.ok(failed.saved === id && after.armature?.posed === first.armature.posed, `nor does a save after its load failed drop it (${show({ failed, after })})`);
      t.eq((await armatureRec(p))?.posed, first.armature.posed, 'and the device still has it');

      // Opened from the project, with the code still not coming.
      await openAddress(p, `${base}/?sculpt=1&q=low&project=${encodeURIComponent(id)}`);
      await p.waitForFunction(() => [...document.querySelectorAll('.sculpt-toast')].some((e) => /Armature could not be loaded/.test(e.textContent)), null, { timeout: 60_000 });
      await p.evaluate(() => window.__sculpt.session.addPrimitive('cube'));
      const opened = await saveNow();
      const last = await stored(p, fake, id);
      t.ok(opened.saved === id && last.objects === 2 && last.armature?.posed === first.armature.posed, `the same for a project opened that way (${show({ opened, last })})`);
      await p.unroute(SCRIPTS);
      t.eq(errors.length, 0, `no page error (${errors.join(' | ')})`);
    } finally {
      await ctx.close();
    }
  },

  async savedWorkModel(page, base, t) {
    const { ctx, fake, p, errors } = await owner(page);
    try {
      await openSculpt(p, base, '&q=low');
      const template = Buffer.from(await packed(p), 'base64');
      fake.add({ id: 'tpl', title: 'Head', mode: 'scene', visibility: 'public' });
      Object.assign(fake.projects.get('tpl'), { file: template, scene: { objects: 1, tris: 1000, bytes: template.length } });
      await goKey(p, 'Armature');
      const glb = readFileSync(resolve('tools/test-figure.glb')).toString('base64');
      await p.evaluate(async (b64) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await window.__armature.loadModel(new File([bytes], 'knight.glb', { type: 'model/gltf-binary' }));
        await window.__armature.save();
      }, glb);
      t.eq(await p.evaluate(() => window.__armature.modelName()), 'knight.glb', 'the armature is a model read from a file');
      await goKey(p, 'Sculpt');
      await p.evaluate(() => window.__sculpt.fileActions.rename('Knight'));
      const said = await saveToLibrary(p);
      const id = await linkOf(p);
      const file = await stored(p, fake, id);
      t.eq(file.armature, null, 'the saved scene does not claim to hold an armature it cannot carry');
      t.ok(/knight\.glb/.test(said.text ?? '') && /this device/i.test(said.text ?? ''), `the save says the model stays on this device (${show(said)})`);
      t.ok(await p.evaluate(() => window.__sculpt.fileActions.atRisk()), 'and the scene still has work that is only here');
      await p.evaluate(() => window.__sculpt.persist.settle());

      // Another scene would lose it: asked, and Cancel keeps it.
      const hasModel = async () => (await read(p, 'scene', 'currentArmature'))?.modelName ?? null;
      await gallery(p, base, TEMPLATE);
      const words = await openCard(p, `${TEMPLATE} a.card__thumb`, false);
      t.ok(/armature in progress on this device will be replaced/.test(words ?? ''), `opening another scene asks about the armature (${words})`);
      t.eq(await hasModel(), 'knight.glb', 'Cancel keeps it');

      // The project's own card opens the scene with the model still in it.
      await openCard(p, `#landing-grid .card[data-project="${id}"] a.card__thumb`, true);
      await sculptUp(p);
      await p.waitForFunction(() => !!window.__armature, null, { timeout: 90_000 });
      t.eq(await p.evaluate(() => window.__armature.modelName()), 'knight.glb', "the project's own card brings the model back with the scene");

      // Even where the project has an armature of its own from before the model.
      await p.evaluate(async () => {
        const { fileActions, file } = window.__sculpt;
        const rec = await file.unpack(await file.pack());
        rec.armature = { v: 1, state: { v: 1, preset: 'mannequin-male-realistic', root: { position: [0, 0, 0], quaternion: [0, 0, 0, 1] }, pose: {}, proportions: {} }, units: 'cm' };
        const bytes = await file.packRecord(rec);
        await fileActions.replaceWith(bytes, undefined, { ...fileActions.link });
      });
      t.eq(await p.evaluate(() => window.__armature?.modelName() ?? null), 'knight.glb', 'and the same project opened again in place does not take it away');

      // With no object beside it there is nothing a file could hold: said, not written.
      const alone = await p.evaluate(async () => {
        const { fileActions, session } = window.__sculpt;
        session.clearMeshes();
        return fileActions.pack().then(
          () => 'packed',
          (e) => String(e?.message ?? e),
        );
      });
      t.ok(/knight\.glb/.test(alone), `a scene of that armature alone is refused with the reason (${alone})`);
      t.eq(errors.length, 0, `no page error (${errors.join(' | ')})`);
    } finally {
      await ctx.close();
    }
  },

  async savedWorkQueue(page, base, t) {
    await openSculpt(page, base, '&q=low');
    await pose(page);
    await page.evaluate(() => window.__sculpt.persist.settle());
    const idle = await page.evaluate(async () => {
      const { transaction } = IDBDatabase.prototype;
      let made = 0;
      IDBDatabase.prototype.transaction = function (...args) {
        made++;
        return transaction.apply(this, args);
      };
      let frames = 0;
      for (const until = performance.now() + 3000; performance.now() < until; frames++) {
        window.__sculpt.viewer.invalidate();
        await new Promise((r) => requestAnimationFrame(r));
      }
      IDBDatabase.prototype.transaction = transaction;
      return { frames, made };
    });
    t.ok(idle.frames > 5 && idle.made <= 2, `frames drawn with an armature in the scene leave the store alone (${show(idle)})`);
  },

  async savedWorkOldRecord(page, base, t) {
    const { ctx, fake, p, errors } = await owner(page);
    try {
      await openSculpt(p, base, '&q=low');
      const template = Buffer.from(await packed(p), 'base64');
      fake.add({ id: 'tpl', title: 'Head', mode: 'scene', visibility: 'public' });
      Object.assign(fake.projects.get('tpl'), { file: template, scene: { objects: 1, tris: 1000, bytes: template.length } });
      await pose(p);
      await p.evaluate(() => window.__sculpt.fileActions.rename('Before'));
      await saveToLibrary(p);
      const id = await linkOf(p);
      await p.evaluate(() => window.__sculpt.persist.settle());
      const st = await status(p);
      t.ok(st?.synced === true && st.armatureKept === true, `a save that held the armature says so (${show(st)})`);
      await gallery(p, base, TEMPLATE);
      // As the build before wrote it: the scene saved, with no word of its armature.
      await withoutStatus(p, ['armatureKept']);
      await patchArmature(p, { project: null, synced: null });
      await gallery(p, base, TEMPLATE);
      const words = await openCard(p, `${TEMPLATE} a.card__thumb`, false);
      t.ok(/armature in progress on this device will be replaced/.test(words ?? ''), `an armature the saved scene may not hold is asked about (${words})`);
      t.ok(((await armatureRec(p))?.posed ?? 0) >= 1, 'Cancel keeps it');
      // Its own project, saved since from another device with another armature: nobody asked, so this device's stays.
      await patchArmature(p, { name: 'Only here' });
      await openCard(p, `#landing-grid .card[data-project="${id}"] a.card__thumb`, true);
      await sculptUp(p);
      await p.waitForFunction(() => !!window.__armature, null, { timeout: 90_000 });
      t.eq((await armatureRec(p))?.name, 'Only here', "and opening the scene's own project does not replace it unasked");
      t.eq(errors.length, 0, `no page error (${errors.join(' | ')})`);
    } finally {
      await ctx.close();
    }
  },
};
