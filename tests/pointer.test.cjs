'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../src/pointer.js');
const root = path.resolve(__dirname, '..');

test('native string protocol: old strings plus volume, b1 and signed wheel', () => {
  assert.deepEqual(P.parseNative('volume'), { type: 'volume' });
  assert.deepEqual(P.parseNative('b1'), { type: 'middle', source: 'native' });
  assert.deepEqual(P.parseNative('b0'), { type: 'left' });
  assert.deepEqual(P.parseNative('b2'), { type: 'right' });
  assert.deepEqual(P.parseNative('u0'), { type: 'up' });
  assert.deepEqual(P.parseNative('w120'), { type: 'wheel', value: 120 });
  assert.deepEqual(P.parseNative('w-120'), { type: 'wheel', value: -120 });
  assert.deepEqual(P.parseNative('w+45.5'), { type: 'wheel', value: 45.5 });
  assert.equal(P.parseNative('w0').value, 0);
  for (const bad of ['volume2', 'b3', 'w12x', 'w', 'c100 200', 'f1 2 3 4', 'menu', '', null, 12]) {
    assert.equal(P.parseNative(bad), null, String(bad));
  }
});

test('settings normalize keeps new defaults local and preserves old values', () => {
  const empty = P.normalizeSettings({});
  assert.equal(empty.move, 'follow');
  assert.equal(empty.feedback, true);
  assert.equal(empty.volumeMeow, false);

  const kept = P.normalizeSettings({ move: 'near', feedback: false, volumeMeow: true, mode: 'away', where: 'fixed', spotX: 123, spotY: 456 });
  assert.equal(kept.move, 'near');
  assert.equal(kept.feedback, false);
  assert.equal(kept.volumeMeow, true);
  assert.equal(kept.mode, 'away');
  assert.equal(kept.where, 'fixed');
  assert.equal(kept.spotX, 123);
  assert.equal(kept.spotY, 456);

  const bad = P.normalizeSettings({ move: 'teleport', feedback: 'no', volumeMeow: 1 });
  assert.equal(bad.move, 'follow');
  assert.equal(bad.feedback, true);
  assert.equal(bad.volumeMeow, false);
});

test('rapid clicks from one source alternate paws instead of being debounced', () => {
  const r = P.createClickRouter();
  for (const t of [0, 90, 180, 270]) assert.equal(r.accept('dom', t), true);
  assert.deepEqual([0, 90, 180, 270].map((t) => r.nextPaw(t)), [1, -1, 1, -1]);
  assert.equal(r.nextPaw(870), 1);
  assert.equal(r.nextPaw(900), -1);
});

test('native and DOM duplicate of one click is rejected without breaking later same-source clicks', () => {
  const r = P.createClickRouter({ dedupe: 45, gap: 600 });
  assert.equal(r.accept('dom', 1000), true);
  assert.equal(r.accept('native', 1020), false);
  assert.equal(r.accept('dom', 1030), true);
  assert.equal(r.nextPaw(1000), 1);
  assert.equal(r.nextPaw(1030), -1);
  assert.equal(r.accept('native', 1040), false);
  assert.equal(r.accept('native', 1080), true);
  assert.equal(r.nextPaw(1080), 1);
  assert.equal(r.accept('native', 1126), true);
});

test('middle gate shares one short window across native and DOM', () => {
  const g = P.createMiddleGate({ gap: 200 });
  assert.equal(g.accept(1000), true);
  assert.equal(g.accept(1120), false);
  assert.equal(g.accept(1199), false);
  assert.equal(g.accept(1200), true);
  g.reset();
  assert.equal(g.accept(1201), true);
});

test('wheel merger sums a burst, flushes after idle, and clears zero totals', () => {
  const w = P.createWheelMerger({ limit: 300, idle: 55, maxWait: 120 });
  assert.equal(w.push(20, 0), null);
  assert.equal(w.push(30, 20), null);
  assert.equal(w.value, 50);
  assert.equal(w.pending(), true);
  assert.equal(w.flush(50), null);
  assert.equal(w.flush(75), 50);
  assert.equal(w.pending(), false);

  assert.equal(w.push(30, 100), null);
  assert.equal(w.push(-30, 110), null);
  assert.equal(w.pending(), false);
  assert.equal(w.flush(200), null);
});

test('wheel merger clamps bursts and flushes continuous streams at maxWait', () => {
  const w = P.createWheelMerger({ limit: 300, idle: 55, maxWait: 120 });
  assert.equal(w.push(400, 0), null);
  assert.equal(w.push(100, 10), null);
  assert.equal(w.value, 300);
  assert.equal(w.flush(200), 300);

  const stream = P.createWheelMerger({ limit: 300, idle: 55, maxWait: 120 });
  let out = null;
  for (let i = 0; i < 7; i++) out = stream.push(10, i * 20) ?? out;
  assert.equal(out, 70);
  assert.equal(stream.pending(), false);

  const huge = P.createWheelMerger({ limit: 300, idle: 55, maxWait: 120 });
  let hugeOut = null;
  for (let i = 0; i < 13; i++) hugeOut = huge.push(100, i * 10) ?? hugeOut;
  assert.equal(hugeOut, 300);

  const neg = P.createWheelMerger({ limit: 300, idle: 55, maxWait: 120 });
  neg.push(-180, 0);
  neg.push(-180, 5);
  assert.equal(neg.flush(100), -300);
  neg.push(50, 200);
  neg.clear();
  assert.equal(neg.flush(300), null);
});

test('near target sits slightly past pointer on the opposite side with hysteresis', () => {
  const bounds = { l: 0, r: 800, top: 0, bottom: 600 };
  assert.deepEqual(P.nearTarget({ x: 400, y: 300 }, { x: 300, y: 300 }, bounds, { side: 1 }), { x: 422, y: 288, side: -1 });
  // Inside the 12px band the previous side is kept so the cat never darts across the cursor.
  assert.equal(P.nearTarget({ x: 400, y: 300 }, { x: 395, y: 300 }, bounds, { side: -1 }).side, -1);
  assert.equal(P.nearTarget({ x: 400, y: 300 }, { x: 418, y: 300 }, bounds, { side: -1 }).side, 1);
  const left = P.nearTarget({ x: 5, y: 5 }, { x: 400, y: 300 }, bounds, { side: -1 });
  assert.deepEqual(left, { x: 30, y: 70, side: 1 });
  const scaled = P.nearTarget({ x: 400, y: 300 }, { x: 300, y: 300 }, bounds, { side: 1, scale: 2.4 });
  assert.deepEqual(scaled, { x: 444, y: 276, side: -1 });
  const tiny = P.nearTarget({ x: 5, y: 5 }, { x: 0, y: 0 }, { l: 100, r: 100, top: 50, bottom: 50 });
  assert.ok(Number.isFinite(tiny.x) && Number.isFinite(tiny.y));
});

test('roam target converts a bounded body step into a clamped moveTo goal', () => {
  const bounds = { l: 0, r: 800, top: 0, bottom: 600 };
  const seq = [0.25, 0.5];
  const q = P.roamTarget({ x: 400, y: 300 }, bounds, () => seq.shift());
  assert.ok(Math.abs(q.x - 400) < 1e-6);
  assert.ok(Math.abs(q.y - (300 + 51 * 0.62 + 42 * 1.2 * P_SIN_E_FALLBACK())) < 1e-6, JSON.stringify(q));
  const edge = P.roamTarget({ x: 900, y: -100 }, bounds, () => 0);
  assert.ok(edge.x >= 30 && edge.x <= 770 && edge.y >= 70 && edge.y <= 594, JSON.stringify(edge));
  const tiny = P.roamTarget({ x: 5, y: 5 }, { l: 100, r: 100, top: 50, bottom: 50 }, () => 0.2);
  assert.ok(Number.isFinite(tiny.x) && Number.isFinite(tiny.y));
});

function P_SIN_E_FALLBACK() { return 0.3907311284892737; }

test('nearTarget with real CatMotion stays closer to cursor than follow without covering it', () => {
  global.window = global;
  require('../src/cat-pose.js');
  require('../src/cat-motion.js');
  const { CatMotion, CatPose: CP } = global;
  const S = 1.2, bounds = { l: 0, r: 800, top: 0, bottom: 600 };
  const clearance = (px, py, s, shape) => {
    let best = Infinity;
    for (const i of [0, 1, 22]) {
      const ax = s.x + shape.a[i * 4] * S, ay = s.y - shape.a[i * 4 + 1] * S, ar = shape.a[i * 4 + 3] * S;
      const bx = s.x + shape.b[i * 4] * S, by = s.y - shape.b[i * 4 + 1] * S, br = shape.b[i * 4 + 3] * S;
      const dx = bx - ax, dy = by - ay;
      const u = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy || 1)));
      best = Math.min(best, Math.hypot(px - (ax + u * dx), py - (ay + u * dy)) - (ar + (br - ar) * u));
    }
    return best;
  };
  const run = (mode, path) => {
    const m = CatMotion.create(400, 340, S);
    m.tune.tight = 1;
    m.tune.sleepAfter = 14;
    const dt = 1 / 60, ds = [];
    let side = -1, covered = 0, n = 0;
    for (let i = 0; i < 14 * 60; i++) {
      const t = i * dt, p = path(t);
      if (mode === 'near') {
        const q = P.nearTarget(p, m.body, bounds, { side, scale: S });
        side = q.side;
        m.moveTo(q.x, q.y);
      } else m.moveTo(p.x, p.y);
      const s = m.update(dt);
      if (t > 1) {
        n++;
        ds.push(Math.hypot(m.body.x - p.x, m.body.y - p.y));
        if (clearance(p.x, p.y, s, CP.solve(s.pose, s.yaw)) < 0) covered++;
      }
    }
    ds.sort((a, b) => a - b);
    return { p50: ds[Math.floor(n / 2)], cover: covered / n };
  };
  const paths = [
    (t) => t < 6 ? { x: 400 + 160 * Math.sin(t * 2.4), y: 300 + 60 * Math.sin(t * 1.5) } : { x: 400 + 160 * Math.sin(6 * 2.4), y: 300 + 60 * Math.sin(6 * 1.5) },
    (t) => { const seg = Math.floor(t / 0.8), u = (t % 0.8) / 0.8, x0 = (seg % 2 ? -1 : 1) * 160; return { x: 400 + x0 + (-2 * x0) * u, y: 300 + 50 * Math.sin(t * 2) }; },
  ];
  for (const path of paths) {
    const near = run('near', path), follow = run('follow', path);
    assert.ok(near.p50 < follow.p50 - 5, `near ${near.p50} vs follow ${follow.p50}`);
    assert.ok(near.cover < follow.cover && near.cover <= 0.01, `cover near ${near.cover} follow ${follow.cover}`);
  }
});

test('free planner makes only bounded idle moves and resets on input or block', () => {
  const planner = P.createRoamPlanner();
  const state = { now: 1000, idle: 1, blocked: false, asleep: false, current: { x: 400, y: 300 }, bounds: { l: 0, r: 800, top: 0, bottom: 600 }, random: () => 0.25 };
  assert.equal(planner.tick(state), null);
  assert.equal(planner.count, 0);

  state.idle = 3;
  assert.equal(planner.tick(state), null);
  assert.equal(planner.nextAt, 2470);
  state.now = 2469;
  assert.equal(planner.tick(state), null);
  state.now = 2470;
  assert.ok(planner.tick(state));
  assert.equal(planner.count, 1);
  assert.equal(planner.nextAt, 6670);

  state.now = 6670;
  assert.ok(planner.tick(state));
  assert.equal(planner.count, 2);
  state.now = 10870;
  assert.equal(planner.tick(state), null);
  assert.equal(planner.count, 2);

  planner.reset();
  assert.equal(planner.count, 0);
  assert.equal(planner.tick({ ...state, now: 20000, idle: 10 }), null);

  planner.reset();
  assert.equal(planner.tick({ ...state, now: 30000, idle: 3, blocked: true }), null);
  assert.equal(planner.count, 0);
  assert.equal(planner.tick({ ...state, now: 30000, idle: 3, asleep: true }), null);
  assert.equal(planner.count, 0);

  assert.equal(planner.tick({ ...state, now: 30100, idle: 1 }), null);
  assert.equal(planner.nextAt, null);
});

test('page wiring keeps settings scrollable, ordered, and uses the new controls', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8');
  const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  assert.ok(html.indexOf('src/pointer.js') > 0 && html.indexOf('src/pointer.js') < html.indexOf('src/main.js'));
  for (const v of ['follow', 'near', 'free']) assert.match(html, new RegExp(`name="move" value="${v}"`));
  assert.match(html, /name="feedback"/);
  assert.match(html, /name="volumeMeow"/);
  assert.match(html, /name="where" value="fixed"/);
  assert.match(css, /#settings[^}]*overflow-y:\s*auto/s);
  assert.match(css, /max-height:\s*calc\(100vh - 96px\)/);
  assert.match(main, /Pointer\.normalizeSettings\(set\)/);
  assert.match(main, /if \(!\['stay', 'work'\]\.includes\(set\.mode\)\)/);
  assert.match(main, /Pointer\.parseNative\(m\)/);
  assert.match(main, /function middleFeedback\(\)/);
  assert.match(main, /function queueWheel\(px\)/);
  assert.match(main, /function volumeChanged\(\)/);
  assert.match(main, /set\.move === 'near'/);
  assert.match(main, /set\.move === 'free'/);
  assert.match(main, /set\.where === 'fixed'/);
  assert.match(main, /if \(set\.feedback && !hold && !press && !e\.buttons\)/);
  assert.match(main, /const pushing = !!pushes\[me\];/);
  assert.match(main, /playing \|\| pushing \? input\[me\] : led \? aside\(dt\) : localTarget\(playing, led\)/);
  assert.match(main, /if \(led\) pointer\.wasLed = true;/);
  assert.match(main, /if \(!set\.feedback \|\| gone \|\| typing \|\| wish\.open === 'set' \|\| hold \|\| hand \|\| dangle \|\| press \|\| nuzzleOn > clock\) return;/);
  assert.match(main, /if \(!pointer\.middle\.accept\(performance\.now\(\)\)\) return;/);
  assert.match(main, /playAct\(me, 'swat', 0\);/);
});
