// The title strip's menus are one shape in every place (docs/ui-spec.md, section 5):
// File, Edit, View, Moderation (the viewer, when it has an item), Help; the same
// three Help items; Edit ending in Preferences…; File and View in their groups.
// `readMenus` and `checkShape` are shared with the viewer and Present workspace
// suites (viewerFrame.mjs, framePresent.mjs); the suite here walks Sculpt,
// Present from Sculpt and Armature.
import { openArmature, openSculpt } from './lib.mjs';

const HELP = ['Help topics', 'Hotkeys', 'About and credits'];

/** What Sculpt's File and Edit hold, and its View in each workspace of the page (studioShell.mjs reads them too). */
export const SCULPT_FILE = 'New scene|Open…|Open recent|Rename…|Save file|Include references|Keep on this device|Import model…|Z-up OBJ import|Export OBJ|Publish…|Close';
const VIEW_LOOKS = 'Frame selected|Frame all|Wireframe|Shadows|Details|Move light|Poly group colours|References|Arrange references|Hotkeys on tools';
/** The proportion guide is offered where there is a figure to measure: Sculpt and Armature, not Paint or Present. */
const VIEW_LOOKS_GUIDE = VIEW_LOOKS.replace('Move light|', 'Move light|Proportion guide|');
const RESET_BAR = '|Reset tool bar';
const VIEW_WORKSPACES = 'Asset library|Hide interface|Armature|Sculpt|Paint|Present';
export const SCULPT_VIEW = {
  sculpt: `${VIEW_LOOKS_GUIDE}${RESET_BAR}|Scene panel|Model panel|Layers panel|Tool panel|Material panel|Reference panel|${VIEW_WORKSPACES}`,
  paint: `${VIEW_LOOKS}${RESET_BAR}|Scene panel|Layers panel|Tool panel|Material panel|Reference panel|${VIEW_WORKSPACES}`,
  present: `${VIEW_LOOKS}|Scene panel|Camera panel|Lighting panel|Material panel|Reference panel|Render panel|${VIEW_WORKSPACES}`,
};

/** Where each File label sits in the order of its groups. */
const FILE_RANK = new Map([
  ['New scene', 0], ['New armature', 0], ['Open…', 0], ['Open recent', 0],
  ['Rename…', 1], ['Save file', 1], ['Include references', 1], ['Save to library', 1], ['Sign in to save to library', 1], ['Keep on this device', 1], ['Save', 1],
  ['Import model…', 2], ['Z-up OBJ import', 2], ['Load model…', 2], ['Export OBJ', 2], ['Remesh to a figure', 2], ['New sculpt from this', 2], ['Edit in Present', 2],
  ['Publish…', 3],
  ['Close', 4],
]);

const viewRank = (label) => {
  if (label === 'Frame selected' || label === 'Frame all') return 0;
  if (['Wireframe', 'Shadows', 'Poly group colours', 'Details', 'Move light', 'Proportion guide', 'References', 'Arrange references', 'Hotkeys on tools', 'Reset tool bar'].includes(label)) return 1;
  if (/ panel$/.test(label) || label === 'Asset library' || label === 'Hide interface') return 2;
  if (['Armature', 'Sculpt', 'Paint', 'Present'].includes(label)) return 3;
  return -1;
};

/** Open each menu of the strip in turn and read its rows: { File: [{ label, key, hint, disabled } | { sep: true }], ... } in the strip's order. */
export async function readMenus(page, place = '') {
  // MENU_SHOTS=<dir>: a picture of each File and View menu at 1180x820, named by place.
  const shots = process.env.MENU_SHOTS && place ? process.env.MENU_SHOTS : '';
  const was = page.viewportSize();
  if (shots) await page.setViewportSize({ width: 1180, height: 820 });
  const names = await page.evaluate(() => [...document.querySelectorAll('.bz-strip__menus .bz-menuname')].filter((b) => !b.hidden).map((b) => b.textContent));
  const menus = {};
  for (const name of names) {
    await page.evaluate((n) => [...document.querySelectorAll('.bz-strip__menus .bz-menuname')].find((b) => b.textContent === n)?.click(), name);
    await page.waitForFunction(() => document.querySelector('.bz-menuname.is-open'), null, { timeout: 5000 });
    menus[name] = await page.evaluate(() => {
      const pop = [...document.querySelectorAll('.file-menu')].find((p) => !p.hidden);
      return [...pop.children]
        .filter((c) => c.classList.contains('file-menu__sep') || (c.classList.contains('file-menu__item') && !c.classList.contains('file-menu__choice')))
        .map((c) =>
          c.classList.contains('file-menu__sep')
            ? { sep: true }
            : {
                label: c.querySelector('.file-menu__label')?.textContent ?? c.textContent.trim(),
                key: c.querySelector('.file-menu__key')?.textContent ?? '',
                hint: c.querySelector('.file-menu__hint')?.textContent ?? '',
                disabled: !!c.disabled,
              },
        );
    });
    if (shots && (name === 'File' || name === 'View')) await page.screenshot({ path: `${shots}/${place.toLowerCase().replace(/ /g, '-')}-${name.toLowerCase()}.png` });
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('.bz-menuname.is-open'), null, { timeout: 5000 });
  }
  if (shots && was) await page.setViewportSize(was);
  return menus;
}

const labels = (rows) => rows.filter((r) => !r.sep).map((r) => r.label);

/** Check ranks never go down and that a line sits exactly where the rank changes. */
function grouped(rows, rankOf) {
  let last = -1;
  let sep = false;
  let ok = true;
  for (const r of rows) {
    if (r.sep) {
      sep = true;
      continue;
    }
    const rank = rankOf(r.label);
    if (rank < 0 || rank < last) ok = false;
    if (last >= 0 && (rank !== last) !== sep) ok = false;
    last = rank;
    sep = false;
  }
  return ok && !sep;
}

/**
 * The shape checks for one place. `want` has the strip's menu names in order
 * (`names`), and may have the exact File and View labels (`file`, `view`).
 */
export function checkShape(t, place, menus, want) {
  t.eq(Object.keys(menus).join(','), want.names, `${place}: the menus are ${want.names.split(',').join(', ')}, in that order`);
  t.eq(labels(menus.Help).join('|'), HELP.join('|'), `${place}: Help has the same three items`);
  t.eq(labels(menus.Edit).at(-1), 'Preferences…', `${place}: Edit ends with Preferences…`);
  t.ok(grouped(menus.File, (l) => FILE_RANK.get(l) ?? (/^Save to /.test(l) ? 1 : -1)), `${place}: File comes in its groups, Close last (${labels(menus.File).join('|')})`);
  t.eq(labels(menus.File).at(-1), 'Close', `${place}: File ends with Close`);
  t.ok(grouped(menus.View, viewRank), `${place}: View comes in its groups: framing, looks, panels and Hide interface, workspaces (${labels(menus.View).join('|')})`);
  t.ok(!labels(menus.View).some((l) => /^Frame model$|^Cycle ground$/.test(l)), `${place}: View has no Frame model or Cycle ground`);
  if (want.file) t.eq(labels(menus.File).join('|'), want.file, `${place}: File has its items`);
  if (want.view) t.eq(labels(menus.View).join('|'), want.view, `${place}: View has its items`);
  if (want.edit) t.eq(labels(menus.Edit).join('|'), want.edit, `${place}: Edit has its items`);
}

export const suites = {
  /** Sculpt, Present from Sculpt and Armature: one shape. */
  async menuShape(page, base, t) {
    await openSculpt(page, base);
    const sculptFile = SCULPT_FILE;
    const sculptView = SCULPT_VIEW.sculpt;
    const sculpt = await readMenus(page, 'Sculpt');
    checkShape(t, 'Sculpt', sculpt, { names: 'File,Edit,View,Help', file: sculptFile, view: sculptView });
    const ws = (menus) => Object.fromEntries(menus.View.filter((r) => ['Armature', 'Sculpt', 'Paint', 'Present'].includes(r.label)).map((r) => [r.label, r.disabled]));
    t.eq(JSON.stringify(ws(sculpt)), JSON.stringify({ Armature: false, Sculpt: true, Paint: false, Present: false }), 'Sculpt: the workspace you are in is greyed out');

    await page.keyboard.press('Shift+4');
    await page.waitForFunction(() => document.querySelector('.bz-ws__step--on')?.textContent?.includes('Present'), null, { timeout: 8000 });
    const present = await readMenus(page, 'Present from Sculpt');
    checkShape(t, 'Present from Sculpt', present, {
      names: 'File,Edit,View,Help',
      file: sculptFile,
      view: SCULPT_VIEW.present,
    });
    t.eq(JSON.stringify(ws(present)), JSON.stringify({ Armature: false, Sculpt: false, Paint: false, Present: true }), 'Present from Sculpt: Present is greyed out and Sculpt is the way back');

    await openArmature(page, base);
    const armature = await readMenus(page, 'Armature');
    checkShape(t, 'Armature', armature, {
      names: 'File,Edit,View,Help',
      file: 'New armature|Open…|Open recent|Rename…|Save file|Load model…|Remesh to a figure|Close',
      view: 'Frame all|Wireframe|Shadows|Details|Move light|Proportion guide|References|Arrange references|Armature panel|Material panel|Reference panel|Hide interface|Armature|Sculpt|Paint|Present',
      edit: 'Undo|Redo|Paste picture|Preferences…',
    });
    const a = armature.View.filter((r) => ['Armature', 'Sculpt', 'Paint', 'Present'].includes(r.label));
    t.ok(a[0].disabled && !a[1].disabled && !a[2].disabled && !a[3].disabled, 'Armature: Armature is where you are, and Sculpt, Paint and Present each go (nothing is greyed out)');
    const key = (menus, menu, label) => menus[menu].find((r) => r.label === label)?.key;
    t.ok(/Shift/.test(key(sculpt, 'View', 'Shadows')) && key(sculpt, 'View', 'Shadows') === key(armature, 'View', 'Shadows'), 'Shadows has the same key in Sculpt and Armature');
  },
};
