'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const POSE_SRC = fs.readFileSync(path.join(ROOT, 'src', 'cat-pose.js'), 'utf8');
const MOTION_SRC = fs.readFileSync(path.join(ROOT, 'src', 'cat-motion.js'), 'utf8');

function create(opt = {}) {
  const deterministicMath = Object.create(Math);
  deterministicMath.random = () => 0.37;
  const sandbox = { Math: deterministicMath, window: {} };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(POSE_SRC, sandbox, { filename: 'cat-pose.js' });
  vm.runInContext(MOTION_SRC, sandbox, { filename: 'cat-motion.js' });
  const motion = sandbox.CatMotion.create(opt.x ?? 300, opt.y ?? 300, opt.scale ?? 1.2);
  if (opt.tight !== undefined) motion.tune.tight = opt.tight;
  if (opt.sitAfter !== undefined) motion.tune.sitAfter = opt.sitAfter;
  if (opt.sleepAfter !== undefined) motion.tune.sleepAfter = opt.sleepAfter;
  if (opt.heavy !== undefined) motion.tune.heavy = opt.heavy;
  return { motion, api: sandbox.CatMotion, pose: sandbox.CatPose };
}

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const peak = (rows, fn) => Math.max(...rows.map((r) => Math.abs(fn(r))));
const minOf = (rows, fn) => Math.min(...rows.map(fn));
const maxOf = (rows, fn) => Math.max(...rows.map(fn));
const mean = (rows, fn) => rows.reduce((sum, r) => sum + fn(r), 0) / rows.length;

function simulate(motion, dt, seconds, step) {
  const rows = [];
  let previousYaw = motion.yaw;
  const count = Math.round(seconds / dt);
  for (let i = 0; i < count; i++) {
    const t = i * dt;
    if (step) step(t, motion, i);
    const state = motion.update(dt);
    const spin = wrap(state.yaw - previousYaw) / dt;
    previousYaw = state.yaw;
    rows.push({
      t, x: state.x, y: state.y, yaw: state.yaw, spin, pose: state.pose, fx: state.fx,
      act: state.act, speed: motion.speed, lie: state.lie, sit: state.sit,
    });
  }
  return rows;
}

function assertFinite(rows) {
  for (const row of rows) {
    for (const key of ['x', 'y', 'yaw', 'speed', 'lie', 'sit']) {
      assert.ok(Number.isFinite(row[key]), `${key} is finite at t=${row.t}`);
    }
    for (const [key, value] of Object.entries(row.pose)) {
      if (typeof value === 'number') assert.ok(Number.isFinite(value), `pose.${key} is finite at t=${row.t}`);
    }
    for (const [key, value] of Object.entries(row.fx)) {
      if (typeof value === 'number') assert.ok(Number.isFinite(value), `fx.${key} is finite at t=${row.t}`);
    }
  }
}

test('public CatMotion surface is unchanged', () => {
  const { motion, api } = create();
  assert.deepEqual(Object.keys(api).sort(), ['CROUCH', 'EASE', 'REACH', 'WALL', 'create', 'keys']);
  assert.deepEqual(Object.keys(motion).sort(), [
    'act', 'aim', 'asleep', 'body', 'brace', 'bump', 'feel', 'gaze', 'goal', 'heave', 'hold', 'jump',
    'laid', 'lead', 'lying', 'moveTo', 'pin', 'pounce', 'press', 'pressed', 'scroll', 'slowBlink',
    'speed', 'start', 'stop', 'stroke', 'swat', 'thinking', 'trip', 'tune', 'update', 'vel', 'waiting', 'yaw',
  ]);
});

test('steady chase leans forward moderately and follows the pointer', () => {
  const { motion } = create({ tight: 1 });
  const rows = simulate(motion, 1 / 60, 3, (t, m) => m.moveTo(300 + t * 600, 300));
  assertFinite(rows);
  const steady = rows.filter((r) => r.t >= 1.5);
  assert.ok(mean(steady, (r) => r.pose.pitch) > 0.05, 'steady pitch is forward');
  assert.ok(mean(steady, (r) => r.pose.pitch) < 0.14, 'steady pitch stays restrained');
  assert.ok(maxOf(rows, (r) => r.pose.pitch) < 0.16);
  assert.ok(minOf(rows, (r) => r.pose.pitch) > -0.08);
  assert.ok(peak(rows, (r) => r.pose.roll) < 0.10);
  assert.ok(maxOf(rows, (r) => r.pose.tailSide) < 0.55);
  assert.ok(minOf(rows, (r) => r.pose.tailSide) > -0.30);
  assert.ok(maxOf(rows, (r) => r.speed) < 800);
  assert.ok(Math.abs(motion.body.x - 2100) < 100);
  assert.ok(Math.abs(motion.body.y - 300) < 10);
});

test('a hard stop adds a bounded nose dip and squash, then settles', () => {
  const { motion } = create({ tight: 1, sitAfter: 1e9 });
  const rows = simulate(motion, 1 / 60, 3, (t, m) => {
    if (t < 1) m.moveTo(300 + t * 1400, 300);
    else m.moveTo(1700, 300);
  });
  assertFinite(rows);
  const stop = rows.filter((r) => r.t >= 1 && r.t <= 1.35);
  assert.ok(maxOf(stop, (r) => r.pose.pitch) > 0.05, 'brake keeps a visible dip instead of collapsing');
  assert.ok(minOf(stop, (r) => r.pose.squash) < 0.982, 'brake compresses the body');
  assert.ok(minOf(rows, (r) => r.pose.squash) > 0.94, 'brake squash is bounded');
  assert.ok(maxOf(rows, (r) => r.speed) < 1500);
  const settled = rows.filter((r) => r.t >= 2.6);
  assert.ok(peak(settled, (r) => r.pose.pitch) < 0.015);
  assert.ok(peak(settled, (r) => r.pose.roll) < 0.015);
  assert.ok(peak(settled, (r) => r.pose.tailSide) < 0.03);
  assert.ok(peak(settled, (r) => r.pose.squash - 1) < 0.01);
});

test('reversing turn makes tail and roll lag within fixed bounds', () => {
  const { motion } = create({ tight: 1, sitAfter: 1e9 });
  const rows = simulate(motion, 1 / 60, 3.5, (t, m) => {
    if (t < 1) m.moveTo(300 + t * 600, 300);
    else if (t < 1.6) m.moveTo(900 - (t - 1) * 1000, 300);
    else m.moveTo(300, 300);
  });
  assertFinite(rows);
  const turn = rows.filter((r) => r.t >= 0.9 && r.t <= 2.2);
  assert.ok(peak(turn, (r) => r.pose.roll) > 0.05, 'roll responds to the turn');
  assert.ok(peak(turn, (r) => r.pose.roll) <= 0.115, 'roll stays restrained');
  assert.ok(peak(turn, (r) => r.pose.tailSide) > 0.15, 'tail lags visibly');
  assert.ok(peak(turn, (r) => r.pose.tailSide) <= 0.55, 'tail lag is bounded');
  assert.ok(maxOf(rows, (r) => r.pose.pitch) <= 0.25);
  assert.ok(maxOf(rows, (r) => r.speed) < 1600);
  const settled = rows.filter((r) => r.t >= 2.9);
  assert.ok(peak(settled, (r) => r.pose.pitch) < 0.03);
  assert.ok(peak(settled, (r) => r.pose.roll) < 0.02);
  assert.ok(peak(settled, (r) => r.pose.tailSide) < 0.08);
});

test('pointer teleports and jump() reset feedback instead of kicking it', () => {
  const { motion } = create({ tight: 1, sitAfter: 1e9 });
  const teleport = simulate(motion, 1 / 60, 2.5, (t, m) => {
    m.moveTo(t < 0.5 ? 300 + t * 600 : 1500, 300);
  });
  assertFinite(teleport);
  const afterJump = teleport.filter((r) => r.t >= 0.5 && r.t <= 0.7);
  assert.ok(maxOf(afterJump, (r) => r.pose.pitch) < 0.21);
  assert.ok(peak(afterJump, (r) => r.pose.roll) < 0.12);
  assert.ok(maxOf(teleport, (r) => r.speed) < 3500);
  assert.ok(Math.abs(motion.body.x - 1500) < 100);
  assert.ok(Math.abs(motion.body.y - 300) < 20);

  const jumpCase = create({ tight: 1, sitAfter: 1e9 });
  const before = simulate(jumpCase.motion, 1 / 60, 0.5, (t, m) => m.moveTo(300 + t * 600, 300));
  assertFinite(before);
  const oldBody = { x: jumpCase.motion.body.x, y: jumpCase.motion.body.y };
  const oldGoal = { x: jumpCase.motion.goal.x, y: jumpCase.motion.goal.y };
  jumpCase.motion.jump(1200, 300);
  assert.ok(Math.abs(jumpCase.motion.body.x - oldBody.x - (1200 - oldGoal.x)) < 1e-6);
  assert.ok(Math.abs(jumpCase.motion.body.y - oldBody.y - (300 - oldGoal.y)) < 1e-6);
  const after = simulate(jumpCase.motion, 1 / 60, 1.6, (t, m) => m.moveTo(1200, 300));
  assertFinite(after);
  assert.ok(maxOf(after, (r) => r.pose.pitch) < 0.21);
  assert.ok(peak(after, (r) => r.pose.roll) < 0.12);
  assert.ok(Math.abs(jumpCase.motion.body.x - 1200) < 100);
});

test('20, 30 and 60 fps stay numerically close and settle without drift', () => {
  const finals = [];
  const summaries = [];
  for (const dt of [1 / 60, 1 / 30, 1 / 20]) {
    const { motion } = create({ tight: 1, sitAfter: 1e9 });
    const rows = simulate(motion, dt, 3.2, (t, m) => m.moveTo(300 + Math.min(t, 1.2) * 600, 300));
    assertFinite(rows);
    summaries.push({
      pitch: maxOf(rows, (r) => r.pose.pitch),
      roll: peak(rows, (r) => r.pose.roll),
      tail: peak(rows, (r) => r.pose.tailSide),
      squash: minOf(rows, (r) => r.pose.squash),
      speed: maxOf(rows, (r) => r.speed),
    });
    const last = rows[rows.length - 1];
    assert.ok(Math.abs(last.pose.pitch) < 0.01);
    assert.ok(Math.abs(last.pose.roll) < 0.01);
    assert.ok(Math.abs(last.pose.tailSide) < 0.01);
    assert.ok(Math.abs(last.pose.squash - 1) < 0.01);
    finals.push({ x: last.x, y: last.y });
  }
  const spread = (key) => Math.max(...summaries.map((s) => s[key])) - Math.min(...summaries.map((s) => s[key]));
  assert.ok(spread('pitch') < 0.03);
  assert.ok(spread('roll') < 0.05);
  assert.ok(spread('tail') < 0.10);
  assert.ok(spread('squash') < 0.02);
  assert.ok(spread('speed') < 600);
  assert.ok(summaries.every((s) => s.speed > 500 && s.speed < 1200));
  assert.ok(Math.max(...finals.map((f) => f.x)) - Math.min(...finals.map((f) => f.x)) < 2);
  assert.ok(Math.max(...finals.map((f) => f.y)) - Math.min(...finals.map((f) => f.y)) < 2);
});

test('repeated runs and stops do not accumulate pose or position drift', () => {
  const { motion, pose } = create({ tight: 1, sitAfter: 1e9 });
  let all = [];
  for (let cycle = 0; cycle < 8; cycle++) {
    const startX = 300 + cycle * 10, startY = 300 + (cycle % 2 ? 80 : -80);
    const moving = simulate(motion, 1 / 60, 1.2, (t, m) => m.moveTo(startX + t * 300, startY));
    all = all.concat(moving);
    const waiting = simulate(motion, 1 / 60, 1.2, () => {});
    all = all.concat(waiting);
  }
  assertFinite(all);
  assert.ok(maxOf(all, (r) => r.pose.pitch) < 0.30);
  assert.ok(peak(all, (r) => r.pose.roll) < 0.16);
  assert.ok(peak(all, (r) => r.pose.tailSide) < 0.60);
  assert.ok(maxOf(all, (r) => r.speed) < 5300);
  const quiet = simulate(motion, 1 / 60, 2.0, () => {});
  assertFinite(quiet);
  const last = quiet[quiet.length - 1];
  assert.ok(Math.abs(last.pose.pitch) < 0.002);
  assert.ok(Math.abs(last.pose.roll) < 0.002);
  assert.ok(Math.abs(last.pose.tailSide) < 0.002);
  assert.ok(Math.abs(last.pose.squash - 1) < 0.005);
  const goal = motion.goal;
  const reach = motion.tune.scale * 42;
  const screenReach = reach * Math.hypot(Math.sin(last.yaw), Math.cos(last.yaw) * pose.SIN_E);
  assert.ok(Math.abs(Math.hypot(last.x - goal.x, last.y - goal.y) - screenReach) < 3);
  const bodyBefore = { x: motion.body.x, y: motion.body.y };
  simulate(motion, 1 / 60, 1.0, () => {});
  assert.ok(Math.hypot(motion.body.x - bodyBefore.x, motion.body.y - bodyBefore.y) < 1e-4);
});

test('existing acts still start, stay finite and keep their guard', () => {
  const cases = [
    ['stretch', (m) => m.start('stretch')],
    ['wake', (m) => m.start('wake')],
    ['purr', (m) => m.start('purr')],
    ['dizzy', (m) => m.start('dizzy')],
    ['meow', (m) => m.start('meow')],
    ['plop', (m) => m.start('plop', { vx: 120, vz: 60 })],
    ['fly', (m) => m.start('fly', { x1: 600, y1: 300, apex: 215, yaw: 1.3 })],
    ['nuzzle', (m) => m.start('nuzzle', { yaw: 1.05, lead: false, tx: 500, ty: 300 })],
    ['duo', (m) => m.start('duo', { time: 1, path: (t) => ({ x: 300 + t * 10, y: 300, air: 0 }), steps: false, pose: () => ({ pose: {}, fx: {} }) })],
    ['leap', (m) => {
      m.aim({ x: 520, y: 300, far: 80, low: 250 });
      m.update(1 / 60);
      m.pounce({ x1: 520, y1: 300, wait: 0.1, fly: 0.3, apex: 60, yaw: 0.5 });
    }],
  ];
  for (const [name, begin] of cases) {
    const { motion } = create({ tight: 1 });
    begin(motion);
    const rows = simulate(motion, 1 / 60, 0.25, () => {});
    assertFinite(rows);
    assert.ok(rows.some((r) => r.act === name), `${name} remains active`);
  }

  const { motion } = create();
  motion.start('dizzy');
  motion.start('purr');
  assert.equal(motion.act, 'dizzy', 'a dizzy act cannot be replaced mid-way');
  simulate(motion, 1 / 60, 0.1, () => {});
  assert.equal(motion.act, 'dizzy');
});

test('gentle and wild shakes still produce purr and dizzy with their effects', () => {
  for (const [expected, amplitude] of [['purr', 35], ['dizzy', 160]]) {
    const { motion } = create();
    let got = null;
    for (let i = 0; i < 25 && !got; i++) {
      const kind = motion.feel(300 + (i % 2 ? amplitude : 0), 300);
      motion.update(1 / 60);
      if (kind) got = kind;
    }
    assert.equal(got, expected);
    motion.start(got);
    const rows = simulate(motion, 1 / 60, 1.8, () => {});
    assertFinite(rows);
    assert.equal(rows[rows.length - 1].act, expected);
    if (expected === 'purr') assert.ok(maxOf(rows, (r) => r.fx.purr) > 0.5);
    else assert.ok(maxOf(rows, (r) => r.fx.stars) > 0.5);
  }
});

test('resting sway and automatic sleep are preserved', () => {
  const { motion } = create({ sleepAfter: 1e9 });
  simulate(motion, 1 / 60, 4.5, () => {});
  assert.ok(motion.lying === false);
  assert.ok(motion.asleep === false);
  const rows = simulate(motion, 1 / 60, 2.5, () => {});
  assertFinite(rows);
  assert.ok(rows[rows.length - 1].sit > 0.95);
  assert.ok(rows[rows.length - 1].lie < 0.05);
  const curls = rows.map((r) => r.pose.tailCurl);
  assert.ok(Math.max(...curls) - Math.min(...curls) > 0.25, 'tail keeps its slow resting curl');
  assert.ok(peak(rows, (r) => r.pose.pitch) < 0.02);
  assert.ok(peak(rows, (r) => r.pose.roll) < 0.02);

  const sleeper = create({ sleepAfter: 2.0 });
  const sleepRows = simulate(sleeper.motion, 1 / 60, 7, () => {});
  assertFinite(sleepRows);
  assert.ok(sleeper.motion.lying === true);
  assert.ok(sleeper.motion.asleep === true);
  assert.ok(sleepRows[sleepRows.length - 1].lie > 0.95);
  assert.ok(peak(sleepRows, (r) => r.pose.pitch) < 0.02);
  assert.ok(peak(sleepRows, (r) => r.pose.roll) < 0.02);
});

test('legacy controls still work and clear feedback on transitions', () => {
  const { motion } = create({ tight: 1 });
  motion.moveTo(500, 300);
  simulate(motion, 1 / 60, 0.2, () => {});
  motion.swat(1);
  simulate(motion, 1 / 60, 0.05, () => {});
  motion.scroll(100);
  simulate(motion, 1 / 60, 0.1, () => {});
  motion.hold(true);
  simulate(motion, 1 / 60, 0.1, () => {});
  motion.hold('push');
  simulate(motion, 1 / 60, 0.1, () => {});
  motion.hold(false);
  motion.bump(90, 0, 0.7);
  simulate(motion, 1 / 60, 0.1, () => {});

  motion.brace({ x: 420, y: 300, yaw: 0.3, slip: 0, scrub: 0, wind: 0, tired: 0 });
  motion.heave();
  motion.trip(0.5);
  const braced = simulate(motion, 1 / 60, 0.2, () => {});
  assertFinite(braced);
  assert.ok(Math.abs(motion.body.x - 420) < 1);
  motion.brace(null);

  motion.lead({ x: 450, y: 310, yaw: 0.2 });
  const led = simulate(motion, 1 / 60, 0.25, () => {});
  assertFinite(led);
  assert.ok(Math.hypot(motion.body.x - 450, motion.body.y - 310) < 25);
  motion.lead(null);
  motion.press(true);
  const pressed = simulate(motion, 1 / 60, 0.2, () => {});
  assertFinite(pressed);
  assert.equal(motion.pressed, true);
  motion.press(false);
  const released = simulate(motion, 1 / 60, 0.2, () => {});
  assertFinite(released);
  assert.equal(motion.pressed, false);

  const pinned = create();
  pinned.motion.moveTo(360, 330);
  pinned.motion.pin(0.5);
  const pinRows = simulate(pinned.motion, 1 / 60, 0.2, () => {});
  assertFinite(pinRows);
  assert.ok(Math.abs(pinned.motion.yaw - 0.5) < 1e-6);

  const heavy = create({ tight: 1, heavy: 1 });
  const heavyRows = simulate(heavy.motion, 1 / 60, 2.2, (t, m) => {
    if (t < 0.8) m.moveTo(300 + t * 700, 300);
    else if (t < 1.5) m.moveTo(860 - (t - 0.8) * 900, 300);
    else m.moveTo(230, 300);
  });
  assertFinite(heavyRows);
  assert.ok(peak(heavyRows, (r) => r.pose.jigX) < 8);
  assert.ok(peak(heavyRows, (r) => r.pose.jigY) < 8);
});
