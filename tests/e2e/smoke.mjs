// The smoke suites: boot, the Create menu's primitives and base meshes,
// the scene-file round trip, Armature mode from the gallery's Create tile
// on, Sculpt's input under fingers, the pen, the zoom and the Negative
// button, the arrow keys in the Scene list, each brush's own size and the
// World-scale box after an open, the old timelapse reel's cleanup, the
// autosave's cadence, the two diagnostic overlays, Save to library signed
// out and signed in (scenes in Projects, visibility) and with the sign-in
// expired or no network, the service worker on, the templates (copies
// from the gallery, the Template switch, and what the built worker and
// policy say of their files), and the sliders: typed values in the Render,
// Tool and Armature panels and on the brush rail, the Render panel's
// ranges and defaults, and ambient occlusion's. Then the Publish window,
// the panels' sides on the iPad's screens, Mask and Extract in the Model
// panel, Delete highest on Rebuild's row, ambient occlusion outside sculpt
// mode, the environment's rescale and its plate, the key light on L in
// Armature mode, and an update to the installed app between two builds,
// said on screen. Each gets (page, base, t) - a fresh page, the server's
// origin, and the check collector.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { chromeChecks, openArmature, openSculpt, serve } from './lib.mjs';
import { armaturePanelSide } from './armatureProjects.mjs';

const count = (page) => page.evaluate(() => window.__sculpt.session.getMeshes().length);
const names = (page) => page.evaluate(() => window.__sculpt.session.getMeshes().map((m) => window.__sculpt.session.getMeshName(m)));

// The signed volume of each of the last `n` objects, over its top level's
// triangles: positive where the faces wind outward, negative for a part
// baked inside out. Keyed by name without the number a repeated name gets.
const lastVolumes = (page, n) =>
  page.evaluate((k) => {
    const s = window.__sculpt.session;
    const out = {};
    for (const m of s.getMeshes().slice(-k)) {
      const v = m.getVertices();
      const tri = m.getTriangles();
      let vol = 0;
      for (let i = 0; i < m.getNbTriangles() * 3; i += 3) {
        const a = tri[i] * 3;
        const b = tri[i + 1] * 3;
        const c = tri[i + 2] * 3;
        vol +=
          v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1]) +
          v[a + 1] * (v[b + 2] * v[c] - v[b] * v[c + 2]) +
          v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c]);
      }
      out[s.getMeshName(m).replace(/ \d+$/, '')] = vol / 6;
    }
    return out;
  }, n);

// The armature's figure part by part, in bind space (a mannequin's lumps
// are rigid): which bone each vertex follows (its heaviest joint), and per
// bone how many vertices, how high they reach (y, lowest and highest) and
// the signed volume of the triangles whose three corners follow it. With
// the figure's own floor and top, and the rest height of the joints the
// hip checks need, all in the same units.
const boneParts = (page) =>
  page.evaluate(() => {
    const arm = window.__armature.armature;
    const geo = arm.mesh.geometry;
    const pos = geo.getAttribute('position');
    const skin = geo.getAttribute('skinIndex');
    const weight = geo.getAttribute('skinWeight');
    const index = geo.getIndex();
    const owner = [];
    const verts = {};
    const span = {};
    let floor = Infinity;
    let top = -Infinity;
    for (let i = 0; i < pos.count; i++) {
      let best = skin.getX(i);
      let most = weight.getX(i);
      for (const k of ['Y', 'Z', 'W']) {
        if (weight[`get${k}`](i) > most) {
          most = weight[`get${k}`](i);
          best = skin[`get${k}`](i);
        }
      }
      const bone = arm.boneOfSkinIndex(best);
      owner.push(bone);
      const y = pos.getY(i);
      verts[bone] = (verts[bone] ?? 0) + 1;
      span[bone] = [Math.min(span[bone]?.[0] ?? y, y), Math.max(span[bone]?.[1] ?? y, y)];
      floor = Math.min(floor, y);
      top = Math.max(top, y);
    }
    const volume = {};
    for (let i = 0; i < index.count; i += 3) {
      const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      const bone = owner[a];
      if (!bone || owner[b] !== bone || owner[c] !== bone) continue;
      const [ax, ay, az] = [pos.getX(a), pos.getY(a), pos.getZ(a)];
      const [bx, by, bz] = [pos.getX(b), pos.getY(b), pos.getZ(b)];
      const [cx, cy, cz] = [pos.getX(c), pos.getY(c), pos.getZ(c)];
      volume[bone] = (volume[bone] ?? 0) + (ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)) / 6;
    }
    const restY = {};
    for (const name of ['thigh.L', 'thigh.R', 'spine']) restY[name] = arm.def(name).head[1] * arm.scale;
    return { verts, span, volume, floor, top, restY };
  });

// Reach each foot straight up from rest by 35% of the leg, and each hand
// up and forward by 30% of the arm, and see which way the hinge went: how
// far the knee ends up in front of the hip-to-ankle line at the knee's
// height, and the elbow in front of the shoulder-to-wrist line at its own
// (scene units, forward positive). Pins and symmetry are off meanwhile,
// so each limb answers to its own joint limits and nothing else; how far
// the handle ended from its mark says whether the reach got there at all.
const limbFolds = (page) =>
  page.evaluate(() => {
    const a = window.__armature;
    const arm = a.armature;
    const joint = (name) => arm.jointWorld(name).toArray();
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const ahead = (p, from, to) => p[2] - (from[2] + ((p[1] - from[1]) / (to[1] - from[1])) * (to[2] - from[2]));
    const rest = () => {
      arm.resetPose();
      for (const c of arm.chains()) arm.setPinned(c.id, false);
    };
    const reach = (id, to) => {
      a.reach(id, ...to);
      return dist(a.handlePosition(id), to);
    };
    const symmetry = arm.symmetry;
    arm.symmetry = false;
    const out = {};
    for (const s of ['L', 'R']) {
      rest();
      const foot = a.handlePosition(`foot.${s}`);
      const leg = dist(joint(`thigh.${s}`), foot);
      const footMiss = reach(`foot.${s}`, [foot[0], foot[1] + 0.35 * leg, foot[2]]);
      out[`knee.${s}`] = { ahead: ahead(a.hingePosition(`foot.${s}`), joint(`thigh.${s}`), joint(`foot.${s}`)), miss: footMiss, limb: leg };
      rest();
      const hand = a.handlePosition(`hand.${s}`);
      const reachOut = dist(joint(`upperarm.${s}`), hand);
      const step = (0.3 * reachOut) / Math.SQRT2;
      const handMiss = reach(`hand.${s}`, [hand[0], hand[1] + step, hand[2] + step]);
      out[`elbow.${s}`] = { ahead: ahead(a.hingePosition(`hand.${s}`), joint(`upperarm.${s}`), joint(`hand.${s}`)), miss: handMiss, limb: reachOut };
    }
    rest();
    arm.symmetry = symmetry;
    a.commit();
    return out;
  });

// With symmetry on, the clavicles mirror as the other joints do (owner
// report: they did not). Each clavicle's rest frame keeps its X up on both
// sides, half a turn about the bone from its mirror's reflection, so a
// copied pose landed twisted and clamped. Three edits from rest, pins let
// go: the left clavicle turned by its sliders, the right one by a drag of
// its gizmo (the bone's quaternion written, then clamped, as the gizmo's
// change does) and the left hand dragged up, out and forward. After each,
// how far the right clavicle is from the left's mirror image across the
// pelvis (degrees; its half turn about its own length aside), and how far
// the arm below it, and the right shoulder, elbow and hand, are from the
// mirrors of the left's: exactly, or less what they were apart at rest
// where the arm itself was not turned (the realistic male's arms are a few
// degrees apart there, and his forearms' limits leave a dragged hand two
// millimetres from the exact copy).
const clavicleMirror = (page) =>
  page.evaluate(() => {
    const a = window.__armature;
    const arm = a.armature;
    const Q = arm.root.quaternion.constructor;
    const V = arm.root.position.constructor;
    const half = new Q(0, 1, 0, 0);
    const deg = (r) => (r * 180) / Math.PI;
    const rest = () => {
      arm.resetPose();
      for (const c of arm.chains()) arm.setPinned(c.id, false);
    };
    const mirrorOf = (name) => {
      arm.root.updateMatrixWorld(true);
      const rq = arm.root.getWorldQuaternion(new Q());
      const l = arm.bones.get(name).getWorldQuaternion(new Q()).premultiply(rq.clone().invert());
      l.set(l.x, -l.y, -l.z, l.w).premultiply(rq);
      return l;
    };
    const turned = (name) => {
      const r = arm.bones.get(name.replace('.L', '.R')).getWorldQuaternion(new Q());
      const l = mirrorOf(name);
      return deg(Math.min(l.angleTo(r), l.clone().multiply(half).angleTo(r)));
    };
    const points = () => {
      arm.root.updateMatrixWorld(true);
      const inv = arm.root.matrixWorld.clone().invert();
      const out = {};
      for (const [what, l, r] of [
        ['shoulder', () => arm.jointWorld('upperarm.L'), () => arm.jointWorld('upperarm.R')],
        ['elbow', () => arm.jointWorld('forearm.L'), () => arm.jointWorld('forearm.R')],
        ['hand', () => new V(...a.handlePosition('hand.L')), () => new V(...a.handlePosition('hand.R'))],
      ]) {
        const pl = l().applyMatrix4(inv);
        const pr = r().applyMatrix4(inv);
        pl.x = -pl.x;
        out[what] = pl.distanceTo(pr);
      }
      return out;
    };
    const symmetry = arm.symmetry;
    rest();
    const apart = points();
    const limb = () => ['upperarm.L', 'forearm.L', 'hand.L'].map(turned);
    const atRest = limb();
    arm.symmetry = true;
    const measure = () => {
      // An arm only carried by its clavicle keeps what it was apart at
      // rest; one the mirror turned too is copied exactly.
      const off = (v, was) => Math.min(v, Math.abs(v - was));
      const got = { clavicle: turned('clavicle.L'), arm: Math.max(...limb().map((v, i) => off(v, atRest[i]))), off: 0 };
      const now = points();
      for (const k of Object.keys(now)) got.off = Math.max(got.off, off(now[k], apart[k]));
      got.euler = [arm.getPoseEuler('clavicle.L'), arm.getPoseEuler('clavicle.R')].map((e) => e.map((v) => v.toFixed(1)).join(', '));
      return got;
    };
    const out = {};
    a.turn('clavicle.L', 5, 3, -20);
    out.sliders = measure();
    rest();
    const bone = arm.bones.get('clavicle.R');
    // A drag of the gizmo: 18 degrees about the bone's own Z and 6 about its X.
    bone.quaternion.multiply(new Q().setFromAxisAngle(new V(0, 0, 1), (18 * Math.PI) / 180));
    bone.quaternion.multiply(new Q().setFromAxisAngle(new V(1, 0, 0), (6 * Math.PI) / 180));
    arm.clampPose('clavicle.R');
    arm.followAims('clavicle.R');
    a.commit();
    out.gizmo = measure();
    rest();
    const hand = a.handlePosition('hand.L');
    // 30, 50 and 30 cm (arm.scale: metres to scene units).
    a.reach('hand.L', hand[0] + 0.3 * arm.scale, hand[1] + 0.5 * arm.scale, hand[2] + 0.3 * arm.scale);
    out.reach = measure();
    out.reach.moved = Math.hypot(...a.handlePosition('hand.L').map((v, i) => v - hand[i]));
    rest();
    arm.symmetry = symmetry;
    a.commit();
    return out;
  });

// The hips open wide and cross a little, and the shoulders lift further
// than they drop (owner report: the hips did the reverse, their side
// limits the wrong way round, and the clavicles' with them). The left foot
// swings 44 cm out to the side, then 44 across towards the other foot,
// each time to a point on the arc its own leg sweeps about the hip: the
// ball keeps its distance from the hip and its height follows, since a leg
// cannot carry its foot sideways along the ground while the pelvis stays
// put. Either way asks the hip for 30 to 35 degrees, which it has; then
// four fifths of the leg's length across, past what the hip allows. The foot's pin is let
// go meanwhile and put back after, and symmetry is off, so the other leg
// stays where it stands. The shoulder is turned by its Side slider as far
// as it goes each way, and how far the clavicle then points up or down is
// measured, whichever sign does which.
const hipsAndShoulders = (page) =>
  page.evaluate(() => {
    const a = window.__armature;
    const arm = a.armature;
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const symmetry = arm.symmetry;
    const pinned = arm.isPinned('foot.L');
    arm.symmetry = false;
    arm.resetPose();
    arm.setPinned('foot.L', false);
    const hip = arm.jointWorld('thigh.L').toArray();
    const ball = a.handlePosition('foot.L');
    const other = a.handlePosition('foot.R');
    const r = dist(hip, ball);
    const swing = (dx) => {
      arm.resetPose();
      const x = ball[0] + dx;
      const to = [x, hip[1] - Math.sqrt(r * r - (x - hip[0]) ** 2 - (ball[2] - hip[2]) ** 2), ball[2]];
      a.reach('foot.L', ...to);
      return {
        miss: dist(a.handlePosition('foot.L'), to),
        side: arm.getPoseEuler('thigh.L')[2],
        limits: arm.limitsOf('thigh.L').z,
        other: dist(a.handlePosition('foot.R'), other),
      };
    };
    const out = swing(0.44 * arm.scale);
    // 44 cm across asks the hip for 30 to 35 degrees, which the dancer's ranges of 0.7.10 allow; four fifths of
    // the leg's length across asks for over 50, past the hip's 40, so there it stops short at its limit.
    const reach = swing(-0.44 * arm.scale);
    const across = swing(-0.8 * r);
    const pitch = () => {
      const head = arm.jointWorld('clavicle.L');
      return (Math.asin(arm.jointWorld('upperarm.L').sub(head).normalize().y) * 180) / Math.PI;
    };
    arm.resetPose();
    const rest = pitch();
    const shoulder = [-90, 90].map((z) => {
      a.turn('clavicle.L', 0, 0, z);
      const turned = pitch() - rest;
      arm.resetPose();
      return turned;
    });
    arm.setPinned('foot.L', pinned);
    arm.symmetry = symmetry;
    a.commit();
    return { out, reach, across, lift: Math.max(...shoulder), drop: -Math.min(...shoulder) };
  });

// Pinned feet under a moving pelvis (owner report: they snapped round).
// Each scenario poses the figure, pins both feet where they stand and drags
// the pelvis as its move gizmo does - thirty small steps, each through the
// gizmo's own change handler - by (20, -30, 0) cm, then by (24, 0, 0) more.
// Per foot and move: how far the foot ends from its pin; how far a clean
// solve gets, the same leg reset to rest under the moved pelvis and solved
// for the pin at length, which says whether the pin is within the leg's
// reach at all, joint limits included; the most the foot turned in any one
// step, which is what a snap is; and whether it was pinned standing on the
// ground - read from the pin, at the height the handle rests at, not from
// where the foot ended up, which is the thing under test.
const pinnedDrags = (page) =>
  page.evaluate(() => {
    const a = window.__armature;
    const arm = a.armature;
    const Q = arm.root.quaternion.constructor;
    const V = arm.root.position.constructor;
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const turn = (p, q) => (360 / Math.PI) * Math.acos(Math.min(1, Math.abs(p.dot(q))));
    const footQ = (s) => arm.bones.get(`foot.${s}`).getWorldQuaternion(new Q());
    const clean = (s) => {
      const saved = JSON.stringify(a.state());
      for (const b of [`thigh.${s}`, `shin.${s}`, `foot.${s}`]) arm.setPoseEuler(b, 0, 0, 0, false);
      const pin = a.state().pins[`foot.${s}`];
      arm.reach(`foot.${s}`, new V(...pin), 60, false);
      const miss = dist(a.handlePosition(`foot.${s}`), pin);
      arm.restore(JSON.parse(saved));
      return miss;
    };
    const scenarios = {
      'knee bent by a reach': () => {
        const p = a.handlePosition('foot.L');
        a.reach('foot.L', p[0], p[1] + 0.2 * arm.scale, p[2] + 0.16 * arm.scale);
      },
      'thigh turned by hand': () => a.turn('thigh.L', -30, 0, 10),
    };
    const home = arm.root.position.clone();
    arm.resetPose();
    const floor = { L: a.handlePosition('foot.L')[1], R: a.handlePosition('foot.R')[1] };
    const out = {};
    for (const [name, pose] of Object.entries(scenarios)) {
      arm.root.position.copy(home);
      arm.resetPose();
      for (const c of arm.chains()) arm.setPinned(c.id, false);
      pose();
      arm.setPinned('foot.L', true);
      arm.setPinned('foot.R', true);
      a.commit();
      const pins = { L: a.state().pins['foot.L'], R: a.state().pins['foot.R'] };
      out[name] = [];
      for (const [k, by] of [[0.2, -0.3, 0], [0.24, 0, 0]].entries()) {
        const worst = { L: 0, R: 0 };
        const last = { L: footQ('L'), R: footQ('R') };
        for (let i = 0; i < 30; i++) {
          // `by` in metres, as the checks print it; moved in scene units.
          a.moveRoot((by[0] * arm.scale) / 30, (by[1] * arm.scale) / 30, (by[2] * arm.scale) / 30);
          for (const s of ['L', 'R']) {
            const q = footQ(s);
            worst[s] = Math.max(worst[s], turn(q, last[s]));
            last[s] = q;
          }
        }
        for (const s of ['L', 'R']) {
          out[name].push({
            by,
            then: k > 0,
            side: s,
            miss: dist(a.handlePosition(`foot.${s}`), pins[s]),
            clean: clean(s),
            worst: worst[s],
            grounded: Math.abs(pins[s][1] - floor[s]) <= 0.015 * arm.scale,
            thighSide: arm.getPoseEuler(`thigh.${s}`)[2],
            sideLimits: arm.limitsOf(`thigh.${s}`).z,
          });
        }
      }
    }
    arm.root.position.copy(home);
    arm.resetPose();
    a.commit();
    return out;
  });

// A foot pinned past its reach (owner report: the reach "pretty spazzy"
// beyond the joint limits). The left thigh is turned by hand, both feet
// pinned, and the pelvis dragged as pinnedDrags drags it, until the left
// pin wants more crossing than the hip allows. How far the foot ends from
// its pin, against the nearest a coarse grid over the leg's joint angles
// gets within their limits - every axis of the hip and the knee in steps
// of about 15 degrees, the pelvis where it is and the foot's own turn as
// it is. Then the same pin solved again, as the next move of the pelvis
// would, and the most any joint turns between the two solves: a target
// past reach should settle, not flicker from one answer to another.
const pastReach = (page) =>
  page.evaluate(() => {
    const a = window.__armature;
    const arm = a.armature;
    const V = arm.root.position.constructor;
    const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    const symmetry = arm.symmetry;
    const home = arm.root.position.clone();
    arm.symmetry = false;
    arm.resetPose();
    for (const c of arm.chains()) arm.setPinned(c.id, false);
    a.turn('thigh.L', -30, 0, 10);
    arm.setPinned('foot.L', true);
    arm.setPinned('foot.R', true);
    a.commit();
    const pin = a.state().pins['foot.L'];
    a.moveRoot(0.2 * arm.scale, -0.3 * arm.scale, 0, 30);
    // 60 cm across on a 1.80 m figure: well past the reach of the hip's 0.7.10 ranges. (24 cm, which this used
    // until then, is now only just past it: the grid's best there is under 2 cm, and the solver's 2 to 4 cm,
    // measured 2026-11-24, is the few centimetres it gives away at a limit rather than a share of a long miss.)
    a.moveRoot(0.6 * arm.scale, 0, 0, 30);
    const miss = dist(a.handlePosition('foot.L'), pin);
    const names = arm.boneNames();
    const was = names.map((n) => arm.bones.get(n).quaternion.clone());
    a.moveRoot(0, 0, 0);
    let moved = 0;
    let movedBone = '';
    names.forEach((n, i) => {
      const d = (360 / Math.PI) * Math.acos(Math.min(1, Math.abs(was[i].dot(arm.bones.get(n).quaternion))));
      if (d > moved) {
        moved = d;
        movedBone = n;
      }
    });
    const again = dist(a.handlePosition('foot.L'), pin);
    // The grid: the handle as a point on the foot bone, followed through
    // the leg's own matrices for every setting of the hip and the knee.
    const saved = JSON.stringify(a.state());
    const c = arm.chain('foot.L');
    const foot = arm.bones.get(c.effector);
    const top = arm.bones.get(c.links[c.links.length - 1]);
    arm.root.updateMatrixWorld(true);
    const local = foot.worldToLocal(new V(...a.handlePosition('foot.L')));
    const to = new V(...pin);
    const at = new V();
    const joints = [...c.links].reverse().map((n) => {
      const l = arm.limitsOf(n);
      const values = ['x', 'y', 'z'].map((k) => {
        const [lo, hi] = l[k];
        const steps = Math.ceil((hi - lo) / 15);
        return steps ? Array.from({ length: steps + 1 }, (_, i) => lo + ((hi - lo) * i) / steps) : [lo];
      });
      return { n, values };
    });
    let grid = Infinity;
    const search = (j) => {
      if (j === joints.length) {
        top.updateMatrixWorld(true);
        grid = Math.min(grid, at.copy(local).applyMatrix4(foot.matrixWorld).distanceTo(to));
        return;
      }
      const [xs, ys, zs] = joints[j].values;
      for (const x of xs) for (const y of ys) for (const z of zs) {
        arm.setPoseEuler(joints[j].n, x, y, z, false);
        search(j + 1);
      }
    };
    search(0);
    arm.restore(JSON.parse(saved));
    arm.root.position.copy(home);
    arm.resetPose();
    arm.symmetry = symmetry;
    a.commit();
    return { miss, again, grid, moved, movedBone };
  });

// Planting, on the left foot of a standing figure. Its tilt is how far its
// rest up, carried through its world rotation, leans from world up; its
// pose is the foot's own joint angles, untouched while it only follows its
// shin. Kicked 60 cm forward (further than the leg reaches), put back
// down where it stood, lifted 50; then down again with Plant feet off, and
// the box back on.
const plantingRun = (page) =>
  page.evaluate(() => {
    const a = window.__armature;
    const arm = a.armature;
    const Q = arm.root.quaternion.constructor;
    const V = arm.root.position.constructor;
    arm.resetPose();
    const rest = arm.bones.get('foot.L').getWorldQuaternion(new Q());
    const upInFoot = new V(0, 1, 0).applyQuaternion(rest.clone().invert());
    const tilt = () =>
      (180 / Math.PI) * Math.acos(Math.min(1, upInFoot.clone().applyQuaternion(arm.bones.get('foot.L').getWorldQuaternion(new Q())).y));
    const pose = () => arm.getPoseEuler('foot.L').join(',');
    const off = (to) => Math.hypot(...a.handlePosition('foot.L').map((v, i) => v - to[i]));
    const lifted = () => arm.jointWorld('foot.L').y - arm.def('foot.L').head[1] * arm.scale;
    const box = [...document.querySelectorAll('.panel--armature label.checkbox')]
      .find((l) => l.textContent.trim() === 'Plant feet')
      .querySelector('input');
    const start = a.handlePosition('foot.L');
    const out = {};
    let before = pose();
    a.reach('foot.L', start[0], start[1], start[2] + 0.6 * arm.scale);
    out.kick = { tilt: tilt(), kept: pose() === before, lifted: lifted() };
    a.reach('foot.L', ...start);
    out.down = { tilt: tilt(), off: off(start) };
    before = pose();
    a.reach('foot.L', start[0], start[1] + 0.5 * arm.scale, start[2]);
    out.lift = { tilt: tilt(), kept: pose() === before };
    box.click();
    out.boxOff = { plant: arm.plantFeet, saved: a.state().plant };
    before = pose();
    a.reach('foot.L', ...start);
    out.offDown = { tilt: tilt(), kept: pose() === before, off: off(start) };
    box.click();
    out.boxOn = { plant: arm.plantFeet, tilt: tilt() };
    arm.resetPose();
    a.commit();
    return out;
  });

// The root's ball against the pelvis it sits in: the ball on the page, the
// page rectangle of every vertex that follows the pelvis as posed, and how
// far the ball is in the world from the middle of the pelvis bone.
const rootBall = (page) =>
  page.evaluate(() => {
    const a = window.__armature;
    const arm = a.armature;
    const V = arm.root.position.constructor;
    const geo = arm.mesh.geometry;
    const skin = geo.getAttribute('skinIndex');
    const weight = geo.getAttribute('skinWeight');
    const { positions } = arm.bakeWorld();
    const rect = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i < skin.count; i++) {
      let best = skin.getX(i);
      let most = weight.getX(i);
      for (const k of ['Y', 'Z', 'W']) {
        if (weight[`get${k}`](i) > most) {
          most = weight[`get${k}`](i);
          best = skin[`get${k}`](i);
        }
      }
      if (arm.boneOfSkinIndex(best) !== 'pelvis') continue;
      const at = a.onScreen(positions[3 * i], positions[3 * i + 1], positions[3 * i + 2]);
      if (!at) continue;
      rect[0] = Math.min(rect[0], at[0]);
      rect[1] = Math.min(rect[1], at[1]);
      rect[2] = Math.max(rect[2], at[0]);
      rect[3] = Math.max(rect[3], at[1]);
    }
    // The box's middle against the pelvis part's own bounds: how far outside them, in the part's frame (0 inside).
    const bone = arm.partBones.get('pelvis');
    const bounds = arm.partGeometry.get('pelvis').boundingBox ?? (arm.partGeometry.get('pelvis').computeBoundingBox(), arm.partGeometry.get('pelvis').boundingBox);
    const local = bone.worldToLocal(new V(...a.handlePosition('root')));
    const outside = Math.hypot(Math.max(bounds.min.x - local.x, 0, local.x - bounds.max.x), Math.max(bounds.min.y - local.y, 0, local.y - bounds.max.y), Math.max(bounds.min.z - local.z, 0, local.z - bounds.max.z));
    const ball = a.ballOnScreen('root');
    return {
      ball,
      rect,
      inside: !!ball && ball[0] > rect[0] && ball[0] < rect[2] && ball[1] > rect[1] && ball[1] < rect[3],
      offMid: outside,
    };
  });
const showRoot = (r) =>
  `ball at (${r.ball ? r.ball.slice(0, 2).map((v) => v.toFixed(0)).join(', ') : 'none'}), the pelvis across ` +
  `(${r.rect[0].toFixed(0)}, ${r.rect[1].toFixed(0)})-(${r.rect[2].toFixed(0)}, ${r.rect[3].toFixed(0)}), ` +
  `${r.offMid.toExponential(1)} outside the pelvis part's bounds`;

// A left part and its mirror image: both facing outward, and the same size
// to within a few percent. Only signs and ratios mean anything here; the
// positions are in whatever units the object keeps them.
const mirrored = (t, left, right, what) => {
  const show = (v) => (typeof v === 'number' ? v.toPrecision(4) : String(v));
  t.ok(
    left > 0 && right > 0 && Math.abs(left - right) <= 0.03 * Math.max(left, right),
    `${what} face outward and match (volumes ${show(left)} and ${show(right)})`,
  );
};

// Sculpt's objects by name as the solo suite sees them: the vendor flag
// (what picking and the brush obey), the eye the session keeps for a save,
// and what is drawn - every display in the viewer's scene over the object's
// own vertex array (the active object's primary display, or its extra
// handle), as "shown", "hidden", "none" or "mixed". The selection outlines
// and the viewer's own wireframe mesh, which sculpt keeps hidden, share
// that array too and are left out. With the Scene panel's solo sign, the
// record a save would write, and the undo stack's depth.
const soloState = (page) =>
  page.evaluate(() => {
    const { session, viewer } = window.__sculpt;
    const drawn = (m) => {
      const seen = [];
      viewer.scene.traverse((o) => {
        if (!o.isMesh || o.name.startsWith('sculpt-') || o.material?.wireframe) return;
        if (o.geometry?.getAttribute?.('position')?.array === m.getVertices()) seen.push(o.visible);
      });
      if (!seen.length) return 'none';
      return seen.every((v) => v) ? 'shown' : seen.every((v) => !v) ? 'hidden' : 'mixed';
    };
    const objects = {};
    for (const m of session.getMeshes()) {
      objects[session.getMeshName(m)] = { flag: m.isVisible(), eye: session.eyeVisible(m), drawn: drawn(m) };
    }
    const panel = document.querySelector('.panel--scene');
    const sm = session.getStateManager();
    return {
      solo: session.isSolo(),
      active: session.activeName(),
      objects,
      sign: panel.classList.contains('panel--solo'),
      chip: getComputedStyle(panel.querySelector('.outliner__solo')).display,
      tab: getComputedStyle(panel.querySelector('.handle__note')).display,
      saved: session.serializeScene().meshes.map((r) => `${r.name}:${r.visible}`).join(' '),
      history: `${sm._undos.length}/${sm._curUndoIndex}`,
    };
  });
// "Sphere:hidden Cube:shown ...": flag and display agreeing, else both.
const showSolo = (s) =>
  Object.entries(s.objects)
    .map(([n, o]) => `${n}:${o.flag === (o.drawn === 'shown') ? o.drawn : `flag ${o.flag}/${o.drawn}`}`)
    .join(' ');

// --- touch and pen ---------------------------------------------------------
// Real device input, as the browser delivers it from the protocol: CDP's
// touch events (with touch emulation on) arrive as pointerType 'touch'
// pointers, and its mouse events with pointerType 'pen' as pen pointers
// whose pressure is the force passed. Trusted events with live pointer ids,
// so pointer capture, OrbitControls and the gizmo all see what they would
// on a tablet - which dispatchEvent copies cannot give (setPointerCapture
// throws on a pointer the browser never saw).
async function devices(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
  // Fingers are numbered by their place in `points`, so a finger keeps its
  // id from start to end. `timestamp` (seconds since the epoch) stamps an
  // event as the platform would; left out, the browser stamps it on arrival.
  const touch = (type, points, timestamp) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], i) => ({ x, y, id: i + 1 })), timestamp });
  const mouse = (type, [x, y], timestamp) =>
    cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mousePressed' ? 1 : 0, clickCount: 1, timestamp });
  // `modifiers` is the protocol's bit set: 1 Alt, 2 Ctrl, 4 Meta, 8 Shift.
  const pen = (type, [x, y], down, modifiers = 0) =>
    cdp.send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: type === 'mouseMoved' && !down ? 'none' : 'left',
      buttons: down ? 1 : 0,
      clickCount: type === 'mouseMoved' ? 0 : 1,
      pointerType: 'pen',
      force: down ? 0.6 : 0,
      modifiers,
    });
  const mid = (path) => Math.floor(path.length / 2);
  return {
    touch,
    pen,
    mouse,
    /** One finger along a path; `during` runs halfway and its answer is returned. */
    async finger(path, during) {
      let seen;
      await touch('touchStart', [path[0]]);
      for (let i = 1; i < path.length; i++) {
        await touch('touchMove', [path[i]]);
        if (during && i === mid(path)) seen = await during();
      }
      await touch('touchEnd', []);
      return seen;
    },
    /** Two fingers together, each along its own path: a pinch or a two-finger pan. */
    async pair(a, b) {
      await touch('touchStart', [a[0], b[0]]);
      for (let i = 1; i < a.length; i++) await touch('touchMove', [a[i], b[i]]);
      await touch('touchEnd', []);
    },
    async tap(at) {
      await touch('touchStart', [at]);
      await touch('touchEnd', []);
    },
    /** The pen down along a path, hovering in first as a Pencil does; modifier keys held throughout. */
    async penDrag(path, during, modifiers = 0) {
      let seen;
      await pen('mouseMoved', path[0], false, modifiers);
      await pen('mousePressed', path[0], true, modifiers);
      for (let i = 1; i < path.length; i++) {
        await pen('mouseMoved', path[i], true, modifiers);
        if (during && i === mid(path)) seen = await during();
      }
      await pen('mouseReleased', path[path.length - 1], false, modifiers);
      return seen;
    },
  };
}

/**
 * Sculpt mode for the input suites, at the low quality tier (frames are the
 * expensive part here) and with the boot splash gone: it lies over the
 * canvas until its animation ends, and a press would land on it.
 */
async function openForInput(page, base, extra = '') {
  await openSculpt(page, base, `&q=low${extra}`);
  await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 30_000 });
}

/**
 * n + 1 points from a to b. Few: here a software renderer draws two or
 * three frames a second, and the browser hands touch and pen moves over
 * one frame at a time.
 */
const line = ([x0, y0], [x1, y1], n = 4) =>
  Array.from({ length: n + 1 }, (_, i) => [x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n]);

// The view, and stopping it: OrbitControls eases out of every drag, and at
// two or three frames a second the tail would take a minute to run out.
// Halted, the view keeps whatever the drag has turned it by so far.
const camera = (page) =>
  page.evaluate(() => {
    const { viewer } = window.__sculpt;
    const s = viewer.getCameraState();
    return { position: s.position, target: s.target, distance: Math.hypot(...s.position.map((p, i) => p - s.target[i])) };
  });
// How far the camera went, as a share of how far it stood from what it
// looked at: the same reading whatever size the subject is (scenes are in
// metres now, where a 25 cm sphere is framed from about 40 cm).
const camMoved = (a, b) => Math.hypot(...a.position.map((p, i) => p - b.position[i])) / a.distance;
const settle = (page) =>
  page.evaluate(() => {
    window.__sculpt.viewer.haltOrbit();
    return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
// Put the view back exactly: a frame first, which ends the orbit's settling
// tail (it would read the jump as one more step of the drag), then the
// recorded camera.
const restoreCamera = async (page, cam) => {
  await page.evaluate((c) => {
    const { input, viewer } = window.__sculpt;
    input.hooks.frameAll();
    viewer.controls.setState(c.position, c.target);
  }, cam);
  await settle(page);
};
// Every vertex of every object, weighed by position in the array, so any
// edit anywhere changes it.
const meshSum = (page) =>
  page.evaluate(() => {
    let sum = 0;
    for (const m of window.__sculpt.session.getMeshes()) {
      const v = m.getVertices();
      for (let i = 0; i < v.length; i++) sum += v[i] * ((i % 7) + 1);
    }
    return sum;
  });
const strokeCount = (page) => page.evaluate(() => window.__sculpt.input.strokeCount());
const selected = (page) =>
  page.evaluate(() => {
    const s = window.__sculpt.session;
    return s.getSelectedMeshes().map((m) => s.getMeshName(m)).sort().join(',');
  });
// An object's middle on the page, in client px.
const screenOf = (page, name) =>
  page.evaluate((n) => {
    const { session, viewer } = window.__sculpt;
    const m = session.getMeshes().find((x) => session.getMeshName(x) === n);
    const b = m.computeWorldBound();
    const [x, y] = session.getCamera().project([(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2]);
    const r = viewer.captureCanvas.getBoundingClientRect();
    const pr = session.getPixelRatio();
    return [r.left + x / pr, r.top + y / pr];
  }, name);
// Whether a point is bare canvas (no panel or button over it), and whether
// a press there would land on an object.
const probe = (page, [x, y]) =>
  page.evaluate(
    ([px, py]) => {
      const { session, viewer } = window.__sculpt;
      const canvas = viewer.captureCanvas;
      const r = canvas.getBoundingClientRect();
      const pr = session.getPixelRatio();
      session._mouseX = (px - r.left) * pr;
      session._mouseY = (py - r.top) * pr;
      return { canvas: document.elementFromPoint(px, py) === canvas, hit: session.getPicking().intersectionMouseMeshes() };
    },
    [x, y],
  );
// A point of bare canvas with nothing under it.
const emptySpot = (page) =>
  page.evaluate(() => {
    const { session, viewer } = window.__sculpt;
    const canvas = viewer.captureCanvas;
    const r = canvas.getBoundingClientRect();
    const pr = session.getPixelRatio();
    for (let y = r.top + r.height * 0.3; y < r.bottom - 140; y += 23) {
      for (let x = r.left + r.width * 0.3; x < r.right - r.width * 0.3; x += 29) {
        if (document.elementFromPoint(x, y) !== canvas) continue;
        session._mouseX = (x - r.left) * pr;
        session._mouseY = (y - r.top) * pr;
        if (!session.getPicking().intersectionMouseMeshes()) return [x, y];
      }
    }
    return null;
  });
// --- sliders: typed values, ranges and defaults ----------------------------

/**
 * A panel by its title, opened if it was tucked away, and all the way in.
 * The slide is switched off for the page first: a transition only starts
 * and advances on rendered frames, and Armature mode's full-quality frames
 * take one to several seconds each under the software renderer, so the
 * quarter-second slide could still be under way twenty seconds later, and
 * a press aimed at a slider before it ends lands off the screen.
 */
const openPanel = async (page, title) => {
  // The look is Present's (Lighting, Camera, Render at the left): a test that names the old
  // Render panel gets Sculpt's Present and the Lighting tab, which holds the lights.
  if (title === 'Render') {
    await page.evaluate(() => {
      const sculpt = window.__sculpt;
      if (sculpt && !sculpt.present?.isActive()) sculpt.present.enter();
    });
    title = 'Lighting';
  } else if (title === 'Render tab') {
    // Present's own Render tab (tone, ambient occlusion, background).
    await page.evaluate(() => {
      const sculpt = window.__sculpt;
      if (sculpt && !sculpt.present?.isActive()) sculpt.present.enter();
    });
    title = 'Render';
  }
  const found = await page.evaluate((name) => {
    if (!document.getElementById('e2e-no-slide')) {
      const style = document.createElement('style');
      style.id = 'e2e-no-slide';
      style.textContent = '.panel { transition: none !important; }';
      document.head.appendChild(style);
    }
    const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === name);
    if (p?.classList.contains('panel--collapsed')) p.querySelector('.panel__handle').click();
    return !!p;
  }, title);
  if (!found) return false;
  await page.waitForFunction(
    (name) => {
      const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === name);
      return getComputedStyle(p).transform === 'none';
    },
    title,
    { timeout: 20_000 },
  );
  return true;
};

/**
 * A slider row by its panel's title and its caption (the nth of that
 * caption), scrolled into view: where its track, or the field standing in
 * for it, sits on the page; what the thumb and the row's readout say; and
 * the field, while one is up.
 */
const sliderRow = (page, panel, label, nth = 0) =>
  page.evaluate(
    ([name0, caption, k]) => {
      // The look's rows are in Lighting or Camera; the panel is opened if another is up.
      const name = name0 === 'Render' ? (['Focus', 'Aperture', 'Lens'].includes(caption) ? 'Camera' : ['Bg blur', 'Bg brightness'].includes(caption) ? 'Scene' : ['Strength', 'Radius'].includes(caption) ? 'Render' : 'Lighting') : name0;
      const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === name);
      if (name0 === 'Render' && p?.classList.contains('panel--collapsed')) p.querySelector('.panel__handle').click();
      const row = p && [...p.querySelectorAll('label.compact')].filter((r) => r.firstElementChild?.textContent === caption)[k];
      if (!row) return null;
      row.scrollIntoView({ block: 'center' });
      const input = row.querySelector('input[type=range]');
      const field = row.querySelector('.slider-field');
      const r = (field ?? input).getBoundingClientRect();
      const val = row.querySelector('.slider-val, .sculpt-panel__val');
      return {
        at: [r.left + r.width / 2, r.top + r.height / 2],
        // Where the thumb sits at either end of the travel.
        maxEnd: [r.right - 8, r.top + r.height / 2],
        thumb: Number(input.value),
        min: Number(input.min),
        max: Number(input.max),
        step: Number(input.step),
        shown: !input.hidden,
        readout: val && !val.hidden ? val.textContent : null,
        field: field && {
          value: field.value,
          focused: document.activeElement === field,
          selected: field.selectionStart === 0 && field.selectionEnd === field.value.length,
          inputMode: field.inputMode,
        },
      };
    },
    [panel, label, nth],
  );

/** Type into whatever field has focus, replacing its selection, and finish with a key. */
const typeValue = async (page, text, finish = 'Enter') => {
  await page.keyboard.type(text);
  if (finish) await page.keyboard.press(finish);
};

/** A double-tap with a finger, stamped as a platform would stamp it (see carve). */
const doubleTap = async (dev, at) => {
  const t0 = Date.now() / 1000;
  await dev.touch('touchStart', [at], t0);
  await dev.touch('touchEnd', [], t0 + 0.05);
  await dev.touch('touchStart', [at], t0 + 0.15);
  await dev.touch('touchEnd', [], t0 + 0.2);
};

/** The defaults the ranges suite and the AO suite expect (Viewer's DEFAULT_AO / DEFAULT_CAVITY, Environment's). */
const AO_DEFAULT = { intensity: 1, radius: 0.3, radiusCm: 2 };
const CAVITY_DEFAULT = { strength: 0.4, radius: 5, softness: 1, strengthMax: 2, radiusMin: 2, radiusMax: 12 };
/** The environment's intensity is in slider units: 1 is ENV_SCALE to the renderer (Environment). */
const HDRI_DEFAULT = 1;
const ENV_SCALE = 0.2;

/** The key light as the rig holds it. */
const keyLight = (page) => page.evaluate(() => window.__bozzetto.lighting.state().find((l) => l.id === 'key'));

// The Preferences window's finger choice, set the way a user sets it.
const setFingers = async (page, label) => {
  await page.keyboard.press('Control+Comma');
  await page.locator('[data-setting="fingers"] .prefs__choice', { hasText: label }).click();
  const checked = await page.evaluate(() =>
    [...document.querySelectorAll('[data-setting="fingers"] .prefs__choice')]
      .filter((c) => c.querySelector('input').checked)
      .map((c) => c.querySelector('.prefs__choice-title').textContent)
      .join(','),
  );
  await page.keyboard.press('Escape');
  return { checked, stored: await page.evaluate(() => localStorage.getItem('bozzetto-settings')) };
};

// --- the library: a file signed out, Projects signed in -------------------

const DEVICE_NOTE = 'On this device only. A reinstall or clearing the browser loses it.';

/** The File menu's items, each as its label and the hint under it. */
export const fileItems = (page) =>
  page.evaluate(() => {
    window.__sculpt.fileMenu.open();
    const out = [...document.querySelectorAll('.file-menu--file .file-menu__item')].map((b) => ({
      label: b.querySelector('.file-menu__label')?.textContent ?? b.textContent,
      hint: b.querySelector('.file-menu__hint')?.textContent ?? '',
    }));
    window.__sculpt.fileMenu.close();
    return out;
  });

/** Choose a File menu item by its label, the way a tap on it would. */
export const chooseFile = (page, label) =>
  page.evaluate((l) => {
    window.__sculpt.fileMenu.open();
    const item = [...document.querySelectorAll('.file-menu--file .file-menu__item')].find(
      (b) => (b.querySelector('.file-menu__label')?.textContent ?? b.textContent) === l,
    );
    if (!item) throw new Error(`no File menu item "${l}"`);
    item.click();
  }, label);

/** The device shelf as IndexedDB holds it: each record's key, name, project and object count. */
export const shelf = (page) =>
  page.evaluate(
    () =>
      new Promise((ok, fail) => {
        const req = indexedDB.open('bozzetto-sculpt');
        req.onerror = () => fail(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction('library');
          const keys = tx.objectStore('library').getAllKeys();
          const rows = tx.objectStore('library').getAll();
          tx.oncomplete = () => {
            db.close();
            ok(
              keys.result.map((key, i) => ({
                key,
                name: rows.result[i].name,
                projectId: rows.result[i].projectId ?? null,
                objects: rows.result[i].objects,
                unsent: !!rows.result[i].unsent,
                uploadTo: rows.result[i].uploadTo ?? null,
                scope: rows.result[i].scope ?? null,
                bytes: rows.result[i].bytes,
              })),
            );
          };
        };
      }),
  );

/** .bozz bytes, unpacked in the page: how many objects, and whether the header text mentions `needle`. */
export const readBozz = (page, bytes, needle = '') =>
  page.evaluate(
    async ([b64, n]) => {
      const u8 = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const scene = await window.__sculpt.file.unpack(u8.buffer.slice(0));
      const raw = u8[0] === 0x1f && u8[1] === 0x8b ? new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()) : u8;
      const header = new TextDecoder().decode(raw.subarray(8, 8 + new DataView(raw.buffer).getUint32(4, true)));
      return { objects: scene.meshes.length, mentions: !!n && header.includes(n) };
    },
    [Buffer.from(bytes).toString('base64'), needle],
  );

/**
 * Until the page's service worker has activated, by polling. Not
 * waitForFunction: an async predicate returns a promise, which is truthy,
 * so that resolves at once, long before the worker has installed.
 */
export async function workerActivated(page, timeout = 120_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    const state = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? null);
    if (state === 'activated') return true;
    await page.waitForTimeout(250);
  }
  return false;
}

/** What the worker keeps for the sign-in probe: the cached answer's body, or null. */
const cachedProbe = (page) =>
  page.evaluate(async () => {
    const hit = await (await caches.open('bozzetto-whoami')).match('/admin/api/whoami');
    return hit ? await hit.text() : null;
  });

// --- updates: two builds, one origin -------------------------------------

/**
 * The tree as it stands, built twice the way two deploys of it differ: the
 * same code under two commits, given as Cloudflare Pages gives one
 * (CF_PAGES_COMMIT_SHA). The second changes only what a version changes -
 * the main chunk that carries it, the chunks that import that, index.html
 * and the worker's list - which is an update as small as they come. Built
 * one after the other - Vite's per-project command lock refuses two builds
 * of the same project at once - without source maps (nothing here reads
 * them), into a scratch folder the caller removes.
 */
async function twoBuilds(oldSha, newSha) {
  const repo = fileURLToPath(new URL('../..', import.meta.url));
  const dir = mkdtempSync(join(tmpdir(), 'bozzetto-updates-'));
  const vite = join(repo, 'node_modules', 'vite', 'bin', 'vite.js');
  const build = (name, sha) =>
    new Promise((ok, fail) => {
      const outDir = join(dir, name);
      const args = [vite, 'build', '--mode', 'test', '--outDir', outDir, '--emptyOutDir', '--sourcemap', 'false', '--logLevel', 'error'];
      const p = spawn(process.execPath, args, { cwd: repo, env: { ...process.env, CF_PAGES_COMMIT_SHA: sha }, stdio: ['ignore', 'ignore', 'pipe'] });
      let err = '';
      p.stderr.on('data', (d) => (err += d));
      p.on('error', fail);
      p.on('exit', (code) => (code === 0 ? ok(outDir) : fail(new Error(`the ${name} build failed (${code}): ${err.slice(-1500)}`))));
    });
  try {
    const older = await build('old', oldSha);
    const newer = await build('new', newSha);
    return { dir, older, newer };
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

/**
 * The routes a built worker registers, in its order, read by running its
 * sw.js against a stand-in for Workbox that writes each one down: no
 * browser, so any address on any origin can be put to them. `routeFor`
 * says which route a GET for an address takes - the first whose matcher
 * takes it, as Workbox's router has it, a pattern matching an address on
 * another origin only from its start - as the handler's name and cache,
 * or null for none, which leaves the request to the network untouched.
 */
export function workerRoutes(dir, origin = 'http://127.0.0.1:8788') {
  const routes = [];
  const strategy = (name) =>
    class {
      constructor(o = {}) {
        this.name = name;
        this.cacheName = o.cacheName ?? null;
      }
    };
  const known = {
    NavigationRoute: class {
      navigation = true;
    },
    NetworkOnly: strategy('NetworkOnly'),
    NetworkFirst: strategy('NetworkFirst'),
    CacheFirst: strategy('CacheFirst'),
    StaleWhileRevalidate: strategy('StaleWhileRevalidate'),
    registerRoute: (match, handler, method = 'GET') => void routes.push({ match, handler, method }),
  };
  // Anything else the worker calls (the precache, its plugins) does nothing here.
  const workbox = new Proxy(known, { get: (o, k) => (k in o ? o[k] : function () {}) });
  const self = { define: true, location: new URL('/sw.js', origin), addEventListener() {} };
  vm.runInNewContext(readFileSync(join(dir, 'sw.js'), 'utf8'), { self, define: (_deps, factory) => factory(workbox) });
  const isPattern = (m) => Object.prototype.toString.call(m) === '[object RegExp]';
  const routeFor = (address) => {
    const url = new URL(address, origin);
    const sameOrigin = url.origin === origin;
    for (const { match, handler, method } of routes) {
      if (method !== 'GET' || match?.navigation) continue;
      const found = isPattern(match) ? match.exec(url.href) : null;
      const hit = isPattern(match) ? !!found && (sameOrigin || found.index === 0) : !!match({ url, sameOrigin, request: { url: url.href, mode: 'cors' } });
      if (hit) return { handler: handler.name, cache: handler.cacheName };
    }
    return null;
  };
  return { count: routes.length, routeFor };
}

/** A build's main script, as its index.html names it: which build a page runs. */
const mainScript = (dir) => readFileSync(join(dir, 'index.html'), 'utf8').match(/src="(\/assets\/main-[^"]+\.js)"/)?.[1] ?? null;

/** The main script the page is running, or null mid-reload. */
const runningScript = (page) =>
  page.evaluate(() => document.querySelector('script[type="module"][src*="/assets/main-"]')?.getAttribute('src') ?? null).catch(() => null);

/**
 * Everything the update notice says, in order, across the reloads an
 * update makes: its state, words, whether it shows, its bar (a percentage,
 * "busy", or null for none) and its buttons. Kept on this side, so a
 * reload loses nothing.
 */
async function noticeLog(ctx) {
  const log = [];
  await ctx.exposeBinding('__updateNotice', (_source, entry) => void log.push(entry));
  await ctx.addInitScript(() => {
    let last = '';
    const read = () => {
      const el = document.querySelector('.update-notice');
      if (!el) return;
      const bar = el.querySelector('.update-notice__bar');
      const entry = {
        state: el.dataset.state ?? null,
        text: el.querySelector('.update-notice__words')?.textContent ?? '',
        shown: !el.hidden,
        bar: bar && !bar.hidden ? (bar.getAttribute('aria-valuenow') ?? 'busy') : null,
        buttons: [...el.querySelectorAll('button')].filter((b) => !b.hidden).map((b) => b.textContent),
        title: el.title,
        page: location.pathname + location.search,
      };
      const key = JSON.stringify(entry);
      if (key === last) return;
      last = key;
      window.__updateNotice(entry);
    };
    new MutationObserver(read).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  });
  return log;
}

/** The notice log, one entry a line, for a check's message. */
const showNotices = (log) =>
  log.map((e) => `${e.state} "${e.text}"${e.bar !== null ? ` [${e.bar}]` : ''}${e.shown ? '' : ' (hidden)'}${e.buttons.length ? ` {${e.buttons.join(', ')}}` : ''}`).join(' > ');

/** Poll `fn` until it answers truthy or time runs out; a reload in between is no answer. */
async function eventually(page, fn, timeout = 60_000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      /* the page is between documents */
    }
    await page.waitForTimeout(150);
  }
  return null;
}

/** The last failure notice: its words and its buttons. Null when none comes. */
export const failedNotice = (page) =>
  page
    .waitForFunction(
      () => {
        const el = [...document.querySelectorAll('.file-menu__progress[data-state="failed"]')].pop();
        return el
          ? { text: (el.querySelector('.file-menu__words') ?? el).textContent, buttons: [...el.querySelectorAll('button')].map((b) => b.textContent) }
          : null;
      },
      null,
      { timeout: 60_000 },
    )
    .then((h) => h.jsonValue())
    .catch(() => null);

/** The gallery's In progress sculpt card's title, or null when there is no card. */
export const inProgressTitle = (page) =>
  page.evaluate(() => document.querySelector('.card--sculpt:not(.card--armature) .card__title')?.textContent ?? null);

/** Clear every notice, so the next one read is the next one shown. */
export const clearNotices = (page) => page.evaluate(() => document.querySelectorAll('.file-menu__progress').forEach((n) => n.remove()));

/** The last progress toast once it has finished: its state and words. */
export const savedToast = (page) =>
  page
    .waitForFunction(
      () => {
        const el = [...document.querySelectorAll('.file-menu__progress')].pop();
        return el && el.dataset.state !== 'running' ? { state: el.dataset.state, text: el.textContent } : null;
      },
      null,
      // A save on the GitHub runner can run past a minute: the scene is
      // packed and uploaded by a machine about three times slower than
      // the ones the suites are written on.
      { timeout: 150_000 },
    )
    .then((h) => h.jsonValue())
    .catch(() => ({ state: 'none', text: '' }));

// --- the Publish window ----------------------------------------------------

/** The sign-in probe answering as the owner, for every page of a context. */
export const signInContext = (ctx) =>
  ctx.route('**/admin/api/whoami', (r) =>
    r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ email: 'owner@example.com' }) }),
  );

/** The Publish window and its chip, as the page shows them. */
const publishState = (page) =>
  page.evaluate(() => {
    const w = window.__sculpt.publishWindow;
    const r = w.root.getBoundingClientRect();
    const c = w.chip.getBoundingClientRect();
    return {
      open: w.isOpen(),
      shown: getComputedStyle(w.root).display !== 'none',
      visibility: getComputedStyle(w.root).visibility,
      rect: { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) },
      chip: {
        shown: !w.chip.hidden && getComputedStyle(w.chip).display !== 'none',
        l: Math.round(c.left),
        r: Math.round(c.right),
        b: Math.round(c.bottom),
        expanded: w.chip.getAttribute('aria-expanded'),
        lit: w.chip.classList.contains('topchip--open'),
      },
      focused: w.root.contains(document.activeElement),
      stored: sessionStorage.getItem('bozzetto-publish-window'),
    };
  });
const showRect = (r) => `${r.l},${r.t} to ${r.r},${r.b}`;

/** The middle of the first element a selector finds, in client px. */
const centreOf = (page, sel) =>
  page.evaluate((q) => {
    const r = document.querySelector(q).getBoundingClientRect();
    return [r.left + r.width / 2, r.top + r.height / 2];
  }, sel);

/** Everything the File menu offers and the hotkey guide lists, as one text. */
const offeredText = async (page) => {
  const items = await fileItems(page);
  const guide = await page.evaluate(() => document.querySelector('.help-guide')?.textContent ?? '');
  return `${items.map((i) => `${i.label} ${i.hint}`).join(' | ')} || ${guide}`;
};

/** What the boot opened: object count, link, the address, and the toast's words and button. */
export const bootState = (page) =>
  page.evaluate(() => ({
    objects: window.__sculpt.session.getMeshes().length,
    link: window.__sculpt.fileActions.link,
    search: location.search,
    toast: document.querySelector('.sculpt-toast:not(.file-menu__note) > span')?.textContent ?? '',
    fresh: !!document.querySelector('.sculpt-toast:not(.file-menu__note) > .sculpt-toast__btn'),
    failed: [...document.querySelectorAll('.file-menu__progress[data-state="failed"]')].map((e) => e.textContent),
  }));

/** Where Access sends a request with no session: its login page, on its own origin. */
const ACCESS_LOGIN = 'https://example.cloudflareaccess.com/cdn-cgi/access/login/127.0.0.1?kid=test&redirect_url=%2Fadmin%2Fapi%2Fwhoami';

/**
 * The files host the test build's worker knows (vite.config.ts
 * TEST_MEDIA_ORIGIN), standing in for files.vidarrapp.se: where the fake
 * names a template's files when told to, as the server does once it has
 * MEDIA_ORIGIN. `.test` never resolves, so only a route answers there.
 */
export const FILES = 'https://files.bozzetto.test';

/**
 * A stand-in for the Functions, enough for the owner's side of the library
 * and the templates: the lists and manifests, create, update, delete, the
 * Template switch, a scene's upload in parts, frames and thumbnails, and
 * the file routes - the open ones (/media and /m/ here, /m/ on the files
 * host) serving listed templates only, as the real ones do, and the gated
 * one anything. As on the server since Batch 1, a public project is a
 * template, and only a listed template is anyone's to read. Each summary
 * and manifest names its files' base (`media`) as the server does: a
 * listed template's `/media/<id>`, or `<origin>/m/<id>` when
 * `opts.mediaOrigin` (or a project's own `mediaOrigin`) names a files
 * host, and the gated mount for the rest. Every call is kept for the
 * checks; `offline` makes every one of them fail as a dropped network
 * would, and `expired` answers the owner's routes as Access does once the
 * session has run out, which is also how it answers a guest who never
 * signed in.
 */
export function fakeProjects() {
  const projects = new Map();
  const uploads = new Map();
  const calls = [];
  const opts = { partSize: 256 * 1024, partDelay: 0, offline: false, expired: false, mediaOrigin: '' };
  let made = 0;
  let clock = 1_790_000_000_000;
  const tick = () => (clock += 1000);
  const listed = (p) => p.template && p.visibility === 'public';
  const media = (p) => {
    if (!listed(p)) return `/admin/api/media/${p.id}`;
    const host = p.mediaOrigin ?? opts.mediaOrigin;
    return host ? `${host}/m/${p.id}` : `/media/${p.id}`;
  };
  const summary = (p) => ({
    id: p.id,
    title: p.title,
    mode: p.mode,
    fps: 4,
    updated_at: p.updated_at,
    frameCount: p.frameCount,
    visibility: p.visibility,
    scene: p.scene,
    template: p.template,
    media: media(p),
  });
  const manifest = (p) => ({
    ...summary(p),
    ...(p.mode === 'scene' ? { scene: p.scene ? { ...p.scene, file: `${media(p)}/scene.bozz?v=${p.updated_at}` } : null } : {}),
  });
  // Made public, a project is a template unless said otherwise, as the
  // migration made every public one and as owner tools make them.
  const add = (p) =>
    projects.set(p.id, { frameCount: 0, scene: null, file: null, thumb: null, updated_at: tick(), template: p.visibility === 'public', ...p });
  const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const body = (raw) => JSON.parse(raw.toString());

  async function handle(route) {
    const req = route.request();
    const u = new URL(req.url());
    const { pathname: path } = u;
    const method = req.method();
    const raw = req.postDataBuffer() ?? Buffer.alloc(0);
    calls.push({ method, origin: u.origin, path, search: u.search, type: req.headers()['content-type'] ?? '', body: raw });
    if (opts.offline) return route.abort('internetdisconnected');
    // The files host answers its /m/ and nothing else (functions/_middleware.ts).
    const filesHost = u.origin === FILES;
    if (filesHost && !path.startsWith('/m/')) return route.fulfill({ status: 404, body: 'Not found' });
    // An expired session, as Cloudflare Access answers one: every owner
    // route redirects to its login page, on another origin.
    if (opts.expired && path.startsWith('/admin/')) return route.fulfill({ status: 302, headers: { location: ACCESS_LOGIN } });
    if (path === '/admin/api/whoami') return json(route, 200, { email: 'owner@example.com' });
    const project = (id) => projects.get(decodeURIComponent(id));
    let m;
    if (path === '/admin/api/projects') {
      if (method === 'GET') return json(route, 200, [...projects.values()].map(summary));
      const b = body(raw);
      const id = b.id || `scene-test${++made}`;
      add({ id, title: b.title || id, mode: b.mode ?? 'timelapse', visibility: b.visibility ?? (b.mode === 'scene' ? 'private' : 'public') });
      return json(route, 201, summary(projects.get(id)));
    }
    if ((m = path.match(/^\/admin\/api\/projects\/([^/]+)$/))) {
      const p = project(m[1]);
      if (!p) return json(route, 404, { error: 'Not found' });
      if (method === 'GET') return json(route, 200, manifest(p));
      if (method === 'DELETE') {
        projects.delete(p.id);
        return json(route, 200, { deleted: true });
      }
      const patch = body(raw);
      if (typeof patch.title === 'string') p.title = patch.title;
      if (patch.visibility) {
        p.visibility = patch.visibility;
        // Made public, a project becomes a template; made private, a template stays one.
        if (p.visibility === 'public') p.template = true;
      }
      if (Array.isArray(patch.frames)) p.frameCount = patch.frames.length;
      p.updated_at = tick();
      return json(route, 200, summary(p));
    }
    // The Template switch (docs/accounts.md §5): on, nobody's, listed or not
    // as it was; off, the owner's again, and private.
    if ((m = path.match(/^\/admin\/api\/projects\/([^/]+)\/template$/)) && method === 'POST') {
      const p = project(m[1]);
      if (!p) return json(route, 404, { error: 'Not found' });
      const b = body(raw);
      if (typeof b.template !== 'boolean') return json(route, 400, { error: 'template: expected true or false' });
      p.template = b.template;
      if (!b.template) p.visibility = 'private';
      p.updated_at = tick();
      return json(route, 200, summary(p));
    }
    if ((m = path.match(/^\/admin\/api\/projects\/([^/]+)\/scene$/))) {
      const p = project(m[1]);
      if (!p) return json(route, 404, { error: 'Not found' });
      const id = u.searchParams.get('upload');
      if (method === 'POST' && !id) {
        const uploadId = `up-${calls.length}`;
        uploads.set(uploadId, new Map());
        return json(route, 201, { uploadId, partSize: opts.partSize });
      }
      const parts = uploads.get(id);
      if (!parts) return json(route, 404, { error: 'Unknown upload' });
      if (method === 'PUT') {
        if (opts.partDelay) await new Promise((r) => setTimeout(r, opts.partDelay));
        const part = Number(u.searchParams.get('part'));
        parts.set(part, raw);
        return json(route, 201, { part, etag: `etag-${part}` });
      }
      if (method === 'DELETE') {
        uploads.delete(id);
        return json(route, 200, { aborted: true });
      }
      const b = body(raw);
      p.file = Buffer.concat(b.parts.map((x) => parts.get(x.part)));
      p.scene = { objects: b.objects, tris: b.tris, bytes: p.file.length };
      p.updated_at = tick();
      uploads.delete(id);
      return json(route, 200, manifest(p));
    }
    if ((m = path.match(/^\/admin\/api\/projects\/([^/]+)\/(thumb|frames)$/))) {
      const p = project(m[1]);
      if (!p) return json(route, 404, { error: 'Not found' });
      if (m[2] === 'thumb') p.thumb = raw;
      p.updated_at = tick();
      return json(route, 201, m[2] === 'thumb' ? { ok: true } : { key: 'k', index: 0, size: raw.length });
    }
    // The files: the gated mount serves anything owner tools reach, the
    // open routes a listed template's only. The files host answers this
    // site's pages (CORS), as the real one answers APP_ORIGIN.
    if ((m = path.match(/^\/(admin\/api\/media|media|m)\/([^/]+)\/(.+)$/))) {
      const p = project(m[2]);
      const file = m[3] === 'scene.bozz' ? p?.file : m[3] === 'thumb.jpg' ? p?.thumb : null;
      const open = m[1] !== 'admin/api/media';
      if (!p || !file || (open && !listed(p))) return route.fulfill({ status: 404, body: 'Not found' });
      const cors = filesHost ? { 'access-control-allow-origin': req.headers().origin ?? '*' } : {};
      return route.fulfill({ status: 200, contentType: m[3] === 'thumb.jpg' ? 'image/jpeg' : 'application/x-bozzetto', headers: cors, body: file });
    }
    if (path === '/api/projects') return json(route, 200, [...projects.values()].filter(listed).map(summary));
    if ((m = path.match(/^\/api\/projects\/([^/]+)$/))) {
      const p = project(m[1]);
      return p && listed(p) ? json(route, 200, manifest(p)) : json(route, 404, { error: 'Not found' });
    }
    return json(route, 404, { error: 'Not found' });
  }
  const serves = (url) => /^\/(admin\/api\/|api\/projects|media\/|m\/)/.test(url.pathname);
  return { projects, calls, opts, add, handle, serves, body };
}

export const suites = {
  async boot(page, base, t) {
    await openSculpt(page, base);
    t.eq(await count(page), 1, 'a new sculpt has one object');
    t.eq((await names(page))[0], 'Sphere', 'and it is the sphere');
    const faces = await page.evaluate(() => window.__sculpt.session.getMesh().getNbFaces());
    t.ok(faces >= 20000, `the sphere is subdivided (${faces} faces)`);
    const tiles = await page.evaluate(() => document.querySelectorAll('.outliner__menu--create .outliner__tile:not(.outliner__tile--armature):not(.outliner__tile--primitive)').length);
    const words = await page.evaluate(() => document.querySelectorAll('.outliner__menu--create .outliner__tile--primitive').length);
    t.eq(tiles, 23, 'the Create menu lists every base mesh');
    t.eq(words, 7, 'and every primitive');
  },

  async primitives(page, base, t) {
    await openSculpt(page, base);
    const kinds = ['sphere', 'cube', 'cylinder', 'torus', 'cone', 'capsule', 'plane'];
    // Real sizes (owner decision), in centimetres: measured as the Create
    // menu says, a height or the largest side, on the finished surface.
    const want = { sphere: 25, cube: 25, cylinder: 25, torus: 25, cone: 25, capsule: 25, plane: 50 };
    const byHeight = new Set(['sphere', 'cube', 'cylinder', 'cone', 'capsule']);
    for (const kind of kinds) {
      const before = await count(page);
      const r = await page.evaluate((k) => {
        const s = window.__sculpt.session;
        const m = s.addPrimitive(k);
        return {
          faces: m.getNbFaces(),
          name: s.getMeshName(m),
          selected: s.getMesh() === m,
          box: window.__sculpt.worldBox(m),
          matrix: Array.from(m.getMatrix()),
        };
      }, kind);
      t.eq(await count(page), before + 1, `${kind}: one more object`);
      t.ok(r.faces >= 20000, `${kind}: subdivided to ${r.faces} faces`);
      t.ok(r.selected, `${kind}: selected after adding`);
      const size = r.box.max.map((v, i) => v - r.box.min[i]);
      const measured = byHeight.has(kind) ? size[1] : Math.max(...size);
      t.near(measured, want[kind], want[kind] * 0.002, `${kind}: at its real size`);
      t.near(r.box.min[1], 0, 1e-3, `${kind}: standing on the floor`);
      t.ok(Math.abs(r.box.min[0] + r.box.max[0]) < 1e-3 && Math.abs(r.box.min[2] + r.box.max[2]) < 1e-3, `${kind}: over the origin`);
      // The size is in the vertices (owner decision): the matrix is the
      // lift to the floor alone, the pivot the object's centre.
      const m = r.matrix;
      t.ok(
        [0, 5, 10, 15].every((i) => m[i] === 1) && [1, 2, 3, 4, 6, 7, 8, 9, 11, 12, 14].every((i) => m[i] === 0) && Math.abs(m[13] - (r.box.max[1] - r.box.min[1]) / 2) < 1e-3,
        `${kind}: its matrix is a translation alone, half its height up (${m[13].toFixed(3)})`,
      );
      t.ok(/^[A-Z]/.test(r.name), `${kind}: named "${r.name}"`);
    }
    const total = await count(page);
    await page.evaluate(() => window.__sculpt.session.undo());
    t.eq(await count(page), total - 1, 'undo removes the last primitive');
    await page.evaluate(() => window.__sculpt.session.redo());
    t.eq(await count(page), total, 'redo puts it back');
  },

  async basemeshes(page, base, t) {
    await openSculpt(page, base);
    // A single part: the stylized hand, 880 quads in the file.
    let before = await count(page);
    const hand = await page.evaluate(async () => {
      const s = window.__sculpt.session;
      const m = await s.addBaseMesh('hand-stylized');
      const mat = m.getMatrix();
      return {
        name: s.getMeshName(m),
        faces: m.getNbFaces(),
        levels: m.getNbMeshes ? m.getNbMeshes() : -1,
        selected: s.getMesh() === m,
        scale: Math.hypot(mat[0], mat[1], mat[2]),
        box: window.__sculpt.worldBox(m),
      };
    });
    t.eq(await count(page), before + 1, 'hand: one object added');
    t.eq(hand.name, 'Hand', 'hand: named after the tile');
    t.ok(hand.faces >= 20000, `hand: subdivided to ${hand.faces} faces`);
    t.ok(hand.selected, 'hand: selected');
    // The file is in metres (tools/export-basemeshes.py), taken into the
    // vertices as centimetres: 23.5 cm tall, a little under once smoothed,
    // with a matrix of scale 1.
    t.near(hand.scale, 1, 1e-6, 'hand: at its file\'s own size, scale 1');
    t.ok(hand.box.max[1] - hand.box.min[1] > 22 && hand.box.max[1] - hand.box.min[1] < 23.6, `hand: about 23 cm tall (${(hand.box.max[1] - hand.box.min[1]).toFixed(1)} cm)`);
    t.near(hand.box.min[1], 0, 1e-3, 'hand: standing on the floor');
    t.ok(Math.abs(hand.box.min[0] + hand.box.max[0]) < 1 && Math.abs(hand.box.min[2] + hand.box.max[2]) < 1, 'hand: over the origin');

    // Three parts: a head and its eyes, one undo step, eyes in front (+Z).
    before = await count(page);
    const head = await page.evaluate(async () => {
      const s = window.__sculpt.session;
      const m = await s.addBaseMesh('head-stylized');
      const all = s.getMeshes();
      const parts = all.slice(all.length - 3).map((p) => {
        const mat = p.getMatrix();
        return { name: s.getMeshName(p), faces: p.getNbFaces(), z: mat[14], y: mat[13], x: mat[12] };
      });
      return { selected: s.getMesh() === m, parts };
    });
    t.eq(await count(page), before + 3, 'head: three objects added');
    t.eq(head.parts.map((p) => p.name).join(','), 'Head,Eye L,Eye R', 'head: named parts');
    t.ok(head.selected, 'head: the head is selected, not an eye');
    t.ok(head.parts[1].z > 3 && head.parts[2].z > 3, `head: eyes sit in front (z ${head.parts[1].z.toFixed(2)} cm)`);
    t.ok(head.parts[1].x > 0 && head.parts[2].x < 0, 'head: eye L on +X, eye R on -X');
    t.ok(head.parts[1].faces < 20000, `head: an eye stops early (${head.parts[1].faces} faces)`);
    const eyes = await lastVolumes(page, 3);
    mirrored(t, eyes['Eye L'], eyes['Eye R'], 'head: the eyes');
    await page.evaluate(() => window.__sculpt.session.undo());
    t.eq(await count(page), before, 'head: one undo removes all three');
    await page.evaluate(() => window.__sculpt.session.redo());
    t.eq(await count(page), before + 3, 'head: redo brings all three back');

    // Linear subdivision keeps the planar skull's facets: the base cage's
    // vertices come first in every level, so they stay where they were,
    // where smooth subdivision (the hand) moves them.
    const drift = await page.evaluate(async () => {
      const s = window.__sculpt.session;
      const driftOf = (m) => {
        const base = m._meshes[0].getVertices();
        const top = m.getVertices();
        let d = 0;
        for (let i = 0; i < 300; i++) d = Math.max(d, Math.abs(base[i] - top[i]));
        return d;
      };
      const planar = await s.addBaseMesh('skull-planar');
      const hand = s.getMeshes().find((m) => s.getMeshName(m) === 'Hand');
      return { planarFaces: planar.getNbFaces(), planar: driftOf(planar), hand: driftOf(hand) };
    });
    t.ok(drift.planarFaces >= 20000, `planar skull: subdivided to ${drift.planarFaces} faces`);
    t.ok(drift.planar < 1e-6, `planar skull: base vertices stay put (drift ${drift.planar})`);
    t.ok(drift.hand > 1e-1, `hand: smooth subdivision moves them (drift ${drift.hand.toFixed(4)})`);

    // A blockout: the one remeshed shell by default, or every lump as its
    // own object, hierarchy order, one undo step.
    before = await count(page);
    await page.evaluate(() => window.__sculpt.session.addBaseMesh('head-blockout'));
    t.eq(await count(page), before + 1, 'blockout head: one object by default');
    before = await count(page);
    const split = await page.evaluate(async () => {
      const s = window.__sculpt.session;
      const m = await s.addBaseMesh('head-blockout', { parts: true });
      const all = s.getMeshes();
      const mine = all.slice(all.length - 11);
      return {
        n: all.length,
        first: s.getMeshName(m),
        names: mine.map((x) => s.getMeshName(x)),
        faces: mine.map((x) => x.getNbFaces()),
      };
    });
    t.eq(split.n, before + 11, 'blockout head as parts: eleven objects');
    t.ok(/^Head( \d+)?$/.test(split.first), `the head part leads and is selected (${split.first})`);
    t.ok(split.names.includes('Nose') && split.names.includes('Ear L'), `parts named: ${split.names.join(', ')}`);
    t.ok(split.faces.every((f) => f >= 1000 && f < 20000), `parts subdivided modestly (${Math.min(...split.faces)}–${Math.max(...split.faces)} faces)`);
    await page.evaluate(() => window.__sculpt.session.undo());
    t.eq(await count(page), before, 'blockout parts: one undo removes them all');
    const pills = await page.evaluate(() => [...document.querySelectorAll('.outliner__menu--create .outliner__menu-pill')].map((p) => `${p.textContent}:${p.getAttribute('aria-pressed')}`));
    t.eq(pills.join(' '), 'one object:true parts:false', 'the switch defaults to one object');

    // A figure's right-hand lumps are its left ones mirrored in the bundle,
    // a negative scale that turns their faces inward unless the exporter
    // reverses them.
    before = await count(page);
    await page.evaluate(() => window.__sculpt.session.addBaseMesh('blockout-male-realistic', { parts: true }));
    const lumps = await lastVolumes(page, (await count(page)) - before);
    mirrored(t, lumps['Thigh L'], lumps['Thigh R'], 'blockout body as parts: the thighs');
    mirrored(t, lumps['Eye L'], lumps['Eye R'], 'blockout body as parts: the eyes');
    mirrored(t, lumps['Ear L'], lumps['Ear R'], 'blockout body as parts: the ears');
    await page.evaluate(() => window.__sculpt.session.undo());
    t.eq(await count(page), before, 'blockout body parts: one undo removes them all');

    // An unknown id rejects rather than adding.
    const unknown = await page.evaluate(() => window.__sculpt.session.addBaseMesh('no-such-mesh').then(() => 'added', (e) => String(e.message)));
    t.ok(/Unknown base mesh/.test(unknown), `unknown id rejects (${unknown})`);
  },

  async wireframe(page, base, t) {
    await openSculpt(page, base);
    // The overlay draws the mesh's own edges: a closed quad mesh has two
    // edges per face, where its triangles would have three.
    const r = await page.evaluate(async () => {
      const { viewer, sync, session } = window.__sculpt;
      viewer.setWireframe(true);
      // The wire geometry is rebuilt when the viewer asks for it before a
      // render, and a render is what puts the lines on screen: rAF ticks can
      // pass with the loop held, leaving an object whose geometry is still
      // the empty one it was created with.
      await viewer.whenFramesDrawn(2);
      const g = sync.wireGeometry();
      const lines = [];
      viewer.scene.traverse((o) => {
        if (o.isLineSegments && o.name === 'sculpt-wire') lines.push(o);
      });
      return {
        faces: session.getMesh().getNbFaces(),
        edges: g.index.count / 2,
        shared: g.getAttribute('position') === sync.geometry.getAttribute('position'),
        drawn: lines.filter((l) => l.visible && l.geometry === g).length,
        triWire: viewer.isWireframe() && lines.length > 0,
      };
    });
    t.eq(r.edges, 2 * r.faces, `the sphere's ${r.faces} quads give two edges each`);
    t.ok(r.shared, 'the lines share the surface positions');
    t.eq(r.drawn, 1, 'one visible line object carries them');

    // A second object gets its own lines; a topology change (undoing the add
    // swaps the active mesh back) leaves the counts right; off hides them.
    const r2 = await page.evaluate(async () => {
      const { viewer, session } = window.__sculpt;
      session.addPrimitive('cube');
      await viewer.whenFramesDrawn(2);
      // The new object's line starts with the empty geometry it was created
      // with; the viewer fills it before the next render. Wait for the lines
      // to be built rather than trusting a fixed frame count.
      const unbuilt = () => {
        let n = 0;
        viewer.scene.traverse((o) => {
          if (o.isLineSegments && o.name === 'sculpt-wire' && o.visible && !o.geometry.index) n++;
        });
        return n;
      };
      for (let i = 0; i < 30 && unbuilt() > 0; i++) await viewer.whenFramesDrawn(1);
      const visible = [];
      viewer.scene.traverse((o) => {
        if (o.isLineSegments && o.name === 'sculpt-wire' && o.visible) visible.push(o.geometry.index ? o.geometry.index.count / 2 : -1);
      });
      const cube = session.getMesh().getNbFaces();
      viewer.setWireframe(false);
      await viewer.whenFramesDrawn(2);
      let shown = 0;
      viewer.scene.traverse((o) => {
        if (o.isLineSegments && o.name === 'sculpt-wire' && o.visible) shown++;
      });
      return { visible: visible.sort((a, b) => a - b), cube, shown };
    });
    t.eq(r2.visible.length, 2, 'two objects, two line sets');
    t.ok(r2.visible.includes(2 * r2.cube), `the cube's ${r2.cube} quads give ${2 * r2.cube} edges`);
    t.eq(r2.shown, 0, 'off hides every line set');
  },

  async roundtrip(page, base, t) {
    await openSculpt(page, base);
    await page.evaluate(async () => {
      const s = window.__sculpt.session;
      s.addPrimitive('capsule');
      await s.addBaseMesh('eye-realistic');
    });
    const before = await names(page);
    const after = await page.evaluate(async () => {
      const bytes = await window.__sculpt.file.pack();
      await window.__sculpt.file.open(bytes);
      const s = window.__sculpt.session;
      return s.getMeshes().map((m) => s.getMeshName(m));
    });
    t.eq(after.join(','), before.join(','), 'scene file keeps the objects');
  },

  async solo(page, base, t) {
    await openSculpt(page, base);
    // Three objects: the boot sphere, a cube set off to one side so a press
    // can aim at it alone, and a torus, active as the last one added. The
    // sphere is hidden with its eye in the Scene panel, as a user would.
    await page.evaluate(async () => {
      const { session, input } = window.__sculpt;
      session.addPrimitive('cube').getMatrix()[12] = 55;
      session.addPrimitive('torus');
      const row = [...document.querySelectorAll('.panel--scene .outliner__row')].find(
        (r) => r.querySelector('.outliner__name')?.textContent === 'Sphere',
      );
      row.querySelector('.outliner__icon').click();
      input.hooks.frameAll();
      await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
    });
    const altQ = () => page.keyboard.press('Alt+q');
    // A press over the cube's middle, as picking and the brush ring see it.
    const aimAtCube = () =>
      page.evaluate(() => {
        const { session } = window.__sculpt;
        const cube = session.getMeshes().find((m) => session.getMeshName(m) === 'Cube');
        const b = cube.computeWorldBound();
        const [x, y] = session.getCamera().project([(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2]);
        session._mouseX = x;
        session._mouseY = y;
        const picking = session.getPicking();
        const hit = picking.intersectionMouseMeshes() ? session.getMeshName(picking.getMesh()) : null;
        return { hit, ring: !!session.hoverSurface() };
      });
    const activate = (name) =>
      page.evaluate((n) => {
        const { session } = window.__sculpt;
        session.setMesh(session.getMeshes().find((m) => session.getMeshName(m) === n));
      }, name);
    // The Scene panel's eye on an object's row: its title, then a click.
    const eye = (name) =>
      page.evaluate((n) => {
        const row = [...document.querySelectorAll('.panel--scene .outliner__row')].find(
          (r) => r.querySelector('.outliner__name')?.textContent === n,
        );
        const btn = row.querySelector('.outliner__icon');
        const title = btn.title;
        btn.click();
        return title;
      }, name);

    const before = await soloState(page);
    t.eq(showSolo(before), 'Sphere:hidden Cube:shown Torus:shown', 'the eye hides the sphere; the cube and the torus show');
    t.ok(!before.solo && !before.sign && before.tab === 'none', `solo starts off, with no sign of it on the Scene panel (tab ${before.tab})`);
    const aimed = await aimAtCube();
    t.ok(aimed.hit === 'Cube' && aimed.ring, `a press over the cube picks it and rings it (${aimed.hit})`);

    // Alt+Q: the active torus alone, for the display, picking and the brush
    // alike, and the docked panel says so on its tab.
    await altQ();
    const on = await soloState(page);
    t.ok(on.solo, 'Alt+Q turns solo on');
    t.eq(showSolo(on), 'Sphere:hidden Cube:hidden Torus:shown', 'only the active torus shows; the others are hidden, flag and display');
    t.ok(on.sign && on.tab === 'block' && on.chip !== 'none', `the Scene panel says Solo, docked on its tab (tab ${on.tab}, chip ${on.chip})`);
    const missed = await aimAtCube();
    t.ok(missed.hit === null && !missed.ring, `the same press finds nothing to pick or ring (${missed.hit})`);
    t.eq(on.saved, 'Sphere:false Cube:true Torus:true', 'a save writes the eyes, not solo');
    t.eq(on.history, before.history, 'and solo put nothing on the undo stack');
    // Where the chip sits in the title bar, measured against its neighbours
    // rather than the screen: the panel's slide-in is a CSS transition,
    // which a headless browser may never run.
    const chip = await page.evaluate(() => {
      const panel = document.querySelector('.panel--scene');
      const box = (sel) => panel.querySelector(sel).getBoundingClientRect();
      const [c, title] = ['.outliner__solo', '.panel__title'].map(box);
      const el = panel.querySelector('.outliner__solo');
      return { text: el.textContent, tip: el.title, placed: c.width > 0 && c.left > title.right && c.right < panel.getBoundingClientRect().right };
    });
    t.ok(chip.text === 'Solo' && chip.placed, `and in the title bar, a Solo chip after the name ("${chip.tip}")`);
    const guide = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.help-guide .help-row')].find((r) => r.textContent.includes('Solo'));
      return row ? [...row.querySelectorAll('kbd')].map((k) => k.textContent).join('+') : null;
    });
    t.eq(guide, 'Alt+Q', 'the hotkey guide lists it');

    // The solo follows the active object, to the eye-hidden sphere too.
    await activate('Cube');
    t.eq(showSolo(await soloState(page)), 'Sphere:hidden Cube:shown Torus:hidden', 'a new active object takes the solo: the cube');
    await activate('Sphere');
    const sphere = await soloState(page);
    t.eq(showSolo(sphere), 'Sphere:shown Cube:hidden Torus:hidden', 'and the sphere, whose eye is shut');
    t.ok(!sphere.objects.Sphere.eye && sphere.saved === 'Sphere:false Cube:true Torus:true', 'whose eye stays shut underneath');
    // An add takes the solo; undoing it hands it back.
    await page.evaluate(() => window.__sculpt.session.addPrimitive('cone'));
    t.eq(showSolo(await soloState(page)), 'Sphere:hidden Cube:hidden Torus:hidden Cone:shown', 'an added cone takes the solo');
    await page.evaluate(() => window.__sculpt.session.undo());
    const undone = await soloState(page);
    t.ok(undone.active === 'Sphere' && showSolo(undone) === 'Sphere:shown Cube:hidden Torus:hidden', `undo swaps the sphere back in, alone (${showSolo(undone)})`);

    // Alt+Q again: everything as it was, the eye-hidden sphere included.
    await altQ();
    const off = await soloState(page);
    t.ok(!off.solo, 'Alt+Q again ends solo');
    t.eq(showSolo(off), 'Sphere:hidden Cube:shown Torus:shown', 'the sphere stays hidden, the cube and the torus are back');
    t.ok(!off.sign && off.tab === 'none' && off.chip === 'none', 'and the sign is gone');

    // An add undone while another object is active leaves nothing drawn (it
    // left its display behind once), and under solo a redo that brings it
    // back without moving the active object finds it hidden.
    const leftover = await page.evaluate(() => {
      const { session, viewer } = window.__sculpt;
      const cube = session.getMeshes().find((m) => session.getMeshName(m) === 'Cube');
      session.setMesh(cube);
      const cone = session.addPrimitive('cone');
      session.setMesh(cube);
      session.undo();
      let displays = 0;
      viewer.scene.traverse((o) => {
        if (o.isMesh && !o.name.startsWith('sculpt-') && o.geometry?.getAttribute?.('position')?.array === cone.getVertices()) displays++;
      });
      return { gone: !session.getMeshes().includes(cone), displays, active: session.activeName() };
    });
    t.ok(leftover.gone && leftover.active === 'Cube' && leftover.displays === 0, `undoing an add under another active object leaves no display (${leftover.displays})`);
    await altQ();
    await page.evaluate(() => window.__sculpt.session.redo());
    const redone = await soloState(page);
    t.eq(showSolo(redone), 'Sphere:hidden Cube:shown Torus:hidden Cone:hidden', 'under solo, a redo brings the cone back hidden');
    t.eq(redone.saved, 'Sphere:false Cube:true Torus:true Cone:true', 'with its own eye open for the save');
    await page.evaluate(() => window.__sculpt.session.undo());

    // The chip ends solo; so does an eye, then does what it says.
    await page.evaluate(() => document.querySelector('.panel--scene .outliner__solo').click());
    const chipped = await soloState(page);
    t.ok(!chipped.solo && showSolo(chipped) === 'Sphere:hidden Cube:shown Torus:shown', `the Solo chip ends it (${showSolo(chipped)})`);
    await altQ();
    const showTitle = await eye('Torus');
    const shown = await soloState(page);
    t.eq(showTitle, 'Show (ends solo)', 'under solo the eye says it ends solo');
    t.ok(!shown.solo && showSolo(shown) === 'Sphere:hidden Cube:shown Torus:shown', `an eye on a solo-hidden object ends solo and shows it (${showSolo(shown)})`);
    await altQ();
    const hideTitle = await eye('Cube');
    const hidden = await soloState(page);
    t.ok(
      hideTitle === 'Hide (ends solo)' && !hidden.solo && showSolo(hidden) === 'Sphere:hidden Cube:hidden Torus:shown',
      `an eye on the solo object ends solo and hides it (${showSolo(hidden)})`,
    );
    t.eq(hidden.saved, 'Sphere:false Cube:false Torus:true', 'and that eye is what a save keeps');

    // The Solo button, the way in without a keyboard: on the viewport's
    // rail, directly above the strength slider (owner call), not in the
    // Scene panel. It toggles, stays pressed while solo is on, names the
    // key from the keymap, and greys out with nothing active. The active
    // cube's eye is shut, so solo shows it.
    const inScene = await page.evaluate(
      () => [...document.querySelectorAll('.panel--scene button')].filter((b) => b.textContent.trim() === 'Solo' && !b.classList.contains('outliner__solo')).length,
    );
    t.eq(inScene, 0, 'the Scene panel has no Solo button (its chip stays)');
    const placed = await page.evaluate(() => {
      const btn = document.querySelector('.sculpt-sliders .sculpt-solobtn');
      const strength = document.querySelector('.sculpt-slider[data-kind="strength"]');
      const size = document.querySelector('.sculpt-slider[data-kind="size"]');
      if (!btn || !strength) return null;
      const b = btn.getBoundingClientRect();
      const s = strength.getBoundingClientRect();
      const z = size.getBoundingClientRect();
      const glyph = btn.querySelector('i.fi.fi-ss-arrows-to-eye');
      return {
        below: b.top >= s.bottom && b.top - s.bottom < 24 && z.bottom <= s.top,
        next: btn.parentElement.previousElementSibling?.classList.contains('bz-edge__fields') ?? false,
        plain: btn.getAttribute('aria-pressed') !== 'false' || getComputedStyle(btn).backgroundColor === 'rgba(0, 0, 0, 0)',
        glyph: !!glyph && getComputedStyle(glyph, '::before').fontFamily.includes('uicons-solid-straight'),
      };
    });
    t.ok(placed?.below && placed.next && placed.plain, `the Solo button stands under both brush fields, a bare icon while off (${JSON.stringify(placed)})`);
    t.ok(placed?.glyph, 'with the solid straight arrows-to-eye glyph');
    const soloButton = (press) =>
      page.evaluate(async (how) => {
        // The rail reads solo once a frame, with the history flags.
        await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
        const b = document.querySelector('.sculpt-sliders .sculpt-solobtn');
        if (how === 'click') b.click();
        return { pressed: b.getAttribute('aria-pressed'), disabled: b.disabled, title: b.getAttribute('aria-label') };
      }, press);
    // A real press: pointer down and up on the button, as a mouse, a pen or
    // a finger lifts on it.
    const tapSolo = async () => {
      const r = await page.evaluate(() => {
        const b = document.querySelector('.sculpt-sliders .sculpt-solobtn').getBoundingClientRect();
        return { x: b.left + b.width / 2, y: b.top + b.height / 2 };
      });
      await page.mouse.click(r.x, r.y);
      await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    };
    const idle = await soloButton(null);
    t.ok(
      idle.pressed === 'false' && !idle.disabled && idle.title === 'Solo (Alt+Q)',
      `not pressed, named from the keymap (the name shows on hover and a long press) (${JSON.stringify(idle)})`,
    );
    await tapSolo();
    const pressed = await soloButton(null);
    const viaButton = await soloState(page);
    t.ok(
      viaButton.solo && pressed.pressed === 'true' && showSolo(viaButton) === 'Sphere:hidden Cube:shown Torus:hidden',
      `pressed, it turns solo on once and stays pressed (${showSolo(viaButton)})`,
    );
    await tapSolo();
    const released = await soloButton(null);
    const viaButtonOff = await soloState(page);
    t.ok(
      !viaButtonOff.solo && released.pressed === 'false' && !viaButtonOff.sign && showSolo(viaButtonOff) === 'Sphere:hidden Cube:hidden Torus:shown',
      `pressed again, it turns solo off and lets go (${showSolo(viaButtonOff)})`,
    );
    // Alt+Q shows on the button within a frame, both ways.
    await altQ();
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    const keyed = await soloButton(null);
    await altQ();
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    const unkeyed = await soloButton(null);
    t.ok(keyed.pressed === 'true' && unkeyed.pressed === 'false', `Alt+Q presses and releases it (${keyed.pressed}, ${unkeyed.pressed})`);
    // A keyboard's click (detail 0) toggles too, once.
    await soloButton('click');
    const clicked = await soloState(page);
    await soloButton('click');
    t.ok(clicked.solo && !(await soloState(page)).solo, 'a keyboard click toggles it on and off');
    const greyed = await page.evaluate(async () => {
      const { session } = window.__sculpt;
      const cube = session.getMesh();
      session.setMesh(null);
      const b = document.querySelector('.sculpt-sliders .sculpt-solobtn');
      // The rail reads the state on a drawn frame, and a loaded machine draws few: wait for it, up to 3 s.
      const until = async (want) => {
        const end = performance.now() + 3000;
        while (b.disabled !== want && performance.now() < end) await new Promise((ok) => requestAnimationFrame(ok));
      };
      await until(true);
      const disabled = b.disabled;
      session.setMesh(cube);
      await until(false);
      return { disabled, back: !b.disabled, had: !!cube, has: !!session.getMesh() };
    });
    t.ok(greyed.disabled && greyed.back, `with nothing active the button is disabled, and enabled again after (${JSON.stringify(greyed)})`);
    // Hidden in Present mode, as the rail is.
    const presentHidden = await page.evaluate(async () => {
      const { present } = window.__sculpt;
      const b = document.querySelector('.sculpt-sliders .sculpt-solobtn');
      present.toggle();
      await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
      const during = getComputedStyle(b).visibility;
      present.toggle();
      await new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
      return { during, after: getComputedStyle(b).visibility };
    });
    t.ok(presentHidden.during === 'hidden' && presentHidden.after === 'visible', `hidden in Present mode, back after (${JSON.stringify(presentHidden)})`);
  },

  async gallery(page, base, t) {
    // The uploader lives in the Create menu now, not the top row (owner call).
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#landing-grid .card--new', { timeout: 30_000 });
    t.eq(await page.textContent('.landing__tagline'), 'Pose, sculpt & present', 'the tagline');
    const chips = await page.evaluate(() => [...document.querySelectorAll('.bz-strip__right .bz-strip__btn')].map((c) => c.textContent.trim()));
    t.ok(!chips.some((c) => /upload/i.test(c)), `the top row has no upload chip (${chips.join(', ')})`);
    const menu = async (p) => {
      await p.click('#landing-grid .card--new');
      return p.evaluate(() => {
        const bs = [...document.querySelectorAll('.create-overlay .create-choice')];
        const grid = bs[0]?.parentElement?.getBoundingClientRect();
        const rs = bs.map((b) => b.getBoundingClientRect());
        return {
          titles: bs.map((b) => b.querySelector('.create-choice__title')?.textContent).join(', '),
          kinds: bs.map((b) => b.dataset.kind).join(','),
          timelapse: document.querySelector('.create-overlay [data-kind="timelapse"] .create-choice__hint')?.textContent ?? '',
          picker: document.querySelector('.create-overlay input[type="file"]')?.accept ?? null,
          sameWidth: rs.every((r) => Math.abs(r.width - grid.width) < 2),
          stacked: rs.every((r, i) => i === 0 || (r.top >= rs[i - 1].bottom && Math.abs(r.left - rs[0].left) < 1)),
        };
      });
    };
    // A guest: Import OBJ is everyone's (nothing about it needs an
    // account); Create timelapse is the owner's alone (timelapses are not
    // offered to users), so the uploader is opened by its address here.
    const stack = await menu(page);
    t.eq(stack.titles, 'New scene, New armature, Import model', "a guest's Create menu offers New scene, New armature and Import model, in that order, and no timelapse");
    t.ok(stack.kinds === 'sculpt,armature,obj' && stack.sameWidth && stack.stacked, `three buttons stacked, each the menu's width (${JSON.stringify(stack)})`);
    t.ok(stack.picker === '.obj,.glb,.gltf,.stl,.ply', 'Import model picks a model file');
    await page.goto(`${base}/create/`, { waitUntil: 'domcontentloaded' });
    t.eq(new URL(page.url()).pathname, '/create/', 'the uploader still opens by its address');
    await page.waitForSelector('.panel--frames input[type="file"]', { state: 'attached', timeout: 30_000 });
    const guestPage = await page.evaluate(() => ({
      note: document.querySelector('.panel--frames .bz-note')?.textContent ?? '',
      heads: [...document.querySelectorAll('.panel--frames h3, .panel--project h3')].map((h) => h.textContent.trim()).join(','),
      action: [...document.querySelectorAll('.bz-strip__btn--primary')].filter((b) => !b.hidden).map((b) => b.textContent).join(','),
      frames: document.querySelector('.panel--frames .bz-rowline .bz-val')?.textContent ?? '',
      open: [...document.querySelectorAll('.panel:not(.panel--collapsed)')].map((p) => p.dataset.panel).join(','),
      old: !!document.querySelector('.editor, .editor__sidebar, #export-html'),
    }));
    t.ok(
      guestPage.note === 'Nothing is uploaded.' &&
        guestPage.heads === 'Sequence,Settings,Stages' &&
        guestPage.action === '' &&
        guestPage.frames === '0' &&
        guestPage.open === 'Frames' &&
        !guestPage.old,
      `for a guest nothing uploads, the Frames tab opens empty, and the old page and the single-file export are gone (${JSON.stringify(guestPage)})`,
    );

    // Signed in (the owner, with accounts off: whoami answers), the same
    // four, and Create timelapse saves to Projects.
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    const fake = fakeProjects();
    try {
      await ctx.route(fake.serves, fake.handle);
      const owner = await ctx.newPage();
      await owner.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await owner.waitForSelector('#landing-grid .card--new', { timeout: 30_000 });
      const ownerMenu = await menu(owner);
      t.ok(
        ownerMenu.titles === 'New scene, New armature, Import model, Create timelapse' && ownerMenu.kinds === 'sculpt,armature,obj,timelapse' && ownerMenu.stacked,
        `signed in, the menu is New scene, New armature, Import model and Create timelapse (${ownerMenu.titles})`,
      );
      t.eq(ownerMenu.timelapse, 'OBJ or GLB frames from another app, as a timelapse or a model, saved to Projects.', 'and Create timelapse says it saves to the library');
      await Promise.all([
        owner.waitForURL((u) => u.pathname === '/create/', { timeout: 30_000 }),
        owner.click('.create-overlay [data-kind="timelapse"]'),
      ]);
      await owner.waitForSelector('.bz-strip__btn--primary:not([hidden])', { timeout: 30_000 });
      const ownerPage = await owner.evaluate(() => ({
        note: document.querySelector('.panel--frames .bz-note')?.textContent ?? '',
        heads: [...document.querySelectorAll('.panel--frames h3, .panel--project h3')].map((h) => h.textContent.trim()).join(','),
        buttons: [...document.querySelectorAll('.bz-strip__btn--primary')].map((b) => `${b.textContent}${b.disabled ? ' (off)' : ''}`).join(', '),
      }));
      t.ok(
        ownerPage.note === 'Nothing is uploaded until you save to Projects.' &&
          ownerPage.heads === 'Sequence,Settings,Stages' &&
          ownerPage.buttons === 'Save to Projects (off)',
        `signed in, the workspace saves to the library, waiting for frames, with no Export .html (${JSON.stringify(ownerPage)})`,
      );
    } finally {
      await ctx.close();
    }
  },

  // Create > Import OBJ (owner request): the picked file opens in Sculpt as
  // a new scene, its one object imported as File > Import OBJ imports one,
  // the file carried over in IndexedDB. Work on the device is asked about
  // first, by the gallery, and by Sculpt when the address came from
  // anywhere else; the address alone imports nothing.
  async importObj(_page, base, t) {
    const dir = mkdtempSync(join(tmpdir(), 'bozzetto-obj-'));
    // Without the service worker, so the suite's route below sees the
    // gallery's navigation.
    const ctx = await _page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    const page = await ctx.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    try {
      // A tetrahedron with a quad cap made of a fan, a face past the
      // vertices and a vertex that is not a number: the last two are left
      // out, the rest stands.
      const tetra = join(dir, 'Tetra piece.obj');
      writeFileSync(
        tetra,
        ['# tetra', 'v 0 0 0', 'v 1 0 0', 'v 0 1 0', 'v 0 0 1', 'v nan 0 0', 'f 1 3 2', 'f 1 2 4', 'f 1 4 3', 'f 2 3 4', 'f 1 2 99', 'f 1 2 5', ''].join('\n'),
      );
      // A box in a file's own units, millimetres say: 200 across, off to
      // one side and below the origin, which nothing rescales on the way in.
      const cube = join(dir, 'box.obj');
      writeFileSync(
        cube,
        [
          'v 200 -300 -100', 'v 400 -300 -100', 'v 400 -100 -100', 'v 200 -100 -100', 'v 200 -300 100', 'v 400 -300 100', 'v 400 -100 100', 'v 200 -100 100',
          'f 1 4 3 2', 'f 5 6 7 8', 'f 1 2 6 5', 'f 2 3 7 6', 'f 3 4 8 7', 'f 4 1 5 8', '',
        ].join('\n'),
      );
      const units = (p) =>
        p.evaluate(() => ({
          units: window.__sculpt.session.getUnits(),
          banner: !document.querySelector('.scale-banner')?.hidden,
          box: window.__sculpt.worldBox(window.__sculpt.session.getMeshes()[0]),
          // No scale and no move: the file's own coordinates.
          identity: [...window.__sculpt.session.getMeshes()[0].getMatrix()].every((k, i) => Math.abs(k - (i % 5 === 0 ? 1 : 0)) < 1e-9),
        }));
      // Within the file's bounds (the subdivision rounds the corners in).
      // A symmetric shape keeps its middle too.
      const within = (box, lo, hi, centred = false) =>
        [0, 1, 2].every(
          (k) =>
            box.min[k] >= lo[k] - 1e-3 &&
            box.max[k] <= hi[k] + 1e-3 &&
            box.max[k] - box.min[k] > 0.25 * (hi[k] - lo[k]) &&
            (!centred || Math.abs((box.min[k] + box.max[k]) / 2 - (lo[k] + hi[k]) / 2) < 0.02 * (hi[k] - lo[k])),
        );
      // The autosave's record, as the device keeps it.
      const record = (p) =>
        p.evaluate(
          () =>
            new Promise((done) => {
              const req = indexedDB.open('bozzetto-sculpt');
              req.onsuccess = () => {
                const get = req.result.transaction('scene').objectStore('scene').get('current');
                get.onsuccess = () => done(get.result ? { units: get.result.units ?? null, dismissed: get.result.scaleDismissed ?? null } : null);
              };
            }),
        );
      // Whether the camera has the whole box in view, inside its clipping.
      const inView = (p, box) =>
        p.evaluate((b) => {
          const cam = window.__sculpt.viewer.camera;
          cam.updateMatrixWorld();
          const v = cam.matrixWorldInverse.elements;
          const q = cam.projectionMatrix.elements;
          const out = [];
          for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) {
            const e = [x, y, z, 1];
            const c = [0, 1, 2, 3].map((r) => v[r] * e[0] + v[4 + r] * e[1] + v[8 + r] * e[2] + v[12 + r] * e[3]);
            const n = [0, 1, 2, 3].map((r) => q[r] * c[0] + q[4 + r] * c[1] + q[8 + r] * c[2] + q[12 + r] * c[3]);
            out.push(n.slice(0, 3).map((k) => k / n[3]));
          }
          return out.every((n) => n.every((k) => k > -1 && k < 1));
        }, box);
      const asked = [];
      let answer = true;
      page.on('dialog', (d) => {
        asked.push(d.message());
        void (answer ? d.accept() : d.dismiss());
      });
      const pick = async (p, file) => {
        await p.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('#landing-grid .card--new', { timeout: 30_000 });
        await p.click('#landing-grid .card--new');
        await p.setInputFiles('.create-overlay .create-obj-input', file);
      };
      const scene = (p) =>
        p.evaluate(() => {
          const s = window.__sculpt.session;
          return {
            names: s.getMeshes().map((m) => s.getMeshName(m)),
            tris: s.getMeshes().map((m) => m.getNbTriangles()),
            search: location.search,
          };
        });
      const booted = (p) => p.waitForFunction(() => !!window.__sculpt && !document.getElementById('overlay'), null, { timeout: 90_000 });

      // Nothing on the device: no question, straight into Sculpt.
      await pick(page, tetra);
      await page.waitForURL((u) => u.searchParams.get('sculpt') === '1', { timeout: 30_000 });
      await booted(page);
      let now = await scene(page);
      t.ok(asked.length === 0, `with no work on the device nothing is asked (${JSON.stringify(asked)})`);
      t.ok(
        JSON.stringify(now.names) === '["Tetra piece"]' && now.tris[0] > 0 && now.search === '?sculpt=1',
        `Import OBJ opens Sculpt with the file as the scene's one object, named after it, and the address is left plain (${JSON.stringify(now)})`,
      );
      const finite = await page.evaluate(() => [...window.__sculpt.session.getMeshes()[0].getVertices()].every(Number.isFinite));
      t.ok(finite, 'the vertex that was not a number reached nothing, and the face past the vertices was left out');
      const undo = await page.evaluate(() => {
        window.__sculpt.session.undo();
        return window.__sculpt.session.getMeshes().length;
      });
      t.eq(undo, 1, 'the imported object is the floor of history: undo does not take it away');
      // Unmarked, at the file's own coordinates (owner decision): nobody
      // knows the file's units, so Set scale asks.
      let u = await units(page);
      t.ok(u.units === null && u.banner, `the new scene is unmarked, with the Set scale banner (${JSON.stringify(u.units)}, banner ${u.banner})`);
      t.ok(
        u.identity && within(u.box, [0, 0, 0], [1, 1, 1]),
        `the object keeps the file's own coordinates, neither fitted nor normalised (${JSON.stringify(u)})`,
      );
      await page.evaluate(() => window.__sculpt.persist.settle());
      let rec = await record(page);
      t.ok(rec && rec.units === null && rec.dismissed === null, `the autosave carries no marker and no dismissal (${JSON.stringify(rec)})`);
      await page.goto(`${base}/?sculpt=1`, { waitUntil: 'domcontentloaded' });
      await booted(page);
      u = await units(page);
      t.ok(u.units === null && u.banner, 'reloaded, it is still unmarked and the banner asks again');
      // An ordinary sculpt from here: the autosave has it, and the gallery's In progress card.
      await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#landing-grid .card--sculpt', { timeout: 30_000 }).catch(() => {});
      const card = await page.evaluate(() => document.querySelector('.card--sculpt:not(.card--armature) .card__title')?.textContent ?? null);
      t.ok(/^Study \d/.test(card ?? ''), `the autosave keeps it, as the gallery's In progress card, under its dated name (${card})`);

      // Work on the device now: the gallery asks; declined, nothing moves.
      answer = false;
      await pick(page, cube);
      await page.waitForTimeout(500);
      t.ok(
        asked.at(-1) === 'Open "box" as a new scene? The work in progress on this device will be replaced.' && new URL(page.url()).pathname === '/' && !new URL(page.url()).searchParams.has('sculpt'),
        `with work on the device the gallery asks first, and declined it stays (${JSON.stringify(asked.at(-1))})`,
      );
      // Accepted, the cube is the new scene, and Sculpt does not ask again.
      answer = true;
      const before = asked.length;
      await pick(page, cube);
      await page.waitForURL((u) => u.searchParams.get('sculpt') === '1', { timeout: 30_000 });
      await booted(page);
      now = await scene(page);
      t.ok(JSON.stringify(now.names) === '["box"]' && now.tris[0] >= 12, `accepted, the new scene is the file's object alone (${JSON.stringify(now)})`);
      t.eq(asked.length - before, 1, 'asked once, by the gallery: Sculpt knows the tab asked');
      u = await units(page);
      t.ok(
        u.units === null && u.banner && u.identity && within(u.box, [200, -300, -100], [400, -100, 100], true),
        `a box 200 units across, off the origin, opens where the file has it, unmarked (${JSON.stringify(u.box)})`,
      );
      await page.waitForTimeout(300);
      t.ok(await inView(page, u.box), 'and the camera frames it whole, inside its clipping');
      // Set scale offers the height the object has, read as centimetres (a
      // unit is one now, Maya's): Apply as it stands would keep it.
      await page.click('.scale-banner__open');
      const offered = await page.evaluate(() => document.querySelector('.scale-banner__height')?.value);
      const measured = u.box.max[1] - u.box.min[1];
      t.ok(Math.abs(Number(offered) - measured) <= 0.05, `Set scale is filled with the object's height in centimetres (${offered}, the box ${measured.toFixed(2)} tall)`);
      // Set scale with the real height: 180 cm, on the floor, marked.
      await page.fill('.scale-banner__height', '180');
      await page.click('.scale-banner__apply');
      u = await units(page);
      t.ok(u.units === 'cm' && !u.banner, `Set scale marks the scene and the banner goes (${JSON.stringify(u.units)})`);
      t.near(u.box.max[1] - u.box.min[1], 180, 1e-2, 'the object is the 180 cm typed');
      t.near(u.box.min[1], 0, 1e-3, 'standing on the floor');
      const setScaleMatrix = await page.evaluate(() => Array.from(window.__sculpt.session.getMeshes()[0].getMatrix()));
      t.ok([0, 1, 2].every((c) => Math.abs(Math.hypot(setScaleMatrix[c * 4], setScaleMatrix[c * 4 + 1], setScaleMatrix[c * 4 + 2]) - 1) < 1e-6), 'and its scale is folded into its vertices');
      await page.waitForTimeout(300);
      t.ok(await inView(page, u.box), 'framed whole at its new size');
      // File > Import OBJ into a scene on real units: a file whose largest
      // side reads 1 cm to 10 m is taken at its own size and place (a unit
      // is a centimetre, Maya's); past either end it is fitted to 25 cm on
      // the floor, and the import says so.
      const imported = await page.evaluate(async () => {
        const { session, fileActions, worldBox } = window.__sculpt;
        const tetra = (k) => ['v 0 0 0', `v ${3 * k} 0 0`, `v 0 ${7 * k} 0`, `v 0 0 ${2 * k}`, 'f 1 3 2', 'f 1 2 4', 'f 1 4 3', 'f 2 3 4', ''].join('\n');
        const out = {};
        for (const [name, k] of [['kept', 1], ['huge', 1000], ['tiny', 0.01]]) {
          const note = await fileActions.importObj(tetra(k), false, name);
          const m = session.getMeshes().find((x) => session.getMeshName(x) === name);
          const mat = Array.from(m.getMatrix());
          out[name] = { note, b: worldBox(m), identity: mat.every((v, i) => Math.abs(v - (i % 5 === 0 ? 1 : 0)) < 1e-9), scale: Math.hypot(mat[0], mat[1], mat[2]) };
          session.deleteMesh(m);
        }
        return out;
      });
      t.ok(
        imported.kept.note === null && imported.kept.identity && within(imported.kept.b, [0, 0, 0], [3, 7, 2]),
        `a file 7 across comes at its own size and place, 7 cm, its matrix untouched (${JSON.stringify(imported.kept)})`,
      );
      for (const name of ['huge', 'tiny']) {
        const f = imported[name];
        const side = Math.max(...[0, 1, 2].map((k) => f.b.max[k] - f.b.min[k]));
        t.near(side, 25, 1e-2, `${name}: a file past 1 cm to 10 m is fitted to 25 cm`);
        t.near(f.b.min[1], 0, 1e-3, `${name}: and stood on the floor`);
        t.near(f.scale, 1, 1e-6, `${name}: the fit in its vertices, the matrix at scale 1`);
        t.ok(/fitted to 25 cm/.test(f.note ?? ''), `${name}: and the import says so (${f.note})`);
      }
      await page.evaluate(() => window.__sculpt.persist.settle());
      rec = await record(page);
      t.eq(rec?.units, 'cm', 'the autosave is marked once Set scale is answered');

      // A reload, and the address alone: nothing more is imported.
      await page.goto(`${base}/?sculpt=1&obj=1`, { waitUntil: 'domcontentloaded' });
      await booted(page);
      now = await scene(page);
      t.ok(JSON.stringify(now.names) === '["box"]' && now.search === '?sculpt=1', `the address alone imports nothing, and the work is as it was (${JSON.stringify(now)})`);

      // An address followed in another tab, with work here: Sculpt asks, as
      // it does for a link to a scene. The gallery's own tab is held at the
      // gallery (the navigation answered with nothing), so the file waits.
      const other = await page.context().newPage();
      const otherAsked = [];
      other.on('dialog', (d) => {
        otherAsked.push(d.message());
        void d.dismiss();
      });
      await page.route((u) => u.searchParams.get('obj') === '1', (r) => r.fulfill({ status: 204, body: '' }));
      await pick(page, tetra);
      await page.waitForTimeout(800);
      await page.unroute((u) => u.searchParams.get('obj') === '1');
      await other.goto(`${base}/?sculpt=1&obj=1`, { waitUntil: 'domcontentloaded' });
      await booted(other);
      now = await scene(other);
      t.ok(
        otherAsked[0] === 'Open "Tetra piece" as a new scene? The work in progress on this device will be replaced.' && JSON.stringify(now.names) === '["box"]',
        `a link from elsewhere is asked about at boot; declined, the work stays (${JSON.stringify({ otherAsked, now })})`,
      );
      await other.close();
      t.ok(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    } finally {
      await ctx.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },

  async armature(page, base, t) {
    // Armature mode is everyone's (owner call), so the way in is the one a
    // visitor takes: a plain visit to the gallery, signed out - the test
    // server has no whoami to answer - gets the Create tile, and its New
    // armature boots the mode where a guest used to be sent back to /.
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#landing-grid .card', { timeout: 30_000 });
    const gallery = await page.evaluate(() => ({
      chips: [...document.querySelectorAll('.bz-strip__right .bz-strip__btn')].map((c) => c.textContent.trim()),
      first: document.querySelector('#landing-grid .card')?.classList.contains('card--new') ?? false,
      label: document.querySelector('#landing-grid .card--new .card--new__label')?.textContent ?? '',
    }));
    t.ok(gallery.chips.includes('Log in') && !gallery.chips.includes('Projects'), `the visit is a guest's (the top row: ${gallery.chips.join(', ')})`);
    t.ok(gallery.first && gallery.label === 'Create', `the gallery leads with the Create tile (${gallery.label || 'none'})`);
    await page.click('#landing-grid .card--new');
    const choices = await page.evaluate(() => [...document.querySelectorAll('.create-overlay .create-choice__title')].map((c) => c.textContent));
    t.eq(choices.join(', '), 'New scene, New armature, Import model', 'which offers a new sculpt, a new armature or an OBJ');
    t.ok(!gallery.chips.some((c) => /upload/i.test(c)), 'and the top row no longer carries the uploader');
    await Promise.all([
      page.waitForURL((u) => u.searchParams.get('armature') === '1', { timeout: 30_000 }),
      page.click('.create-overlay [data-kind="armature"]'),
    ]);
    await page.waitForFunction(() => !!window.__armature, null, { timeout: 90_000 });
    await page.waitForTimeout(250);
    const at = new URL(page.url());
    t.eq(`${at.pathname}${at.search}`, '/?armature=1', 'New armature boots /?armature=1 and stays there');
    const ok = await page.evaluate(() => !!window.__armature.armature && typeof window.__armature.reach === 'function');
    t.ok(ok, 'armature mode boots with its handle');
    // Nothing saved yet: a new armature starts on the realistic male
    // mannequin, and the Figure list says so.
    const fresh = await page.evaluate(() => ({
      id: window.__armature.armature.rig.id,
      listed: document.querySelector('.panel--armature select')?.value ?? '',
    }));
    t.eq(fresh.id, 'mannequin-male-realistic', 'a new armature starts on the realistic male mannequin');
    t.eq(fresh.listed, 'mannequin-male-realistic', 'and the Figure list shows it');

    // And with symmetry off, both feet pinned where they stand - held by the
    // middle of the foot, where the reach takes hold - and planting on, its
    // box in the Reach section. The balls sit on their handles from the
    // start (they used to wait at the origin for the first interaction).
    const boot = await page.evaluate(() => {
      const a = window.__armature;
      const arm = a.armature;
      const V = arm.root.position.constructor;
      const panel = document.querySelector('.panel--armature');
      const reach = [...panel.querySelectorAll('.section')].find((s) => s.querySelector('h3')?.textContent === 'Reach');
      const box = (root, text) => [...root.querySelectorAll('label.checkbox')].find((l) => l.textContent.trim().startsWith(text))?.querySelector('input');
      const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      const midFoot = (s) => arm.jointWorld(`foot.${s}`).add(arm.effectorWorld(`foot.${s}`, new V(), 1)).multiplyScalar(0.5).toArray();
      let ball = null;
      arm.mesh.parent.traverse((o) => {
        if (o.name === 'ik:foot.L') ball = o.position.toArray();
      });
      return {
        symmetry: arm.symmetry,
        symmetryBox: box(panel, 'Symmetry')?.checked,
        pins: Object.keys(a.state().pins).sort().join(','),
        pinBoxes: [...panel.querySelectorAll('label.checkbox')].filter((l) => /^Pin /.test(l.textContent.trim()) && l.querySelector('input').checked).map((l) => l.textContent.trim()).join(', '),
        plant: arm.plantFeet,
        savedPlant: a.state().plant,
        plantBox: box(reach ?? panel, 'Plant feet')?.checked ?? null,
        pinOffMid: Math.max(dist(a.state().pins['foot.L'], midFoot('L')), dist(a.state().pins['foot.R'], midFoot('R'))),
        handOffTail: dist(a.handlePosition('hand.L'), arm.effectorWorld('hand.L', new V(), 1).toArray()),
        ballOff: ball ? dist(ball, a.ringPosition('foot.L')) : null,
      };
    });
    t.ok(boot.symmetry === false && boot.symmetryBox === false, `symmetry starts off (the figure ${boot.symmetry}, the box ${boot.symmetryBox})`);
    t.eq(boot.pins, 'foot.L,foot.R', 'both feet start pinned, and nothing else');
    t.eq(boot.pinBoxes, 'Pin left foot, Pin right foot', 'and the Reach section ticks their boxes');
    t.ok(boot.plant === true && boot.savedPlant === true, 'planting starts on, and the state says so');
    t.eq(boot.plantBox, true, 'the Reach section shows the Plant feet box, ticked');
    t.ok(boot.pinOffMid < 1e-3, `the feet are held by their middles, halfway from ankle to toe (${boot.pinOffMid.toExponential(1)} off)`);
    t.ok(boot.handOffTail < 1e-6, 'a hand is still held by its tip');
    t.ok(boot.ballOff !== null && boot.ballOff < 1e-6, `the rings sit on the middle of their parts from the start (the left foot's ${boot.ballOff})`);

    // The handles take the press over the parts near them (owner call): a
    // press within 22 px of a pole target's centre takes it, even off the
    // arrowhead's own outline, where nothing is under the pointer - and the
    // same press with the handles hidden takes no handle. The knee's own
    // spot, on the leg, is what the later presses use.
    const spot = await page.evaluate(() => {
      const a = window.__armature;
      a.select(null);
      const [kx, ky, r] = a.ballOnScreen('aim:foot.L');
      const joint = a.hingePosition('foot.L');
      const [jx, jy] = a.onScreen(...joint);
      const along = Math.hypot(jx - kx, jy - ky) || 1;
      const step = 20;
      return { knee: [kx, ky], near: [kx + ((jx - kx) / along) * step, ky + ((jy - ky) / along) * step], leg: [jx, jy], r, step };
    });
    const press = async ([x, y]) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.up();
      return page.evaluate(() => window.__armature.picked());
    };
    const handlesBox = (on) =>
      page.evaluate((want) => {
        const box = [...document.querySelectorAll('.panel--armature label.checkbox')].find((l) => l.textContent.trim() === 'IK handles').querySelector('input');
        if (box.checked !== want) box.click();
      }, on);
    const clicks = { r: spot.r, step: spot.step };
    clicks.centre = await press(spot.knee);
    clicks.near = await press(spot.near);
    await handlesBox(false);
    clicks.hidden = await press(spot.near);
    await handlesBox(true);
    await page.evaluate(() => window.__armature.select(null));
    t.eq(clicks.centre, 'aim:foot.L', "a press on the left knee's arrowhead takes it");
    t.ok(
      clicks.near === 'aim:foot.L' && clicks.step > clicks.r,
      `a press ${clicks.step.toFixed(1)} px from its centre, off its ${clicks.r.toFixed(1)} px outline, takes it too (${clicks.near})`,
    );
    t.ok(!/^(aim|ik|look):|^root$/.test(clicks.hidden ?? ''), `with the handles hidden the same press takes no handle (${clicks.hidden})`);

    // A ball in the hips for the root (owner call): the size of a reach
    // ball in a colour of its own, taking a press like the others but
    // bringing up no gizmo, and hidden with them.
    const hips = await rootBall(page);
    const look = await page.evaluate(() => {
      const a = window.__armature;
      return { root: a.handleLook('root'), reach: a.handleLook('ik:hand.L'), aim: a.handleLook('aim:hand.L'), palette: a.handlePalette() };
    });
    t.ok(hips.inside && hips.offMid < 1e-4, `the root's box is centred in the hips: ${showRoot(hips)}`);
    t.ok(
      look.root.shape === 'box' && look.reach.shape === 'ring' && look.aim.shape === 'arrow',
      `the root is a box, a reach handle a ring and a pole target an arrowhead (${look.root.shape}, ${look.reach.shape}, ${look.aim.shape})`,
    );
    t.ok(
      [look.root, look.reach, look.aim].every((l) => l.colour === look.palette.rest && l.state === 'rest') && look.palette.rest !== look.palette.hot,
      `all three are neutral at rest (#${look.root.colour}), orange (#${look.palette.hot}) kept for the selected one`,
    );
    const rootPress = { picked: await press(hips.ball) };
    rootPress.gizmo = await page.evaluate(() => ({ selected: window.__armature.selected(), attached: window.__armature.gizmo().attached.length }));
    // (A press that lifts at once is a tap: the hips are selected now. Let them go.)
    await page.evaluate(() => window.__armature.select(null));
    await handlesBox(false);
    rootPress.hiddenBall = await page.evaluate(() => window.__armature.ballOnScreen('root'));
    rootPress.hidden = await press(hips.ball);
    await handlesBox(true);
    await page.evaluate(() => window.__armature.select(null));
    t.eq(rootPress.picked, 'root', "a press on the root's ball takes it");
    t.ok(
      rootPress.gizmo.selected === 'pelvis' && rootPress.gizmo.attached === 2,
      `and as a tap it selects the hips, with the move and the turn gizmo (selected ${rootPress.gizmo.selected}, ${rootPress.gizmo.attached} controls attached)`,
    );
    t.ok(
      rootPress.hiddenBall === null && !!rootPress.hidden && rootPress.hidden !== 'root',
      `with the balls hidden it is off the page, and the same press lands on the figure (${rootPress.hidden})`,
    );

    // A selection outlasts the view moving (owner request): a part is
    // selected by a tap, and an orbit - begun off the figure or on it - or
    // the wheel leaves it and its gizmo be. A tap on empty space clears it,
    // a tap on another part moves it. A tap on an IK ball selects the ball,
    // with the move gizmo; a drag of one is the reach it always was, with
    // no gizmo on the way, and one undo step.
    const sel = () =>
      page.evaluate(() => {
        const a = window.__armature;
        return { part: a.selected(), ball: a.selectedHandle(), gizmo: a.gizmo().attached.join(',') };
      });
    const tapAt = async ([x, y]) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.up();
      return sel();
    };
    const dragAt = async ([x, y], [dx, dy], mid) => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      // The first move is past the tap distance at once: held still for 600 ms a ring is pinned, and software frames are slow.
      await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 1 });
      const during = mid ? await mid() : null;
      await page.mouse.move(x + dx, y + dy, { steps: 6 });
      await page.mouse.up();
      return during;
    };
    const camera = () => page.evaluate(() => window.__bozzetto.camera.position.toArray());
    const moved = (p, q) => Math.hypot(...p.map((v, i) => v - q[i]));
    // Empty canvas: well to the side of the figure, with nothing over it.
    const empty = await page.evaluate(([hx, hy]) => {
      const canvas = window.__bozzetto.renderer.domElement;
      for (const dx of [260, -260, 320, -320, 200, -200]) {
        for (const dy of [0, -80, 80]) {
          if (document.elementFromPoint(hx + dx, hy + dy) === canvas) return [hx + dx, hy + dy];
        }
      }
      return null;
    }, hips.ball);
    t.ok(!!empty, `a spot of empty canvas beside the figure (${JSON.stringify(empty)})`);
    const view = await page.evaluate(() => {
      const v = window.__bozzetto;
      return { position: v.camera.position.toArray(), target: v.controls.controls.target.toArray() };
    });
    await handlesBox(false);
    const keep = { first: await tapAt(hips.ball) };
    let cam0 = await camera();
    await dragAt(empty, [90, 30]);
    keep.offOrbit = { ...(await sel()), turned: moved(cam0, await camera()) };
    cam0 = await camera();
    await dragAt(spot.leg, [-90, 20]);
    keep.onOrbit = { ...(await sel()), turned: moved(cam0, await camera()) };
    await page.mouse.move(...hips.ball);
    await page.mouse.wheel(0, 240);
    await page.waitForTimeout(150);
    keep.wheel = await sel();
    keep.other = await tapAt(spot.leg);
    keep.cleared = await tapAt(empty);
    t.ok(!!keep.first.part && keep.first.gizmo !== '', `a tap on the figure selects a part, with its gizmo (${JSON.stringify(keep.first)})`);
    t.ok(
      keep.offOrbit.turned > 2e-3 && keep.offOrbit.part === keep.first.part && keep.offOrbit.gizmo === keep.first.gizmo,
      `an orbit begun off the figure turns the view and keeps the selection and its gizmo (${JSON.stringify(keep.offOrbit)})`,
    );
    t.ok(
      keep.onOrbit.turned > 2e-3 && keep.onOrbit.part === keep.first.part && keep.onOrbit.gizmo === keep.first.gizmo,
      `so does one begun on another part, which it does not select (${JSON.stringify(keep.onOrbit)})`,
    );
    t.ok(keep.wheel.part === keep.first.part && keep.wheel.gizmo === keep.first.gizmo, `and the wheel (${JSON.stringify(keep.wheel)})`);
    t.ok(/^(shin|thigh)\.L$/.test(keep.other.part ?? '') && keep.other.gizmo !== '', `a tap on another part moves the selection there (${JSON.stringify(keep.other)})`);
    t.ok(keep.cleared.part === null && keep.cleared.ball === null && keep.cleared.gizmo === '', `a tap on empty space clears it, gizmo and all (${JSON.stringify(keep.cleared)})`);
    await handlesBox(true);
    // Back to the view the rest of the suite measures from.
    await page.evaluate(({ position, target }) => {
      const v = window.__bozzetto;
      v.controls.halt();
      v.controls.placeCamera(new v.camera.position.constructor(...position), new v.camera.position.constructor(...target));
      v.invalidate?.();
      window.__armature.select(null);
    }, view);
    const ikTap = await page.evaluate(() => {
      const a = window.__armature;
      a.commit();
      return { state: JSON.stringify(a.state()), at: a.ballOnScreen('ik:hand.L') };
    });
    const ballLook = () =>
      page.evaluate(() => {
        const l = window.__armature.handleLook('ik:hand.L');
        return { colour: l.colour, size: l.thick };
      });
    const plainLook = await ballLook();
    const tappedBall = await tapAt(ikTap.at);
    const litLook = await ballLook();
    const stateAfterTap = await page.evaluate(() => JSON.stringify(window.__armature.state()));
    t.ok(
      tappedBall.ball === 'hand.L' && tappedBall.part === null && tappedBall.gizmo === '',
      `a tap on an IK ball selects it, with no gizmo (${JSON.stringify(tappedBall)})`,
    );
    t.ok(litLook.colour !== plainLook.colour && litLook.size > plainLook.size, `and shows it selected: #${plainLook.colour} at ${plainLook.size} becomes #${litLook.colour} at ${litLook.size.toFixed(2)}`);
    t.eq(stateAfterTap, ikTap.state, 'the tap leaves the pose as it was');
    const clearedBall = await tapAt(empty);
    t.ok(clearedBall.ball === null && clearedBall.gizmo === '' && (await ballLook()).size === plainLook.size, `a tap on empty space lets the ball go (${JSON.stringify(clearedBall)})`);
    const ikDrag = await page.evaluate(() => {
      const a = window.__armature;
      a.commit();
      return { state: JSON.stringify(a.state()), at: a.ballOnScreen('ik:hand.R'), hand: a.handlePosition('hand.R') };
    });
    const midDrag = await dragAt(ikDrag.at, [40, -30], sel);
    const dragged = await page.evaluate(([was]) => {
      const a = window.__armature;
      const out = { picked: a.picked(), ...{ part: a.selected(), ball: a.selectedHandle(), gizmo: a.gizmo().attached.join(',') } };
      const now = JSON.stringify(a.state());
      const hand = a.handlePosition('hand.R');
      out.handMoved = Math.hypot(...hand.map((v, i) => v - was[i]));
      a.undo();
      out.undone = JSON.stringify(a.state());
      a.redo();
      out.redone = JSON.stringify(a.state()) === now;
      a.undo();
      return out;
    }, [ikDrag.hand]);
    t.ok(midDrag.ball === null && midDrag.part === null && midDrag.gizmo === '', `mid-drag of an IK ball no gizmo comes up (${JSON.stringify(midDrag)})`);
    t.ok(dragged.picked === 'ik:hand.R' && dragged.handMoved > 2e-3 && dragged.gizmo === '' && dragged.ball === null, `the drag reaches the hand as before (${dragged.handMoved.toFixed(2)} cm moved), selecting nothing`);
    t.ok(dragged.undone === ikDrag.state && dragged.redone, 'and is one undo step: undone, the pose is as it was; redone, as the drag left it');

    // Dragged, it moves the root in the plane facing the camera, as the
    // pelvis gizmo's centre does, so the ball stays under the pointer: up
    // the screen the figure rises, down it crouches with both pinned feet
    // on their marks. Each drag is one undo step.
    const dragRoot = async (dy) => {
      const before = await page.evaluate(() => {
        const a = window.__armature;
        a.commit();
        const st = a.state();
        const d0 = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        return {
          state: st,
          ball: a.ballOnScreen('root'),
          feet0: ['foot.L', 'foot.R'].map((id) => d0(a.handlePosition(id), st.pins[id])),
        };
      });
      const [x, y] = before.ball;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y + dy, { steps: 12 });
      await page.mouse.up();
      return page.evaluate(
        ([was, end, feet0]) => {
          const a = window.__armature;
          const dist = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
          const feet = () => ['foot.L', 'foot.R'].map((id) => dist(a.handlePosition(id), was.pins[id]));
          const after = a.state();
          const ball = a.ballOnScreen('root');
          const out = {
            picked: a.picked(),
            rise: after.root.position[1] - was.root.position[1],
            moved: dist(after.root.position, was.root.position),
            underPointer: Math.hypot(ball[0] - end[0], ball[1] - end[1]),
            feet: feet(),
            feet0,
            pinsKept: ['foot.L', 'foot.R'].every((id) => dist(after.pins[id], was.pins[id]) < 1e-9),
          };
          a.undo();
          out.undone = dist(a.state().root.position, was.root.position);
          out.feetBack = feet();
          return out;
        },
        [before.state, [x, y + dy], before.feet0],
      );
    };
    const rise = await dragRoot(-40);
    const crouch = await dragRoot(60);
    t.ok(
      rise.picked === 'root' && rise.rise > 4 && rise.rise > 0.8 * rise.moved && rise.underPointer < 1.5,
      `dragged 40 px up the screen the figure rises ${rise.rise.toFixed(1)} cm (of ${rise.moved.toFixed(1)} moved), the ball ${rise.underPointer.toFixed(2)} px from the pointer`,
    );
    t.ok(
      crouch.rise < -4 && -crouch.rise > 0.8 * crouch.moved && crouch.underPointer < 1.5,
      `dragged 60 px down it drops ${(-crouch.rise).toFixed(1)} cm (of ${crouch.moved.toFixed(1)} moved), the ball ${crouch.underPointer.toFixed(2)} px from the pointer`,
    );
    t.ok(
      Math.max(...crouch.feet) <= 2 && crouch.pinsKept,
      `and both pinned feet stay on their pins (${crouch.feet.map((v) => v.toFixed(2)).join(' and ')} cm off)`,
    );
    // Undo restores the pre-drag state exactly, so the feet come back to
    // where they were - not necessarily to the pins: the solver settles a
    // pinned foot a centimetre or so off its pin, and the drag checks above
    // hold it to 2 cm. What undo owes is the state it took.
    const backBy = (r) => Math.max(...r.feetBack.map((v, i) => Math.abs(v - r.feet0[i])));
    t.ok(
      rise.undone < 1e-4 && crouch.undone < 1e-4 && Math.max(backBy(rise), backBy(crouch)) < 0.02,
      `one undo after each drag puts the root back (${rise.undone.toExponential(1)}, ${crouch.undone.toExponential(1)} off), and the feet back where they were (before: ${[...rise.feet0, ...crouch.feet0].map((v) => v.toFixed(3)).join(', ')} cm, after undo: ${[...rise.feetBack, ...crouch.feetBack].map((v) => v.toFixed(3)).join(', ')} cm)`,
    );

    // Pinned feet hold their ground as the pelvis is dragged, with no snap.
    // A foot on the ground stays on its pin and never turns more than a few
    // degrees in a step of the drag; one pinned in the air stays on its pin
    // and follows its shin, which can turn fast where a leg held straight
    // has to bend at once to come nearer its pin. A pin the leg cannot reach
    // - a clean solve gets no nearer - is said so, and the drag must leave
    // the foot no further off than that.
    const drags = await pinnedDrags(page);
    for (const [name, rows] of Object.entries(drags)) {
      for (const r of rows) {
        const foot = `${r.side === 'L' ? 'left' : 'right'} foot`;
        const head = `${name}, pelvis ${r.then ? 'then moved' : 'moved'} by (${r.by.join(', ')})`;
        const deg = `${r.worst.toFixed(1)}°`;
        // Two centimetres is near enough to say a foot is on its pin.
        if (r.clean <= 2 && r.grounded) {
          t.ok(r.miss <= 2 && r.worst < 5, `${head}: the ${foot} stands on its pin (${r.miss.toFixed(2)} cm off) and turns at most ${deg} in a step`);
        } else if (r.clean <= 2) {
          t.ok(r.miss <= 2, `${head}: the ${foot}, pinned in the air, stays on its pin (${r.miss.toFixed(2)} cm off), turning with its shin up to ${deg} in a step`);
        } else {
          const atSide = r.sideLimits.some((l) => Math.abs(l - r.thighSide) < 0.5);
          t.ok(
            r.miss <= r.clean + 2,
            `${head}: the ${foot}'s pin is out of the leg's reach - a clean solve ends ${r.clean.toFixed(1)} cm off it` +
              `${atSide ? `, the hip at its side limit (${r.thighSide.toFixed(0)}° of [${r.sideLimits.join(', ')}])` : ''}` +
              ` - and the drag leaves it ${r.miss.toFixed(1)} cm off, turning up to ${deg} in a step`,
          );
        }
      }
    }

    // Feet on the ground stand flat (owner call), and only those.
    const plant = await plantingRun(page);
    t.ok(plant.kick.tilt > 10 && plant.kick.kept && plant.kick.lifted > 1.5, `kicked 60 cm forward the left foot leaves the ground (ankle ${plant.kick.lifted.toFixed(1)} cm up) and turns with its shin (${plant.kick.tilt.toFixed(1)}°), its own pose untouched`);
    t.ok(plant.down.tilt < 3 && plant.down.off < 2, `put back down it stands flat (${plant.down.tilt.toFixed(1)}° off world up, ${plant.down.off.toFixed(2)} cm off its mark)`);
    t.ok(plant.lift.tilt > 10 && plant.lift.kept, `lifted 50 cm it is no longer held flat: it follows its shin (${plant.lift.tilt.toFixed(1)}°), its pose untouched`);
    t.ok(plant.boxOff.plant === false && plant.boxOff.saved === false, 'the Plant feet box turns planting off, and the state says so');
    t.ok(plant.offDown.kept && plant.offDown.tilt > 3 && plant.offDown.off < 2, `with it off, put back down the foot is left as its shin holds it (${plant.offDown.tilt.toFixed(1)}°, its pose untouched)`);
    t.ok(plant.boxOn.plant === true && plant.boxOn.tilt < 3, `ticked again, it takes hold at once (${plant.boxOn.tilt.toFixed(1)}°)`);

    // What Plant feet does, side by side (owner report: "no difference with
    // it off or on"). The pelvis dropped 12 cm with the feet pinned: the pins
    // hold both feet on their marks either way, and planting decides only
    // whether they stand flat (on) or tilt with their shins (off). With the
    // feet unpinned they go with the body either way, as planting holds no
    // place. A ring on the floor marks each foot planting holds.
    const plantSide = await page.evaluate(() => {
      const a = window.__armature;
      const arm = a.armature;
      const rings = () => {
        const out = [];
        window.__bozzetto.scene.traverse((o) => {
          if (/^plant:/.test(o.name) && o.visible) {
            let shown = true;
            for (let p = o.parent; p; p = p.parent) shown &&= p.visible;
            if (shown) out.push(o.name);
          }
        });
        return out.sort().join(',');
      };
      const up = (foot) => {
        const b = arm.bones.get(foot);
        const q = b.getWorldQuaternion(b.quaternion.clone());
        return q;
      };
      const run = (plantOn, pinned) => {
        a.commit();
        const was = a.state();
        for (const c of arm.chains()) if (/^foot/.test(c.id)) arm.setPinned(c.id, pinned);
        // The Reach section's box, as a person ticks it.
        const box = [...document.querySelectorAll('.panel--armature label.checkbox')].find((l) => l.textContent.trim() === 'Plant feet').querySelector('input');
        if (box.checked !== plantOn) box.click();
        const ringsBefore = rings();
        const feet0 = ['foot.L', 'foot.R'].map((f) => a.handlePosition(f));
        const q0 = up('foot.L');
        a.moveRoot(0, -0.12 * arm.scale, 0.04 * arm.scale, 6);
        const feet1 = ['foot.L', 'foot.R'].map((f) => a.handlePosition(f));
        const turned = (2 * Math.acos(Math.min(1, Math.abs(q0.dot(up('foot.L')))))) * (180 / Math.PI);
        const moved = Math.max(...feet0.map((p, i) => Math.hypot(...p.map((v, k) => v - feet1[i][k]))));
        const out = { moved, turned, ringsBefore, ringsAfter: rings() };
        arm.restore(was);
        a.select(null);
        a.commit();
        return out;
      };
      return {
        pinnedOn: run(true, true),
        pinnedOff: run(false, true),
        freeOn: run(true, false),
        freeOff: run(false, false),
      };
    });
    t.ok(
      plantSide.pinnedOn.moved < 1 && plantSide.pinnedOff.moved < 1,
      `pelvis dropped 12 cm, pinned feet stay on their marks with planting on (${plantSide.pinnedOn.moved.toFixed(2)} cm off) and off (${plantSide.pinnedOff.moved.toFixed(2)} cm off): pins hold them, not planting`,
    );
    t.ok(
      plantSide.pinnedOn.turned < 5 && plantSide.pinnedOff.turned > 10,
      `planting on, the left foot stays flat (turned ${plantSide.pinnedOn.turned.toFixed(1)}°); off, it tilts with its shin (${plantSide.pinnedOff.turned.toFixed(1)}°)`,
    );
    t.ok(
      plantSide.freeOn.moved > 8 && plantSide.freeOff.moved > 8,
      `unpinned, the feet go with the body either way (${plantSide.freeOn.moved.toFixed(1)} and ${plantSide.freeOff.moved.toFixed(1)} cm)`,
    );
    t.ok(
      plantSide.pinnedOn.ringsBefore === 'plant:foot.L,plant:foot.R' && plantSide.pinnedOn.ringsAfter === 'plant:foot.L,plant:foot.R' && plantSide.pinnedOff.ringsBefore === '' && plantSide.freeOn.ringsAfter === '',
      `a ring on the floor marks each planted foot while planting is on, none with it off, and none under a foot lifted off the floor (${JSON.stringify([plantSide.pinnedOn.ringsBefore, plantSide.pinnedOn.ringsAfter, plantSide.pinnedOff.ringsBefore, plantSide.freeOn.ringsAfter])})`,
    );

    // The floor is held in Armature mode (owner call): nothing here
    // offers a pedestal, the G key's cycle skips it, and every mannequin
    // stands with its soles on it, as it is loaded and as one replaces
    // another - one raised off the floor first included.
    const stage = await page.evaluate(() => {
      const v = window.__bozzetto;
      const selects = [...document.querySelectorAll('select')].filter((s) => [...s.options].some((o) => o.value === 'floor') && [...s.options].some((o) => o.value === 'shadow'));
      const labels = [...document.querySelectorAll('label, .row__label, span')].map((l) => l.textContent.trim());
      const before = v.getGround();
      v.setGround('pedestal');
      const asked = v.getGround();
      const seen = [];
      for (let i = 0; i < 4; i++) {
        v.cycleGround();
        seen.push(v.getGround());
      }
      v.setGround(before);
      return {
        groundSelects: selects.length,
        pedestalOffered: selects.some((s) => [...s.options].some((o) => o.value === 'pedestal')),
        pedestalWidth: labels.includes('Pedestal width'),
        asked,
        seen,
        floor: v.lockedFloor(),
      };
    });
    // Armature has no Render tab now (the look is Present's), so there is no Ground list here at all.
    t.ok(!stage.pedestalOffered && !stage.pedestalWidth, `no Ground list in Armature offers a Pedestal, and there is no Pedestal width (${stage.groundSelects} ground list(s))`);
    t.ok(stage.asked === 'floor' && !stage.seen.includes('pedestal'), `asked for a pedestal, the viewer keeps the floor, and G cycles past it (${stage.asked}; ${stage.seen.join(', ')})`);
    const standing = [];
    for (const fid of ['mannequin-male-realistic', 'mannequin-female-realistic', 'mannequin-male-stylized', 'mannequin-female-stylized']) {
      // Each one swapped in after its predecessor was lifted 24 cm off the floor.
      await page.evaluate(() => window.__armature.moveRoot(0, 24, 0));
      await page.evaluate((id) => window.__armature.figure(id), fid);
      await page.waitForFunction((id) => window.__armature.armature.rig.id === id, fid, { timeout: 60_000 });
      standing.push(
        await page.evaluate(() => {
          const a = window.__armature;
          const v = window.__bozzetto;
          return { id: a.armature.rig.id, soles: a.armature.bounds().min.y, floor: v.lockedFloor(), plane: v.ground.position.y, visible: v.getGround() };
        }),
      );
    }
    for (const f of standing) {
      t.ok(
        Math.abs(f.soles - f.floor) < 0.1 && Math.abs(f.plane - f.floor) < 0.1 && Math.abs(f.floor - standing[0].floor) < 0.1,
        `${f.id}: its soles at ${f.soles.toFixed(2)} cm, on the floor at ${f.floor.toFixed(2)} (the plane drawn at ${f.plane.toFixed(3)}), the same floor as the first`,
      );
    }
    await page.evaluate(() => window.__armature.figure('mannequin-male-realistic'));
    await page.waitForFunction(() => window.__armature.armature.rig.id === 'mannequin-male-realistic', null, { timeout: 60_000 });

    // Files saved before this: one from before pins were saved at all opens
    // as a new figure would, feet pinned; one with a foot pin at the toe and
    // no word of planting has the pin moved to the middle of the foot, and
    // plants.
    const older = await page.evaluate(async () => {
      const a = window.__armature;
      const arm = a.armature;
      const V = arm.root.position.constructor;
      const open = (state) => a.open(new File([JSON.stringify({ kind: 'bozzetto-armature', v: 1, name: 'Older', state })], 'older.armature'));
      const { pins: _pins, plant: _plant, ...unpinned } = a.state();
      await open(unpinned);
      const first = { pins: Object.keys(a.state().pins).sort().join(','), plant: a.state().plant };
      const toe = arm.effectorWorld('foot.L', new V(), 1).toArray();
      await open({ ...unpinned, pins: { 'foot.L': toe } });
      const mid = a.handlePosition('foot.L');
      const pin = a.state().pins['foot.L'];
      const gap = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      return { first, pins: Object.keys(a.state().pins).join(','), pinOff: gap(pin, mid), toeGap: gap(toe, mid), plant: a.state().plant };
    });
    t.ok(older.first.pins === 'foot.L,foot.R' && older.first.plant === true, `a save with no pins opens with both feet pinned, planting on (${older.first.pins})`);
    t.ok(
      older.pins === 'foot.L' && older.pinOff < 2e-3 && older.toeGap > 2 && older.plant === true,
      `a toe-held foot pin moves ${older.toeGap.toFixed(1)} cm to the middle of the foot (${older.pinOff.toExponential(1)} cm off it), planting on`,
    );

    // The four mannequins: fetched, read as rigged models, posable.
    const ids = ['mannequin-male-realistic', 'mannequin-female-realistic', 'mannequin-male-stylized', 'mannequin-female-stylized'];
    for (const id of ids) {
      const r = await page.evaluate(async (fid) => {
        const a = window.__armature;
        await a.figure(fid);
        const arm = a.armature;
        const geo = arm.mesh.geometry;
        const before = a.handlePosition('hand.L');
        a.reach('hand.L', before[0] + 0.3 * arm.scale, before[1] + 0.5 * arm.scale, before[2] + 0.3 * arm.scale);
        const after = a.handlePosition('hand.L');
        const top = a.handlePosition('head');
        const sole = a.handlePosition('foot.R');
        return {
          id: arm.rig.id,
          bones: arm.rig.bones.length,
          chains: arm.rig.ik.length,
          verts: geo.getAttribute('position').count,
          skinned: !!geo.getAttribute('skinIndex'),
          height: top[1] - sole[1],
          moved: Math.hypot(after[0] - before[0], after[1] - before[1], after[2] - before[2]),
          preset: a.state().preset,
          option: document.querySelector(`.panel--armature select option[value="${fid}"]`)?.textContent ?? '',
        };
      }, id);
      t.eq(r.id, id, `${id}: is the figure`);
      t.eq(r.bones, 19, `${id}: nineteen bones`);
      t.eq(r.chains, 4, `${id}: four reach chains (the head looks instead)`);
      t.ok(r.skinned && r.verts > 10000, `${id}: a skinned mesh of ${r.verts} vertices`);
      t.ok(r.height > 120 && r.height < 200, `${id}: head handle ${r.height.toFixed(1)} cm above the foot`);
      t.ok(r.moved > 10, `${id}: the left hand reaches (${r.moved.toFixed(1)} cm)`);
      t.eq(r.preset, id, `${id}: the state names it`);
      t.eq(r.option, id.replace(/^mannequin-/, '').replace(/^./, (c) => c.toUpperCase()).replace('-', ', '), `${id}: listed in the Figure select as "${r.option}"`);
      // The right-hand lumps are the left ones mirrored in the bundle, a
      // negative scale that turns their faces inward unless the builder
      // reverses them.
      const parts = await boneParts(page);
      mirrored(t, parts.volume['upperarm.L'], parts.volume['upperarm.R'], `${id}: the upper arms`);
      mirrored(t, parts.volume['hand.L'], parts.volume['hand.R'], `${id}: the hands`);
      const hip = await rootBall(page);
      t.ok(hip.inside && hip.offMid < 1e-4, `${id}: the root's box is centred in the hips: ${showRoot(hip)}`);

      // The deltoid rides on the upper arm, so it moves when the arm is
      // raised (owner report): the clavicles carry no vertices, and an
      // upper arm with its shoulder cap outweighs the forearm below it.
      for (const s of ['L', 'R']) {
        const [clavicle, upper, fore] = [`clavicle.${s}`, `upperarm.${s}`, `forearm.${s}`].map((n) => parts.verts[n] ?? 0);
        t.ok(clavicle === 0 && upper > fore, `${id}: the ${s} deltoid is on the upper arm (clavicle ${clavicle}, upper arm ${upper}, forearm ${fore} vertices)`);
      }

      // With symmetry on, the clavicles mirror like every other joint.
      const mirror = await clavicleMirror(page);
      for (const [how, m] of Object.entries(mirror)) {
        t.ok(
          m.clavicle < 0.5 && m.arm < 1 && m.off < 0.5 && (how !== 'reach' || m.moved > 10),
          `${id}: symmetry on, ${how === 'sliders' ? 'the left clavicle turned by its sliders' : how === 'gizmo' ? 'the right clavicle turned by its gizmo' : `the left hand dragged ${m.moved?.toFixed(1)} cm`}: the right clavicle ${m.clavicle.toFixed(2)}° off the left's mirror image, the arm ${m.arm.toFixed(2)}°, the shoulder, elbow and hand ${m.off.toFixed(2)} cm (clavicles L ${m.euler[0]}, R ${m.euler[1]})`,
        );
      }

      // The hips sit in the middle of each half of the pelvis (owner
      // report: they were too high): about half the figure's height up,
      // under the spine, and in the middle third of the pelvis's own
      // height, where the tip of the thigh lump had them near its top.
      const height = parts.top - parts.floor;
      const [pelvisLow, pelvisHigh] = parts.span.pelvis;
      for (const s of ['L', 'R']) {
        const hip = parts.restY[`thigh.${s}`];
        const up = (hip - parts.floor) / height;
        const inPelvis = (hip - pelvisLow) / (pelvisHigh - pelvisLow);
        t.ok(up > 0.5 && up < 0.57 && hip < parts.restY.spine, `${id}: hip ${s} ${(100 * up).toFixed(1)}% of the height up, under the spine`);
        t.ok(Math.abs(inPelvis - 0.5) < 1 / 6, `${id}: hip ${s} in the middle third of the pelvis (${(100 * inPelvis).toFixed(0)}% of its height)`);
      }

      // And they open wide and cross a little, on the figure a new
      // armature starts on and on a stylized one; the shoulders lift
      // further than they drop.
      if (id === ids[0] || id === ids[3]) {
        const { out, reach, across, lift, drop } = await hipsAndShoulders(page);
        const deg = (v) => `${Math.abs(v).toFixed(0)}°`;
        const wide = out.limits[out.side < 0 ? 0 : 1];
        const narrow = across.limits.reduce((p, q) => (Math.abs(p) < Math.abs(q) ? p : q));
        t.ok(
          out.miss <= 3 && out.other < 2e-3,
          `${id}: swung 44 cm out to the side the left foot gets there (${out.miss.toFixed(2)} cm off), the hip open ${deg(out.side)} of its ${deg(wide)}, the right foot where it stood`,
        );
        t.ok(
          reach.miss <= 3 && reach.other < 2e-3,
          `${id}: swung 44 cm across the left foot gets there too (${reach.miss.toFixed(2)} cm off), the hip crossed ${deg(reach.side)}, the right foot where it stood`,
        );
        t.ok(
          across.miss >= 6 && Math.abs(across.side - narrow) < 0.5 && across.other < 2e-3,
          `${id}: swung four fifths of the leg across it stops ${across.miss.toFixed(1)} cm short, the hip at the end of its ${deg(narrow)} across (${deg(across.side)}), the right foot where it stood`,
        );
        t.ok(lift > drop + 5, `${id}: the left shoulder lifts ${lift.toFixed(0)}° and drops ${drop.toFixed(0)}°`);

        // Past the hip's reach the foot settles on the nearest pose the
        // limits allow, and stays there.
        const past = await pastReach(page);
        t.ok(
          past.miss <= 1.3 * past.grid,
          `${id}: a foot pinned past its reach, the hip turned by hand and the pelvis dragged across, ends ${past.miss.toFixed(1)} cm off its pin, the nearest a coarse grid over the leg's joint angles gets being ${past.grid.toFixed(1)}`,
        );
        t.ok(
          past.moved <= 1,
          `${id}: solved again, the same pin turns no joint more than a degree (at most ${past.moved.toFixed(3)}°${past.movedBone ? `, the ${past.movedBone}` : ''}; the foot then ${past.again.toFixed(1)} cm off)`,
        );
      }

      // Knees fold forward and elbows back, on every figure: the stylized
      // male's knees used to fold backwards, the app having guessed their
      // direction from knees that rested a fraction of a degree past
      // straight. Clear of the line by a tenth of the limb, not just on
      // the right side of it: the aim swings an elbow that folds the wrong
      // way round until it sits a hair behind its line all the same, where
      // one that folds the right way ends a fifth of the arm behind.
      const folds = await limbFolds(page);
      for (const s of ['L', 'R']) {
        const knee = folds[`knee.${s}`];
        const elbow = folds[`elbow.${s}`];
        const pct = (v, of) => `${((100 * v) / of).toFixed(0)}%`;
        t.ok(
          knee.ahead > 0.1 * knee.limb && knee.miss < 0.01 * knee.limb,
          `${id}: knee ${s} folds forward (${knee.ahead.toFixed(1)} cm, ${pct(knee.ahead, knee.limb)} of the leg, in front of the hip-to-ankle line; the foot ${knee.miss.toFixed(4)} off its mark)`,
        );
        t.ok(
          elbow.ahead < -0.1 * elbow.limb && elbow.miss < 0.01 * elbow.limb,
          `${id}: elbow ${s} folds back (${(-elbow.ahead).toFixed(1)} cm, ${pct(-elbow.ahead, elbow.limb)} of the arm, behind the shoulder-to-wrist line; the hand ${elbow.miss.toFixed(4)} off its mark)`,
        );
      }

      // The head looks through the neck and a little of the back, and the feet reach from their
      // middle, as rig.ts declares and the file carries.
      const ik = await page.evaluate(() => window.__armature.armature.rig.ik.map((c) => ({ id: c.id, links: c.links.join(','), at: c.effectorAt })));
      const chain = (cid) => ik.find((c) => c.id === cid) ?? {};
      const lookBones = await page.evaluate(() => window.__armature.armature.lookShares().map((l) => l.bone).join(','));
      t.ok(!ik.some((c) => c.id === 'head') && lookBones === 'spine,chest,neck,head', `${id}: the head has no reach chain; its look turns ${lookBones}`);
      t.ok(chain('foot.L').at === 0.5 && chain('foot.R').at === 0.5, `${id}: the feet reach from mid-foot (effectorAt ${chain('foot.L').at}, ${chain('foot.R').at})`);

      // The neck turns just above where the back of the neck leaves the
      // chest (owner report: the realistic male's turned from inside the
      // chest, and its joint is raised 1.5 cm on load, figures.ts). In the
      // rest geometry, down the middle: the line where the neck lump's back
      // surface comes out of the chest lump's top.
      const neck = await page.evaluate(() => {
        const arm = window.__armature.armature;
        const g = arm.mesh.geometry;
        const pos = g.getAttribute('position');
        const si = g.getAttribute('skinIndex');
        const sw = g.getAttribute('skinWeight');
        const idx = g.getIndex();
        const names = arm.skeleton.bones.map((b) => b.name.replace(/:part$/, ''));
        const owner = (i) => {
          let best = -1;
          let bw = 0;
          for (const a of ['X', 'Y', 'Z', 'W']) {
            const w = sw[`get${a}`](i);
            if (w > bw) {
              bw = w;
              best = si[`get${a}`](i);
            }
          }
          return names[best];
        };
        const tris = (name) => {
          const out = [];
          for (let k = 0; k < idx.count; k += 3) {
            const v = [idx.getX(k), idx.getX(k + 1), idx.getX(k + 2)];
            if (v.every((i) => owner(i) === name)) out.push(v.map((i) => [pos.getX(i), pos.getY(i), pos.getZ(i)]));
          }
          return out;
        };
        const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
        const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        // The nearest hit along a ray (Moller-Trumbore), or null.
        const cast = (list, o, d) => {
          let best = null;
          for (const [a, b, c] of list) {
            const e1 = sub(b, a);
            const e2 = sub(c, a);
            const p = cross(d, e2);
            const det = dot(e1, p);
            if (Math.abs(det) < 1e-12) continue;
            const tv = sub(o, a);
            const u = dot(tv, p) / det;
            if (u < 0 || u > 1) continue;
            const q = cross(tv, e1);
            const v = dot(d, q) / det;
            if (v < 0 || u + v > 1) continue;
            const t = dot(e2, q) / det;
            if (t > 0 && (best === null || t < best)) best = t;
          }
          return best;
        };
        const chest = tris('chest');
        const neckLump = tris('neck');
        const def = arm.def('neck');
        // The rig is in metres and the geometry in scene units: S apart.
        const S = arm.scale;
        const chestTop = (z) => {
          const t = cast(chest, [0, 3 * S, z], [0, -1, 0]);
          return t === null ? null : 3 * S - t;
        };
        let backExit = null;
        for (let y = (def.head[1] - 0.08) * S; y < (def.head[1] + 0.1) * S && backExit === null; y += 0.0005 * S) {
          const t = cast(neckLump, [0, y, -S], [0, 0, 1]);
          if (t === null) continue;
          const top = chestTop(t - S);
          if (top === null || top < y) backExit = y / S;
        }
        return { pivot: def.head, tail: def.tail, chestTail: arm.def('chest').tail, backExit };
      });
      const above = neck.backExit === null ? NaN : neck.pivot[1] - neck.backExit;
      t.ok(
        above > 0.005 && above < 0.016,
        `${id}: the neck turns ${(above * 100).toFixed(1)} cm above where the back of the neck leaves the chest (at ${neck.pivot[1].toFixed(4)} m, the line at ${neck.backExit?.toFixed(4)})`,
      );
      if (id === 'mannequin-male-realistic') {
        // Raised from the file's 1.4217 m, up the neck's own line: the
        // chest's frame and the head's joint as they were.
        t.ok(
          Math.abs(neck.pivot[1] - 1.4367) < 5e-4 && Math.abs(neck.chestTail[1] - 1.4217) < 5e-4 && Math.abs(neck.tail[1] - 1.5235) < 5e-4,
          `${id}: its neck joint is raised 1.5 cm, to ${neck.pivot[1].toFixed(4)} m, the chest still ending at ${neck.chestTail[1].toFixed(4)} and the head turning at ${neck.tail[1].toFixed(4)}`,
        );
      }

      // A wider chest carries the shoulders out with it (owner report: they
      // stayed inside it). At 130% size each shoulder joint's place on the
      // chest, in the chest's own frame, is 1.3 times as far out across it
      // and no higher or lower, both sides; so is the chest's surface beside
      // it, and the joint keeps its place under that surface.
      const chestScale = await page.evaluate(() => {
        const arm = window.__armature.armature;
        const chest = arm.bones.get('chest');
        const part = arm.skeleton.bones.indexOf(arm.partBones.get('chest'));
        const local = (name) => {
          const w = arm.jointWorld(name);
          chest.updateWorldMatrix(true, false);
          return chest.worldToLocal(w).toArray();
        };
        const surface = (y, sign) => {
          arm.mesh.updateMatrixWorld(true);
          const g = arm.mesh.geometry;
          const si = g.getAttribute('skinIndex');
          const sw = g.getAttribute('skinWeight');
          const v = chest.position.clone();
          let out = 0;
          for (let i = 0; i < si.count; i++) {
            if (si.getX(i) !== part || sw.getX(i) < 0.5) continue;
            arm.mesh.getVertexPosition(i, v);
            chest.worldToLocal(arm.mesh.localToWorld(v));
            if (Math.abs(v.y - y) < 0.03 * arm.scale) out = Math.max(out, sign * v.x);
          }
          return out;
        };
        const read = () => {
          const L = local('upperarm.L');
          const R = local('upperarm.R');
          return { L, R, neck: local('neck'), surfL: surface(L[1], 1), surfR: surface(R[1], -1) };
        };
        const symmetry = arm.symmetry;
        arm.symmetry = false;
        const before = read();
        arm.setProportions('chest', { size: 1.3 });
        const after = read();
        arm.setProportions('chest', { size: 1 });
        const back = read();
        arm.symmetry = symmetry;
        return { before, after, back };
      });
      {
        const { before: b, after: a, back } = chestScale;
        const off = (side) =>
          Math.max(Math.abs(a[side][0] - 1.3 * b[side][0]), Math.abs(a[side][1] - b[side][1]), Math.abs(a[side][2] - 1.3 * b[side][2]));
        const fmt = (v) => `(${v.map((x) => x.toFixed(3)).join(', ')})`;
        t.ok(
          off('L') < 1e-2 && off('R') < 1e-2,
          `${id}: chest size 130% moves the shoulders out with it: left ${fmt(b.L)} to ${fmt(a.L)}, right ${fmt(b.R)} to ${fmt(a.R)} on the chest`,
        );
        t.ok(
          Math.abs(a.surfL - 1.3 * b.surfL) < 1e-2 && Math.abs(a.surfR - 1.3 * b.surfR) < 1e-2 &&
            Math.abs(a.surfL - a.L[0] - 1.3 * (b.surfL - b.L[0])) < 1e-2 && Math.abs(a.surfR + a.R[0] - 1.3 * (b.surfR + b.R[0])) < 1e-2,
          `${id}: and they keep their place under its surface (${(b.surfL - b.L[0]).toFixed(2)} cm in at 100%, ${(a.surfL - a.L[0]).toFixed(2)} at 130%; the surface ${b.surfL.toFixed(1)} to ${a.surfL.toFixed(1)} cm out)`,
        );
        t.ok(
          Math.abs(a.neck[0] - b.neck[0]) < 1e-2 && Math.abs(a.neck[1] - b.neck[1]) < 1e-2 && off('L') < 1e-2 && Math.max(...[...back.L, ...back.R].map((v, i) => Math.abs(v - [...b.L, ...b.R][i]))) < 1e-4,
          `${id}: the neck stays on the chest's middle line, and at 100% again the shoulders are back where they were`,
        );
      }
    }

    // The autosave brings a mannequin back on reload, fetched again, turned
    // as it was: restore once put the root back to rest after setting it.
    const turnedTo = await page.evaluate(async () => {
      const a = window.__armature.armature;
      const turn = a.root.quaternion.clone().set(0.0593, 0.1492, 0.009, 0.987).normalize();
      a.root.quaternion.premultiply(turn);
      // Waited for: the write is a promise, and a reload that got there first brought the record before it back.
      await window.__armature.save();
      return a.root.quaternion.toArray();
    });
    await openArmature(page, base);
    t.eq(await page.evaluate(() => window.__armature.armature.rig.id), ids[3], 'the mannequin survives a reload');
    const turnedBack = await page.evaluate(() => window.__armature.armature.root.quaternion.toArray());
    t.ok(
      Math.abs(turnedTo.reduce((d, x, i) => d + x * turnedBack[i], 0)) > 1 - 1e-9,
      `and keeps its turn: (${turnedTo.map((x) => x.toFixed(4)).join(', ')}) saved, (${turnedBack.map((x) => x.toFixed(4)).join(', ')}) back`,
    );
    await page.evaluate(() => window.__armature.figure('placeholder-male'));
    t.eq(await page.evaluate(() => window.__armature.armature.rig.id), 'placeholder-male', 'and the blocks come back on request');
    const blockHips = await rootBall(page);
    t.ok(blockHips.inside && blockHips.offMid < 1e-4, `the blocks' root box is centred in their pelvis: ${showRoot(blockHips)}`);

    // The gallery card shows the figure (owner report: no thumbnail). The
    // picture taken on the way out rides in the autosave record; the
    // .armature file leaves it out, as it does a loaded model.
    const packed = await page.evaluate(async () => {
      await window.__armature.snapshot();
      return window.__armature.pack();
    });
    t.ok(!/"thumb"/.test(packed) && /"bozzetto-armature"/.test(packed), 'the .armature file carries no picture');
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.card--armature', { timeout: 30_000 });
    const card = await page.evaluate(async () => {
      const img = document.querySelector('.card--armature .card__img');
      const blur = document.querySelector('.card--armature .card__img-blur');
      if (!img) return null;
      await img.decode().catch(() => {});
      const blob = await (await fetch(img.src)).blob();
      // A picture of something, not an empty frame: its pixels vary.
      const c = document.createElement('canvas');
      c.width = c.height = 32;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, 32, 32);
      const px = ctx.getImageData(0, 0, 32, 32).data;
      let lo = 255;
      let hi = 0;
      for (let i = 0; i < px.length; i += 4) {
        const l = (px[i] + px[i + 1] + px[i + 2]) / 3;
        lo = Math.min(lo, l);
        hi = Math.max(hi, l);
      }
      return { src: img.getAttribute('src'), blur: blur?.getAttribute('src') ?? null, type: blob.type, width: img.naturalWidth, height: img.naturalHeight, spread: hi - lo };
    });
    t.ok(!!card && /^blob:/.test(card.src) && card.blur === card.src, `the armature card shows its picture, sharp and blurred (${card?.src ?? 'none'})`);
    t.ok(!!card && card.type === 'image/jpeg' && card.width === 800 && card.height === 1000 && card.spread > 10, `a JPEG of the figure, the gallery's 4:5 portrait at ${card?.width}x${card?.height}, not an empty frame (spread ${card?.spread?.toFixed(0)})`);

    // Offline with no mannequin kept, a new armature falls back to the
    // blocks, which are code: a fresh browser whose figure fetches fail.
    // Last, with the first page on the gallery: while that page still drew
    // its figure every frame, this boot shared the software renderer with it
    // and took 70 to 130 seconds, against openArmature's 90.
    const offline = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    try {
      const cut = await offline.newPage();
      const errors = [];
      cut.on('pageerror', (e) => errors.push(String(e)));
      await cut.route(/\/assets\/armature\/[^?]*\.glb(\?|$)/, (r) => r.abort());
      await openArmature(cut, base);
      t.eq(await cut.evaluate(() => window.__armature.armature.rig.id), 'placeholder-male', 'offline, a new armature falls back to the blocks');
      t.ok(!errors.length, `and boots without page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    } finally {
      await offline.close();
    }
  },
  // Fingers navigate, the pen and the mouse sculpt (owner call), with the
  // Preferences switch back to fingers that sculpt. Touch and pen input
  // come from the devices() helper: protocol-level touch and pen pointers.
  async fingers(page, base, t) {
    await openForInput(page, base);
    const dev = await devices(page);
    await page.keyboard.press('3'); // Standard clay
    await page.keyboard.press('f');
    await settle(page);
    const home = await camera(page);
    const [cx, cy] = await screenOf(page, 'Sphere');
    const path = line([cx - 90, cy - 20], [cx + 90, cy + 20]);
    const ends = [await probe(page, path[0]), await probe(page, path[path.length - 1])];
    t.ok(ends.every((p) => p.canvas && p.hit), 'the test stroke runs across bare canvas over the sphere');
    const stored = await page.evaluate(() => localStorage.getItem('bozzetto-settings'));
    t.eq(stored, null, 'nothing is stored for the finger choice until it is changed');

    // A finger on the model: the view turns, the clay stays.
    let sum = await meshSum(page);
    let strokes = await strokeCount(page);
    await dev.finger(path);
    await settle(page);
    const turned = await camera(page);
    t.ok(camMoved(home, turned) > 0.1, `a finger drag across the model orbits (the camera moved ${camMoved(home, turned).toFixed(3)} of its distance)`);
    t.eq(await meshSum(page), sum, 'and leaves every vertex where it was');
    t.eq(await strokeCount(page), strokes, 'no stroke began');

    // The pen along the same path, from the same view: a stroke, no orbit.
    await restoreCamera(page, home);
    await dev.penDrag(path);
    await settle(page);
    t.ok((await meshSum(page)) !== sum && (await strokeCount(page)) === strokes + 1, 'the pen along the same path sculpts');
    t.ok(camMoved(home, await camera(page)) < 1e-5, 'and the view stays put');

    // Two fingers still pan and zoom: spread apart, they dolly in.
    await restoreCamera(page, home);
    await dev.pair(line([cx - 30, cy + 60], [cx - 150, cy + 60], 3), line([cx + 30, cy + 60], [cx + 150, cy + 60], 3));
    await settle(page);
    const pinched = await camera(page);
    t.ok(pinched.distance < home.distance * 0.5, `two fingers spread apart zoom in (distance ${home.distance.toFixed(1)} to ${pinched.distance.toFixed(1)})`);

    // A resting hand, where a pen and a finger arrive together (Chrome here,
    // as on a Surface or Android; iPadOS hides the Pencil while a fingertip
    // is down): a finger turning the view when the pen lands gives the pen
    // the stroke and stops turning the view, and its moves after that do
    // nothing until it lifts. A finger that lands during a pen stroke does
    // nothing at all.
    await restoreCamera(page, home);
    sum = await meshSum(page);
    strokes = await strokeCount(page);
    const rest = [cx - 260, cy + 170];
    t.ok((await probe(page, rest)).canvas, 'the resting finger lands on bare canvas');
    await dev.touch('touchStart', [rest]);
    for (let i = 1; i <= 2; i++) await dev.touch('touchMove', [[rest[0] + i * 30, rest[1]]]);
    await dev.pen('mouseMoved', path[0], false);
    await dev.pen('mousePressed', path[0], true);
    const atPen = await camera(page);
    for (let i = 1; i < path.length; i++) {
      await dev.pen('mouseMoved', path[i], true);
      await dev.touch('touchMove', [[rest[0] + 60 + i * 30, rest[1] - i * 10]]);
    }
    await dev.pen('mouseReleased', path[path.length - 1], false);
    await dev.touch('touchEnd', []);
    await settle(page);
    t.ok((await strokeCount(page)) === strokes + 1 && (await meshSum(page)) !== sum, 'a pen landing while a finger orbits takes the stroke');
    t.ok(camMoved(atPen, await camera(page)) < 1e-5, `and from then on the finger cannot turn the view (moved ${camMoved(atPen, await camera(page)).toExponential(1)})`);
    await restoreCamera(page, home);
    strokes = await strokeCount(page);
    await dev.pen('mouseMoved', path[0], false);
    await dev.pen('mousePressed', path[0], true);
    for (let i = 1; i < path.length; i++) {
      await dev.pen('mouseMoved', path[i], true);
      if (i === 1) await dev.touch('touchStart', [rest]);
      if (i > 1) await dev.touch('touchMove', [[rest[0] + (i - 1) * 40, rest[1]]]);
    }
    await dev.pen('mouseReleased', path[path.length - 1], false);
    await dev.touch('touchEnd', []);
    await settle(page);
    t.ok((await strokeCount(page)) === strokes + 1, 'a finger landing mid-stroke neither ends nor restarts it');
    t.ok(camMoved(home, await camera(page)) < 1e-5, 'nor turns the view under the pen');

    // Edit > Preferences: "Fingers sculpt too" brings the old routing back,
    // live; "Fingers: navigate only" takes it away again.
    const sculptToo = await setFingers(page, 'Fingers sculpt too');
    t.eq(sculptToo.checked, 'Fingers sculpt too', 'Preferences offers the choice and takes it');
    t.eq(sculptToo.stored, '{"fingers":"sculpt"}', 'stored in this browser, as the hotkeys are');
    await restoreCamera(page, home);
    sum = await meshSum(page);
    strokes = await strokeCount(page);
    await dev.finger(path);
    await settle(page);
    t.ok((await strokeCount(page)) === strokes + 1 && (await meshSum(page)) !== sum, 'with fingers sculpting, the finger drag sculpts');
    t.ok(camMoved(home, await camera(page)) < 1e-5, 'and does not orbit');
    const navigate = await setFingers(page, 'Fingers: navigate only');
    t.ok(navigate.checked === 'Fingers: navigate only' && navigate.stored === null, `back to navigate only, the stored choice is cleared (${navigate.stored})`);
    await restoreCamera(page, home);
    sum = await meshSum(page);
    await dev.finger(path);
    await settle(page);
    t.ok((await meshSum(page)) === sum && camMoved(home, await camera(page)) > 0.1, 'and the finger orbits again');
  },

  // The Select tool and the gizmo under fingers: a finger drag orbits where
  // the pen draws a marquee or drags a handle, and a finger tap picks as a
  // click does.
  async fingerSelect(page, base, t) {
    await openForInput(page, base);
    const dev = await devices(page);
    await page.evaluate(async () => {
      const { session, input } = window.__sculpt;
      session.addPrimitive('cube').getMatrix()[12] = 55;
      input.hooks.frameAll();
    });
    await settle(page);
    const home = await camera(page);
    await page.keyboard.press('q');
    t.ok(await page.evaluate(() => window.__sculpt.input.isSelecting()), 'q takes up the Select tool');
    const sphere = await screenOf(page, 'Sphere');
    const cube = await screenOf(page, 'Cube');
    const from = [Math.min(sphere[0], cube[0]) - 130, Math.min(sphere[1], cube[1]) - 110];
    const to = [Math.max(sphere[0], cube[0]) + 130, Math.max(sphere[1], cube[1]) + 110];
    const sweep = line(from, to);
    t.ok((await probe(page, from)).canvas && (await probe(page, to)).canvas, 'the marquee sweep runs over bare canvas');
    const marquee = () => page.evaluate(() => !!document.querySelector('.select-marquee'));
    const before = await selected(page);
    t.eq(before, 'Cube', 'the cube, added last, is the selection');

    const fingerMarquee = await dev.finger(sweep, marquee);
    await settle(page);
    t.eq(fingerMarquee, false, 'a finger dragged across both objects draws no marquee');
    t.eq(await selected(page), before, 'and selects nothing new');
    t.ok(camMoved(home, await camera(page)) > 0.1, 'it orbits instead');

    await restoreCamera(page, home);
    const penMarquee = await dev.penDrag(sweep, marquee);
    await settle(page);
    t.eq(penMarquee, true, 'the pen along the same sweep draws the marquee');
    t.eq(await selected(page), 'Cube,Sphere', 'and selects both objects');
    t.ok(camMoved(home, await camera(page)) < 1e-5, 'without moving the view');

    const empty = await emptySpot(page);
    t.ok(!!empty, `there is bare canvas to tap (${empty})`);
    await dev.tap(empty);
    await settle(page);
    t.eq(await selected(page), '', 'a finger tap on nothing clears the selection, as a click does');
    t.ok(camMoved(home, await camera(page)) < 1e-5, 'and a tap does not nudge the view');
    await dev.tap(await screenOf(page, 'Sphere'));
    await settle(page);
    t.eq(await selected(page), 'Sphere', 'a finger tap on the sphere selects it');

    // The gizmo, on the sphere: a finger on its centre handle orbits; the
    // pen on the same handle moves the object.
    await page.keyboard.press('q');
    await page.keyboard.press('t');
    const gizmo = () =>
      page.evaluate(() => {
        const { session, gizmo: g, viewer } = window.__sculpt;
        const m = session.getMesh().getMatrix();
        const [x, y] = session.getCamera().project([m[12], m[13], m[14]]);
        const r = viewer.captureCanvas.getBoundingClientRect();
        const pr = session.getPixelRatio();
        return { active: g.isActive(), at: [r.left + x / pr, r.top + y / pr], origin: [m[12], m[13], m[14]], name: session.activeName() };
      });
    const g0 = await gizmo();
    t.ok(g0.active && g0.name === 'Sphere', `t brings up the gizmo on the sphere (${g0.name})`);
    const handle = line(g0.at, [g0.at[0] + 160, g0.at[1]]);
    await dev.finger(handle);
    await settle(page);
    const g1 = await gizmo();
    t.ok(Math.hypot(...g1.origin.map((v, i) => v - g0.origin[i])) < 1e-4, 'a finger dragged from the gizmo centre leaves the object where it was');
    t.ok(camMoved(home, await camera(page)) > 0.1, 'and orbits');
    await restoreCamera(page, home);
    const g2 = await gizmo();
    await dev.penDrag(line(g2.at, [g2.at[0] + 160, g2.at[1]]));
    await settle(page);
    const g3 = await gizmo();
    t.ok(Math.hypot(...g3.origin.map((v, i) => v - g2.origin[i])) > 2.5, `the pen on the same handle moves the object (by ${Math.hypot(...g3.origin.map((v, i) => v - g2.origin[i])).toFixed(1)} cm)`);
    t.ok(camMoved(home, await camera(page)) < 1e-5, 'without moving the view');
    await dev.tap(await screenOf(page, 'Cube'));
    await settle(page);
    const g4 = await gizmo();
    t.ok(g4.name === 'Cube' && (await selected(page)) === 'Cube', `a finger tap on the cube under the gizmo selects it, gizmo and all (${g4.name})`);
  },

  // The zoom floor (owner report: zoom stuck near the model). Every route -
  // dollyBy, the wheel, a pinch - comes down to 2% of the subject's radius
  // and back out to the same ceiling, the near plane following.
  async zoomFloor(page, base, t) {
    await openForInput(page, base);
    const dev = await devices(page);
    await page.keyboard.press('f');
    await settle(page);
    const fit = await camera(page);
    const info = () =>
      page.evaluate(() => {
        const { viewer, session } = window.__sculpt;
        const b = session.getMesh().computeWorldBound();
        const r = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2;
        const c = viewer.controls.controls;
        const s = viewer.getCameraState();
        const dist = Math.hypot(...s.position.map((p, i) => p - s.target[i]));
        return { r, dist, min: c.minDistance, max: c.maxDistance, near: viewer.camera.near, far: viewer.camera.far };
      });
    const i0 = await info();
    t.near(i0.min / i0.r, 0.02, 1e-6, 'the floor is 2% of the subject radius');
    t.ok(i0.max >= 10 * i0.r - 1e-6, `the ceiling is at least ten radii (${(i0.max / i0.r).toFixed(1)} r)`);
    t.near(i0.near / i0.r, 0.01, 1e-6, 'at the framing distance the near plane is a hundredth of the radius, as it was');

    // dollyBy (the Pencil's ctrl-drag zoom) towards a point on the surface,
    // where a pinch about the last stroke heads: in to the floor a step at
    // a time, the near plane following, the surface still drawn in front.
    await page.evaluate(() => {
      const { viewer, session } = window.__sculpt;
      const b = session.getMesh().computeWorldBound();
      const c = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
      const s = viewer.getCameraState();
      const d = s.position.map((p, i) => p - c[i]);
      const len = Math.hypot(...d);
      viewer.controls.setState(s.position, c.map((v, i) => v + (d[i] / len) * ((b[3] - b[0]) / 2)));
    });
    const pixel = () =>
      page.evaluate(async () => {
        const { viewer } = window.__sculpt;
        const r = viewer.captureCanvas.getBoundingClientRect();
        const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
        return {
          middle: rgb(await viewer.samplePixel(r.left + r.width / 2, r.top + r.height / 2)),
          corner: rgb(await viewer.samplePixel(r.left + 4, r.top + 4)),
        };
      });
    const far = await pixel();
    const steps = [];
    for (let i = 0; i < 40; i++) {
      steps.push((await info()).dist);
      await page.evaluate(() => window.__sculpt.viewer.dolly(0.8));
    }
    const floor = await info();
    t.near(floor.dist / floor.r, 0.02, 1e-4, `dolly in comes down to the floor (${(floor.dist / floor.r).toFixed(4)} r, from ${(steps[0] / floor.r).toFixed(2)} r)`);
    t.ok(floor.near < floor.dist / 10, `with the near plane well inside the distance (near ${floor.near.toExponential(2)}, distance ${floor.dist.toExponential(2)})`);
    const big = steps.filter((d) => d > floor.min * 1.25);
    t.ok(big.slice(1).every((d, i) => Math.abs(d / big[i] - 0.8) < 1e-6), `each step is the same 20% of the distance all the way down (${big.length} steps)`);
    const near = await pixel();
    const gap = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
    t.ok(
      gap(near.middle, far.middle) < gap(near.middle, far.corner),
      `the surface still fills the middle of the frame at the floor (${near.middle} against clay ${far.middle} and background ${far.corner})`,
    );

    // Back out: from the floor every step out works, up to the ceiling.
    for (let i = 0; i < 40; i++) await page.evaluate(() => window.__sculpt.viewer.dolly(1.25));
    const out = await info();
    t.near(out.dist, out.max, out.max * 1e-6, `dolly out goes all the way back to the ceiling (${(out.dist / out.r).toFixed(1)} r)`);

    // The wheel: same floor, a proportional step that never shrinks to
    // nothing, and out again.
    await page.keyboard.press('f');
    await settle(page);
    const [cx, cy] = await screenOf(page, 'Sphere');
    await page.mouse.move(cx, cy);
    for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -2000);
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    const wheelIn = await info();
    t.near(wheelIn.dist / wheelIn.r, 0.02, 1e-4, `the wheel comes down to the same floor (${(wheelIn.dist / wheelIn.r).toFixed(4)} r)`);
    await page.mouse.wheel(0, 100);
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(ok)));
    const notch = await info();
    t.ok(notch.dist / wheelIn.dist > 1.03, `one notch out from the floor moves the camera ${(100 * (notch.dist / wheelIn.dist - 1)).toFixed(1)}% of the distance`);
    for (let i = 0; i < 9; i++) await page.mouse.wheel(0, 2000);
    await page.evaluate(() => new Promise((ok) => requestAnimationFrame(ok)));
    const wheelOut = await info();
    t.near(wheelOut.dist, wheelOut.max, wheelOut.max * 1e-6, 'and the wheel goes back out to the same ceiling');

    // A pinch: spread fingers, a gesture at a time, to the same floor.
    await page.keyboard.press('f');
    await settle(page);
    for (let g = 0; g < 4; g++) {
      await dev.pair(line([cx - 20, cy], [cx - 220, cy], 3), line([cx + 20, cy], [cx + 220, cy], 3));
      await settle(page);
    }
    const pinchIn = await info();
    t.near(pinchIn.dist / pinchIn.r, 0.02, 1e-4, `a pinch comes down to the same floor (${(pinchIn.dist / pinchIn.r).toFixed(4)} r)`);
    t.ok(pinchIn.near < pinchIn.dist / 10, 'with the near plane following it in');
    await dev.pair(line([cx - 220, cy], [cx - 20, cy], 3), line([cx + 220, cy], [cx + 20, cy], 3));
    await settle(page);
    const pinchOut = await info();
    t.ok(pinchOut.dist > pinchIn.dist * 5, `and pinching back out leaves it (${(pinchOut.dist / pinchOut.r).toFixed(3)} r)`);

    // F frames again from wherever the zoom left off.
    await page.keyboard.press('f');
    await settle(page);
    const reframed = await info();
    t.near(reframed.dist, fit.distance, fit.distance * 1e-3, 'F puts the camera back at the framing distance');
    t.ok(reframed.near === i0.near && reframed.min === i0.min, 'with the near plane and the floor where they started');

    // A long lens frames from beyond ten radii: the ceiling makes room, so
    // F frames the subject instead of being clamped short of it.
    await page.evaluate(() => window.__sculpt.viewer.setFocalLength(135));
    await page.keyboard.press('f');
    await settle(page);
    const tele = await page.evaluate(() => {
      const { viewer, session } = window.__sculpt;
      const cam = viewer.camera;
      const b = session.getMesh().computeWorldBound();
      const r = Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]) / 2;
      const fit = (r / Math.sin((cam.fov * Math.PI) / 360) / Math.min(1, cam.aspect)) * 1.15;
      const s = viewer.getCameraState();
      return { r, fit, dist: Math.hypot(...s.position.map((p, i) => p - s.target[i])) };
    });
    await page.evaluate(() => window.__sculpt.viewer.setFocalLength(50));
    t.ok(tele.fit > 10 * tele.r && Math.abs(tele.dist - tele.fit) < tele.fit * 1e-3, `at 135mm F frames from ${(tele.dist / tele.r).toFixed(1)} r, past the old ten-radius ceiling (fit ${(tele.fit / tele.r).toFixed(1)} r)`);

    // A camera restored from close in (a saved look) keeps the subject's
    // limits rather than ones made from that distance: it used to come back
    // unable to zoom out past ten times it.
    await page.evaluate((r) => {
      const { viewer } = window.__sculpt;
      const s = viewer.getCameraState();
      const dir = s.position.map((p, i) => p - s.target[i]);
      const len = Math.hypot(...dir);
      viewer.controls.setState(s.target.map((v, i) => v + (dir[i] / len) * 0.05 * r), s.target);
    }, reframed.r);
    const restored = await info();
    t.near(restored.dist / restored.r, 0.05, 1e-4, 'a camera restored at 0.05 r stays there');
    for (let i = 0; i < 40; i++) await page.evaluate(() => window.__sculpt.viewer.dolly(1.25));
    const restoredOut = await info();
    t.near(restoredOut.dist, restoredOut.max, restoredOut.max * 1e-6, `and zooms out to the subject's ceiling (${(restoredOut.dist / restoredOut.r).toFixed(1)} r)`);
  },

  // Move starts on the model only (owner call): a press just outside the
  // outline, where it used to grab the silhouette, now does what a press off
  // the model does with any brush.
  async moveOnModel(page, base, t) {
    await openForInput(page, base);
    const dev = await devices(page);
    await page.keyboard.press('2'); // Move
    await page.keyboard.press('f');
    await settle(page);
    const home = await camera(page);
    const geo = await page.evaluate(() => {
      const { session, viewer, input } = window.__sculpt;
      const b = session.getMesh().computeWorldBound();
      const c = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
      const radius = (b[3] - b[0]) / 2;
      // The silhouette's edge, to the right of the middle on screen.
      const right = [viewer.camera.matrixWorld.elements[0], viewer.camera.matrixWorld.elements[1], viewer.camera.matrixWorld.elements[2]];
      const edge = c.map((v, i) => v + right[i] * radius);
      const pr = session.getPixelRatio();
      const r = viewer.captureCanvas.getBoundingClientRect();
      const toPage = (p) => {
        const [x, y] = session.getCamera().project(p);
        return [r.left + x / pr, r.top + y / pr];
      };
      return { mid: toPage(c), edge: toPage(edge), brush: session.getSculptManager().getCurrentTool()._radius, tool: input.currentToolIndex() };
    });
    // A few pixels outside the outline: well within the brush's reach,
    // which is where the old grab began.
    const off = [geo.edge[0] + 14, geo.edge[1]];
    const offProbe = await probe(page, off);
    t.ok(offProbe.canvas && !offProbe.hit, `the press point is bare canvas just outside the sphere (${(off[0] - geo.edge[0]).toFixed(0)} px out, brush ${geo.brush.toFixed(0)} px)`);
    t.ok(geo.brush > 14, 'within the brush radius of the outline, where Move used to grab');

    const sum = await meshSum(page);
    const strokes = await strokeCount(page);
    const undo = await page.evaluate(() => window.__sculpt.session.getStateManager().getCurrentState());
    await dev.penDrag(line(off, [off[0] + 60, off[1] - 20]));
    await settle(page);
    t.eq(await meshSum(page), sum, 'a pen drag with Move from just outside the outline moves no vertex');
    t.eq(await strokeCount(page), strokes, 'and starts no stroke');
    t.ok(await page.evaluate((u) => window.__sculpt.session.getStateManager().getCurrentState() === u, undo), 'nor leaves an undo step');
    t.ok(camMoved(home, await camera(page)) > 0.005, 'it orbits instead, as a pen off the model does with any brush');

    await restoreCamera(page, home);
    await page.mouse.move(off[0], off[1]);
    await page.mouse.down();
    await page.mouse.move(off[0] + 60, off[1] - 20, { steps: 4 });
    await page.mouse.up();
    await settle(page);
    t.ok((await meshSum(page)) === sum && (await strokeCount(page)) === strokes, 'the mouse from there leaves the mesh alone too');
    await restoreCamera(page, home);
    await page.mouse.move(off[0], off[1]);
    await page.mouse.move(off[0] + 2, off[1]);
    const ring = await page.evaluate(() => document.querySelector('.sculpt-cursor')?.dataset.mode ?? null);
    t.eq(ring, 'hidden', 'hovering there shows no brush ring, as for any brush off the model');

    // On the surface Move still grabs.
    await dev.penDrag(line(geo.mid, [geo.mid[0] + 50, geo.mid[1] - 30]));
    await settle(page);
    t.ok((await meshSum(page)) !== sum && (await strokeCount(page)) === strokes + 1, 'a pen drag with Move on the sphere moves it');
  },
  // Nothing from the OS (owner report: Siri dictation, Safari's long press).
  // Safari's own gestures cannot run in this browser, so the suite checks
  // what keeps them out: the touch defaults the app cancels, the context
  // menu, page zoom and image drags it refuses, the styles it sets, and the
  // text field it lets go of when a press lands elsewhere - and that the
  // buttons it moved from click to tap still work every way.
  async osGuards(page, base, t) {
    await openForInput(page, base);
    const dev = await devices(page);
    // A real touch's default, as the window sees it once every listener on
    // the way down has run.
    await page.evaluate(() => {
      window.__touchDefaults = [];
      window.addEventListener('touchstart', (e) => window.__touchDefaults.push(e.defaultPrevented));
    });
    const touchDefault = async (at) => {
      await page.evaluate(() => (window.__touchDefaults.length = 0));
      await dev.tap(at);
      return page.evaluate(() => window.__touchDefaults[0] ?? null);
    };
    const centre = (sel) =>
      page.evaluate((q) => {
        const r = document.querySelector(q).getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      }, sel);
    const empty = await emptySpot(page);
    t.eq(await touchDefault(empty), true, 'a touch on the canvas cannot arm a long press (its touchstart default is cancelled)');
    // A stroke first, so the undo button is live.
    const [cx, cy] = await screenOf(page, 'Sphere');
    await dev.penDrag(line([cx - 40, cy], [cx + 40, cy], 2));
    const canUndo = await page.evaluate(() => window.__sculpt.session.canUndo());
    t.ok(canUndo, 'a pen stroke leaves something to undo');
    const undoBtn = await centre('.sculpt-histbtn:last-child');
    t.eq(await touchDefault(undoBtn), true, 'nor can a touch held on the undo button, which repeats while held');
    t.ok(!(await page.evaluate(() => window.__sculpt.session.canUndo())), 'and the touch still undid the stroke');
    t.eq(await touchDefault(await centre('.sculpt-slider')), true, 'nor one on a brush slider');

    // The toolbar and the panels' edge tabs act on a tap now; a tap, a
    // click and the keyboard each act once.
    const tool = () => page.evaluate(() => window.__sculpt.input.currentToolIndex());
    const moveBtn = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.sculpt-toolbar__btn')].find((x) => x.querySelector('.sculpt-toolbar__key')?.textContent === '2');
      const r = b.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    t.eq(await touchDefault(moveBtn), true, 'a touch on a toolbar button cannot arm a long press either');
    t.eq(await tool(), 9, 'and the tap still picks the brush (Move)');
    const selectBtn = await page.evaluate(() => {
      const b = [...document.querySelectorAll('.sculpt-toolbar__btn')].find((x) => x.querySelector('.sculpt-toolbar__key')?.textContent === 'q');
      const r = b.getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    await page.mouse.click(...selectBtn);
    const selecting = await page.evaluate(() => window.__sculpt.input.isSelecting());
    await page.mouse.click(...selectBtn);
    const after = await page.evaluate(() => window.__sculpt.input.isSelecting());
    t.ok(selecting && !after, 'a mouse click on the Select toggle switches it once, on and then off');
    const focusLeft = await page.evaluate(() => document.activeElement?.className ?? '');
    t.ok(!/sculpt-toolbar/.test(focusLeft), `and leaves no focus on the button for Tab or Space (${focusLeft || 'body'})`);
    await page.evaluate(() => {
      const b = [...document.querySelectorAll('.sculpt-toolbar__btn')].find((x) => x.querySelector('.sculpt-toolbar__key')?.textContent === '3');
      b.focus();
    });
    await page.keyboard.press('Enter');
    t.eq(await tool(), 0, 'Enter on a focused toolbar button still picks its brush (Standard clay)');
    const tab = await centre('.panel--scene .panel__handle');
    const collapsed = () => page.evaluate(() => document.querySelector('.panel--scene').classList.contains('panel--collapsed'));
    const wasCollapsed = await collapsed();
    t.eq(await touchDefault(tab), true, "a touch on a panel's edge tab cannot arm a long press");
    t.eq(await collapsed(), !wasCollapsed, 'and the tap still opens the panel');
    await page.evaluate(() => document.querySelector('.panel--scene .panel__handle').click());
    t.eq(await collapsed(), wasCollapsed, 'a click closes it again');

    // The context menu: nowhere but text fields and links.
    const menu = (sel) =>
      page.evaluate((q) => !document.querySelector(q).dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })), sel);
    t.ok(await menu('#viewport canvas'), 'no context menu on the canvas');
    t.ok(await menu('.sculpt-toolbar__btn'), 'nor on a toolbar button');
    t.ok(await menu('.panel--scene .panel__title'), 'nor on a panel label');
    t.ok(await menu('img'), 'nor on an image');
    t.ok(!(await menu('a[href]')), 'a link keeps its menu');
    t.ok(await page.evaluate(() => !document.dispatchEvent(new Event('gesturestart', { cancelable: true }))), "Safari's page pinch (gesturestart) is cancelled");
    t.ok(
      await page.evaluate(() => !document.querySelector('img').dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true }))),
      'an image cannot be dragged out of the app',
    );
    const styles = await page.evaluate(() => {
      const css = (el) => getComputedStyle(el);
      const img = document.querySelector('img');
      return {
        root: css(document.documentElement).touchAction,
        canvas: css(window.__sculpt.viewer.captureCanvas).touchAction,
        select: css(document.body).userSelect,
        overscroll: css(document.documentElement).overscrollBehaviorY,
        drag: css(img).getPropertyValue('-webkit-user-drag'),
        meta: document.querySelector('meta[name=viewport]').content,
      };
    });
    t.eq(styles.root, 'pan-x pan-y', 'the page pans but never pinch- or double-tap-zooms');
    t.eq(styles.canvas, 'none', 'the canvas takes no browser gesture at all');
    t.eq(styles.select, 'none', 'labels never start a text selection');
    t.eq(styles.overscroll, 'none', 'and the page never rubber-bands');
    t.eq(styles.drag, 'none', 'images are not draggable');
    t.ok(/user-scalable=no/.test(styles.meta), 'the viewport meta still asks for no zoom');

    // A text field left focused keeps the keyboard, and its dictation key,
    // up: a press anywhere else lets go of it, the pen's or a finger's.
    const rename = () =>
      page.evaluate(() => {
        // A closed panel is hidden, and nothing hidden takes the focus: renaming happens in the open panel.
        const scene = document.querySelector('.panel--scene');
        if (scene.classList.contains('panel--collapsed')) scene.querySelector('.panel__handle').click();
        document.querySelector('.panel--scene .outliner__name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        const input = document.querySelector('.panel--scene .outliner__rename');
        return { focused: document.activeElement === input, select: getComputedStyle(input).userSelect };
      });
    const field = await rename();
    t.ok(field.focused && field.select === 'text', 'renaming an object focuses a real text field, which keeps text selection');
    t.ok(!(await menu('.panel--scene .outliner__rename')), 'and its own context menu');
    await dev.penDrag([empty, empty]);
    t.ok(await page.evaluate(() => !document.querySelector('.outliner__rename') && document.activeElement === document.body), 'a pen press on the canvas blurs it (and the rename commits)');
    await rename();
    await dev.tap(empty);
    t.ok(await page.evaluate(() => !document.querySelector('.outliner__rename') && document.activeElement === document.body), 'so does a finger tap');
  },

  // The Negative button (owner request): a tap carves the next stroke and
  // no more, a long press carves every stroke until a tap, and Alt does the
  // opposite of whatever the button says. Judged on the clay itself: which
  // way the vertices a pen stroke moved went along their own normals, in
  // (carved) or out (raised). The clay brush only ever moves vertices from
  // one side of its plane, so the sign is clean.
  //
  // The presses on the button carry the platform's timestamps, as a real
  // finger's do: the button times a press by its events' own clocks, and
  // software GL here can spend most of a second on a frame, which without
  // them would stretch a tap into a long press.
  async carve(page, base, t) {
    await openForInput(page, base);
    const dev = await devices(page);
    await page.keyboard.press('3'); // Standard clay
    await page.keyboard.press('f');
    await settle(page);
    const home = await camera(page);
    const [cx, cy] = await screenOf(page, 'Sphere');
    const path = line([cx - 90, cy - 20], [cx + 90, cy + 20]);
    const ends = [await probe(page, path[0]), await probe(page, path[path.length - 1])];
    t.ok(ends.every((p) => p.canvas && p.hit), 'the test stroke runs across bare canvas over the sphere');
    const ALT = 1;
    const SHIFT = 8;
    const button = await page.evaluate(() => {
      const r = document.querySelector('.bz-edge .sculpt-toolbar__neg').getBoundingClientRect();
      return [r.left + r.width / 2, r.top + r.height / 2];
    });
    // What the shell will do with the next stroke, and what the button shows.
    const state = () =>
      page.evaluate(() => {
        const { input } = window.__sculpt;
        const b = document.querySelector('.bz-edge .sculpt-toolbar__neg');
        const look = b.classList.contains('sculpt-toolbar__btn--active')
          ? 'latched'
          : b.classList.contains('sculpt-toolbar__btn--armed')
            ? 'armed'
            : 'off';
        return { armed: input.getNegativeArmed(), latched: input.getNegativeBase(), look };
      });
    const show = (s) => `${s.look}; armed ${s.armed}, latched ${s.latched}`;
    const isOff = (s) => !s.armed && !s.latched && s.look === 'off';
    const isArmed = (s) => s.armed && !s.latched && s.look === 'armed';
    const isLatched = (s) => s.latched && !s.armed && s.look === 'latched';
    const now = () => Date.now() / 1000;
    const tap = async () => {
      const t0 = now();
      await dev.touch('touchStart', [button], t0);
      await dev.touch('touchEnd', [], t0 + 0.05);
    };
    // A finger held on the button until the latch shows while it is still
    // down, then lifted at least 700 ms after it landed.
    const longPress = async () => {
      const t0 = now();
      await dev.touch('touchStart', [button], t0);
      await page.waitForFunction(() => window.__sculpt.input.getNegativeBase(), null, { timeout: 10_000, polling: 50 });
      const held = await state();
      await dev.touch('touchEnd', [], Math.max(now(), t0 + 0.7));
      return held;
    };
    // One pen stroke along the path: how many vertices it moved, and their
    // mean travel along the normals they had before it (negative = in).
    const stroke = async (modifiers = 0) => {
      const before = await strokeCount(page);
      await page.evaluate(() => {
        const m = window.__sculpt.session.getMesh();
        const n = m.getNbVertices() * 3;
        window.__carveFrom = { v: m.getVertices().slice(0, n), n: m.getNormals().slice(0, n) };
      });
      await dev.penDrag(path, undefined, modifiers);
      await settle(page);
      const r = await page.evaluate(() => {
        const m = window.__sculpt.session.getMesh();
        const v = m.getVertices();
        const { v: v0, n } = window.__carveFrom;
        if (m.getNbVertices() * 3 !== v0.length) return { moved: -1, along: 0 };
        let moved = 0;
        let along = 0;
        for (let i = 0; i < v0.length; i += 3) {
          const dx = v[i] - v0[i];
          const dy = v[i + 1] - v0[i + 1];
          const dz = v[i + 2] - v0[i + 2];
          if (dx * dx + dy * dy + dz * dz < 1e-14) continue;
          moved++;
          along += dx * n[i] + dy * n[i + 1] + dz * n[i + 2];
        }
        return { moved, along: moved ? along / moved : 0 };
      });
      return { ...r, began: (await strokeCount(page)) - before };
    };
    const showStroke = (r) => `${r.moved} vertices moved, ${r.along.toExponential(2)} along the normal`;
    const carved = (r) => r.began === 1 && r.moved > 0 && r.along < 0;
    const raised = (r) => r.began === 1 && r.moved > 0 && r.along > 0;

    let s = await state();
    t.ok(isOff(s), `Negative starts off (${show(s)})`);
    let r = await stroke();
    t.ok(raised(r), `a plain pen stroke raises the clay (${showStroke(r)})`);

    // (1) A tap arms one stroke: that stroke carves, spends the arm, and
    // the next one raises again.
    await tap();
    s = await state();
    t.ok(isArmed(s), `a tap on Negative arms it, with the lighter look (${show(s)})`);
    r = await stroke();
    t.ok(carved(r), `the next pen stroke carves (${showStroke(r)})`);
    s = await state();
    t.ok(isOff(s), `and spends the arm as it ends (${show(s)})`);
    r = await stroke();
    t.ok(raised(r), `so the stroke after it raises (${showStroke(r)})`);

    // (2) A second tap disarms.
    await tap();
    await tap();
    s = await state();
    t.ok(isOff(s), `a tap then a second tap leaves nothing armed (${show(s)})`);
    r = await stroke();
    t.ok(raised(r), `and the next stroke raises (${showStroke(r)})`);

    // The arm waits: no timeout, a pen orbit off the model does not spend
    // it, nor does a stroke that cannot carve (Shift smooths).
    await tap();
    const empty = await emptySpot(page);
    t.ok(!!empty, 'there is bare canvas off the sphere to orbit from');
    const strokes = await strokeCount(page);
    await dev.penDrag(line(empty, [empty[0] + 60, empty[1] + 20], 2));
    await settle(page);
    t.ok(camMoved(home, await camera(page)) > 0.005 && (await strokeCount(page)) === strokes, 'a pen drag off the model orbits, with no stroke');
    s = await state();
    t.ok(isArmed(s), `and leaves the arm set (${show(s)})`);
    await restoreCamera(page, home);
    r = await stroke(SHIFT);
    s = await state();
    t.ok(r.began === 1 && isArmed(s), `a Shift (smooth) stroke leaves it armed too (${show(s)})`);
    r = await stroke();
    s = await state();
    t.ok(carved(r) && isOff(s), `the next clay stroke carves and spends it (${showStroke(r)}; ${show(s)})`);

    // Alt with the arm set inverts the inverted stroke, as it does a
    // latched one, and the stroke still spends the arm.
    await tap();
    r = await stroke(ALT);
    s = await state();
    t.ok(raised(r), `armed, an Alt stroke raises (${showStroke(r)})`);
    t.ok(isOff(s), `and spends the arm (${show(s)})`);

    // (3) A long press latches: every stroke carves until a tap. Nothing
    // is decided at the press itself (read in the event's own task, after
    // the button's handler).
    await page.evaluate(() =>
      window.addEventListener(
        'pointerdown',
        () => {
          const { input } = window.__sculpt;
          window.__atDown = { armed: input.getNegativeArmed(), latched: input.getNegativeBase() };
        },
        { once: true },
      ),
    );
    const held = await longPress();
    const atDown = await page.evaluate(() => window.__atDown);
    s = await state();
    t.ok(!!atDown && !atDown.armed && !atDown.latched, `a press decides nothing as it lands (${JSON.stringify(atDown)})`);
    t.ok(isLatched(held), `held, it latches while still down, with the filled look (${show(held)})`);
    t.ok(isLatched(s), `and the lift, 700 ms after the press, changes nothing (${show(s)})`);
    r = await stroke();
    const second = await stroke();
    t.ok(carved(r) && carved(second), `latched, two strokes in a row both carve (${showStroke(r)}; ${showStroke(second)})`);
    s = await state();
    t.ok(isLatched(s), `and it is still latched after them (${show(s)})`);

    // (4) Alt with the latch inverts as before.
    r = await stroke(ALT);
    t.ok(raised(r), `latched, an Alt stroke raises (${showStroke(r)})`);
    s = await state();
    t.ok(isLatched(s), `and leaves the latch on (${show(s)})`);
    await tap();
    s = await state();
    t.ok(isOff(s), `a tap lets go of the latch (${show(s)})`);
    r = await stroke();
    t.ok(raised(r), `and strokes raise again (${showStroke(r)})`);

    // A long press over an arm latches and drops the arm, which would
    // otherwise turn the first latched stroke back over.
    await tap();
    s = await longPress();
    t.ok(isLatched(s), `a long press while armed latches, arm dropped (${show(s)})`);
    await tap();
    t.ok(isOff(await state()), 'and a tap clears it');

    // A busy page: the lift, stamped 50 ms after its press as the platform
    // stamps it, only gets through after the timer has shown the latch.
    // It is still a tap.
    let t0 = now();
    await dev.touch('touchStart', [button], t0);
    await page.waitForFunction(() => window.__sculpt.input.getNegativeBase(), null, { timeout: 10_000, polling: 50 });
    await dev.touch('touchEnd', [], t0 + 0.05);
    s = await state();
    t.ok(isArmed(s), `a tap whose lift reaches a busy page after the timer ran is still a tap (${show(s)})`);
    await tap();

    // The press itself: the mouse, the keyboard, a slid-off finger, a
    // cancelled touch and a lost window.
    const click = async (ms) => {
      const t1 = now();
      await dev.mouse('mousePressed', button, t1);
      if (ms > 100) await page.waitForFunction(() => window.__sculpt.input.getNegativeBase(), null, { timeout: 10_000, polling: 50 });
      await dev.mouse('mouseReleased', button, Math.max(now(), t1 + ms / 1000));
    };
    await click(50);
    s = await state();
    t.ok(isArmed(s), `a mouse click arms it once, its click event not counted again (${show(s)})`);
    await click(50);
    t.ok(isOff(await state()), 'a second click disarms it');
    await click(700);
    s = await state();
    t.ok(isLatched(s), `a mouse held 700 ms latches, and the click after the lift does not undo it (${show(s)})`);
    const focusLeft = await page.evaluate(() => document.activeElement?.className ?? '');
    t.ok(!/sculpt-toolbar/.test(focusLeft), `the press leaves no focus on the button (${focusLeft || 'body'})`);
    await click(50);
    t.ok(isOff(await state()), 'a mouse click lets go of the latch');
    await page.evaluate(() => document.querySelector('.bz-edge .sculpt-toolbar__neg').focus());
    await page.keyboard.press('Enter');
    s = await state();
    t.ok(isArmed(s), `Enter on the focused button arms it, as a tap does (${show(s)})`);
    await page.keyboard.press('Enter');
    t.ok(isOff(await state()), 'and Enter again disarms it');
    await page.evaluate(() => document.activeElement?.blur());
    t0 = now();
    await dev.touch('touchStart', [button], t0);
    await dev.touch('touchMove', [[button[0] + 120, button[1] - 90]], t0 + 0.04);
    await dev.touch('touchEnd', [], t0 + 0.08);
    s = await state();
    t.ok(isOff(s), `a finger slid off the button before lifting changes nothing, as on any toolbar button (${show(s)})`);
    t0 = now();
    await dev.touch('touchStart', [button], t0);
    await dev.touch('touchCancel', [], t0 + 0.05);
    s = await state();
    t.ok(isArmed(s), `a touch cancelled before the long press counts as the tap (${show(s)})`);
    await tap();
    await page.evaluate(() => window.addEventListener('pointerdown', () => window.dispatchEvent(new Event('blur')), { once: true }));
    t0 = now();
    await dev.touch('touchStart', [button], t0);
    await page.waitForTimeout(800);
    const blurred = await state();
    await dev.touch('touchEnd', [], Math.max(now(), t0 + 0.8));
    s = await state();
    t.ok(isOff(blurred) && isOff(s), `a press the window loses focus during is neither a long press nor a tap (${show(blurred)}, then ${show(s)})`);
    t.ok(
      await page.evaluate(
        () => !document.querySelector('.bz-edge .sculpt-toolbar__neg').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
      ),
      'and the button still refuses the context menu',
    );

    // The hotkey guide says the button too.
    const guide = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.help-guide .help-row')].find((x) => /^Negative/.test(x.lastElementChild?.textContent ?? ''));
      return row ? row.textContent : null;
    });
    t.ok(!!guide && /Alt \+ drag/.test(guide) && /button/.test(guide), `the hotkey guide's Negative row names Alt and the button (${guide})`);
  },

  async outliner(page, base, t) {
    await openSculpt(page, base);
    // Three objects, the torus active as the last one added, and the Scene
    // panel open, where the rows are.
    await page.evaluate(() => {
      const { session, scenePanel } = window.__sculpt;
      session.addPrimitive('cube');
      session.addPrimitive('torus');
      scenePanel.setCollapsed(false);
    });
    // The rows top to bottom, the active object and the selection, and the
    // row the panel marks active.
    const scene = () =>
      page.evaluate(() => {
        const { session } = window.__sculpt;
        const panel = document.querySelector('.panel--scene');
        return {
          rows: [...panel.querySelectorAll('.outliner__row')].filter((r) => !r.closest('[hidden]')).map((r) => r.querySelector('.outliner__name')?.textContent ?? '(renaming)').join(','),
          active: session.activeName(),
          selected: session.getSelectedMeshes().map((m) => session.getMeshName(m)).sort().join(','),
          row: panel.querySelector('.outliner__row--active .outliner__name')?.textContent ?? null,
        };
      });
    const show = (s) => `${s.active}; selected ${s.selected || 'none'}; row ${s.row}`;
    // A key with focus nowhere in particular, where a press on the canvas
    // leaves it, and what is active after it.
    const press = async (key) => {
      await page.keyboard.press(key);
      return (await scene()).active;
    };
    const start = await scene();
    t.eq(start.rows, 'Sphere,Cube,Torus', 'the Scene list shows the three objects in scene order');
    await page.evaluate(() => document.activeElement?.blur?.());

    // Plain steps, round the ends both ways.
    const down = [];
    for (let i = 0; i < 3; i++) down.push(await press('ArrowDown'));
    t.eq(down.join(' '), 'Sphere Cube Torus', 'ArrowDown steps down the rows from the torus, round from the last to the first');
    const up = [];
    for (let i = 0; i < 3; i++) up.push(await press('ArrowUp'));
    t.eq(up.join(' '), 'Cube Sphere Torus', 'ArrowUp steps up them, round from the first to the last');
    let s = await scene();
    t.ok(s.selected === 'Torus' && s.row === 'Torus', `a step selects that object alone, and the panel marks its row (${show(s)})`);

    // Shift extends, the way a Shift+click on the row does.
    await page.keyboard.press('Shift+ArrowUp');
    const extended = await scene();
    t.ok(extended.active === 'Cube' && extended.selected === 'Cube,Torus', `Shift+ArrowUp extends the selection to the cube (${show(extended)})`);
    await page.keyboard.press('Shift+ArrowUp');
    s = await scene();
    t.ok(s.active === 'Sphere' && s.selected === 'Cube,Sphere,Torus', `and again to the sphere (${show(s)})`);
    const clicked = await page.evaluate(() => {
      const { session } = window.__sculpt;
      const row = (n) => [...document.querySelectorAll('.panel--scene .outliner__row')].find((r) => r.querySelector('.outliner__name')?.textContent === n);
      row('Torus').dispatchEvent(new MouseEvent('click', { bubbles: true }));
      row('Cube').dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }));
      return { active: session.activeName(), selected: session.getSelectedMeshes().map((m) => session.getMeshName(m)).sort().join(',') };
    });
    t.ok(clicked.active === extended.active && clicked.selected === extended.selected, `a click on the torus, then Shift+click on the cube, gives the same (${clicked.active}; ${clicked.selected})`);
    t.eq(await press('ArrowUp'), 'Sphere', 'a plain step from there goes on to the sphere');
    s = await scene();
    t.eq(s.selected, 'Sphere', 'and selects it alone again');
    await page.keyboard.press('Shift+ArrowUp');
    s = await scene();
    t.ok(s.active === 'Torus' && s.selected === 'Cube,Sphere,Torus', `a Shift step round the top is a Shift+click on the last row: the whole list (${show(s)})`);
    await press('ArrowDown');

    // The Select tool follows as it does a click: its highlights are the
    // selection, one object after a plain step and two after a Shift one.
    const lit = () => page.evaluate(() => {
      const { viewer } = window.__sculpt;
      return { count: viewer.sculptOutlines.size, active: viewer.sculptOutlines.has(viewer.display) };
    });
    await page.keyboard.press('q');
    t.eq(await press('ArrowDown'), 'Cube', 'in the Select tool, ArrowDown still steps');
    const one = await lit();
    await page.keyboard.press('Shift+ArrowDown');
    const two = await lit();
    const selecting = await page.evaluate(() => window.__sculpt.input.isSelecting());
    t.ok(selecting && one.count === 1 && one.active && two.count === 2 && two.active, `and the highlights follow: ${one.count} then ${two.count}, the active object's among them`);
    await page.keyboard.press('q');

    // Hidden and locked objects are rows like any other. With the gizmo up
    // a step moves it to the new object, or lets go of it for one it may
    // not move, as a click on the row does.
    await page.evaluate(() => {
      const row = (n) => [...document.querySelectorAll('.panel--scene .outliner__row')].find((r) => r.querySelector('.outliner__name')?.textContent === n);
      row('Sphere').querySelectorAll('.outliner__icon')[0].click(); // the eye
      row('Cube').querySelectorAll('.outliner__icon')[1].click(); // the padlock
    });
    await page.keyboard.press('w');
    const walk = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('ArrowDown');
      walk.push(
        await page.evaluate(() => {
          const { session, gizmo } = window.__sculpt;
          return `${session.activeName()}:${gizmo.isActive() ? (gizmo.mesh ? session.getMeshName(gizmo.mesh) : 'let go') : 'gizmo gone'}`;
        }),
      );
    }
    t.eq(walk.join(' '), 'Sphere:let go Cube:let go Torus:Torus', 'under the gizmo, steps land on the hidden sphere and the locked cube, and the gizmo takes the torus');
    await page.keyboard.press('t');

    // The hotkey guide lists the four keys.
    const guide = await page.evaluate(() =>
      [...document.querySelectorAll('.help-guide .help-row')]
        .filter((r) => /Scene list|Extend the selection/.test(r.textContent))
        .map((r) => [...r.querySelectorAll('kbd')].map((k) => k.textContent).join('+'))
        .join(' '),
    );
    t.eq(guide, '↑ ↓ Shift+↑ Shift+↓', 'the hotkey guide lists the keys');

    // A name being edited keeps the keys: nothing steps, and the field
    // stays open.
    const before = await scene();
    const editing = await page.evaluate(() => {
      document.querySelector('.panel--scene .outliner__row--active .outliner__name').dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      return document.activeElement?.className;
    });
    t.eq(editing, 'outliner__rename', 'a double-click on the active row opens its name for editing');
    for (const key of ['ArrowDown', 'ArrowUp', 'Shift+ArrowDown']) await page.keyboard.press(key);
    const during = await scene();
    const field = await page.evaluate(() => ({ cls: document.activeElement?.className, value: document.activeElement?.value }));
    t.ok(
      during.active === before.active && during.selected === before.selected && field.cls === 'outliner__rename' && field.value === before.active,
      `the arrows while renaming change nothing, and the field stays (${show(during)}; "${field.value}")`,
    );
    await page.keyboard.press('Escape');
    t.eq((await scene()).rows, 'Sphere,Cube,Torus', 'Escape leaves the name as it was');

    // An open menu keeps its own arrows: the Edit menu walks its items.
    const menu = await page.evaluate(() => {
      window.__sculpt.editMenu.open();
      return document.activeElement?.querySelector('.file-menu__label')?.textContent;
    });
    await page.keyboard.press('ArrowDown');
    const item = await page.evaluate(() => document.activeElement?.querySelector('.file-menu__label')?.textContent);
    t.ok(menu === 'Undo' && item === 'Redo' && (await scene()).active === before.active, `in the open Edit menu ArrowDown moves from ${menu} to ${item}, and the active object stays`);
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.activeElement?.blur?.());

    // In view: a short window, so the panel's body scrolls; scrolled to its
    // foot, the rows are out of sight, and a step brings the active one in.
    // 480 tall: shorter, and the panel's body (what the edge column leaves it) is less than one row high.
    await page.setViewportSize({ width: 1280, height: 480 });
    const where = () =>
      page.evaluate(() => {
        const body = document.querySelector('.panel--scene .panel__body');
        const view = body.getBoundingClientRect();
        const r = document.querySelector('.panel--scene .outliner__row--active').getBoundingClientRect();
        return {
          scrolls: body.scrollHeight > body.clientHeight + 1,
          inside: r.top >= view.top - 0.5 && r.bottom <= view.bottom + 0.5,
          scrollTop: Math.round(body.scrollTop),
        };
      });
    // The panel's height limit follows the window a frame or two later.
    await page
      .waitForFunction(() => {
        const body = document.querySelector('.panel--scene .panel__body');
        return body.scrollHeight > body.clientHeight + 1;
      }, null, { timeout: 4000 })
      .catch(() => {});
    await page.evaluate(() => {
      const body = document.querySelector('.panel--scene .panel__body');
      body.scrollTop = body.scrollHeight;
    });
    const hidden = await where();
    t.ok(hidden.scrolls && !hidden.inside, `scrolled to its foot, the panel hides the active row (scrollTop ${hidden.scrollTop})`);
    const next = await press('ArrowDown');
    const shown = await where();
    t.ok(shown.inside && shown.scrollTop < hidden.scrollTop, `a step to the ${next} scrolls its row into view (scrollTop ${shown.scrollTop})`);
    await page.setViewportSize({ width: 1280, height: 800 });

    // The panel (owner layout call): Create above the list, the material
    // directly under it, no other buttons and no size line; the active
    // row's trash in the application layer's red (an action that cannot be undone).
    await page.evaluate(() => {
      const { session, scenePanel } = window.__sculpt;
      for (const m of session.getMeshes()) {
        session.setLocked(m, false);
        session.setMeshVisible(m, true);
      }
      scenePanel.refresh();
    });
    const layout = await page.evaluate(() => {
      const panel = document.querySelector('.panel--scene');
      // The empty scene's Create choices are the panel's other face, shown in place of these.
      // Present's own groups (lights, background) are in the panel but hidden in Sculpt.
      const order = [...panel.querySelector('.panel__body').children].filter((c) => !c.hidden).map((c) => c.classList[0]).filter((c) => c !== 'outliner__empty');
      const probe = document.createElement('span');
      document.body.appendChild(probe);
      const rust = (v) => {
        probe.style.color = `var(${v})`;
        return getComputedStyle(probe).color;
      };
      const trash = () => getComputedStyle(panel.querySelector('.outliner__icon--danger')).color;
      const dark = { trash: trash(), red: rust('--bz-red-text'), accent: rust('--accent') };
      probe.remove();
      return {
        order: order.join(','),
        buttons: [...panel.querySelectorAll('.outliner__btn')].map((b) => b.textContent).join(','),
        size: !!panel.querySelector('.outliner__size'),
        dark,
      };
    });
    t.eq(layout.order, 'outliner__header,outliner,outliner__material,outliner__measure', 'the Scene panel is Create, the list, the material, then the floor');
    t.ok(layout.buttons === 'Create' && !layout.size, `Create is its one button, and there is no size line (${layout.buttons})`);
    t.ok(
      layout.dark.trash === layout.dark.red && layout.dark.trash !== layout.dark.accent,
      `the trash is red, not the orange (${layout.dark.trash}, orange ${layout.dark.accent})`,
    );

    // The Edit menu has what the panel's buttons were, with their hotkeys.
    const editItems = () =>
      page.evaluate(() => {
        const { editMenu } = window.__sculpt;
        editMenu.open();
        const out = [...editMenu.pop.children]
          .filter((c) => !c.classList.contains('file-menu__sep'))
          .map((c) => {
            const name = (c.querySelector('.file-menu__label') ?? c).textContent;
            const key = c.querySelector('.file-menu__key')?.textContent;
            const off = c.matches('button') ? c.disabled : [...c.querySelectorAll('button')].every((b) => b.disabled);
            const choices = c.matches('.file-menu__choices') ? `[${[...c.querySelectorAll('button')].map((b) => b.textContent).join(' ')}]` : '';
            return `${name}${choices}${key ? ` (${key})` : ''}${off ? ' off' : ''}`;
          });
        editMenu.close();
        return out.join('; ');
      });
    const pickOne = (n) =>
      page.evaluate((name) => {
        const { session } = window.__sculpt;
        session.selectSet([session.getMeshes().find((m) => session.getMeshName(m) === name)]);
      }, n);
    await pickOne('Torus');
    t.eq(
      await editItems(),
      'Undo (Ctrl + Z); Redo (Ctrl + Shift + Z); Duplicate; Delete (Del); Merge (Ctrl + J) off; Mirror[X Y Z] (Ctrl + M); Radial copies around X[\u00d73 \u00d74 \u00d75 \u00d76 \u00d78 \u00d712]; Split groups into objects off; Split hidden into object off; Delete hidden off; Paste picture; Preferences\u2026',
      'the Edit menu lists Duplicate, Delete, Merge, Mirror and Radial copies, with their hotkeys, and the poly group splits; Merge off with one object, the splits off on an object with one group and nothing hidden',
    );
    // Its items, pressed as a pointer would.
    const menuPress = async (label, choice) => {
      await page.evaluate(() => window.__sculpt.editMenu.open());
      const sel = await page.evaluate(
        ([l, c]) => {
          const pop = window.__sculpt.editMenu.pop;
          const host = [...pop.children].find((e) => (e.querySelector('.file-menu__label') ?? e).textContent.startsWith(l));
          const b = c ? [...host.querySelectorAll('button')].find((x) => x.textContent === c) : host;
          b.dataset.testPress = '1';
          return '[data-test-press="1"]';
        },
        [label, choice],
      );
      await page.click(sel);
      await page.evaluate(() => document.querySelector('[data-test-press]')?.removeAttribute('data-test-press'));
    };
    const tally = () =>
      page.evaluate(() => {
        const { session } = window.__sculpt;
        return {
          n: session.getMeshes().length,
          selected: session.getSelectedMeshes().map((m) => session.getMeshName(m)).sort().join(','),
          open: window.__sculpt.editMenu.isOpen(),
        };
      });
    let tl = await tally();
    const n0 = tl.n;
    await menuPress('Duplicate');
    tl = await tally();
    t.ok(tl.n === n0 + 1 && !tl.open && tl.selected !== 'Torus', `Edit > Duplicate copies the torus, selects the copy and closes the menu (${tl.n} objects; ${tl.selected})`);
    await menuPress('Mirror', 'X');
    tl = await tally();
    t.eq(tl.n, n0 + 2, 'Edit > Mirror > X adds a mirrored copy');
    await menuPress('Radial', '\u00d73');
    tl = await tally();
    t.eq(tl.n, n0 + 4, 'Edit > Radial copies > \u00d73 adds two copies round the axis');
    page.once('dialog', (d) => d.accept());
    await menuPress('Delete');
    tl = await tally();
    t.eq(tl.n, n0 + 2, 'Edit > Delete deletes the selection (the two radial copies), after asking');
    // Merge: two selected light it up, in the Edit menu and under Remesh in
    // the Model panel alike, and either one merges.
    const mergeBtn = () =>
      page.evaluate(() => {
        const sec = [...document.querySelectorAll('.panel--model .section')].find((x) => x.querySelector('h3')?.textContent === 'Remesh');
        const b = [...(sec?.querySelectorAll('button') ?? [])].find((x) => x.textContent === 'Merge');
        return b ? { disabled: b.disabled } : null;
      });
    await pickOne('Torus');
    const lone = await mergeBtn();
    t.ok(lone && lone.disabled, `the Model panel has Merge under Remesh, off with one object (${JSON.stringify(lone)})`);
    const pickTwo = (a, b) =>
      page.evaluate(([x, y]) => {
        const { session } = window.__sculpt;
        const find = (n) => session.getMeshes().find((m) => session.getMeshName(m) === n);
        session.selectSet([find(x), find(y)]);
      }, [a, b]);
    await pickTwo('Sphere', 'Cube');
    const pair = await mergeBtn();
    t.ok(pair && !pair.disabled, 'with two selected it is on');
    t.ok(/Merge \(Ctrl \+ J\);/.test(await editItems()), 'and so is the Edit menu\'s');
    tl = await tally();
    await page.evaluate(() => {
      const sec = [...document.querySelectorAll('.panel--model .section')].find((x) => x.querySelector('h3')?.textContent === 'Remesh');
      [...sec.querySelectorAll('button')].find((x) => x.textContent === 'Merge').click();
    });
    const merged = await tally();
    t.eq(merged.n, tl.n - 1, 'the Model panel\'s Merge merges the two into one');
    await page.evaluate(() => window.__sculpt.session.undo());
    await pickTwo('Sphere', 'Cube');
    await menuPress('Merge');
    t.eq((await tally()).n, tl.n - 1, 'and so does the Edit menu\'s');

    // --- the last object may go (owner call, 2026-11-01) --------------------------
    // Down to one object, then Edit > Delete, the trash and the Delete key
    // each take the last one; the scene is empty, everything copes, and an
    // undo brings it back.
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      for (const m of [...session.getMeshes()].slice(1)) session.deleteMesh(m);
      session.setMesh(session.getMeshes()[0]);
    });
    const empty = () =>
      page.evaluate(() => {
        const { session } = window.__sculpt;
        return {
          n: session.getMeshes().length,
          active: !!session.getMesh(),
          rows: [...document.querySelectorAll('.panel--scene .outliner__row')].filter((r) => !r.closest('[hidden]')).length,
          stats: document.querySelector('.bz-details [data-fact="name"]')?.textContent ?? '',
        };
      });
    const last = await page.evaluate(() => window.__sculpt.session.getMeshName(window.__sculpt.session.getMesh()));
    for (const way of ['Edit > Delete', 'the trash', 'the Delete key']) {
      page.once('dialog', (d) => d.accept());
      if (way === 'Edit > Delete') await menuPress('Delete');
      else if (way === 'the trash') {
        await page.evaluate(() => {
          const row = document.querySelector('.panel--scene .outliner__row--active');
          [...row.querySelectorAll('.outliner__icon')].find((b) => /Delete/.test(b.title)).click();
        });
      } else {
        await page.evaluate(() => document.activeElement?.blur?.());
        await page.keyboard.press('Delete');
      }
      await page.waitForTimeout(600); // the stats corner reads twice a second
      const e = await empty();
      t.ok(e.n === 0 && !e.active && e.rows === 0 && e.stats === 'Empty scene', `${way} deletes the last object: an empty scene (${JSON.stringify(e)})`);
      await page.evaluate(() => window.__sculpt.session.undo());
      const back = await empty();
      const name = await page.evaluate(() => window.__sculpt.session.getMeshName(window.__sculpt.session.getMesh()));
      t.ok(back.n === 1 && back.active && back.rows === 1 && name === last, `and an undo brings "${name}" back, active`);
    }
    // In the empty scene: the panels, brushes, picking, the gizmo, the mask
    // and group keys, the autosave and the saves, without an error.
    page.once('dialog', (d) => d.accept());
    await menuPress('Delete');
    const dev = await devices(page);
    await page.mouse.click(640, 400);
    await page.keyboard.press('3');
    await dev.penDrag([[600, 400], [640, 420], [680, 440]]);
    await dev.penDrag([[600, 300], [600, 380], [600, 460]], null, 10); // Ctrl+Shift: the loop mask
    for (const k of ['Control+w', 'Shift+F', 'Shift+F', 'Control+a', 'Control+i', 'Control+c', 'Control+e', 'Control+d', 'w', 'q', '3', 'ArrowDown', 'f']) await page.keyboard.press(k);
    await dev.penDrag([[600, 400], [650, 420]]);
    const quiet = await page.evaluate(async () => {
      const { session, scenePanel, modelPanel, sculptPanel, persist, file, fileActions } = window.__sculpt;
      scenePanel.refresh();
      modelPanel.refreshState();
      modelPanel.refreshGroups();
      sculptPanel.tickChannels?.();
      for (const b of document.querySelectorAll('.panel--model [data-role^="groups-"]')) b.click();
      persist.markDirty();
      await persist.flush();
      let saved = '';
      try {
        await file.pack();
      } catch (err) {
        saved = err.message;
      }
      return { n: session.getMeshes().length, saved, empty: fileActions.isEmpty() };
    });
    t.ok(quiet.n === 0 && quiet.empty && /The scene is empty/.test(quiet.saved), `the empty scene takes strokes, the loop mask, the mask and group keys, the gizmo and every Groups button without an error, and a save refuses plainly ("${quiet.saved}")`);
    const fileItems = await page.evaluate(() => {
      const { fileMenu } = window.__sculpt;
      const menu = fileMenu.menu;
      menu.open();
      const off = [...menu.pop.querySelectorAll('.file-menu__item')].filter((b) => b.disabled).map((b) => (b.querySelector('.file-menu__label') ?? b).textContent);
      menu.close();
      return off.join(', ');
    });
    // Publish… is greyed too: this page has no sign-in (its own check is in the publishWindow suite).
    t.eq(fileItems, 'Open recent, Save file, Include references, Keep on this device, Export OBJ, Publish…', 'File greys out the saves and Export OBJ in an empty scene (and Publish…, with no sign-in)');
    // Create adds an object again.
    await page.evaluate(() => window.__sculpt.session.addPrimitive('cube'));
    const made = await empty();
    t.ok(made.n === 1 && made.active && made.rows === 1, 'Create adds an object to the empty scene, active');
  },

  async brushSize(page, base, t) {
    await openForInput(page, base);
    // The brush in hand: its index, the size the shell holds for it, the
    // Tool panel's Size slider (null where there is none) and the rail's
    // nub height in percent.
    const size = () =>
      page.evaluate(() => {
        const { input } = window.__sculpt;
        const row = [...document.querySelectorAll('.panel--sculpt label.compact')].find((l) => l.firstElementChild?.textContent === 'Size');
        const nub = document.querySelector('.sculpt-slider[data-kind="size"] .sculpt-slider__nub');
        return {
          tool: input.currentToolIndex(),
          held: input.getBrushRadius(),
          slider: row ? Number(row.querySelector('input').value) : null,
          rail: parseFloat(nub.style.bottom),
        };
      });
    // The Size slider moved, as a drag moves it.
    const setSize = (px) =>
      page.evaluate((v) => {
        const row = [...document.querySelectorAll('.panel--sculpt label.compact')].find((l) => l.firstElementChild?.textContent === 'Size');
        const input = row.querySelector('input');
        input.value = String(v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, px);
    // Where the rail's nub sits for a size: log-mapped over 5..500.
    const railAt = (v) => (Math.log(v / 5) / Math.log(100)) * 100;
    const near = (a, b, tol = 0.01) => Math.abs(a - b) <= tol;
    const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
    // Paint left Sculpt's bar (it is the Paint workspace's first tool): its size is read through the tool itself.
    const paintSize = async () => {
      await page.evaluate(() => window.__sculpt.input.selectBrush(8));
      return Math.round((await size()).held * 100) / 100;
    };
    // Every brush's size, by its key.
    const every = async () => {
      const out = {};
      for (const k of keys) {
        await page.keyboard.press(k);
        out[k] = Math.round((await size()).held * 100) / 100;
      }
      return out;
    };
    await page.evaluate(() => document.activeElement?.blur?.());

    // Every brush starts at the one size they all shared.
    const start = await every();
    const first = start['1'];
    t.ok(Object.values(start).every((v) => v === first), `every brush starts at the same size (${JSON.stringify(start)})`);

    // Clay sized, then Inflate: each keeps its own.
    await page.keyboard.press('3');
    await setSize(120);
    await page.keyboard.press('4');
    let s = await size();
    t.ok(near(s.held, first) && s.slider === Math.round(first), `Inflate is still at the starting size after clay was sized (${s.held.toFixed(2)}, slider ${s.slider})`);
    await setSize(200);
    await page.keyboard.press('3');
    s = await size();
    t.ok(near(s.held, 120) && s.slider === 120 && near(s.rail, railAt(120), 0.1), `back on clay by its key, 120 comes back, on the slider and the rail (${s.held.toFixed(2)}, slider ${s.slider}, rail ${s.rail}%)`);
    await page.locator('.sculpt-toolbar__brushes .sculpt-toolbar__btn', { hasText: '4' }).click();
    s = await size();
    t.ok(s.tool === 1 && near(s.held, 200) && s.slider === 200 && near(s.rail, railAt(200), 0.1), `Inflate from the toolbar comes back at 200, on the slider and the rail (${s.held.toFixed(2)}, slider ${s.slider}, rail ${s.rail}%)`);
    // Paint keeps its own size like any brush; the others are untouched.
    await page.evaluate(() => window.__sculpt.input.selectBrush(8));
    await setSize(90);
    const sized = await every();
    sized['0'] = await paintSize();
    t.ok(
      sized['3'] === 120 && sized['4'] === 200 && sized['0'] === 90 && keys.filter((k) => !'34'.includes(k)).every((k) => sized[k] === first),
      `clay, Inflate and Paint keep their sizes and the rest the starting one (${JSON.stringify(sized)})`,
    );

    // Select and the gizmo have no size: no Size row, and the rail keeps
    // the brush they go back to.
    await page.keyboard.press('3');
    await page.keyboard.press('q');
    const selecting = await size();
    await page.keyboard.press('q');
    await page.keyboard.press('t');
    const gizmo = await size();
    await page.keyboard.press('t');
    s = await size();
    t.ok(
      selecting.slider === null && gizmo.slider === null && near(selecting.held, 120) && near(gizmo.held, 120) && near(s.held, 120) && s.slider === 120,
      `Select and the gizmo show no Size and leave clay at 120 (${selecting.held.toFixed(2)}, ${gizmo.held.toFixed(2)}, back ${s.held.toFixed(2)})`,
    );

    // Saved with the scene: a size per brush, the stand-ins (Smooth 3,
    // Mask 10, the paint blur 14) left out.
    const record = await page.evaluate(async () => {
      const { file } = window.__sculpt;
      window.__bozz = await file.pack();
      return (await file.unpack(window.__bozz)).settings;
    });
    const table = record.radius ?? {};
    t.ok(
      record.worldScale === true && ['0', '1', '8'].every((k) => table[k] > 0) && !['3', '10', '14'].some((k) => k in table),
      `the record carries a size per brush (${Object.keys(table).join(',')})`,
    );
    t.ok(near(table[0] / table[1], 120 / 200, 1e-6) && near(table[8] / table[1], 90 / 200, 1e-6), 'in world units, clay, Paint and Inflate in the ratio they were set');
    // Changed after the save, so it is the open that brings them back, and
    // the open says nothing to the autosave on their behalf.
    await page.keyboard.press('3');
    await setSize(60);
    const told = await page.evaluate(async () => {
      const { file, input } = window.__sculpt;
      const ws = input.worldScale;
      const was = [ws.onChange, input.onBrushSettingsChange];
      let calls = 0;
      ws.onChange = () => {
        calls++;
        was[0]?.();
      };
      input.onBrushSettingsChange = () => {
        calls++;
        was[1]?.();
      };
      try {
        await file.open(window.__bozz);
      } finally {
        [ws.onChange, input.onBrushSettingsChange] = was;
      }
      return calls;
    });
    t.eq(told, 0, 'opening the file restores them silently');
    const opened = await every();
    opened['0'] = await paintSize();
    t.ok(
      opened['3'] === 120 && opened['4'] === 200 && opened['0'] === 90 && opened['1'] === first,
      `and every brush comes back at its own size (${JSON.stringify(opened)})`,
    );

    // A scene from before: one radius and no table, written here by
    // leaving the table out. Inflate is in hand, so it carries 200, and
    // every brush takes that.
    await page.keyboard.press('4');
    const old = await page.evaluate(async () => {
      const { file, input } = window.__sculpt;
      const ws = input.worldScale;
      const sizes = ws.serializeSizes;
      ws.serializeSizes = () => undefined;
      try {
        window.__old = await file.pack();
      } finally {
        ws.serializeSizes = sizes;
      }
      const settings = (await file.unpack(window.__old)).settings;
      return { table: 'radius' in settings, worldRadius: settings.worldRadius };
    });
    t.ok(!old.table && old.worldRadius > 0, `an old-style record has one world radius and no table (${old.worldRadius})`);
    await page.keyboard.press('3');
    await setSize(60);
    await page.evaluate(() => window.__sculpt.file.open(window.__old));
    const legacy = await every();
    t.ok(Object.values(legacy).every((v) => v === 200), `opened, every brush is on the radius it carried (${JSON.stringify(legacy)})`);

    // Screen scale: switching keeps each brush the size it looks, and the
    // pixel sizes ride the file the same way.
    const worldScale = () =>
      page.evaluate(() => {
        const box = [...document.querySelectorAll('.panel--sculpt label.checkbox')].find((l) => l.textContent.includes('World-scale size')).querySelector('input');
        box.click();
        return box.checked;
      });
    await page.keyboard.press('3');
    await setSize(120);
    await page.keyboard.press('4');
    await setSize(40);
    t.eq(await worldScale(), false, 'the World-scale box turns world scale off');
    await page.keyboard.press('3');
    const clayPx = (await size()).held;
    await page.keyboard.press('4');
    const inflatePx = (await size()).held;
    t.ok(near(clayPx / inflatePx, 3, 0.01), `in screen scale clay and Inflate keep their sizes, as they look (${clayPx.toFixed(1)} and ${inflatePx.toFixed(1)} px)`);
    await page.keyboard.press('3');
    await setSize(80);
    await page.keyboard.press('4');
    await setSize(30);
    const screen = await page.evaluate(async () => {
      const { file } = window.__sculpt;
      window.__screen = await file.pack();
      return (await file.unpack(window.__screen)).settings;
    });
    t.ok(screen.worldScale === false && screen.radius?.[0] === 80 && screen.radius?.[1] === 30, `a screen-scale record carries pixels (${screen.radius?.[0]}, ${screen.radius?.[1]})`);
    await page.keyboard.press('3');
    await setSize(150);
    await page.evaluate(() => window.__sculpt.file.open(window.__screen));
    await page.keyboard.press('3');
    const clayBack = (await size()).held;
    await page.keyboard.press('4');
    const inflateBack = (await size()).held;
    t.ok(clayBack === 80 && inflateBack === 30, `opened, clay is 80 px again and Inflate 30 (${clayBack}, ${inflateBack})`);
    t.eq(await worldScale(), true, 'and world scale turns back on');
    await page.keyboard.press('3');
    const clayWorld = (await size()).held;
    await page.keyboard.press('4');
    const inflateWorld = (await size()).held;
    t.ok(near(clayWorld / inflateWorld, 80 / 30, 0.01), `with each brush still the size it looks (${clayWorld.toFixed(2)} and ${inflateWorld.toFixed(2)})`);
  },

  // The Tool panel's World-scale box follows the scene that was opened,
  // with a brush in hand or the Select tool up. It was read once, when the
  // panel was built, and went on showing the old state after an open had
  // turned world scale the other way.
  async worldScaleBox(page, base, t) {
    await openSculpt(page, base, '&q=low');
    const state = () =>
      page.evaluate(() => {
        const box = [...document.querySelectorAll('.panel--sculpt label.checkbox')].find((l) => l.textContent.includes('World-scale size')).querySelector('input');
        return { box: box.checked, on: window.__sculpt.input.worldScale.isEnabled() };
      });
    const show = (s) => `box ${s.box ? 'ticked' : 'clear'}, world scale ${s.on ? 'on' : 'off'}`;
    const click = () =>
      page.evaluate(() => {
        [...document.querySelectorAll('.panel--sculpt label.checkbox')].find((l) => l.textContent.includes('World-scale size')).querySelector('input').click();
        document.activeElement?.blur?.();
      });
    const pack = (name) =>
      page.evaluate(async (n) => {
        window[n] = await window.__sculpt.file.pack();
      }, name);
    const open = (name) => page.evaluate((n) => window.__sculpt.file.open(window[n]), name);

    let s = await state();
    t.ok(s.box && s.on, `world scale starts on, and ticked (${show(s)})`);
    await pack('__world');
    await click();
    s = await state();
    t.ok(!s.box && !s.on, `the box turns it off (${show(s)})`);
    await pack('__screen');
    await click();
    await open('__screen');
    s = await state();
    t.ok(!s.box && !s.on, `a scene saved in screen scale opens in it, and the box follows (${show(s)})`);
    await open('__world');
    s = await state();
    t.ok(s.box && s.on, `one saved in world scale ticks it again (${show(s)})`);
    // The Select tool shows no brush rows, and the box still has to follow.
    await page.keyboard.press('q');
    await open('__screen');
    s = await state();
    const selecting = await page.evaluate(() => window.__sculpt.input.isSelecting());
    t.ok(selecting && !s.box && !s.on, `with the Select tool up as well (${show(s)}, selecting ${selecting})`);
    await page.keyboard.press('q');
    // At entry the box is built from what the autosave restored.
    await page.evaluate(async () => {
      const { persist } = window.__sculpt;
      persist.markDirty();
      await persist.flush();
    });
    await openSculpt(page, base, '&q=low');
    s = await state();
    t.ok(!s.box && !s.on, `a reload brings screen scale back, and the box shows it (${show(s)})`);
  },

  // The reel the sculpt-side timelapse recorder left on a device goes, once
  // (Bozzetto Web no longer records; Bozzetto Studio does): the sculpt DB's
  // upgrade to v4 deletes its two stores, and the stored Record timelapse
  // choice, the first time this build opens the DB - the gallery's In
  // progress card does, on load - and leaves the scene store's records be.
  async reelCleanup(page, base, t) {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    try {
      const p = await ctx.newPage();
      const errors = [];
      p.on('pageerror', (e) => errors.push(String(e)));
      // A device as the last recording build left it: the DB at v3, a frame
      // in the reel, the choice stored as on. Planted from a page of the
      // site that runs none of the app.
      await p.goto(`${base}/legal/privacy.html`, { waitUntil: 'domcontentloaded' });
      const planted = await p.evaluate(
        () =>
          new Promise((ok, fail) => {
            localStorage.setItem('bozzetto-sculpt-record', 'on');
            const req = indexedDB.open('bozzetto-sculpt', 3);
            req.onupgradeneeded = () => {
              for (const n of ['scene', 'frames', 'frameMeta', 'library', 'libraryData']) req.result.createObjectStore(n);
            };
            req.onerror = () => fail(req.error);
            req.onsuccess = () => {
              const db = req.result;
              const tx = db.transaction(['scene', 'frames', 'frameMeta'], 'readwrite');
              tx.objectStore('frames').put(new ArrayBuffer(4096), 0);
              tx.objectStore('frameMeta').put({ tris: 12, t: Date.now(), bytes: 4096 }, 0);
              tx.objectStore('scene').put('kept', 'probe');
              tx.oncomplete = () => {
                const out = { version: db.version, stores: [...db.objectStoreNames].join(',') };
                db.close();
                ok(out);
              };
              tx.onerror = () => fail(tx.error);
            };
          }),
      );
      t.ok(planted.version === 3 && planted.stores === 'frameMeta,frames,library,libraryData,scene', `set up: a v3 DB holding a reel (${JSON.stringify(planted)})`);

      await p.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('#landing-grid .card--new', { timeout: 30_000 });
      await p
        .waitForFunction(async () => (await indexedDB.databases()).some((d) => d.name === 'bozzetto-sculpt' && d.version === 4), null, { timeout: 30_000, polling: 250 })
        .catch(() => {});
      const after = await p.evaluate(
        () =>
          new Promise((ok, fail) => {
            const req = indexedDB.open('bozzetto-sculpt');
            req.onerror = () => fail(req.error);
            req.onsuccess = () => {
              const db = req.result;
              const get = db.transaction('scene').objectStore('scene').get('probe');
              get.onsuccess = () => {
                const out = {
                  version: db.version,
                  stores: [...db.objectStoreNames].join(','),
                  probe: get.result ?? null,
                  choice: localStorage.getItem('bozzetto-sculpt-record'),
                };
                db.close();
                ok(out);
              };
            };
          }),
      );
      t.ok(after.version === 4 && after.stores === 'library,libraryData,scene', `the gallery's first load upgrades the DB to v4 without the reel's stores (${after.stores}, v${after.version})`);
      t.ok(after.probe === 'kept', 'and leaves the scene store as it was');
      t.eq(after.choice, null, 'the stored Record timelapse choice goes with it');

      // Sculpt opens on the upgraded DB as on any other.
      await openSculpt(p, base, '&q=low');
      const saved = await p.evaluate(async () => {
        const { persist } = window.__sculpt;
        persist.markDirty();
        await persist.flush();
        return (await indexedDB.databases()).find((d) => d.name === 'bozzetto-sculpt')?.version ?? null;
      });
      t.eq(saved, 4, 'Sculpt boots and autosaves on it, at v4');
      t.ok(!errors.length, `no page errors${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    } finally {
      await ctx.close();
    }
  },

  // The autosave is a throttle: while anything is unsaved, one write a
  // minute at most. The first change after a quiet spell waits out a short
  // grace, later ones the interval since the last write, and an edit never
  // pushes a due write back; leaving the page still writes at once. The
  // real cadence is 5 s and 60 s; the suite runs it at 2 s and 6 s.
  async autosave(page, base, t) {
    await openSculpt(page, base, '&q=low');
    const real = await page.evaluate(() => ({ ...window.__sculpt.persist.cadence }));
    t.ok(real.grace === 5000 && real.interval === 60000, `the cadence is a ${real.grace / 1000} s grace and a ${real.interval / 1000} s interval`);
    const GRACE = 2000;
    const INTERVAL = 6000;
    // Every write, when it landed (page time) and what it carried: the
    // symmetry flag, which the edits below toggle.
    const flushed = await page.evaluate(
      async ([grace, interval]) => {
        const { persist } = window.__sculpt;
        Object.assign(persist.cadence, { grace, interval });
        window.__writes = [];
        persist.onWrote = (scene) => window.__writes.push({ t: performance.now(), sym: scene.symmetry });
        // Whatever the boot left unsaved goes now, so the test starts quiet.
        await persist.flush();
        return window.__writes.length;
      },
      [GRACE, INTERVAL],
    );
    if (flushed) await page.waitForTimeout(INTERVAL + 500);
    const edit = () =>
      page.evaluate(() => {
        window.__sculpt.session.toggleSymmetry();
        return { t: performance.now(), sym: window.__sculpt.session.getSymmetry() };
      });
    const writes = () => page.evaluate(() => window.__writes.slice());
    const until = async (pageTime) => {
      const now = await page.evaluate(() => performance.now());
      if (pageTime > now) await page.waitForTimeout(pageTime - now);
    };
    const waitWrites = (n, ms) =>
      page.waitForFunction((k) => window.__writes.length >= k, n, { timeout: ms }).catch(() => {});

    await page.evaluate(() => {
      window.__writes.length = 0;
    });
    const e1 = await edit();
    await page.waitForTimeout(1000);
    const e2 = await edit();
    const early = (await writes()).length;
    t.eq(early, 0, 'a second after the first change, nothing is written yet (the grace holds it)');
    await waitWrites(1, GRACE + 10_000);
    // The third change comes straight after that write.
    const e3 = await edit();
    let w = await writes();
    t.ok(
      w.length === 1 && w[0].t - e1.t >= GRACE && w[0].sym === e2.sym,
      `two changes a second apart make one write, after the grace, carrying both (${w.length} writes, ${w[0] ? `${Math.round(w[0].t - e1.t)} ms after the first change` : 'none'})`,
    );
    await until((w[0]?.t ?? e3.t) + INTERVAL - 1000);
    t.eq((await writes()).length, 1, 'a third change straight after it is not written within the interval');
    await waitWrites(2, INTERVAL + 10_000);
    w = await writes();
    t.ok(
      w.length === 2 && w[1].t - w[0].t >= INTERVAL - 50 && w[1].sym === e3.sym,
      `it is written once the interval is out (${w[1] ? `${Math.round(w[1].t - w[0].t)} ms after the first write` : 'never'})`,
    );

    // Leaving the page writes at once, whatever the throttle says, and
    // nothing armed for that change writes it a second time.
    const e4 = await edit();
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await waitWrites(3, 5000);
    w = await writes();
    t.ok(w.length === 3 && w[2].t - e4.t < GRACE && w[2].sym === e4.sym, `a pagehide writes straight away (${w[2] ? `${Math.round(w[2].t - e4.t)} ms after the change` : 'not at all'})`);
    await page.waitForTimeout(GRACE + 3500);
    t.eq((await writes()).length, 3, 'and no write is left armed behind it');
    const logged = await page.evaluate(() => window.__bozzettoPerf.recent().filter((e) => e.what.startsWith('autosave')).map((e) => e.what));
    t.ok(logged.includes('autosave serialise') && logged.includes('autosave write'), `each write's serialise and write are in the perf log (${[...new Set(logged)].join(', ')})`);
  },

  // The perf log: the render loop's stalls and the heavy jobs, kept on
  // window for the console and drawn by ?perfdebug=1. A serialise made
  // deliberately slow has to show twice - as its own entry and as the stall
  // it caused, since no frame is drawn while the main thread is held - and
  // each of the other jobs leaves an entry when it runs. The input log is
  // up too: the two overlays share the screen.
  async perfLog(page, base, t) {
    await openSculpt(page, base, '&q=low&perfdebug=1&inputdebug=1');
    await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 30_000 });
    const boxes = await page.evaluate(() => {
      const rect = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) };
      };
      return { perf: rect('.perf-debug'), input: rect('.input-debug') };
    });
    const { perf: a, input: b } = boxes;
    t.ok(!!a && !!b && (a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t), `both overlays are up, apart (${JSON.stringify(boxes)})`);

    // The ring: 64 entries, newest first, the oldest overwritten.
    const ring = await page.evaluate(() => {
      const log = window.__bozzettoPerf;
      log.clear();
      for (let i = 0; i < 100; i++) log.record(i % 2 ? 'odd' : 'even', i);
      const r = log.recent();
      log.clear();
      return { n: r.length, first: r[0].ms, last: r[r.length - 1].ms };
    });
    t.ok(ring.n === 64 && ring.first === 99 && ring.last === 36, `the log keeps the last 64, newest first (${ring.n}: ${ring.first} .. ${ring.last})`);
    // A run of one job folds into one entry, counted: a dynamic-topology
    // stroke queues a full upload every step.
    const folded = await page.evaluate(() => {
      const { sync, session } = window.__sculpt;
      const log = window.__bozzettoPerf;
      log.clear();
      for (let i = 0; i < 5; i++) sync.onAllBuffers(session.getMesh());
      const r = log.recent();
      return r.map((e) => `${e.what} x${e.n}`).join(', ');
    });
    t.eq(folded, 'topology upload x5', 'five full uploads in a row are one entry');

    // A serialise that holds the main thread for 1.2 s.
    const HOLD = 1200;
    const tris = await page.evaluate(async (hold) => {
      const { session, persist } = window.__sculpt;
      const serialize = session.serializeScene;
      session.serializeScene = function (...args) {
        const end = performance.now() + hold;
        while (performance.now() < end) {
          // held
        }
        return serialize.apply(this, args);
      };
      try {
        persist.markDirty();
        await persist.flush();
      } finally {
        session.serializeScene = serialize;
      }
      return session.getMesh().getNbTriangles();
    }, HOLD);
    // The stall is noted by the first frame after it.
    await page.waitForFunction((hold) => window.__bozzettoPerf.recent().some((e) => e.what === 'stall' && e.ms >= hold), HOLD, { timeout: 30_000 }).catch(() => {});
    const entries = await page.evaluate(() => window.__bozzettoPerf.recent());
    const serialise = entries.find((e) => e.what === 'autosave serialise');
    const write = entries.find((e) => e.what === 'autosave write');
    const stall = entries.find((e) => e.what === 'stall' && e.ms >= HOLD);
    t.ok(!!serialise && serialise.ms >= HOLD && serialise.tris === tris, `the slow serialise is logged with its time and the model's size (${serialise ? `${Math.round(serialise.ms)} ms, ${serialise.tris} tris` : 'missing'}; ${tris} tris)`);
    t.ok(!!write && /^put \d/.test(write.note), `the write after it, with the put's own share (${write ? `${write.ms.toFixed(1)} ms, ${write.note}` : 'missing'})`);
    t.ok(!!stall && stall.tris === tris && /^frame \d/.test(stall.note) && Math.abs(stall.at - Date.now()) < 120_000, `the render loop logged the stall it caused, with a time of day (${stall ? `${Math.round(stall.ms)} ms, ${stall.note}, at ${new Date(stall.at).toISOString()}` : 'missing'})`);
    t.ok(entries.every((e, i) => i === 0 || entries[i - 1].t >= e.t), 'the console list is newest first');
    // The overlay shows both within a redraw, in the words of the log. It
    // redraws on a timer, and when frames are slow the stall is logged a
    // redraw after the serialise (it is noted by the first frame after the
    // hold, which can come a second or more late in a software-rendered
    // browser), so the wait is for both, not for the first redraw with one.
    const longestIn = (text, what) =>
      Math.max(0, ...[...text.matchAll(new RegExp(`${what}(?: ×\\d+)?\\s+([\\d.]+) (ms|s)\\b`, 'g'))].map((m) => Number(m[1]) * (m[2] === 's' ? 1000 : 1)));
    const overlay = () => page.evaluate(() => document.querySelector('.perf-debug')?.textContent ?? '');
    let text = await overlay();
    for (const until = Date.now() + 10_000; Date.now() < until; text = await overlay()) {
      if (longestIn(text, 'autosave serialise') >= HOLD - 10 && longestIn(text, 'stall') >= HOLD - 10) break;
      await page.waitForTimeout(100);
    }
    const longest = (what) => longestIn(text, what);
    const lineOf = (what) => text.split('\n').find((l) => l.includes(what))?.trim() ?? 'missing';
    t.ok(longest('autosave serialise') >= HOLD - 10, `the overlay lists the serialise: "${lineOf('autosave serialise')}"`);
    t.ok(longest('stall') >= HOLD - 10, `and the stall: "${text.split('\n').find((l) => /stall/.test(l) && /\d s\b/.test(l))?.trim() ?? lineOf('stall')}"`);

    // Each of the other jobs leaves its entry: the wireframe's edges, a
    // level step (with the full upload it queues), a thumbnail and a voxel
    // remesh.
    const ran = await page.evaluate(async () => {
      const { viewer, session } = window.__sculpt;
      const frames = () => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok)));
      window.__bozzettoPerf.clear();
      viewer.setWireframe(true);
      await frames();
      viewer.setWireframe(false);
      session.stepSubdivision(-1);
      session.stepSubdivision(1);
      await viewer.captureThumbnail(160);
      session.voxelRemesh(24);
      await frames();
      return window.__bozzettoPerf.recent();
    });
    for (const what of ['wire rebuild', 'subdivision', 'topology upload', 'thumbnail', 'voxel remesh']) {
      const e = ran.find((x) => x.what === what);
      t.ok(!!e && e.ms >= 0 && e.tris > 0, `${what} is logged (${e ? `${e.ms.toFixed(1)} ms, ${e.tris} tris${e.note ? `, ${e.note}` : ''}` : 'missing'})`);
    }
  },

  // ?inputdebug=1's status line: what the input shell believes between
  // events, read through its accessors. A pen drag reads as a stroke in
  // progress, with the pen, while it is down and as none once it lifts; a
  // finger on the glass counts as a touch down until it lifts.
  async inputStatus(page, base, t) {
    await openForInput(page, base, '&inputdebug=1');
    const dev = await devices(page);
    await page.keyboard.press('3'); // Standard clay
    await page.keyboard.press('f');
    await settle(page);
    const [cx, cy] = await screenOf(page, 'Sphere');
    const path = line([cx - 80, cy - 10], [cx + 80, cy + 10]);
    const ends = [await probe(page, path[0]), await probe(page, path[path.length - 1])];
    t.ok(ends.every((p) => p.canvas && p.hit), 'the test stroke runs across bare canvas over the sphere');
    const status = () => page.evaluate(() => document.querySelector('.input-debug__status')?.textContent ?? '');
    // The line redraws every frame, and frames are slow here: wait for it.
    const says = async (re) => {
      await page
        .waitForFunction((src) => new RegExp(src).test(document.querySelector('.input-debug__status')?.textContent ?? ''), re.source, { timeout: 10_000 })
        .catch(() => {});
      return status();
    };
    const shell = () =>
      page.evaluate(() => {
        const { input } = window.__sculpt;
        const at = input.lastPenEventAt();
        return { device: input.strokeDevice(), touches: input.touchCount(), penAge: at < 0 ? null : performance.now() - at };
      });

    const before = await says(/no stroke/);
    t.ok(/no stroke/.test(before) && /touches 0/.test(before) && /pen never/.test(before), `before any input: "${before}"`);
    const strokes = await strokeCount(page);
    const during = await dev.penDrag(path, async () => ({ text: await says(/stroke \(pen\)/), shell: await shell() }));
    t.eq(await strokeCount(page), strokes + 1, 'the drag is one stroke');
    t.ok(/stroke \(pen\)/.test(during.text) && /touches 0/.test(during.text), `mid-drag the status line reads a pen stroke: "${during.text}"`);
    t.ok(
      during.shell.device === 'pen' && during.shell.touches === 0 && during.shell.penAge !== null && during.shell.penAge < 10_000,
      `as do the shell's accessors (${JSON.stringify(during.shell)})`,
    );
    const after = await says(/no stroke/);
    t.ok(/no stroke/.test(after) && /pen \d+\.\ds ago/.test(after), `lifted, no stroke, and the pen's last word dated: "${after}"`);

    // A finger, which navigates: no stroke, one touch down while it is.
    const spot = (await emptySpot(page)) ?? [cx, cy];
    const finger = await dev.finger(line(spot, [spot[0] + 30, spot[1]], 2), async () => ({ text: await says(/touches 1/), shell: await shell() }));
    t.ok(/no stroke/.test(finger.text) && /touches 1/.test(finger.text) && finger.shell.touches === 1, `a finger down reads as one touch: "${finger.text}"`);
    const lifted = await says(/touches 0/);
    t.ok(/touches 0/.test(lifted), `and none once it lifts: "${lifted}"`);
  },

  // Signed out, Save to library is a .bozz download (owner call: browser
  // storage does not survive an iPad reinstall), and the menu says so; the
  // device shelf is still one item down. Every copy that lives only in this
  // browser - a kept scene, the work in progress - says what that means.
  // Nothing goes to the server: the probe found no session.
  async libraryGuest(page, base, t) {
    const sent = [];
    page.on('request', (r) => {
      const { pathname } = new URL(r.url());
      if (/^\/(admin\/api\/projects|admin\/api\/media)/.test(pathname) || (r.method() !== 'GET' && /^\/(admin|api)\//.test(pathname))) {
        sent.push(`${r.method()} ${pathname}`);
      }
    });
    await openSculpt(page, base, '&q=low');
    // The probe has answered once the publish forms show their sign-in line.
    await page.waitForFunction(() => [...document.querySelectorAll('.gallery-form')].some((f) => !f.hidden), null, { timeout: 30_000 });
    const items = await fileItems(page);
    const lib = items.find((i) => i.label === 'Save file');
    const keep = items.find((i) => i.label === 'Keep on this device');
    t.ok(!!lib && !items.some((i) => /library/i.test(i.label)), `signed out with no accounts, File has Save file and no second item that only downloads (${items.map((i) => i.label).join(', ')})`);
    t.ok(!!keep && keep.hint === DEVICE_NOTE, `and Keep on this device is still offered, saying what it risks ("${keep?.hint}")`);

    await page.evaluate(() => window.__sculpt.session.addPrimitive('capsule'));
    t.eq(await page.evaluate(() => window.__sculpt.fileActions.hasWork()), true, 'a capsule added is work that exists nowhere else');
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), chooseFile(page, 'Save file')]);
    const name = download.suggestedFilename();
    const file = readFileSync(await download.path());
    const read = await readBozz(page, file);
    t.ok(/^sculpt-\d{8}-\d{4}\.bozz$/.test(name) && read.objects === 2, `Save file downloads the scene as ${name}, both objects in it`);
    t.eq(await page.evaluate(() => window.__sculpt.fileActions.hasWork()), false, 'and the downloaded scene counts as saved');

    await chooseFile(page, 'Keep on this device');
    await page.waitForFunction(() => [...document.querySelectorAll('.file-menu__note')].some((n) => n.textContent === 'Kept on this device'), null, { timeout: 30_000 });
    const kept = await shelf(page);
    t.ok(kept.length === 1 && kept[0].projectId === null && kept[0].objects === 2, `Keep on this device puts it on the device shelf (${JSON.stringify(kept)})`);

    await page.evaluate(() => window.__sculpt.persist.flush());
    await page.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#landing-grid .card--library', { timeout: 30_000 });
    const cards = await page.evaluate(() => ({
      progress: document.querySelector('.card--sculpt:not(.card--armature) .card__note')?.textContent ?? null,
      device: [...document.querySelectorAll('.card--library')].map((c) => ({ note: c.querySelector('.card__note')?.textContent ?? null, upload: !!c.querySelector('.card__upload'), badge: c.querySelector('.card__badge')?.textContent })),
      toggles: document.querySelectorAll('.card__vis').length,
    }));
    t.eq(cards.progress, DEVICE_NOTE, 'the In progress card says it is on this device only');
    t.ok(cards.device.length === 1 && cards.device[0].note === DEVICE_NOTE && cards.device[0].badge === 'Saved', `so does the kept scene's card (${JSON.stringify(cards.device)})`);
    t.ok(!cards.device[0]?.upload && cards.toggles === 0, 'a guest is offered no upload and no visibility switch');
    t.eq(sent.join(', '), '', 'and nothing was sent to the server');
  },

  // Signed in (the probe and the Functions faked, as publishWindow fakes
  // the probe), Save to library uploads the scene as a private project in parts,
  // showing its progress, keeps a device copy under the project's id, and
  // remembers the project through a reload, so the next save updates it in
  // place. The gallery shows the project with its Private badge and switch,
  // which makes it public and so a template, as the server answers;
  // offers Upload to Projects on a scene kept only on the device, and opens
  // ?project= from the server - or, offline, from the device copy. The
  // Projects page and the publish forms carry visibility too.
  async libraryOwner(page, base, t) {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    const fake = fakeProjects();
    try {
      fake.add({ id: 'pub-reel', title: 'Public reel', mode: 'timelapse', visibility: 'public', frameCount: 3 });
      fake.add({ id: 'priv-reel', title: 'Private reel', mode: 'timelapse', visibility: 'private', frameCount: 2 });
      await ctx.route(fake.serves, fake.handle);
      const owner = await ctx.newPage();
      const errors = [];
      owner.on('pageerror', (e) => errors.push(String(e)));
      // A scene opened by its address asks before it replaces the work on
      // this device (ui/openToken), and these boots follow the address, so
      // the question comes: the owner says yes. Anything else is dismissed,
      // as Playwright would have.
      const asked = [];
      owner.on('dialog', (d) => {
        asked.push(d.message());
        void (/^Open "/.test(d.message()) ? d.accept() : d.dismiss());
      });
      const boot = async (query = '') => {
        await openSculpt(owner, base, `&q=low${query}`);
        if (!fake.opts.offline) {
          await owner.waitForFunction(() => [...document.querySelectorAll('.gallery-form__fields')].some((f) => !f.hidden), null, { timeout: 30_000 });
        }
      };
      await boot();
      let lib = (await fileItems(owner)).find((i) => i.label === 'Save to library');
      t.eq(lib?.hint, 'Uploads to Projects, as a private scene', 'signed in, Save to library says it uploads to Projects');

      await owner.evaluate(() => window.__sculpt.session.addPrimitive('capsule'));
      const tris = await owner.evaluate(() => window.__sculpt.session.getMeshes().reduce((n, m) => n + m.getNbTriangles(), 0));
      fake.opts.partDelay = 400;
      await chooseFile(owner, 'Save to library');
      const progress = await owner
        .waitForFunction(() => {
          const el = [...document.querySelectorAll('.file-menu__progress')].pop();
          return el && /^Uploading .* MB\.\.\.$/.test(el.textContent) ? el.textContent : null;
        }, null, { timeout: 30_000 })
        .then((h) => h.jsonValue())
        .catch(() => null);
      t.ok(!!progress, `while it uploads, the toast shows how far it has got ("${progress}")`);
      let end = await savedToast(owner);
      fake.opts.partDelay = 0;
      t.ok(end.state === 'done' && /^Saved to Projects: Study /.test(end.text), `and then that it is saved ("${end.text}")`);

      const id = 'scene-test1';
      const creates = fake.calls.filter((c) => c.method === 'POST' && c.path === '/admin/api/projects').map((c) => fake.body(c.body));
      t.ok(
        creates.length === 1 && creates[0].mode === 'scene' && /^Study /.test(creates[0].title) && !('id' in creates[0]) && !('visibility' in creates[0]),
        `it creates a scene project named like a shelf entry, leaving the id and the private default to the server (${JSON.stringify(creates)})`,
      );
      const parts = fake.calls.filter((c) => c.method === 'PUT' && c.path === `/admin/api/projects/${id}/scene`);
      const sizes = parts.map((c) => c.body.length);
      t.ok(
        parts.length >= 2 && parts.every((c) => c.type === 'application/octet-stream') && sizes.slice(0, -1).every((n) => n === fake.opts.partSize),
        `the file goes up in parts of the size the server asked for (${sizes.join(', ')} bytes)`,
      );
      const finish = fake.calls.find((c) => c.method === 'POST' && c.path === `/admin/api/projects/${id}/scene` && c.search.includes('upload='));
      const done = finish ? fake.body(finish.body) : null;
      t.ok(
        done?.objects === 2 && done.tris === tris && done.parts.length === parts.length && done.parts.every((p, i) => p.part === i + 1 && p.etag === `etag-${i + 1}`),
        `completing names every part with its etag, and the counts (${done?.objects} objects, ${done?.tris} tris)`,
      );
      const uploaded = await readBozz(owner, fake.projects.get(id).file, id);
      t.eq(uploaded.objects, 2, 'the parts put back together are the scene, both objects');
      t.ok(!uploaded.mentions, 'and the file carries no project link');
      const thumb = fake.calls.find((c) => c.method === 'POST' && c.path === `/admin/api/projects/${id}/thumb`);
      t.ok(thumb?.type === 'image/jpeg' && thumb.body.length > 0, `a thumbnail follows (${thumb?.body.length ?? 0} bytes)`);
      const link = await owner.evaluate(() => window.__sculpt.fileActions.link);
      t.ok(link?.id === id && link.title === fake.projects.get(id).title, `the scene now belongs to the project (${JSON.stringify(link)})`);
      let copies = await shelf(owner);
      t.ok(copies.length === 1 && copies[0].key === id && copies[0].projectId === id && copies[0].objects === 2, `a device copy is kept under the project's id (${JSON.stringify(copies)})`);
      t.eq(await owner.evaluate(() => window.__sculpt.fileActions.hasWork()), false, 'and the scene counts as saved');

      // Again, after an edit: the same project, updated in place.
      await owner.evaluate(() => window.__sculpt.session.addPrimitive('torus'));
      lib = (await fileItems(owner)).find((i) => i.label === 'Save to library');
      t.eq(lib?.hint, `Updates "${link?.title}" in Projects`, 'the menu now says which project a save updates');
      let mark = fake.calls.length;
      await chooseFile(owner, 'Save to library');
      end = await savedToast(owner);
      const again = fake.calls.slice(mark);
      const reFinish = again.find((c) => c.method === 'POST' && c.path === `/admin/api/projects/${id}/scene` && c.search.includes('upload='));
      t.ok(
        end.state === 'done' && !again.some((c) => c.method === 'POST' && c.path === '/admin/api/projects') && fake.body(reFinish?.body ?? Buffer.from('{}')).objects === 3,
        `saving again updates the same project in place, three objects now (${end.text})`,
      );
      t.eq(fake.projects.get(id).scene?.objects, 3, 'and the server has the new scene');

      // Saved to the library and untouched since, the work is the
      // project's: the gallery shows the project's card and no In progress
      // card beside it, through reloads and a visit that changes nothing.
      // An edit brings the card back, named for what it is; saving again
      // puts it away. The autosave stays throughout.
      const sceneTitle = fake.projects.get(id).title;
      const toGallery = async (reload = false) => {
        if (reload) await owner.reload({ waitUntil: 'domcontentloaded' });
        else await owner.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
        await owner.waitForSelector(`.card--scene[data-project="${id}"]`, { timeout: 30_000 });
        return inProgressTitle(owner);
      };
      await owner.evaluate(() => window.__sculpt.persist.settle());
      const aside = { saved: await toGallery() };
      aside.reloaded = await toGallery(true);
      await boot();
      await owner.evaluate(() => window.__sculpt.persist.settle());
      aside.visited = await toGallery();
      t.ok(
        aside.saved === null && aside.reloaded === null && aside.visited === null,
        `saved, the In progress card stands aside for the project's own card, after a reload and a visit to Sculpt too (${JSON.stringify(aside)})`,
      );
      await boot();
      await owner.evaluate(() => window.__sculpt.session.toggleSymmetry());
      await owner.evaluate(() => window.__sculpt.persist.settle());
      const edited = { now: await toGallery() };
      edited.reloaded = await toGallery(true);
      // One project is one card: the project's own says the latest is on this device (no second card).
      const editedNote = await owner.evaluate((sid) => document.querySelector(`.card--scene[data-project="${sid}"] .card__note`)?.textContent ?? null, id);
      t.ok(
        edited.now === null && edited.reloaded === null && /latest on this device/i.test(editedNote ?? ''),
        `an edit after the save is said on the project's own card, through a reload too (${JSON.stringify(edited)}, "${editedNote}")`,
      );
      await boot();
      await chooseFile(owner, 'Save to library');
      end = await savedToast(owner);
      await owner.evaluate(() => window.__sculpt.persist.settle());
      const resaved = { now: await toGallery(), reloaded: await toGallery(true) };
      t.ok(
        end.state === 'done' && resaved.now === null && resaved.reloaded === null,
        `saving again puts it away ("${end.text}"; ${JSON.stringify(resaved)})`,
      );
      await boot();

      // The link lives in the autosave record, not in any file.
      const named = await owner.evaluate(async (sid) => {
        const u8 = new Uint8Array(await window.__sculpt.file.pack());
        const raw = u8[0] === 0x1f && u8[1] === 0x8b ? new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()) : u8;
        return new TextDecoder().decode(raw.subarray(8, 8 + new DataView(raw.buffer).getUint32(4, true))).includes(sid);
      }, id);
      t.ok(!named, 'a .bozz file saved now names no project');
      await owner.evaluate(() => window.__sculpt.persist.flush());
      await boot();
      t.eq(await owner.evaluate(() => window.__sculpt.fileActions.link?.id ?? null), id, 'after a reload the scene still belongs to the project');

      await chooseFile(owner, 'Keep on this device');
      await owner.waitForFunction(() => [...document.querySelectorAll('.file-menu__note')].some((n) => n.textContent === 'Kept on this device'), null, { timeout: 30_000 });

      // The publish form: public unless chosen otherwise.
      const published = await owner.evaluate(() => {
        const form = document.querySelector('.sculpt-panel__slot[data-slot="model"] .gallery-form');
        const pick = form.querySelector('.gallery-form__visibility');
        const was = pick.value;
        const options = [...pick.options].map((o) => o.value).join();
        form.querySelector('.gallery-form__input[placeholder="project-id"]').value = 'model-one';
        pick.value = 'private';
        [...form.querySelectorAll('button')].find((b) => b.textContent === 'Publish model').click();
        return { was, options };
      });
      await owner.waitForFunction(() => /^Saved/.test(document.querySelector('.sculpt-panel__slot[data-slot="model"] .gallery-form__status')?.textContent ?? ''), null, { timeout: 60_000 }).catch(() => {});
      const model = fake.calls.filter((c) => c.method === 'POST' && c.path === '/admin/api/projects').map((c) => fake.body(c.body)).find((b) => b.id === 'model-one');
      t.ok(published.was === 'public' && published.options === 'public,private', `the publish form offers public or private, public chosen (${published.options})`);
      t.ok(model?.mode === 'model' && model.visibility === 'private', `a model published as private is created private (${JSON.stringify(model)})`);

      // An edit since the save, so the work is no longer the project's as
      // saved and the gallery keeps its In progress card (checked below).
      await owner.evaluate(() => window.__sculpt.persist.markDirty());

      // The gallery, as the owner sees it.
      await owner.evaluate(() => window.__sculpt.persist.flush());
      await owner.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await owner.waitForSelector(`.card--scene[data-project="${id}"]`, { timeout: 30_000 });
      await owner.waitForFunction((sid) => document.querySelector(`.card--scene[data-project="${sid}"] .card__img`)?.complete, id, { timeout: 10_000 }).catch(() => {});
      const g = await owner.evaluate((sid) => {
        const scene = document.querySelector(`.card--scene[data-project="${sid}"]`);
        const badges = (el) => [...(el?.querySelectorAll('.card__badge') ?? [])].map((b) => b.textContent).join();
        const img = scene.querySelector('.card__img');
        return {
          badges: badges(scene),
          meta: scene.querySelector('.card__meta').textContent,
          href: scene.querySelector('.card__thumb').getAttribute('href'),
          img: img ? { src: img.getAttribute('src'), width: img.naturalWidth } : null,
          toggle: scene.querySelector('.card__vis input')?.checked ?? null,
          device: [...document.querySelectorAll('.card--library:not(.card--scene):not(.card--owned)')].map((c) => ({ note: c.querySelector('.card__note')?.textContent ?? null, upload: !!c.querySelector('.card__upload') })),
          progress: document.querySelector('.card--sculpt:not(.card--armature) .card__note')?.textContent ?? null,
          privReel: badges(document.querySelector('.card--owned[data-project="priv-reel"]')),
          pubReel: badges(document.querySelector('.card--owned[data-project="pub-reel"]')),
          model: !!document.querySelector('[data-project="model-one"]'),
        };
      }, id);
      t.ok(g.badges === 'Scene,Private,In progress' && /^3 objects · [\d,]+ tris · /.test(g.meta), `the scene shows in the gallery, badged Private (${g.badges}; ${g.meta})`);
      t.ok(g.href === `/?sculpt=1` && g.toggle === true, `with the edits only this device has, it opens that copy in Sculpt, and its switch says private (${g.href})`);
      t.ok(!!g.img && g.img.src.startsWith(`/admin/api/media/${id}/thumb.jpg?v=`) && g.img.width > 0, `its picture comes through the gated media route (${g.img?.src})`);
      t.ok(g.device.length === 1 && g.device[0].note === DEVICE_NOTE && g.device[0].upload, `the scene kept on the device alone is labelled, with Upload to Projects; the project's own copy has no card of its own (${JSON.stringify(g.device)})`);
      t.eq(g.progress, null, 'and there is no second In progress card for the same work');
      t.ok(g.privReel === 'Private' && g.pubReel === 'Template' && g.model, `published work shows where it stands: private "${g.privReel}", public and so a template "${g.pubReel}"`);

      mark = fake.calls.length;
      await owner.click(`.card--scene[data-project="${id}"] .card__vis input`);
      await owner.waitForFunction((sid) => document.querySelector(`.card--scene[data-project="${sid}"] .card__badges`)?.textContent === 'SceneTemplate', id, { timeout: 10_000 }).catch(() => {});
      const put = fake.calls.slice(mark).find((c) => c.method === 'PUT' && c.path === `/admin/api/projects/${id}`);
      t.ok(!!put && fake.body(put.body).visibility === 'public' && fake.projects.get(id).visibility === 'public', `the switch makes the scene public through the update route (${put ? put.body : 'no call'})`);
      const madePublic = await owner.evaluate((sid) => {
        const c = document.querySelector(`.card--scene[data-project="${sid}"]`);
        return { badges: [...c.querySelectorAll('.card__badge')].map((b) => b.textContent).join(), href: c.querySelector('.card__thumb').getAttribute('href') };
      }, id);
      t.ok(
        fake.projects.get(id).template === true && madePublic.badges === 'Scene,Template' && madePublic.href === `/?sculpt=1&template=${id}`,
        `public, the scene is a template, as the server answered: Private goes, Template comes, and the card opens a copy (${JSON.stringify(madePublic)})`,
      );

      mark = fake.calls.length;
      await owner.click('.card--library:not(.card--scene):not(.card--owned) .card__upload');
      await owner.waitForSelector('.card--library.card--uploaded', { timeout: 30_000 }).catch(() => {});
      const newId = [...fake.projects.keys()].find((k) => k.startsWith('scene-test') && k !== id);
      const card = await owner.evaluate(() => {
        const c = document.querySelector('.card--library.card--uploaded');
        return c && { badge: c.querySelector('.card__badge').textContent, note: !!c.querySelector('.card__note'), upload: !!c.querySelector('.card__upload'), href: c.querySelector('.card__thumb').getAttribute('href') };
      });
      t.ok(!!newId && fake.projects.get(newId).scene?.objects === 3, `Upload to Projects makes a project of the kept scene (${newId})`);
      t.ok(card?.badge === 'In Projects' && !card.note && !card.upload && card.href === `/?sculpt=1&project=${newId}`, `and the card is marked uploaded (${JSON.stringify(card)})`);
      copies = await shelf(owner);
      t.ok(copies.length === 2 && copies.every((c) => c.projectId === c.key) && copies.some((c) => c.key === newId), `the kept scene is now that project's device copy (${copies.map((c) => c.key).join(', ')})`);

      // The Projects page: who sees each, and scenes open in Sculpt.
      await owner.goto(`${base}/admin/`, { waitUntil: 'domcontentloaded' });
      await owner.waitForSelector(`.admin-row[data-project="${id}"]`, { timeout: 30_000 });
      const rows = await owner.evaluate(() =>
        Object.fromEntries([...document.querySelectorAll('.admin-row')].map((r) => [r.dataset.project, { open: r.querySelector('.admin-row__open')?.getAttribute('href') ?? null, edit: !!r.querySelector('.admin-row__present'), priv: r.querySelector('.admin-row__vis input').checked }])),
      );
      t.ok(rows[id]?.open === `/?sculpt=1&project=${id}&from=owner` && !rows[id].edit && rows['pub-reel']?.edit, 'the Projects page lists the scenes, opening in Sculpt, and the published work, opening in Present');
      t.ok(rows['priv-reel']?.priv === true && rows['pub-reel']?.priv === false && rows[id]?.priv === false, `with each one's visibility (${JSON.stringify(rows)})`);
      mark = fake.calls.length;
      await owner.click('.admin-row[data-project="priv-reel"] .admin-row__vis input');
      await owner.waitForFunction(() => !document.querySelector('.admin-row[data-project="priv-reel"] .admin-row__vis input').disabled, null, { timeout: 10_000 }).catch(() => {});
      const rowPut = fake.calls.slice(mark).find((c) => c.method === 'PUT' && c.path === '/admin/api/projects/priv-reel');
      t.ok(!!rowPut && fake.body(rowPut.body).visibility === 'public' && fake.projects.get('priv-reel').visibility === 'public', 'a row\'s switch sets its visibility');

      // Opening by ?project=, as Open in Sculpt on the Projects page does:
      // the owner's manifest, the file under the base it names (the open
      // /media now the scene is a template), and linked to the project.
      mark = fake.calls.length;
      asked.length = 0;
      await boot(`&project=${id}`);
      let opened = await bootState(owner);
      t.eq(asked.join(' | '), `Open "${fake.projects.get(id).title}"? The work in progress on this device will be replaced.`, 'followed by its address, it asks first: there is work here');
      const got = fake.calls.slice(mark).filter((c) => c.method === 'GET' && c.path.endsWith('/scene.bozz')).map((c) => c.path);
      t.ok(opened.objects === 3 && opened.link?.id === id && !/project=/.test(opened.search), `?project= opens the scene, linked to its project, and leaves the address (${opened.objects} objects, ${opened.search})`);
      t.ok(got.length === 1 && got[0] === `/media/${id}/scene.bozz`, `the file came from the open route under its base (${got.join(', ')})`);
      // Owner call: the scene is what was asked for, so no notice, and no
      // Start fresh offering to throw it away.
      t.ok(opened.toast === '' && !opened.fresh, `and opens without a notice${opened.toast ? ` (said "${opened.toast}")` : ''}`);
      mark = fake.calls.length;
      await boot(`&project=${newId}`);
      opened = await bootState(owner);
      const gated = fake.calls.slice(mark).filter((c) => c.method === 'GET' && c.path.endsWith('/scene.bozz')).map((c) => c.path);
      t.ok(opened.objects === 3 && opened.link?.id === newId && gated[0] === `/admin/api/media/${newId}/scene.bozz`, `a private scene's file comes through the Access-gated media route (${gated.join(', ')})`);

      // Offline: the device copy stands in, still linked to the project.
      fake.opts.offline = true;
      await boot(`&project=${id}`);
      opened = await bootState(owner);
      t.ok(opened.objects === 3 && opened.link?.id === id, `offline, this device's copy opens instead, still the project's (${opened.objects} objects)`);
      t.ok(/^Opened this device's copy of ".+": the server could not be reached$/.test(opened.toast) && !opened.fresh, `and says so, and why, with nothing to press ("${opened.toast}"${opened.fresh ? ', with Start fresh' : ''})`);
      await boot('&project=no-such-scene');
      opened = await bootState(owner);
      t.ok(opened.failed.includes('Could not open that project: the server could not be reached') && !/project=/.test(opened.search), `with no copy to fall back on, it says it could not open it and carries on (${opened.failed.join(' | ')})`);
      t.ok(opened.toast === '' && !opened.fresh, `on the autosave, which comes back without a notice ("${opened.toast}"${opened.fresh ? ', Start fresh' : ''})`);
      fake.opts.offline = false;

      t.ok(!errors.length, `no page errors in the owner's context${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    } finally {
      await ctx.close();
    }
  },

  // An expired sign-in, told apart from no network (owner report: the
  // installed iPad app said "the server could not be reached" from Save to
  // library while the server was up). Once the session runs out, Access
  // answers every owner route with a redirect to its login on another
  // origin; here the service worker is on, holding a signed-in probe from
  // earlier, which a followed redirect fell back to. Now the probe says
  // signed out, the gallery says Log in (and once that the sign-in
  // expired), Save to library keeps the scene on the device as Not
  // uploaded with Sign in again on its notice, and Sign in again goes
  // through /admin/login and back with the scene, its project link and the
  // copy it left, which the next save replaces. Offline, the worker's
  // answer still stands: the owner keeps the owner's things, and a save
  // keeps the scene here with the no-connection notice.
  async signInExpired(page, base, t) {
    // The worker's own fetches reach the context's routes only with this,
    // read whenever Playwright attaches to a worker (they restart).
    const flag = 'PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS';
    const flagWas = process.env[flag];
    process.env[flag] = '1';
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 } });
    const fake = fakeProjects();
    const logins = [];
    try {
      fake.add({ id: 'pub-reel', title: 'Public reel', mode: 'timelapse', visibility: 'public', frameCount: 3 });
      await ctx.route(fake.serves, fake.handle);
      // The Function behind Access (functions/admin/login.ts): past the
      // login, which renews the session, and back to `next`.
      await ctx.route('**/admin/login*', (route) => {
        const u = new URL(route.request().url());
        logins.push(u.pathname + u.search);
        const next = u.searchParams.get('next') ?? '/';
        fake.opts.expired = false;
        return route.fulfill({ status: 302, headers: { location: next.startsWith('/') && !next.startsWith('//') ? next : '/' } });
      });
      const owner = await ctx.newPage();
      const errors = [];
      owner.on('pageerror', (e) => errors.push(String(e)));
      const dialogs = [];
      owner.on('dialog', (d) => {
        dialogs.push(d.message());
        void d.accept();
      });
      const chips = () => owner.evaluate(() => [...document.querySelectorAll('.bz-strip__right .bz-strip__btn, .bz-strip__right .account-menu__chip')].map((c) => c.textContent.trim()).concat([...document.querySelectorAll('.file-menu--go .file-menu__item')].map((c) => c.textContent.trim() === 'Owner tools' ? 'Projects' : c.textContent.trim())).join(', '));
      // The gallery once it has drawn: the public reel is the last card in.
      const gallery = async () => {
        await owner.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
        await owner.waitForSelector('a.card[href="?tl=pub-reel"], .card--owned[data-project="pub-reel"]', { timeout: 30_000 });
      };
      // Sculpt, once the probe has answered: the fields for the owner, the
      // gate's line otherwise.
      const sculpt = async (answered) => {
        await openSculpt(owner, base, '&q=low');
        await owner.waitForFunction(answered, null, { timeout: 30_000 });
      };
      const asOwner = () => [...document.querySelectorAll('.gallery-form__fields')].some((f) => !f.hidden);
      const asExpired = () => [...document.querySelectorAll('.gallery-form__gatenote')].some((n) => n.textContent === 'Your sign-in has expired.');
      const scene = () =>
        owner.evaluate(() => ({
          objects: window.__sculpt.session.getMeshes().length,
          link: window.__sculpt.fileActions.link?.id ?? null,
          unsent: window.__sculpt.fileActions.unsentCopy,
          work: window.__sculpt.fileActions.hasWork(),
        }));
      const projectCount = () => fake.projects.size;

      // Signed in, the worker installed, and its copy of the probe's answer.
      await owner.goto(`${base}/`, { waitUntil: 'load' });
      const activated = await workerActivated(owner);
      await gallery();
      const controlled = await owner.evaluate(() => !!navigator.serviceWorker.controller);
      await owner.waitForFunction(() => [...document.querySelectorAll('.file-menu--go .file-menu__item')].some((c) => c.textContent === 'Owner tools'), null, { timeout: 30_000 }).catch(() => {});
      const held = await cachedProbe(owner);
      t.ok(activated && controlled && /owner@example\.com/.test(held ?? ''), `the worker controls the gallery and holds a signed-in probe (${held})`);
      t.ok((await chips()).includes('Projects'), `signed in, the top row has Projects (${await chips()})`);

      // A scene saved to Projects while signed in: it has a project now.
      await sculpt(asOwner);
      await owner.evaluate(() => window.__sculpt.session.addPrimitive('capsule'));
      await chooseFile(owner, 'Save to library');
      let end = await savedToast(owner);
      const id = 'scene-test1';
      t.ok(end.state === 'done' && (await scene()).link === id, `signed in, Save to library uploads it as ${id} ("${end.text}")`);

      // The session runs out.
      fake.opts.expired = true;
      const raw = await owner.evaluate(async () => ({
        followed: await fetch('/admin/api/whoami').then(async (r) => `${r.status} ${await r.text()}`, (e) => `rejected: ${e}`),
        manual: await fetch('/admin/api/whoami', { redirect: 'manual' }).then((r) => `${r.type} ${r.status}`, (e) => `rejected: ${e}`),
      }));
      t.ok(/owner@example\.com/.test(raw.followed), `a probe that follows the redirect still gets the worker's "signed in": the old fallback (${raw.followed})`);
      t.eq(raw.manual, 'opaqueredirect 0', 'not followed, the redirect comes through the worker as what it is');

      await owner.evaluate(() => window.__sculpt.persist.flush());
      await sculpt(asExpired);
      let s = await scene();
      t.ok(s.objects === 2 && s.link === id, `the probe reports signed out, as expired; the autosave is back, still the project's (${JSON.stringify(s)})`);
      const lib = (await fileItems(owner)).find((i) => i.label === 'Save to library');
      t.eq(lib?.hint, 'Your sign-in has expired: keeps it on this device until you sign in again', 'Save to library says what it will do');
      const gate = await owner.evaluate(() => ({
        signIn: [...document.querySelectorAll('.gallery-form__gate .gallery-form__signin')].filter((b) => !b.hidden).map((b) => b.textContent),
        fields: [...document.querySelectorAll('.gallery-form__fields')].filter((f) => !f.hidden).length,
        // The button stands in Present only: look there, and come back.
        chip: (() => { const w = window.__sculpt; w.present.enter(); const shown = !w.publishWindow.chip.hidden; w.present.leave(); return shown; })(),
      }));
      t.ok(gate.signIn.length === 1 && gate.signIn[0] === 'Sign in again' && gate.fields === 0, `the publish form says the sign-in expired and offers Sign in again (${JSON.stringify(gate)})`);
      t.ok(gate.chip, 'and the owner\'s device still has the Publish chip in Present, to reach it');

      // Save to library: kept on the device, and said so, with the way back in.
      await owner.evaluate(() => window.__sculpt.session.addPrimitive('torus'));
      let made = projectCount();
      await clearNotices(owner);
      await chooseFile(owner, 'Save to library');
      let notice = await failedNotice(owner);
      t.ok(notice?.text === 'Your sign-in has expired. Saved on this device.' && notice.buttons.includes('Sign in again'), `the notice says the sign-in expired and the scene is on the device, with Sign in again (${JSON.stringify(notice)})`);
      let copies = await shelf(owner);
      const unsent = copies.filter((c) => c.unsent);
      t.ok(unsent.length === 1 && unsent[0].projectId === null && unsent[0].uploadTo === id && unsent[0].objects === 3, `the scene is on the shelf, marked not uploaded, for the project it was re-saving (${JSON.stringify(copies)})`);
      s = await scene();
      t.ok(s.unsent === unsent[0]?.key && s.link === id && s.work, `the scene knows its copy, keeps its link, and still counts as unsaved (${JSON.stringify(s)})`);
      t.ok(projectCount() === made && fake.projects.get(id).scene?.objects === 2, 'nothing reached the server');

      // The gallery tells the truth: Log in, once a word on why, no owner's switches.
      await owner.evaluate(() => window.__sculpt.persist.flush());
      await gallery();
      const g = await owner.evaluate(() => ({
        notice: document.querySelector('.landing__notice')?.textContent ?? null,
        unsent: [...document.querySelectorAll('.card--library')].filter((c) => c.querySelector('.card__badge')?.textContent === 'Not uploaded').map((c) => ({ upload: !!c.querySelector('.card__upload'), note: c.querySelector('.card__note')?.textContent ?? null })),
        toggles: document.querySelectorAll('.card__vis').length,
      }));
      t.ok((await chips()).includes('Log in') && !(await chips()).includes('Projects'), `the top row says Log in (${await chips()})`);
      t.eq(g.notice, 'Your sign-in has expired. Sign in again', 'and a quiet line says why, with Sign in again');
      t.ok(g.unsent.length === 1 && g.unsent[0].upload && g.unsent[0].note === DEVICE_NOTE && g.toggles === 0, `the kept scene's card says Not uploaded and offers Upload to Projects; no owner's switches (${JSON.stringify(g)})`);
      // The scene was saved to its project once, but this save did not go
      // up: its In progress card is as it always was, not put away.
      t.ok(/^Study \d/.test((await inProgressTitle(owner)) ?? ''), 'and the In progress card stays, as it was');
      await gallery();
      t.eq(await owner.evaluate(() => document.querySelector('.landing__notice')?.textContent ?? null), null, 'the line is said once, not on every visit');
      await clearNotices(owner);
      await owner.click('.card--library .card__upload');
      notice = await failedNotice(owner);
      t.ok(notice?.text === 'Your sign-in has expired. The scene stays on this device.' && notice.buttons.includes('Sign in again'), `Upload to Projects on the card says the same, and leaves the card (${JSON.stringify(notice)})`);
      t.eq(await owner.evaluate(() => document.querySelectorAll('.card__upload').length), 1, 'the card still offers the upload');

      // Sign in again from Sculpt: through /admin/login and back, scene and all.
      await sculpt(asExpired);
      await owner.evaluate(() => window.__sculpt.session.addPrimitive('cube')); // newer than any autosave write
      await clearNotices(owner);
      await chooseFile(owner, 'Save to library');
      notice = await failedNotice(owner);
      copies = await shelf(owner);
      t.ok(copies.filter((c) => c.unsent).length === 1 && copies.find((c) => c.unsent)?.objects === 4, `a second try replaces the copy rather than adding a card (${JSON.stringify(copies)})`);
      await owner.evaluate(() => {
        window.__beforeSignIn = true;
        [...document.querySelectorAll('.file-menu__progress[data-state="failed"] button')].find((b) => b.textContent === 'Sign in again').click();
      });
      await owner.waitForFunction(() => !window.__beforeSignIn && !!window.__sculpt, null, { timeout: 90_000 });
      await owner.waitForFunction(asOwner, null, { timeout: 30_000 }).catch(() => {});
      t.eq(logins.join(', '), `/admin/login?next=${encodeURIComponent('/?sculpt=1&q=low&start=sphere')}`, 'Sign in again goes to /admin/login, told to come back here');
      s = await scene();
      t.ok(s.objects === 4 && s.link === id && s.unsent === copies.find((c) => c.unsent)?.key, `after the round trip the scene is back, the cube made just before included, with its link and its copy (${JSON.stringify(s)})`);
      t.eq(dialogs.join(' | '), '', 'and nothing was asked on the way: the autosave held everything');
      t.ok(await owner.evaluate(asOwner), 'signed in again, the publish forms are back');

      made = projectCount();
      await chooseFile(owner, 'Save to library');
      end = await savedToast(owner);
      copies = await shelf(owner);
      s = await scene();
      t.ok(end.state === 'done' && projectCount() === made && fake.projects.get(id).scene?.objects === 4, `the next save updates ${id} in place, four objects now ("${end.text}")`);
      t.ok(copies.length === 1 && copies[0].key === id && !copies[0].unsent && s.unsent === null && !s.work, `and the copy left on the shelf is gone, its place taken by the project's (${JSON.stringify(copies)})`);

      // No network at all: the worker's answer stands, and the save stays here.
      await owner.evaluate(() => window.__sculpt.persist.flush());
      t.ok(/owner@example\.com/.test((await cachedProbe(owner)) ?? ''), 'the worker holds the renewed sign-in');
      await ctx.setOffline(true);
      fake.opts.offline = true;
      const asked = fake.calls.length;
      await sculpt(asOwner);
      const probed = fake.calls.slice(asked).filter((c) => c.path === '/admin/api/whoami').length;
      t.ok(probed > 0 && (await owner.evaluate(() => !!navigator.serviceWorker.controller)), `offline, the probe's request fails (${probed} tried) and the worker answers from its copy`);
      const offline = await fileItems(owner);
      t.eq(offline.find((i) => i.label === 'Save to library')?.hint, `Updates "${fake.projects.get(id).title}" in Projects`, 'offline, the cached sign-in keeps the owner\'s Save to library and the publish forms');
      await owner.evaluate(() => window.__sculpt.session.addPrimitive('cylinder'));
      await clearNotices(owner);
      await chooseFile(owner, 'Save to library');
      notice = await failedNotice(owner);
      t.ok(notice?.text === 'No connection. Saved on this device; use Upload to Projects when you are online.' && !notice.buttons.includes('Sign in again'), `the notice says there is no connection and the scene is on the device (${JSON.stringify(notice)})`);
      copies = await shelf(owner);
      t.ok(copies.some((c) => c.unsent && c.objects === 5 && c.uploadTo === id), `kept as Not uploaded, for ${id} (${JSON.stringify(copies)})`);

      // Back online, the card sends it to the project it was for.
      await owner.evaluate(() => window.__sculpt.persist.flush());
      await ctx.setOffline(false);
      fake.opts.offline = false;
      await gallery();
      made = projectCount();
      await owner.click('.card--library:not(.card--scene) .card__upload');
      await owner.waitForSelector('.card--library.card--uploaded', { timeout: 30_000 }).catch(() => {});
      t.ok(projectCount() === made && fake.projects.get(id).scene?.objects === 5, `online again, Upload to Projects on the card updates ${id} in place (${fake.projects.get(id).scene?.objects} objects)`);
      t.ok((await chips()).includes('Projects') && !(await owner.evaluate(() => document.querySelector('.landing__notice'))), `and the gallery is the owner's again (${await chips()})`);
      t.ok(!errors.length, `no page errors in the owner's context${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    } finally {
      await ctx.close();
      if (flagWas === undefined) delete process.env[flag];
      else process.env[flag] = flagWas;
    }
  },

  // Templates (docs/accounts.md §5): what the public list now holds. Each
  // card is badged Template. A model or a timelapse plays in the viewer;
  // a scene opens in Sculpt as a copy belonging to no project, kept on no
  // shelf, so Save to library downloads it for a guest and makes the
  // owner a new project, never saving over the template. The card asks
  // before the copy replaces work here, and Sculpt does not ask again;
  // followed by its address, Sculpt asks. A template named on the files
  // host has its picture asked for with CORS and its file fetched from
  // there. The owner sees the templates beside their own work, those off
  // the gallery too, whose copy comes through the owner's routes; the
  // Projects page has a Template switch beside Private, each showing what
  // the server answered, and Open in Sculpt there opens the template
  // itself, as before. Then the build: the worker sends the sign-in
  // ceremonies, the account and a member's files to the network every
  // time, keeps the files host's thumbnails as it keeps this site's, and
  // the policy names the files hosts.
  async templates(page, base, t) {
    const browser = page.context().browser();
    const viewport = { width: 1280, height: 800 };
    // A scene to serve, three objects packed as Sculpt packs one, and a picture.
    await openSculpt(page, base, '&q=low');
    const made = await page.evaluate(async () => {
      const s = window.__sculpt;
      s.session.addPrimitive('capsule');
      s.session.addPrimitive('torus');
      const u8 = new Uint8Array(await s.file.pack());
      let bin = '';
      for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
      const c = document.createElement('canvas');
      c.width = 8;
      c.height = 10;
      const g = c.getContext('2d');
      g.fillStyle = '#c8a27a';
      g.fillRect(0, 0, 8, 10);
      return {
        bozz: btoa(bin),
        jpeg: c.toDataURL('image/jpeg').split(',')[1],
        objects: s.session.getMeshes().length,
        tris: s.session.getMeshes().reduce((n, m) => n + m.getNbTriangles(), 0),
      };
    });
    const bozz = Buffer.from(made.bozz, 'base64');
    const jpeg = Buffer.from(made.jpeg, 'base64');
    const fake = fakeProjects();
    const sceneProject = (p) => fake.add({ mode: 'scene', file: bozz, thumb: jpeg, scene: { objects: made.objects, tris: made.tris, bytes: bozz.length }, ...p });
    sceneProject({ id: 'tpl-scene', title: 'Clay study', visibility: 'public' });
    sceneProject({ id: 'tpl-files', title: 'Hand study', visibility: 'public', mediaOrigin: FILES });
    sceneProject({ id: 'tpl-hidden', title: 'Old study', visibility: 'private', template: true });
    sceneProject({ id: 'own-scene', title: 'My scene', visibility: 'private' });
    fake.add({ id: 'tpl-reel', title: 'Bust reel', mode: 'timelapse', visibility: 'public', frameCount: 3, thumb: jpeg });
    fake.add({ id: 'tpl-model', title: 'Torso', mode: 'model', visibility: 'public', frameCount: 1, thumb: jpeg });

    /** Every GET since `from`, the files host's with its origin. */
    const fetched = (from) => fake.calls.slice(from).filter((c) => c.method === 'GET').map((c) => `${c.origin === FILES ? FILES : ''}${c.path}`);
    /** The gallery's server cards: the scenes, and what plays in the viewer. */
    const cardsOf = (pg) =>
      pg.evaluate(() => {
        const badges = (el) => [...el.querySelectorAll('.card__badge')].map((b) => b.textContent).join();
        const picture = (el) => {
          const img = el.querySelector('.card__img');
          return img ? { src: img.getAttribute('src'), cors: img.getAttribute('crossorigin'), width: img.naturalWidth } : null;
        };
        const vis = (el) => el.querySelector('.card__vis')?.title ?? null;
        return {
          scenes: Object.fromEntries(
            [...document.querySelectorAll('.card--scene')].map((c) => [
              c.dataset.project,
              { badges: badges(c), href: c.querySelector('.card__thumb').getAttribute('href'), img: picture(c), vis: vis(c) },
            ]),
          ),
          played: Object.fromEntries(
            [...document.querySelectorAll('a.card[href^="?tl="], .card--owned')].map((c) => [
              c.dataset.project ?? new URLSearchParams(c.getAttribute('href')).get('tl'),
              { badges: badges(c), kind: c.querySelector('.card__meta .badge')?.textContent ?? null, vis: vis(c) },
            ]),
          ),
        };
      });
    const contexts = [];
    try {
      // --- a guest: Access answers every owner route with its login ---------
      const guestCtx = await browser.newContext({ viewport, serviceWorkers: 'block' });
      contexts.push(guestCtx);
      const asked = [];
      await guestCtx.route(fake.serves, (route) => {
        const u = new URL(route.request().url());
        if (!u.pathname.startsWith('/admin/')) return fake.handle(route);
        if (u.pathname !== '/admin/api/whoami') asked.push(`${route.request().method()} ${u.pathname}`);
        return route.fulfill({ status: 302, headers: { location: ACCESS_LOGIN } });
      });
      const guest = await guestCtx.newPage();
      const errors = [];
      guest.on('pageerror', (e) => errors.push(String(e)));
      const dialogs = [];
      let answer = true;
      guest.on('dialog', (d) => {
        dialogs.push(d.message());
        void (answer ? d.accept() : d.dismiss());
      });
      await guest.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await guest.waitForSelector('.card--scene[data-project="tpl-files"]', { timeout: 30_000 });
      await guest.waitForSelector('a.card[href="?tl=tpl-model"]', { timeout: 30_000 });
      await guest
        .waitForFunction(() => document.querySelector('.card--scene[data-project="tpl-files"] .card__img')?.naturalWidth > 0, null, { timeout: 15_000 })
        .catch(() => {});
      const g = await cardsOf(guest);
      const tplScene = g.scenes['tpl-scene'];
      const tplFiles = g.scenes['tpl-files'];
      t.eq(Object.keys(g.scenes).sort().join(), 'tpl-files,tpl-scene', "a guest's gallery lists the scene templates, and nothing private or off the gallery");
      t.ok(
        tplScene?.badges === 'Scene,Template' && tplScene.href === '/?sculpt=1&template=tpl-scene' && !tplScene.vis,
        `a scene template is badged Template and opens in Sculpt as a copy (${JSON.stringify(tplScene)})`,
      );
      t.ok(
        g.played['tpl-reel']?.badges === 'Template' && g.played['tpl-reel'].kind === 'timelapse' && g.played['tpl-model']?.badges === 'Template' && g.played['tpl-model'].kind === 'model',
        `the timelapse and the model templates play in the viewer, badged Template too (${JSON.stringify(g.played)})`,
      );
      t.ok(tplScene?.img?.src.startsWith('/media/tpl-scene/thumb.jpg?v=') && tplScene.img.cors === null, `a template's picture comes off this site's open route, under its base (${tplScene?.img?.src})`);
      t.ok(
        tplFiles?.img?.src.startsWith(`${FILES}/m/tpl-files/thumb.jpg?v=`) && tplFiles.img.cors === 'anonymous' && tplFiles.img.width > 0,
        `named on the files host, the picture is asked for there, with CORS, and shows (${JSON.stringify(tplFiles?.img)})`,
      );

      // Opened from its card with nothing here to lose: a copy, asked nothing.
      let mark = fake.calls.length;
      dialogs.length = 0;
      await guest.click('.card--scene[data-project="tpl-scene"] .card__thumb');
      await guest.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
      await guest.waitForTimeout(250);
      let st = await bootState(guest);
      t.ok(
        st.objects === made.objects && st.link === null && !/template=/.test(st.search) && !dialogs.length,
        `a guest's tap on a scene template opens a copy, linked to no project, and asks nothing with no work here (${st.objects} objects, link ${JSON.stringify(st.link)}, "${st.search}")`,
      );
      t.ok(
        fetched(mark).includes('/api/projects/tpl-scene') && fetched(mark).includes('/media/tpl-scene/scene.bozz'),
        `from the public manifest and the file under its base (${fetched(mark).join(', ')})`,
      );
      t.ok(!st.toast && !st.failed.length, `with no notice${st.toast ? ` (said "${st.toast}")` : ''}`);
      t.eq(JSON.stringify(await shelf(guest)), '[]', 'nothing of it is kept on the device shelf');
      t.eq(await guest.evaluate(() => window.__sculpt.fileActions.hasWork()), false, 'and untouched it is no work to lose: the template is where it was');
      // A guest has no Save to library (it is there signed in only): Save file downloads the copy.
      const guestItems = (await fileItems(guest)).map((i) => i.label);
      const [download] = await Promise.all([guest.waitForEvent('download', { timeout: 30_000 }), chooseFile(guest, 'Save file')]);
      const read = await readBozz(guest, readFileSync(await download.path()));
      t.ok(
        !guestItems.includes('Save to library') && /^sculpt-\d{8}-\d{4}\.bozz$/.test(download.suggestedFilename()) && read.objects === made.objects,
        `Save file downloads the copy for a guest, as for any new scene, and there is no Save to library (${download.suggestedFilename()}, ${read.objects} objects)`,
      );

      // With work here, the card asks, and Sculpt does not ask again.
      await guest.evaluate(() => window.__sculpt.session.addPrimitive('cube'));
      await guest.evaluate(() => window.__sculpt.persist.flush());
      await guest.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await guest.waitForSelector('.card--scene[data-project="tpl-files"] .card__thumb', { timeout: 30_000 });
      mark = fake.calls.length;
      dialogs.length = 0;
      await guest.click('.card--scene[data-project="tpl-files"] .card__thumb');
      await guest.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
      await guest.waitForTimeout(250);
      st = await bootState(guest);
      t.eq(dialogs.join(' | '), 'Open a copy of "Hand study"? Your work in progress will be replaced.', 'with work here, the card asks first, and Sculpt does not ask again');
      t.ok(st.objects === made.objects && st.link === null, `the copy opens (${st.objects} objects)`);
      t.ok(fetched(mark).includes(`${FILES}/m/tpl-files/scene.bozz`), `a template named on the files host is fetched from there (${fetched(mark).join(', ')})`);

      // Followed by its address, Sculpt asks: No keeps the work, Yes opens the copy.
      await guest.evaluate(() => window.__sculpt.session.addPrimitive('cube'));
      await guest.evaluate(() => window.__sculpt.persist.flush());
      answer = false;
      dialogs.length = 0;
      await openSculpt(guest, base, '&q=low&template=tpl-scene');
      st = await bootState(guest);
      t.eq(dialogs.join(' | '), 'Open a copy of "Clay study"? The work in progress on this device will be replaced.', 'followed by its address, Sculpt asks before the copy replaces the work here');
      t.ok(st.objects === made.objects + 1 && !/template=/.test(st.search), `No: the work in progress boots instead, and the link leaves the address (${st.objects} objects, "${st.search}")`);
      answer = true;
      dialogs.length = 0;
      await openSculpt(guest, base, '&q=low&template=tpl-scene');
      st = await bootState(guest);
      t.ok(dialogs.length === 1 && st.objects === made.objects && st.link === null, `Yes: the copy opens (${st.objects} objects)`);
      // In the autosave now, rather than after its grace, so the boots below come back to it.
      await guest.evaluate(() => window.__sculpt.persist.flush());

      // Not an id, and not a guest's to copy.
      dialogs.length = 0;
      await openSculpt(guest, base, '&q=low&template=..%2Fx');
      st = await bootState(guest);
      t.ok(!dialogs.length && !/template=/.test(st.search) && st.objects === made.objects && !st.failed.length, `template=../x opens nothing, asks nothing, and leaves the address (${st.objects} objects)`);
      await openSculpt(guest, base, '&q=low&template=tpl-hidden');
      st = await bootState(guest);
      t.ok(
        st.failed.includes('Could not open that template: Not found. It may have been deleted, or taken off the gallery.') && !dialogs.length && st.objects === made.objects,
        `a template off the gallery opens nothing for a guest, and Sculpt says so (${st.failed.join(' | ')})`,
      );
      t.eq(asked.join(', '), '', "a guest's copies ask nothing of the owner's routes but who is signed in");
      t.ok(!errors.length, `no page errors in the guest's context${errors.length ? `: ${errors.join(' | ')}` : ''}`);

      // --- the owner --------------------------------------------------------
      const ownerCtx = await browser.newContext({ viewport, serviceWorkers: 'block' });
      contexts.push(ownerCtx);
      // A refusal to answer the next write with, as the Functions word theirs.
      let refusal = null;
      await ownerCtx.route(fake.serves, (route) => {
        if (!refusal || route.request().method() === 'GET') return fake.handle(route);
        const { status, error } = refusal;
        refusal = null;
        return route.fulfill({ status, contentType: 'application/json', body: JSON.stringify({ error }) });
      });
      const owner = await ownerCtx.newPage();
      const ownerErrors = [];
      owner.on('pageerror', (e) => ownerErrors.push(String(e)));
      const ownerDialogs = [];
      owner.on('dialog', (d) => {
        ownerDialogs.push(d.message());
        void d.accept();
      });
      await owner.goto(`${base}/`, { waitUntil: 'domcontentloaded' });
      await owner.waitForSelector('.card--scene[data-project="own-scene"]', { timeout: 30_000 });
      await owner.waitForSelector('.card--owned[data-project="tpl-model"]', { timeout: 30_000 });
      const o = await cardsOf(owner);
      t.ok(
        o.scenes['tpl-scene']?.badges === 'Scene,Template' && o.scenes['tpl-scene'].href === '/?sculpt=1&template=tpl-scene' &&
          o.scenes['tpl-hidden']?.badges === 'Scene,Template,Private' && o.scenes['tpl-hidden'].href === '/?sculpt=1&template=tpl-hidden' &&
          o.scenes['own-scene']?.badges === 'Scene,Private' && o.scenes['own-scene'].href === '/?sculpt=1&project=own-scene',
        `the owner's gallery has the templates, those off the gallery too, opening as copies, and the owner's own scene opening as itself (${JSON.stringify(o.scenes)})`,
      );
      t.ok(o.played['tpl-reel']?.badges === 'Template' && o.played['tpl-model']?.badges === 'Template', `the published templates are badged Template for the owner too (${JSON.stringify(o.played)})`);
      t.ok(
        [...Object.values(o.scenes), ...Object.values(o.played)].every((c) => /Public: a template/.test(c.vis ?? '')),
        `each Private switch says that Public makes a template (${o.scenes['own-scene']?.vis})`,
      );

      // The owner's copy of a template, saved to the library: a new project.
      mark = fake.calls.length;
      await owner.click('.card--scene[data-project="tpl-scene"] .card__thumb');
      await owner.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
      await owner.waitForFunction(() => [...document.querySelectorAll('.gallery-form__fields')].some((f) => !f.hidden), null, { timeout: 30_000 });
      st = await bootState(owner);
      t.ok(st.objects === made.objects && st.link === null && !ownerDialogs.length, `the owner's tap on a template opens a copy too, linked to nothing (${st.objects} objects, link ${JSON.stringify(st.link)})`);
      t.ok(!fake.calls.slice(mark).some((c) => c.path.startsWith('/admin/api/projects/tpl-scene')), 'through the public routes, as anyone gets one');
      t.eq(JSON.stringify(await shelf(owner)), '[]', 'and with no copy on the device shelf');
      const ownerLib = (await fileItems(owner)).find((i) => i.label === 'Save to library');
      t.eq(ownerLib?.hint, 'Uploads to Projects, as a private scene', 'Save to library offers a new private scene, as for any new one');
      mark = fake.calls.length;
      await chooseFile(owner, 'Save to library');
      const end = await savedToast(owner);
      const creates = fake.calls.slice(mark).filter((c) => c.method === 'POST' && c.path === '/admin/api/projects').map((c) => fake.body(c.body));
      const sentToTemplate = fake.calls.slice(mark).filter((c) => c.method !== 'GET' && c.path.startsWith('/admin/api/projects/tpl-scene'));
      const link = (await bootState(owner)).link;
      t.ok(
        end.state === 'done' && creates.length === 1 && creates[0].mode === 'scene' && !sentToTemplate.length,
        `it makes the owner a new project, and nothing is sent to the template ("${end.text}")`,
      );
      t.ok(
        !!link && link.id !== 'tpl-scene' && fake.projects.get(link.id)?.scene?.objects === made.objects && fake.projects.get('tpl-scene').file.equals(bozz),
        `the copy now belongs to ${link?.id}, and the template is as it was`,
      );

      // A template off the gallery: its copy comes through the owner's routes.
      // There is work in progress to lose: the scene saved to the library is
      // synced, and the autosave may or may not still hold it, so one more
      // object makes it certain.
      await owner.evaluate(async () => {
        window.__sculpt.session.addPrimitive('cube');
        window.__sculpt.persist.markDirty();
        await window.__sculpt.persist.flush();
      });
      mark = fake.calls.length;
      ownerDialogs.length = 0;
      await openSculpt(owner, base, '&q=low&template=tpl-hidden');
      st = await bootState(owner);
      t.ok(
        st.objects === made.objects && st.link === null && ownerDialogs.join(' | ') === 'Open a copy of "Old study"? The work in progress on this device will be replaced.',
        `a template off the gallery opens as a copy for the owner, asked first (${ownerDialogs.join(' | ')})`,
      );
      t.ok(
        fetched(mark).includes('/admin/api/projects/tpl-hidden') && fetched(mark).includes('/admin/api/media/tpl-hidden/scene.bozz'),
        `through the owner's routes, the public one having said not found (${fetched(mark).join(', ')})`,
      );
      // The owner's own project is not a template, whoever sends its id there.
      await owner.evaluate(() => window.__sculpt.persist.flush());
      ownerDialogs.length = 0;
      await openSculpt(owner, base, '&q=low&template=own-scene');
      st = await bootState(owner);
      t.ok(
        st.failed.includes('Could not open that template: Not found. It may have been deleted, or taken off the gallery.') && !ownerDialogs.length && st.objects === made.objects,
        `the owner's own project is no template to copy by that address (${st.failed.join(' | ')})`,
      );

      // The Projects page: the Template switch beside Private.
      await owner.goto(`${base}/admin/`, { waitUntil: 'domcontentloaded' });
      await owner.waitForSelector('.admin-row[data-project="own-scene"]', { timeout: 30_000 });
      const rowsOf = () =>
        owner.evaluate(() =>
          Object.fromEntries(
            [...document.querySelectorAll('.admin-row')].map((r) => {
              const img = r.querySelector('.admin-row__img');
              return [
                r.dataset.project,
                {
                  priv: r.querySelector('.admin-row__vis input').checked,
                  tpl: r.querySelector('.admin-row__tpl input')?.checked ?? null,
                  busy: r.querySelector('.admin-row__tpl input')?.disabled ?? null,
                  open: r.querySelector('.admin-row__open')?.getAttribute('href') ?? null,
                  img: img ? { src: img.getAttribute('src'), cors: img.getAttribute('crossorigin') } : null,
                  hint: r.querySelector('.admin-row__tpl')?.title ?? '',
                },
              ];
            }),
          ),
        );
      let rows = await rowsOf();
      t.ok(
        rows['tpl-scene']?.tpl === true && rows['tpl-scene'].priv === false &&
          rows['tpl-hidden']?.tpl === true && rows['tpl-hidden'].priv === true &&
          rows['own-scene']?.tpl === false && rows[link?.id]?.tpl === false,
        `each row has a Template switch beside Private, on for the templates (${JSON.stringify(rows)})`,
      );
      t.ok(/template/i.test(rows['own-scene']?.hint ?? ''), `the switch says what a template is ("${rows['own-scene']?.hint}")`);
      t.eq(rows['tpl-scene']?.open, '/?sculpt=1&project=tpl-scene&from=owner', 'Sculpt on its row opens the template itself, through the owner\'s routes, and Close goes back to Owner tools');
      t.ok(
        rows['tpl-files']?.img?.src.startsWith(`${FILES}/m/tpl-files/thumb.jpg?v=`) && rows['tpl-files'].img.cors === 'anonymous',
        `a picture on the files host is asked for with CORS here too (${JSON.stringify(rows['tpl-files']?.img)})`,
      );
      /** Tap a row's switch, and wait for the server's answer to land. */
      const flip = async (id, which) => {
        const from = fake.calls.length;
        await owner.click(`.admin-row[data-project="${id}"] .admin-row__${which} input`);
        for (let i = 0; i < 100 && fake.calls.length === from; i++) await owner.waitForTimeout(50);
        await owner.waitForFunction((pid) => !document.querySelector(`.admin-row[data-project="${pid}"] .admin-row__tpl input`).disabled, id, { timeout: 10_000 }).catch(() => {});
        return fake.calls.slice(from);
      };
      let sent = await flip('own-scene', 'tpl');
      rows = await rowsOf();
      let post = sent.find((c) => c.method === 'POST' && c.path === '/admin/api/projects/own-scene/template');
      t.ok(
        !!post && fake.body(post.body).template === true && fake.projects.get('own-scene').template === true && rows['own-scene'].tpl && rows['own-scene'].priv,
        `the Template switch makes the owner's project a template through its own route; private still, it is off the gallery (${post ? post.body : 'no call'})`,
      );
      sent = await flip('tpl-reel', 'tpl');
      rows = await rowsOf();
      post = sent.find((c) => c.method === 'POST' && c.path === '/admin/api/projects/tpl-reel/template');
      t.ok(
        !!post && fake.body(post.body).template === false && rows['tpl-reel'].tpl === false && rows['tpl-reel'].priv === true,
        `switched off, the template is the owner's again, and Private follows the server's answer (${JSON.stringify(rows['tpl-reel'])})`,
      );
      refusal = { status: 500, error: 'The switch failed' };
      ownerDialogs.length = 0;
      await flip('tpl-model', 'tpl');
      for (let i = 0; i < 40 && !ownerDialogs.length; i++) await owner.waitForTimeout(100);
      rows = await rowsOf();
      t.ok(
        ownerDialogs[0] === 'Could not change whether "Torso" is a template The switch failed' && rows['tpl-model'].tpl === true && fake.projects.get('tpl-model').template === true,
        `a refusal says the server's words and puts the switch back (${ownerDialogs.join(' | ')})`,
      );
      t.ok(!ownerErrors.length, `no page errors in the owner's context${ownerErrors.length ? `: ${ownerErrors.join(' | ')}` : ''}`);
    } finally {
      for (const c of contexts) await c.close();
    }

    // --- the build ----------------------------------------------------------
    const dist = resolve('dist');
    const sw = workerRoutes(dist);
    const never = ['/api/auth/passkey/options', '/api/auth/email/verify?flow=1', '/api/me/account', '/api/me/account/email', '/api/me/media/p-abc/scene.bozz', '/api/me/media/p-abc/thumb.jpg?v=2'];
    const notNetworkOnly = never.filter((u) => sw.routeFor(u)?.handler !== 'NetworkOnly');
    t.ok(!notNetworkOnly.length, `the built worker sends the sign-in ceremonies, the account and a member's files to the network, before any rule that keeps${notNetworkOnly.length ? `: not ${notNetworkOnly.join(', ')}` : ''}`);
    const thumbs = ['/m/tpl/thumb.jpg?v=1', '/media/tpl/thumb.jpg?v=1', `${FILES}/m/tpl/thumb.jpg?v=1`, `${FILES}/m/tpl/thumb.jpg`];
    const notThumbs = thumbs.filter((u) => sw.routeFor(u)?.cache !== 'bozzetto-thumbs');
    t.ok(!notThumbs.length, `it keeps the thumbnails of /media and /m/ here and the files host's /m/${notThumbs.length ? `: not ${notThumbs.join(', ')}` : ''}`);
    const untouched = [
      '/admin/api/media/p/thumb.jpg?v=1',
      '/media/tpl/scene.bozz?v=1',
      '/m/tpl/scene.bozz?v=1',
      `${FILES}/m/tpl/scene.bozz?v=1`,
      `${FILES}/m/tpl/frames/sd/0000.glb?v=1`,
      `${FILES}/media/tpl/thumb.jpg`,
      'https://elsewhere.example/m/tpl/thumb.jpg',
      `https://elsewhere.example/?next=${FILES}/m/tpl/thumb.jpg`,
    ];
    const kept = untouched.filter((u) => sw.routeFor(u) !== null);
    t.ok(!kept.length, `and nothing else of theirs, nor another host's${kept.length ? `: ${kept.map((u) => `${u} (${JSON.stringify(sw.routeFor(u))})`).join(', ')}` : ''}`);
    const lists = { '/api/projects': 'bozzetto-projects', '/api/projects/tpl': 'bozzetto-projects', '/admin/api/projects': 'bozzetto-owner-projects', '/admin/api/whoami': 'bozzetto-whoami' };
    const moved = Object.entries(lists).filter(([u, cache]) => sw.routeFor(u)?.cache !== cache);
    t.ok(!moved.length, `the lists and the sign-in are kept where they were${moved.length ? `: not ${moved.map(([u]) => u).join(', ')}` : ''}`);
    const policy = readFileSync(join(dist, '_headers'), 'utf8').match(/^\s*Content-Security-Policy-Report-Only:\s*(.+)$/m)?.[1] ?? '';
    const directive = (name) => policy.split(';').map((d) => d.trim().split(/\s+/)).find(([n]) => n === name)?.slice(1) ?? [];
    const hosts = ['https://files.vidarrapp.se', 'https://files-staging.vidarrapp.se'];
    t.ok(
      hosts.every((h) => directive('connect-src').includes(h) && directive('img-src').includes(h)),
      `the policy lets pages and the worker fetch from the files hosts and show their pictures (connect-src ${directive('connect-src').join(' ')}; img-src ${directive('img-src').join(' ')})`,
    );
    t.ok(!hosts.some((h) => [...directive('media-src'), ...directive('script-src'), ...directive('default-src')].includes(h)), 'and nothing more: media-src, script-src and default-src name neither');
  },

  // Typed values on sliders (owner request, after Maya). A double-click
  // turns a slider into a number field where it stands, holding the value
  // and selected, with a numeric keyboard on an iPad; Enter or leaving it
  // commits, Esc keeps what was there. A value past the travel is applied
  // as typed: the thumb pins at that end, the row prints the value, and so
  // does the drag bubble; the next drag moves from the pinned thumb. The
  // quantity's own limits still hold. The DoF Focus slider lets go of a
  // tap-to-focus lock when it moves, which the first press of a double-click
  // did; the field puts the lock back, so Esc leaves it. And a typed look
  // rides the scene file.
  async typedValues(page, base, t) {
    await openForInput(page, base);
    const dev = await devices(page);
    const empty = await emptySpot(page);
    t.ok(await openPanel(page, 'Render'), 'the Render panel opens');
    // Present's Lighting tab holds the picked light's rows alone (the Environment light is the Scene tab's).
    const intensity = () => sliderRow(page, 'Render', 'Intensity', 0);
    let row = await intensity();
    t.ok(row && row.min === 0 && row.max === 5 && row.thumb === 3, `the key's Intensity runs 0..5 and sits at 3 (${row?.min}..${row?.max}, ${row?.thumb})`);

    await page.mouse.dblclick(...row.at);
    row = await intensity();
    t.ok(
      !row.shown && row.field?.focused && row.field.selected && row.field.value === '3' && row.field.inputMode === 'decimal',
      `a double-click puts a focused number field in its place, holding 3, selected, with a decimal keyboard (${JSON.stringify(row.field)})`,
    );
    t.eq((await keyLight(page)).intensity, 3, 'and the presses that opened it left the light as it was');
    t.ok(
      await page.evaluate(() => document.querySelector('.slider-field').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))),
      'the field keeps its own context menu (cut and paste)',
    );
    await typeValue(page, '7.5');
    row = await intensity();
    let key = await keyLight(page);
    t.ok(
      row.shown && !row.field && key.intensity === 7.5 && row.thumb === 5 && row.readout === '7.5',
      `Enter applies 7.5, past the travel: the thumb pins at 5 and the row says 7.5 (light ${key.intensity}, thumb ${row.thumb}, readout ${row.readout})`,
    );
    // Pressed at the pinned end, the bubble prints the value itself. A press on the row is a
    // scrub (a finger's, and this page's pointer is coarse): the bubble comes with the first sideways move.
    const [ex, ey] = [row.maxEnd[0] - 40, row.maxEnd[1]];
    await page.mouse.move(ex, ey);
    await page.mouse.down();
    await page.mouse.move(ex + 14, ey, { steps: 3 });
    const bubble = await page.evaluate(() => document.querySelector('.slider-bubble')?.textContent ?? null);
    await page.mouse.up();
    t.ok(bubble === '7.5' && (await keyLight(page)).intensity === 7.5, `a press there shows 7.5 in the bubble and moves nothing (${bubble})`);
    // Two presses on one spot inside 350 ms are a double-click, so the
    // drag waits out the one before it.
    await page.waitForTimeout(450);
    await page.mouse.move(ex, ey);
    await page.mouse.down();
    await page.mouse.move(ex - 60, ey, { steps: 4 });
    await page.mouse.up();
    row = await intensity();
    key = await keyLight(page);
    t.ok(key.intensity < 5 && key.intensity === row.thumb && Math.abs(parseFloat(row.readout) - key.intensity) < 0.06, `a drag from there moves within the travel again, and the row says the value (${key.intensity}, readout ${row.readout})`);

    const before = key.intensity;
    await page.mouse.dblclick(...row.at);
    await typeValue(page, '1.2', 'Escape');
    row = await intensity();
    t.ok(!row.field && row.shown && (await keyLight(page)).intensity === before, `Esc closes the field and keeps ${before}`);
    await page.mouse.dblclick(...row.at);
    await typeValue(page, '-3');
    row = await intensity();
    t.ok((await keyLight(page)).intensity === 0 && row.thumb === 0 && parseFloat(row.readout) === 0, 'below zero is held at zero: an intensity has nothing less');
    await page.mouse.dblclick(...row.at);
    await typeValue(page, '0,25');
    t.eq((await keyLight(page)).intensity, 0.25, 'a comma reads as the decimal point');
    let az = await sliderRow(page, 'Render', 'Azimuth');
    await page.mouse.dblclick(...az.at);
    await typeValue(page, '200');
    az = await sliderRow(page, 'Render', 'Azimuth');
    key = await keyLight(page);
    t.ok(key.azimuth === -160 && az.thumb === -160, `an angle wraps: 200 degrees is -160 (${key.azimuth})`);

    // The keys typed are the field's, not hotkeys.
    const sym = () => page.evaluate(() => window.__sculpt.session.getSymmetry());
    const symBefore = await sym();
    await page.mouse.dblclick(...(await intensity()).at);
    await typeValue(page, 'x', 'Escape');
    t.eq(await sym(), symBefore, 'an x typed into the field leaves symmetry alone');
    // A press anywhere else blurs it (touchGuards), which commits.
    await page.mouse.dblclick(...(await intensity()).at);
    await page.keyboard.type('2.5');
    await dev.penDrag([empty, empty]);
    row = await intensity();
    t.ok(
      !row.field && (await keyLight(page)).intensity === 2.5 && (await page.evaluate(() => document.activeElement === document.body)),
      'a pen press on the canvas blurs the field, which commits it',
    );
    await doubleTap(dev, (await intensity()).at);
    row = await intensity();
    t.ok(row.field?.focused && row.field.value === '2.5', `a double-tap with a finger opens it too (${JSON.stringify(row.field)})`);
    await typeValue(page, '4');
    t.eq((await keyLight(page)).intensity, 4, 'and Enter applies what was typed');
    const viaKey = await page.evaluate(() => {
      const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Lighting');
      const input = [...p.querySelectorAll('label.compact')].filter((r) => r.firstElementChild?.textContent === 'Intensity')[0].querySelector('input');
      input.focus();
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      const f = document.querySelector('.slider-field');
      return f && document.activeElement === f ? f.value : null;
    });
    t.eq(viaKey, '4', 'Enter on a focused slider opens its field as well');
    await page.keyboard.press('Escape');

    // DoF focus and its lock.
    await page.evaluate(() => {
      const v = window.__bozzetto;
      v.setDoF({ enabled: true });
      v.setDoF({ focusPoint: [0, 0, 0] });
      v.onDofChange?.();
    });
    const dof = () => page.evaluate(() => window.__bozzetto.getDoFState());
    let focus = await sliderRow(page, 'Render', 'Focus');
    await page.mouse.dblclick(...focus.at);
    let d = await dof();
    t.ok(!!d.focusPoint, 'with the Focus field up, the tap-to-focus lock still holds');
    await page.keyboard.press('Escape');
    d = await dof();
    t.ok(!!d.focusPoint && d.focus === 0.35, `Esc leaves the lock and the focus as they were (${d.focus}, lock ${!!d.focusPoint})`);
    focus = await sliderRow(page, 'Render', 'Focus');
    await page.mouse.dblclick(...focus.at);
    await typeValue(page, '1.4');
    d = await dof();
    focus = await sliderRow(page, 'Render', 'Focus');
    t.ok(!d.focusPoint && d.focus === 1.4 && focus.readout === '1.40', `a typed focus lets go of the lock, and may sit behind the subject (${d.focus}, ${focus.readout})`);
    await page.evaluate(() => {
      window.__bozzetto.setDoF({ enabled: false });
      window.__bozzetto.onDofChange?.();
    });

    // Packed past the travel, changed, opened: back as it was typed.
    await page.mouse.dblclick(...(await intensity()).at);
    await typeValue(page, '6.5');
    await page.evaluate(async () => {
      window.__typed = await window.__sculpt.file.pack();
      window.__bozzetto.lighting.setIntensity('key', 1);
    });
    await page.evaluate(() => window.__sculpt.file.open(window.__typed));
    row = await intensity();
    key = await keyLight(page);
    t.ok(key.intensity === 6.5 && row.thumb === 5 && row.readout === '6.5', `a typed 6.5 survives a scene pack and open, pinned, with its readout (${key.intensity}, ${row.readout})`);
  },

  // A brush size typed past the travel (owner request) is the brush's own,
  // like any size: kept as typed, the Tool panel's Size row pinned at 500
  // and saying so and the rail's nub at the top, still there after a tool
  // switch, and in the scene file. A size is held to a pixel at least. The
  // rail's tracks take a double-tap the same way, and the step keys move
  // down from a typed size rather than snapping it back to 500.
  async typedBrush(page, base, t) {
    await openForInput(page, base);
    const dev = await devices(page);
    await page.keyboard.press('3'); // Standard clay
    t.ok(await openPanel(page, 'Tool'), 'the Tool panel opens');
    const held = () => page.evaluate(() => window.__sculpt.input.getBrushRadius());
    const nub = () => page.evaluate(() => parseFloat(document.querySelector('.sculpt-slider[data-kind="size"] .sculpt-slider__nub').style.bottom));
    // World-scale size on real units: the slider steps a fifth of a
    // millimetre, and the field and the readout speak centimetres, so 800
    // steps is 16 cm, and the travel's 500 is 10.
    const cm = (steps) => String(Number((steps * 0.02).toFixed(2)));
    let row = await sliderRow(page, 'Tool', 'Size');
    const start = Math.round(await held());
    await page.mouse.dblclick(...row.at);
    row = await sliderRow(page, 'Tool', 'Size');
    t.ok(row.field?.focused && row.field.value === cm(start), `a double-click on Size opens its field at the brush's size in centimetres (${row.field?.value}, held ${start} steps)`);
    await typeValue(page, '16');
    row = await sliderRow(page, 'Tool', 'Size');
    t.ok(
      Math.round(await held()) === 800 && row.thumb === 500 && row.readout === '16.00 cm' && (await nub()) === 100,
      `16 cm is kept: the slider pins at 10 and says 16, the rail's nub sits at the top (${(await held()).toFixed(1)}, ${row.readout}, nub ${await nub()}%)`,
    );
    await page.keyboard.press('4'); // Inflate
    const inflate = Math.round(await held());
    await page.keyboard.press('3');
    row = await sliderRow(page, 'Tool', 'Size');
    t.ok(
      inflate === start && Math.round(await held()) === 800 && row.readout === '16.00 cm' && row.thumb === 500,
      `Inflate keeps its own size (${inflate}), and back on clay the 16 cm is still there (${(await held()).toFixed(1)}, ${row.readout})`,
    );
    await page.evaluate(async () => {
      window.__sized = await window.__sculpt.file.pack();
      window.__sculpt.input.setBrushRadius(60);
    });
    await page.evaluate(() => window.__sculpt.file.open(window.__sized));
    await page.keyboard.press('3');
    row = await sliderRow(page, 'Tool', 'Size');
    t.ok(Math.round(await held()) === 800 && row.readout === '16.00 cm', `it rides the scene file (${(await held()).toFixed(1)}, ${row.readout})`);
    await page.keyboard.press(']');
    t.eq(Math.round(await held()), 800, 'the larger-size key leaves a typed 16 cm alone');
    await page.keyboard.press('[');
    const stepped = await held();
    t.ok(stepped < 800 && stepped > 500, `the smaller-size key steps down from 16 cm, not from 10 (${stepped.toFixed(1)} steps)`);
    row = await sliderRow(page, 'Tool', 'Size');
    await page.mouse.dblclick(...row.at);
    await typeValue(page, '0');
    t.eq(Math.round(await held()), 1, 'a typed 0 is held to the least step, a fifth of a millimetre');

    // The edge fields show while the Tool panel is closed, which is when they are used.
    await page.evaluate(() => window.__sculpt.sculptPanel.setCollapsed(true));
    const track = (kind) =>
      page.evaluate((k) => {
        const r = document.querySelector(`.sculpt-slider[data-kind="${k}"]`).getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      }, kind);
    const floating = () =>
      page.evaluate(() => {
        const f = document.querySelector('.slider-field--float');
        return f && { value: f.value, focused: document.activeElement === f, mode: f.inputMode };
      });
    await doubleTap(dev, await track('size'));
    let field = await floating();
    t.ok(field?.focused && field.value === '0.02' && field.mode === 'decimal', `a double-tap on the rail's size track opens a field beside it, at the brush's size in centimetres (${JSON.stringify(field)})`);
    t.eq(Math.round(await held()), 1, 'and the taps themselves left the size alone');
    await typeValue(page, '2.4');
    t.ok(Math.round(await held()) === 120 && !(await floating()), 'what is typed there sizes the brush, and the field goes');
    // Clay's strength is a length (owner call, 2026-10-31): its field is in
    // centimetres, held to 50; a capped brush's (Flatten) is in percent.
    await doubleTap(dev, await track('strength'));
    field = await floating();
    const strengthCm = await page.evaluate(() => window.__sculpt.input.getBrushIntensity());
    t.ok(field?.focused && field.value === String(strengthCm) && strengthCm === 1.5, `clay's strength track's field is in centimetres (${field?.value}, ${strengthCm} cm)`);
    await typeValue(page, '150');
    t.eq(await page.evaluate(() => window.__sculpt.input.getBrushIntensity()), 50, 'and a strength in cm is held to 50 cm');
    await doubleTap(dev, await track('strength'));
    await typeValue(page, '4 mm');
    t.eq(await page.evaluate(() => window.__sculpt.input.getBrushIntensity()), 0.4, 'a strength typed in millimetres is read as such (4 mm, 0.4 cm)');
    await page.evaluate(() => window.__sculpt.input.setBrushIntensity(1.5));
    await page.keyboard.press('6'); // Flatten
    await doubleTap(dev, await track('strength'));
    field = await floating();
    const strength = Math.round((await page.evaluate(() => window.__sculpt.input.getBrushIntensity())) * 100);
    t.ok(field?.focused && field.value === String(strength), `a capped brush's strength track's field is in percent (${field?.value}, ${strength}%)`);
    await typeValue(page, '150');
    t.eq(await page.evaluate(() => window.__sculpt.input.getBrushIntensity()), 1, 'and a strength is held to 100%');
  },

  // The Armature panel's sliders take typed values as well. A part's size
  // typed past 200% is kept, pinned with its readout, and held to the
  // figure's own limit of 400%; it comes back with the saved armature, and
  // so does a light intensity typed in the Render panel, which used to
  // come back with the panel still showing the value from before the look.
  async typedArmature(page, base, t) {
    await openArmature(page, base);
    await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 30_000 });
    t.ok(await openPanel(page, 'Armature'), 'the Armature panel opens');
    await page.evaluate(() => window.__armature.select('upperarm.L'));
    const size = () => page.evaluate(() => window.__armature.armature.getProportions('upperarm.L').size);
    let row = await sliderRow(page, 'Armature', 'Size');
    t.ok(row && row.max === 2 && row.readout === '100%', `the upper arm's Size runs to 200% and reads 100% (${row?.max}, ${row?.readout})`);
    await page.mouse.dblclick(...row.at);
    row = await sliderRow(page, 'Armature', 'Size');
    t.eq(row.field?.value, '100', 'its field holds the percent the row shows');
    await typeValue(page, '300');
    row = await sliderRow(page, 'Armature', 'Size');
    t.ok((await size()) === 3 && row.thumb === 2 && row.readout === '300%', `300% is kept: the part is 3x, the thumb pinned, the row says 300% (${await size()}, ${row.readout})`);
    await page.mouse.dblclick(...row.at);
    await typeValue(page, '500');
    row = await sliderRow(page, 'Armature', 'Size');
    t.ok((await size()) === 4 && row.readout === '400%', `500% is held at the figure's 400% (${await size()}, ${row.readout})`);
    // No Render tab in Armature: the light is set through the viewer, as the Lighting tab's slider would.
    // The look is the page's: it is kept by the scene's look store (an input event is what asks it to), not the armature record.
    await page.evaluate(() => window.__bozzetto.lighting.setIntensity('key', 6));
    await page.evaluate(() => document.dispatchEvent(new Event('input', { bubbles: true })));
    await page.waitForTimeout(1800);
    await page.evaluate(() => window.__armature.save());

    await openArmature(page, base);
    await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 30_000 });
    await openPanel(page, 'Armature');
    await page.evaluate(() => window.__armature.select('upperarm.L'));
    row = await sliderRow(page, 'Armature', 'Size');
    t.ok((await size()) === 4 && row.readout === '400%' && row.thumb === 2, `after a reload the part is still 400%, pinned (${await size()}, ${row.readout})`);
    t.ok((await keyLight(page)).intensity === 6, 'and the light intensity of 6 comes back with the scene\'s look');

    // R scales the selected part in the view (owner request): a scale
    // gizmo whose handle along the bone is the part's length and whose two
    // across it are its size, mirrored under symmetry, one undo step a
    // drag, the panel's sliders following. With nothing selected R does
    // nothing.
    await openPanel(page, 'Armature');
    await page.evaluate(() => {
      window.__armature.select(null);
      document.activeElement?.blur?.();
    });
    await page.keyboard.press('r');
    let g = await page.evaluate(() => ({ ...window.__armature.gizmo(), selected: window.__armature.selected() }));
    t.ok(g.selected === null && g.attached.length === 0 && g.mode !== 'scale', `with nothing selected R does nothing (mode ${g.mode}, ${g.attached.length} handles)`);
    await page.keyboard.press('x');
    await page.evaluate(() => window.__armature.select('thigh.L'));
    await page.keyboard.press('r');
    g = await page.evaluate(() => ({ ...window.__armature.gizmo(), symmetry: window.__armature.armature.symmetry }));
    t.ok(g.mode === 'scale' && g.attached.join(',') === 'scale' && g.symmetry, `R on the left thigh shows the scale gizmo (${g.mode}: ${g.attached.join(',')}), symmetry on`);
    const props = () =>
      page.evaluate(() => {
        const arm = window.__armature.armature;
        return { L: arm.getProportions('thigh.L'), R: arm.getProportions('thigh.R'), undo: window.__armature.history().undo };
      });
    // A handle of the gizmo: along the bone's own axis from the joint, the
    // first point on the page the gizmo answers to with that handle.
    const handle = (axis) =>
      page.evaluate((ax) => {
        const a = window.__armature;
        const bone = a.armature.bones.get('thigh.L');
        bone.updateWorldMatrix(true, false);
        const at = bone.getWorldPosition(bone.position.clone());
        const dir = bone.position.clone().setFromMatrixColumn(bone.matrixWorld, ax === 'X' ? 0 : 1).normalize();
        const o = a.onScreen(at.x, at.y, at.z);
        // The handle's far end, where a hand takes it: the last point out
        // along the axis that the gizmo still answers to with that handle.
        let found = null;
        const S = a.armature.scale; // metres to scene units
        for (let d = 0.01 * S; d < 0.6 * S; d += 0.0025 * S) {
          const p = at.clone().addScaledVector(dir, d);
          const s = a.onScreen(p.x, p.y, p.z);
          if (!s) continue;
          const hit = a.gizmoAxis(Math.round(s[0]), Math.round(s[1]));
          if (hit === ax) {
            const len = Math.hypot(s[0] - o[0], s[1] - o[1]);
            found = { at: [Math.round(s[0]), Math.round(s[1])], dir: [(s[0] - o[0]) / len, (s[1] - o[1]) / len], from: len };
          } else if (found) break;
        }
        return found;
      }, axis);
    const pull = async (h, px) => {
      await page.mouse.move(...h.at);
      await page.mouse.down();
      await page.mouse.move(h.at[0] + h.dir[0] * px, h.at[1] + h.dir[1] * px, { steps: 6 });
      await page.mouse.up();
      await page.waitForTimeout(100);
    };
    const start = await props();
    const along = await handle('Y');
    t.ok(!!along, `the gizmo's handle along the thigh is on the page (${along?.at})`);
    if (along) await pull(along, 40);
    const longer = await props();
    row = await sliderRow(page, 'Armature', 'Length');
    t.ok(
      longer.L.length > start.L.length + 0.02 && longer.L.size === start.L.size && longer.R.length === longer.L.length && longer.undo === start.undo + 1,
      `a drag of it lengthens the thigh (${start.L.length} to ${longer.L.length.toFixed(3)}), its size kept, the right thigh following (${longer.R.length.toFixed(3)}), one undo step`,
    );
    t.eq(row?.readout, `${Math.round(longer.L.length * 100)}%`, 'and the panel\'s Length slider says so');
    const across = await handle('X');
    t.ok(!!across, `the handle across it is on the page (${across?.at})`);
    if (across) await pull(across, -30);
    const thinner = await props();
    row = await sliderRow(page, 'Armature', 'Size');
    t.ok(
      thinner.L.size < start.L.size - 0.02 && thinner.L.length === longer.L.length && thinner.R.size === thinner.L.size,
      `a drag across it in makes the thigh thinner (size ${start.L.size} to ${thinner.L.size.toFixed(3)}), its length kept, the right one following (${thinner.R.size.toFixed(3)})`,
    );
    t.eq(row?.readout, `${Math.round(thinner.L.size * 100)}%`, 'and the Size slider follows');
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(100);
    let back = await props();
    t.ok(back.L.size === start.L.size && back.R.size === start.R.size && back.L.length === longer.L.length, `Ctrl+Z puts the size back on both sides (${back.L.size}, ${back.R.size})`);
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(100);
    back = await props();
    t.ok(back.L.length === start.L.length && back.R.length === start.R.length, `and again the length (${back.L.length}, ${back.R.length})`);
    // Held at the figure's limits, as the sliders are.
    const far = await handle('Y');
    if (far) {
      // As far as the page goes that way, short of its edge.
      const room = (i, size) => (far.dir[i] > 0 ? (size - 5 - far.at[i]) / far.dir[i] : far.dir[i] < 0 ? (far.at[i] - 5) / -far.dir[i] : Infinity);
      await pull(far, Math.min(room(0, 1280), room(1, 800)));
    }
    const held = await props();
    t.ok(held.L.length <= 3 && held.L.length > 1.2, `a long drag is held at the part's limit (length ${held.L.length.toFixed(3)}, at most 3)`);
    const listed = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.help-guide .help-row')].find((r) => r.textContent.includes('Scale the selected part'));
      return row ? [...row.querySelectorAll('kbd')].map((k) => k.textContent).join('+') : null;
    });
    t.eq(listed, 'R', 'the hotkey guide lists R for scaling the selected part');

    // Tab as in Sculpt (owner decision): both sides close together, then
    // the interface hides, then it comes back; Esc brings it back too, and
    // also deselects (Esc's own job here).
    await page.evaluate(() => window.__armature.select('thigh.L'));
    await chromeChecks(page, t, 'Armature', { panels: ['.panel--armature', '.panel--reference'] });
    await page.evaluate(() => window.__armature.select('thigh.L'));
    // A selection may open the panel: Tab until the interface is hidden.
    for (let i = 0; i < 2 && !(await page.evaluate(() => document.body.classList.contains('chrome-hidden'))); i++) {
      await page.keyboard.press('Tab');
      await page.waitForTimeout(150);
    }
    const hid = await page.evaluate(() => document.body.classList.contains('chrome-hidden'));
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
    const esc = await page.evaluate(() => ({ hidden: document.body.classList.contains('chrome-hidden'), selected: window.__armature.selected() }));
    t.ok(hid && !esc.hidden && esc.selected === null, `in Armature Esc both brings the interface back and deselects (hidden ${hid} then ${esc.hidden}, selected ${esc.selected})`);
    const guide = await page.evaluate(() => {
      const rows = [...document.querySelectorAll('.help-guide .help-row')].map((r) => r.textContent);
      return { tab: rows.filter((r) => /^Tab/.test(r)), esc: rows.filter((r) => /^Esc/.test(r)) };
    });
    t.ok(guide.tab.length === 1 && /hide the interface/.test(guide.tab[0]) && guide.esc.some((r) => /Show the interface/.test(r)), `the Armature guide lists Tab once, as Sculpt does, and Esc showing the interface (${JSON.stringify(guide)})`);
  },

  // The Render panel's travel and defaults (owner call: most of the old
  // 0..8 light and 0..3 HDRI travel went unused at the top), and a look
  // saved with values past the new travel, which loads and renders as it
  // was: the light and the environment at their saved strengths, the
  // panel's thumbs pinned and its rows saying the values.
  async sliderRanges(page, base, t) {
    await openSculpt(page, base, '&q=low');
    t.ok(await openPanel(page, 'Render'), 'the Render panel opens');
    // Present: the key's rows are the Lighting tab's, and the Environment light (HDRI, Intensity, Rotation) is the
    // Scene tab's, read from its own section there.
    const envRow = (caption) =>
      page.evaluate((name) => {
        const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Scene');
        if (p?.classList.contains('panel--collapsed')) p.querySelector('.panel__handle').click();
        const row = p && [...p.querySelectorAll('[data-role="environment-light"] label.compact')].find((r) => r.firstElementChild?.textContent === name);
        if (!row) return null;
        const input = row.querySelector('input[type=range]');
        const val = row.querySelector('.slider-val, .sculpt-panel__val');
        return { thumb: Number(input.value), min: Number(input.min), max: Number(input.max), step: Number(input.step), shown: !input.hidden, readout: val && !val.hidden ? val.textContent : null };
      }, caption);
    const light = await sliderRow(page, 'Render', 'Intensity', 0);
    t.ok(light.min === 0 && light.max === 5 && light.step === 0.1, `a light's Intensity runs 0..5 (${light.min}..${light.max})`);
    const fresh = await page.evaluate(() => window.__bozzetto.environment.getState().intensity);
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Scene');
      const sel = [...p.querySelectorAll('[data-role="environment-light"] label.label-row')].find((l) => l.firstElementChild?.textContent === 'HDRI').querySelector('select');
      sel.value = 'studio-neutral';
      sel.dispatchEvent(new Event('change'));
    });
    await page.waitForFunction(() => !!window.__bozzetto.scene.environment, null, { timeout: 30_000 });
    const hdri = await envRow('Intensity');
    t.ok(
      hdri.shown && hdri.min === 0 && hdri.max === 2 && hdri.step === 0.01 && hdri.thumb === fresh && fresh === HDRI_DEFAULT,
      `the HDRI's Intensity runs 0..2 in hundredths, and a new environment starts at ${HDRI_DEFAULT} (${hdri.min}..${hdri.max} by ${hdri.step}, at ${hdri.thumb})`,
    );
    const rot = await envRow('Rotation');
    t.ok(rot.min === 0 && rot.max === 360, 'its Rotation runs a full turn');
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Render');
      if (p.classList.contains('panel--collapsed')) p.querySelector('.panel__handle').click();
      const sel = [...p.querySelectorAll('label.label-row')].find((l) => l.firstElementChild?.textContent === 'Model').querySelector('select');
      sel.value = 'gtao';
      sel.dispatchEvent(new Event('change'));
    });
    const aoStrength = await sliderRow(page, 'Render', 'Strength', 0);
    const aoRadius = await sliderRow(page, 'Render', 'Radius', 0);
    t.ok(
      aoStrength.min === 0 && aoStrength.max === 2 && aoStrength.thumb === AO_DEFAULT.intensity,
      `GTAO's Strength runs 0..2 and starts at ${AO_DEFAULT.intensity} (${aoStrength.min}..${aoStrength.max}, at ${aoStrength.thumb})`,
    );
    t.ok(
      aoRadius.min === 0.1 && aoRadius.max === 10 && aoRadius.step === 0.1 && aoRadius.thumb === AO_DEFAULT.radiusCm && aoRadius.readout === '2.0 cm',
      `its Radius runs 0.1..10 cm in tenths and starts at ${AO_DEFAULT.radiusCm} cm (${aoRadius.min}..${aoRadius.max}, at ${aoRadius.thumb}, "${aoRadius.readout}")`,
    );

    // A look from before the ranges changed, with values past them.
    await page.evaluate(async () => {
      const v = window.__bozzetto;
      const look = v.getLook();
      look.lighting.key.intensity = 7;
      look.environment.intensity = 2.6;
      await v.applyLook(look);
      window.dispatchEvent(new CustomEvent('bozzetto:look-restored'));
    });
    const lit = await page.evaluate(() => ({ key: window.__bozzetto.lighting.state().find((l) => l.id === 'key').intensity, env: window.__bozzetto.scene.environmentIntensity }));
    const keyRow = await sliderRow(page, 'Render', 'Intensity', 0);
    const hdriRow = await envRow('Intensity');
    t.ok(
      lit.key === 7 && Math.abs(lit.env - 2.6 * ENV_SCALE) < 1e-12,
      `a saved look past the new travel renders as saved (key ${lit.key}, HDRI ${lit.env}, 2.6 on the slider's scale)`,
    );
    t.ok(
      keyRow.thumb === 5 && keyRow.readout === '7.0' && hdriRow.thumb === 2 && hdriRow.readout === '2.60',
      `and the panels pin both thumbs and say the values (${keyRow.readout}, ${hdriRow.readout})`,
    );
  },

  // Ambient occlusion (owner report: the radius felt large and cut off,
  // and over 0.5 the strength drew black outlines). GTAO's defaults are
  // what the panel starts on and what the pass gets; the radius is a
  // length in centimetres in a scene on real units (viewerTools.mjs's
  // aoRadius has the rest), and the denoise's depth tolerance follows it; GTAO and its
  // denoise are in the graph only while GTAO is the model; and the model
  // rides a scene file - a GTAO look used to come back as Cavity.
  async aoDefaults(page, base, t) {
    await openSculpt(page, base, '&q=low');
    const state = () =>
      page.evaluate(() => {
        const v = window.__bozzetto;
        // Sculpt draws through the still frame's sum (anti-aliasing when
        // still): the picture is what the sum is of.
        const raw = v.pipeline.outputNode;
        const out = raw === v.accumulateOut ? v.accumulateInput : raw;
        return {
          ao: v.getAOState(),
          cav: v.getSculptAO(),
          radius: v.aoNode.radius.value,
          subject: v.subjectRadius,
          phi: v.aoDenoise.depthPhi.value,
          out: out === v.composites.sculpt.ao ? 'gtao' : out === v.composites.sculpt.plain ? 'plain' : 'other',
        };
      });
    const model = (value) =>
      page.evaluate((m) => {
        const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Render');
        if (p.classList.contains('panel--collapsed')) p.querySelector('.panel__handle').click();
        const sel = [...p.querySelectorAll('label.label-row')].find((l) => l.firstElementChild?.textContent === 'Model').querySelector('select');
        if (m) {
          sel.value = m;
          sel.dispatchEvent(new Event('change'));
        }
        return sel.value;
      }, value);
    let s = await state();
    t.ok(
      !s.ao.enabled && s.cav.strength === CAVITY_DEFAULT.strength && s.cav.radius === CAVITY_DEFAULT.radius && s.cav.softness === CAVITY_DEFAULT.softness && (await model()) === 'cavity',
      `sculpt mode starts on the cavity at its defaults (${s.cav.strength}, ${s.cav.radius} px)`,
    );
    t.ok(s.ao.intensity === AO_DEFAULT.intensity && s.ao.radiusCm === AO_DEFAULT.radiusCm, `GTAO waits at strength ${s.ao.intensity}, radius ${s.ao.radiusCm} cm`);
    t.eq(s.out, 'plain', 'with the cavity on, neither GTAO nor its denoise is in the graph');
    await model('gtao');
    s = await state();
    t.ok(s.ao.enabled && s.cav.strength === 0 && s.out === 'gtao', `choosing GTAO puts it in the graph and the cavity at zero (${s.out})`);
    t.ok(
      Math.abs(s.radius - AO_DEFAULT.radiusCm) < 1e-6 && Math.abs(s.phi - 0.25 * s.radius) < 1e-6,
      `its radius is ${AO_DEFAULT.radiusCm} cm on a subject of radius ${s.subject.toFixed(2)} cm (${s.radius.toFixed(2)}), the denoise's depth tolerance a quarter of that`,
    );
    await page.evaluate(async () => {
      window.__aoLook = await window.__sculpt.file.pack();
    });
    // The cavity is switched on at the Material tab's Display section (the model list offers GTAO and Off).
    const cavitySwitch = () =>
      page.evaluate(() => {
        const input = document.querySelector('.panel--material [data-role=cavity] input');
        return input ? { on: input.checked } : null;
      });
    t.ok(!(await cavitySwitch())?.on, 'with GTAO chosen, the Material tab shows Cavity off');
    await page.evaluate(() => document.querySelector('.panel--material [data-role=cavity] input').click());
    s = await state();
    t.ok(!s.ao.enabled && s.cav.strength === CAVITY_DEFAULT.strength && s.out === 'plain', 'back on the cavity, GTAO leaves the graph and the cavity has its strength back');
    await page.evaluate(() => window.__sculpt.file.open(window.__aoLook));
    s = await state();
    t.ok(s.ao.enabled && s.out === 'gtao' && (await model()) === 'gtao', `a scene saved on GTAO opens on GTAO, and the panel says so (${await model()})`);
  },

  // The Publish window: a chip in the top row beside File and Edit, styled
  // like them, opens Publish model's form in a window that floats over the
  // work and blocks none of it. It was the Capture window, and holds
  // nothing about recording now: Bozzetto Web no longer records a
  // timelapse while you sculpt. The title bar drags it, the close button,
  // the chip and Esc (while it has the focus) put it away, and a pen
  // stroke on the model leaves it open. Where it was left lasts the
  // session and stays on screen as the window changes size; it follows
  // the theme, hides with the interface on Tab, and its title bar keeps
  // the long press and the browser's gestures out. Signed in through the
  // faked probe, so the chip is offered; a guest gets none, until the page
  // comes back to the front signed in.
  async publishWindow(page, base, t) {
    const ctx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    try {
      const owner = await ctx.newPage();
      const errors = [];
      owner.on('pageerror', (e) => errors.push(String(e)));
      await signInContext(ctx);
      const boot = async () => {
        await openForInput(owner, base);
        await owner.waitForFunction(() => window.__sculpt.publishWindow.isAvailable(), null, { timeout: 30_000 });
      };
      await boot();
      // Publish's button stands in the strip in Present only (the end of the
      // workspace path); from Sculpt and Armature File > Publish… opens the window.
      const enterPresent = async () => {
        await owner.keyboard.press('Shift+4');
        await owner.waitForFunction(() => document.body.classList.contains('presenting'), null, { timeout: 10_000 });
        // Output opens with Present: closed, so the window's place is as it was beside the chip.
        await owner.evaluate(() => window.dispatchEvent(new CustomEvent('bozzetto:panel-set', { detail: { id: 'output', open: false } })));
      };
      const leavePresent = async () => {
        await owner.evaluate(() => window.__sculpt.present.leave());
        await owner.waitForFunction(() => !document.body.classList.contains('presenting'), null, { timeout: 10_000 });
      };
      const viaFile = async () => {
        await owner.evaluate(() => document.querySelector('.file-menu--file__chip').click());
        await owner.waitForFunction(() => document.querySelector('.bz-menuname.is-open'), null, { timeout: 5000 });
        await owner.evaluate(() => [...document.querySelectorAll('.file-menu--file .file-menu__item')].find((b) => (b.querySelector('.file-menu__label')?.textContent ?? b.textContent.trim()) === 'Publish…')?.click());
      };

      const row = await owner.evaluate(() => {
        const menus = [...document.querySelectorAll('.bz-strip__menus > *')].map((c) => c.textContent.trim());
        const right = [...document.querySelectorAll('.bz-strip__right > *')]
          .filter((c) => !c.hidden && !(c.classList.contains('bz-strip__account') && !c.textContent.trim()))
          .map((c) => (c.classList.contains('bz-strip__hide') ? 'hide' : c.textContent.trim()));
        const look = (el) => {
          const s = getComputedStyle(el);
          return [s.fontFamily, s.fontSize, s.letterSpacing, s.textTransform, s.paddingTop, s.paddingLeft, s.borderTopWidth, s.borderTopColor, s.borderRadius, s.backgroundColor, s.color].join('|');
        };
        const file = document.querySelector('.file-menu--file__chip');
        const edit = document.querySelector('.file-menu--edit__chip');
        const publish = window.__sculpt.publishWindow.chip;
        return { menus, right, like: look(publish) === look(file) && look(publish) === look(edit) };
      });
      t.eq(row.menus.join(', '), 'File, Edit, View, Help', 'the strip carries the four menus at its left');
      t.eq(row.right.join(', '), 'hide', 'signed in, in Sculpt the strip\'s right-hand group is the hide button alone: no Publish button');
      let s = await publishState(owner);
      t.ok(!s.chip.shown, 'the Publish button is not shown in Sculpt');
      await viaFile();
      s = await publishState(owner);
      t.ok(s.open && s.shown, 'File > Publish… opens the window in Sculpt');
      await owner.evaluate(() => window.__sculpt.publishWindow.close());
      await enterPresent();
      const inPresent = await owner.evaluate(() => {
        const right = [...document.querySelectorAll('.bz-strip__right > *')].filter((c) => !c.hidden && !(c.classList.contains('bz-strip__account') && !c.textContent.trim())).map((c) => (c.classList.contains('bz-strip__hide') ? 'hide' : c.textContent.trim()));
        const css = getComputedStyle(window.__sculpt.publishWindow.chip);
        return { right, bg: css.backgroundColor, color: css.color };
      });
      t.eq(inPresent.right.join(', '), 'Publish, hide', 'in Present, signed in, Publish leads the strip\'s right-hand group, the hide button after it');
      t.ok(inPresent.bg === 'rgb(255, 90, 31)' && inPresent.color === 'rgb(0, 0, 0)', 'and it is the orange action, black text');
      s = await publishState(owner);
      t.ok(!s.open && !s.shown && s.chip.expanded === 'false' && !s.chip.lit, 'the window starts closed');

      // Opened from the chip: under it, the chip pressed, and the publish
      // form inside.
      await owner.mouse.click(...(await centreOf(owner, '.publish-window__chip')));
      s = await publishState(owner);
      t.ok(s.open && s.shown && s.chip.expanded === 'true' && s.chip.lit, `the chip opens it and shows it is open (expanded ${s.chip.expanded})`);
      const column = await owner.evaluate(() => Math.max(...[...document.querySelectorAll('.panel--left')].map((p) => p.offsetLeft + p.offsetWidth)));
      t.ok(
        Math.abs(s.rect.t - (s.chip.b + 6)) <= 1 && s.rect.r <= s.chip.r + 1 && s.rect.l > column,
        `the first time, under the button with its right edge at the button's (${showRect(s.rect)}; button to ${s.chip.r}, left panels to ${column})`,
      );
      const holds = await owner.evaluate(() => {
        const root = window.__sculpt.publishWindow.root;
        const buttons = [...root.querySelectorAll('button')].filter((b) => b.checkVisibility()).map((b) => b.textContent);
        return {
          title: root.querySelector('.float-window__title')?.textContent ?? '',
          forms: root.querySelectorAll('.gallery-form').length,
          model: !!root.querySelector('[data-slot="model"] .gallery-form'),
          publish: buttons.filter((b) => /^Publish /.test(b)),
          recording: /record|timelapse|frames/i.test(root.textContent),
          modal: root.getAttribute('aria-modal'),
        };
      });
      t.ok(
        holds.title === 'Publish' && holds.forms === 1 && holds.model && holds.publish.join(',') === 'Publish model',
        `it is titled Publish and holds the one publish form, Publish model (${holds.publish.join(', ')})`,
      );
      t.ok(!holds.recording, 'nothing in it is about recording a timelapse');
      t.ok(holds.modal === 'false', 'it is a non-modal window');

      // The title bar drags it, by the mouse.
      const title = () => centreOf(owner, '.publish-window .float-window__title');
      let from = s.rect;
      let at = await title();
      await owner.mouse.move(...at);
      await owner.mouse.down();
      await owner.mouse.move(at[0] - 150, at[1] + 120, { steps: 5 });
      await owner.mouse.up();
      s = await publishState(owner);
      t.ok(s.open && s.rect.l === from.l - 150 && s.rect.t === from.t + 120, `dragged by its title bar, it moves with the pointer (${showRect(from)} to ${showRect(s.rect)})`);
      t.ok(s.focused, 'and has the focus');
      const placed = s.rect;
      t.eq(s.stored, JSON.stringify({ x: placed.l, y: placed.t }), 'where it was left is kept for the session');

      // The chip toggles it; it comes back where it was.
      await owner.mouse.click(...(await centreOf(owner, '.publish-window__chip')));
      s = await publishState(owner);
      t.ok(!s.open && !s.shown && s.chip.expanded === 'false' && !s.chip.lit && !s.focused, 'the chip closes it again, taking the focus with it');
      await owner.mouse.click(...(await centreOf(owner, '.publish-window__chip')));
      s = await publishState(owner);
      t.ok(s.open && s.rect.l === placed.l && s.rect.t === placed.t, `and opens it where it was left (${showRect(s.rect)})`);

      // Esc closes it while it has the focus, and only then.
      await owner.evaluate(() => document.activeElement?.blur?.());
      await owner.keyboard.press('Escape');
      t.ok((await publishState(owner)).open, 'Esc with the focus elsewhere leaves it open');
      await owner.mouse.click(...(await centreOf(owner, '.publish-window .section h3')));
      s = await publishState(owner);
      t.ok(s.focused, 'a press inside gives it the focus');
      await owner.keyboard.press('Escape');
      s = await publishState(owner);
      t.ok(!s.open && !s.shown && !s.focused, 'and Esc then closes it');
      await owner.mouse.click(...(await centreOf(owner, '.publish-window__chip')));
      await owner.mouse.click(...(await centreOf(owner, '.publish-window .float-window__close')));
      t.ok(!(await publishState(owner)).open, 'its close button closes it');

      // Non-modal: back in Sculpt, opened from File, a pen stroke on the
      // sphere sculpts (Present locks the brushes), and it stays.
      await leavePresent();
      await viaFile();
      t.ok((await publishState(owner)).open, 'File > Publish… opens it again where it was left');
      const dev = await devices(owner);
      await owner.keyboard.press('3'); // Standard clay
      const [cx, cy] = await screenOf(owner, 'Sphere');
      // Where it was left covers the middle of the view at this size: put it clear to the right of the sphere.
      const grab = await title();
      await owner.mouse.move(...grab);
      await owner.mouse.down();
      await owner.mouse.move(grab[0] + 240, grab[1], { steps: 5 });
      await owner.mouse.up();
      const path = line([cx - 70, cy], [cx + 70, cy + 10]);
      const ends = [await probe(owner, path[0]), await probe(owner, path[path.length - 1])];
      t.ok(ends.every((p) => p.canvas && p.hit), `the test stroke runs over the sphere, clear of the window (${JSON.stringify(ends)}, window ${showRect((await publishState(owner)).rect)}, sphere ${cx},${cy})`);
      const sum = await meshSum(owner);
      const strokes = await strokeCount(owner);
      await dev.penDrag(path);
      await settle(owner);
      s = await publishState(owner);
      t.ok((await strokeCount(owner)) === strokes + 1 && (await meshSum(owner)) !== sum, 'with the window open, a pen stroke sculpts');
      t.ok(s.open && s.shown, 'and the window stays open');

      // Long press and gestures: the title bar cancels its touches' default
      // and takes no browser gesture, there is no context menu on it, and a
      // finger drags it as the mouse does.
      await owner.evaluate(() => {
        window.__touchDefaults = [];
        window.addEventListener('touchstart', (e) => window.__touchDefaults.push(e.defaultPrevented));
      });
      at = await title();
      await dev.tap(at);
      const guards = await owner.evaluate(() => {
        const bar = document.querySelector('.publish-window .float-window__bar');
        const css = getComputedStyle(bar);
        return {
          cancelled: window.__touchDefaults[0] ?? null,
          touchAction: css.touchAction,
          menu: !bar.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })),
          select: css.userSelect,
        };
      });
      t.ok(guards.cancelled === true && guards.touchAction === 'none' && guards.select === 'none', `a touch on the title bar cannot arm a long press or a gesture (${JSON.stringify(guards)})`);
      t.ok(guards.menu, 'nor bring up a context menu');
      t.ok((await publishState(owner)).open, 'and a tap on it leaves the window open');
      from = (await publishState(owner)).rect;
      at = await title();
      await dev.finger(line(at, [at[0] + 60, at[1] + 40], 4));
      s = await publishState(owner);
      t.ok(s.rect.l === from.l + 60 && s.rect.t === from.t + 40, `a finger drags it too (${showRect(from)} to ${showRect(s.rect)})`);
      const kept = s.rect;

      // On screen as the window changes size, and back in its place after.
      // The resize reaches the page with its next frame, which under a
      // software renderer can be seconds away.
      const fits = (w, h) =>
        owner
          .waitForFunction(
            ([ww, hh]) => {
              const r = window.__sculpt.publishWindow.root.getBoundingClientRect();
              return innerWidth === ww && innerHeight === hh && r.left >= 8 && r.top >= 8 && r.right <= ww - 8 && r.bottom <= hh - 8;
            },
            [w, h],
            { timeout: 30_000 },
          )
          .catch(() => {});
      await owner.setViewportSize({ width: 560, height: 420 });
      await fits(560, 420);
      s = await publishState(owner);
      t.ok(s.rect.l >= 8 && s.rect.t >= 8 && s.rect.r <= 552 && s.rect.b <= 412, `a smaller window keeps it on screen (${showRect(s.rect)} in 560x420)`);
      await owner.setViewportSize({ width: 1280, height: 800 });
      await owner
        .waitForFunction(([x, y]) => {
          const r = window.__sculpt.publishWindow.root.getBoundingClientRect();
          return Math.round(r.left) === x && Math.round(r.top) === y;
        }, [kept.l, kept.t], { timeout: 30_000 })
        .catch(() => {});
      s = await publishState(owner);
      t.ok(s.rect.l === kept.l && s.rect.t === kept.t, `back at full size it is where it was put (${showRect(s.rect)})`);

      // The surface (the raised grey, dark only: the paper theme and its chip are gone), and Tab.
      const background = () => owner.evaluate(() => getComputedStyle(window.__sculpt.publishWindow.root).backgroundColor);
      t.eq(await background(), 'rgb(51, 51, 51)', 'it is on the raised grey');
      t.ok(await owner.evaluate(() => !document.querySelector('.theme-toggle')), 'and there is no Ink / Paper chip');
      await owner.evaluate(() => document.activeElement?.blur?.());
      await owner.keyboard.press('Tab');
      await owner.waitForFunction(() => getComputedStyle(window.__sculpt.publishWindow.root).visibility === 'hidden', null, { timeout: 5000 }).catch(() => {});
      s = await publishState(owner);
      const chromeHidden = await owner.evaluate(() => document.body.classList.contains('chrome-hidden'));
      t.ok(chromeHidden && s.visibility === 'hidden' && s.open, `Tab hides it with the rest of the interface (visibility ${s.visibility})`);
      await owner.keyboard.press('Tab');
      s = await publishState(owner);
      t.ok(s.visibility === 'visible' && s.open && s.rect.l === kept.l && s.rect.t === kept.t, 'and Tab again brings it back, open, where it was');

      // A reload: the place is the session's.
      await boot();
      await enterPresent();
      await owner.mouse.click(...(await centreOf(owner, '.publish-window__chip')));
      s = await publishState(owner);
      t.ok(s.open && s.rect.l === kept.l && s.rect.t === kept.t, `after a reload it opens where it was left (${showRect(s.rect)})`);
      t.ok(!errors.length, `no page errors in the owner's context${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    } finally {
      await ctx.close();
    }

    // A guest gets no Publish chip, and the window cannot be opened; nor is
    // anything about recording offered in the File menu or the hotkey
    // guide. Signed in elsewhere meanwhile, the page asks again when it
    // comes back to the front, and the chip appears.
    const guestCtx = await page.context().browser().newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
    try {
      const web = await guestCtx.newPage();
      const errors = [];
      web.on('pageerror', (e) => errors.push(String(e)));
      await openSculpt(web, base, '&q=low');
      await web.waitForFunction(() => [...document.querySelectorAll('.gallery-form')].some((f) => !f.hidden), null, { timeout: 30_000 });
      let s = await publishState(web);
      const opened = await web.evaluate(() => {
        const w = window.__sculpt.publishWindow;
        w.open();
        return { open: w.isOpen(), shown: getComputedStyle(w.root).display !== 'none' };
      });
      t.ok(!s.chip.shown && !opened.open && !opened.shown, 'a guest gets no Publish chip, and the window cannot be opened');
      const offered = await offeredText(web);
      t.ok(!/record|timelapse|capture/i.test(offered), 'nothing about recording is offered in the File menu or the hotkey guide');
      await signInContext(guestCtx);
      await web.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await web.waitForFunction(() => window.__sculpt.publishWindow.isAvailable(), null, { timeout: 30_000 }).catch(() => {});
      await web.keyboard.press('Shift+4');
      await web.waitForFunction(() => document.body.classList.contains('presenting'), null, { timeout: 10_000 });
      s = await publishState(web);
      t.ok(s.chip.shown, 'back in front, signed in meanwhile, the page asks again and the chip appears (in Present)');
      t.ok(!errors.length, `no page errors as a guest${errors.length ? `: ${errors.join(' | ')}` : ''}`);
    } finally {
      await guestCtx.close();
    }
  },

  // The panels' sides (owner call): Scene then Model along the left edge,
  // Tool then Render along the right, each side a row of two folder tabs
  // under the title strip. One panel per edge is open at a time and
  // either edge's panel stays open when the other edge's opens. On the
  // iPad's screens, in either orientation and under Safari's toolbars, no
  // two tabs overlap or leave the screen or run into the strip, the brush
  // rail or the toolbar, and an open panel covers no tab, stops 16px above
  // the edge controls or the bottom, and meets neither them nor the toolbar.
  async panelSides(page, base, t) {
    await openSculpt(page, base, '&q=low');
    // The panels slide; the geometry under test is where they end up.
    await page.addStyleTag({ content: '.panel { transition: none !important; }' });
    const layout = () =>
      page.evaluate(() => {
        const panels = {
          Scene: document.querySelector('.panel--scene'),
          Model: document.querySelector('.panel--model'),
          Layers: document.querySelector('.panel--layers'),
          Tool: document.querySelector('.panel--sculpt'),
          Material: document.querySelector('.panel--material'),
          Reference: document.querySelector('.panel--reference'),
        };
        const box = (el) => {
          if (!el) return null;
          const r = el.getBoundingClientRect();
          return { l: r.left, t: r.top, r: r.right, b: r.bottom };
        };
        const out = {};
        for (const [name, p] of Object.entries(panels)) {
          const handle = p.querySelector('.panel__handle');
          const hs = getComputedStyle(handle);
          out[name] = {
            left: p.classList.contains('panel--left'),
            open: !p.classList.contains('panel--collapsed'),
            body: box(p),
            tab: hs.display === 'none' || hs.visibility === 'hidden' ? null : box(handle),
          };
        }
        out.extra = {
          rail: box(document.querySelector('.sculpt-sliders')),
          toolbar: [...document.querySelectorAll('.sculpt-toolbar__brushes')].map(box),
          strip: box(document.querySelector('.bz-strip')),
          w: innerWidth,
          h: innerHeight,
        };
        return out;
      });
    const meets = (a, b) => !!a && !!b && a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
    const setOpen = (name, open) =>
      page.evaluate(
        ([n, o]) => {
          const { scenePanel, modelPanel, sculptPanel } = window.__sculpt;
          const byClass = { Layers: '.panel--layers', Material: '.panel--material', Reference: '.panel--reference' }[n];
          if (byClass) {
            const p = document.querySelector(byClass);
            if (p.classList.contains('panel--collapsed') === o) p.querySelector('.panel__handle').click();
            return;
          }
          ({ Scene: scenePanel, Model: modelPanel, Tool: sculptPanel })[n].setCollapsed(!o);
        },
        [name, open],
      );
    const ALL = ['Scene', 'Model', 'Layers', 'Tool', 'Material', 'Reference'];
    const closeAll = async () => {
      for (const n of ALL) await setOpen(n, false);
    };

    const frames = (p) => p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))));
    let l = await layout();
    t.ok(l.Scene.left && l.Model.left && l.Layers.left && !l.Tool.left && !l.Material.left && !l.Reference.left, 'Scene, Model and Layers dock left, Tool, Material and Reference right');
    // The tabs stand in a row at the top of each edge, the outer one flush to it.
    const atEdge = (tab, x) => Math.abs(tab.l - x) <= 1 || Math.abs(tab.r - x) <= 1;
    t.ok(
      l.Scene.tab.l < l.Model.tab.l && l.Model.tab.l < l.Layers.tab.l && atEdge(l.Scene.tab, 0) && Math.abs(l.Scene.tab.t - l.Model.tab.t) < 1 && Math.abs(l.Scene.tab.t - l.Layers.tab.t) < 1,
      `along the left edge, Scene then Model then Layers (tabs at ${Math.round(l.Scene.tab.l)}, ${Math.round(l.Model.tab.l)} and ${Math.round(l.Layers.tab.l)})`,
    );
    t.ok(
      l.Tool.tab.l < l.Material.tab.l && l.Material.tab.l < l.Reference.tab.l && atEdge(l.Reference.tab, l.extra.w) && Math.abs(l.Tool.tab.t - l.Material.tab.t) < 1 && Math.abs(l.Tool.tab.t - l.Reference.tab.t) < 1,
      `along the right edge, Tool then Material then Reference (tabs at ${Math.round(l.Tool.tab.l)}, ${Math.round(l.Material.tab.l)} and ${Math.round(l.Reference.tab.l)})`,
    );

    // One open per edge; the other edge keeps what it had.
    const opened = async () => {
      const x = await layout();
      return ALL.filter((n) => x[n].open).join(',');
    };
    await setOpen('Scene', true);
    await setOpen('Tool', true);
    const a = await opened();
    await setOpen('Model', true);
    const b = await opened();
    await setOpen('Material', true);
    const c = await opened();
    await setOpen('Model', false);
    const d = await opened();
    t.ok(a === 'Scene,Tool' && b === 'Model,Tool' && c === 'Model,Material' && d === 'Material', `one panel open per edge, each edge on its own (${[a, b, c, d].join(' | ')})`);
    await closeAll();

    const sizes = [
      [1024, 768], [768, 1024], [1080, 810], [810, 1080], [1133, 744], [744, 1133],
      [1180, 820], [820, 1180], [1194, 834], [834, 1194], [1366, 1024], [1024, 1366],
      // In Safari rather than from the home screen: its toolbars take the top.
      [1133, 670], [1024, 690], [744, 1060],
    ];
    const problems = [];
    for (const [w, h] of sizes) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(60);
      // The shell lays its tabs and the panels' height limits out a frame after a resize.
      await frames(page);
      await closeAll();
      l = await layout();
      const names = ALL;
      const at = `${w}x${h}`;
      for (const n of names) {
        const tab = l[n].tab;
        if (!tab) problems.push(`${at}: ${n} has no tab`);
        else if (tab.t < 0 || tab.b > h || tab.l < -1 || tab.r > w + 1) problems.push(`${at}: ${n}'s tab leaves the screen`);
      }
      for (let i = 0; i < names.length; i++) {
        for (let j = i + 1; j < names.length; j++) {
          if (meets(l[names[i]].tab, l[names[j]].tab)) problems.push(`${at}: the ${names[i]} and ${names[j]} tabs overlap`);
        }
        const tab = l[names[i]].tab;
        if (meets(tab, l.extra.rail)) problems.push(`${at}: ${names[i]}'s tab runs into the brush rail`);
        if (l.extra.toolbar.some((x) => meets(tab, x))) problems.push(`${at}: ${names[i]}'s tab runs into the toolbar`);
        if (meets(tab, l.extra.strip)) problems.push(`${at}: ${names[i]}'s tab runs into the strip`);
      }
      // An open panel covers no tab, stops 16px above the bottom, and meets neither the edge controls nor the toolbar.
      for (const n of names) {
        await setOpen(n, true);
        await frames(page);
        const x = await layout();
        for (const other of names) {
          if (other !== n && meets(x[n].body, x[other].tab)) problems.push(`${at}: open ${n} covers ${other}'s tab`);
        }
        if (!x[n].open) problems.push(`${at}: ${n} did not open`);
        if (x[n].body.b > h - 16 + 1) problems.push(`${at}: open ${n} comes within 16px of the bottom (${Math.round(x[n].body.b)} of ${h})`);
        if (x[n].body.l < -1 || x[n].body.r > w + 1) problems.push(`${at}: open ${n} leaves the screen`);
        if (meets(x[n].body, x.extra.rail)) problems.push(`${at}: open ${n} runs into the brush rail`);
        if (x.extra.toolbar.some((b) => meets(x[n].body, b))) problems.push(`${at}: open ${n} runs into the toolbar`);
        await setOpen(n, false);
      }
      await closeAll();
    }
    t.ok(!problems.length, `on ${sizes.length} iPad screens, no tab overlaps or leaves the screen, and no open panel covers a tab, the controls or the toolbar${problems.length ? `: ${problems.join('; ')}` : ''}`);
    // Armature mode's one panel docks left too, on the same screens.
    await armaturePanelSide(page, base, t, sizes);
  },

  // Mask and Extract live in the Model panel now, as its own section, and
  // act on the active object as before; the Tool panel has no Mask section
  // left. The mask keys (Ctrl + A / I / C / E) and the Mask brush (Ctrl +
  // pen drag) are as they were, and Ctrl + E extracts at the Model panel's
  // thickness.
  async maskModel(page, base, t) {
    await openForInput(page, base);
    const dev = await devices(page);
    // Masked share of the active object: 0 for none, 1 for all, and how
    // many vertices sit part-way.
    const mask = () =>
      page.evaluate(() => {
        const m = window.__sculpt.session.getMesh();
        const mat = m.getMaterials();
        const n = m.getNbVertices();
        let masked = 0;
        let partial = 0;
        for (let i = 0; i < n; i++) {
          const v = mat[i * 3 + 2];
          masked += 1 - v;
          if (v > 0.01 && v < 0.99) partial++;
        }
        return { masked: masked / n, partial };
      });
    const sections = await page.evaluate(() => {
      const heads = (sel) => [...document.querySelectorAll(`${sel} .section h3`)].map((h) => h.textContent);
      const model = document.querySelector('.panel--model');
      const sec = [...model.querySelectorAll('.section')].find((s) => s.querySelector('h3')?.textContent === 'Mask');
      return {
        tool: heads('.panel--sculpt'),
        model: heads('.panel--model'),
        controls: sec ? [...sec.querySelectorAll('button, label.compact > span:first-child')].map((e) => e.textContent) : [],
      };
    });
    t.ok(!sections.tool.includes('Mask'), `the Tool panel has no Mask section (${sections.tool.join(', ')})`);
    t.ok(sections.model.includes('Mask'), `the Model panel has one (${sections.model.join(', ')})`);
    t.eq(sections.controls.join(', '), 'Darken, Blur, Sharpen, Invert, Clear, Extract thickness, Extract masked', 'with the darkening, the four operations and Extract');
    const press = (label) =>
      page.evaluate((l) => {
        const sec = [...document.querySelectorAll('.panel--model .section')].find((s) => s.querySelector('h3')?.textContent === 'Mask');
        [...sec.querySelectorAll('button')].find((b) => b.textContent === l).click();
      }, label);

    await page.evaluate(() => document.activeElement?.blur?.());
    await page.keyboard.press('Control+a');
    let m = await mask();
    t.near(m.masked, 1, 1e-6, 'Ctrl + A still masks the whole object');
    await press('Invert');
    m = await mask();
    t.near(m.masked, 0, 1e-6, "the Model panel's Invert unmasks it all");
    await page.keyboard.press('Control+i');
    t.near((await mask()).masked, 1, 1e-6, 'Ctrl + I inverts it back');
    await press('Clear');
    t.near((await mask()).masked, 0, 1e-6, 'and Clear clears it');

    // The Mask brush: Ctrl + a pen drag over the sphere paints a mask.
    await page.keyboard.press('3');
    const [cx, cy] = await screenOf(page, 'Sphere');
    await dev.penDrag(line([cx - 60, cy], [cx + 60, cy]), null, 2);
    await settle(page);
    m = await mask();
    t.ok(m.masked > 0.001 && m.masked < 0.9, `the Mask brush (Ctrl + pen drag) still paints a mask (${(m.masked * 100).toFixed(1)}% masked)`);
    const undoes = await page.evaluate(() => {
      const s = window.__sculpt.session;
      const before = s.getStateManager()._curUndoIndex;
      s.undo();
      return before - s.getStateManager()._curUndoIndex;
    });
    t.ok(undoes === 1 && (await mask()).masked < 1e-6, 'and one undo takes it off');

    // Half the sphere masked: Blur feathers the edge, Sharpen firms it.
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      const mesh = session.getMesh();
      const v = mesh.getVertices();
      const mat = mesh.getMaterials();
      for (let i = 0; i < mesh.getNbVertices(); i++) mat[i * 3 + 2] = v[i * 3] > 0 ? 0 : 1;
      const masking = session.getSculptManager()._tools.find((tool) => tool && typeof tool.extract === 'function');
      masking.updateAndRenderMask();
    });
    const half = await mask();
    await press('Blur');
    const blurred = await mask();
    await press('Sharpen');
    const sharpened = await mask();
    t.ok(half.partial === 0 && blurred.partial > 0, `Blur feathers a hard mask edge (${half.partial} part-way vertices, then ${blurred.partial})`);
    t.ok(sharpened.partial < blurred.partial, `and Sharpen firms it again (${sharpened.partial})`);

    // Extract, at the panel's thickness, by the button and by Ctrl + E.
    const extract = async (how, thickness) => {
      await page.evaluate((v) => {
        const row = [...document.querySelectorAll('.panel--model label.compact')].find((r) => r.firstElementChild?.textContent === 'Extract thickness');
        const input = row.querySelector('input');
        input.value = String(v);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, thickness);
      const before = await count(page);
      if (how === 'button') await press('Extract masked');
      else {
        await page.evaluate(() => document.activeElement?.blur?.());
        await page.keyboard.press('Control+e');
      }
      return page.evaluate(
        ([b]) => {
          const { session } = window.__sculpt;
          const masking = session.getSculptManager()._tools.find((tool) => tool && typeof tool.extract === 'function');
          const list = session.getMeshes();
          return { added: list.length - b, last: session.getMeshName(list[list.length - 1]), active: session.activeName(), thickness: masking._thickness };
        },
        [before],
      );
    };
    // The slider is in millimetres on real units; the vendor takes world
    // units, centimetres.
    let e = await extract('button', 2);
    t.ok(e.added === 1 && /^Extracted/.test(e.last) && e.active === 'Sphere' && Math.abs(e.thickness - 0.2) < 1e-12, `Extract masked in the Model panel makes an object of the masked half at its thickness, 2 mm (${e.last}, ${e.thickness} cm; ${e.active} stays active)`);
    e = await extract('key', 0.5);
    t.ok(e.added === 1 && Math.abs(e.thickness - 0.05) < 1e-12, `Ctrl + E extracts at the Model panel's thickness (${e.thickness} cm)`);
    const before = await count(page);
    await page.evaluate(() => window.__sculpt.session.undo());
    t.eq(await count(page), before - 1, 'and an undo takes the extraction back');
  },

  // Delete highest (owner request): the Model panel's Topology drops the
  // top of the active object's stack. The button shares Rebuild's row, both
  // on one line at the panel's width on every iPad screen. With the top
  // selected the selection moves to the new top; from lower down it stays
  // where it is. It is one undo step, which brings the level back with its
  // detail, and redo deletes it again; the level slider and the triangle
  // count follow, and with one level left the button is disabled.
  async deleteLevel(page, base, t) {
    page.on('dialog', (d) => void d.accept()); // a subdivision past the soft line asks first
    await openSculpt(page, base, '&q=low');
    await page.evaluate(() => window.__sculpt.modelPanel.setCollapsed(false));
    const topo = () =>
      page.evaluate(() => {
        const { session } = window.__sculpt;
        const panel = document.querySelector('.panel--model');
        const slider = [...panel.querySelectorAll('label.compact')].find((r) => r.firstElementChild?.textContent === 'Level');
        const btn = [...panel.querySelectorAll('button')].find((b) => b.textContent === 'Delete highest');
        const lv = session.getLevels();
        return {
          sel: lv.sel,
          levels: lv.levels,
          max: slider ? Number(slider.querySelector('input').max) : null,
          value: slider ? Number(slider.querySelector('input').value) : null,
          readout: slider?.querySelector('.sculpt-panel__val')?.textContent ?? null,
          tris: session.getMesh().getNbTriangles(),
          button: btn ? { disabled: btn.disabled } : null,
          history: session.getStateManager()._curUndoIndex,
        };
      });
    const show = (s) => `level ${s.sel + 1}/${s.levels}, slider ${s.value} of ${s.max} reading ${s.readout}, ${s.tris} tris`;
    const statsTris = (n) =>
      page
        .waitForFunction((k) => document.querySelector('.bz-details [data-fact="tris"] .bz-details__val')?.textContent === k.toLocaleString('en-US'), n, { timeout: 5000 })
        .then(() => true)
        .catch(() => false);
    const del = () =>
      page.evaluate(() => [...document.querySelectorAll('.panel--model button')].find((b) => b.textContent === 'Delete highest').click());
    // Delete highest and Rebuild, where they sit: one row, each on one
    // line, inside the panel.
    const ends = () =>
      page.evaluate(() => {
        const panel = document.querySelector('.panel--model');
        const topo = panel.querySelector('.sculpt-panel__topo').getBoundingClientRect();
        const find = (label) => [...panel.querySelectorAll('button')].find((b) => b.textContent === label);
        const box = (b) => {
          const r = b.getBoundingClientRect();
          return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), h: Math.round(r.height) };
        };
        const [rebuild, del, lower] = [find('Rebuild'), find('Delete highest'), find('Lower')];
        return {
          row: !!del && del.parentElement === rebuild?.parentElement,
          rebuild: rebuild && box(rebuild),
          del: del && box(del),
          lower: lower && box(lower),
          inside: !!del && !!rebuild && box(rebuild).l >= topo.left - 0.5 && box(del).r <= topo.right + 0.5,
          title: del?.title ?? '',
          old: !!find('Delete highest level'),
        };
      });
    const fits = (e) => e.row && e.inside && e.del.t === e.rebuild.t && e.del.h === e.rebuild.h && e.del.h === e.lower.h && e.del.t > e.lower.t;

    // Three levels at least, and detail on the top one that only it has.
    await page.evaluate(() => {
      const { session } = window.__sculpt;
      while (session.getLevels().levels < 3) {
        if (session.getLevels().sel !== session.getLevels().levels - 1) session.selectLevel(session.getLevels().levels - 1);
        session.subdivide();
      }
      session.selectLevel(session.getLevels().levels - 1);
      const m = session.getMesh();
      const v = m.getVertices();
      for (let i = 0; i < m.getNbVertices(); i++) v[i * 3 + 1] += 0.4 * Math.sin(i * 0.37);
      window.__topDetail = Float32Array.from(v.subarray(0, m.getNbVertices() * 3));
    });
    const sameDetail = () =>
      page.evaluate(() => {
        const m = window.__sculpt.session.getMesh();
        const v = m.getVertices();
        const want = window.__topDetail;
        if (m.getNbVertices() * 3 !== want.length) return Infinity;
        let worst = 0;
        for (let i = 0; i < want.length; i++) worst = Math.max(worst, Math.abs(v[i] - want[i]));
        return worst;
      });

    let s = await topo();
    const start = s;
    t.ok(s.levels >= 3 && s.sel === s.levels - 1 && s.button && !s.button.disabled, `the button is there, enabled, with the top level selected (${show(s)})`);
    // The panel slides in; where the buttons sit is where it ends up.
    await page.addStyleTag({ content: '.panel { transition: none !important; }' });
    let e = await ends();
    t.ok(fits(e) && !e.old, `Delete highest sits on Rebuild's row, under Lower, Higher and Subdivide, each on one line inside the panel (${JSON.stringify(e)})`);
    t.ok(/top subdivision level and its detail/.test(e.title), `its title still says it in full ("${e.title}")`);
    const wide = page.viewportSize();
    const misfits = [];
    for (const [w, h] of [[1180, 820], [744, 1133], [1366, 1024]]) {
      await page.setViewportSize({ width: w, height: h });
      await page.waitForTimeout(100);
      e = await ends();
      if (!fits(e)) misfits.push(`${w}x${h}: ${JSON.stringify(e)}`);
    }
    await page.setViewportSize(wide);
    t.ok(!misfits.length, `and so on the iPad's screens${misfits.length ? `: ${misfits.join('; ')}` : ''}`);
    const lowerTris = await page.evaluate(() => {
      const mul = window.__sculpt.session.getMesh();
      return mul._meshes[mul._meshes.length - 2].getNbTriangles();
    });

    // From the top: the selection moves to the new top.
    await del();
    s = await topo();
    t.ok(s.levels === start.levels - 1 && s.sel === s.levels - 1, `with the top selected, the top level goes and the selection moves to the new top (${show(s)})`);
    t.ok(s.max === s.levels && s.value === s.levels && s.readout === `${s.levels}/${s.levels}`, 'the level slider follows');
    t.ok(s.tris === lowerTris && (await statsTris(s.tris)), `and the triangle count with it (${s.tris})`);
    t.eq(s.history - start.history, 2, 'two vendor states pushed (the selection, then the deletion)');

    await page.evaluate(() => document.activeElement?.blur?.());
    await page.keyboard.press('Control+z');
    s = await topo();
    let off = await sameDetail();
    t.ok(s.levels === start.levels && s.sel === start.sel && s.history === start.history, `one undo puts the level back, selected (${show(s)})`);
    t.ok(off < 1e-4, `with its detail (worst vertex off by ${off.toExponential(1)})`);
    t.ok(s.tris === start.tris && (await statsTris(s.tris)), 'and the triangle count back');
    await page.keyboard.press('Control+Shift+z');
    s = await topo();
    t.ok(s.levels === start.levels - 1 && s.sel === s.levels - 1, `redo deletes it again (${show(s)})`);
    await page.keyboard.press('Control+z');
    s = await topo();
    off = await sameDetail();
    t.ok(s.levels === start.levels && s.sel === start.sel && off < 1e-4, `and undo restores it again, detail and all (off by ${off.toExponential(1)})`);

    // From lower down: the selection stays where it is.
    await page.evaluate(() => window.__sculpt.session.selectLevel(0));
    const low = await topo();
    await del();
    s = await topo();
    t.ok(s.levels === start.levels - 1 && s.sel === 0 && s.tris === low.tris, `from level 1 the top goes and the selection stays on level 1 (${show(s)})`);
    t.ok(s.max === s.levels && s.readout === `1/${s.levels}`, 'the slider says so');
    await page.evaluate(() => window.__sculpt.session.undo());
    s = await topo();
    t.ok(s.levels === start.levels && s.sel === 0 && s.history === low.history, `one undo brings it back, the selection still on level 1 (${show(s)})`);
    await page.evaluate(() => window.__sculpt.session.redo());
    s = await topo();
    t.ok(s.levels === start.levels - 1 && s.sel === 0, `redo deletes it again from there (${show(s)})`);
    await page.evaluate(() => window.__sculpt.session.undo());
    // Stepping up is an edit of its own, so it comes after the redo.
    await page.evaluate(() => window.__sculpt.session.selectLevel(window.__sculpt.session.getLevels().levels - 1));
    off = await sameDetail();
    t.ok(off < 1e-4, `undone again and stepped up to, the top level has its detail (off by ${off.toExponential(1)})`);
    await page.evaluate(() => window.__sculpt.session.selectLevel(0));

    // Down to one level: nothing left to delete.
    for (let i = 0; i < 10 && (await topo()).levels > 1; i++) await del();
    s = await topo();
    const refused = await page.evaluate(() => window.__sculpt.session.deleteHighestLevel());
    t.ok(s.levels === 1 && s.button?.disabled && !refused, `with one level the button is disabled and the delete refuses (${show(s)})`);
  },

  // Ambient occlusion outside sculpt mode (a regression the last change
  // found): the Render panel used to apply its own starting model on every
  // build, and it started on the cavity, which only sculpt mode's composite
  // draws - so the viewer, the editors and Armature mode had no AO at all.
  // Now GTAO is on by default at its calibrated values, a saved GTAO or Off
  // comes back as saved, the panel offers GTAO and Off there (Cavity only
  // in sculpt mode), and the uploader's preview keeps it. An armature saved on the old forced cavity comes back on GTAO.
  async aoViewer(page, base, t) {
    const aoState = () =>
      page.evaluate(() => {
        const v = window.__bozzetto;
        // Armature draws through the still frame's sum (anti-aliasing when
        // still): the picture is what the sum is of.
        const raw = v.pipeline.outputNode;
        const out = raw === v.accumulateOut ? v.accumulateInput : raw;
        const sel = [...document.querySelectorAll('.panel label.label-row')].find((l) => l.firstElementChild?.textContent === 'Model' && l.closest('.section')?.querySelector('h3')?.textContent === 'Ambient occlusion')?.querySelector('select');
        return {
          ao: v.getAOState(),
          cavity: v.getSculptAO().strength,
          out: out === v.composites.viewer.ao ? 'gtao' : out === v.composites.viewer.plain ? 'plain' : 'other',
          options: sel ? [...sel.options].map((o) => o.value).join(',') : null,
          model: sel?.value ?? null,
        };
      });
    const viewer = async (ao) => {
      await page.unroute('**/timelapses/demo/manifest.json');
      if (ao) {
        await page.route('**/timelapses/demo/manifest.json', async (route) => {
          const res = await route.fetch();
          const manifest = await res.json();
          await route.fulfill({ response: res, json: { ...manifest, ao } });
        });
      }
      await page.goto(`${base}/?tl=demo`, { waitUntil: 'domcontentloaded' });
      await page.waitForFunction(() => !!window.__bozzetto?.pipeline && !document.getElementById('overlay'), null, { timeout: 90_000 });
      await page.waitForTimeout(250);
    };

    await viewer(null);
    let s = await aoState();
    t.ok(s.ao.enabled && s.out === 'gtao', `the viewer at ?tl=demo renders with GTAO (${s.out})`);
    t.ok(s.ao.intensity === AO_DEFAULT.intensity && s.ao.radius === AO_DEFAULT.radius, `at its calibrated defaults (strength ${s.ao.intensity}, radius ${s.ao.radius})`);
    // The viewer has no look panels (the look is Present's), so there is no model list to read here.
    await viewer({ enabled: false, intensity: 1, radius: 0.3 });
    s = await aoState();
    t.ok(!s.ao.enabled && s.out === 'plain', `a project saved with AO off opens with it off (${s.out})`);
    await viewer({ enabled: true, intensity: 1.5, radius: 0.45 });
    s = await aoState();
    t.ok(s.ao.enabled && s.out === 'gtao' && s.ao.intensity === 1.5 && s.ao.radius === 0.45, `one saved on GTAO opens on it, at its own values (${s.ao.intensity}, ${s.ao.radius})`);
    await page.unroute('**/timelapses/demo/manifest.json');

    // Armature is Sculpt's working view on the same page: it has no ambient occlusion setting of its own.
    // The settings: enabled, strength and the radius in cm. `radius` is a share of the subject (cm over the subject's
    // size), so it follows the mannequin in Armature and is left out.
    const aoOf = (st) => ({ ao: { enabled: st.ao.enabled, intensity: st.ao.intensity, radiusCm: st.ao.radiusCm }, cavity: st.cavity, out: st.out });
    const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const armature = async () => {
      await openArmature(page, base);
      await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 30_000 });
    };
    // (a) the state Armature shows is the state Sculpt shows, on the same page, and it is the same after coming back.
    await openSculpt(page, base, '&q=low');
    await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 30_000 });
    const inSculpt = aoOf(await aoState());
    await page.keyboard.press('Shift+1');
    await page.waitForFunction(() => document.querySelector('.bz-ws__step[aria-current="step"]')?.textContent === 'Armature', null, { timeout: 30_000 });
    await page.waitForTimeout(600);
    const inArmature = aoOf(await aoState());
    t.ok(same(inArmature, inSculpt), `Armature shows what Sculpt shows: the same ambient occlusion (Sculpt ${JSON.stringify(inSculpt)}, Armature ${JSON.stringify(inArmature)})`);
    await page.keyboard.press('Shift+2');
    await page.waitForFunction(() => document.querySelector('.bz-ws__step[aria-current="step"]')?.textContent === 'Sculpt', null, { timeout: 30_000 });
    await page.waitForTimeout(600);
    const backInSculpt = aoOf(await aoState());
    t.ok(same(backInSculpt, inSculpt), `and still the same after Shift+2 back to Sculpt (${JSON.stringify(backInSculpt)})`);
    // (b) an armature saved with an old ambient occlusion choice (AO off, the cavity the panel used to force): opening it changes nothing.
    await armature();
    const before = aoOf(await aoState());
    await page.evaluate(async () => {
      const v = window.__bozzetto;
      v.setAO({ enabled: false });
      v.setSculptAO({ strength: 0.9 });
      await window.__armature.save();
    });
    await page.evaluate((c) => {
      const v = window.__bozzetto;
      v.setAO({ enabled: true });
      v.setSculptAO({ strength: c });
    }, before.cavity);
    await armature();
    const after = aoOf(await aoState());
    t.ok(same(after, before), `an armature saved with an old AO choice leaves the state as it was (${JSON.stringify(after)}, before ${JSON.stringify(before)})`);

    // Create's preview.
    await page.goto(`${base}/create/`, { waitUntil: 'domcontentloaded' });
    await page.setInputFiles('.panel--frames input[type="file"]', resolve('dist/timelapses/demo/frames/sd/0000.glb'));
    await page.waitForFunction(() => !!document.querySelector('.panel--render'), null, { timeout: 90_000 });
    await page.waitForFunction(() => !!window.__bozzetto?.pipeline, null, { timeout: 90_000 });
    // The panel builds its rows when it opens.
    await page.evaluate(() => document.querySelector('.panel--render.panel--collapsed')?.querySelector('.panel__handle').click());
    const preview = await page.evaluate(() => {
      const sel = [...document.querySelectorAll('.panel--render label.label-row')].find((l) => l.firstElementChild?.textContent === 'Model' && l.closest('.section')?.querySelector('h3')?.textContent === 'Ambient occlusion')?.querySelector('select');
      return { options: sel ? [...sel.options].map((o) => o.value).join(',') : null, model: sel?.value ?? null };
    });
    t.ok(preview.options === 'off,gtao' && preview.model === 'gtao', `the Create workspace's preview is on GTAO, offering GTAO and Off (${preview.options}: ${preview.model})`);
  },

  // The environment's intensity on a usable scale (owner call: at the
  // renderer's 1 the default map overpowers the key light, and the owner
  // works at about 0.1). 1 on the slider is 0.2 to the renderer, the
  // slider's 0..2 its 0..0.4, and an environment starts at 1. The plate
  // shown as the background has a brightness of its own beside Bg blur,
  // so the light no longer dims or brightens it. A record from before the
  // rescale has no version mark and is read on the old scale - through a
  // look, the way every saved look, autosave, .bozz file and armature
  // comes back, and through a project's manifest, the way a published
  // project does - and renders the light and the
  // plate it rendered before; a new record round-trips.
  async envScale(page, base, t) {
    await openSculpt(page, base, '&q=low');
    const env = () =>
      page.evaluate(() => {
        const v = window.__bozzetto;
        return { state: v.environment.getState(), light: v.scene.environmentIntensity, plate: v.scene.backgroundIntensity };
      });
    const showEnv = (e) => `slider ${e.state.intensity}, plate ${e.state.bgBrightness}; renderer ${e.light}, plate ${e.plate}`;
    let e = await env();
    t.ok(
      e.state.v === 2 && e.state.intensity === HDRI_DEFAULT && e.state.bgBrightness === 1 && e.light === HDRI_DEFAULT * ENV_SCALE && e.plate === 1,
      `a new environment starts at 1 on the slider, ${ENV_SCALE} to the renderer, with the plate at 1, and its record says which scale it is on (${showEnv(e)})`,
    );

    // The panel: the slider's own travel, and the plate's row beside Bg blur.
    t.ok(await openPanel(page, 'Render'), 'the Render panel opens');
    // Present: the Environment light (the HDRI select and its Intensity) is the Scene tab's, not the Lighting tab's.
    await page.evaluate(() => {
      const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Scene');
      if (p?.classList.contains('panel--collapsed')) p.querySelector('.panel__handle').click();
      const sel = [...p.querySelectorAll('[data-role="environment-light"] label.label-row')].find((l) => l.firstElementChild?.textContent === 'HDRI').querySelector('select');
      sel.value = 'studio-neutral';
      sel.dispatchEvent(new Event('change'));
    });
    await page.waitForFunction(() => !!window.__bozzetto.scene.environment, null, { timeout: 30_000 });
    const intensity = await page.evaluate(() => {
      const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Scene');
      const row = [...p.querySelectorAll('[data-role="environment-light"] label.compact')].find((r) => r.firstElementChild?.textContent === 'Intensity');
      const input = row.querySelector('input[type=range]');
      return { min: Number(input.min), max: Number(input.max), thumb: Number(input.value) };
    });
    const plate = await sliderRow(page, 'Render', 'Bg brightness');
    const order = await page.evaluate(() => {
      const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Scene');
      const row = [...p.querySelectorAll('label.compact')].find((r) => r.firstElementChild?.textContent === 'Bg brightness');
      return row?.previousElementSibling?.firstElementChild?.textContent ?? null;
    });
    t.ok(intensity.min === 0 && intensity.max === 2 && intensity.thumb === HDRI_DEFAULT, `the HDRI's Intensity still runs 0..2, at ${intensity.thumb}`);
    t.ok(plate?.shown && plate.min === 0 && plate.max === 2 && plate.thumb === 1 && order === 'Bg blur', `a Bg brightness row follows Bg blur, 0..2 from 1 (after ${order})`);
    const slide = (caption, nth, value) =>
      page.evaluate(
        ([c, k, v]) => {
          // Both are the Scene tab's: Intensity the Environment light's row, Bg brightness beside Bg blur.
          const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Scene');
          const rows = [...p.querySelectorAll(c === 'Intensity' ? '[data-role="environment-light"] label.compact' : 'label.compact')].filter((r) => r.firstElementChild?.textContent === c);
          const input = rows[k].querySelector('input');
          input.value = String(v);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        },
        [caption, nth, value],
      );
    await slide('Bg brightness', 0, 1.5);
    e = await env();
    t.ok(e.plate === 1.5 && e.light === HDRI_DEFAULT * ENV_SCALE, `the plate brightens on its own slider, the light as it was (${showEnv(e)})`);
    await slide('Intensity', 0, 0.5);
    e = await env();
    t.ok(e.light === 0.5 * ENV_SCALE && e.plate === 1.5, `and the light dims on Intensity, the plate as it was (${showEnv(e)})`);

    // A new record round-trips, as a look and through a scene file.
    const fresh = await page.evaluate(async () => {
      const v = window.__bozzetto;
      window.__newLook = v.getLook();
      window.__envFile = await window.__sculpt.file.pack();
      v.environment.setIntensity(1.8);
      v.environment.setBackgroundBrightness(0.3);
      await v.applyLook(window.__newLook);
      return window.__newLook.environment;
    });
    e = await env();
    t.ok(fresh.v === 2 && fresh.intensity === 0.5 && fresh.bgBrightness === 1.5, `the record written carries the scale's mark and both values (${JSON.stringify(fresh)})`);
    t.ok(e.state.intensity === 0.5 && e.state.bgBrightness === 1.5 && e.light === 0.5 * ENV_SCALE && e.plate === 1.5, `and comes back as it was written (${showEnv(e)})`);
    await page.evaluate(async () => {
      window.__bozzetto.environment.setIntensity(1.8);
      window.__bozzetto.environment.setBackgroundBrightness(0.3);
      await window.__sculpt.file.open(window.__envFile);
    });
    e = await env();
    t.ok(e.state.intensity === 0.5 && e.state.bgBrightness === 1.5 && e.light === 0.5 * ENV_SCALE && e.plate === 1.5, `so does a scene file saved with it (${showEnv(e)})`);

    // Old records, through a look: the default c7cf570 saved (0.25 on the
    // old scale), and another strength. Before, the renderer and the plate
    // both took the stored number as it was.
    const asOld = (intensity) =>
      page.evaluate(async (i) => {
        const v = window.__bozzetto;
        const old = { ...window.__newLook.environment, intensity: i };
        delete old.v;
        delete old.bgBrightness;
        await v.applyLook({ environment: old });
        window.dispatchEvent(new CustomEvent('bozzetto:look-restored'));
      }, intensity);
    // What each reads on the slider now: the old number over the scale,
    // tidied (0.6 / 0.2 is 2.9999999999999996 in floating point).
    for (const [old, slider] of [[0.25, 1.25], [0.6, 3], [1.7, 8.5]]) {
      await asOld(old);
      e = await env();
      t.ok(
        e.light === old && e.plate === old && e.state.v === 2 && e.state.intensity === slider && e.state.bgBrightness === old,
        `a look saved at ${old} before the rescale renders its light and its plate at ${old}, as before, and reads ${slider} on the slider now (${showEnv(e)})`,
      );
    }
    const shown = {
      intensity: await page.evaluate(() => {
        // The HDRI's row is the Environment light's, in the Scene tab.
        const p = [...document.querySelectorAll('.panel')].find((el) => el.dataset.panel === 'Scene');
        if (p?.classList.contains('panel--collapsed')) p.querySelector('.panel__handle').click();
        const row = p && [...p.querySelectorAll('[data-role="environment-light"] label.compact')].find((r) => r.firstElementChild?.textContent === 'Intensity');
        const input = row.querySelector('input[type=range]');
        const val = row.querySelector('.slider-val, .sculpt-panel__val');
        return { thumb: Number(input.value), readout: val && !val.hidden ? val.textContent : null };
      }),
      plate: await sliderRow(page, 'Render', 'Bg brightness'),
    };
    t.ok(Math.abs(shown.intensity.thumb - 2) < 1e-9 && shown.intensity.readout === '8.50' && shown.plate.thumb === 1.7, `the panel shows the converted values (Intensity pinned at 2 reading ${shown.intensity.readout}, plate ${shown.plate.thumb})`);

    // Old and new records through a project's manifest: the same light and
    // the same plate for the same scene.
    const manifest = async (environment) => {
      await page.unroute('**/timelapses/demo/manifest.json');
      await page.route('**/timelapses/demo/manifest.json', async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: { ...(await res.json()), environment } });
      });
      // A minute: on SwiftShader, leaving a viewer page that is still
      // drawing (its shadow passes in software) takes about half of one.
      await page.goto(`${base}/?tl=demo`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      await page.waitForFunction(() => !!window.__bozzetto?.scene.environment && !document.getElementById('overlay'), null, { timeout: 90_000 });
      return page.evaluate(() => {
        const v = window.__bozzetto;
        return {
          state: v.environment.getState(),
          light: v.scene.environmentIntensity,
          plate: v.scene.backgroundIntensity,
          shown: v.environment.backgroundMap() !== null,
        };
      });
    };
    const record = { id: 'studio-neutral', background: 'hdri', bgColor: '#1c1814', rotation: 30, blur: 0.2 };
    const before = await manifest({ ...record, intensity: 0.5 });
    t.ok(
      before.light === 0.5 && before.plate === 0.5 && before.shown && before.state.intensity === 2.5 && before.state.bgBrightness === 0.5,
      `a project published before the rescale opens at its old light and plate, 0.5 and 0.5 (${showEnv(before)})`,
    );
    const after = await manifest({ ...record, v: 2, intensity: 2.5, bgBrightness: 0.5 });
    t.ok(after.light === before.light && after.plate === before.plate && after.shown, `and one written on the new scale with the same values renders the same (${showEnv(after)})`);
    await page.unroute('**/timelapses/demo/manifest.json');
  },

  // Hold L in Armature mode (owner request, as in sculpt mode): the drag
  // moves the key light - across swings it round, up and down raises and
  // lowers it, half a degree a pixel - and does nothing else, wherever it
  // starts: off the figure it does not orbit, on a part it picks nothing,
  // on the selection's gizmo it turns no joint, on a ball it grabs none.
  // Let go of L and each of those presses does what it always did, the
  // light staying put. The key is in the hotkey guide and in Preferences,
  // where it can be rebound.
  async armatureLight(page, base, t) {
    await openArmature(page, base);
    await page.waitForFunction(() => !document.getElementById('overlay'), null, { timeout: 30_000 });
    // Armature is a workspace of the Sculpt page and is lit as Sculpt is (step C): the key light
    // alone is on and casts; the fill and the rim are off, as in Sculpt. The look is the scene's.
    const casts = () =>
      page.evaluate(() => {
        const L = window.__bozzetto.lighting;
        const box = Object.fromEntries(L.state().map((l) => [l.id, l.castShadow]));
        return { ...box, live: ['key', 'fill', 'rim'].filter((id) => L.casts(id)).join(','), v: L.serialize().v };
      });
    let cast = await casts();
    t.ok(cast.live === 'key', `Armature in the page is lit as Sculpt is: the key casts, the fill and the rim are off (casting: ${cast.live})`);
    await page.evaluate(() => window.__armature.select('upperarm.L'));
    const state = () =>
      page.evaluate(() => {
        const v = window.__bozzetto;
        const a = window.__armature;
        const key = v.lighting.state().find((l) => l.id === 'key');
        const cam = v.getCameraState();
        return {
          az: key.azimuth,
          el: key.elevation,
          camera: [...cam.position, ...cam.target].map((x) => x.toFixed(3)).join(','),
          pose: JSON.stringify(a.state()),
          selected: a.selected(),
        };
      });
    // The camera at rest: the framing at boot may still be settling.
    let camera = '';
    let still = 0;
    for (let i = 0; i < 40 && still < 3; i++) {
      const now = (await state()).camera;
      still = now === camera ? still + 1 : 0;
      camera = now;
      await page.waitForTimeout(400);
    }
    // Where each drag starts, in whole pixels so the light's steps are
    // exact: the selected upper arm's gizmo, the root's ball, the other
    // thigh (a part well clear of both) and bare canvas.
    const at = await page.evaluate(() => {
      const a = window.__armature;
      const arm = a.armature;
      const round = (p) => (p ? [Math.round(p[0]), Math.round(p[1])] : null);
      const canvas = window.__bozzetto.captureCanvas;
      const r = canvas.getBoundingClientRect();
      const thigh = arm.jointWorld('thigh.R').add(arm.jointWorld('shin.R')).multiplyScalar(0.5);
      const bare = [Math.round(r.left + r.width * 0.2), Math.round(r.top + r.height * 0.5)];
      return {
        gizmo: round(a.onScreen(...arm.jointWorld('upperarm.L').toArray())),
        ball: round(a.ballOnScreen('root')),
        part: round(a.onScreen(thigh.x, thigh.y, thigh.z)),
        bare,
        bareIsCanvas: document.elementFromPoint(...bare) === canvas,
      };
    });
    t.ok(!!at.gizmo && !!at.ball && !!at.part && at.bareIsCanvas, `the drags start on the selection's gizmo ${at.gizmo}, the root's ball ${at.ball}, the right thigh ${at.part} and bare canvas ${at.bare}`);
    const drag = async (from, [dx, dy], withL) => {
      await page.mouse.move(...from);
      if (withL) await page.keyboard.down('l');
      await page.mouse.down();
      await page.mouse.move(from[0] + dx, from[1] + dy, { steps: 4 });
      await page.mouse.up();
      if (withL) await page.keyboard.up('l');
    };
    await page.evaluate(() => document.activeElement?.blur?.());
    const start = await state();
    const steps = [
      [at.bare, [80, -20]],
      [at.gizmo, [40, 30]],
      [at.ball, [50, 20]],
      [at.part, [-30, -10]],
    ];
    for (const [from, by] of steps) await drag(from, by, true);
    const held = await state();
    const across = steps.reduce((n, [, [dx]]) => n + dx, 0);
    const up = -steps.reduce((n, [, [, dy]]) => n + dy, 0);
    t.ok(
      held.az === start.az + across * 0.5 && held.el === start.el + up * 0.5,
      `with L held, the drags turn the key light by half a degree a pixel (azimuth ${start.az} to ${held.az}, elevation ${start.el} to ${held.el})`,
    );
    t.eq(held.camera, start.camera, 'and none of them orbits');
    t.ok(held.pose === start.pose, 'the gizmo turns no joint and the ball moves nothing: the pose is as it was');
    t.eq(held.selected, 'upperarm.L', 'and the part pressed is not picked');

    // L let go: the same presses do what they always did, and the light
    // stays where the drags left it.
    await drag(at.gizmo, steps[1][1], false);
    let s = await state();
    t.ok(s.pose !== held.pose && s.az === held.az && s.el === held.el, 'without L, the same drag on the gizmo turns the joint');
    // The handles win over the parts within their 44 px pick shapes, and the root's box, with its 22 px
    // margin, covers the whole of a thigh at this camera: press the shin, midway between knee and ankle.
    const mid = await page.evaluate(() => {
      const a = window.__armature;
      const arm = a.armature;
      const knee = arm.jointWorld('shin.R');
      const ankle = arm.jointWorld('foot.R');
      const round = (p) => [Math.round(p[0]), Math.round(p[1])];
      return [0.5, 0.4, 0.6].map((f) => round(a.onScreen(...knee.clone().lerp(ankle, f).toArray())));
    });
    for (const from of mid) {
      await page.mouse.click(...from);
      s = await state();
      if (s.selected === 'shin.R') break;
    }
    t.ok(s.selected === 'shin.R' && s.az === held.az, `a click on the shin, clear of the handles, picks it (${s.selected})`);
    await page.evaluate(() => window.__armature.select(null));
    const turned = s.pose;
    await drag(at.ball, steps[2][1], false);
    s = await state();
    t.ok(s.pose !== turned && s.az === held.az && s.el === held.el, "the root's ball moves the figure");
    await drag(at.bare, steps[0][1], false);
    await page.waitForTimeout(300);
    s = await state();
    t.ok(s.camera !== held.camera && s.az === held.az && s.el === held.el, 'and the drag off the figure orbits');

    // The key, where keys are listed.
    const listed = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.help-guide .help-row')].find((r) => r.textContent.includes('Move the key light'));
      return row ? [...row.querySelectorAll('kbd')].map((k) => k.textContent).join('+') : null;
    });
    t.eq(listed, 'L', 'the hotkey guide lists L for the key light in Armature mode');
    await page.keyboard.press('Control+Comma');
    const pref = await page.evaluate(() => {
      const row = [...document.querySelectorAll('.prefs__row')].find((r) => r.querySelector('.prefs__label')?.textContent.includes('Move the key light'));
      return row ? [...row.querySelectorAll('.prefs__key kbd')].map((k) => k.textContent).join('+') : null;
    });
    await page.keyboard.press('Escape');
    t.eq(pref, 'L', 'and Preferences has it, on L, to rebind');

    // Sculpt mode's own, through the same code: the same drag over the
    // sphere turns the light the same, and sculpts nothing.
    await openForInput(page, base);
    const [cx, cy] = await screenOf(page, 'Sphere');
    const from = [Math.round(cx), Math.round(cy)];
    const keyOf = () => page.evaluate(() => window.__bozzetto.lighting.state().find((l) => l.id === 'key'));
    cast = await casts();
    t.ok(cast.key && cast.fill && cast.rim, `Sculpt's own look still has all three Casts shadow boxes ticked (key ${cast.key}, fill ${cast.fill}, rim ${cast.rim})`);
    const before = await keyOf();
    const sum = await meshSum(page);
    const strokes = await strokeCount(page);
    await page.evaluate(() => document.activeElement?.blur?.());
    await drag(from, [60, -20], true);
    const after = await keyOf();
    t.ok(
      after.azimuth === before.azimuth + 30 && after.elevation === before.elevation + 10 && (await meshSum(page)) === sum && (await strokeCount(page)) === strokes,
      `in sculpt mode the same drag turns it the same, sculpting nothing (azimuth ${before.azimuth} to ${after.azimuth}, elevation ${before.elevation} to ${after.elevation})`,
    );
  },

  // Updates to the installed app (owner request: "a little progress bar or
  // notice when an update is found and applied"). Two builds of this tree
  // and one origin: the old build installed and in control, then the site
  // switched to the new one, as a deploy does. On the gallery the download
  // shows its progress and the update goes in there and then, the page
  // saying what it is on now; in Sculpt and Armature it waits for Reload,
  // which keeps the work (and asks first when the autosave cannot); an
  // install with a file missing says so, and Try again recovers once the
  // file is served. The hotkey guide names the version and checks for
  // updates.
  async updates(page, base, t) {
    const pkg = JSON.parse(readFileSync(resolve('package.json'), 'utf8'));
    const OLD = `${pkg.version} (1111111)`;
    const NEW = `${pkg.version} (2222222)`;
    const browser = page.context().browser();

    const built = Date.now();
    const { dir, older, newer } = await twoBuilds(`1111111${'a'.repeat(33)}`, `2222222${'b'.repeat(33)}`);
    const oldMain = mainScript(older);
    const newMain = mainScript(newer);
    t.ok(oldMain && newMain && oldMain !== newMain, `two builds, two main scripts (${oldMain}, ${newMain}; ${Math.round((Date.now() - built) / 1000)} s to build)`);
    const site = { root: older, gone: new Set(), slow: 0 };
    const server = await serve(() => site.root, 0, {
      gone: (path) => site.gone.has(path),
      // The new build's files arrive slowly enough for the download to be watched.
      delay: (path) => (site.root === newer && /^\/assets\/|\.html$/.test(path) ? site.slow : 0),
    });
    const origin = server.base;

    /** A fresh device: its own storage and worker, and what the page says and asks (`answer` is the reply). */
    const device = async () => {
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const log = await noticeLog(ctx);
      const p = await ctx.newPage();
      const d = { ctx, p, log, errors: [], warnings: [], dialogs: [], answer: true };
      p.on('pageerror', (e) => d.errors.push(String(e)));
      p.on('console', (m) => {
        if (m.type() === 'warning') d.warnings.push(m.text());
      });
      p.on('dialog', (dlg) => {
        d.dialogs.push(dlg.message());
        void (d.answer ? dlg.accept() : dlg.dismiss());
      });
      return d;
    };
    /** The old build installed on `d`, its worker serving `path`. */
    const install = async (d, path) => {
      site.root = older;
      site.gone.clear();
      site.slow = 0;
      await d.p.goto(`${origin}/`, { waitUntil: 'load' });
      const active = await workerActivated(d.p);
      await d.p.goto(`${origin}${path}`, { waitUntil: 'load' });
      const controlled = await d.p.evaluate(() => !!navigator.serviceWorker.controller);
      return active && controlled && (await runningScript(d.p)) === oldMain;
    };
    const updatedTo = (d) => eventually(d.p, () => d.log.find((e) => e.state === 'updated' && e.shown), 20_000);
    const checked = (d) =>
      eventually(d.p, async () => {
        const said = await d.p.textContent('.help-guide__checked');
        return said && said !== 'Checking…' ? said : null;
      }, 30_000);

    try {
      // The gallery: the download, its progress, the update taken at once.
      let d = await device();
      try {
        t.ok(await install(d, '/'), `the old build is installed and serves the gallery (${oldMain})`);
        t.eq(showNotices(d.log), '', 'a first install says nothing');
        site.root = newer;
        site.slow = 500;
        const t0 = Date.now();
        await d.p.reload({ waitUntil: 'domcontentloaded' }); // a relaunch: the browser looks for an update
        const took = await eventually(d.p, async () => (await runningScript(d.p)) === newMain);
        const secs = Math.round((Date.now() - t0) / 1000);
        const done = await updatedTo(d);
        const seen = showNotices(d.log);
        const steps = d.log.filter((e) => e.state === 'downloading' && /^\d+$/.test(e.bar ?? '')).map((e) => Number(e.bar));
        t.ok(took, `after the deploy the gallery takes the new build by itself, in ${secs} s`);
        t.ok(d.log[0]?.state === 'downloading' && d.log[0].text === 'Downloading update…' && d.log[0].shown, `the download is said as it starts (${seen})`);
        t.ok(steps.some((v) => v > 0 && v < 100) && steps.every((v, i) => i === 0 || v >= steps[i - 1]), `with its progress as the files arrive (${steps.join(', ')}%)`);
        t.ok(d.log.some((e) => e.state === 'applying' && e.text === 'Updating…' && e.shown), 'then Updating… until the reload');
        t.ok(done?.text === `Updated to ${NEW}` && done.page === '/', `and after it: "${done?.text}"`);
        const gone = await eventually(d.p, () => d.log.find((e) => e.state === 'updated' && !e.shown), 15_000);
        await d.p.reload({ waitUntil: 'load' });
        await d.p.waitForTimeout(1500);
        const times = d.log.filter((e) => e.state === 'updated' && e.shown).length;
        t.ok(gone && times === 1, `it goes by itself, and is said once (${times} time(s) over two loads)`);
        t.ok(!d.errors.length, `no page errors on the gallery${d.errors.length ? `: ${d.errors.join(' | ')}` : ''}`);
      } finally {
        await d.ctx.close();
      }

      // Sculpt: the update waits for Reload, which keeps the work.
      d = await device();
      try {
        t.ok(await install(d, '/?sculpt=1&q=low'), 'the old build is installed and serves Sculpt');
        await d.p.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
        await d.p.click('.bz-menuname:text-is("Help")');
        await d.p.click('.file-menu--help .file-menu__item:has-text("Hotkeys")');
        t.eq(await d.p.textContent('.help-guide__ver'), `Bozzetto ${OLD}`, 'the hotkey guide names the version');
        await d.p.click('.help-guide__check');
        t.eq(await checked(d), 'Up to date', 'Check for updates, with nothing newer, says Up to date');
        t.eq(showNotices(d.log), '', 'and no notice comes');

        await d.p.evaluate(() => window.__sculpt.session.addPrimitive('cube'));
        const before = await names(d.p);
        site.root = newer;
        site.slow = 500;
        await d.p.click('.help-guide__check');
        t.eq(await checked(d), 'Update found', 'after a deploy, Check for updates finds the new build');
        const ready = await eventually(d.p, () => d.log.find((e) => e.state === 'ready' && e.shown), 60_000);
        t.ok(ready?.text === 'Update ready' && ready.buttons.join(',') === 'Reload,×', `downloaded, it says Update ready, with Reload (${showNotices(d.log)})`);
        t.ok(d.log.some((e) => e.state === 'downloading' && e.shown && /^\d+$/.test(e.bar ?? '')), 'having said Downloading update…, with its progress');
        t.eq(await runningScript(d.p), oldMain, 'Sculpt stays on the build it started with until then');

        // In the corner, clear of the button there and the brush toolbar,
        // and of the Render panel when it opens over that corner: on the
        // iPad's tightest screens, landscape and portrait, where the notice
        // is wider than the room beside the brushes.
        await d.p.addStyleTag({ content: '.panel { transition: none !important; }' });
        const clear = () =>
          d.p.evaluate(() => {
            const box = (el) => el?.getBoundingClientRect() ?? null;
            const meets = (a, b) => !!a && !!b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
            const n = box(document.querySelector('.update-notice'));
            const render = [...document.querySelectorAll('.panel')].find((p) => p.dataset.panel === 'Render');
            return {
              inCorner: !!n && innerWidth - n.right < 400 && innerHeight - n.bottom < 120,
              button: meets(n, box(document.querySelector('.bz-strip__hide'))),
              toolbar: meets(n, box(document.querySelector('.sculpt-toolbar__brushes'))),
              panel: !render.classList.contains('panel--collapsed') && meets(n, box(render)),
            };
          });
        const toggleRender = () =>
          d.p.evaluate(() => {
            const render = [...document.querySelectorAll('.panel')].find((p) => p.dataset.panel === 'Render');
            render.querySelector('.panel__handle').click();
          });
        const crowded = [];
        for (const [w, h] of [[1280, 800], [1024, 768], [744, 1133]]) {
          await d.p.setViewportSize({ width: w, height: h });
          await d.p.waitForTimeout(100);
          const shut = await clear();
          await toggleRender();
          const open = await clear();
          await toggleRender();
          if (!shut.inCorner || shut.button || shut.toolbar || open.button || open.toolbar || open.panel) crowded.push(`${w}x${h}: ${JSON.stringify({ shut, open })}`);
        }
        await d.p.setViewportSize({ width: 1280, height: 800 });
        t.ok(!crowded.length, `the notice keeps clear of the corner button and the toolbar, and of the Render panel open${crowded.length ? `: ${crowded.join('; ')}` : ''}`);

        // Out of the way: × puts it away until it is asked for, and the
        // bare screen Tab makes has no notice on it.
        await d.p.click('.update-notice__dismiss');
        const away = await d.p.evaluate(() => document.querySelector('.update-notice').hidden);
        await d.p.click('.help-guide__check');
        const again = await checked(d);
        const back = await d.p.evaluate(() => !document.querySelector('.update-notice').hidden);
        t.ok(away && back && again === 'Update ready', `dismissed it goes, and Check for updates brings it back (${again})`);
        await d.p.evaluate(() => document.activeElement?.blur?.());
        // The Tab is staged: it dismisses an open panel first, and the bare
        // screen is the deliberate second press - and the crowded loop above
        // may leave one open. Tab until the interface is hidden.
        for (let i = 0; i < 2 && !(await d.p.evaluate(() => document.body.classList.contains('chrome-hidden'))); i++) {
          await d.p.keyboard.press('Tab');
          await d.p.waitForTimeout(150);
        }
        const hid = await eventually(d.p, () => d.p.evaluate(() => document.body.classList.contains('chrome-hidden') && getComputedStyle(document.querySelector('.update-notice')).visibility === 'hidden'), 5000);
        await d.p.keyboard.press('Tab');
        const shows = await eventually(d.p, () => d.p.evaluate(() => getComputedStyle(document.querySelector('.update-notice')).visibility === 'visible'), 5000);
        t.ok(hid && shows, 'it goes with the interface on Tab, and comes back with it');

        // The autosave stopped with work unsaved: Reload asks first, and
        // Cancel keeps the page as it is.
        d.answer = false;
        await d.p.evaluate(() => {
          const persist = window.__sculpt.persist;
          persist.disabled = true;
          persist.dirty = true;
        });
        await d.p.click('.update-notice__action');
        const asked = await eventually(d.p, () => d.dialogs.length > 0 && d.log.at(-1)?.state === 'ready' && d.log.at(-1).shown, 20_000);
        t.ok(asked && /could not be stored on this device, and updating reloads the page/.test(d.dialogs[0] ?? ''), `with the autosave stopped, Reload asks first ("${d.dialogs[0]}")`);
        t.ok((await runningScript(d.p)) === oldMain && d.log.at(-1)?.text === 'Update ready', 'and Cancel stays, Update ready still offered');
        await d.p.evaluate(() => {
          window.__sculpt.persist.disabled = false;
        });
        d.dialogs.length = 0;
        d.answer = true;

        await d.p.click('.update-notice__action');
        const took = await eventually(d.p, async () => (await runningScript(d.p)) === newMain, 60_000);
        await d.p.waitForFunction(() => !!window.__sculpt, null, { timeout: 90_000 });
        const after = await names(d.p);
        t.ok(took && d.log.some((e) => e.state === 'applying' && e.text === 'Updating…'), 'Reload says Updating… and takes the new build');
        t.eq(after.join(', '), before.join(', '), 'and the scene comes back as it was, the cube added just before included');
        t.eq(d.dialogs.join(' | '), '', 'nothing was asked: the autosave held it all');
        const done = await updatedTo(d);
        t.ok(done?.text === `Updated to ${NEW}` && /sculpt=1/.test(done.page), `and Sculpt says what it is on now: "${done?.text}"`);
        t.eq(await d.p.textContent('.help-guide__ver'), `Bozzetto ${NEW}`, 'as the guide does');
        t.ok(!d.errors.length, `no page errors in Sculpt${d.errors.length ? `: ${d.errors.join(' | ')}` : ''}`);
      } finally {
        await d.ctx.close();
      }

      // Armature: Reload saves the figure first, as leaving for the gallery
      // does. The pose is made the instant before, inside the mode's own
      // save delay, so only Reload's store can have kept it.
      d = await device();
      try {
        t.ok(await install(d, '/?armature=1&q=low'), 'the old build is installed and serves Armature');
        await d.p.waitForFunction(() => !!window.__armature, null, { timeout: 90_000 });
        site.root = newer;
        site.slow = 0;
        await d.p.evaluate(() => navigator.serviceWorker.getRegistration().then((r) => r.update()));
        const ready = await eventually(d.p, () => d.log.find((e) => e.state === 'ready' && e.shown), 60_000);
        const posed = await d.p.evaluate(() => {
          const a = window.__armature;
          const hand = a.handlePosition('hand.L');
          const shoulder = a.armature.jointWorld('upperarm.L').toArray();
          const arm = Math.hypot(hand[0] - shoulder[0], hand[1] - shoulder[1], hand[2] - shoulder[2]);
          a.reach('hand.L', hand[0], hand[1] + 0.3 * arm, hand[2] + 0.2 * arm);
          const at = a.handlePosition('hand.L');
          document.querySelector('.update-notice__action').click();
          return { at, moved: Math.hypot(at[0] - hand[0], at[1] - hand[1], at[2] - hand[2]), arm };
        });
        const took = await eventually(d.p, async () => (await runningScript(d.p)) === newMain, 60_000);
        await d.p.waitForFunction(() => !!window.__armature, null, { timeout: 90_000 });
        const back = await d.p.evaluate(() => window.__armature.handlePosition('hand.L'));
        const off = Math.hypot(...back.map((v, i) => v - posed.at[i]));
        t.ok(!!ready && took, 'Armature offers Reload too, and it takes the new build');
        t.ok(posed.moved > 0.1 * posed.arm && off < 1e-3 * posed.arm, `and a pose made the moment before comes back (the hand moved ${posed.moved.toFixed(2)}, back ${off.toExponential(1)} off it)`);
        t.ok(!d.errors.length && !d.dialogs.length, `nothing asked, no page errors in Armature${d.errors.length ? `: ${d.errors.join(' | ')}` : ''}`);
      } finally {
        await d.ctx.close();
      }

      // A file of the update missing: it fails, says so, and Try again
      // recovers once the file is there.
      d = await device();
      try {
        t.ok(await install(d, '/'), 'the old build is installed again, on a new device');
        site.root = newer;
        site.gone.add(newMain);
        await d.p.reload({ waitUntil: 'domcontentloaded' });
        const failed = await eventually(d.p, () => d.log.find((e) => e.state === 'failed' && e.shown), 60_000);
        t.ok(failed?.text === 'Update failed' && failed.buttons.join(',') === 'Try again,×', `with ${newMain} answering 404, it says Update failed, with Try again (${showNotices(d.log)})`);
        const warned = d.warnings.find((w) => w.startsWith('Update failed'));
        t.ok(!!warned && warned.includes(newMain) && warned.includes('404'), `the console says where it stopped and what the server answers (${warned})`);
        t.eq(await runningScript(d.p), oldMain, 'and the gallery stays on the build it has');
        site.gone.clear();
        await d.p.click('.update-notice__action');
        const took = await eventually(d.p, async () => (await runningScript(d.p)) === newMain, 60_000);
        const done = await updatedTo(d);
        t.ok(took && done?.text === `Updated to ${NEW}`, `served again, Try again takes the update (${showNotices(d.log)})`);
        t.ok(!d.errors.length, `no page errors through the failure${d.errors.length ? `: ${d.errors.join(' | ')}` : ''}`);
      } finally {
        await d.ctx.close();
      }
    } finally {
      server.close();
      rmSync(dir, { recursive: true, force: true });
    }
  },
};

// The input plumbing the latency suites (latency.mjs) share with these.
export { camera, camMoved, devices, emptySpot, keyLight, line, meshSum, openForInput, openPanel, probe, restoreCamera, screenOf, settle, sliderRow, strokeCount, typeValue };
