'use strict';
// v0.4.3 presentation scheduler: pure-logic cadence tests with a virtual rAF
// clock, plus source-boundary checks around main.js drawCat/loop.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Perf = require('../src/performance.js');

const root = path.resolve(__dirname, '..');
const mainSource = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');

const RATES = [30, 60, 75, 120];
const MODES = ['eco', 'balanced', 'quality'];
const WANT = {
  eco: { logic: 30, active: 30, idle: 8, sleep: 3 },
  balanced: { logic: 60, active: 60, idle: 15, sleep: 5 },
  quality: { logic: Infinity, active: Infinity, idle: 30, sleep: 10 },
};

function attach(mode = 'balanced', now) {
  const set = { performanceMode: mode };
  const test = { paused: false };
  Perf.attach({ set, test, now, petCount: 2 });
  return { set, test };
}

// Runs the exact scheduler/loop sequence used by main.js.  Draw timestamps use
// the virtual clock; dt is the real time between logic frames (never 1/hz).
function simulate({ hz, mode, states = ['active', 'active'], seconds = 10, onLogic }) {
  let clock = 0;
  const env = attach(mode, () => clock);
  const draws = [0, 0];
  const dueAt = [[], []];
  let lastLogic = 0;
  let logic = 0;
  const frames = Math.round(seconds * hz);
  for (let n = 1; n <= frames; n++) {
    clock = n * 1000 / hz;
    const b = Perf.beginLogic(clock, false);
    if (!b.run) continue;
    const dt = lastLogic ? (clock - lastLogic) / 1000 : 1 / 60;
    lastLogic = clock;
    logic++;
    Perf.recordLogic(clock, false);
    for (let i = 0; i < 2; i++) {
      const wanted = typeof states === 'function' ? states({ clock, logic, i }) : states[i];
      if (onLogic) onLogic({ clock, i, cur: wanted, Perf, env });
      if (Perf.petDue(i, wanted, dt, clock)) {
        draws[i]++;
        dueAt[i].push(clock);
        Perf.recordDraw(i, clock, 300, 200, 1);
      }
    }
  }
  return { env, draws, dueAt, logic, clock, stats: Perf.stats() };
}

test('every refresh rate and mode: logic/idle/sleep/active budgets follow the agreed table', () => {
  for (const hz of RATES) {
    for (const mode of MODES) {
      for (const state of ['active', 'idle', 'sleep']) {
        const run = simulate({ hz, mode, states: [state, state], seconds: 10 });
        const wantLogic = Math.min(hz, WANT[mode].logic);
        const wantDraw = Math.min(wantLogic, WANT[mode][state], hz);
        assert.ok(Math.abs(run.logic / 10 - wantLogic) < 0.15,
          `${hz}Hz ${mode}: logic ${run.logic / 10}Hz != ${wantLogic}Hz`);
        assert.ok(Math.abs(run.draws[0] / 10 - wantDraw) <= 1.01,
          `${hz}Hz ${mode}/${state}: draws ${run.draws[0] / 10}Hz != ${wantDraw}Hz`);
        assert.ok(Math.abs(run.draws[0] - run.draws[1]) <= 1, 'both pets use their own equal budgets');
        assert.ok(Math.abs(run.stats.logicFps - wantLogic) < 0.25, 'logicFps reports the trailing 2s window');
        assert.ok(Math.abs(run.stats.pets[0].fps - wantDraw) <= 1.05,
          `${hz}Hz ${mode}/${state}: stats ${run.stats.pets[0].fps}Hz != ${wantDraw}Hz`);
        assert.equal(run.stats.pets[0].state, state);
        assert.equal(run.stats.pets[0].samples, run.draws[0], 'samples is an actual draw count');
        assert.deepEqual(Object.keys(run.stats).sort(),
          ['hidden', 'logicFps', 'logicSamples', 'mode', 'paused', 'pets'].sort());
        assert.deepEqual(Object.keys(run.stats.pets[0]).sort(),
          ['fps', 'height', 'lastDrawAt', 'oversample', 'samples', 'state', 'width'].sort());
      }
    }
  }
});

test('fixed 30/60/75/120Hz rAF: no <10ms skip, no slow-motion dt, 75/120 quality stays uncapped', () => {
  // The old loop rejected gaps under 10ms, capping 120Hz at ~60Hz.  The new
  // scheduler normalises against the actual rAF period instead.
  assert.equal(simulate({ hz: 75, mode: 'quality', seconds: 6 }).logic / 6, 75);
  assert.equal(simulate({ hz: 120, mode: 'quality', seconds: 6 }).logic / 6, 120);
  for (const hz of RATES) {
    const want = Math.min(hz, WANT.balanced.logic);
    const active = simulate({ hz, mode: 'balanced', states: ['active', 'active'], seconds: 5 });
    assert.ok(Math.abs(active.logic / 5 - want) < 0.25);
    // Accumulated time must remain real elapsed time: 60 logical frames at
    // eco/120Hz cover two real seconds, not half a second.
    const eco = simulate({ hz, mode: 'eco', states: ['active', 'active'], seconds: 4 });
    assert.ok(Math.abs(eco.clock / Math.max(1, eco.logic) - 1000 / Math.min(hz, 30)) < 0.2);
  }
});

test('one moving pet and one sleeping pet are budgeted independently; remote idle is not remote-active', () => {
  const run = simulate({
    hz: 120, mode: 'eco', seconds: 10,
    states: ({ i }) => i === 0 ? 'idle' : 'sleep',
  });
  assert.ok(Math.abs(run.draws[0] / 10 - 8) <= 0.9);
  assert.ok(Math.abs(run.draws[1] / 10 - 3) <= 0.9);
  assert.equal(run.stats.pets[0].state, 'idle');
  assert.equal(run.stats.pets[1].state, 'sleep');
  assert.ok(run.draws[0] > run.draws[1] * 2, 'idle pet is not dragged to the sleep budget');
  const remote = simulate({ hz: 60, mode: 'balanced', seconds: 6, states: ['idle', 'remote'] });
  assert.equal(remote.stats.pets[1].state, 'remote');
  assert.ok(Math.abs(remote.draws[1] - 6 * 60) <= 1.1, 'an actually active remote pet follows the 60Hz active cadence');
  assert.ok(Math.abs(remote.draws[0] - 6 * 15) <= 1.1, 'the idle local pet stays on its own 15Hz budget');
});

test('wake from sleep forces the first real draw without waiting for the sleep accumulator', () => {
  let wokeAt = null;
  const run = simulate({
    hz: 120, mode: 'eco', seconds: 8,
    states: ({ clock, i }) => i === 0 && clock >= 4000 ? 'active' : 'sleep',
    onLogic({ clock, i, Perf: p }) {
      if (i === 0 && clock >= 4000 && wokeAt === null) wokeAt = clock;
    },
  });
  assert.ok(wokeAt !== null);
  const afterWake = run.dueAt[0].filter((t) => t >= 3990);
  assert.ok(afterWake.length > 0);
  assert.ok(afterWake[0] - wokeAt < 36, `first active draw came ${afterWake[0] - wokeAt}ms after wake`);
  // Sleep accumulator was reset on state change, so the active cadence ramps
  // immediately instead of inheriting a partial sleep interval.
  assert.ok(Math.abs(run.stats.pets[0].fps - 30) < 1.2);
  // The partner remained asleep throughout.
  assert.equal(run.stats.pets[1].state, 'sleep');
  assert.ok(Math.abs(run.stats.pets[1].fps - 3) < 1.1);
  // State transition is forced even when the target cadence is stricter than
  // the last draw: direct API check.
  let now = 100; const { set } = attach('quality', () => now);
  Perf.beginLogic(now, false); Perf.recordLogic(now, false);
  assert.equal(Perf.petDue(0, 'sleep', 1 / 120, now), true);
  Perf.recordDraw(0, now, 200, 100, 1);
  now += 100;
  assert.equal(Perf.petDue(0, 'sleep', 0.1, now), true, 'quality sleep throttles to 10Hz');
  assert.equal(Perf.petDue(0, 'active', 0.004, now), true, 'wake ignores the old sleep cadence');
  assert.equal(set.performanceMode, 'quality');
});

test('mode switch invalidates logic and both pets immediately; invalid modes are rejected', () => {
  let now = 0; const { set } = attach('balanced', () => now);
  const calls = [];
  Perf.attach({
    set, test: { paused: false }, petCount: 2, now: () => now,
    onModeChange: (m) => calls.push(m),
  });
  Perf.beginLogic(now, false);
  Perf.recordLogic(now, false);
  assert.equal(Perf.petDue(0, 'idle', 1 / 60, now), true);
  assert.equal(Perf.petDue(1, 'sleep', 1 / 60, now), true);
  Perf.recordDraw(0, now, 100, 80, 1);
  Perf.recordDraw(1, now, 100, 80, 1);
  now = 4; // still inside every idle/sleep interval
  assert.equal(Perf.petDue(0, 'idle', 0.004, now), false);
  assert.equal(Perf.setPerformanceMode('eco'), 'eco');
  assert.equal(set.performanceMode, 'eco');
  assert.deepEqual(calls, ['eco']);
  const first = Perf.beginLogic(now, false);
  assert.equal(first.run, true, 'mode change runs logic on the next rAF');
  Perf.recordLogic(now, false);
  assert.equal(Perf.petDue(0, 'idle', 0.004, now), true, 'mode change redraws pet 0 immediately');
  assert.equal(Perf.petDue(1, 'sleep', 0.004, now), true, 'mode change redraws pet 1 immediately');
  assert.equal(Perf.stats().mode, 'eco');
  now += 4;
  Perf.beginLogic(now, false);
  // Direct assignment from the settings panel is also picked up at next begin.
  set.performanceMode = 'quality';
  assert.equal(Perf.beginLogic(now, false).run, true);
  Perf.recordLogic(now, false);
  assert.equal(Perf.stats().mode, 'quality');
  assert.equal(Perf.petDue(0, 'idle', 0.004, now), true, 'direct set-mode switch also forces draw');
  assert.equal(Perf.setPerformanceMode('turbo'), 'quality');
  assert.equal(Perf.setPerformanceMode(''), 'quality');
  set.performanceMode = 'garbage';
  assert.equal(Perf.stats().mode, 'balanced', 'unknown stored value falls back safely');
});

test('surface changes, dress/look/size changes and GL state changes bypass idle throttling', () => {
  let now = 0; const { set } = attach('eco', () => now);
  set.performanceMode = 'eco';
  const look1 = { id: 1 }, look2 = { id: 2 };
  Perf.beginLogic(now, false); Perf.recordLogic(now, false);
  assert.equal(Perf.noteSurface(0, 208, 200, 1, look1, 0, 'webgl', false, false), true);
  assert.equal(Perf.petDue(0, 'idle', 1 / 30, now), true);
  Perf.recordDraw(0, now, 208, 200, 1);
  now = 30;
  assert.equal(Perf.petDue(0, 'idle', 0.03, now), false);
  assert.equal(Perf.noteSurface(0, 208, 200, 1, look1, 0, 'webgl', false, false), false, 'same surface does not dirty');
  assert.equal(Perf.noteSurface(0, 208, 200, 1, look2, 0, 'webgl', false, false), true, 'new look/slot identity');
  assert.equal(Perf.petDue(0, 'idle', 0.03, now), true, 'look change draws on this logic tick');
  Perf.recordDraw(0, now, 208, 200, 1);
  now = 60;
  assert.equal(Perf.noteSurface(0, 146, 140, 1, look2, 0, 'webgl', false, false), true, 'size change alters target');
  assert.equal(Perf.petDue(0, 'idle', 0.03, now), true);
  Perf.recordDraw(0, now, 146, 140, 1);
  now = 90;
  assert.equal(Perf.noteSurface(0, 146, 140, 1, look2, 0, 'lost', false, true), true, 'renderer state/plain changes');
  assert.equal(Perf.petDue(0, 'idle', 0.03, now), true);
  assert.equal(Perf.stats().pets[0].width, 146);
  assert.equal(Perf.stats().pets[0].height, 140);
  assert.equal(Perf.stats().pets[0].oversample, 1);
  Perf.recordDraw(0, now, 146, 140, 1);
});

test('hidden suspend/resume: no logic/draw while hidden, state=hidden, no catch-up burst, wake forced', () => {
  let now = 0; const { set } = attach('balanced', () => now);
  Perf.beginLogic(now, false); Perf.recordLogic(now, false);
  assert.equal(Perf.petDue(0, 'active', 1 / 60, now), true);
  Perf.recordDraw(0, now, 200, 180, 1);
  const samplesBefore = Perf.stats().pets[0].samples;
  // Hidden document for 5 seconds: the loop receives rAF but beginLogic returns
  // no frame, exactly like main.js loop's invisible branch.
  for (let n = 1; n <= 600; n++) {
    now = n * 1000 / 120;
    const b = Perf.beginLogic(now, true);
    assert.equal(b.run, false);
    if (b.run) throw new Error('hidden frame must not run');
    assert.equal(Perf.petDue(0, 'active', 1 / 60, now), false, 'petDue also refuses hidden draws');
  }
  let hidden = Perf.stats();
  assert.equal(hidden.hidden, true);
  assert.equal(hidden.pets[0].state, 'hidden');
  assert.equal(hidden.pets[1].state, 'hidden');
  assert.equal(hidden.logicFps, 0, 'hidden logic rate reads zero immediately, not a stale visible rate');
  assert.equal(hidden.pets[0].fps, 0, 'hidden pet rate reads zero immediately');
  assert.equal(hidden.pets[1].fps, 0);
  assert.equal(hidden.pets[0].samples, samplesBefore, 'no hidden draw counted');
  // Wake at real time +8.33ms, not a giant catch-up dt.
  now += 1000 / 120;
  const resume = Perf.beginLogic(now, false);
  assert.equal(resume.run, true);
  assert.equal(resume.resume, true);
  assert.equal(Perf.stats().hidden, false);
  Perf.recordLogic(now, false);
  assert.equal(Perf.petDue(0, 'active', 1 / 60, now), true, 'resume forces the first visible draw');
  Perf.recordDraw(0, now, 200, 180, 1);
  // Next rAF only 8.33ms later must not fire a second logic tick (no burst).
  now += 1000 / 120;
  assert.equal(Perf.beginLogic(now, false).run, false, 'no catch-up logic burst after resume');
  assert.equal(Perf.stats().pets[0].samples, samplesBefore + 1);
  // Invalid state text is sanitised to active, hidden is explicit.
  assert.equal(Perf.petDue(1, 'nonsense', 1 / 60, now), true);
});

test('legacy manual duo.frame(dt) remains synchronous and always redraws; resetStats only clears counters', () => {
  let now = 0; const { set } = attach('eco', () => now);
  set.performanceMode = 'eco';
  const run = simulate({ hz: 120, mode: 'eco', states: ['sleep', 'sleep'], seconds: 1 });
  assert.ok(run.draws[0] < 5, 'scheduled sleep is throttled');
  // A manual frame is explicit test/legacy demand: recordLogic(now, true)
  // forces every pet draw even for sleep, independent of accumulators.
  for (let k = 0; k < 6; k++) {
    now = 5000 + k * 1000 / 60;
    Perf.recordLogic(now, true);
    for (const state of ['sleep', 'idle']) {
      assert.equal(Perf.petDue(state === 'sleep' ? 0 : 1, state, 1 / 60, now), true,
        'manual frame must call render for every pet');
    }
    Perf.recordDraw(0, now, 300, 200, 1);
    Perf.recordDraw(1, now, 300, 200, 1);
  }
  let s = Perf.stats();
  assert.equal(s.pets[0].state, 'sleep');
  assert.ok(s.pets[0].samples > run.draws[0]);
  const before = { p0: s.pets[0], samples: s.logicSamples };
  Perf.resetStats();
  s = Perf.stats();
  assert.equal(s.logicSamples, 0);
  assert.equal(s.logicFps, 0);
  assert.equal(s.logicSamples === before.samples, false);
  assert.equal(s.pets[0].samples, 0);
  assert.equal(s.pets[0].fps, 0);
  assert.equal(s.pets[0].lastDrawAt, 0);
  assert.equal(s.pets[0].width, before.p0.width, 'descriptive last render size survives reset');
  assert.equal(s.pets[0].oversample, before.p0.oversample);
  assert.equal(s.pets[0].state, before.p0.state);
  assert.equal(s.mode, 'eco');
  const env = run.env;
  assert.equal(env.test.paused, false);
  assert.equal(Perf.stats().paused, false);
  env.test.paused = true;
  assert.equal(Perf.stats().paused, true);
});

test('main.js wiring: logic updates/mesh stay before the due gate; only real output is gated', () => {
  const start = mainSource.indexOf('function drawCat(c, dt, nowMs)');
  const end = mainSource.indexOf('\n  const over =', start);
  assert.ok(start > 0 && end > start);
  const body = mainSource.slice(start, end);
  const at = (needle) => {
    const i = body.indexOf(needle);
    assert.ok(i >= 0, `missing in drawCat: ${needle}`);
    return i;
  };
  // Old logic remains every logic tick, even when no render is due.
  assert.ok(at('c.motion.update(dt)') < at('Perf.petDue('));
  assert.ok(at('listen(c, i, dt)') < at('Perf.petDue('));
  assert.ok(at('P.solve(s.pose') < at('if (!due) return;'));
  assert.ok(at('c.round = []') < at('if (!due) return;'));
  assert.ok(at('c.mouth = [') < at('if (!due) return;'));
  assert.ok(at('c.head = [') < at('if (!due) return;'));
  assert.ok(at('c.air = s.air') < at('if (!due) return;'));
  // Shade, WebGL draw, DOM transform, size and FX are after the gate.
  assert.ok(at('if (!due) return;') < at('T.shade('));
  assert.ok(at('if (!due) return;') < at('c.draw.render('));
  assert.ok(at('if (!due) return;') < at('Perf.recordDraw('));
  assert.ok(at('c.drawDensity !== d') < at('if (showFx || fxOn[i])'));
  assert.ok(at('q.style.width = c.body.width / d') < at('if (showFx || fxOn[i])'));
  assert.ok(at('if (!due) return;') < at('g.clearRect('));
  // Only cache-preserving output runs when due; sleeping/static FX canvas is
  // left untouched between those real draws.
  assert.match(body, /const showFx = fxShown\(s\.fx\);\s*if \(showFx \|\| fxOn\[i\]\)/);
  assert.ok(at('Perf.recordDraw(') < at('const showFx'));
});

test('main.js wiring: full-screen clear excludes expression acts and invisible cats; hidden loop is quiet', () => {
  const fullStart = mainSource.indexOf('const full = !!(w.rope');
  const fullEnd = mainSource.indexOf(';', fullStart);
  const fullExpr = mainSource.slice(fullStart, fullEnd);
  assert.ok(!/motion\.act/.test(fullExpr), 'ordinary expression acts must not trigger full screen clearing');
  assert.match(fullExpr, /c\.air > 0\.5/);
  assert.match(fullExpr, /cats\.some\(\(c\) => c\.air > 0\.5 && !\(\(!DESK/);
  assert.match(mainSource, /if \(document\.hidden \|\| gone\) \{ Perf\.beginLogic\(nowMs, true\); return; \}/);
  const loopStart = mainSource.indexOf('function loop(now)');
  const loopEnd = mainSource.indexOf('let slow = 0;', loopStart);
  const loop = mainSource.slice(loopStart, loopEnd);
  assert.ok(!/gap < \(calm \? 31 : 10\)/.test(loop), 'old sub-10ms skip is removed');
  assert.match(loop, /Perf\.beginLogic\(now, invisible, calm\)/);
  assert.match(loop, /if \(!invisible && sched\.run && !test\.paused\)/);
  assert.match(loop, /if \(invisible && now >= upkeepAt\)/);
  assert.match(loop, /if \(cursorCtl\) try \{ cursorCtl\.sync\(\); \}/);
  assert.match(loop, /pumpWheel\(performance\.now\(\)\)/);
  assert.match(loop, /if \(!invisible && !calm && rawGap < 1500\) pace\(rawGap\)/);
  // Pacing is fed the raw rAF gap on every visible rAF, even if the frame's
  // active mode skipped logic or paused. Auto quality and active limits stay
  // separate; finely/pace internals were not replaced.
  assert.match(mainSource, /function finely\(w, h\) \{\s*const most = POINTS\[level\];/);
  assert.match(mainSource, /function pace\(gap\) \{\s*mean \+= \(gap - mean\) \* 0\.12;/);
  // Per-mode resolution/sampling is applied at the existing finely result.
  const dcat = mainSource.slice(mainSource.indexOf('function drawCat('), mainSource.indexOf('\n  const over ='));
  assert.match(dcat, /Perf\.MODES\[set\.performanceMode\]/);
  assert.match(dcat, /const samples = pm\.samples == null \? wantSamples : min\(wantSamples, pm\.samples\)/);
  assert.match(dcat, /const d = full \* share \* pm\.resolution/);
  assert.match(mainSource, /Perf\.attach\(\{ set, test, petCount: 2, onModeChange\(mode\)/);
});

test('balanced quiet pair uses 30 Hz and input wakes on next display tick', () => {
  attach('balanced', () => 0);
  Perf.beginLogic(0, false);
  Perf.petDue(0, 'idle', 0, 0);
  Perf.petDue(1, 'sleep', 0, 0);
  let n = 0;
  for (let i = 1; i <= 120; i++) if (Perf.beginLogic(i * 1000 / 120, false, true).run) n++;
  assert.equal(n, 30);
  assert.ok(Perf.beginLogic(1008, false, false).run);
  assert.ok(Perf.petDue(0, 'idle', .008, 1008));
});
