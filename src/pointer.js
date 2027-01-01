// Local pointer behaviour helpers. No DOM or network access here, so the same
// rules can be exercised from Node tests and from the desktop/web page.
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PointerKit = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const MOVE_MODES = Object.freeze(['follow', 'near', 'free']);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  // Keeps old settings files valid and fills in the new local-only defaults.
  function normalizeSettings(set) {
    if (!set || typeof set !== 'object') return set;
    if (!MOVE_MODES.includes(set.move)) set.move = 'follow';
    if (typeof set.feedback !== 'boolean') set.feedback = true;
    if (typeof set.volumeMeow !== 'boolean') set.volumeMeow = false;
    return set;
  }

  // Native input stays a small string protocol. Only the new strings and the
  // existing button/wheel strings are interpreted; everything else is untouched.
  function parseNative(message) {
    if (typeof message !== 'string') return null;
    if (message === 'volume') return { type: 'volume' };
    if (message === 'b0') return { type: 'left' };
    if (message === 'b1') return { type: 'middle', source: 'native' };
    if (message === 'b2') return { type: 'right' };
    if (message === 'u0') return { type: 'up' };
    const wheel = /^w([+-]?(?:\d+(?:\.\d*)?|\.\d+))$/.exec(message);
    if (wheel) {
      const value = Number(wheel[1]);
      if (Number.isFinite(value)) return { type: 'wheel', value };
    }
    return null;
  }

  // Rapid clicks alternate left/right paws. Cross-channel duplicates (native
  // b0 plus a DOM pointerdown for one physical click) are rejected, while
  // consecutive clicks from the same source are always kept so fast clicking
  // can alternate instead of being swallowed by a debounce timer.
  function createClickRouter(opt = {}) {
    const gap = Number.isFinite(opt.gap) ? opt.gap : 600;
    const dedupe = Number.isFinite(opt.dedupe) ? opt.dedupe : 45;
    let lastSource = '';
    let lastAt = -Infinity;
    let paw = 1;
    let pawAt = -Infinity;
    return {
      accept(source, at) {
        if (!Number.isFinite(at)) return false;
        if (lastSource && source !== lastSource && at >= lastAt && at - lastAt <= dedupe) return false;
        lastSource = source || 'dom';
        lastAt = at;
        return true;
      },
      nextPaw(at) {
        if (!Number.isFinite(at)) return 1;
        if (at - pawAt >= gap || at < pawAt) paw = 1;
        else paw = -paw;
        pawAt = at;
        return paw;
      },
      reset() {
        lastSource = '';
        lastAt = pawAt = -Infinity;
        paw = 1;
      },
    };
  }

  // The native middle-button string and the in-window auxclick can describe the
  // same physical press; they share one short gate and one local reaction.
  function createMiddleGate(opt = {}) {
    const gap = Number.isFinite(opt.gap) ? opt.gap : 200;
    let lastAt = -Infinity;
    return {
      accept(at) {
        if (!Number.isFinite(at)) return false;
        if (at >= lastAt && at - lastAt < gap) return false;
        lastAt = at;
        return true;
      },
      reset() { lastAt = -Infinity; },
    };
  }

  // Bursts of wheel events are summed into one bounded gesture. A quiet gap
  // flushes the remainder; a long continuous stream flushes at maxWait so it
  // cannot grow without limit or wait forever for the wheel to stop.
  function createWheelMerger(opt = {}) {
    const limit = Number.isFinite(opt.limit) && opt.limit > 0 ? opt.limit : 300;
    const idle = Number.isFinite(opt.idle) && opt.idle >= 0 ? opt.idle : 55;
    const maxWait = Number.isFinite(opt.maxWait) && opt.maxWait >= 0 ? opt.maxWait : 120;
    let total = 0;
    let first = null;
    let last = null;
    const clear = () => { total = 0; first = last = null; };
    const drain = () => { const out = total; clear(); return out || null; };
    return {
      push(delta, at) {
        if (!Number.isFinite(delta) || !Number.isFinite(at) || !delta) return null;
        if (first === null) first = at;
        total = clamp(total + clamp(delta, -limit, limit), -limit, limit);
        last = at;
        if (!total) { clear(); return null; }
        if (at - first >= maxWait) return drain();
        return null;
      },
      flush(at) {
        if (first === null || !total) { clear(); return null; }
        const now = Number.isFinite(at) ? at : last;
        if (now - last < idle && now - first < maxWait) return null;
        return drain();
      },
      pending() { return first !== null && total !== 0; },
      clear,
      get value() { return total; },
    };
  }

  // Near-pointer moveTo goal. `pull` places the cursor goal slightly past the
  // pointer away from the cat's current side so the body settles beside the
  // pointer instead of sitting on top of it; `lift` raises it a little on screen.
  // `band` is a hysteresis band so the cat does not dart back and forth across
  // the pointer when its body crosses the centre line. Tuned at scale 1.2.
  function nearTarget(pointer, current, bounds, opt = {}) {
    const k = (Number.isFinite(opt.scale) && opt.scale > 0 ? opt.scale : 1.2) / 1.2;
    const pull = (Number.isFinite(opt.pull) ? opt.pull : 22) * k;
    const lift = (Number.isFinite(opt.lift) ? opt.lift : 12) * k;
    const band = (Number.isFinite(opt.band) ? opt.band : 12) * k;
    const mx = Number.isFinite(opt.marginX) ? opt.marginX : 30;
    const mt = Number.isFinite(opt.marginTop) ? opt.marginTop : 70;
    const mb = Number.isFinite(opt.marginBottom) ? opt.marginBottom : 6;
    const l = bounds.l + mx, r = Math.max(l, bounds.r - mx);
    const t = bounds.top + mt, b = Math.max(t, bounds.bottom - mb);
    let side = opt.side === -1 || opt.side === 1 ? opt.side : current && current.x <= pointer.x ? -1 : 1;
    if (current) {
      if (current.x < pointer.x - band) side = -1;
      else if (current.x > pointer.x + band) side = 1;
    }
    return { x: clamp(pointer.x - side * pull, l, r), y: clamp(pointer.y - lift, t, b), side };
  }

  // Pick a short, bounded body step from the current position and convert it to
  // a moveTo goal once: the pointer goal sits `reach` ahead of the desired body
  // point so the body actually takes the step instead of turning in place.
  // Distances are tuned at scale 1.2 and scale with `opt.scale`.
  function roamTarget(current, bounds, random = Math.random, opt = {}) {
    const scale = Number.isFinite(opt.scale) && opt.scale > 0 ? opt.scale : 1.2;
    const k = scale / 1.2;
    const sinE = Number.isFinite(opt.sinE) && opt.sinE > 0 ? opt.sinE : 0.3907311284892737;
    const reach = (Number.isFinite(opt.reach) && opt.reach > 0 ? opt.reach : 42) * scale;
    const minDist = (Number.isFinite(opt.minDist) ? opt.minDist : 34) * k;
    const maxDist = Math.max(minDist, (Number.isFinite(opt.maxDist) ? opt.maxDist : 68) * k);
    const mx = Number.isFinite(opt.marginX) ? opt.marginX : 30;
    const mt = Number.isFinite(opt.marginTop) ? opt.marginTop : 70;
    const mb = Number.isFinite(opt.marginBottom) ? opt.marginBottom : 6;
    const l = bounds.l + mx;
    const r = Math.max(l, bounds.r - mx);
    const t = bounds.top + mt;
    const b = Math.max(t, bounds.bottom - mb);
    const x = clamp(current.x, l, r);
    const y = clamp(current.y, t, b);
    const angle = clamp(Number(random()) || 0, 0, 1) * Math.PI * 2;
    const dist = minDist + clamp(Number(random()) || 0, 0, 1) * (maxDist - minDist);
    const qx = clamp(x + Math.cos(angle) * dist, l, r);
    const qy = clamp(y + Math.sin(angle) * dist * 0.62, t, b);
    const gx = qx - current.x;
    const gz = (qy - current.y) / sinE;
    const len = Math.hypot(gx, gz) || 1;
    return {
      x: clamp(qx + gx / len * reach, l, r),
      y: clamp(qy + gz / len * reach * sinE, t, b),
    };
  }

  // Free mode only makes a couple of short moves while the pointer is idle.
  // Input resets the budget, and stopping before sleepAfter lets the cat doze.
  function createRoamPlanner(opt = {}) {
    const start = Number.isFinite(opt.start) ? opt.start : 2.6;
    const stop = Number.isFinite(opt.stop) ? opt.stop : 9;
    const interval = Number.isFinite(opt.interval) ? opt.interval : 4.2;
    const maxMoves = Number.isFinite(opt.maxMoves) ? opt.maxMoves : 2;
    const minDist = Number.isFinite(opt.minDist) ? opt.minDist : 34;
    const maxDist = Number.isFinite(opt.maxDist) ? opt.maxDist : 68;
    let nextAt = null;
    let count = 0;
    return {
      tick(state) {
        if (!state || !Number.isFinite(state.now) || !Number.isFinite(state.idle)) return null;
        if (state.idle < start) { nextAt = null; count = 0; return null; }
        if (state.blocked || state.asleep || state.idle >= stop || count >= maxMoves) return null;
        if (nextAt === null) nextAt = state.now + Math.min(1800, interval * 1000 * 0.35);
        if (state.now < nextAt) return null;
        const target = roamTarget(state.current, state.bounds, state.random || Math.random, { minDist, maxDist, scale: state.scale, sinE: state.sinE });
        count++;
        nextAt = state.now + interval * 1000;
        return target;
      },
      reset() { nextAt = null; count = 0; },
      get count() { return count; },
      get nextAt() { return nextAt; },
    };
  }

  return {
    MOVE_MODES,
    normalizeSettings,
    parseNative,
    createClickRouter,
    createMiddleGate,
    createWheelMerger,
    nearTarget,
    roamTarget,
    createRoamPlanner,
  };
});
