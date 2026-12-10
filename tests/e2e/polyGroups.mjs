// Poly groups (owner decisions, 2026-10-31; stored on level 0 since
// 2026-11-01; polyGroups.ts). One group a face of an object's level 0 (the
// base mesh), names by group number; every higher level's face takes its
// level-0 ancestor's group exactly.
//
// polyGroups:
// - the multires numbering: face f's children are 4f..4f+3 of the level
//   above, a quad's child k at its corner k (checked on every face of the
//   cube's levels);
// - storage: one group a level-0 face (the array, the .bozz record), and
//   at every level face f in its level-0 ancestor's (f >> 2k) group;
// - Ctrl+G after a loop-mask drag across the sphere's equator makes "Group
//   2" of the level-0 faces the masked top faces round down to (a base
//   face joins when more than half of its faces on screen are masked),
//   clears the mask, one undo step that brings the mask back; the split
//   is even: every face below the loop in, none above, the edges between
//   the groups the loop's own; the same on level 0 itself; a loop two and
//   six rows of eight up a row of base faces snaps the group to the base
//   loop below and above it, the whole row out or in, and says so; Ctrl+G
//   with nothing masked makes none; the rounding rule on chosen patterns;
// - subdividing and deleting the highest level leave level 0's groups as
//   they were; Rebuild puts a new level 0 under the old one, each face the
//   majority of its children (found by the reversion's parent map, checked
//   on the geometry), and an undo brings the old one back;
// - Group by angle on the cube: 6 groups, one a side; on a library figure
//   and a quad-remeshed one, level 0's own split against a vote from the
//   level on screen (the coarseness of level 0 reported);
// - Shift+F: the group colours on every object, and off;
// - Ctrl+Shift+click on a side shows it alone, again hides it and shows
//   the rest, on empty space shows all; hidden faces are not picked, and a
//   stroke across them leaves every vertex they touch where it was;
// - Ctrl+click on a side masks its vertices, Ctrl+Alt+click unmasks them,
//   each one undo step;
// - dynamic topology carries the groups to its triangles and back; a
//   mirror copy keeps them on the mirrored faces; a voxel remesh moves them
//   to the new faces by the nearest face;
// - with dynamic topology on, the groups are locked: every action that
//   makes or edits them refuses with no undo step, Ctrl+G and the row
//   actions say so, the Model panel's note shows and its making buttons
//   are off; hide, isolate, Show all and the colour switch still work; off
//   again, the actions work;
// - an OBJ's g lines import as groups, export back unchanged while the
//   groups are the file's, and as new g lines once they change, which
//   import again as the same groups; the triangle export writes g lines;
// - By UV islands on an OBJ with two islands: two groups, the button off
//   for an object without UVs;
// - a .bozz and the autosave keep the faces (version 2, level 0's), names
//   and hidden flags; a version 1 record (top level's) opens rounded down
//   level by level; a scene with malformed groups is refused; an older
//   scene opens in group 0;
// - the Groups list: a row a group, a tap renames, the eye hides, the
//   trash merges the faces into the group they border most;
// - group colours (2026-11-01): a tap on a row's swatch opens the colour
//   picker and turns the colours on, a pick recolours the group's faces in
//   the Shift+F view, closing it is one undo step; the colour follows its
//   group through a rename, a delete, Remove unused, a split and a merge;
//   a .bozz and the autosave keep it (groups.colors, a u32 a group), an
//   object never coloured saves without the field, malformed colours are
//   refused;
// - the base-mesh library: each Blender Studio mesh added from Create
//   opens with its face sets (a blockout with its lumps) as level-0 groups;
// - timings on a 393k-face sphere.
import { devices, emptySpot, openForInput, openPanel, settle } from './smoke.mjs';
import { along, frames, gridDrag, mouseDrag, view } from './loopMask.mjs';
import { SELECT_ALL } from './lib.mjs';

const CTRL = 2;
const SHIFT = 8;
const ALT = 1;

/** The active object's groups: names, level-0 counts, hidden flags, and the undo index. */
const groupsOf = (page) =>
  page.evaluate(() => {
    const { session } = window.__sculpt;
    const m = session.getMesh();
    const g = session.groups;
    return {
      names: g.names(m),
      counts: g.counts(m),
      hidden: g.hiddenGroups(m),
      base: g.baseFaces(m).length,
      level0: m._meshes ? m._meshes[0].getNbFaces() : m.getNbFaces(),
      undo: session.getStateManager()._curUndoIndex,
    };
  });

/** A world point on screen, in client px. */
const screenOf = (page, p) =>
  page.evaluate((w) => {
    const { session } = window.__sculpt;
    const rect = session.getCanvas().getBoundingClientRect();
    const pr = session.getPixelRatio();
    const s = session.getCamera().project(w);
    return [rect.left + s[0] / pr, rect.top + s[1] / pr];
  }, p);

/** In the page: the active object's group of the face nearest a local point, on the level on screen. */
function groupNear(p) {
  const { session } = window.__sculpt;
  const m = session.getMesh();
  const c = m.getFaceCenters();
  let best = -1;
  let bd = Infinity;
  for (let f = 0; f < m.getNbFaces(); f++) {
    const d = Math.hypot(c[f * 3] - p[0], c[f * 3 + 1] - p[1], c[f * 3 + 2] - p[2]);
    if (d < bd) {
      bd = d;
      best = f;
    }
  }
  return session.groups.groupOfFace(m, best);
}

/** Two quads side by side in two UV islands, and one more on the second; g lines naming them. */
const uvObj = [
  'o Strip',
  'v 0 0 0',
  'v 1 0 0',
  'v 2 0 0',
  'v 3 0 0',
  'v 0 1 0',
  'v 1 1 0',
  'v 2 1 0',
  'v 3 1 0',
  'vt 0 0',
  'vt 0.4 0',
  'vt 0 1',
  'vt 0.4 1',
  'vt 0.6 0',
  'vt 0.8 0',
  'vt 1 0',
  'vt 0.6 1',
  'vt 0.8 1',
  'vt 1 1',
  'g left',
  'f 1/1 2/2 6/4 5/3',
  'g right',
  'f 2/5 3/6 7/9 6/8',
  'f 3/6 4/7 8/10 7/9',
  '',
].join('\n');

/** The g lines of an OBJ, with how many faces come before each. */
const gLines = (text) => {
  const out = [];
  let faces = 0;
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (line.startsWith('f ')) faces++;
    else if (/^g(\s|$)/.test(line)) out.push(`${faces}:${line}`);
  }
  return out;
};

/**
 * In the page or here: values one a face of level `k` (faces 4f..4f+3 a
 * face's children) rounded to level 0 level by level: a face takes what
 * most of its four children have, the earliest child on a tie.
 */
function roundLevels(values, k) {
  let cur = Array.from(values);
  for (let j = k; j >= 1; j--) {
    const out = [];
    for (let p = 0; p * 4 < cur.length; p++) {
      const c = cur.slice(p * 4, p * 4 + 4);
      let best = c[0];
      let bestN = 0;
      for (const g of c) {
        const n = c.filter((x) => x === g).length;
        if (n > bestN) {
          bestN = n;
          best = g;
        }
      }
      out.push(best);
    }
    cur = out;
  }
  return cur;
}

/** In the page: the active object's masked vertices (under 0.5). */
function maskedCount() {
  const m = window.__sculpt.session.getMesh();
  const mat = m.getMaterials();
  let n = 0;
  for (let i = 0; i < m.getNbVertices(); i++) if (mat[i * 3 + 2] < 0.5) n++;
  return n;
}

/**
 * In the page: the faces on screen with every corner masked, and the
 * level-0 faces they round down to by share (more than half of a base
 * face's faces on screen), counted here independently of the app.
 */
function maskedFaces() {
  const m = window.__sculpt.session.getMesh();
  const f = m.getFaces();
  const mat = m.getMaterials();
  const sel = m._sel ?? 0;
  const level0 = m._meshes ? m._meshes[0].getNbFaces() : m.getNbFaces();
  const span = 4 ** sel;
  const hit = new Uint32Array(level0);
  let n = 0;
  for (let i = 0; i < m.getNbFaces(); i++) {
    let all = true;
    for (let k = 0; k < 4; k++) if (f[i * 4 + k] !== 4294967295 && !(mat[f[i * 4 + k] * 3 + 2] < 0.5)) all = false;
    if (all) {
      n++;
      hit[Math.floor(i / span)]++;
    }
  }
  let base = 0;
  for (let b = 0; b < level0; b++) if (2 * hit[b] > span) base++;
  let masked = 0;
  for (let i = 0; i < m.getNbVertices(); i++) if (mat[i * 3 + 2] < 0.5) masked++;
  return { n, faces: m.getNbFaces(), base, level0, sel, masked };
}

/**
 * In the page: how the active object's faces on screen fall about the
 * height `y` (local): below it and in group `g`, above it and in `g`;
 * and how many edges lie between faces of different groups.
 */
function splitReport({ y, g = 1 }) {
  const { session } = window.__sculpt;
  const m = session.getMesh();
  const f = m.getFaces();
  const v = m.getVertices();
  const groups = session.groups.levelFaces(m);
  let below = 0;
  let belowIn = 0;
  let above = 0;
  let aboveIn = 0;
  const edges = new Map();
  let border = 0;
  for (let i = 0; i < m.getNbFaces(); i++) {
    const c = f[i * 4 + 3] === 4294967295 ? 3 : 4;
    let cy = 0;
    for (let k = 0; k < c; k++) cy += v[f[i * 4 + k] * 3 + 1];
    cy /= c;
    const inG = groups[i] === g;
    if (cy < y) {
      below++;
      if (inG) belowIn++;
    } else {
      above++;
      if (inG) aboveIn++;
    }
    for (let k = 0; k < c; k++) {
      const a = f[i * 4 + k];
      const b = f[i * 4 + ((k + 1) % c)];
      const key = a < b ? a * 4194304 + b : b * 4194304 + a;
      const o = edges.get(key);
      if (o === undefined) edges.set(key, i);
      else if (groups[o] !== groups[i]) border++;
    }
  }
  return { below, belowIn, above, aboveIn, border };
}

/** In the page: the `k`-th vertex up the sphere's front meridian from the equator (local), on the level on screen. */
function meridian(k) {
  const m = window.__sculpt.session.getMesh();
  const v = m.getVertices();
  const pts = [];
  for (let i = 0; i < m.getNbVertices(); i++) if (Math.abs(v[i * 3]) < 1e-3 && v[i * 3 + 2] > 0 && v[i * 3 + 1] >= -1e-3) pts.push([v[i * 3], v[i * 3 + 1], v[i * 3 + 2]]);
  pts.sort((a, b) => a[1] - b[1]);
  return pts[k];
}

export const suites = {
  async polyGroups(page, base, t) {
    page.on('dialog', (d) => void d.accept());
    await openForInput(page, base);
    const dev = await devices(page);
    await page.keyboard.press('3');
    await page.evaluate(() => {
      window.__sculpt.session.getSculptManager()._symmetry = false;
    });

    // --- the multires numbering, on the cube's levels ------------------------------------
    const numbering = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.addPrimitive('cube');
      const levels = cube._meshes;
      let checked = 0;
      let wrong = 0;
      let tris = 0;
      for (let l = 0; l + 1 < levels.length; l++) {
        const lo = levels[l].getFaces();
        const hi = levels[l + 1].getFaces();
        for (let f = 0; f < levels[l].getNbFaces(); f++) {
          if (lo[f * 4 + 3] === 4294967295) {
            tris++;
            continue;
          }
          for (let k = 0; k < 4; k++) {
            const child = Array.from(hi.subarray((4 * f + k) * 4, (4 * f + k) * 4 + 4));
            checked++;
            // The child at corner k keeps that corner's vertex number (even vertices keep theirs).
            if (child[k] !== lo[f * 4 + k]) wrong++;
          }
        }
      }
      return { checked, wrong, tris, levels: levels.length, top: cube.getNbFaces() };
    });
    t.ok(numbering.checked > 30000 && numbering.wrong === 0, `face f's children are 4f..4f+3 of the level above, child k at corner k (${numbering.checked} children over ${numbering.levels} levels, ${numbering.wrong} wrong)`);

    // --- Ctrl+G from a loop-masked half -----------------------------------------------
    await page.evaluate(() => {
      const s = window.__sculpt.session;
      s.deleteMesh(s.getMeshes().find((m) => s.getMeshName(m) === 'Cube'));
      s.setMesh(s.getMeshes()[0]);
    });
    await view(page, [0, 12.5, 45], [0, 12.5, 0]);
    await settle(page);
    const eq = await page.evaluate(gridDrag, { name: 'Sphere', at: [0, 0, 12.5], from: [0, 1, 0], side: [1, 0, 0] });
    await dev.penDrag(along(eq.a, eq.b), null, CTRL | SHIFT);
    await settle(page);
    const below = await page.evaluate(maskedFaces);
    let before = await groupsOf(page);
    await page.keyboard.press('Control+g');
    let g = await groupsOf(page);
    t.ok(
      g.base === below.level0 && g.names.length === 2 && g.names[1] === 'Group 2' && g.counts[1] === below.base && below.base > 0 && g.counts[0] === below.level0 - below.base && g.undo === before.undo + 1,
      `Ctrl+G after a loop mask across the equator: "Group 2" of the ${below.base} of the sphere's ${below.level0} level-0 faces the ${below.n} masked faces of level ${below.sel} round down to (more than half of a base face's faces), one undo step (${JSON.stringify({ names: g.names, counts: g.counts })})`,
    );
    let split = await page.evaluate(splitReport, { y: 0 });
    t.ok(
      split.belowIn === split.below && split.aboveIn === 0 && split.border === 256,
      `the split follows the loop exactly at the top level: of the ${split.below} faces below it ${split.belowIn} are in "Group 2", of the ${split.above} above ${split.aboveIn}; ${split.border} edges between the groups, the loop's 256`,
    );
    const maskCleared = await page.evaluate(maskedCount);
    t.ok(maskCleared === 0, `and the mask is cleared with it (${maskCleared} vertices masked)`);
    await page.evaluate(() => window.__sculpt.session.undo());
    g = await groupsOf(page);
    const maskBack = await page.evaluate(maskedCount);
    t.ok(g.names.length === 1 && g.counts[0] === below.level0 && maskBack === below.masked, `one undo takes the group off and puts the mask back (${g.names.length} group, ${maskBack} of ${below.masked} vertices masked)`);
    await page.evaluate(() => window.__sculpt.session.redo());
    g = await groupsOf(page);
    t.ok(g.names.length === 2 && g.counts[1] === below.base && (await page.evaluate(maskedCount)) === 0, 'and a redo puts the group back and clears the mask again');
    await page.keyboard.press('Control+c'); // clear the mask
    before = await groupsOf(page);
    await page.keyboard.press('Control+g');
    g = await groupsOf(page);
    t.ok(g.names.length === 2 && g.undo === before.undo, 'Ctrl+G with nothing masked makes no group');

    // --- the loop mask then Ctrl+G, the split even ------------------------------------
    // Owner report, 2026-11-01: an uneven split along the loop. On the
    // base level the group always followed the mask exactly; what looked
    // uneven was the colours (a vertex colour a border vertex, so the faces
    // along it were half one colour in face order) and the mask left on.
    // Up the levels the rounding went by each base face's earliest child,
    // which turns with its corner order: a loop across the middle of a row
    // of base faces split the row 24 to 8.
    /** The loop mask down across the sphere's front at a local point, then Ctrl+G; the group's split about `y`. */
    const loopThenGroup = async (at, y) => {
      await page.keyboard.press('Control+c');
      const d = await page.evaluate(gridDrag, { name: 'Sphere', at, from: [0, 1, 0], side: [1, 0, 0] });
      await dev.penDrag(along(d.a, d.b), null, CTRL | SHIFT);
      await settle(page);
      const loop = await page.evaluate(() => window.__sculpt.input.loopMask.last);
      const masked = await page.evaluate(maskedFaces);
      const was = await groupsOf(page);
      await page.keyboard.press('Control+g');
      const now = await groupsOf(page);
      const report = await page.evaluate(splitReport, { y, g: now.names.length - 1 });
      const snapped = await page.evaluate(() => window.__sculpt.session.groups.lastSnapped && [...document.querySelectorAll('.sculpt-toast')].some((e) => /nearest base-mesh edges/.test(e.textContent)));
      return { loop, masked, was, now, report, snapped };
    };
    await page.evaluate(() => window.__sculpt.session.undo()); // the group off, the mask back
    await page.keyboard.press('Control+c');
    // Level 0, the base level on screen: the loop is level 0's own.
    await page.evaluate(() => window.__sculpt.session.selectLevel(0));
    await settle(page);
    let run = await loopThenGroup([0, 0, 12.5], 0);
    t.ok(
      run.loop?.kind === 'loop' && run.loop.loopLength === 32 && run.report.belowIn === run.report.below && run.report.aboveIn === 0 && run.report.border === 32 && !run.snapped,
      `on level 0 (${run.masked.faces} faces), the loop mask across the equator then Ctrl+G: every one of the ${run.report.below} faces below the loop in the new group, ${run.report.aboveIn} of the ${run.report.above} above; ${run.report.border} edges between the groups, the loop's ${run.loop?.loopLength}`,
    );
    await page.evaluate(() => window.__sculpt.session.undo());
    await page.keyboard.press('Control+c');
    await page.evaluate(() => {
      const s = window.__sculpt.session;
      s.selectLevel(s.getMesh()._meshes.length - 1);
    });
    await settle(page);
    // The top level, a loop two and six rows of eight up a row of base faces.
    const meridianRows = await page.evaluate((src) => {
      const meridian = new Function(`return ${src}`)();
      return [meridian(2), meridian(6)];
    }, meridian.toString());
    // The row is 32 base faces round the sphere, 64 top faces each.
    for (const [k, at, joins] of [
      [2, meridianRows[0], false],
      [6, meridianRows[1], true],
    ]) {
      run = await loopThenGroup(at, 0);
      const rowIn = joins ? 32 * 64 : 0;
      t.ok(
        run.loop?.kind === 'loop' && run.report.belowIn === run.report.below && run.report.aboveIn === rowIn && run.report.border === 256 && run.snapped && run.now.counts[run.now.names.length - 1] === run.masked.base,
        `a loop ${k} rows of 8 up the row of base faces above the equator (top level): the group snaps to the base-face loop ${joins ? 'above it, the whole row in' : 'below it, the whole row out'} (all ${run.report.below} faces below the equator in, ${run.report.aboveIn} above, the row's ${rowIn}); ${run.report.border} edges between the groups, one even loop of 256; the toast says it went to the base mesh's edges (${JSON.stringify({ snapped: run.snapped, counts: run.now.counts })})`,
      );
      // The second stays: the scene round trip below wants the sphere grouped.
      if (!joins) await page.evaluate(() => window.__sculpt.session.undo());
    }
    await page.keyboard.press('Control+c');

    // --- storage on level 0, exact inheritance, the rounding -----------------------------
    const store = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.addPrimitive('cube');
      session.setMesh(cube);
      const groups = session.groups;
      groups.byAngle(cube, 40); // six names to number faces with
      const base = groups.baseFaces(cube);
      // A pattern with no structure to it, written as an edit would.
      for (let f = 0; f < base.length; f++) base[f] = (f * 7 + (f >> 3)) % 6;
      groups.touch(cube);
      const levels = cube._meshes.length;
      let wrong = 0;
      let checked = 0;
      for (let k = 0; k < levels; k++) {
        const at = groups.levelFaces(cube, k);
        if (at.length !== cube._meshes[k].getNbFaces()) wrong++;
        for (let f = 0; f < at.length; f++, checked++) if (at[f] !== base[f >> (2 * k)]) wrong++;
      }
      return { len: base.length, level0: cube._meshes[0].getNbFaces(), top: cube.getNbFaces(), levels, wrong, checked, saved: groups.serialize(cube).faces.length };
    });
    t.ok(store.len === store.level0 && store.saved === store.level0 && store.top === store.level0 * 4 ** (store.levels - 1), `groups are stored one a level-0 face: ${store.len} on the cube (its top level ${store.top}), and saved so`);
    t.ok(store.wrong === 0, `at each of the ${store.levels} levels face f takes its level-0 ancestor's (f >> 2k) group exactly (${store.checked} faces, ${store.wrong} wrong)`);
    // The rounding: patterns on the top level of base faces 0..5, by their
    // level-1 children (16 top faces each) and level-2 grandchildren (4).
    const rounding = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      const levels = cube._meshes.length;
      const flags = new Uint32Array(cube.getNbFaces());
      const span = 4 ** (levels - 2); // a level-1 child's top faces
      const child = (p, c) => flags.fill(1, (4 * p + c) * span, (4 * p + c + 1) * span);
      const grand = (p, c, g) => flags.fill(1, ((4 * p + c) * 4 + g) * (span / 4), ((4 * p + c) * 4 + g + 1) * (span / 4));
      [0, 1, 2].forEach((c) => child(0, c)); // three of four children: 48 of 64, joins
      [0, 3].forEach((c) => child(1, c)); // exactly half, the first child among them: stays
      [1, 2].forEach((c) => child(2, c)); // exactly half, not the first: stays alike
      child(3, 0); // one of four: stays
      // Half and one grandchild more (36 of 64): joins.
      [0, 1].forEach((c) => child(4, c));
      grand(4, 2, 0);
      // Children 0 and 1 three quarters each (24 of 64, under half): stays,
      // though level by level it used to join on child 0's tie.
      for (const c of [0, 1]) for (const g of [0, 1, 2]) grand(5, c, g);
      const out = session.groups.roundDown(cube, flags);
      return Array.from(out.subarray(0, 6));
    });
    t.eq(rounding.join(','), '1,0,0,0,1,0', 'rounding a top-level selection to level 0 by share: 48 of 64 top faces joins, exactly half stays whichever children hold it, 16 of 64 stays, 36 of 64 joins, 24 of 64 stays');
    // A group assigned at level 0 directly: just the masked faces.
    const assignLow = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      session.selectLevel(0);
      const mat = cube.getMaterials();
      const f = cube.getFaces();
      for (let i = 0; i < cube.getNbVertices(); i++) mat[i * 3 + 2] = 1;
      for (let k = 0; k < 4; k++) mat[f[5 * 4 + k] * 3 + 2] = 0; // face 5's corners masked
      const g = session.groups.fromMask(cube);
      const base = session.groups.baseFaces(cube);
      const top = session.groups.levelFaces(cube, cube._meshes.length - 1);
      const span = 4 ** (cube._meshes.length - 1);
      session.selectLevel(cube._meshes.length - 1);
      return { g, at5: base[5], at4: base[4], at6: base[6], under: Array.from(new Set(top.subarray(5 * span, 6 * span))), next: top[6 * span] };
    });
    t.ok(assignLow.at5 === assignLow.g && assignLow.at4 !== assignLow.g && assignLow.at6 !== assignLow.g && assignLow.under.join() === String(assignLow.g) && assignLow.next !== assignLow.g, `From mask at level 0 puts the masked face in the new group, and every top face under it (${JSON.stringify(assignLow)})`);
    const sub = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      const old = session.groups.baseFaces(cube).slice();
      session.subdivide();
      const base = session.groups.baseFaces(cube);
      const k = cube._meshes.length - 1;
      const now = session.groups.levelFaces(cube, k);
      let wrong = base.length !== old.length ? 1 : 0;
      for (let i = 0; !wrong && i < base.length; i++) if (base[i] !== old[i]) wrong++;
      for (let c = 0; c < now.length; c++) if (now[c] !== old[c >> (2 * k)]) wrong++;
      return { wrong, n: now.length, levels: cube._meshes.length };
    });
    t.ok(sub.wrong === 0 && sub.n === 4 * 24576, `subdividing leaves level 0 as it was and each of the ${sub.n} new faces takes its level-0 ancestor's group (${sub.wrong} wrong)`);
    const del = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      const groups = session.groups;
      const before = groups.baseFaces(cube).slice();
      const same = (a) => a.length === before.length && a.every((x, i) => x === before[i]);
      session.deleteHighestLevel();
      const after = same(groups.baseFaces(cube));
      session.undo();
      const back = same(groups.baseFaces(cube));
      session.redo();
      return { after, back, levels: cube._meshes.length };
    });
    t.ok(del.after && del.back, `deleting the highest level leaves level 0's groups as they were, and so does its undo (${JSON.stringify(del)})`);

    // --- Rebuild: a new level 0 under the old one --------------------------------------
    const rebuild = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      const groups = session.groups;
      session.selectLevel(0);
      const old0 = cube._meshes[0];
      const oldBase = groups.baseFaces(cube);
      // Three groups in a pattern that gives two-two ties (A A B B by fours)
      // and, every sixteenth face, majorities.
      for (let f = 0; f < oldBase.length; f++) oldBase[f] = (((f >> 1) + (f >> 3)) % 2) + (f % 16 === 0 ? 2 : 0);
      groups.touch(cube);
      const kept = oldBase.slice();
      const ok = session.reverse();
      const low = cube._meshes[0];
      const base = groups.baseFaces(cube);
      const parent = groups.parents.get(old0)?.parent;
      // The parent map against the geometry: each old face holds exactly
      // one corner of its parent (its corner child), each parent four.
      const vmap = low._vertMapping;
      const lf = low.getFaces();
      const of = old0.getFaces();
      let geomWrong = 0;
      const kids = new Map();
      for (let f = 0; f < old0.getNbFaces(); f++) {
        const p = parent[f];
        const corners = new Set(Array.from(lf.subarray(p * 4, p * 4 + 4)).map((v) => vmap[v]));
        let n = 0;
        for (let k = 0; k < 4; k++) if (corners.has(of[f * 4 + k])) n++;
        if (n !== 1) geomWrong++;
        if (!kids.has(p)) kids.set(p, []);
        kids.get(p).push(f);
      }
      for (const list of kids.values()) if (list.length !== 4) geomWrong++;
      let moved = 0;
      for (let f = 0; f < old0.getNbFaces(); f++) if (parent[f] !== f >> 2) moved++;
      // The new level 0, by majority of the children in index order (earliest on a tie).
      let majWrong = 0;
      let ties = 0;
      let majorities = 0;
      for (let p = 0; p < low.getNbFaces(); p++) {
        const c = (kids.get(p) ?? []).sort((a, b) => a - b).map((f) => kept[f]);
        let best = c[0];
        let bestN = 0;
        for (const g of c) {
          const n = c.filter((x) => x === g).length;
          if (n > bestN) {
            bestN = n;
            best = g;
          }
        }
        if (bestN === 2 && new Set(c).size === 2) ties++;
        else if (bestN >= 2) majorities++;
        if (base[p] !== best) majWrong++;
      }
      // Above it, each face takes its ancestor's exactly, the old level 0 through the map.
      const one = groups.levelFaces(cube, 1);
      let inherit = 0;
      for (let f = 0; f < one.length; f++) if (one[f] !== base[parent[f]]) inherit++;
      const top = groups.levelFaces(cube, cube._meshes.length - 1);
      const shift = 2 * (cube._meshes.length - 2);
      for (let f = 0; f < top.length; f++) if (top[f] !== base[parent[f >> shift]]) inherit++;
      const n = { low: low.getNbFaces(), old: old0.getNbFaces() };
      session.undo();
      const back = groups.baseFaces(cube);
      const restored = cube._meshes[0] === old0 && back.length === kept.length && back.every((x, i) => x === kept[i]);
      return { ok, n, geomWrong, moved, majWrong, ties, majorities, inherit, restored };
    });
    t.ok(rebuild.ok && rebuild.geomWrong === 0, `Rebuild puts a ${rebuild.n.low}-face level 0 under the ${rebuild.n.old}-face one, each old face holding exactly one corner of the parent its map names (${rebuild.geomWrong} wrong; ${rebuild.moved} of ${rebuild.n.old} faces not under face f >> 2)`);
    t.ok(rebuild.majWrong === 0 && rebuild.ties > 0 && rebuild.majorities > 0, `its groups are the majority of each face's children, the earliest child on a tie (${rebuild.majWrong} wrong; ${rebuild.ties} ties, ${rebuild.majorities} majorities)`);
    t.ok(rebuild.inherit === 0, `and every face above takes its new level-0 ancestor's group exactly (${rebuild.inherit} wrong)`);
    t.ok(rebuild.restored, 'an undo brings the old level 0 back with its own groups');

    // --- group by angle on the cube: six sides ------------------------------------------
    const angle = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      session.selectLevel(cube._meshes.length - 1);
      const t0 = performance.now();
      const n = session.groups.byAngle(cube, 40);
      const ms = performance.now() - t0;
      const counts = session.groups.counts(cube);
      const vote = session.groups.byAngle(cube, 40, 'vote');
      const voteCounts = session.groups.counts(cube);
      session.undo();
      return { n, ms, base: session.groups.baseFaces(cube).length, faces: cube.getNbFaces(), counts, vote, voteCounts };
    });
    t.ok(angle.n === 6 && angle.counts.every((c) => c === angle.base / 6), `Group by angle (40 degrees) on the cube: 6 groups, one a side of its ${angle.base} level-0 faces (${angle.counts.join(', ')}; ${angle.ms.toFixed(0)} ms from ${angle.faces} faces on screen)`);
    t.ok(angle.vote === 6 && angle.voteCounts.every((c) => c === angle.base / 6), `and a vote from the level on screen agrees there (${angle.voteCounts.join(', ')})`);

    // --- by angle on figures, and how coarse level 0 is ---------------------------------
    const figure = await page.evaluate(async () => {
      const { session, modelPanel } = window.__sculpt;
      const keep = session.getMesh();
      const groups = session.groups;
      const nbOf = (m) => m.getNbFaces();
      /** Groups whose level-0 faces are not one connected piece, and groups of under 4 faces. */
      const quality = (m) => {
        const l0 = m._meshes ? m._meshes[0] : m;
        const base = groups.baseFaces(m);
        const f = l0.getFaces();
        const parent = new Int32Array(base.length).map((_, i) => i);
        const find = (a) => {
          while (parent[a] !== a) a = parent[a] = parent[parent[a]];
          return a;
        };
        const byEdge = new Map();
        for (let i = 0; i < base.length; i++) {
          const n = f[i * 4 + 3] === 4294967295 ? 3 : 4;
          for (let k = 0; k < n; k++) {
            const a = f[i * 4 + k];
            const b = f[i * 4 + ((k + 1) % n)];
            const key = a < b ? `${a}_${b}` : `${b}_${a}`;
            const o = byEdge.get(key);
            if (o === undefined) byEdge.set(key, i);
            else if (base[o] === base[i]) parent[find(o)] = find(i);
          }
        }
        const pieces = new Map();
        for (let i = 0; i < base.length; i++) {
          const g = base[i];
          if (!pieces.has(g)) pieces.set(g, new Set());
          pieces.get(g).add(find(i));
        }
        const counts = groups.counts(m);
        return { split: [...pieces.values()].filter((p) => p.size > 1).length, tiny: counts.filter((c) => c > 0 && c < 4).length };
      };
      const run = (m) => {
        const a = groups.byAngle(m, 40);
        const qa = quality(m);
        session.undo();
        const b = groups.byAngle(m, 40, 'vote');
        const qb = quality(m);
        session.undo();
        return { level0: a, level0Split: qa.split, level0Tiny: qa.tiny, vote: b, voteSplit: qb.split, voteTiny: qb.tiny };
      };
      const body = await session.addBaseMesh('body-female-stylized');
      const lib = { base: body._meshes[0].getNbFaces(), top: nbOf(body), levels: body._meshes.length, ...run(body) };
      modelPanel.quadTarget = Math.min(50000, Math.max(500, Math.round(nbOf(body) / 4)));
      const ok = await modelPanel.runQuadRemesh();
      const q = session.getMesh();
      const quad = { ok, target: modelPanel.quadTarget, base: q._meshes ? q._meshes[0].getNbFaces() : nbOf(q), levels: q._meshes?.length ?? 1, ...run(q) };
      session.deleteMesh(q);
      session.setMesh(keep);
      return { lib, quad, sphere: (session.getMeshes().find((m) => session.getMeshName(m) === 'Sphere'))._meshes[0].getNbFaces() };
    });
    t.ok(figure.lib.level0 > 1 && figure.lib.level0Split === 0, `by angle on a library figure (${figure.lib.base} level-0 faces, ${figure.lib.top} on screen over ${figure.lib.levels} levels): level 0's split makes ${figure.lib.level0} groups, every one a connected piece (${figure.lib.level0Tiny} under 4 faces); a vote from the level on screen makes ${figure.lib.vote}, ${figure.lib.voteSplit} of them in pieces and ${figure.lib.voteTiny} under 4 faces`);
    t.ok(figure.quad.ok && figure.quad.levels === 1 && figure.quad.level0 === figure.quad.vote, `quad-remeshed (target ${figure.quad.target}), the figure is one level of ${figure.quad.base} faces, all level 0, so both ways agree (${figure.quad.level0} groups)`);
    t.ok(true, `how coarse level 0 is: the default sphere ${figure.sphere} faces, the library figure ${figure.lib.base}, the quad-remeshed figure ${figure.quad.base}`);

    // --- Shift+F: the colours -------------------------------------------------------
    await page.keyboard.press('Shift+f');
    let colors = await page.evaluate(() => {
      const { viewer, sync, session } = window.__sculpt;
      const attr = sync.geometry.getAttribute('groupColor');
      return { on: viewer.materials.getSculptGroupColors(), showing: session.groups.isShowing(), attr: !!attr, len: attr?.array.length ?? 0, need: session.getMesh().getNbVertices() * 3, checkbox: document.querySelector('[data-role="groups"] input[type="checkbox"]')?.checked };
    });
    t.ok(colors.on && colors.showing && colors.attr && colors.len >= colors.need && colors.checkbox, `Shift+F shows the group colours: a colour a vertex on the display, the panel's switch on (${JSON.stringify(colors)})`);
    await page.keyboard.press('Shift+f');
    colors = await page.evaluate(() => ({ on: window.__sculpt.viewer.materials.getSculptGroupColors(), attr: !!window.__sculpt.sync.geometry.getAttribute('groupColor') }));
    t.ok(!colors.on && !colors.attr, 'and again hides them');

    // --- Ctrl+Shift+click: isolate, invert, show all ----------------------------------
    // The cube from its front, the sphere moved out of the way.
    const cubeBox = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const sphere = session.getMeshes().find((m) => session.getMeshName(m) === 'Sphere');
      sphere.getMatrix()[12] = 400;
      const b = session.getMesh().computeWorldBound().slice();
      return b;
    });
    const mid = [(cubeBox[0] + cubeBox[3]) / 2, (cubeBox[1] + cubeBox[4]) / 2, (cubeBox[2] + cubeBox[5]) / 2];
    await view(page, [mid[0], mid[1], mid[2] + 70], mid);
    await settle(page);
    const frontLocal = await page.evaluate((w) => {
      const m = window.__sculpt.session.getMesh().getMatrix();
      return [w[0] - m[12], w[1] - m[13], w[2] - m[14]].map((x, i) => x / Math.hypot(m[i * 4], m[i * 4 + 1], m[i * 4 + 2]));
    }, [mid[0], mid[1], cubeBox[5]]);
    const front = await page.evaluate(groupNear, frontLocal);
    const centre = await screenOf(page, [mid[0], mid[1], cubeBox[5]]);
    before = await groupsOf(page);
    await mouseDrag(page, [centre], CTRL | SHIFT);
    await settle(page);
    g = await groupsOf(page);
    let click = await page.evaluate(() => window.__sculpt.input.lastGroupClick);
    t.ok(
      click?.kind === 'isolated' && click.group === front && g.hidden.filter((h) => !h).length === 1 && !g.hidden[front] && g.undo === before.undo + 1,
      `Ctrl+Shift+click on the front side shows it alone (${JSON.stringify({ click: click && { kind: click.kind, group: click.group }, front, hidden: g.hidden })})`,
    );
    const drawn = await page.evaluate(() => {
      const { sync, session } = window.__sculpt;
      return { count: sync.geometry.drawRange.count, all: session.getMesh().getNbTriangles() * 3 };
    });
    t.ok(drawn.count === drawn.all / 6, `only its triangles are drawn (${drawn.count} of ${drawn.all} indices)`);
    await mouseDrag(page, [centre], CTRL | SHIFT);
    await settle(page);
    g = await groupsOf(page);
    click = await page.evaluate(() => window.__sculpt.input.lastGroupClick);
    t.ok(click?.kind === 'inverted' && g.hidden[front] && g.hidden.filter((h) => h).length === 1, `again: it hides and the rest show (${JSON.stringify(g.hidden)})`);

    // Hidden faces are not picked, and a stroke across them leaves them be.
    const pick = await page.evaluate(
      ([x, y, f]) => {
        const { session } = window.__sculpt;
        const r = session.getCanvas().getBoundingClientRect();
        const pr = session.getPixelRatio();
        const p = session.getPicking();
        const hit = p.intersectionMouseMeshes(undefined, (x - r.left) * pr, (y - r.top) * pr);
        return { hit, group: hit ? session.groups.groupOfFace(p.getMesh(), p.getPickedFace()) : -1, front: f };
      },
      [centre[0], centre[1], front],
    );
    t.ok(!pick.hit || pick.group !== front, `a ray through the hidden side does not pick it (hit group ${pick.group})`);
    const hiddenSum = () =>
      page.evaluate((fg) => {
        const { session } = window.__sculpt;
        const m = session.getMesh();
        const groups = session.groups.levelFaces(m);
        const f = m.getFaces();
        const v = m.getVertices();
        const seen = new Set();
        let sum = 0;
        for (let i = 0; i < m.getNbFaces(); i++) {
          if (groups[i] !== fg) continue;
          for (let k = 0; k < 4; k++) {
            const j = f[i * 4 + k];
            if (seen.has(j)) continue;
            seen.add(j);
            sum += v[j * 3] * 1.7 + v[j * 3 + 1] * 2.3 + v[j * 3 + 2] * 3.1;
          }
        }
        let all = 0;
        for (let i = 0; i < m.getNbVertices() * 3; i++) all += v[i] * ((i % 7) + 1);
        return { sum, n: seen.size, all };
      }, front);
    // Seen from the front and the right at once, a stroke from the
    // hidden front across onto the right side.
    await view(page, [mid[0] + 50, mid[1] + 10, mid[2] + 50], mid);
    await settle(page);
    const hs0 = await hiddenSum();
    const strokes0 = await page.evaluate(() => window.__sculpt.input.strokeCount());
    const fromFront = await screenOf(page, [mid[0] - 4, mid[1], cubeBox[5]]);
    const ontoRight = await screenOf(page, [cubeBox[3], mid[1], mid[2] - 4]);
    await page.mouse.move(fromFront[0], fromFront[1]);
    await page.mouse.down();
    await page.mouse.move(ontoRight[0], ontoRight[1], { steps: 12 });
    await page.mouse.up();
    await settle(page);
    const hs1 = await hiddenSum();
    const strokes1 = await page.evaluate(() => window.__sculpt.input.strokeCount());
    t.ok(hs1.sum === hs0.sum && hs1.n === hs0.n, `a stroke across the hidden side leaves every vertex of it where it was (${hs0.n} vertices)`);
    t.ok(strokes1 > strokes0 && hs1.all !== hs0.all, `while it sculpts the visible side it reaches (${strokes1 - strokes0} stroke)`);
    await page.evaluate(() => window.__sculpt.session.undo());
    await view(page, [mid[0], mid[1], mid[2] + 70], mid);
    await settle(page);

    // Empty space shows all.
    // From farther off, where there is room around the cube.
    await view(page, [mid[0], mid[1], mid[2] + 250], mid);
    await settle(page);
    const empty = await emptySpot(page);
    await mouseDrag(page, [empty], CTRL | SHIFT);
    await settle(page);
    g = await groupsOf(page);
    click = await page.evaluate(() => window.__sculpt.input.lastGroupClick);
    const full = await page.evaluate(() => ({ count: window.__sculpt.sync.geometry.drawRange.count, all: window.__sculpt.session.getMesh().getNbTriangles() * 3 }));
    t.ok(click?.kind === 'showAll' && g.hidden.every((h) => !h) && full.count === full.all, `Ctrl+Shift+click on empty space shows all (${click?.kind}, ${JSON.stringify(g.hidden)})`);
    await view(page, [mid[0], mid[1], mid[2] + 70], mid);
    await settle(page);

    // --- Ctrl+click masks a group, Ctrl+Alt+click unmasks it ----------------------------
    const masked = () =>
      page.evaluate(() => {
        const m = window.__sculpt.session.getMesh();
        const mat = m.getMaterials();
        let n = 0;
        for (let i = 0; i < m.getNbVertices(); i++) if (mat[i * 3 + 2] < 0.5) n++;
        return { n, undo: window.__sculpt.session.getStateManager()._curUndoIndex };
      });
    await page.keyboard.press('Control+c');
    const frontVerts = hs0.n;
    let mk0 = await masked();
    await mouseDrag(page, [centre], CTRL);
    await settle(page);
    let mk = await masked();
    click = await page.evaluate(() => window.__sculpt.input.lastGroupClick);
    t.ok(click?.kind === 'mask' && mk.n === frontVerts && mk.undo === mk0.undo + 1, `Ctrl+click on the front side masks its ${frontVerts} vertices, one undo step (${mk.n} masked)`);
    await mouseDrag(page, [centre], CTRL | ALT);
    await settle(page);
    mk = await masked();
    t.ok(mk.n === 0, `Ctrl+Alt+click unmasks them (${mk.n} masked)`);
    await page.evaluate(() => window.__sculpt.session.undo());
    mk = await masked();
    t.eq(mk.n, frontVerts, 'an undo masks them again');
    await page.keyboard.press('Control+c');

    // --- dynamic topology, a mirror copy, a voxel remesh ---------------------------------
    const dyn = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const before = session.getMesh();
      const groupsBefore = session.groups.levelFaces(before).slice();
      const quadsBefore = before.getNbQuads();
      session.toggleDynamicTopology();
      const d = session.getMesh();
      const tri = session.groups.baseFaces(d);
      // Each quad is two triangles, in face order.
      let wrong = 0;
      let t = 0;
      const f = before.getFaces();
      for (let i = 0; i < groupsBefore.length; i++) {
        const n = f[i * 4 + 3] === 4294967295 ? 1 : 2;
        for (let k = 0; k < n; k++) if (tri[t++] !== groupsBefore[i]) wrong++;
      }
      const names = session.groups.names(d).length;
      session.toggleDynamicTopology();
      const back = session.groups.baseFaces(session.getMesh());
      let wrongBack = back.length !== tri.length ? 1 : 0;
      for (let i = 0; !wrongBack && i < back.length; i++) if (back[i] !== tri[i]) wrongBack++;
      session.undo();
      session.undo();
      return { wrong, wrongBack, names, tris: tri.length, quads: quadsBefore, same: session.getMesh() === before };
    });
    t.ok(dyn.wrong === 0 && dyn.wrongBack === 0 && dyn.names === 6 && dyn.same, `dynamic topology carries the groups to its ${dyn.tris} triangles and back (${JSON.stringify(dyn)})`);

    const mirror = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      const copy = session.mirrorMesh(cube, 'x');
      const centres = (m) => {
        const c = m.getFaceCenters();
        const M = m.getMatrix();
        const out = [];
        for (let f = 0; f < m.getNbFaces(); f += 97) {
          const [x, y, z] = [c[f * 3], c[f * 3 + 1], c[f * 3 + 2]];
          out.push([f, M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14]]);
        }
        return out;
      };
      const a = centres(cube);
      const bAll = (() => {
        const c = copy.getFaceCenters();
        const M = copy.getMatrix();
        const out = [];
        for (let f = 0; f < copy.getNbFaces(); f++) {
          const [x, y, z] = [c[f * 3], c[f * 3 + 1], c[f * 3 + 2]];
          out.push([f, M[0] * x + M[4] * y + M[8] * z + M[12], M[1] * x + M[5] * y + M[9] * z + M[13], M[2] * x + M[6] * y + M[10] * z + M[14]]);
        }
        return out;
      })();
      const ga = session.groups.levelFaces(cube);
      const gb = session.groups.levelFaces(copy);
      let wrong = 0;
      for (const [f, x, y, z] of a) {
        let best = -1;
        let bd = Infinity;
        for (const [h, X, Y, Z] of bAll) {
          const d = (X + x) ** 2 + (Y - y) ** 2 + (Z - z) ** 2;
          if (d < bd) {
            bd = d;
            best = h;
          }
        }
        if (gb[best] !== ga[f]) wrong++;
      }
      const names = session.groups.names(copy).join('|') === session.groups.names(cube).join('|');
      session.deleteMesh(copy);
      session.setMesh(cube);
      return { wrong, n: a.length, names };
    });
    t.ok(mirror.wrong === 0 && mirror.names, `a mirror copy keeps each face's group on its mirrored face (${mirror.n} sampled, ${mirror.wrong} wrong)`);
    const remesh = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      // Each side's group, by its outward axis.
      const sideGroup = {};
      const c = cube.getFaceCenters();
      const unit = (a) => {
        const out = new Float32Array(a.length);
        for (let i = 0; i < a.length; i += 3) {
          const l = Math.hypot(a[i], a[i + 1], a[i + 2]) || 1;
          out[i] = a[i] / l;
          out[i + 1] = a[i + 1] / l;
          out[i + 2] = a[i + 2] / l;
        }
        return out;
      };
      const n = unit(cube.getFaceNormals());
      const g = session.groups.levelFaces(cube);
      for (let f = 0; f < cube.getNbFaces(); f++) {
        for (let k = 0; k < 3; k++) {
          if (Math.abs(n[f * 3 + k]) > 0.99) sideGroup[`${k}${n[f * 3 + k] > 0 ? '+' : '-'}`] = g[f];
        }
      }
      session.setRemeshResolution(60);
      const t0 = performance.now();
      session.voxelRemesh();
      const ms = performance.now() - t0;
      const m = session.getMesh();
      const mc = m.getFaceCenters();
      const mn = unit(m.getFaceNormals());
      const mg = session.groups.levelFaces(m);
      let flat = 0;
      let right = 0;
      for (let f = 0; f < m.getNbFaces(); f++) {
        for (let k = 0; k < 3; k++) {
          if (Math.abs(mn[f * 3 + k]) < 0.99) continue;
          flat++;
          if (mg[f] === sideGroup[`${k}${mn[f * 3 + k] > 0 ? '+' : '-'}`]) right++;
        }
      }
      void c;
      void mc;
      return { flat, right, names: session.groups.names(m).length, ms, faces: m.getNbFaces() };
    });
    t.ok(remesh.names === 6 && remesh.flat > 1000 && remesh.right / remesh.flat > 0.98, `a voxel remesh gives the new faces the group of the nearest old one (${remesh.right} of ${remesh.flat} flat faces on their side's group; ${remesh.ms.toFixed(0)} ms)`);
    await page.evaluate(() => window.__sculpt.session.undo());

    // --- persistence: a .bozz, a malformed one, an older one, the autosave --------------
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      session.groups.rename(cube, 2, 'Top side');
      session.groups.setHidden(cube, 4, true);
    });
    const saved = await groupsOf(page);
    const roundTrip = await page.evaluate(async () => {
      const { file, session } = window.__sculpt;
      const bytes = await file.pack();
      const rec = await file.unpack(bytes);
      const cubeRec = rec.meshes.find((m) => m.name === 'Cube');
      const shape = cubeRec?.groups && {
        v: cubeRec.groups.v,
        faces: cubeRec.groups.faces.constructor.name,
        len: cubeRec.groups.faces.length,
        names: cubeRec.groups.names,
        hidden: cubeRec.groups.hidden && [cubeRec.groups.hidden.constructor.name, ...cubeRec.groups.hidden],
      };
      const sphereRec = rec.meshes.find((m) => m.name === 'Sphere');
      await file.open(bytes);
      const cube = session.getMeshes().find((m) => session.getMeshName(m) === 'Cube');
      session.setMesh(cube);
      return { shape, sphereGroups: sphereRec?.groups ? sphereRec.groups.names : null };
    });
    t.ok(
      roundTrip.shape && roundTrip.shape.v === 2 && roundTrip.shape.faces === 'Uint32Array' && roundTrip.shape.len === saved.base && saved.base === saved.level0 && roundTrip.shape.names.join('|') === saved.names.join('|') && roundTrip.shape.hidden?.[0] === 'Uint8Array' && roundTrip.shape.hidden[5] === 1,
      `a .bozz carries groups: { v: 2, faces: Uint32Array of level 0's ${saved.base}, names, hidden: Uint8Array a group } (${JSON.stringify(roundTrip.shape && { ...roundTrip.shape, names: roundTrip.shape.names.length })})`,
    );
    t.ok(roundTrip.sphereGroups && roundTrip.sphereGroups.length === 2, 'the sphere its own (from Ctrl+G)');
    g = await groupsOf(page);
    t.ok(g.names.join('|') === saved.names.join('|') && g.counts.join() === saved.counts.join() && g.hidden.join() === saved.hidden.join(), `and opened again, the same groups, names and hidden side (${g.names.join(', ')})`);
    const refused = await page.evaluate(async () => {
      const { file } = window.__sculpt;
      const out = {};
      const base = await file.unpack(await file.pack());
      const tries = {
        'a face in a group there is not': (r) => (r.meshes[0].groups.faces[0] = 99),
        'faces short of level 0': (r) => (r.meshes[0].groups.faces = r.meshes[0].groups.faces.slice(1)),
        'version 2 sized to the top level': (r) => (r.meshes[0].groups.faces = new Uint32Array(r.meshes[0].nbBaseFaces * 4 ** (r.meshes[0].levels.length - 1))),
        'hidden flags short of the names': (r) => (r.meshes[0].groups.hidden = new Uint8Array(1)),
        'a version there is not': (r) => (r.meshes[0].groups.v = 3),
        'version 1 sized to level 0': (r) => (r.meshes[0].groups.v = 1),
        'no names': (r) => (r.meshes[0].groups.names = []),
      };
      for (const [what, edit] of Object.entries(tries)) {
        const rec = structuredClone(base);
        const i = rec.meshes.findIndex((m) => m.groups);
        rec.meshes.unshift(rec.meshes.splice(i, 1)[0]);
        rec.active = 0;
        edit(rec);
        try {
          await file.unpack(await file.packRecord(rec));
          out[what] = 'opened';
        } catch (err) {
          out[what] = String(err.message);
        }
      }
      // An older scene: no groups field at all.
      const older = structuredClone(base);
      for (const m of older.meshes) delete m.groups;
      await file.open(await file.packRecord(older));
      const { session } = window.__sculpt;
      out.older = session.getMeshes().map((m) => session.groups.names(m).length + ':' + session.groups.counts(m)[0] + '/' + session.groups.baseFaces(m).length);
      await file.open(await file.packRecord(base));
      return out;
    });
    const refusals = Object.entries(refused).filter(([k]) => k !== 'older');
    t.ok(
      refusals.every(([, why]) => /poly groups/.test(why)),
      `a scene with malformed groups is refused, saying so (${refusals.map(([k, v]) => `${k}: ${v.replace(/.*poly groups[: (]*/, '')}`).join('; ')})`,
    );
    t.ok(refused.older.every((x) => /^1:(\d+)\/\1$/.test(x)), `an older scene opens with every face in group 0 (${refused.older.join(', ')})`);
    // A version 1 record (2026-10-31): one group a face of the top level.
    // Level 0 face 0's top faces are made so a flat vote and level by level
    // part ways: children 0 and 1 three quarters "Top side" (2), the rest
    // "Group 5" (4); level by level 2 wins the tie at child 0, flat 4 wins 40 to 24.
    const v1 = await page.evaluate(async (roundSrc) => {
      const roundLevels = new Function(`return ${roundSrc}`)();
      const { file, session } = window.__sculpt;
      const orig = await file.pack();
      const rec = await file.unpack(orig);
      const m = rec.meshes.find((x) => x.name === 'Cube');
      const cube = session.getMeshes().find((x) => session.getMeshName(x) === 'Cube');
      const k = m.levels.length - 1;
      const top = new Uint32Array(session.groups.levelFaces(cube, k));
      const span = 4 ** k;
      const g = span / 16; // a level-2 face's top faces
      top.fill(4, 0, span);
      for (const c of [0, 1]) for (const gc of [0, 1, 2]) top.fill(2, (c * 4 + gc) * g, (c * 4 + gc + 1) * g);
      const expect = roundLevels(top, k);
      m.groups = { ...m.groups, v: 1, faces: top };
      await file.open(await file.packRecord(rec));
      const now = session.getMeshes().find((x) => session.getMeshName(x) === 'Cube');
      const base = Array.from(session.groups.baseFaces(now));
      let wrong = base.length !== expect.length ? 1 : 0;
      for (let i = 0; i < base.length; i++) if (base[i] !== expect[i]) wrong++;
      const saved = session.groups.serialize(now);
      const flat = Array.from(top.subarray(0, span)).filter((x) => x === 4).length;
      await file.open(orig);
      return { wrong, n: base.length, face0: base[0], flat, v: saved.v, len: saved.faces.length };
    }, roundLevels.toString());
    t.ok(v1.wrong === 0 && v1.face0 === 2 && v1.flat === 40 && v1.v === 2 && v1.len === v1.n, `a version 1 record opens rounded down to level 0 level by level (${v1.n} faces, ${v1.wrong} off; face 0 in group ${v1.face0 + 1} though ${v1.flat} of its 64 top faces are in group 5), and saves again as version 2`);

    await page.evaluate(() => {
      const { session } = window.__sculpt;
      session.setMesh(session.getMeshes().find((m) => session.getMeshName(m) === 'Cube'));
    });
    await page.evaluate(() => window.__sculpt.persist.markDirty());
    await page.evaluate(() => window.__sculpt.persist.flush());
    await page.goto(`${base}/?sculpt=1&q=low&start=sphere`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__sculpt && !document.getElementById('overlay'), null, { timeout: 90_000 });
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      session.setMesh(session.getMeshes().find((m) => session.getMeshName(m) === 'Cube'));
    });
    g = await groupsOf(page);
    t.ok(g.names.join('|') === saved.names.join('|') && g.counts.join() === saved.counts.join() && g.hidden.join() === saved.hidden.join(), `the autosave keeps them through a reload (${g.names.length} groups, side ${saved.hidden.indexOf(true) + 1} hidden)`);
    const drawnAfter = await page.evaluate(() => ({ count: window.__sculpt.sync.geometry.drawRange.count, all: window.__sculpt.session.getMesh().getNbTriangles() * 3 }));
    const nHidden = saved.hidden.filter(Boolean).length;
    t.ok(nHidden > 0 && drawnAfter.count === (drawnAfter.all * (6 - nHidden)) / 6, `and the hidden sides are still not drawn (${drawnAfter.count} of ${drawnAfter.all}, ${nHidden} hidden)`);

    // --- the Groups list ------------------------------------------------------------
    t.ok(await openPanel(page, 'Model'), 'the Model panel opens');
    const rows = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[data-role="groups-list"] .groups-row')].map((r) => ({
          name: r.querySelector('.groups-row__name')?.textContent ?? r.querySelector('input')?.value,
          hidden: r.classList.contains('groups-row--hidden'),
          swatch: r.querySelector('.groups-row__swatch')?.style.background ?? '',
        })),
      );
    let list = await rows();
    t.ok(list.length === 6 && list[2].name === 'Top side' && list[4].hidden && new Set(list.map((r) => r.swatch)).size === 6, `the list has a row a group, each its own colour, the hidden one dimmed (${list.map((r) => r.name + (r.hidden ? ' (hidden)' : '')).join(', ')})`);
    const tapIn = async (sel) => {
      await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center', behavior: 'instant' }), sel);
      await frames(page);
      const box = await page.locator(sel).first().boundingBox();
      await dev.tap([box.x + box.width / 2, box.y + box.height / 2]);
    };
    await tapIn('[data-role="groups-list"] .groups-row[data-group="1"] .groups-row__name');
    await page.keyboard.press(SELECT_ALL);
    await page.keyboard.type('Left side');
    await page.keyboard.press('Enter');
    g = await groupsOf(page);
    list = await rows();
    t.ok(g.names[1] === 'Left side' && list[1].name === 'Left side', `a tap on a name renames the group (${g.names[1]})`);
    await tapIn('[data-role="groups-list"] .groups-row[data-group="0"] [data-role="group-eye"]');
    g = await groupsOf(page);
    t.ok(g.hidden[0] && g.hidden[4], `a tap on the eye hides the group (${JSON.stringify(g.hidden)})`);
    await tapIn('[data-role="groups-show-all"]');
    g = await groupsOf(page);
    t.ok(g.hidden.every((h) => !h), 'Show all shows them all');
    const counts0 = g.counts;
    await tapIn('[data-role="groups-list"] .groups-row[data-group="5"] [data-role="group-delete"]');
    g = await groupsOf(page);
    t.ok(
      g.names.length === 5 && g.counts.reduce((a, b) => a + b, 0) === saved.base && Math.max(...g.counts) === counts0[5] * 2 && !g.names.includes(saved.names[5]),
      `delete merges the group's faces into a group it borders, and the rows close up (${g.counts.join(', ')})`,
    );
    await page.evaluate(() => window.__sculpt.session.undo());
    g = await groupsOf(page);
    t.ok(g.names.length === 6 && g.counts.join() === counts0.join(), 'an undo brings the group back');

    // --- an OBJ's g lines, both exports, and UV islands ---------------------------------
    const imported = await page.evaluate(async (src) => {
      const { fileActions, session } = window.__sculpt;
      await fileActions.importObj(src, false, 'UV strip');
      const m = session.getMesh();
      const l0 = session.groups.levelFaces(m, 0);
      return { names: session.groups.names(m), l0: Array.from(l0), hasUV: session.hasUVIslands(m), uvButton: !document.querySelector('[data-role="groups-by-uv"]')?.disabled };
    }, uvObj);
    t.ok(imported.names.join('|') === 'left|right' && imported.l0.join(',') === '0,1,1', `an OBJ's g lines import as groups: faces 1 in "left", 2 and 3 in "right" (${JSON.stringify(imported)})`);
    let out = await page.evaluate(() => window.__sculpt.fileActions.originalObj().text);
    t.eq(gLines(out).join(' | '), gLines(uvObj).join(' | '), 'the numbered export writes the g lines back as they were while the groups are the file\'s');
    t.ok(/\ng left\n/.test(await page.evaluate(() => window.__sculpt.file.toOBJ())), 'and the triangle export writes g lines too');
    // Regroup: the third face into a group of its own, renamed.
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      const m = session.getMesh();
      session.selectLevel(0);
      const mat = m.getMaterials();
      const f = m.getFaces();
      for (let i = 0; i < m.getNbVertices(); i++) mat[i * 3 + 2] = 1;
      for (let k = 0; k < 4; k++) mat[f[2 * 4 + k] * 3 + 2] = 0;
      const g = session.groups.fromMask(m);
      session.groups.rename(m, g, 'end cap');
      session.selectLevel(m._meshes.length - 1);
    });
    out = await page.evaluate(() => window.__sculpt.fileActions.originalObj().text);
    t.eq(gLines(out).join(' | '), '0:g left | 1:g right | 2:g end cap', 'regrouped, the numbered export writes a g line where each group starts');
    const back = await page.evaluate(async (src) => {
      const { fileActions, session } = window.__sculpt;
      const before = session.getMesh();
      const was = { names: session.groups.names(before), l0: Array.from(session.groups.levelFaces(before, 0)) };
      await fileActions.importObj(src, false, 'UV strip again');
      const m = session.getMesh();
      const now = { names: session.groups.names(m), l0: Array.from(session.groups.levelFaces(m, 0)) };
      session.deleteMesh(m);
      session.setMesh(before);
      return { was, now };
    }, out);
    t.ok(back.now.names.join('|') === back.was.names.join('|') && back.now.l0.join() === back.was.l0.join(), `and that file imports again as the same groups, names and faces (${JSON.stringify(back.now)})`);
    t.ok(imported.hasUV && imported.uvButton, 'By UV islands is offered for an OBJ with texture coordinates');
    const uv = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const m = session.getMesh();
      const n = session.groupByUVIslands(m);
      return { n, names: session.groups.names(m), l0: Array.from(session.groups.levelFaces(m, 0)), top: session.groups.counts(m) };
    });
    t.ok(uv.n === 2 && uv.l0.join(',') === '0,1,1' && uv.names.join('|') === 'UV island 1|UV island 2', `By UV islands: two islands, the first face alone, the other two together (${JSON.stringify(uv)})`);
    const sphereUV = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const s = session.getMeshes().find((m) => session.getMeshName(m) === 'Sphere');
      session.setMesh(s);
      return { has: session.hasUVIslands(s), disabled: !!document.querySelector('[data-role="groups-by-uv"]')?.disabled };
    });
    t.ok(!sphereUV.has && sphereUV.disabled, 'and greyed out for the sphere, which has none');

    // --- Group: Visible, Auto, Clear all (owner call, 2026-11-01) ---------------------
    // The Model panel's Group sub-heading holds every way of making groups.
    const layout = await page.evaluate(() => {
      const sec = document.querySelector('[data-role="groups"]');
      const heads = [...sec.querySelectorAll('h4')].map((h) => h.textContent);
      const under = [];
      let at = null;
      for (const el of sec.querySelectorAll('h4, button[data-role^="groups-"]')) {
        if (el.matches('h4')) at = el.textContent;
        else under.push(`${at}:${el.textContent}`);
      }
      return { heads: heads.join(','), under: under.join(',') };
    });
    t.eq(layout.under, 'Group:From mask,Group:Visible,Group:Auto,Group:By angle,Group:By UV islands,Group:Clear all,Group:Remove unused,Groups:Show all', `the Groups section: a Group sub-heading with From mask, Visible, Auto, By angle, By UV islands and Clear all, then the list's Groups with Show all (${layout.heads})`);
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.addPrimitive('cube');
      session.getMeshName(cube);
      session.groups.byAngle(cube, 40);
      session.groups.setHidden(cube, 0, true);
      session.groups.setHidden(cube, 1, true);
    });
    before = await groupsOf(page);
    await tapIn('[data-role="groups-visible"]');
    g = await groupsOf(page);
    const side = before.base / 6;
    t.ok(
      g.undo === before.undo + 1 && g.names.length === 3 && g.names.join('|') === 'Group 1|Group 2|Group 7' && g.counts.join(',') === `${side},${side},${4 * side}` && g.hidden.join(',') === 'true,true,false',
      `Visible: the four sides that show become one new group, "Group 7"; the two hidden sides keep theirs, and the emptied groups go; one undo step (${JSON.stringify({ names: g.names, counts: g.counts, hidden: g.hidden })})`,
    );
    await page.evaluate(() => window.__sculpt.session.undo());
    g = await groupsOf(page);
    t.ok(g.names.length === 6 && g.hidden.filter(Boolean).length === 2, 'an undo puts the six sides back');
    // Auto: a merged pair of spheres is two separate pieces.
    const pair = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const a = session.addPrimitive('sphere');
      const b = session.addPrimitive('sphere');
      b.getMatrix()[12] += 60;
      const m = session.mergeMeshes([a, b], a);
      session.setMesh(m);
      session.setMeshName(m, 'Pair');
      return { faces: m.getNbFaces(), levels: m._meshes?.length ?? 1 };
    });
    before = await groupsOf(page);
    await tapIn('[data-role="groups-auto"]');
    g = await groupsOf(page);
    t.ok(g.undo === before.undo + 1 && g.names.length === 2 && g.counts[0] + g.counts[1] === g.base && Math.abs(g.counts[0] - g.counts[1]) < g.base * 0.05, `Auto on two merged spheres (${pair.faces} faces, ${pair.levels} level): two groups, one a piece (${g.counts.join(' + ')}), one undo step`);
    // Clear all.
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      session.groups.setHidden(session.getMesh(), 1, true);
    });
    before = await groupsOf(page);
    let clearOn = await page.evaluate(() => !document.querySelector('[data-role="groups-clear"]').disabled);
    await tapIn('[data-role="groups-clear"]');
    g = await groupsOf(page);
    const clearOff = await page.evaluate(() => document.querySelector('[data-role="groups-clear"]').disabled);
    t.ok(clearOn && g.undo === before.undo + 1 && g.names.join('|') === 'Group 1' && g.counts[0] === g.base && !g.hidden[0] && clearOff, `Clear all: every face in "Group 1", nothing hidden, one undo step; the button off once there is nothing to clear (${JSON.stringify({ names: g.names, counts: g.counts })})`);
    await page.evaluate(() => window.__sculpt.session.undo());
    g = await groupsOf(page);
    t.ok(g.names.length === 2 && g.hidden[1], 'an undo brings the two groups back, the second hidden');

    // Frame with a group hidden: only the visible piece is framed.
    const framed = await page.evaluate(() => {
      const { session, input, viewer } = window.__sculpt;
      const m = session.getMesh();
      const target = () => ({ x: viewer.getCameraState().target[0] });
      input.hooks.frameModel();
      const withHidden = target();
      session.groups.showAll(m);
      input.hooks.frameModel();
      const all = target();
      session.undo();
      return { hiddenX: withHidden.x, allX: all.x };
    });
    t.ok(Math.abs(framed.hiddenX - framed.allX) > 10, `Frame with the second sphere hidden centres on the first, not the pair (centre x ${framed.hiddenX.toFixed(1)} against ${framed.allX.toFixed(1)})`);

    // Remove unused: a group emptied by Visible goes, the rest keep their names.
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      const m = session.getMesh();
      // Every built-in action already drops a group it empties, so an
      // unused one comes from a file (another app, an older build): add
      // a name no face is in, as a loaded record would bring it.
      const saved = session.groups.serialize(m) ?? { v: 2, faces: new Uint32Array(session.groups.baseFaces(m)), names: session.groups.names(m) };
      session.groups.restore(m, { ...saved, faces: new Uint32Array(saved.faces), names: [...saved.names, 'Spare'], hidden: undefined });
    });
    const beforePrune = await groupsOf(page);
    await tapIn('[data-role="groups-remove-unused"]');
    const pruned = await groupsOf(page);
    t.ok(pruned.names.length === beforePrune.names.length - (beforePrune.counts.filter((c) => c === 0).length) && pruned.counts.every((c) => c > 0) && pruned.undo === beforePrune.undo + 1, `Remove unused drops the empty groups in one undo step (${beforePrune.names.length} to ${pruned.names.length}: ${pruned.names.join(', ')})`);

    // --- Edit: Split groups into objects, Split hidden into object, Delete hidden ------
    const editMenuItem = (label) =>
      page.evaluate((l) => {
        const { editMenu } = window.__sculpt;
        editMenu.open();
        const b = [...editMenu.pop.querySelectorAll('.file-menu__item')].find((x) => x.textContent.startsWith(l));
        const off = b.disabled;
        editMenu.close();
        return off;
      }, label);
    const pressEdit = async (label) => {
      await page.evaluate((l) => {
        const { editMenu } = window.__sculpt;
        editMenu.open();
        [...editMenu.pop.querySelectorAll('.file-menu__item')].find((x) => x.textContent.startsWith(l)).dataset.testPress = '1';
      }, label);
      await page.click('[data-test-press="1"]');
      await page.evaluate(() => document.querySelector('[data-test-press]')?.removeAttribute('data-test-press'));
      await frames(page);
    };
    const objects = () =>
      page.evaluate(() => {
        const { session } = window.__sculpt;
        const active = session.getMesh();
        return {
          n: session.getMeshes().length,
          names: session.getMeshes().map((m) => session.getMeshName(m)),
          active: active ? session.getMeshName(active) : null,
          faces: Object.fromEntries(session.getMeshes().map((m) => [session.getMeshName(m), [m._meshes ? m._meshes[0].getNbFaces() : m.getNbFaces(), m.getNbFaces(), m._meshes?.length ?? 1, m._sel ?? 0]])),
          undo: session.getStateManager()._curUndoIndex,
        };
      });
    // A cube with its six sides as groups, on a level below its top, sculpted
    // nowhere: each side an object of its own at every level.
    const splitCube = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const cube = session.addPrimitive('cube');
      session.setMeshName(cube, 'Box');
      session.groups.byAngle(cube, 40);
      ['Front', 'Back', 'Top', 'Bottom', 'Left', 'Right'].forEach((n, i) => session.groups.rename(cube, i, n));
      session.selectLevel(cube._meshes.length - 2);
      // World positions of the top level, to find each part's on.
      const top = cube._meshes[cube._meshes.length - 1];
      return { base: cube._meshes[0].getNbFaces(), top: top.getNbFaces(), levels: cube._meshes.length, sel: cube._sel, names: session.groups.names(cube) };
    });
    t.ok(!(await editMenuItem('Split groups into objects')) && (await editMenuItem('Split hidden into object')) && (await editMenuItem('Delete hidden')), 'with six groups and nothing hidden, Split groups into objects is on, the hidden ones off');
    let o0 = await objects();
    const topBefore = await page.evaluate(() => {
      const m = window.__sculpt.session.getMesh();
      const top = m._meshes[m._meshes.length - 1];
      return Array.from(top.getVertices().subarray(0, top.getNbVertices() * 3));
    });
    await pressEdit('Split groups into objects');
    let o1 = await objects();
    const sixth = splitCube.base / 6;
    const parts = ['Front', 'Back', 'Top', 'Bottom', 'Left', 'Right'];
    const shapes = parts.map((n) => o1.faces[n]);
    t.ok(
      o1.n === o0.n + 5 && !o1.names.includes('Box') && parts.every((n) => o1.names.includes(n)) && shapes.every((f) => f && f[0] === sixth && f[2] === splitCube.levels && f[3] === splitCube.sel) && o1.undo === o0.undo + 1,
      `Split groups into objects: the cube's six groups are six objects named after them (${o1.n - o0.n + 1} for 1), each ${sixth} base faces over the cube's ${splitCube.levels} levels, on its level ${splitCube.sel} as the cube was; one undo step (${JSON.stringify(shapes)})`,
    );
    const exact = await page.evaluate((before) => {
      const { session } = window.__sculpt;
      let worst = 0;
      let n = 0;
      const key = (x, y, z) => `${Math.round(x * 1e4)},${Math.round(y * 1e4)},${Math.round(z * 1e4)}`;
      const had = new Set();
      for (let i = 0; i < before.length; i += 3) had.add(key(before[i], before[i + 1], before[i + 2]));
      for (const name of ['Front', 'Back', 'Top', 'Bottom', 'Left', 'Right']) {
        const m = session.getMeshes().find((x) => session.getMeshName(x) === name);
        const top = m._meshes[m._meshes.length - 1];
        const v = top.getVertices();
        for (let i = 0; i < top.getNbVertices(); i++, n++) if (!had.has(key(v[i * 3], v[i * 3 + 1], v[i * 3 + 2]))) worst++;
      }
      return { worst, n };
    }, topBefore);
    t.ok(exact.worst === 0, `and their top levels are the cube's own vertices (${exact.n} checked, ${exact.worst} not found)`);
    await page.evaluate(() => window.__sculpt.session.undo());
    let o2 = await objects();
    t.ok(o2.n === o0.n && o2.names.includes('Box') && !o2.names.includes('Front'), `an undo puts the cube back whole (${o2.n} objects)`);
    // Hide two sides: Split hidden into object.
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      const box = session.getMeshes().find((m) => session.getMeshName(m) === 'Box');
      session.setMesh(box);
      session.groups.setHidden(box, 2, true);
    });
    t.ok(!(await editMenuItem('Split hidden into object')) && !(await editMenuItem('Delete hidden')), 'with a group hidden, Split hidden into object and Delete hidden are on');
    o0 = await objects();
    await pressEdit('Split hidden into object');
    o1 = await objects();
    const hid = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const find = (n) => session.getMeshes().find((m) => session.getMeshName(m) === n);
      const box = find('Box');
      const top = find('Top');
      return { boxGroups: box && session.groups.names(box), boxHidden: box && session.groups.hiddenGroups(box).some(Boolean), topGroups: top && session.groups.names(top) };
    });
    t.ok(
      o1.n === o0.n + 1 && o1.faces.Box?.[0] === 5 * sixth && o1.faces.Top?.[0] === sixth && o1.active === 'Box' && o1.undo === o0.undo + 1 && hid.boxGroups.join('|') === 'Front|Back|Bottom|Left|Right' && !hid.boxHidden && hid.topGroups.join('|') === 'Top',
      `Split hidden into object: the hidden side is an object named after its group, "Top" (${o1.faces.Top?.[0]} base faces); "Box" keeps the five that showed (${o1.faces.Box?.[0]}), its groups but Top, nothing hidden; one undo step`,
    );
    await page.evaluate(() => window.__sculpt.session.undo());
    // Two hidden: the part is "<object> hidden part".
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      const box = session.getMeshes().find((m) => session.getMeshName(m) === 'Box');
      session.setMesh(box);
      session.groups.setHidden(box, 3, true);
    });
    await pressEdit('Split hidden into object');
    o1 = await objects();
    t.ok(o1.faces['Box hidden part']?.[0] === 2 * sixth && o1.faces.Box?.[0] === 4 * sixth, `two groups hidden: the part is "Box hidden part" (${JSON.stringify(o1.faces['Box hidden part'])})`);
    await page.evaluate(() => window.__sculpt.session.undo());
    o0 = await objects();
    await pressEdit('Delete hidden');
    o1 = await objects();
    t.ok(o1.n === o0.n && o1.faces.Box?.[0] === 4 * sixth && o1.undo === o0.undo + 1, `Delete hidden: "Box" without its two hidden sides (${o1.faces.Box?.[0]} of ${splitCube.base} base faces), one undo step`);
    await page.evaluate(() => window.__sculpt.session.undo());
    o2 = await objects();
    t.ok(o2.faces.Box?.[0] === splitCube.base, 'and an undo brings them back');
    // A one-level object (the merged pair) splits at its level, the parts by Auto.
    const flat = 'Pair';
    {
      await page.evaluate((n) => {
        const { session } = window.__sculpt;
        const m = session.getMeshes().find((x) => session.getMeshName(x) === n);
        session.setMesh(m);
        session.groups.autoIslands(m);
      }, flat);
      o0 = await objects();
      await pressEdit('Split groups into objects');
      o1 = await objects();
      const two = o1.names.filter((n) => n.startsWith('Group'));
      t.ok(o1.n === o0.n + 1 && two.length === 2 && two.every((n) => o1.faces[n][2] === 1) && o1.faces[two[0]][0] + o1.faces[two[1]][0] === o0.faces[flat][0], `a one-level object (the merged pair) splits into its two pieces as one-level objects (${two.map((n) => o1.faces[n][0]).join(' + ')} of ${o0.faces[flat][0]} faces)`);
      await page.evaluate(() => window.__sculpt.session.undo());
    }
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      session.setMesh(session.getMeshes().find((m) => session.getMeshName(m) === 'Sphere'));
    });

    // --- the loop mask then Ctrl+G on a quad-remeshed object (one level) -------------
    const ball = await page.evaluate(async () => {
      const { session, modelPanel } = window.__sculpt;
      for (const m of session.getMeshes()) session.setMeshVisible(m, false);
      const b = session.addPrimitive('sphere');
      session.setMeshName(b, 'Ball');
      modelPanel.quadTarget = 2000;
      const ok = await modelPanel.runQuadRemesh();
      const q = session.getMesh();
      session.setMeshName(q, 'Ball');
      return { ok, faces: q.getNbFaces(), levels: q._meshes?.length ?? 1 };
    });
    await view(page, [0, 12.5, 45], [0, 12.5, 0]);
    await settle(page);
    await page.keyboard.press('Control+c');
    const qd = await page.evaluate(gridDrag, { name: 'Ball', at: [0, 0, 12.5], from: [0, 1, 0], side: [1, 0, 0] });
    await dev.penDrag(along(qd.a, qd.b), null, CTRL | SHIFT);
    await settle(page);
    const qLoop = await page.evaluate(() => window.__sculpt.input.loopMask.last);
    const qMasked = await page.evaluate(maskedFaces);
    // Each face's "every corner masked", kept to hold the group against.
    await page.evaluate(() => {
      const m = window.__sculpt.session.getMesh();
      const f = m.getFaces();
      const mat = m.getMaterials();
      window.__qualify = Array.from({ length: m.getNbFaces() }, (_, i) => [0, 1, 2, 3].every((k) => f[i * 4 + k] === 4294967295 || mat[f[i * 4 + k] * 3 + 2] < 0.5));
    });
    await page.keyboard.press('Control+g');
    const qGroups = await groupsOf(page);
    const qSplit = await page.evaluate(splitReport, { y: 1e9, g: qGroups.names.length - 1 });
    const qOff = await page.evaluate((g) => {
      const { session } = window.__sculpt;
      const groups = session.groups.levelFaces(session.getMesh());
      let off = 0;
      for (let i = 0; i < groups.length; i++) if ((groups[i] === g) !== window.__qualify[i]) off++;
      return off;
    }, qGroups.names.length - 1);
    t.ok(
      ball.ok && ball.levels === 1 && qMasked.n > ball.faces / 4 && qGroups.names.length === 2 && qGroups.counts[1] === qMasked.n && qOff === 0 && (qLoop?.kind !== 'loop' || !qLoop.closed || qSplit.border === qLoop.loopLength),
      `quad-remeshed (${ball.faces} faces, one level): the loop mask (${qLoop?.kind}${qLoop?.note ? `, "${qLoop.note}"` : ''}, ${qLoop?.side} vertices; an edge loop that spirals round and crosses itself, as QuadriFlow's do, used to fence off a few faces between its turns and mask only those) then Ctrl+G puts exactly the ${qMasked.n} masked faces in the new group (${qGroups.counts[1]}; ${qOff} faces off); ${qSplit.border} edges between the groups`,
    );
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      session.deleteMesh(session.getMesh());
      for (const m of session.getMeshes()) session.setMeshVisible(m, true);
      session.setMesh(session.getMeshes().find((m) => session.getMeshName(m) === 'Sphere'));
    });

    // --- group colours (owner request, 2026-11-01) --------------------------------------
    // A cube's six sides as groups, the colours off: a tap on a row's swatch
    // opens the colour picker (and turns the colours on), a pick recolours
    // that group's faces and closing the picker is one undo step.
    t.ok(await openPanel(page, 'Model'), 'the Model panel is open for the colours');
    await page.evaluate(() => {
      const { session, modelPanel } = window.__sculpt;
      const cube = session.addPrimitive('cube');
      session.setMeshName(cube, 'Tinted');
      session.groups.byAngle(cube, 40);
      ['Front', 'Back', 'Top', 'Bottom', 'Left', 'Right'].forEach((n, i) => session.groups.rename(cube, i, n));
      if (session.groups.isShowing()) modelPanel.onGroupColors(false);
      modelPanel.refreshGroups();
    });
    const tinted = () =>
      page.evaluate(() => {
        const { session } = window.__sculpt;
        const m = session.getMeshes().find((x) => session.getMeshName(x) === 'Tinted');
        const names = session.groups.names(m);
        return {
          names,
          colors: session.groups.colors(m),
          hex: names.map((_, g) => session.groups.colorHex(m, g)),
          showing: session.groups.isShowing(),
          undo: session.getStateManager()._curUndoIndex,
        };
      });
    const c0 = await tinted();
    await tapIn('[data-role="groups-list"] .groups-row[data-group="2"] [data-role="group-color"]');
    const opened = await page.evaluate(() => [...document.querySelectorAll('.cpick__pop')].filter((p) => !p.hidden).length);
    const c1 = await tinted();
    t.ok(opened === 1 && c1.showing && !c0.showing, `a tap on a group's swatch opens the colour picker and turns the group colours on (${opened} open)`);
    // Drag in the spectrum: previews only, no undo state while it moves.
    const field = await page.locator('.cpick__pop:not([hidden]) .cpick__field').boundingBox();
    await page.mouse.move(field.x + field.width * 0.9, field.y + field.height * 0.2);
    await page.mouse.down();
    for (const k of [0.8, 0.7, 0.95]) await page.mouse.move(field.x + field.width * k, field.y + field.height * 0.15, { steps: 2 });
    await page.mouse.up();
    const c2 = await tinted();
    t.ok(c2.undo === c1.undo && c2.colors[2] !== 0xffffffff, `moving in the picker previews the colour (#${c2.colors[2].toString(16).padStart(6, '0')}) with no undo step yet`);
    await page.keyboard.press('Escape');
    await frames(page);
    const c3 = await tinted();
    const swatchHex = await page.evaluate(() => {
      const el = document.querySelector('[data-role="groups-list"] .groups-row[data-group="2"] [data-role="group-color"]');
      return el ? getComputedStyle(el).backgroundColor : '';
    });
    t.ok(c3.undo === c1.undo + 1 && c3.colors[2] === c2.colors[2] && c3.colors.filter((c) => c === 0xffffffff).length === 5, `closing the picker makes the pick one undo step; the other groups keep their default hues (${c3.hex.join(' ')}; the row shows ${swatchHex})`);
    // The Shift+F view: every face of the group has a corner of the picked colour (linear), no face of another group.
    const shown = await page.evaluate(() => {
      const { session, sync } = window.__sculpt;
      const m = session.getMesh();
      const attr = sync.geometry.getAttribute('groupColor');
      if (!attr) return null;
      const col = attr.array;
      const packed = session.groups.colors(m)[2];
      const lin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
      const want = [(packed >> 16) & 255, (packed >> 8) & 255, packed & 255].map((c) => lin(c / 255));
      const groups = session.groups.levelFaces(m);
      const f = m.getFaces();
      const is = (v) => Math.abs(col[v * 3] - want[0]) < 1e-4 && Math.abs(col[v * 3 + 1] - want[1]) < 1e-4 && Math.abs(col[v * 3 + 2] - want[2]) < 1e-4;
      let inGroup = 0;
      let hit = 0;
      let others = 0;
      for (let i = 0; i < groups.length; i++) {
        const corners = [0, 1, 2, 3].map((k) => f[i * 4 + k]).filter((v) => v !== 4294967295);
        const any = corners.some(is);
        if (groups[i] === 2) {
          inGroup++;
          if (any) hit++;
        } else if (corners.every(is)) others++;
      }
      return { inGroup, hit, others };
    });
    t.ok(shown && shown.inGroup > 0 && shown.hit === shown.inGroup && shown.others === 0, `the Shift+F view shows the picked colour on the group's faces (${shown?.hit} of ${shown?.inGroup} faces), on no other's`);
    await page.evaluate(() => window.__sculpt.session.undo());
    const c4 = await tinted();
    t.ok(c4.colors[2] === 0xffffffff && c4.hex[2] === c0.hex[2], 'an undo puts the default hue back');
    await page.evaluate(() => window.__sculpt.session.redo());
    const c5 = await tinted();
    t.ok(c5.colors[2] === c3.colors[2], 'and a redo the pick');
    // Follows the group: rename, delete, Remove unused, split, merge.
    const follow = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const G = session.groups;
      const find = (n) => session.getMeshes().find((x) => session.getMeshName(x) === n);
      const m = find('Tinted');
      session.setMesh(m);
      const byName = (mesh) => Object.fromEntries(G.names(mesh).map((n, g) => [n, G.colorHex(mesh, g)]));
      const before = byName(m);
      G.rename(m, 2, 'Lid');
      const renamed = byName(m).Lid === before.Top;
      G.remove(m, 0);
      const afterDelete = byName(m);
      const deleted = !('Front' in afterDelete) && ['Back', 'Lid', 'Left', 'Right'].every((n) => afterDelete[n] === before[n === 'Lid' ? 'Top' : n]);
      session.undo();
      // An unused group ahead of the rest, as a file could bring it.
      const saved = G.serialize(m);
      G.restore(m, { ...saved, faces: saved.faces.map((x) => x + 1), names: ['Spare', ...saved.names], colors: Uint32Array.from([0xffffffff, ...saved.colors]) });
      const spared = byName(m);
      G.removeUnused(m);
      const pruned = byName(m);
      const prunedOk = !('Spare' in pruned) && Object.keys(pruned).length === 6 && Object.keys(pruned).every((n) => pruned[n] === spared[n]);
      session.undo();
      G.restore(m, saved);
      const split = session.splitGroups(m);
      const parts = split ? split.made.map((p) => [session.getMeshName(p), G.colorHex(p, 0)]) : [];
      const splitOk = parts.length === 6 && parts.every(([n, hex]) => hex === before[n === 'Lid' ? 'Top' : n]);
      const lid = find('Lid');
      const back = find('Back');
      const merged = session.mergeMeshes([back, lid], back);
      const mergedNames = byName(merged);
      const mergedOk = mergedNames.Lid === before.Top && mergedNames.Back === before.Back;
      session.undo();
      session.undo();
      return { renamed, deleted, prunedOk, splitOk, mergedOk, parts: parts.map((p) => p.join(' ')).join(', '), mergedNames: JSON.stringify(mergedNames) };
    });
    t.ok(follow.renamed && follow.deleted && follow.prunedOk, `the colour follows its group through a rename, a delete and Remove unused, and the other groups keep theirs (${JSON.stringify(follow)})`);
    t.ok(follow.splitOk, `Split groups into objects: each part keeps its group's colour (${follow.parts})`);
    t.ok(follow.mergedOk, `a merge unites the groups by name with their colours (${follow.mergedNames})`);
    // Saved, opened, malformed, untouched, the autosave.
    const filed = await page.evaluate(async () => {
      const { file, session } = window.__sculpt;
      const find = (n) => session.getMeshes().find((x) => session.getMeshName(x) === n);
      session.setMesh(find('Tinted'));
      const plain = session.addPrimitive('cube');
      session.setMeshName(plain, 'Plain');
      session.groups.byAngle(plain, 40);
      const bytes = await file.pack();
      const rec = await file.unpack(bytes);
      const t = rec.meshes.find((x) => x.name === 'Tinted').groups;
      const p = rec.meshes.find((x) => x.name === 'Plain').groups;
      const out = { kind: t.colors?.constructor.name, colors: t.colors ? Array.from(t.colors) : null, plainHas: 'colors' in p, plainSerial: 'colors' in session.groups.serialize(plain) };
      await file.open(bytes);
      out.reopened = session.groups.colors(find('Tinted'));
      const tries = {
        'colours short of the groups': (g) => (g.colors = g.colors.slice(1)),
        'a colour past 0xFFFFFF': (g) => (g.colors[0] = 0x1000000),
        'colours as floats': (g) => (g.colors = Float32Array.from(g.colors)),
      };
      out.refused = {};
      for (const [what, edit] of Object.entries(tries)) {
        const r = structuredClone(rec);
        edit(r.meshes.find((x) => x.name === 'Tinted').groups);
        try {
          await file.unpack(await file.packRecord(r));
          out.refused[what] = 'opened';
        } catch (err) {
          out.refused[what] = String(err.message);
        }
      }
      session.setMesh(find('Tinted'));
      return out;
    });
    t.ok(filed.kind === 'Uint32Array' && filed.colors.length === 6 && filed.colors[2] === c3.colors[2] && filed.colors.filter((c) => c === 0xffffffff).length === 5 && filed.reopened.join() === filed.colors.join(), `a .bozz keeps the colours: groups.colors a Uint32Array of 0xRRGGBB, 0xFFFFFFFF for the default (${filed.colors.map((c) => c.toString(16)).join(' ')}), and opens with them`);
    t.ok(!filed.plainHas && !filed.plainSerial, 'an object whose colours were never picked saves without the colors field');
    t.ok(Object.values(filed.refused).every((why) => /poly groups/.test(why)), `malformed colours are refused (${Object.entries(filed.refused).map(([k, v]) => `${k}: ${v.replace(/.*poly groups[: (]*/, '')}`).join('; ')})`);
    await page.evaluate(() => window.__sculpt.persist.markDirty());
    await page.evaluate(() => window.__sculpt.persist.flush());
    await page.goto(`${base}/?sculpt=1&q=low&start=sphere`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!window.__sculpt && !document.getElementById('overlay'), null, { timeout: 90_000 });
    const reloaded = await tinted();
    t.ok(reloaded.colors.join() === filed.colors.join(), `the autosave keeps them through a reload (${reloaded.colors.map((c) => c.toString(16)).join(' ')})`);
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      for (const n of ['Tinted', 'Plain']) session.deleteMesh(session.getMeshes().find((x) => session.getMeshName(x) === n));
    });

    // --- the base-mesh library's groups -------------------------------------------------
    // Each Blender Studio base mesh as Create adds it: [groups, first name,
    // last name, the first group's file faces, the file's faces] a part
    // (tools/export-basemeshes.py writes the face sets named by region,
    // basemesh-groups.mjs a blockout's lumps); one group "Group 1" where the
    // file has none.
    const LIBRARY = {"body-male-realistic":[[102,"Shin R","Thumb base L",1636,42340],[1,null,null,544,544],[1,null,null,544,544]],"body-female-realistic":[[102,"Shin R","Thumb base L",1636,42340],[1,null,null,544,544],[1,null,null,544,544]],"body-male-stylized":[[42,"Neck","Ankles",506,12500],[3,"Sclera","Pupil",512,832],[3,"Sclera","Pupil",512,832]],"body-female-stylized":[[42,"Neck","Ankles",506,12500],[3,"Sclera","Pupil",512,832],[3,"Sclera","Pupil",512,832]],"blockout-male-realistic":[[45,"Pelvis","Thumb R",3456,50672]],"blockout-female-realistic":[[43,"Pelvis","Thumb R",4144,42224]],"blockout-male-stylized":[[49,"Pelvis","Thumb R",2383,52344]],"blockout-female-stylized":[[51,"Pelvis","Thumb R",2681,39040]],"head-realistic":[[11,"Jaw","Neck base",1256,13210],[1,null,null,544,544],[1,null,null,544,544]],"head-stylized":[[12,"Neck","Neck base",506,4134],[3,"Sclera","Pupil",512,832],[3,"Sclera","Pupil",512,832]],"head-planar":[[1,null,null,5056,5056]],"head-generic":[[1,null,null,316,316]],"head-blockout":[[11,"Head","Upper eyelid R",40414,44264]],"hand-realistic":[[17,"Fingernails","Thumb base",80,3298]],"hand-stylized":[[18,"Wrist","Wrist cap",66,880]],"foot-realistic":[[12,"Ankle","Toenails",1568,5952]],"foot-stylized":[[9,"Foot","Ankle cap",290,798]],"eye-realistic":[[1,null,null,944,944]],"eye-stylized":[[3,"Sclera","Pupil",512,832]],"jaw-realistic":[[32,"Tongue","Upper central incisor R",306,5470]],"jaw-stylized":[[34,"Upper central incisor L","Lower gum base",104,6308]],"skull-realistic":[[21,"Frontal bone","Lower teeth",328,11634]],"skull-planar":[[5,"Cranium","Teeth",374,898]]};
    const library = await page.evaluate(async (lib) => {
      const { session } = window.__sculpt;
      const out = {};
      for (const [id, want] of Object.entries(lib)) {
        const n0 = session.getMeshes().length;
        await session.addBaseMesh(id);
        const made = session.getMeshes().slice(n0);
        const parts = made.map((m, i) => {
          const [n, first, last, c0, fileFaces] = want[i] ?? [];
          const names = session.groups.names(m);
          const counts = session.groups.counts(m);
          const l0 = m._meshes ? m._meshes[0].getNbFaces() : m.getNbFaces();
          const ratio = l0 / fileFaces;
          const ok =
            names.length === n &&
            (first === null ? names[0] === 'Group 1' : names[0] === first && names[names.length - 1] === last) &&
            counts[0] === c0 * ratio &&
            counts.reduce((a, b) => a + b, 0) === l0 &&
            counts.every((c) => c > 0);
          return { ok, names: names.length, first: names[0], counts0: counts[0], l0 };
        });
        const lumps = id.startsWith('blockout') ? ['Thigh L', 'Thigh R', 'Head', 'Hand L'].every((x) => session.groups.names(made[0]).includes(x)) : true;
        out[id] = { parts, count: made.length === want.length, lumps };
        session.undo();
      }
      return out;
    }, LIBRARY);
    const libBad = Object.entries(library).filter(([, r]) => !r.count || !r.lumps || r.parts.some((p) => !p.ok));
    t.ok(
      libBad.length === 0,
      `every base mesh opens with its groups on level 0: ${Object.entries(library)
        .map(([id, r]) => `${id} ${r.parts.map((p) => p.names).join('+')}`)
        .join(', ')}${libBad.length ? `; wrong: ${JSON.stringify(libBad)}` : ''}`,
    );
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      session.setMesh(session.getMeshes().find((m) => session.getMeshName(m) === 'Sphere'));
    });

    // --- timings at 393k faces ---------------------------------------------------------
    const timing = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const s = session.getMesh();
      while (s.getNbFaces() < 390000) session.subdivide();
      const groups = session.groups;
      const ms = {};
      let t0 = performance.now();
      const mat = s.getMaterials();
      const v = s.getVertices();
      for (let i = 0; i < s.getNbVertices(); i++) mat[i * 3 + 2] = v[i * 3 + 1] < 0 ? 0 : 1;
      t0 = performance.now();
      groups.fromMask(s);
      ms.fromMask = performance.now() - t0;
      t0 = performance.now();
      groups.byAngle(s, 40);
      ms.byAngle = performance.now() - t0;
      session.undo();
      t0 = performance.now();
      groups.isolate(s, 1);
      ms.isolateAndIndex = performance.now() - t0;
      t0 = performance.now();
      groups.hiddenVertices(s);
      ms.hiddenVertices = performance.now() - t0;
      t0 = performance.now();
      groups.showAll(s);
      ms.showAll = performance.now() - t0;
      t0 = performance.now();
      session.selectLevel(s._sel - 2);
      ms.inherit2Down = performance.now() - t0;
      session.selectLevel(s._meshes.length - 1);
      t0 = performance.now();
      const saved = groups.serialize(s);
      ms.serialize = performance.now() - t0;
      return { faces: s.getNbFaces(), ms, savedLen: saved?.faces.length };
    });
    const pretty = Object.entries(timing.ms)
      .map(([k, v]) => `${k} ${v.toFixed(0)} ms`)
      .join(', ');
    t.ok(timing.faces > 390000 && timing.ms.fromMask < 1000 && timing.ms.isolateAndIndex < 1000, `at ${timing.faces} faces: ${pretty}`);
    // --- locked while dynamic topology is on (owner decision, 2026-11-24) --------------
    // Last, on a fresh cube with its six sides as groups, so no later check reads its state.
    {
      await page.evaluate(() => {
        const { session } = window.__sculpt;
        const cube = session.addPrimitive('cube');
        session.setMeshName(cube, 'Locked cube');
        session.groups.byAngle(cube, 40);
      });
      // The groups are kept and follow the triangles, but cannot be made or
      // edited until dynamic topology is off; showing, hiding and isolating stay.
      await page.evaluate(() => window.__sculpt.session.toggleDynamicTopology());
      t.ok(await openPanel(page, 'Model'), 'the Model panel opens for the locked groups');
      const lockSnap = () =>
        page.evaluate(() => {
          const { session } = window.__sculpt;
          const m = session.getMesh();
          const g = session.groups;
          return {
            dyn: !!m.isDynamic,
            names: g.names(m).join('|'),
            hidden: g.hiddenGroups(m).join(','),
            base: Array.from(g.baseFaces(m)).join(','),
            undo: session.getStateManager()._curUndoIndex,
          };
        });
      const L0 = await lockSnap();
      const locked = await page.evaluate(() => {
        const { session } = window.__sculpt;
        const m = session.getMesh();
        const G = session.groups;
        return {
          fromMask: G.fromMask(m),
          byAngle: G.byAngle(m, 40),
          byAngleVote: G.byAngle(m, 40, 'vote'),
          visible: G.groupVisible(m),
          auto: G.autoIslands(m),
          clearAll: G.clearAll(m),
          removeUnused: G.removeUnused(m),
          rename: G.rename(m, 1, 'Nope'),
          colour: G.setColor(m, 1, 0x123456),
          preview: G.previewColor(m, 1, 0x123456),
          remove: G.remove(m, 1),
          uv: session.groupByUVIslands(m),
        };
      });
      const L1 = await lockSnap();
      t.ok(
        L0.dyn && locked.fromMask === -3 && locked.byAngle === 0 && locked.byAngleVote === 0 && locked.visible === -1 && locked.auto === 0 && !locked.clearAll && locked.removeUnused === 0 && !locked.rename && !locked.colour && !locked.preview && !locked.remove && locked.uv === 0 && L1.names === L0.names && L1.base === L0.base && L1.undo === L0.undo,
        `with dynamic topology on, every group action refuses and changes nothing (${JSON.stringify(locked)})`,
      );
      const kept = await page.evaluate(() => {
        const { session, modelPanel } = window.__sculpt;
        const m = session.getMesh();
        const G = session.groups;
        const hid = G.setHidden(m, 0, true);
        const iso = G.isolate(m, 1);
        const shown = G.showAll(m);
        const was = G.isShowing();
        modelPanel.onGroupColors(!was);
        const toggled = G.isShowing() !== was;
        modelPanel.onGroupColors(was);
        return { hid, iso, shown, toggled };
      });
      const S2 = await lockSnap();
      t.ok(kept.hid && kept.iso === 'isolated' && kept.shown && kept.toggled && S2.undo > L1.undo, `hide, isolate, Show all and the group colours still work while locked (${JSON.stringify(kept)})`);
      const panel = await page.evaluate(() => {
        const sec = document.querySelector('[data-role="groups"]');
        const note = sec.querySelector('.layers-note');
        const off = (r) => !!document.querySelector(`[data-role="${r}"]`)?.disabled;
        return {
          note: !!note && !note.hidden && /Poly groups need dynamic topology off\./.test(note.textContent),
          off: ['groups-from-mask', 'groups-visible', 'groups-auto', 'groups-by-angle', 'groups-by-uv', 'groups-clear', 'groups-remove-unused'].map(off),
          eyes: [...sec.querySelectorAll('[data-role="group-eye"]')].filter((b) => !b.disabled).length,
          colours: !sec.querySelector('input[type="checkbox"]').disabled,
        };
      });
      t.ok(panel.note && panel.off.every(Boolean) && panel.eyes === 6 && panel.colours, `the Groups note says so, the making buttons are off, the eyes and the colour switch stay on (${JSON.stringify(panel)})`);
      const tapSel = async (sel) => {
        await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center', behavior: 'instant' }), sel);
        await frames(page);
        const box = await page.locator(sel).first().boundingBox();
        await dev.tap([box.x + box.width / 2, box.y + box.height / 2]);
        await frames(page);
      };
      const noticed = () => page.evaluate(() => [...document.querySelectorAll('.sculpt-toast')].some((e) => /Poly groups need dynamic topology off\./.test(e.textContent)));
      await page.evaluate(() => document.querySelectorAll('.sculpt-toast').forEach((e) => e.remove()));
      await tapSel('[data-role="groups-list"] .groups-row[data-group="1"] .groups-row__name');
      const renameNoticed = await noticed();
      const renameField = await page.evaluate(() => !!document.querySelector('.groups-row__rename'));
      await page.evaluate(() => document.querySelectorAll('.sculpt-toast').forEach((e) => e.remove()));
      await tapSel('[data-role="groups-list"] .groups-row[data-group="5"] [data-role="group-delete"]');
      const deleteNoticed = await noticed();
      const afterTaps = await lockSnap();
      t.ok(renameNoticed && !renameField && deleteNoticed && afterTaps.names === L0.names && afterTaps.base === L0.base && afterTaps.undo === S2.undo, 'a tap on a name or a delete says why and changes nothing');
      await page.evaluate(() => document.querySelectorAll('.sculpt-toast').forEach((e) => e.remove()));
      await page.keyboard.press('Control+g');
      await frames(page);
      const keyNoticed = await noticed();
      const afterKey = await lockSnap();
      t.ok(keyNoticed && afterKey.names === L0.names && afterKey.base === L0.base && afterKey.undo === S2.undo, 'Ctrl+G says the groups are locked and makes none');
      await page.evaluate(() => window.__sculpt.session.toggleDynamicTopology());
      await frames(page);
      const offPanel = await page.evaluate(() => {
        const sec = document.querySelector('[data-role="groups"]');
        return {
          dyn: !!window.__sculpt.session.getMesh().isDynamic,
          noteHidden: sec.querySelector('.layers-note').hidden,
          visible: !document.querySelector('[data-role="groups-visible"]').disabled,
          clear: !document.querySelector('[data-role="groups-clear"]').disabled,
        };
      });
      const unlock = await page.evaluate(() => {
        const { session } = window.__sculpt;
        const m = session.getMesh();
        const G = session.groups;
        const before = G.names(m)[1];
        const r = G.rename(m, 1, 'Unlocked');
        const named = G.names(m)[1];
        session.undo();
        return { before, r, named, restored: G.names(m)[1] };
      });
      t.ok(!offPanel.dyn && offPanel.noteHidden && offPanel.visible && offPanel.clear && unlock.r && unlock.named === 'Unlocked' && unlock.restored === unlock.before, `with dynamic topology off again the note goes and the groups can be edited (${JSON.stringify({ ...offPanel, unlock })})`);
    }
    await frames(page);
  },
};
