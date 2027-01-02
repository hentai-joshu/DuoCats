// Poses and skeleton. Body frame: x to the cat's left, y up, z forward. Yaw 0 faces the viewer.
(function () {
  'use strict';

  const { sin, cos, PI, sqrt, abs, max, min, hypot } = Math;
  const ELEVATION = 23 * PI / 180;
  const SIN_E = sin(ELEVATION);
  const COS_E = cos(ELEVATION);
  const BONE = 12;
  const TAIL_N = 8;
  const FEET = ['fl', 'fr', 'bl', 'br'];

  const mix = (a, b, t) => a + (b - a) * t;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

  // A pose is a flat map of numbers, so any two poses blend with one loop.
  const STAND = {
    pelX: 0, pelY: 30, pelZ: -13.5, pelR: 13.8,
    cheX: 0, cheY: 31.5, cheZ: 13, cheR: 14.8,
    headX: 0, headY: 54.8, headZ: 21.5, headYaw: 0, headPitch: 0.02, headRoll: 0,
    flx: 9.6, fly: 0, flz: 15.5, frx: -9.6, fry: 0, frz: 15.5,
    blx: 9.8, bly: 0, blz: -16.5, brx: -9.8, bry: 0, brz: -16.5,
    tailLift: 0.82, tailCurl: 0.95, tailSide: 0, tailWrap: 0, tailRoot: 0.4,
    earPitch: 0, earSplay: 0,
    pitch: 0, roll: 0, lift: 0, squash: 1, pivot: 0,
    meltBody: 9, meltLegs: 7, meltNeck: 10, leg: 1,
    eye: 1, lookX: 0, lookY: 0,
    puff: 0, arch: 0, // hair on end, back in a hump
    tailTip: 0.5, tongue: 0,
  };
  const SIT = {
    ...STAND,
    pelY: 17.5, pelZ: -10.5, pelR: 17.5,
    cheY: 38, cheZ: 7.5, cheR: 13.6,
    headY: 65, headZ: 11.5, headPitch: 0.03,
    flx: 7, flz: 15, frx: -7, frz: 15,
    blx: 14.5, blz: 1, brx: -14.5, brz: 1,
    tailLift: -0.1, tailCurl: 0.15, tailSide: 0.85, tailWrap: 2.1, tailRoot: -0.6, tailTip: 0.75,
    meltBody: 11, meltLegs: 10, leg: 1.25,
  };
  const LIE = {
    ...STAND,
    pelX: -1, pelY: 15, pelZ: -18, pelR: 15.6,
    cheX: 0, cheY: 16, cheZ: 6, cheR: 15.4,
    headX: 2, headY: 20, headZ: 19, headYaw: 0.5, headPitch: 0.12, headRoll: 0.08,
    flx: 8, flz: 17, frx: -8, frz: 16,
    blx: 12, blz: -8, brx: -12, brz: -8,
    tailLift: -0.2, tailCurl: 0.2, tailSide: 2.1, tailWrap: 1.05, tailRoot: -0.4,
    earPitch: 0.1, earSplay: 0.05, meltBody: 12, meltLegs: 8,
  };
  // Chest on the floor, back end up, arms far out in front.
  const STRETCH = {
    ...STAND,
    pelY: 35, pelZ: -14, cheY: 15, cheZ: 12, cheR: 13,
    headY: 34, headZ: 25, headPitch: -0.06,
    flz: 43, frz: 43, flx: 6.8, frx: -6.8, blz: -19, brz: -19, meltLegs: 10,
    tailLift: 1.35, tailCurl: 0.5, earPitch: 0.12,
  };
  // Both front paws up on the back of the yarn ball, weight leaning into it.
  const PUSH = {
    ...STAND,
    pelY: 28, pelZ: -15, cheY: 33, cheZ: 11, cheR: 14,
    headY: 60, headZ: 17, headPitch: 0.1,
    flx: 7.5, fly: 24, flz: 43, frx: -7.5, fry: 24, frz: 43,
    tailLift: 1, tailCurl: 0.5, earPitch: 0.06,
  };
  // Both paws flat against something that has to move: arms straight, the whole body one slant from the hind feet up.
  const SHOVE = {
    ...STAND,
    pelY: 24, pelZ: -17, pelR: 14, cheY: 40, cheZ: 4, cheR: 13.8,
    headY: 63, headZ: 6, headPitch: 0.12,
    flx: 8.5, fly: 41, flz: 45, frx: -8.5, fry: 36, frz: 45,
    blx: 10.5, blz: -30, brx: -10.5, brz: -19,
    tailLift: 1.05, tailCurl: 0.45, earPitch: 0.3, earSplay: 0.1,
  };
  // Curled into a ball, for rolling.
  const TUCK = {
    ...STAND,
    pelY: 21, pelZ: -6, pelR: 18.4, cheY: 23, cheZ: 5, cheR: 17.6,
    headY: 24, headZ: 9, headPitch: 0.62,
    flx: 7, fly: 0, flz: 12, frx: -7, fry: 0, frz: 12,
    blx: 9, bly: 3, blz: 10, brx: -9, bry: 3, brz: 10,
    tailLift: -1.3, tailCurl: -1.9, earPitch: 0.75, earSplay: 0.1, pivot: 21, meltNeck: 11,
  };
  // Up on the hind legs.
  const REAR = {
    ...STAND,
    pelY: 22, pelZ: -10, pelR: 15.5, cheY: 44, cheZ: -2, cheR: 14,
    headY: 72, headZ: 5, headPitch: -0.2,
    flx: 27, fly: 56, flz: 16, frx: -27, fry: 56, frz: 16,
    blx: 11, blz: -5, brx: -11, brz: -5,
    tailLift: -0.8, tailCurl: 1.1, tailSide: 0.3,
  };
  // --- On the rope, facing the other cat. Each is one key drawing; cat-motion.js times them.
  // Holding: rump low, front legs braced, chin up, one straight line from tail to nose.
  const TUG = {
    ...STAND,
    pelY: 20, pelZ: -21, pelR: 14.6, cheY: 27, cheZ: 2, cheR: 14.4,
    headY: 47, headZ: 16, headPitch: -0.12,
    flx: 9, flz: 30, frx: -9, frz: 23, blx: 11, blz: -10, brx: -11, brz: -17,
    tailLift: 0.3, tailCurl: 0.35, earPitch: 0.3,
  };
  // Digging in: everything goes back and down.
  const DIG = {
    ...TUG,
    pelY: 15.5, pelZ: -30, pelR: 15.4, cheY: 23, cheZ: -8, headY: 41, headZ: 5, headPitch: -0.3,
    flz: 27, frz: 20, blz: -8, brz: -15, tailLift: 0.12, tailCurl: 0.2, earPitch: 0.6,
  };
  // Winding up: creeps towards the other one, rope slack, bottom in the air.
  const WIND = {
    ...TUG,
    pelY: 31, pelZ: -14, cheY: 18.5, cheZ: 13, cheR: 13.6, headY: 32, headZ: 32, headPitch: 0.02,
    flz: 33, frz: 28, blz: -12, brz: -16, tailLift: 1.15, tailCurl: 0.5, earPitch: 0.1,
  };
  // The heave at its furthest: thrown back, front paws leaving the floor.
  const HEAVE = {
    ...TUG,
    pelY: 14, pelZ: -35, pelR: 15.4, cheY: 31, cheZ: -21, cheR: 14, headY: 54, headZ: -13, headPitch: -0.5,
    flx: 9, fly: 13, flz: 11, frx: -9, fry: 5, frz: 15, blz: -14, brz: -19,
    tailLift: -0.15, tailCurl: 1.1, earPitch: 0.75,
  };
  // Yanked: long neck, weight on the front paws, hind legs flying.
  const STUMBLE = {
    ...STAND,
    pelY: 38, pelZ: -17, pelR: 13.4, cheY: 20, cheZ: 14, cheR: 13.4, headY: 27, headZ: 38, headPitch: 0.16,
    flx: 8, flz: 30, frx: -8, frz: 24, blx: 9, bly: 15, blz: -31, brx: -9, bry: 21, brz: -36,
    tailLift: 1.5, tailCurl: -0.3, earPitch: 0.5,
  };
  // Dragged along with all four feet stuck out in front.
  const DRAG = {
    ...TUG,
    pelY: 17, pelZ: -19, pelR: 15, cheY: 31, cheZ: -5, headY: 51, headZ: 11, headPitch: -0.26,
    flx: 10, flz: 37, frx: -10, frz: 33, blx: 13, blz: 9, brx: -13, brz: 5,
    tailLift: 0.75, tailCurl: 0.5, earPitch: 0.8,
  };
  // Landed on its bottom, legs in front.
  const PLOP = {
    ...STAND,
    pelY: 15, pelZ: -9, pelR: 17, cheY: 34, cheZ: -9, cheR: 14, headY: 60, headZ: -5, headPitch: -0.14,
    flx: 19, fly: 20, flz: 9, frx: -19, fry: 20, frz: 9, blx: 13, bly: 8, blz: 24, brx: -13, bry: 8, brz: 24,
    tailLift: -0.1, tailCurl: 0.4, tailSide: 0.6, earSplay: 0.18,
  };
  // In the air: a long arc from nose to tail, all fours trailing.
  const FLY = {
    ...STAND,
    pelY: 27, pelZ: -21, pelR: 13.4, cheY: 27, cheZ: 12, cheR: 13.8, headY: 41, headZ: 31, headPitch: -0.3,
    flx: 9, fly: 20, flz: 42, frx: -9, fry: 28, frz: 40, blx: 9, bly: 17, blz: -46, brx: -9, bry: 24, brz: -44,
    tailLift: 0.5, tailCurl: -0.9, earPitch: 0.3, pivot: 27,
  };
  // Flat on the belly.
  const SPLAT = {
    ...STAND,
    pelY: 12, pelZ: -20, pelR: 14.5, cheY: 11.5, cheZ: 5, cheR: 14, headY: 15, headZ: 27, headPitch: 0.06,
    flx: 17, flz: 36, frx: -17, frz: 33, blx: 17, blz: -40, brx: -17, brz: -38,
    tailLift: -0.2, tailCurl: 0.1, tailSide: 0.4, earPitch: 0.3, earSplay: 0.15,
  };
  // Flat on the back with the legs in the air: feet point away from the belly, the head stays upright.
  const LIMP = {
    ...STAND,
    pelY: 19, pelZ: -17, pelR: 15, cheY: 18, cheZ: 9, headY: 14, headZ: 31, headPitch: 0.1,
    flx: 9, fly: -23, flz: 13, frx: -13, fry: -15, frz: 3,
    blx: 9, bly: -24, blz: -23, brx: -14, bry: -16, brz: -13,
    tailLift: 0.35, tailCurl: 0.1, tailSide: 0.4, earSplay: 0.12, pivot: 18,
  };

  // Hair on end: up on its toes, back in a hump above the head, tail like a bottle brush standing off behind.
  const ARCH = {
    ...STAND,
    pelY: 33, pelZ: -16, pelR: 11, cheY: 32, cheZ: 11, cheR: 11.4, headY: 35, headZ: 31, headPitch: -0.02,
    flx: 6, flz: 15, frx: -6, frz: 10, blx: 6.5, blz: -12, brx: -6.5, brz: -18,
    tailLift: 0.85, tailCurl: 1.15, tailTip: 0.35, tailRoot: 0.15, earPitch: 0.26, earSplay: 0.3, puff: 1, arch: 1.12, meltBody: 6, meltNeck: 6, leg: 0.84,
  };
  // Low and long, eyes on the other one.
  const STALK = {
    ...STAND,
    pelY: 25, pelZ: -17, cheY: 21, cheZ: 12, cheR: 14, headY: 33, headZ: 31, headPitch: -0.04,
    flz: 23, frz: 17, blz: -20, brz: -13, tailLift: 0.02, tailCurl: 0.35, earPitch: 0.35, earSplay: 0.2,
  };
  // Everything tucked in: a loaf of bread with a head.
  const LOAF = {
    ...STAND,
    pelY: 17, pelZ: -11, pelR: 17.4, cheY: 18.5, cheZ: 5, cheR: 16.4, headY: 43, headZ: 14.5, headPitch: 0.06,
    flx: 5.5, fly: 1, flz: 11, frx: -5.5, fry: 1, frz: 11, blx: 9, bly: 1, blz: -6, brx: -9, bry: 1, brz: -6,
    tailLift: -0.2, tailCurl: 0.2, tailSide: 1.5, tailWrap: 1.5, tailRoot: -0.5, meltBody: 15, meltLegs: 12, leg: 1.1,
  };
  // Poured out on the floor, with the face on top.
  const PUDDLE = {
    ...STAND,
    pelY: 8, pelZ: -15, pelR: 15, cheY: 8, cheZ: 3, cheR: 16, headY: 15, headZ: 15, headPitch: -0.06,
    flx: 27, flz: 15, frx: -27, frz: 13, blx: 26, blz: -22, brx: -26, brz: -24,
    tailLift: -0.2, tailCurl: 0.1, tailTip: 0.1, tailSide: 1.1, tailWrap: 0.7, earSplay: 0.28, meltBody: 20, meltLegs: 17, meltNeck: 18, leg: 1.2, squash: 0.74,
  };

  // Left-right mirror image of a pose.
  function mirror(p) {
    const o = { ...p };
    for (const k of ['pelX', 'cheX', 'headX', 'headYaw', 'headRoll', 'tailSide', 'tailWrap', 'roll']) o[k] = -p[k];
    for (const [l, r] of [['fl', 'fr'], ['bl', 'br']]) {
      o[l + 'x'] = -p[r + 'x']; o[r + 'x'] = -p[l + 'x'];
      for (const k of ['y', 'z']) { o[l + k] = p[r + k]; o[r + k] = p[l + k]; }
    }
    return o;
  }

  function blend(a, b, t) {
    if (t <= 0) return { ...a };
    const o = {};
    for (const k in a) o[k] = k in b ? mix(a[k], b[k], t) : a[k];
    return o;
  }

  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const add = (a, b, s = 1) => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
  const len = (a) => hypot(a[0], a[1], a[2]);
  const norm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

  // Pitch > 0 lowers the nose, roll > 0 lowers the cat's right side, then yaw.
  function turn(v, yaw, pitch, roll) {
    let [x, y, z] = v;
    let c = cos(roll), s = sin(roll);
    [x, y] = [x * c - y * s, x * s + y * c];
    c = cos(pitch); s = sin(pitch);
    [y, z] = [y * c - z * s, y * s + z * c];
    c = cos(yaw); s = sin(yaw);
    return [x * c + z * s, y, -x * s + z * c];
  }

  // Two-bone leg. When the foot is out of reach the bones stretch a little instead of letting it slide.
  // bend: how much of its length goes into the knee instead of standing straight.
  function knee(hip, paw, bendZ, bendX, size = BONE, bend = 1) {
    const d = sub(paw, hip);
    const l = max(len(d), 1e-3);
    const bone = max(size, l * 0.503);
    const out = sqrt(max(0, bone * bone - l * l / 4)) * bend;
    const n = norm(d);
    let b = [bendX, 0, bendZ];
    const k = b[0] * n[0] + b[2] * n[2];
    b = norm(add(b, n, -k));
    return add(add(hip, d, 0.5), b, out);
  }

  // Two bodies on one skeleton. The slim one is the drawing the poses were made for.
  const BUILD = {
    slim: { pel: 1, che: 1, neck: 12, leg: 1, paw: 5.8, wide: 1, belly: [0, 0, 2], tail: [5.6, 2.1, 6.7], skull: [21.6, 17, 18.2], ear: [11.2, 7.6, -1.6], earLen: 1, earShape: [10.2, 1.25, 1.4, 1], cheek: [0, 0, 0, 0], head: [0, 0], girth: 1 },
    // The same cat after too many dinners: a pear on short legs. The head stays the simple one, only rounder.
    fat: { pel: 1.62, che: 1.2, neck: 14.5, leg: 1.08, paw: 6.5, wide: 1.42, belly: [-5.5, 1, 24], tail: [7.4, 4.3, 5.3], skull: [24, 17.8, 19], ear: [12.8, 8.6, -1.6], earLen: 0.8, earShape: [10, 1.9, 1.25, 1], cheek: [12.8, -6, 10.2, 3], head: [1.5, 2.5], girth: 1.4 },
  };

  // Mapped dog ears: each side is its own anchored sling. The rest coordinates are relative
  // to that side's root, so a lagged sling cannot pull the ear across the skull. Every signal
  // rotates the natural hang vector about the root: the tip stays at earHang's length and the
  // neutral pose reproduces earHang exactly. The bend handle only shapes painted strokes.
  function earSling(B, p, side, twitch) {
    const graphic = B.earFlat && B.earFlat[0] > 0;
    const hang = [side * B.earHang[0], B.earHang[1], B.earHang[2]];
    const w = B.earWeight || 1, left = side > 0;
    const lagPitch = clamp(p[left ? 'earLaPitch' : 'earRaPitch'] || 0, -0.52, 0.46);
    const lagSide = clamp(p[left ? 'earLaSplay' : 'earRaSplay'] || 0, -0.58, 0.98);
    const give = 0.72 + 0.14 * w;
    const pitch = clamp(-p.earPitch * 0.5 - twitch * 0.8 + lagPitch * give, -0.58, 0.52);
    const splay = clamp(p.earSplay * 0.9 + (p.flap || 0) + lagSide * give, -0.32, 0.78);
    const tip = turn(hang, 0, pitch, side * splay);
    const bend = turn(hang, 0, pitch * 0.45, side * splay * 0.45);
    const control = [bend[0] * 0.62, bend[1] * 0.62, bend[2] * 0.62];
    return { out: tip, tip, control, graphic, w };
  }

  // yaw: heading of the body. Returns everything the shader needs, already in view space.
  function solve(p, yaw, B = BUILD.slim) {
    // long: added to the trunk at each end, less of it while the body stands upright. view: from how high it is looked at, in degrees.
    const wide = 1 / sqrt(p.squash), low = B.low || 0, long = (B.long || 0) * (1 - 0.8 * smooth(6, 20, p.cheY - p.pelY));
    const tilt = B.view ? B.view * PI / 180 : ELEVATION, sinE = sin(tilt), cosE = cos(tilt);
    const drop = (y) => y - low * smooth(9, 30, y), sunk = low * smooth(9, 30, p.cheY); // short legs: the body rides lower
    const toWorld = (v) => {
      const r = turn([v[0] * wide, v[1] * p.squash - p.pivot, v[2] * wide], yaw, p.pitch, p.roll);
      return [r[0], r[1] + p.pivot + p.lift, r[2]];
    };
    const toView = (w) => [w[0], w[1] * cosE - w[2] * sinE, w[2] * cosE + w[1] * sinE];
    const place = (v, r) => {
      const w = toWorld(v);
      w[1] = max(w[1], r + p.lift); // nothing sinks into the floor
      return toView(w);
    };

    const a = new Float32Array(23 * 4);
    const b = new Float32Array(23 * 4);
    const put = (i, v0, r0, v1, r1) => {
      a.set(place(v0, r0), i * 4); a[i * 4 + 3] = r0;
      b.set(place(v1, r1), i * 4); b[i * 4 + 3] = r1;
    };

    const pel = [p.pelX, drop(p.pelY), p.pelZ - long];
    const che = [p.cheX, drop(p.cheY), p.cheZ + long];
    const head = [p.headX, p.headY + B.head[0] - sunk, p.headZ + B.head[1] + long];
    const pelR = p.pelR * B.pel, cheR = p.cheR * B.che;
    put(0, pel, pelR, che, cheR);
    put(1, che, cheR - 1.5, add(che, sub(head, che), 0.62), B.neck);
    // The belly, or with a hump the top of the back.
    const hump = clamp(p.arch, 0, 1.2), belly = mix(B.belly[2], max(B.belly[2] - 7, 10.5), min(1, hump));
    const mid = add(add(pel, sub(che, pel), 0.42), [p.jigX || 0, B.belly[0] + (p.jigY || 0) + hump * 20, B.belly[1] * (1 - hump) - hump * 3]);
    put(22, mid, belly, add(mid, norm(sub(che, pel)), 5), belly);

    const shank = B.shank || 1, toes = B.toes || 3.2; // how slender below the knee; how far the toes reach
    FEET.forEach((f, i) => {
      const side = i % 2 ? -1 : 1;
      const front = i < 2;
      const hip = front ? add(che, [side * 7.5 * B.wide, -3, 1.5]) : add(pel, [side * 5.6 * B.wide, -3, -1]);
      const paw = [p[f + 'x'] * (B.stance ? mix(B.stance, 1, clamp(max(p[f + 'y'], abs(p[f + 'x']) - 10) / 6, 0, 1)) : 1) * mix(B.wide, 1, clamp(p[f + 'y'] / 30, 0, 1)), p[f + 'y'] + B.paw + 0.2 - (p[f + 'y'] > 12 ? sunk * smooth(12, 30, p[f + 'y']) : 0), p[f + 'z'] + (front ? long : -long)];
      const k = knee(hip, paw, front ? -0.8 : 1, side * 0.35, B.bone, B.bend ? B.bend[front ? 0 : 1] : 1);
      const at = 2 + i * 3;
      put(at, hip, (front ? 7.8 : 9.2) * p.leg * B.leg, k, (front ? 6.6 : 7.2) * p.leg * B.leg * shank);
      put(at + 1, k, (front ? 6.7 : 7.2) * p.leg * B.leg * shank, paw, B.paw * mix(1, 0.9, B.shank ? 1 : 0));
      // On the floor the toes point forward; a raised paw follows the line of the arm.
      const up = clamp(p[f + 'y'] / 18, 0, 1);
      const along = norm(sub(paw, k));
      put(at + 2, paw, B.paw, add(paw, [along[0] * 3 * up, mix(-0.4, along[1] * 3, up), mix(toes, along[2] * 3, up)]), B.paw - 0.4);
    });

    // The tail is a chain of short segments whose direction turns a bit at every joint.
    let joint = add(pel, [0, pelR * p.tailRoot, -pelR * 0.92]);
    const brush = clamp(p.puff, 0, 1.2), r = (i) => mix(B.tail[0], B.tail[1], (i / TAIL_N) ** 0.7) + (brush * 2.2 + (B.plume || 0)) * sin(PI * (0.1 + 0.8 * i / TAIL_N));
    // How the breed wears its tail; a tail that lies on the floor or hangs stays where the pose has put it.
    const tailAdd = B.tailAdd || [0, 0], tame = smooth(-0.5, 0.5, p.tailLift);
    for (let i = 0; i < TAIL_N; i++) {
      const t = (i + 0.5) / TAIL_N;
      const up = p.tailLift + p.tailCurl * t + p.tailTip * smooth(0.45, 1, t) + tailAdd[0] * tame + tailAdd[1] * t * tame;
      const side = p.tailSide + (tailAdd[2] || 0) * tame + p.tailWrap * t + (p.tailWave || 0) * sin((p.tailPhase || 0) - t * 3.4) * t;
      const next = add(joint, [sin(side) * cos(up), sin(up), -cos(side) * cos(up)], B.tail[2]);
      next[1] = max(next[1], r(i + 1));
      put(14 + i, joint, r(i), next, r(i + 1));
      joint = next;
    }

    // Rows of the world-to-head rotation, stored column by column for GLSL.
    const axis = [[1, 0, 0], [0, 1, 0], [0, 0, 1]].map((e) => {
      const w = turn(turn(e, p.headYaw, p.headPitch, p.headRoll), yaw, p.pitch, p.roll);
      return toView(w);
    });
    const headInv = new Float32Array(9);
    for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) headInv[col * 3 + row] = axis[row][col];

    const flat = p.earSplay > 0.22 ? 0.22 + (p.earSplay - 0.22) * 0.3 : p.earSplay; // further out the head would look like a hat
    const ear = (side, twitch) => {
      // Hanging ears swing out instead of turning back. Opt-in breeds retain a soft control point.
      const h = B.earHang;
      let t;
      if (h) {
        const sling = B.earHang && B.earFlat && B.earFlat[0] > 0 ? earSling(B, p, side, twitch) : null;
        t = sling ? sling.out : turn([side * h[0], h[1], h[2]], 0, clamp(-p.earPitch * 0.5 - twitch * 0.8, -0.7, 0.5), side * clamp(p.earSplay * 0.9 + (p.flap || 0), -0.25, 1.5));
      } else t = turn(B.earTip ? [side * B.earTip[0], B.earTip[1], B.earTip[2]] : [side * 1.5, 22.6 * B.earLen, -1.5], 0, -p.earPitch * 2 - twitch, -side * flat * 2);
      return [side * B.ear[0] + t[0], B.ear[1] + t[1], B.ear[2] + t[2]];
    };
    const earLinks = (side, twitch) => {
      const sling = B.earHang && B.earFlat && B.earFlat[0] > 0 ? earSling(B, p, side, twitch) : null;
      const link = sling && [sling.control, sling.tip, sling.w];
      return link ? (side > 0 ? { L: link } : { R: link }) : {};
    };
    const light = toView(norm([-0.3, 1, 0.14]));

    return {
      a, b, headInv, light,
      head: place(head, 14),
      skull: B.skull,
      ear: B.ear,
      earHang: B.earHang || null,
      earShape: B.earShape,
      cheek: B.cheek,
      snout: B.snout || [0, 0, 0, 1],
      earFlat: B.earFlat || [0, 0, 5], // a flat ear: how thick for its width, how far it is turned outwards, how it grows out of the head
      puff: B.puff || [0, 0, 0, 0], // the pads the whiskers grow from: y, z, radius, how far apart
      eyeAt: B.eyeAt || [0.4, -0.1],
      rump: B.rump || 9, // how softly the tail grows out of the body
      tongue: p.tongue || 0,
      fwd: toView(turn([0, 0, 1], yaw, p.pitch, p.roll)),
      side: toView(turn([1, 0, 0], yaw, p.pitch, p.roll)),
      up: toView(turn([0, 1, 0], yaw, p.pitch, p.roll)),
      melt: [p.meltBody * (B.melt || 1), max(p.meltLegs * (B.melt || 1), 0.01), p.meltNeck],
      earL: ear(1, p.twitchL || 0),
      earR: ear(-1, p.twitchR || 0),
      earPaint: { ...earLinks(1, p.twitchL || 0), ...earLinks(-1, p.twitchR || 0) },
      eye: [p.eye, p.lookX, p.lookY, p.eyeMode || 0],
      mood: [clamp(p.puff, 0, 1.2), p.hiss || 0, p.cross || 0, p.wide || 0],
      face: [p.mouth || 0, p.spinner || 0, p.spinnerPhase || 0, p.spiral || 0],
      onHead: (v) => [0, 1, 2].map((c) => place(head, 14)[c] + v[0] * headInv[c * 3] + v[1] * headInv[c * 3 + 1] + v[2] * headInv[c * 3 + 2]),
      mouthAt: [0, 1].map((c) => { const [y, z] = B.snout ? [B.snout[0] - B.snout[2] * 0.3, B.snout[1] + B.snout[2] * 0.9] : [-B.skull[1] * 0.47, B.skull[2] * 0.93]; return place(head, 14)[c] + y * headInv[c * 3 + 1] + z * headInv[c * 3 + 2]; }),
      sinE,
    };
  }

  // One foot through one stride. ph 0..1; returns s (1 = far ahead, -1 = far behind) and height 0..1.
  function step(ph, duty) {
    ph -= Math.floor(ph);
    if (ph < duty) return [1 - 2 * ph / duty, 0];
    const u = (ph - duty) / (1 - duty);
    return [-cos(PI * u), sin(PI * u) ** 1.3];
  }

  // Order fl, fr, bl, br.
  const WALK = { duty: 0.62, at: [0.25, 0.75, 0, 0.5], high: 4.4 };
  const RUN = { duty: 0.36, at: [0.5, 0.6, 0, 0.1], high: 9 };

  // gait: { phase, run 0..1, amount 0..1, reach, duty of the run, front 0..1, dir: [[x,z] x4] } where dir is each foot's travel direction.
  function applyGait(p, g) {
    FEET.forEach((f, i) => {
      const w = step(g.phase + WALK.at[i], WALK.duty);
      const r = step(g.phase + RUN.at[i], g.duty);
      const own = i < 2 ? g.front : 1; // front paws may be busy with something else
      const s = mix(w[0] * WALK.duty, r[0] * g.duty, g.run) * g.reach / 2 * own;
      p[f + 'x'] += g.dir[i][0] * s;
      p[f + 'z'] += g.dir[i][1] * s;
      p[f + 'y'] += mix(w[1] * WALK.high, r[1] * RUN.high, g.run) * g.amount * own;
    });
    const a = g.amount;
    const q = g.phase * 2 * PI;
    const walk = a * (1 - g.run);
    const run = a * g.run;
    const bob = -cos(2 * q) * 0.9 * walk - walk * 1.2 + (sin(q - 0.9) * 4 + 1) * run;
    p.pelY += bob - sin(q) * 2 * run;
    p.cheY += bob + sin(q) * 2 * run;
    p.headY += bob * 0.45 + sin(q) * 1.2 * run - run * 3 * g.front;
    p.headZ += run * 4 * g.front;
    // The back opens and closes with every bound.
    const flex = sin(q + 0.4) * (2.5 + 2.5 * g.fast);
    p.cheZ += run * (2 + flex);
    p.pelZ -= run * (1 + flex);
    p.pitch += run * cos(q - 0.6) * (0.05 + 0.05 * g.fast);
    p.pelX += sin(q) * 1.1 * walk;
    p.cheX -= sin(q) * 0.8 * walk;
    p.headRoll += sin(q) * 0.025 * walk;
    p.headPitch += run * (0.06 - sin(q) * 0.05);
    p.earPitch += run * 0.16;
    p.tailLift -= run * 0.55;
    p.tailCurl -= run * 0.45;
    p.tailWave += run * 0.12;
  }

  const PAW = { time: 0.46, hit: 0.4 };

  // Paw strike. t 0..1; target = [x, z] of the pointer on the floor, in the body frame.
  // Dip, rear back with the paw beside the cheek, hold for a blink, slam, stay down, come home.
  function applyPaw(p, side, t, target) {
    const f = side > 0 ? 'fl' : 'fr';
    const dip = smooth(0, 0.07, t) * (1 - smooth(0.07, 0.16, t));
    const raise = smooth(0.07, 0.21, t) * (1 - smooth(0.31, PAW.hit, t) ** 0.6);
    const out = smooth(0.31, PAW.hit, t) * (1 - smooth(0.66, 0.9, t));
    const back = sin(PI * clamp((t - 0.68) / 0.24, 0, 1));
    p[f + 'x'] = mix(p[f + 'x'], target[0], out) + side * raise * 15;
    p[f + 'z'] = mix(p[f + 'z'], target[1] - 2, out) + raise * 10;
    p[f + 'y'] += raise * 44 + back * 4;
    p.cheY += raise * 11 - out * 10 - dip * 4;
    p.cheZ += out * 9 - raise * 8;
    p.pelY -= raise * 3 + dip * 2;
    p.pelZ -= raise * 2;
    p.roll -= side * raise * 0.1;
    p.headX -= side * raise * 4;
    p.headY += raise * 11 - out * 16 - dip * 5;
    p.headZ += out * 10 - raise * 11;
    p.headPitch += out * 0.2 - raise * 0.12;
    p.headRoll -= side * raise * 0.2;
    p.earPitch += out * 0.12 - raise * 0.06;
    p.tailLift += out * 0.3 - raise * 0.3;
  }

  const BOTH = { time: 0.6, hit: 0.42 };

  // Rear up on the hind legs with both arms wide, then slam them down on the target.
  function applyBoth(p, t, target) {
    const up = smooth(0, 0.22, t) * (1 - smooth(0.31, BOTH.hit, t));
    const out = smooth(0.31, BOTH.hit, t) * (1 - smooth(0.64, 1, t));
    for (const [f, side] of [['fl', 1], ['fr', -1]]) {
      p[f + 'x'] = mix(p[f + 'x'], target[0] + side * 6.5, out) + side * up * 23;
      p[f + 'z'] = mix(p[f + 'z'], target[1] - 2, out) + up * 6;
      p[f + 'y'] += up * 56;
    }
    p.cheY += up * 17 - out * 11;
    p.cheZ += out * 8 - up * 12;
    p.pelY -= up * 3;
    p.pelZ += up * 5;
    p.headY += up * 19 - out * 15;
    p.headZ += out * 9 - up * 15;
    p.headPitch += out * 0.24 - up * 0.12;
    p.earPitch += out * 0.1 - up * 0.08;
    p.tailLift += out * 0.4 - up * 0.6;
  }

  window.CatPose = { STAND, SIT, LIE, ARCH, STALK, LOAF, PUDDLE, STRETCH, BUILD, TUG, PLOP, PUSH, SHOVE, TUCK, REAR, LIMP, DIG, WIND, HEAVE, STUMBLE, DRAG, FLY, SPLAT, BOTH, applyBoth, PAW, FEET, SIN_E, COS_E, blend, mirror, solve, applyGait, applyPaw, turn, mix, clamp, smooth };
})();
