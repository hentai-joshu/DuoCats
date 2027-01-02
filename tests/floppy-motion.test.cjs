'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const POSE_SRC = fs.readFileSync(path.join(ROOT, 'src', 'cat-pose.js'), 'utf8');
const LOOKS_SRC = fs.readFileSync(path.join(ROOT, 'src', 'looks.js'), 'utf8');
const MOTION_SRC = fs.readFileSync(path.join(ROOT, 'src', 'cat-motion.js'), 'utf8');
const BREEDS = ['golden', 'dachshund', 'beagle'];

function setup(breed, stride = 1) {
  const fixedMath = Object.create(Math);
  fixedMath.random = () => 0.37;
  const sandbox = { Math: fixedMath, window: {} };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(POSE_SRC, sandbox, { filename: 'cat-pose.js' });
  vm.runInContext(LOOKS_SRC, sandbox, { filename: 'looks.js' });
  vm.runInContext(MOTION_SRC, sandbox, { filename: 'cat-motion.js' });
  const motion = sandbox.CatMotion.create(300, 300, 1.2);
  motion.tune.sitAfter = 1e9;
  motion.tune.sleepAfter = 1e9;
  motion.tune.dog = true;
  motion.tune.stride = stride;
  if (breed) motion.tune.breed = breed;
  const buildId = BREEDS.includes(String(breed).trim().toLowerCase()) ? String(breed).trim().toLowerCase() : 'mo';
  return { motion, pose: sandbox.CatPose, build: sandbox.CatLooks.build(buildId) };
}

function simulate(motion, dt, seconds, step) {
  const rows = [];
  let previousYaw = motion.yaw;
  const count = Math.round(seconds / dt);
  for (let i = 0; i < count; i++) {
    const t = i * dt;
    if (step) step(t, motion, i);
    const state = motion.update(dt);
    const spin = Math.atan2(Math.sin(state.yaw - previousYaw), Math.cos(state.yaw - previousYaw)) / dt;
    previousYaw = state.yaw;
    rows.push({ t, pose: state.pose, fx: state.fx, yaw: state.yaw, spin, speed: motion.speed, act: state.act });
  }
  return rows;
}

const abs = Math.abs;
const maxOf = (rows, fn) => Math.max(...rows.map(fn));
const minOf = (rows, fn) => Math.min(...rows.map(fn));
const mean = (rows, fn) => rows.reduce((sum, row) => sum + fn(row), 0) / rows.length;

function assertFinitePose(pose) {
  for (const [key, value] of Object.entries(pose)) {
    if (typeof value === 'number') assert.ok(Number.isFinite(value), `${key} stays finite`);
  }
}

function rest(seconds = 2.6, dt = 1 / 60) {
  return simulate(setup('golden').motion, dt, seconds);
}

test('create regression: all breeds and unknown breed strings construct and update', () => {
  for (const breed of [...BREEDS, '', 'corgi', 'GOLDEN ']) {
    const { motion } = setup(breed);
    let state;
    assert.doesNotThrow(() => { state = motion.update(1 / 60); }, `create/update accepts ${JSON.stringify(breed)}`);
    assertFinitePose(state.pose);
    const dynamic = ['earLaPitch', 'earRaPitch', 'earLaSplay', 'earRaSplay'];
    if (BREEDS.includes(breed.trim().toLowerCase())) {
      for (const key of dynamic) assert.equal(typeof state.pose[key], 'number', `${breed} exposes ${key}`);
      assertFinitePose(state.pose);
    } else {
      for (const key of dynamic) assert.equal(state.pose[key], undefined, `${breed || 'legacy'} keeps old hanging ears`);
    }
  }
});

test('earSling rotates the real ear tips about their roots and exposes every pose signal', () => {
  const { pose: CatPose } = setup('beagle');
  const base = {
    ...CatPose.BUILD.slim, long: 3, low: 3.4, stance: 1, bend: [0.62, 0.84], shank: 0.97,
    earHang: [8.5, -23, 7], earFlat: [0.56, 0.26, 3.1], earWeight: 0.91, earShape: [9.8, 7.6, 1, 1],
  };
  const pose = { ...CatPose.STAND, earPitch: 0, earSplay: 0, flap: 0, twitchL: 0, twitchR: 0 };
  const neutral = CatPose.solve(pose, 0, base);
  assert.deepEqual(Array.from(neutral.earHang), base.earHang, 'solve exposes the rest hang vector to paint');
  assert.deepEqual(Object.keys(neutral.earPaint).sort(), ['L', 'R']);
  for (const side of ['L', 'R']) {
    assert.equal(neutral.earPaint[side].length, 3);
    for (let i = 0; i < 2; i++) {
      assert.equal(neutral.earPaint[side][i].length, 3);
      assert.ok(neutral.earPaint[side][i].every(Number.isFinite));
    }
    assert.ok(Number.isFinite(neutral.earPaint[side][2]));
    assert.equal(neutral.earPaint[side][2], 0.91);
  }
  const root = [base.ear[0], base.ear[1], base.ear[2]];
  const rootR = [-base.ear[0], base.ear[1], base.ear[2]];
  for (let i = 0; i < 3; i++) {
    assert.ok(Math.abs(neutral.earPaint.L[1][i] + root[i] - neutral.earL[i]) < 1e-9);
    assert.ok(Math.abs(neutral.earPaint.R[1][i] + rootR[i] - neutral.earR[i]) < 1e-9);
    assert.ok(Math.abs(neutral.earL[i] - (root[i] + base.earHang[i])) < 1e-9, 'neutral reproduces earHang');
    assert.ok(Math.abs(neutral.earR[i] - (rootR[i] + base.earHang[i] * (i === 0 ? -1 : 1))) < 1e-9);
  }
  const length = Math.hypot(...base.earHang);
  const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  const check = (signal, amount, sides) => {
    const moved = CatPose.solve({ ...pose, [signal]: amount }, 0, base);
    const dl = dist(moved.earL, neutral.earL), dr = dist(moved.earR, neutral.earR);
    if (sides === 'L' || sides === 'both') assert.ok(dl > 2.5, `${signal} visibly moves the left tip (${dl})`);
    else assert.equal(dl, 0, `${signal} leaves the left tip untouched`);
    if (sides === 'R' || sides === 'both') assert.ok(dr > 2.5, `${signal} visibly moves the right tip (${dr})`);
    else assert.equal(dr, 0, `${signal} leaves the right tip untouched`);
    assert.ok(Math.abs(dist(moved.earL, root) - length) < 1e-9, `${signal} preserves the left ear length`);
    assert.ok(Math.abs(dist(moved.earR, rootR) - length) < 1e-9, `${signal} preserves the right ear length`);
  };
  check('earPitch', 0.6, 'both');
  check('earSplay', 0.7, 'both');
  check('flap', 0.8, 'both');
  check('twitchL', 0.5, 'L');
  check('twitchR', 0.5, 'R');
  check('earLaPitch', 0.3, 'L');
  check('earRaPitch', 0.3, 'R');
  check('earLaSplay', 0.5, 'L');
  check('earRaSplay', 0.5, 'R');
  const legacy = CatPose.solve(pose, 0, CatPose.BUILD.slim);
  assert.equal(Object.keys(legacy.earPaint).length, 0, 'unmapped pets fall back');
  assert.equal(legacy.earHang, null, 'unmapped pets expose no sling rest vector');
});

test('solved earL/earR tips visibly respond while running, stopping, turning and sleeping', () => {
  const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
  for (const breed of BREEDS) {
    const probe = setup(breed);
    const { pose: CatPose, build } = probe;
    const upright = { ...CatPose.STAND, earPitch: 0, earSplay: 0, flap: 0, twitchL: 0, twitchR: 0 };
    const home = CatPose.solve(upright, 0, build);
    const root = [build.ear[0], build.ear[1], build.ear[2]], rootR = [-root[0], root[1], root[2]];
    const length = Math.hypot(...build.earHang);
    const tipDelta = (shape) => Math.max(dist(shape.earL, home.earL), dist(shape.earR, home.earR));
    const checkBounds = (shape, label) => {
      assert.ok(Math.abs(dist(shape.earL, root) - length) < 1e-9, `${breed} ${label} left stays attached and equal-length`);
      assert.ok(Math.abs(dist(shape.earR, rootR) - length) < 1e-9, `${breed} ${label} right stays attached and equal-length`);
    };

    const { motion: runner } = setup(breed);
    const running = simulate(runner, 1 / 60, 2.5, (t, m) => m.moveTo(300 + t * 600, 300));
    let runL = 0, runR = 0;
    for (const row of running) {
      const shape = CatPose.solve(row.pose, row.yaw, build);
      runL = Math.max(runL, dist(shape.earL, home.earL));
      runR = Math.max(runR, dist(shape.earR, home.earR));
      checkBounds(shape, 'run');
    }
    assert.ok(runL > 4 && runR > 4, `${breed} running swings both solved ear tips (${runL.toFixed(2)}, ${runR.toFixed(2)})`);
    assert.ok(Math.max(runL, runR) < 24, `${breed} running ears do not fly off (${Math.max(runL, runR).toFixed(2)})`);

    const { motion: stopper } = setup(breed);
    const stopping = simulate(stopper, 1 / 60, 3.4, (t, m) => m.moveTo(t < 1 ? 300 + t * 1400 : 1700, 300));
    const stopShapes = stopping.filter((row) => row.t >= 0.98 && row.t <= 1.8).map((row) => CatPose.solve(row.pose, row.yaw, build));
    const stopMove = Math.max(...stopShapes.map(tipDelta));
    assert.ok(stopMove > 4, `${breed} braking flings the solved ear tips (${stopMove.toFixed(2)})`);
    assert.ok(stopMove < 24, `${breed} braking stays within a natural arc (${stopMove.toFixed(2)})`);
    const settled = stopping.filter((row) => row.t >= 2.8).at(-1);
    assert.ok(tipDelta(CatPose.solve(settled.pose, settled.yaw, build)) < 0.5, `${breed} ears settle near the hanging rest`);

    const { motion: turner } = setup(breed);
    const turning = simulate(turner, 1 / 60, 4, (t, m) => {
      m.moveTo(t < 1 ? 300 + t * 600 : t < 2 ? 900 - (t - 1) * 600 : 300, 300);
    }).filter((row) => row.t >= 0.95 && row.t <= 1.85);
    let sideGap = 0, turnMove = 0;
    for (const row of turning) {
      const shape = CatPose.solve(row.pose, row.yaw, build);
      const dl = dist(shape.earL, home.earL), dr = dist(shape.earR, home.earR);
      sideGap = Math.max(sideGap, Math.abs(dl - dr));
      turnMove = Math.max(turnMove, dl, dr);
      checkBounds(shape, 'turn');
    }
    assert.ok(turnMove > 4, `${breed} turning moves solved ear tips (${turnMove.toFixed(2)})`);
    assert.ok(sideGap > 2, `${breed} turning moves left/right solved tips independently (${sideGap.toFixed(2)})`);

    const { motion: sleeper } = setup(breed);
    sleeper.tune.sitAfter = 1e9;
    sleeper.tune.sleepAfter = 2;
    const sleeping = simulate(sleeper, 1 / 60, 7);
    const last = sleeping.at(-1);
    assert.ok(sleeper.lying && sleeper.asleep, `${breed} reaches curled sleep`);
    const sleepShape = CatPose.solve(last.pose, last.yaw, build);
    checkBounds(sleepShape, 'sleep');
    assert.ok(dist(sleepShape.earL, home.earL) > 3 && dist(sleepShape.earR, home.earR) > 3,
      `${breed} sleeping relaxes both solved ear tips (${dist(sleepShape.earL, home.earL).toFixed(2)})`);
  }
});

test('three dogs share bounded ear response with dachshund slowest and largest', () => {
  const summary = {};
  for (const breed of BREEDS) {
    const { motion } = setup(breed);
    const rows = simulate(motion, 1 / 60, 2.5, (t, m) => m.moveTo(300 + t * 600, 300));
    for (const row of rows) assertFinitePose(row.pose);
    const late = rows.filter((row) => row.t >= 1.8);
    const pitchMean = mean(late, (row) => row.pose.earLaPitch);
    assert.ok(pitchMean > 0.03 && pitchMean < 0.16, `${breed} ears trail gently in a run (${pitchMean})`);
    assert.ok(maxOf(rows, (row) => row.pose.earLaPitch) > 0.12, `${breed} ears visibly stream back`);
    assert.ok(maxOf(rows, (row) => row.pose.earLaPitch) < 0.44, `${breed} stream stays bounded`);
    assert.ok(minOf(rows, (row) => row.pose.earLaPitch) > -0.15);
    assert.ok(maxOf(rows, (row) => abs(row.pose.earLaSplay)) < 0.4);
    assert.ok(maxOf(rows, (row) => abs(row.pose.earLaPitch - row.pose.earRaPitch)) < 0.03);
    summary[breed] = {
      pitch: pitchMean,
      maxPitch: maxOf(rows, (row) => row.pose.earLaPitch),
    };
  }
  assert.ok(summary.dachshund.pitch > summary.golden.pitch, JSON.stringify(summary));
  assert.ok(summary.golden.pitch > summary.beagle.pitch, JSON.stringify(summary));
  assert.ok(summary.dachshund.maxPitch > summary.beagle.maxPitch + 0.04, JSON.stringify(summary));
});

test('hard stop flies ears forward, rebounds past rest, then converges', () => {
  for (const breed of BREEDS) {
    const { motion } = setup(breed);
    const rows = simulate(motion, 1 / 60, 3.4, (t, m) => m.moveTo(t < 1 ? 300 + t * 1400 : 1700, 300));
    const stop = rows.filter((row) => row.t >= 0.98 && row.t <= 1.8);
    const low = minOf(stop, (row) => row.pose.earLaPitch);
    const high = maxOf(stop, (row) => row.pose.earLaPitch);
    assert.ok(low < -0.17, `${breed} braking throws ears forward (${low})`);
    assert.ok(high > 0.07, `${breed} spring rebounds past rest (${high})`);
    assert.ok(low > -0.4 && high < 0.43, `${breed} stop response is bounded (${low}..${high})`);
    const settled = rows.filter((row) => row.t >= 2.8);
    assert.ok(maxOf(settled, (row) => abs(row.pose.earLaPitch)) < 0.01, `${breed} pitch settles`);
    assert.ok(maxOf(settled, (row) => abs(row.pose.earLaSplay)) < 0.01, `${breed} splay settles`);
  }
});

test('pounce stretches ears through air and landing, then rests without drift', () => {
  for (const breed of BREEDS) {
    const { motion } = setup(breed);
    const rows = simulate(motion, 1 / 60, 3, (t, m) => {
      if (t === 0) m.pounce({ x1: m.body.x + 100, y1: m.body.y, wait: 0.08, fly: 0.58, apex: 75, yaw: 0 });
    });
    const air = rows.filter((row) => row.t >= 0.08 && row.t <= 1.3);
    const low = minOf(air, (row) => row.pose.earLaPitch);
    const high = maxOf(air, (row) => row.pose.earLaPitch);
    assert.ok(high - low > 0.45, `${breed} air/landing pitch travel (${low}..${high})`);
    assert.ok(low > -0.42 && high < 0.45, `${breed} air/landing stays bounded (${low}..${high})`);
    assert.ok(maxOf(air, (row) => row.pose.earLaSplay) - minOf(air, (row) => row.pose.earLaSplay) > 0.3);
    const settled = rows.filter((row) => row.t >= 2.6);
    assert.ok(maxOf(settled, (row) => abs(row.pose.earLaPitch)) < 0.015);
    assert.ok(maxOf(settled, (row) => abs(row.pose.earLaSplay)) < 0.02);
    assert.ok(Number.isFinite(rows[rows.length - 1].yaw), `${breed} leap keeps a finite heading`);
  }
});

test('turning reverses left/right ear lag with measurable asymmetry', () => {
  for (const breed of BREEDS) {
    const { motion } = setup(breed);
    const rows = simulate(motion, 1 / 60, 4, (t, m) => {
      m.moveTo(t < 1 ? 300 + t * 600 : t < 2 ? 900 - (t - 1) * 600 : 300, 300);
    });
    const turn = rows.filter((row) => row.t >= 0.95 && row.t <= 1.85);
    assert.ok(minOf(turn, (row) => row.pose.earLaSplay) < -0.2, `${breed} leading ear tucks inward`);
    assert.ok(maxOf(turn, (row) => row.pose.earRaSplay) > 0.2, `${breed} trailing ear flies outward`);
    const asymmetry = maxOf(turn, (row) => abs(row.pose.earLaSplay - row.pose.earRaSplay));
    assert.ok(asymmetry > 0.4 && asymmetry < 0.95, `${breed} independent side lag (${asymmetry})`);
    assert.ok(maxOf(turn, (row) => abs(row.pose.earLaPitch)) < 0.46, `${breed} turn pitch stays inside its rope`);
    assert.ok(maxOf(turn, (row) => abs(row.spin)) < 24);
    const settled = rows.filter((row) => row.t >= 3.45);
    assert.ok(maxOf(settled, (row) => abs(row.pose.earLaPitch)) < 0.03);
    assert.ok(maxOf(settled, (row) => abs(row.pose.earLaSplay - row.pose.earRaSplay)) < 0.02);
  }
});

test('head shake whips ears sideways and recovers to a quiet rest', () => {
  for (const breed of BREEDS) {
    const { motion } = setup(breed);
    const rows = simulate(motion, 1 / 60, 2.8, (t, m) => { if (t === 0) m.start('shake'); });
    const shake = rows.filter((row) => row.t <= 1.4);
    assert.ok(maxOf(shake, (row) => row.pose.earLaSplay) - minOf(shake, (row) => row.pose.earLaSplay) > 0.25);
    assert.ok(maxOf(shake, (row) => row.pose.earLaPitch) - minOf(shake, (row) => row.pose.earLaPitch) > 0.02);
    assert.ok(maxOf(shake, (row) => abs(row.pose.earLaSplay - row.pose.earRaSplay)) > 0.2);
    assert.ok(maxOf(shake, (row) => abs(row.pose.earLaSplay)) < 0.4);
    const settled = rows.filter((row) => row.t >= 2.2);
    assert.ok(maxOf(settled, (row) => abs(row.pose.earLaPitch)) < 0.01);
    assert.ok(maxOf(settled, (row) => abs(row.pose.earLaSplay)) < 0.01);
  }
});

test('rest converges and 20/30/60 fps agree numerically', () => {
  const quiet = rest();
  assert.ok(maxOf(quiet.slice(-30), (row) => abs(row.pose.earLaPitch)) < 1e-4);
  assert.ok(maxOf(quiet.slice(-30), (row) => abs(row.pose.earLaSplay)) < 1e-4);

  for (const breed of BREEDS) {
    const summaries = [];
    for (const fps of [60, 30, 20]) {
      const { motion } = setup(breed);
      const rows = simulate(motion, 1 / fps, 2.5, (t, m) => m.moveTo(300 + t * 600, 300));
      summaries.push({
        fps,
        pitch: mean(rows.filter((row) => row.t >= 1.8), (row) => row.pose.earLaPitch),
        maxPitch: maxOf(rows, (row) => row.pose.earLaPitch),
        maxSide: maxOf(rows, (row) => abs(row.pose.earLaSplay)),
      });
    }
    const pitchSpread = Math.max(...summaries.map((s) => s.pitch)) - Math.min(...summaries.map((s) => s.pitch));
    const peakSpread = Math.max(...summaries.map((s) => s.maxPitch)) - Math.min(...summaries.map((s) => s.maxPitch));
    assert.ok(pitchSpread < 0.01, `${breed} fps mean spread ${pitchSpread}`);
    assert.ok(peakSpread < 0.03, `${breed} fps peak spread ${peakSpread}`);
    assert.ok(summaries.every((s) => s.maxSide < 0.4));
  }
});

test('dachshund short stride increases cadence and shortens paw reach', () => {
  const sample = (stride) => {
    const { motion } = setup('dachshund', stride);
    return simulate(motion, 1 / 60, 4, (t, m) => m.moveTo(300 + t * 700, 300)).filter((row) => row.t >= 1.5);
  };
  const long = sample(1);
  const short = sample(0.76);
  const crossings = (rows) => {
    let count = 0, previous = 0;
    for (const row of rows) {
      const value = row.pose.fly - row.pose.frz;
      if (previous && Math.sign(value) !== Math.sign(previous)) count++;
      previous = value;
    }
    return count;
  };
  const range = (rows, key) => maxOf(rows, (row) => row.pose[key]) - minOf(rows, (row) => row.pose[key]);
  assert.ok(crossings(short) > crossings(long), `short steps cadence ${crossings(short)} > ${crossings(long)}`);
  assert.ok(range(short, 'frz') < range(long, 'frz') * 0.9, 'short steps reduce horizontal paw reach');
  assert.ok(maxOf(short, (row) => row.pose.fly) - minOf(short, (row) => row.pose.fly) < 10,
    'short legs keep a small foot lift');
});
