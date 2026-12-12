// Present's panels and its Scene tab (owner, 2026-12-01 and 2026-12-04): Scene, Camera, Lighting at the left and Render,
// Output at the right (the project page keeps Frames, Project and Material before them); the Scene tab lists the lights (Key, Fill, Rim, the spots) with an eye each and a tap that picks
// the light the keys 1 to 5 pick; the objects are shown greyed and answer no tap; Create there offers Spot light and
// Camera (Spot light greyed with two); Delete takes the picked spot and undo brings it back; the Lighting tab has no
// Add spot light and shows the rows of the picked light under its name. Sculpt's own Create gains no Spot light.
//
// presentScene: all of that, from Sculpt's Present and in the Present workspace (the project page).
import { openSculpt } from './lib.mjs';
import { tapTab, tabRow, viewLabels, sectionsOf, rowsOf } from './lookTabs.mjs';

const SHOTS = '/tmp/claude-0/-home-user-bozzetto/6fb1e4da-2bbc-5c1e-9aed-93e15a9835c4/scratchpad/app/prescene';

const toasts = (page) => page.evaluate(() => [...document.querySelectorAll('.sculpt-toast')].map((e) => e.textContent).join('|'));
const lightRows = (page) => page.evaluate(() => [...document.querySelectorAll('.panel--scene [data-role=light-row] [data-role=light-name]')].map((e) => e.textContent).join());
const pickedRow = (page) => page.evaluate(() => document.querySelector('.panel--scene [data-role=light-row].outliner__row--picked')?.dataset.light ?? '');
const heading = (page) => page.evaluate(() => document.querySelector('.panel--lighting .section--light > h3')?.textContent ?? '');
const lightBoxes = (page) => page.evaluate(() => [...document.querySelectorAll('.panel--lighting .light')].map((e) => e.dataset.light).join());
const picked = (page) => page.evaluate(() => window.__sculpt.present.pickedLight());
const angles = (page) => page.evaluate(() => Object.fromEntries(window.__bozzetto.lighting.state().map((l) => [l.id, [l.azimuth, l.elevation]])));
const changed = (a, b) => Object.keys(a).filter((id) => a[id][0] !== b[id][0] || a[id][1] !== b[id][1]).join();

export const suites = {
  async presentScene(page, base, t) {
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await page.setViewportSize({ width: 1180, height: 820 });
    await openSculpt(page, base, '&nosplash=1');
    await page.waitForFunction(() => !document.getElementById('overlay') && !!window.__bozzetto?.pipeline, null, { timeout: 60_000 });

    // --- Sculpt's own Create gains no Spot light --------------------------------------------------
    await tapTab(page, 'panel--scene');
    await page.evaluate(() => document.querySelector('.panel--scene .outliner__btn').click());
    const sculptMenu = await page.evaluate(() => {
      const m = document.querySelector('.outliner__menu--create:not(.outliner__menu--present)');
      return { shown: !m.hidden, text: m.textContent, spot: !!m.querySelector('[data-role=create-spot]') };
    });
    t.ok(sculptMenu.shown && !sculptMenu.spot && !/Spot light/.test(sculptMenu.text), "Sculpt's Create menu has no Spot light");
    await page.evaluate(() => document.querySelector('.panel--scene .outliner__btn').click());

    // --- into Present: the panels -------------------------------------------------------------
    await page.evaluate(() => window.__sculpt.present.enter());
    await page.waitForFunction(() => document.body.classList.contains('presenting'), null, { timeout: 8000 });
    t.eq(await tabRow(page), 'left:Scene,left:Camera,left:Lighting,right:Material,right:Render,right:Output', 'Present from Sculpt: Scene, Camera, Lighting at the left; Material, Render, Output at the right');
    const view = (await viewLabels(page)).filter((l) => /panel$/.test(l));
    t.eq(view.join(), 'Scene panel,Camera panel,Lighting panel,Material panel,Render panel,Output panel', 'the View menu lists them in that order');

    // --- the Lights group ---------------------------------------------------------------------
    await tapTab(page, 'panel--scene');
    await page.waitForFunction(() => document.querySelectorAll('.panel--scene [data-role=light-row]').length === 3, null, { timeout: 5000 });
    t.eq(await lightRows(page), 'Key,Fill,Rim', 'the Lights group lists Key, Fill and Rim');
    t.eq(await pickedRow(page), 'key', 'Key is the pick on entering Present');
    // The eye is the Lighting tab's On switch.
    await page.evaluate(() => document.querySelector('[data-role=light-row][data-light=fill] [data-role=light-eye]').click());
    t.eq(await page.evaluate(() => window.__bozzetto.lighting.state().find((l) => l.id === 'fill').enabled), true, "Fill's eye turns it on");
    await page.evaluate(() => document.querySelector('[data-role=light-row][data-light=fill] [data-role=light-eye]').click());
    t.eq(await page.evaluate(() => window.__bozzetto.lighting.state().find((l) => l.id === 'fill').enabled), false, 'and off again');

    // --- a tap on Fill picks it ----------------------------------------------------------------
    await page.evaluate(() => document.querySelector('[data-role=light-row][data-light=fill] [data-role=light-name]').click());
    t.eq(await picked(page), 'fill', 'a tap on Fill picks it (present.pickedLight)');
    t.eq(await pickedRow(page), 'fill', 'the row is marked');
    await page.waitForFunction(() => [...document.querySelectorAll('.sculpt-toast')].some((e) => e.textContent === 'Fill is off'), null, { timeout: 5000 });
    t.ok(true, 'the status line names it');
    await tapTab(page, 'panel--lighting');
    await page.waitForFunction(() => document.querySelector('.panel--lighting .section--light > h3')?.textContent === 'Fill', null, { timeout: 5000 });
    t.eq(await heading(page), 'Fill', "the Lighting tab's heading is Fill");
    t.eq(await lightBoxes(page), 'fill', "and it shows that light's rows only");
    // L moves it.
    await page.evaluate(() => window.__bozzetto.lighting.setEnabled('fill', true));
    const a0 = await angles(page);
    await page.mouse.move(300, 300);
    await page.keyboard.down('l');
    await page.mouse.move(310, 300);
    await page.mouse.move(330, 300);
    await page.keyboard.up('l');
    t.eq(changed(a0, await angles(page)), 'fill', 'L moves Fill and no other light');
    await page.screenshot({ path: `${SHOTS}/lighting-fill.png` });

    // --- the keys 1 to 5 go the same way --------------------------------------------------------
    await page.keyboard.press('3');
    t.eq(await picked(page), 'rim', '3 picks Rim');
    t.eq(await pickedRow(page), 'rim', 'and the row follows');
    t.eq(await heading(page), 'Rim', 'and so does the Lighting tab');
    await page.keyboard.press('1');
    t.eq(await pickedRow(page), 'key', '1 picks Key and the row follows');
    await page.keyboard.press('4');
    await page.waitForFunction(() => [...document.querySelectorAll('.sculpt-toast')].some((e) => /^No Spot 1 light/.test(e.textContent)), null, { timeout: 5000 });
    t.eq(await picked(page), 'key', '4 with no spot picks nothing');
    t.ok(!/Lighting tab/.test(await toasts(page)), 'and its note no longer sends the person to the Lighting tab');
    await page.evaluate(() => window.__sculpt.present.pickLight('rim'));
    t.eq(await pickedRow(page), 'rim', 'present.pickLight(id) is the one function');

    // --- the objects are greyed and do nothing --------------------------------------------------
    await tapTab(page, 'panel--scene');
    const before = await page.evaluate(() => ({ active: window.__sculpt.session.getMesh()?.getID(), n: window.__sculpt.session.getSelectedMeshes().length }));
    const row = await page.evaluate(() => {
      const r = document.querySelector('.panel--scene .outliner > .outliner__row');
      const b = r.getBoundingClientRect();
      const cs = getComputedStyle(r);
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, opacity: Number(cs.opacity), events: cs.pointerEvents };
    });
    t.ok(row.opacity < 1 && row.events === 'none', `an object's row is greyed and takes no tap (opacity ${row.opacity}, pointer-events ${row.events})`);
    await page.mouse.click(row.x, row.y);
    t.eq(JSON.stringify(await page.evaluate(() => ({ active: window.__sculpt.session.getMesh()?.getID(), n: window.__sculpt.session.getSelectedMeshes().length }))), JSON.stringify(before), 'a tap on it changes nothing');
    t.ok(await page.evaluate(() => getComputedStyle(document.querySelector('.panel--scene .outliner__material')).display === 'none'), 'the material row is not offered');

    // --- Background and ground are the Scene tab's, not Render's ------------------------------------------
    const bgRows = await page.evaluate(() => {
      const host = document.querySelector('.panel--scene [data-role=background-ground]');
      return {
        shown: !!host && host.getClientRects().length > 0,
        heads: [...host.querySelectorAll('.section > h3')].map((h) => h.textContent).join(),
        rows: [...host.querySelectorAll('label.label-row > span:first-child')].map((e) => e.textContent).join(),
        floor: [...document.querySelectorAll('.panel--scene label')].filter((l) => l.firstElementChild?.textContent === 'Floor offset' && l.getClientRects().length > 0).length,
      };
    });
    t.ok(bgRows.shown && bgRows.heads === 'Background and ground' && /Background/.test(bgRows.rows) && /Ground/.test(bgRows.rows), `Scene has Background and ground (${bgRows.rows})`);
    t.ok(bgRows.floor <= 1, `with one Floor offset at most (${bgRows.floor})`);
    await page.screenshot({ path: `${SHOTS}/scene-background.png` });

    // --- Create offers a spot light and a camera -------------------------------------------------
    await page.evaluate(() => document.querySelector('.panel--scene .outliner__btn').click());
    await page.waitForFunction(() => !document.querySelector('[data-role=present-create-menu]').hidden, null, { timeout: 5000 });
    t.eq(await page.evaluate(() => [...document.querySelectorAll('[data-role=present-create-menu] button')].map((b) => b.dataset.role).join()), 'create-spot,create-camera', 'Create offers Spot light and Camera, and nothing else');
    t.ok(await page.evaluate(() => document.querySelector('.outliner__menu--create:not(.outliner__menu--present)').hidden), "and Sculpt's menu stays shut");
    await page.evaluate(() => document.querySelector('[data-role=create-spot]').click());
    await page.waitForFunction(() => window.__bozzetto.lighting.hasSpot('spot1'), null, { timeout: 5000 });
    t.eq(await picked(page), 'spot1', 'a spot light made is the pick');
    t.eq(await lightRows(page), 'Key,Fill,Rim,Spot 1', 'and has its row in the Lights group');
    await page.evaluate(() => document.querySelector('.panel--scene .outliner__btn').click());
    await page.evaluate(() => document.querySelector('[data-role=create-spot]').click());
    await page.waitForFunction(() => window.__bozzetto.lighting.hasSpot('spot2'), null, { timeout: 5000 });
    await page.evaluate(() => document.querySelector('.panel--scene .outliner__btn').click());
    await page.waitForFunction(() => !document.querySelector('[data-role=present-create-menu]').hidden, null, { timeout: 5000 });
    const spot = await page.evaluate(() => {
      const b = document.querySelector('[data-role=create-spot]');
      return { off: b.disabled, note: document.querySelector('[data-role=create-spot] .outliner__menu-aside').textContent, opacity: Number(getComputedStyle(b).opacity) };
    });
    t.ok(spot.off && spot.opacity < 1 && spot.note.length > 0, `with two spots, Spot light is greyed with its reason ("${spot.note}")`);
    await page.screenshot({ path: `${SHOTS}/scene-create.png` });
    await page.evaluate(() => document.querySelector('[data-role=create-camera]').click());
    await page.waitForFunction(() => document.querySelectorAll('.panel--scene [data-role=camera-row]').length === 1, null, { timeout: 5000 });
    t.ok(true, 'Camera makes a camera, as in Sculpt, with its row under Cameras');
    // A tap on a camera row looks through it; the working view is a tap away.
    await page.evaluate(() => document.querySelector('.panel--scene [data-role=camera-working]').click());
    t.eq(await page.evaluate(() => window.__sculpt.session.cameras.inUse()), null, 'Working view looks through no camera');
    await page.evaluate(() => document.querySelector('.panel--scene [data-role=camera-row]').click());
    t.ok(await page.evaluate(() => window.__sculpt.session.cameras.inUse() !== null), 'a tap on a camera row looks through it');
    await page.evaluate(() => window.__sculpt.session.cameras.look(null));

    // --- Delete and undo ------------------------------------------------------------------------------
    await page.evaluate(() => document.querySelector('.panel--scene [data-role=light-row][data-light=spot2] [data-role=light-name]').click());
    t.eq(await picked(page), 'spot2', 'a tap on Spot 2 picks it');
    await page.keyboard.press('Delete');
    await page.waitForFunction(() => !window.__bozzetto.lighting.hasSpot('spot2'), null, { timeout: 5000 });
    t.eq(await lightRows(page), 'Key,Fill,Rim,Spot 1', 'Delete takes the picked spot, and its row goes');
    t.eq(await picked(page), 'key', 'the pick falls back to Key');
    await page.evaluate(() => window.__sculpt.session.undo());
    await page.waitForFunction(() => window.__bozzetto.lighting.hasSpot('spot2'), null, { timeout: 5000 });
    t.eq(await lightRows(page), 'Key,Fill,Rim,Spot 1,Spot 2', 'undo brings it back');
    // A picked directional can be deleted from its row's trash can (Backspace still only takes spots).
    await page.keyboard.press('2');
    await page.waitForFunction(() => window.__sculpt.present.pickedLight() === 'fill', null, { timeout: 5000 });
    t.ok(await page.evaluate(() => !!document.querySelector('[data-role=light-row][data-light=fill] [data-role=light-delete]')), 'the picked directional has a trash can');
    await page.keyboard.press('Backspace');
    t.eq(await page.evaluate(() => window.__bozzetto.lighting.state().length), 3, 'Backspace on Fill takes nothing out');
    await page.click('[data-role=light-row][data-light=fill] [data-role=light-delete]');
    await page.waitForFunction(() => window.__bozzetto.lighting.state().length === 2, null, { timeout: 5000 });
    t.eq(await lightRows(page), 'Key,Rim,Spot 1,Spot 2', 'the trash can takes Fill out');
    await page.evaluate(() => window.__sculpt.session.undo());
    await page.waitForFunction(() => window.__bozzetto.lighting.state().length === 3, null, { timeout: 5000 });
    t.eq(await lightRows(page), 'Key,Fill,Rim,Spot 1,Spot 2', 'undo brings Fill back');
    // A camera picked takes Delete before a light.
    await page.keyboard.press('5');
    await page.waitForFunction(() => window.__sculpt.present.pickedLight() === 'spot2', null, { timeout: 5000 });
    await tapTab(page, 'panel--lighting');
    t.eq(await lightBoxes(page), 'spot2', 'the Lighting tab shows Spot 2 and its rows');
    t.ok(await page.evaluate(() => ![...document.querySelectorAll('.panel--lighting button')].some((b) => b.textContent === 'Add spot light')), 'the Lighting tab has no Add spot light');
    await page.screenshot({ path: `${SHOTS}/lighting-spot.png` });
    // The pictures: Scene with a spot added and Fill picked, Lighting showing Fill, and the right side's three tabs.
    await page.evaluate(() => window.__sculpt.present.pickLight('fill'));
    await tapTab(page, 'panel--scene');
    await page.screenshot({ path: `${SHOTS}/scene.png` });
    await page.evaluate(() => (document.querySelector('.panel--scene .panel__body').scrollTop = 9999));
    await page.screenshot({ path: `${SHOTS}/scene-background-lower.png` });
    await tapTab(page, 'panel--lighting');
    await page.screenshot({ path: `${SHOTS}/lighting-fill-picked.png` });
    if (await page.evaluate(() => document.querySelector('.panel--render').classList.contains('panel--collapsed'))) await tapTab(page, 'panel--render');
    t.eq(await page.evaluate(() => document.querySelector('.panel--render').classList.contains('panel--left')), false, 'Render stands at the right');
    t.eq((await sectionsOf(page, 'panel--render')).join(), 'Display,Tone,Ambient occlusion', 'Render starts with Display, then Tone and Ambient occlusion, and has no Background and ground');
    t.ok(await page.evaluate(() => !document.querySelector('.panel--render .present-out__save')), 'Render no longer holds Save image');
    t.eq(await page.evaluate(() => document.querySelector('.panel--render .panel__body').lastElementChild.querySelector('button')?.textContent), 'Reset look', 'Reset look stays at the foot');
    await page.screenshot({ path: `${SHOTS}/render-right.png` });
    // Output, its own tab at the right: the saves.
    await tapTab(page, 'panel--output');
    t.ok(await page.evaluate(() => !document.querySelector('.panel--output').classList.contains('panel--collapsed') && document.querySelector('.panel--render').classList.contains('panel--collapsed')), 'the Output tab opens and closes Render (one panel a side)');
    t.eq((await sectionsOf(page, 'panel--output')).join(), 'Image,Turntable', 'Output has Image and Turntable');
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 240_000 }), page.evaluate(() => document.querySelector('.panel--output .present-out__save').click())]);
    t.ok(/\.png$/.test(dl.suggestedFilename()), `Save image saves a PNG from the Output tab (${dl.suggestedFilename()})`);
    await page.screenshot({ path: `${SHOTS}/output.png` });
    // Reference is not Present's: no tab, and the panel out of sight (display none). Material stays, its tab in view.
    const away = await page.evaluate(() => {
      const ref = document.querySelector('.panel--reference .panel__handle');
      const mat = document.querySelector('.panel--material .panel__handle');
      return { reference: ref.getClientRects().length === 0, material: mat.getClientRects().length > 0 };
    });
    t.ok(away.reference && away.material, `the Reference panel and its tab are put away in Present, the Material tab stays (${away})`);
    await tapTab(page, 'panel--render');

    // --- leaving Present: Sculpt's Scene tab is whole again ------------------------------------------------
    await page.evaluate(() => window.__sculpt.present.leave());
    await page.waitForFunction(() => !document.body.classList.contains('presenting'), null, { timeout: 8000 });
    await tapTab(page, 'panel--scene');
    t.ok(await page.evaluate(() => getComputedStyle(document.querySelector('.panel--scene .outliner__lights')).display === 'none'), "Sculpt's Scene tab shows no Lights group");
    t.ok(await page.evaluate(() => Number(getComputedStyle(document.querySelector('.panel--scene .outliner > .outliner__row')).opacity) === 1), 'and its objects are live');

    // --- the Present workspace (the project page): Scene, Camera, Lighting; Frames, Project, Material, Render, Output ---
    const { resolve } = await import('node:path');
    await page.goto(`${base}/create/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.panel--frames input[type="file"]', { state: 'attached', timeout: 30_000 });
    const dir = resolve('dist/timelapses/demo/frames/sd');
    await page.setInputFiles('.panel--frames input[type="file"]', [0, 1, 2].map((i) => resolve(dir, `${String(i).padStart(4, '0')}.glb`)));
    await page.waitForFunction(() => document.querySelector('.panel--frames .bz-rowline .bz-val')?.textContent === '3' && !!window.__bozzetto?.pipeline, null, { timeout: 90_000 });
    await page.waitForTimeout(400);
    t.eq(await tabRow(page), 'left:Scene,left:Camera,left:Lighting,right:Frames,right:Project,right:Material,right:Render,right:Output', 'the Present workspace: Scene, Camera, Lighting at the left; Frames, Project, Material, Render, Output at the right');
    const pageView = (await viewLabels(page)).filter((l) => /panel$/.test(l));
    t.eq(pageView.join(), 'Scene panel,Camera panel,Lighting panel,Frames panel,Project panel,Material panel,Render panel,Output panel', 'its View menu lists them in that order');
    await tapTab(page, 'panel--scene');
    await page.waitForFunction(() => document.querySelectorAll('.panel--scene [data-role=light-row]').length === 3, null, { timeout: 5000 });
    t.eq(await lightRows(page), 'Key,Fill,Rim', 'its Scene tab has the Lights group');
    await page.evaluate(() => document.querySelector('.panel--scene [data-role=light-row][data-light=fill] [data-role=light-name]').click());
    await tapTab(page, 'panel--lighting');
    await page.waitForFunction(() => document.querySelector('.panel--lighting .section--light > h3')?.textContent === 'Fill', null, { timeout: 5000 });
    t.eq(await lightBoxes(page), 'fill', 'a tap on Fill shows its rows under its name in the Lighting tab');
    await tapTab(page, 'panel--scene');
    await page.evaluate(() => document.querySelector('.panel--scene .outliner__btn').click());
    await page.evaluate(() => document.querySelector('[data-role=create-spot]').click());
    await page.waitForFunction(() => window.__bozzetto.lighting.hasSpot('spot1'), null, { timeout: 5000 });
    t.eq(await lightRows(page), 'Key,Fill,Rim,Spot 1', 'Create there makes a spot light');
    t.ok(await page.evaluate(() => !!document.querySelector('.panel--scene [data-role=background-ground] .section') && [...document.querySelectorAll('.panel--scene [data-role=background-ground] label.label-row > span:first-child')].some((e) => e.textContent === 'Ground')), 'and the Background and ground section');
    const pageScene = await sectionsOf(page, 'panel--scene');
    t.ok(pageScene.includes('Environment light') && pageScene.indexOf('Environment light') < pageScene.indexOf('Background and ground'), `and the Environment light section above it (${pageScene.join()})`);
    await tapTab(page, 'panel--lighting');
    t.eq((await sectionsOf(page, 'panel--lighting')).join(), 'Rig,Spot 1', 'its Lighting tab is the Rig and the picked light, with no Environment light');
    if (await page.evaluate(() => document.querySelector('.panel--render').classList.contains('panel--collapsed'))) await tapTab(page, 'panel--render');
    t.eq(await page.evaluate(() => document.querySelector('.panel--render').classList.contains('panel--left')), false, 'and Render is at the right');
    t.eq((await sectionsOf(page, 'panel--render')).join(), 'Display,Tone,Ambient occlusion', 'with Display, Tone and Ambient occlusion');
    t.eq((await rowsOf(page, 'panel--render')).slice(0, 2).join(), 'Shadows,Mode', 'Display starts with the Shadows master, then Mode');
    await tapTab(page, 'panel--output');
    t.eq((await sectionsOf(page, 'panel--output')).join(), 'Reel,Image', 'Output has the Reel and Image');
    await tapTab(page, 'panel--material');
    t.ok(await page.evaluate(() => !!document.querySelector('.panel--material [data-role="material-preview"]') && document.querySelectorAll('.panel--material .section').length === 0), 'Material is the lit ball alone, with no Display section');
    t.ok(await page.evaluate(() => !document.querySelector('.panel--reference')), 'and no Reference tab, as the page has no Reference panel');

    t.ok(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  },
};
