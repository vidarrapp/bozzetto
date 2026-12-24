// Which scene is which: a new scene and the armature it must not carry, the armature's Delete, one
// project under one name across the autosave, the device's copy and the library, and the question
// before work is replaced (0.7.31).
//
// sceneState, in the owner's gallery (accounts off, the owner tools' routes stood in for by
// fakeProjects, so Save to library goes up as it does for the owner):
// - the owner's sequence: a scene with an armature saved to the library as "Study 25 November", the
//   gallery shows it once and asks nothing; a template opened from it starts with no armature, none
//   drawn and none kept; the armature card says "the latest pose is on this device" only when it is
//   true (its record has edits its project lacks);
// - a scene with unsaved work, or with an armature no project holds, is asked about, and a Cancel
//   keeps everything as it was;
// - several projects: open one, then another, then a new one - each keeps its own name, objects and
//   armature; a project edited since its save is one card, saying the latest is on this device and
//   opening that copy; saved again, the note goes; a rename reaches the autosave of that project;
// - the armature row's Delete (the trash can on the marked row, and the Delete key): asked first, the
//   scene's armature and the device's record go, the library's armatures are not touched, Undo brings
//   it back as it was and Redo takes it out again, and a reload has none;
// - every way to a new scene starts clean: File > New scene, Create > New scene, Create > Import model.
import { openSculpt, SELECT_ALL } from './lib.mjs';
import { chooseFile, fakeProjects, savedToast } from './smoke.mjs';

const KEYS = { Armature: 'Shift+1', Sculpt: 'Shift+2' };
export const show = (o) => JSON.stringify(o);

const waitHere = (page, name) =>
  page.waitForFunction((n) => document.querySelector('.bz-ws__step[aria-current="step"]')?.textContent === n, name, { timeout: 20_000 });
const armatureUp = (page) =>
  page.waitForFunction(() => !!window.__armature && !window.__armature.isSuspended() && !document.querySelector('.sculpt-toast[data-state="running"]'), null, { timeout: 60_000 });
export async function goKey(page, name) {
  await page.keyboard.press(KEYS[name]);
  await waitHere(page, name);
  if (name === 'Armature') await armatureUp(page);
  await page.waitForTimeout(150);
}

/** One record of the device's store, without its bytes: what a check reads of it. */
export const read = (page, store, key) =>
  page.evaluate(
    ([s, k]) =>
      new Promise((ok) => {
        const r = indexedDB.open('bozzetto-sculpt');
        r.onerror = () => ok(null);
        r.onsuccess = () => {
          const db = r.result;
          const g = db.transaction(s).objectStore(s).get(k);
          g.onerror = () => {
            db.close();
            ok(null);
          };
          g.onsuccess = () => {
            const v = g.result;
            db.close();
            ok(v == null ? null : JSON.parse(JSON.stringify(v, (_k, val) => (ArrayBuffer.isView(val) || val instanceof ArrayBuffer || val instanceof Blob ? undefined : val))));
          };
        };
      }),
    [store, key],
  );
export const armatureRec = async (page) => {
  const r = await read(page, 'scene', 'currentArmature');
  return r ? { name: r.name, project: r.project ?? null, synced: r.synced === true, posed: Object.keys(r.state?.pose ?? {}).length } : null;
};
/** The kept armature goes in the background (the store is shared with the autosave's big writes): wait for it. */
const armatureGone = async (page) => {
  for (let i = 0; i < 60; i++) {
    if ((await armatureRec(page)) === null) return true;
    await page.waitForTimeout(500);
  }
  return false;
};
export const status = (page) => read(page, 'scene', 'currentStatus');
/** Write fields into the kept armature record (a library project it is, say) from a page that does not hold it. */
export const patchArmature = (page, patch) =>
  page.evaluate(
    (p) =>
      new Promise((ok, fail) => {
        const r = indexedDB.open('bozzetto-sculpt');
        r.onerror = () => fail(r.error);
        r.onsuccess = () => {
          const db = r.result;
          const tx = db.transaction('scene', 'readwrite');
          const st = tx.objectStore('scene');
          const g = st.get('currentArmature');
          g.onsuccess = () => {
            const rec = { ...g.result, ...p };
            for (const k of Object.keys(rec)) if (rec[k] === null) delete rec[k];
            st.put(rec, 'currentArmature');
          };
          tx.oncomplete = () => {
            db.close();
            ok(null);
          };
        };
      }),
    patch,
  );

/** File > Save to library, once the sign-in probe has said who is here (the item is not there before). */
export async function saveToLibrary(page) {
  for (let i = 0; i < 60; i++) {
    try {
      await chooseFile(page, 'Save to library');
      return savedToast(page);
    } catch {
      await page.waitForTimeout(500);
    }
  }
  throw new Error('no Save to library item');
}

const scene = (page) =>
  page.evaluate(() => {
    const s = window.__sculpt;
    return { objects: s.session.getMeshes().length, name: s.fileActions.sceneName, link: s.fileActions.link?.id ?? null, search: location.search };
  });
export const hasRow = (page) => page.evaluate(() => !!document.querySelector('.panel--scene [data-role="armature-row"]'));
const asking = (page) => page.evaluate(() => document.querySelector('.bz-ask .bz-ask__card')?.textContent ?? null).catch(() => null);
export const setPanel = (page, id, open) => page.evaluate(([i, o]) => window.dispatchEvent(new CustomEvent('bozzetto:panel-set', { detail: { id: i, open: o } })), [id, open]);

/** The gallery once it has drawn: every card it has, as the page shows them. */
export async function gallery(page, base, last) {
  await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#landing-grid .card--new', { timeout: 30_000 });
  await page.waitForSelector(last, { timeout: 30_000 });
  return cards(page);
}
const cards = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('#landing-grid .card:not(.card--new)')].map((c) => ({
      project: c.dataset.project ?? null,
      kind: c.classList.contains('card--armature') ? 'armature' : c.classList.contains('card--sculpt') ? 'progress' : c.classList.contains('card--scene') ? 'scene' : 'shelf',
      title: c.querySelector('.card__title')?.textContent ?? '',
      note: c.querySelector('.card__note')?.textContent ?? '',
      badge: [...c.querySelectorAll('.card__badge')].map((b) => b.textContent).join('+'),
      href: c.getAttribute('href') ?? c.querySelector('a.card__thumb')?.getAttribute('href') ?? '',
    })),
  );
const titled = (list, title) => list.filter((c) => c.title === title);

/** A click on a card's picture; the question it asks, if any, is read and answered (`answer`: true to go on). */
export async function openCard(page, selector, answer) {
  await page.click(selector);
  let words = null;
  for (let i = 0; i < 12 && !words; i++) {
    await page.waitForTimeout(150);
    words = await asking(page);
    if (!words && /sculpt=1/.test(page.url())) break;
  }
  if (words) await page.click(answer ? '.bz-ask-yes' : '.bz-ask-cancel');
  return words;
}
export const sculptUp = async (page) => {
  await page.waitForFunction(() => !!window.__sculpt, null, { timeout: 180_000 });
  await page.waitForTimeout(400);
};

export const suites = {
  async sceneState(page, base, t) {
    const browser = page.context().browser();
    const errors = [];
    // The template: a scene of its own (a capsule and a cube beside the sphere), made in a context of its own.
    const maker = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    let templateBytes;
    try {
      const m = await maker.newPage();
      await openSculpt(m, base);
      await m.evaluate(() => {
        const s = window.__sculpt.session;
        s.addPrimitive('capsule');
        s.addPrimitive('cube');
      });
      templateBytes = Buffer.from(
        await m.evaluate(async () => {
          const buf = new Uint8Array(await window.__sculpt.file.pack());
          let bin = '';
          for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
          return btoa(bin);
        }),
        'base64',
      );
    } finally {
      await maker.close();
    }

    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    const fake = fakeProjects();
    try {
      await ctx.route(fake.serves, fake.handle);
      fake.add({ id: 'tpl-head', title: 'Head', mode: 'scene', visibility: 'public' });
      Object.assign(fake.projects.get('tpl-head'), { file: templateBytes, scene: { objects: 3, tris: 1000, bytes: templateBytes.length } });
      const TEMPLATE = '#landing-grid .card--scene[data-project="tpl-head"]';
      const p = await ctx.newPage();
      p.on('pageerror', (e) => errors.push(String(e)));

      // --- 1. the owner's sequence ------------------------------------------------------------------------------
      // A scene with an armature (posed, kept), named and saved to the library as "Study 25 November".
      await openSculpt(p, base);
      await goKey(p, 'Armature');
      await p.evaluate(() => {
        window.__armature.turn('upperarm.L', 30, 0, -40);
        window.__armature.commit();
      });
      await p.evaluate(() => window.__armature.save());
      await goKey(p, 'Sculpt');
      await p.evaluate(() => window.__sculpt.fileActions.rename('Study 25 November'));
      const saved = await saveToLibrary(p);
      const idA = await p.evaluate(() => window.__sculpt.fileActions.link?.id ?? null);
      t.ok(saved.state === 'done' && !!idA, `Save to library puts the scene up as a project (${saved.state}, ${idA})`);
      await p.evaluate(() => window.__sculpt.persist.flush());
      const st1 = await status(p);
      t.ok(st1?.synced === true && st1.project?.id === idA && st1.name === 'Study 25 November', `the autosave says it is that project's as saved (${show(st1)})`);

      let list = await gallery(p, base, TEMPLATE);
      t.eq(titled(list, 'Study 25 November').length, 1, `the gallery shows the saved scene once, under the name it was saved with (${list.map((c) => `${c.kind}:${c.title}`).join(' | ')})`);
      t.ok(!list.some((c) => c.kind === 'progress'), 'and no In progress card for it: the project stands for the device copy');
      const own = titled(list, 'Study 25 November')[0];
      t.ok(!/latest/i.test(own.note) && !/Edited|progress/i.test(own.badge), `its card does not say the device has a newer copy (${show(own)})`);

      // The armature: kept on the device, not yet in the library.
      let arm = list.find((c) => c.kind === 'armature');
      t.ok(!!arm && /On this device only/.test(arm.note), `the armature in progress is said to be on this device only (${arm?.note})`);
      // Saved to the library (as the owner's was, "Study 18 November") and unchanged since: no "latest on this device".
      await patchArmature(p, { name: 'Study 18 November', project: { id: 'arm-18', title: 'Study 18 November' }, synced: true });
      list = await gallery(p, base, TEMPLATE);
      arm = list.find((c) => c.kind === 'armature');
      t.ok(arm?.title === 'Study 18 November' && /^In Projects as "Study 18 November"\.$/.test(arm.note), `a saved armature, unchanged since, reads as saved (${show(arm)})`);
      await patchArmature(p, { synced: false });
      list = await gallery(p, base, TEMPLATE);
      arm = list.find((c) => c.kind === 'armature');
      t.ok(/the latest pose is on this device/.test(arm?.note ?? ''), `edited since its save, it says the latest pose is on this device (${arm?.note})`);
      // The project renamed in the library since: the card is called what the project is called now.
      await patchArmature(p, { synced: true });
      await gallery(p, base, TEMPLATE);

      // A new scene from the template, with everything saved: no question, and no armature in it.
      const words1 = await openCard(p, `${TEMPLATE} a.card__thumb`, true);
      t.eq(words1, null, 'a scene and an armature that are saved as they stand: opening a template asks nothing');
      await sculptUp(p);
      await p.waitForTimeout(3500);
      const tpl = await scene(p);
      t.ok(tpl.objects === 3 && tpl.link === null, `the template opens as a copy of its own: three objects, nobody's project (${show(tpl)})`);
      t.ok(!(await p.evaluate(() => !!window.__armature)), 'no Armature was loaded into it');
      await setPanel(p, 'scene', true);
      t.ok(!(await hasRow(p)), 'the Scene panel has no armature row');
      t.eq(await armatureRec(p), null, 'and the device keeps no armature for it: the one from the scene before is gone');

      // --- 2. unsaved work is asked about ----------------------------------------------------------------------------
      const tplState = await p.evaluate(() => JSON.stringify({ objects: window.__sculpt.session.getMeshes().length, search: location.search }));
      await p.evaluate(() => {
        window.__sculpt.session.addPrimitive('torus');
        window.__sculpt.persist.markDirty();
        return window.__sculpt.persist.settle();
      });
      await p.waitForTimeout(300);
      const tplState2 = await p.evaluate(() => { const x = window.__sculpt.persist; return JSON.stringify({ dirty: x.dirty, disabled: x.disabled, saving: x.saving, failures: x.failures, objects: window.__sculpt.session.getMeshes().length, store: localStorage.getItem('bozzetto-device-choice') }); });
      list = await gallery(p, base, TEMPLATE);
      t.ok(list.some((c) => c.kind === 'progress'), `a scene never saved has its In progress card (${show(await status(p))}; ${list.map((c) => `${c.kind}:${c.title}`).join(' | ')}; ${tplState}; ${tplState2})`);
      const words2 = await openCard(p, `${TEMPLATE} a.card__thumb`, false);
      t.ok(/Your work in progress will be replaced\./.test(words2 ?? ''), `and says the work in progress would be replaced (${words2})`);
      t.ok(/\/$|\/\?/.test(p.url()) && !/sculpt=1/.test(p.url()), 'Cancel stays in the gallery');
      const stillThere = await status(p);
      t.ok(!!stillThere && !stillThere.synced, 'and the work is untouched');
      // Create > New scene asks the same, and Cancel keeps it.
      await p.click('#landing-grid .card--new');
      await p.click('.create-overlay [data-kind="sculpt"]');
      await p.waitForSelector('.bz-ask', { timeout: 20_000 });
      t.ok(/will be replaced/.test((await asking(p)) ?? ''), 'Create > New scene asks as well');
      await p.click('.bz-ask-cancel');
      t.ok((await status(p)) !== null, 'and Cancel keeps the scene');

      // --- 3. several projects ------------------------------------------------------------------------------------------
      // Back into the unsaved scene, named and saved as a second project.
      await p.goto(`${base}/?sculpt=1`, { waitUntil: 'domcontentloaded' });
      await sculptUp(p);
      const resumed = await scene(p);
      t.eq(resumed.objects, 4, 'the unsaved scene is resumed from its card address, whole');
      await p.evaluate(() => window.__sculpt.fileActions.rename('Study B'));
      await saveToLibrary(p);
      const idB = await p.evaluate(() => window.__sculpt.fileActions.link?.id ?? null);
      t.ok(!!idB && idB !== idA, `saved, it is a second project (${idB})`);
      await p.evaluate(() => window.__sculpt.persist.flush());
      list = await gallery(p, base, TEMPLATE);
      t.ok(titled(list, 'Study 25 November').length === 1 && titled(list, 'Study B').length === 1 && !list.some((c) => c.kind === 'progress'), `both projects are in the gallery once each, with no In progress card (${list.map((c) => `${c.kind}:${c.title}`).join(' | ')})`);

      // Open the first: its own name, objects and its saved armature (nothing of the second's).
      const words3 = await openCard(p, `#landing-grid .card[data-project="${idA}"] a.card__thumb`, true);
      t.eq(words3, null, 'with the second saved as it stands, opening the first asks nothing');
      await sculptUp(p);
      await p.waitForFunction(() => !!window.__armature, null, { timeout: 60_000 });
      let a = await scene(p);
      t.ok(a.objects === 1 && a.name === 'Study 25 November' && a.link === idA, `the first project opens as itself (${show(a)})`);
      // Empty, or on a slow page the opened scene's own by now: never the second project's.
      const slot = await status(p);
      t.ok(slot === null || slot.project?.id === idA, `opening a library scene clears the old autosave slot (${show(slot)})`);
      const armA = await armatureRec(p);
      t.ok(!!armA && armA.posed >= 1, `its own posed armature came back with the scene (${show(armA)})`);

      // Edited since its save: one card, saying the latest is on this device, and opening that copy.
      await p.evaluate(() => {
        window.__sculpt.session.addPrimitive('cube');
        window.__sculpt.persist.markDirty();
        return window.__sculpt.persist.settle();
      });
      await p.waitForTimeout(300);
      list = await gallery(p, base, TEMPLATE);
      const edited = titled(list, 'Study 25 November');
      t.eq(edited.length, 1, `edited since it was saved, it is still one card (${list.map((c) => `${c.kind}:${c.title}`).join(' | ')})`);
      t.ok(/latest on this device/i.test(edited[0]?.note ?? '') && /sculpt=1$/.test(edited[0]?.href ?? '') && !/project=/.test(edited[0]?.href ?? ''), `which says the latest is on this device and opens that copy (${show(edited[0])})`);
      t.ok(!list.some((c) => c.kind === 'progress'), 'with no second card for the same work');
      const other = titled(list, 'Study B')[0];
      t.ok(!!other && !/latest/i.test(other.note), `the other project does not (${show(other)})`);
      // The newest opens: the autosave, with the cube in it, and no question.
      const words4 = await openCard(p, `#landing-grid .card[data-project="${idA}"] a.card__thumb`, true);
      t.eq(words4, null, 'opening it asks nothing: it is the copy on this device');
      await sculptUp(p);
      a = await scene(p);
      t.ok(a.objects === 2 && a.link === idA, `and it is the newer copy, the cube included (${show(a)})`);
      // The other one, from the library: this one has edits no project holds, so it asks - and a Cancel changes nothing.
      list = await gallery(p, base, TEMPLATE);
      const words5 = await openCard(p, `#landing-grid .card[data-project="${idB}"] a.card__thumb`, false);
      t.ok(/Your work in progress will be replaced\./.test(words5 ?? ''), `opening the other asks, for the cube that only this device has (${words5})`);
      t.eq((await status(p))?.project?.id, idA, 'Cancel keeps it');
      // Saved again, the note goes.
      await p.goto(`${base}/?sculpt=1`, { waitUntil: 'domcontentloaded' });
      await sculptUp(p);
      await saveToLibrary(p);
      await p.evaluate(() => window.__sculpt.persist.flush());
      list = await gallery(p, base, TEMPLATE);
      const again = titled(list, 'Study 25 November')[0];
      t.ok(!!again && !/latest/i.test(again.note) && /project=/.test(again.href), `saved again, it is the project's card as before (${show(again)})`);
      // The second again, then a new scene: every name its own.
      const words6 = await openCard(p, `#landing-grid .card[data-project="${idB}"] a.card__thumb`, true);
      t.eq(words6, null, 'saved as it stands, the other opens without a question');
      await sculptUp(p);
      const b = await scene(p);
      t.ok(b.objects === 4 && b.name === 'Study B' && b.link === idB, `the second project opens as itself (${show(b)})`);
      t.eq(await armatureRec(p), null, 'with no armature of the first one in it');
      await p.evaluate(() => {
        window.__sculpt.persist.markDirty(false);
        return window.__sculpt.persist.flush();
      });

      // A rename in the library reaches the scene that is that project's.
      list = await gallery(p, base, TEMPLATE);
      await p.dblclick(`#landing-grid .card[data-project="${idB}"] .card__title`);
      await p.keyboard.press(SELECT_ALL);
      await p.keyboard.type('Study B renamed');
      await p.keyboard.press('Enter');
      await p.waitForTimeout(800);
      const st2 = await status(p);
      t.ok(st2?.project?.title === 'Study B renamed' && st2.name === 'Study B renamed', `renamed in the gallery, the autosave of that project is called the same (${show(st2?.project)})`);
      await p.goto(`${base}/?sculpt=1`, { waitUntil: 'domcontentloaded' });
      await sculptUp(p);
      t.eq((await scene(p)).name, 'Study B renamed', 'and the scene opens under the new name');

      // Opening another scene in place via FileActions.replaceWith clears the old autosave slot
      // and switches identity so the next autosave writes to the opened scene's slot.
      const packedA = fake.projects.get(idA).file.toString('base64');
      await p.evaluate(
        async ([b64, id]) => {
          const bin = atob(b64);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          await window.__sculpt.fileActions.replaceWith(bytes.buffer, undefined, { id, title: 'Study 25 November' });
        },
        [packedA, idA],
      );
      const switched = await scene(p);
      t.ok(switched.name === 'Study 25 November' && switched.link === idA, `replaceWith switches scene identity (${show(switched)})`);
      t.eq(await status(p), null, 'replaceWith clears the old autosave slot immediately');
      await p.evaluate(() => window.__sculpt.persist.flush());
      const stAfterSwitch = await status(p);
      t.ok(
        stAfterSwitch?.project?.id === idA && stAfterSwitch?.name === 'Study 25 November',
        `the next autosave writes to the opened scene's slot, not the old one (${show(stAfterSwitch)})`,
      );

      // --- 4. the armature's Delete ---------------------------------------------------------------------------------------
      // A scene of its own, with a posed armature.
      const q = await ctx.newPage();
      q.on('pageerror', (e) => errors.push(String(e)));
      await q.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await q.evaluate(() => new Promise((ok) => { const r = indexedDB.deleteDatabase('bozzetto-sculpt'); r.onsuccess = r.onerror = r.onblocked = () => ok(null); }));
      const logs = [];
      q.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') logs.push(m.text().slice(0, 200)); });
      await openSculpt(q, base);
      await goKey(q, 'Armature');
      await q.evaluate(() => {
        window.__armature.turn('thigh.R', -25, 0, 5);
        window.__armature.commit();
      });
      await q.evaluate(() => window.__armature.save());
      await goKey(q, 'Sculpt');
      await setPanel(q, 'scene', true);
      await q.waitForFunction(() => !!document.querySelector('.panel--scene [data-role="armature-row"]'), null, { timeout: 30_000 });
      const posed = await q.evaluate(() => JSON.stringify(window.__armature.state()));
      const posedCount = (await armatureRec(q))?.posed;
      const callsBefore = fake.calls.length;
      const shelfBefore = await q.evaluate(() => new Promise((ok) => { const r = indexedDB.open('bozzetto-sculpt'); r.onsuccess = () => { const g = r.result.transaction('library').objectStore('library').count(); g.onsuccess = () => { r.result.close(); ok(g.result); }; }; }));
      t.ok(!(await q.evaluate(() => !!document.querySelector('.panel--scene [data-role="armature-delete"]'))), 'the armature row has no trash can until it is marked');
      await q.click('.panel--scene [data-role="armature-row"] .outliner__name');
      await q.waitForSelector('.panel--scene [data-role="armature-delete"]', { timeout: 5000 });
      const size = await q.evaluate(() => {
        const r = document.querySelector('.panel--scene [data-role="armature-delete"]').getBoundingClientRect();
        return [r.width, r.height];
      });
      t.ok(size[0] >= 26 && size[1] >= 26, `once marked, the row has a trash can the size an object's has (${show(size)})`);
      await q.click('.panel--scene [data-role="armature-delete"]');
      await q.waitForSelector('.bz-ask', { timeout: 20_000 });
      t.ok(/^Delete .+\?Undo brings it back\./.test((await asking(q)) ?? ''), `it asks first, and says Undo brings it back (${await asking(q)})`);
      await q.click('.bz-ask-cancel');
      t.ok(await hasRow(q), 'Cancel keeps it');
      await q.click('.panel--scene [data-role="armature-delete"]');
      await q.waitForSelector('.bz-ask', { timeout: 20_000 });
      await q.click('.bz-ask-yes');
      await q.waitForFunction(() => !document.querySelector('.panel--scene [data-role="armature-row"]') && !window.__armature, null, { timeout: 10_000 });
      t.ok(!(await hasRow(q)) && !(await q.evaluate(() => !!window.__armature)), 'deleted, the row and the loaded armature are gone');
      t.ok(await armatureGone(q), "and so is the device's record of it");
      t.ok(!(await q.evaluate(() => !!window.__bozzetto.scene.getObjectByName('armature')?.visible)), 'the mannequin is no longer drawn');
      t.eq(await q.evaluate(() => document.querySelector('.panel--scene.panel--scene-empty') === null), true, 'the scene still has its objects');
      const shelfAfter = await q.evaluate(() => new Promise((ok) => { const r = indexedDB.open('bozzetto-sculpt'); r.onsuccess = () => { const g = r.result.transaction('library').objectStore('library').count(); g.onsuccess = () => { r.result.close(); ok(g.result); }; }; }));
      t.ok(fake.calls.slice(callsBefore).every((c) => c.method === 'GET') && shelfBefore === shelfAfter, `no saved armature or scene was touched: nothing sent but reads, the shelf as it was (${shelfBefore}, ${shelfAfter})`);
      // The scene saves without it.
      const packed = await q.evaluate(async () => (await window.__sculpt.file.pack()).byteLength > 0);
      t.ok(packed, 'the scene saves without it');
      // Undo brings it back as it was.
      await q.evaluate(() => window.__sculpt.session.getStateManager().undo());
      await q.waitForFunction(() => !!window.__armature && !!document.querySelector('.panel--scene [data-role="armature-row"]'), null, { timeout: 60_000 });
      await armatureUp(q).catch(() => undefined);
      t.eq(await q.evaluate(() => JSON.stringify(window.__armature.state())), posed, 'Undo brings the armature back, posed as it was');
      t.eq((await armatureRec(q))?.posed, posedCount, 'and the device keeps it again');
      // Redo takes it out again.
      const hist = () => q.evaluate(() => { const m = window.__sculpt.session.getStateManager(); return { undos: m._undos.length, redos: m._redos.length, at: m._curUndoIndex, arm: !!window.__armature, row: !!document.querySelector('.panel--scene [data-role="armature-row"]') }; });
      const before = await hist();
      await q.evaluate(() => window.__sculpt.session.getStateManager().redo());
      await q.waitForFunction(() => !document.querySelector('.panel--scene [data-role="armature-row"]') && !window.__armature, null, { timeout: 10_000 }).catch(async () => t.ok(false, `Redo did not take it out (${show(before)} then ${show(await hist())}; console ${show(logs.slice(-4))}; slot ${await q.evaluate(() => { const a = window.__sculpt.armature; const was = !!document.querySelector('.panel--scene [data-role="armature-row"]'); window.__sculpt.scenePanel.refresh(); return JSON.stringify({ present: a.present(), pending: a.pending(), rowBefore: was, rowAfterRefresh: !!document.querySelector('.panel--scene [data-role="armature-row"]') }); })})`));
      t.ok(await armatureGone(q), 'Redo takes it out again, record and all');
      await q.evaluate(() => window.__sculpt.session.getStateManager().undo());
      await q.waitForFunction(() => !!window.__armature && !!document.querySelector('.panel--scene [data-role="armature-row"]'), null, { timeout: 60_000 });
      // The Delete key, with the row marked.
      await q.click('.panel--scene [data-role="armature-row"] .outliner__name');
      await q.keyboard.press('Delete');
      await q.waitForSelector('.bz-ask', { timeout: 20_000 });
      await q.click('.bz-ask-yes');
      await q.waitForFunction(() => !document.querySelector('.panel--scene [data-role="armature-row"]'), null, { timeout: 10_000 });
      t.ok(!(await hasRow(q)), 'the Delete key, with the row marked, takes it too (and not the object)');
      t.ok((await scene(q)).objects >= 1, 'the objects stay');
      // A reload has none (once the record has gone: it clears behind any scene write in the store).
      await armatureGone(q);
      await q.evaluate(() => window.__sculpt.persist.flush());
      await openSculpt(q, base);
      await q.waitForTimeout(3000);
      t.ok(!(await q.evaluate(() => !!window.__armature)) && (await armatureRec(q)) === null, 'after a reload the scene has no armature');

      // --- 5. every way to a new scene starts clean --------------------------------------------------------------------
      // File > New scene, in the page, with an armature no project holds: asked, and the armature goes.
      await goKey(q, 'Armature');
      await q.evaluate(() => {
        window.__armature.turn('thigh.R', -25, 0, 5);
        window.__armature.commit();
        return window.__armature.save();
      });
      await goKey(q, 'Sculpt');
      await q.evaluate(() => window.__sculpt.session.addPrimitive('cube'));
      await chooseFile(q, 'New scene');
      await q.waitForSelector('.bz-ask', { timeout: 20_000 });
      await q.click('.bz-ask-yes');
      await q.waitForFunction(() => !window.__armature, null, { timeout: 10_000 }).catch(() => undefined);
      await q.waitForTimeout(500);
      const afterNew = { loaded: await q.evaluate(() => !!window.__armature), gone: await armatureGone(q), row: await hasRow(q), objects: (await scene(q)).objects };
      t.ok(!afterNew.loaded && afterNew.gone && !afterNew.row, `File > New scene: the new scene has no armature, loaded or kept (${show(afterNew)})`);
      // Create > New scene, from the gallery.
      await openSculpt(q, base);
      await goKey(q, 'Armature');
      await q.evaluate(() => {
        window.__armature.turn('thigh.R', -25, 0, 5);
        window.__armature.commit();
        return window.__armature.save();
      });
      await q.evaluate(() => window.__sculpt.persist.flush());
      await goKey(q, 'Sculpt');
      await q.evaluate(() => window.__sculpt.persist.flush());
      await q.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await q.waitForSelector('#landing-grid .card--new', { timeout: 30_000 });
      await q.click('#landing-grid .card--new');
      await q.click('.create-overlay [data-kind="sculpt"]');
      await q.waitForSelector('.bz-ask', { timeout: 8000 });
      await q.click('.bz-ask-yes');
      await sculptUp(q);
      await q.waitForTimeout(3000);
      t.ok((await armatureRec(q)) === null && !(await q.evaluate(() => !!window.__armature)), 'Create > New scene: no armature');
      // Create > Import model, with an armature a project holds as it stands and a scene nobody holds: the scene is what it asks about.
      await openSculpt(q, base);
      await goKey(q, 'Armature');
      await q.evaluate(() => window.__armature.save());
      await goKey(q, 'Sculpt');
      await q.evaluate(() => window.__sculpt.session.addPrimitive('cube'));
      await q.evaluate(() => window.__sculpt.persist.flush());
      await q.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await q.waitForSelector('#landing-grid .card--new', { timeout: 30_000 });
      await patchArmature(q, { project: { id: 'arm-1', title: 'Held' }, synced: true });
      await q.click('#landing-grid .card--new');
      await q.setInputFiles('.create-overlay .create-obj-input', {
        name: 'tetra.obj',
        mimeType: 'text/plain',
        buffer: Buffer.from(['v 0 0 0', 'v 10 0 0', 'v 0 10 0', 'v 0 0 10', 'f 1 3 2', 'f 1 2 4', 'f 1 4 3', 'f 2 3 4', ''].join('\n')),
      });
      await q.waitForSelector('.bz-ask', { timeout: 8000 });
      t.ok(/The work in progress on this device will be replaced\./.test((await asking(q)) ?? ''), 'Create > Import model asks about the scene nobody holds');
      await q.click('.bz-ask-yes');
      await sculptUp(q);
      await q.waitForTimeout(3000);
      const imp = await scene(q);
      t.ok(imp.objects === 1 && (await armatureRec(q)) === null && !(await q.evaluate(() => !!window.__armature)), `the imported model is a new scene with no armature (${show(imp)})`);

      // --- 6. armature-only (0-mesh) scene: File menu, .bozz round-trip, and library save/open -----------------
      await chooseFile(q, 'New scene');
      await q.waitForSelector('.bz-ask', { timeout: 20_000 }).then(() => q.click('.bz-ask-yes')).catch(() => undefined);
      await q.waitForFunction(() => window.__sculpt.session.getMeshes().length === 0, null, { timeout: 10_000 });
      await goKey(q, 'Armature');
      const armOnlyPose = await q.evaluate(() => {
        window.__armature.turn('upperarm.R', -35, 10, 25);
        window.__armature.commit();
        window.__sculpt.armature.setSurface({ albedo: '#b04030', roughness: 0.35, metalness: 0.15 });
        return JSON.stringify(window.__armature.state());
      });
      await q.evaluate(() => window.__armature.save());
      await goKey(q, 'Sculpt');
      await setPanel(q, 'scene', true);
      await q.waitForFunction(() => !!document.querySelector('.panel--scene [data-role="armature-row"]'), null, { timeout: 30_000 });
      const armOnlyFlags = await q.evaluate(() => {
        const { fileActions, fileMenu, session } = window.__sculpt;
        const menu = fileMenu.menu;
        menu.open();
        const items = [...menu.pop.querySelectorAll('.file-menu__item')].map((b) => ({
          label: (b.querySelector('.file-menu__label') ?? b).textContent,
          disabled: b.disabled,
        }));
        menu.close();
        return {
          meshes: session.getMeshes().length,
          empty: fileActions.isEmpty(),
          hasMeshes: fileActions.hasMeshes(),
          saveFile: !items.find((i) => i.label === 'Save file')?.disabled,
          keepDevice: !items.find((i) => i.label === 'Keep on this device')?.disabled,
          exportObjDisabled: !!items.find((i) => i.label === 'Export OBJ')?.disabled,
        };
      });
      t.ok(
        armOnlyFlags.meshes === 0 && !armOnlyFlags.empty && !armOnlyFlags.hasMeshes && armOnlyFlags.saveFile && armOnlyFlags.keepDevice && armOnlyFlags.exportObjDisabled,
        `armature-only scene enables scene saves while keeping Export OBJ disabled (${show(armOnlyFlags)})`,
      );
      // Pack as .bozz and unpack: 0 meshes, active 0, and the armature inside.
      const packedArmOnly = await q.evaluate(async () => {
        const bytes = await window.__sculpt.file.pack();
        const rec = await window.__sculpt.file.unpack(bytes);
        const buf = new Uint8Array(bytes);
        let bin = '';
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        return {
          b64: btoa(bin),
          meshes: rec.meshes.length,
          active: rec.active,
          preset: rec.armature?.state?.preset ?? null,
          albedo: rec.armature?.mannequin?.material?.albedo ?? null,
          poseKeys: Object.keys(rec.armature?.state?.pose ?? {}).length,
        };
      });
      t.ok(
        packedArmOnly.meshes === 0 && packedArmOnly.active === 0 && !!packedArmOnly.preset && packedArmOnly.albedo === '#b04030' && packedArmOnly.poseKeys >= 1,
        `.bozz carries the armature with 0 meshes (${show({ ...packedArmOnly, b64: undefined })})`,
      );
      // Save armature-only scene to library and reopen it after clearing to a new scene.
      await q.evaluate(() => window.__sculpt.fileActions.rename('Armature Study'));
      const savedArmOnly = await saveToLibrary(q);
      const idArmOnly = await q.evaluate(() => window.__sculpt.fileActions.link?.id ?? null);
      t.ok(savedArmOnly.state === 'done' && !!idArmOnly, `Save to library saves an armature-only scene (${savedArmOnly.state}, ${idArmOnly})`);
      // Replace with a fresh empty scene, then reopen the .bozz via replaceWith.
      await q.evaluate(() => window.__sculpt.fileActions.newScene());
      await q.waitForFunction(() => !window.__armature, null, { timeout: 10_000 });
      await q.evaluate(async (b64) => {
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        await window.__sculpt.file.open(bytes.buffer);
      }, packedArmOnly.b64);
      await q.waitForFunction(() => !!window.__armature && !!document.querySelector('.panel--scene [data-role="armature-row"]'), null, { timeout: 60_000 });
      const reopenedFile = await q.evaluate(() => ({
        meshes: window.__sculpt.session.getMeshes().length,
        pose: JSON.stringify(window.__armature.state()),
        albedo: window.__sculpt.armature.surface()?.albedo ?? null,
      }));
      t.ok(
        reopenedFile.meshes === 0 && reopenedFile.pose === armOnlyPose && reopenedFile.albedo?.toLowerCase() === '#b04030',
        `opening the 0-mesh .bozz file restores the armature with its pose and material (${show({ meshes: reopenedFile.meshes, albedo: reopenedFile.albedo })})`,
      );
      // Reopen the armature-only project from its URL (?sculpt=1&project=...).
      await q.evaluate(() => window.__sculpt.fileActions.newScene());
      await q.waitForFunction(() => !window.__armature, null, { timeout: 10_000 });
      await q.goto(`${base}/?sculpt=1&project=${encodeURIComponent(idArmOnly)}`, { waitUntil: 'domcontentloaded' });
      await sculptUp(q);
      await q.waitForFunction(() => !!window.__armature && !!document.querySelector('.panel--scene [data-role="armature-row"]'), null, { timeout: 60_000 });
      const reopenedProj = await q.evaluate(() => ({
        meshes: window.__sculpt.session.getMeshes().length,
        name: window.__sculpt.fileActions.sceneName,
        link: window.__sculpt.fileActions.link?.id ?? null,
        pose: JSON.stringify(window.__armature.state()),
        albedo: window.__sculpt.armature.surface()?.albedo ?? null,
      }));
      t.ok(
        reopenedProj.meshes === 0 && reopenedProj.name === 'Armature Study' && reopenedProj.link === idArmOnly && reopenedProj.pose === armOnlyPose && reopenedProj.albedo?.toLowerCase() === '#b04030',
        `opening the 0-mesh library project restores its identity and armature (${show({ meshes: reopenedProj.meshes, name: reopenedProj.name, albedo: reopenedProj.albedo })})`,
      );
      t.eq(errors.length, 0, `no page error (${errors.join(' | ')})`);
    } finally {
      await ctx.close();
    }
  },
};
