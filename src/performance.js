/*
 * Duo Cats per-pet presentation scheduler.
 *
 * Logic cadence, pet drawing cadence and the existing automatic drawing-quality
 * controller are deliberately separate:
 *   - logicFps / active / idle / sleep: this module.
 *   - oversampling / resolution: chosen by main.js from MODES below.
 *   - `calm` and `maxPoints` in pace/finely: untouched existing controllers.
 *
 * The same API is usable from the page (window.CatPerformance) and from Node
 * tests (require('../src/performance.js')).  All timing is explicit, so tests
 * can inject a virtual clock without real timers.
 */
(function (root) {
  'use strict';

  const VERSION = '1.0.0';
  const WINDOW_MS = 2000;
  const EPS = 1e-6;
  const VALID_MODES = ['eco', 'balanced', 'quality'];
  const VALID_STATES = ['active', 'idle', 'sleep', 'remote', 'hidden'];

  // Infinity means "follow requestAnimationFrame / preserve the current GL
  // sample count".  resolution is the extra linear scale applied to the
  // existing responsive/dpr renderer sizes; eco renders fewer pixels.
  const MODES = {
    eco: {
      logic: 30, active: 30, idle: 8, sleep: 3,
      resolution: 0.70, samples: 1,
    },
    balanced: {
      logic: 60, active: 60, idle: 15, sleep: 5,
      resolution: 1, samples: 1,
    },
    quality: {
      logic: Infinity, active: Infinity, idle: 30, sleep: 10,
      resolution: 1, samples: null,
    },
  };

  function modeOf(value) {
    return VALID_MODES.indexOf(value) >= 0 ? value : 'balanced';
  }

  function num(value, fallback) {
    return typeof value === 'number' && isFinite(value) ? value : fallback;
  }

  function defaultNow() {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now() : Date.now();
  }

  function pruneStamps(stamps, now) {
    const cutoff = now - WINDOW_MS;
    let drop = 0;
    while (drop < stamps.length && stamps[drop] <= cutoff) drop++;
    if (drop) stamps.splice(0, drop);
  }

  function rateOf(stamps) {
    // Fixed observation window.  This avoids first-sample spikes and, after a
    // pause, lets stamps age out instead of reporting a stale full-rate value.
    return stamps.length ? stamps.length * 1000 / WINDOW_MS : 0;
  }

  function createCore(options) {
    const opts = options || {};
    const set = opts.set || null;
    const test = opts.test || null;
    const getMode = typeof opts.getMode === 'function'
      ? opts.getMode : function () { return set ? set.performanceMode : undefined; };
    const onModeChange = typeof opts.onModeChange === 'function' ? opts.onModeChange : null;
    const nowFn = typeof opts.now === 'function' ? opts.now : defaultNow;
    const petCount = Math.max(0, opts.petCount | 0);

    const pets = [];
    for (let i = 0; i < petCount; i++) {
      pets.push({
        state: 'idle', width: 0, height: 0, samples: 0, lastDrawAt: 0, oversample: 1,
        stamps: [], accum: 0, forced: true, scheduledMode: null, dirty: false, surface: null,
      });
    }

    let mode = null;
    let hidden = false;
    let forceLogic = true;
    let logicAcc = 0;
    let lastRaf = null;
    let logicStamps = [];
    let logicSamples = 0;
    let lastLogicAt = 0;

    function syncMode() {
      const next = modeOf(getMode());
      if (mode === next) return false;
      mode = next;
      forceLogic = true;
      for (const p of pets) p.forced = true;
      return true;
    }

    function suspend(now) {
      if (!hidden) {
        hidden = true;
        lastRaf = null;
        logicAcc = 0;
        logicStamps = [];
        for (const p of pets) { p.accum = 0; p.state = 'hidden'; p.stamps = []; }
      }
      return now;
    }

    let resting = false;
    function beginLogic(now, isHidden, calm = false) {
      now = num(now, nowFn());
      syncMode();
      if (isHidden) {
        suspend(now);
        return { run: false, hidden: true, resume: false };
      }
      let resume = false;
      if (hidden) {
        hidden = false;
        resume = true;
        lastRaf = null;
        logicAcc = 0;
        forceLogic = true;
        for (const p of pets) p.forced = true;
      }
      const dt = lastRaf == null ? 0 : Math.max(0, now - lastRaf);
      lastRaf = now;
      // Keep simulating both pets, but skip redundant pose solves during quiet periods.
      const quiet = calm && mode === 'balanced' && pets.every(p => p.state === 'sleep' || p.state === 'idle');
      if (resting && !quiet) {
        forceLogic = true;
        for (const p of pets) p.forced = true;
      }
      resting = quiet;
      if (mode === 'quality') {
        forceLogic = false;
        return { run: true, hidden: false, resume: resume };
      }
      let run = false;
      if (forceLogic) {
        run = true;
        logicAcc = 0;
      } else {
        logicAcc += dt;
        const interval = 1000 / (quiet ? 30 : MODES[mode].logic);
        if (logicAcc + EPS >= interval) {
          logicAcc -= interval;
          // External stalls never turn into a burst of catch-up logic ticks.
          if (logicAcc >= interval) logicAcc = 0;
          run = true;
        }
      }
      if (run) forceLogic = false;
      return { run: run, hidden: false, resume: resume };
    }

    function recordLogic(now, manual) {
      now = num(now, nowFn());
      syncMode();
      if (manual) {
        // The old synchronous duo.frame(dt) path is explicit user/test demand:
        // every call is one real logic tick and must force a real pet draw.
        hidden = false;
        lastRaf = null;
        logicAcc = 0;
        for (const p of pets) p.forced = true;
      }
      logicSamples += 1;
      lastLogicAt = now;
      logicStamps.push(now);
      pruneStamps(logicStamps, now);
      return now;
    }

    function noteSurface(index, width, height, samples, look, appearanceBase, state, soft, plain) {
      const p = pets[index];
      if (!p) return false;
      width = Math.max(0, Math.round(num(width, 0)));
      height = Math.max(0, Math.round(num(height, 0)));
      samples = Math.max(1, Math.round(num(samples, 1)));
      const prev = p.surface;
      const changed = !prev || prev.w !== width || prev.h !== height ||
        prev.samples !== samples || prev.look !== look ||
        prev.appearanceBase !== appearanceBase || prev.state !== state ||
        prev.soft !== soft || prev.plain !== plain;
      p.surface = {
        w: width, h: height, samples: samples, look: look,
        appearanceBase: appearanceBase, state: state, soft: soft, plain: plain,
      };
      if (changed) p.dirty = true;
      return changed;
    }

    function petDue(index, state, dt, now) {
      const p = pets[index];
      if (!p) return false;
      const prev = p.state;
      if (hidden) {
        p.state = 'hidden';
        p.accum = 0;
        return false;
      }
      state = VALID_STATES.indexOf(state) >= 0 ? state : 'active';
      p.state = state;
      if (state === 'hidden') {
        p.accum = 0;
        return false;
      }
      const m = MODES[mode] || MODES.balanced;
      if (p.scheduledMode !== mode) {
        p.scheduledMode = mode;
        p.forced = true;
      }
      if (state !== prev && !(prev === 'hidden' && state === 'hidden')) p.forced = true;
      // A remote cat is active only while it is actually moving; the caller
      // sends remote stationary state as 'idle'.  Keep the public state label
      // 'remote' but charge its draw budget to the active tier.
      const budget = m[state === 'remote' ? 'active' : state];
      if (!(budget > 0)) {
        p.accum = 0;
        return false;
      }
      const must = p.forced || p.dirty;
      p.forced = false;
      p.dirty = false;
      if (must || budget === Infinity) {
        p.accum = 0;
        return true;
      }
      // Draw budgets accumulate in milliseconds; dt arrives in the same
      // seconds unit as the game's frame(dt).
      p.accum += Math.max(0, num(dt, 0)) * 1000;
      const interval = 1000 / budget;
      if (p.accum + EPS >= interval) {
        p.accum -= interval;
        // Do not accumulate debt while the browser throttles rAF.
        if (p.accum >= interval) p.accum = 0;
        return true;
      }
      return false;
    }

    function recordDraw(index, now, width, height, oversample) {
      const p = pets[index];
      if (!p) return;
      now = num(now, nowFn());
      p.width = Math.max(0, Math.round(num(width, p.width)));
      p.height = Math.max(0, Math.round(num(height, p.height)));
      p.oversample = Math.max(1, num(oversample, p.oversample));
      p.lastDrawAt = now;
      p.samples += 1;
      p.stamps.push(now);
      pruneStamps(p.stamps, now);
    }

    function setPerformanceMode(next) {
      if (VALID_MODES.indexOf(next) < 0) {
        return mode;
      }
      if (set) set.performanceMode = next;
      syncMode();
      if (onModeChange) onModeChange(next);
      return next;
    }

    function stats() {
      const now = num(nowFn(), 0);
      pruneStamps(logicStamps, now);
      const out = [];
      for (const p of pets) {
        pruneStamps(p.stamps, now);
        out.push({
          state: p.state, fps: rateOf(p.stamps), width: p.width, height: p.height,
          samples: p.samples, lastDrawAt: p.lastDrawAt, oversample: p.oversample,
        });
      }
      return {
        mode: modeOf(getMode()), logicFps: rateOf(logicStamps),
        logicSamples: logicSamples, hidden: hidden,
        paused: !!(test && test.paused), pets: out,
      };
    }

    function resetStats() {
      logicStamps = [];
      logicSamples = 0;
      lastLogicAt = 0;
      for (const p of pets) {
        p.samples = 0;
        p.lastDrawAt = 0;
        p.stamps = [];
      }
    }

    function setPetCount(count) {
      count = Math.max(0, count | 0);
      while (pets.length > count) pets.pop();
      while (pets.length < count) {
        pets.push({
          state: 'idle', width: 0, height: 0, samples: 0, lastDrawAt: 0, oversample: 1,
          stamps: [], accum: 0, forced: true, scheduledMode: null, dirty: false, surface: null,
        });
      }
    }

    return {
      version: VERSION,
      beginLogic: beginLogic,
      recordLogic: recordLogic,
      noteSurface: noteSurface,
      petDue: petDue,
      recordDraw: recordDraw,
      suspend: suspend,
      resetStats: resetStats,
      stats: stats,
      setPerformanceMode: setPerformanceMode,
      setPetCount: setPetCount,
      mode: function () { return mode; },
    };
  }

  function makeDefaultCore() {
    return createCore({ petCount: 2 });
  }

  let core = createCore({ petCount: 2 });

  const api = {
    version: VERSION,
    MODES: MODES,
    attach: function (options) {
      const opts = options || {};
      if (opts.set && VALID_MODES.indexOf(opts.set.performanceMode) < 0) {
        opts.set.performanceMode = 'balanced';
      }
      core = createCore(opts);
      return api;
    },
    detach: function () {
      core = makeDefaultCore();
      return api;
    },
    setPetCount: function (count) { core.setPetCount(count); return api; },
    setPerformanceMode: function (mode) { return core.setPerformanceMode(mode); },
    beginLogic: function (now, hidden, calm) { return core.beginLogic(now, hidden, calm); },
    recordLogic: function (now, manual) { return core.recordLogic(now, manual); },
    suspend: function (now) { return core.suspend(now); },
    noteSurface: function () { return core.noteSurface.apply(core, arguments); },
    petDue: function () { return core.petDue.apply(core, arguments); },
    recordDraw: function () { return core.recordDraw.apply(core, arguments); },
    resetStats: function () { core.resetStats(); },
    stats: function () { return core.stats(); },
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && typeof root === 'object') root.CatPerformance = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null));
