'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../src/cursor.js');

const root = path.resolve(__dirname, '..');

function fakeClassList() {
  const s = new Set();
  return {
    toggle(cls, on) { if (on) s.add(cls); else s.delete(cls); },
    contains(cls) { return s.has(cls); },
  };
}

function fakeEl(rect) {
  return {
    hidden: true,
    innerHTML: '',
    textContent: '',
    style: {},
    dataset: {},
    classList: fakeClassList(),
    getBoundingClientRect() {
      const width = parseFloat(this.style.width) || 34;
      const height = parseFloat(this.style.height) || 34;
      return rect ? rect() : { width, height };
    },
  };
}

function flush() {
  return new Promise((resolve) => setImmediate(resolve)).then(() => new Promise((resolve) => setImmediate(resolve)));
}

function makeEnv(opts = {}) {
  let t = opts.now || 0;
  let rafSeq = 0;
  const rafCbs = new Map();
  const raf = (cb) => { const id = ++rafSeq; rafCbs.set(id, cb); return id; };
  const caf = (id) => { rafCbs.delete(id); };

  const body = fakeEl();
  const doc = {
    hidden: false,
    visibilityState: 'visible',
    body,
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth: 800,
    innerHeight: 600,
    addEventListener: () => {},
    removeEventListener: () => {},
  };

  const calls = [];
  const open = [];
  const invokeLog = [];
  const invoke = (cmd, args) => {
    invokeLog.push([cmd, args.active]);
    assert.equal(cmd, 'cursor');
    return new Promise((resolve, reject) => {
      const rec = { active: args.active, at: t, done: false };
      calls.push(rec);
      open.push(rec);
      rec.resolve = async (val) => {
        if (rec.done) return;
        rec.done = true;
        const i = open.indexOf(rec);
        if (i >= 0) open.splice(i, 1);
        resolve(val);
        await flush();
      };
      rec.reject = async (err) => {
        if (rec.done) return;
        rec.done = true;
        const i = open.indexOf(rec);
        if (i >= 0) open.splice(i, 1);
        reject(err || new Error('ipc lost'));
        await flush();
      };
    });
  };

  const rootEl = opts.noRoot ? null : fakeEl(opts.rect);
  const noteEl = fakeEl();
  const hintEl = fakeEl();
  const settings = { cursor: 'system', cursorSize: 1, cursorStroke: 'auto', ...(opts.settings || {}) };
  const state = { blocked: !!opts.blocked };

  const ctl = C.createController({
    settings,
    desk: opts.desk !== undefined ? opts.desk : true,
    invoke,
    win,
    doc,
    root: rootEl,
    note: noteEl,
    hint: hintEl,
    raf,
    caf,
    now: () => t,
    innerWidth: () => win.innerWidth,
    innerHeight: () => win.innerHeight,
    isBlocked: () => state.blocked,
  });

  const activeCalls = () => calls.filter((c) => c.active);
  const inactiveCalls = () => calls.filter((c) => !c.active);

  // Advance virtual clock in rAF-sized frames (default 25ms), flushing microtasks each frame.
  async function advance(ms, step = 25) {
    let left = ms;
    while (left > 0) {
      const dt = Math.min(step, left);
      t += dt;
      left -= dt;
      const batch = [...rafCbs.values()];
      rafCbs.clear();
      for (const cb of batch) cb(t);
      await flush();
    }
  }

  async function advanceTo(target, maxStep = 25) {
    while (t < target) await advance(Math.min(maxStep, target - t), Math.min(maxStep, target - t));
  }

  return {
    ctl,
    settings,
    rootEl,
    noteEl,
    hintEl,
    body,
    doc,
    win,
    calls,
    open,
    activeCalls,
    inactiveCalls,
    now: () => t,
    advance,
    advanceTo,
    flush,
    rafCount: () => rafCbs.size,
    // Helper for custom cursor activation: request + let one frame paint + send active:true.
    async activateAt(x = 100, y = 120, res = true) {
      ctl.move(x, y);
      await advance(16, 16); // one painted frame, then active:true issued and microtasks flushed
      if (open.length) await open[0].resolve(res);
      return ctl.getState();
    },
    setBlocked(v) { state.blocked = v; ctl.sync(); },
    async setHidden(v) { doc.hidden = v; doc.visibilityState = v ? 'hidden' : 'visible'; ctl.sync(); await flush(); },
  };
}

test('defaults and normalization: system cursor, clamped size, valid stroke', () => {
  const empty = C.normalizeSettings({});
  assert.equal(empty.cursor, 'system');
  assert.equal(empty.cursorSize, 1);
  assert.equal(empty.cursorStroke, 'auto');

  const bad = C.normalizeSettings({ cursor: 'rainbow', cursorSize: 99, cursorStroke: 'rainbow' });
  assert.equal(bad.cursor, 'system');
  assert.equal(bad.cursorSize, 1.5);
  assert.equal(bad.cursorStroke, 'auto');
  assert.equal(C.normalizeSettings({ cursorSize: 0.1 }).cursorSize, 0.75);
  assert.equal(C.normalizeSettings({ cursorSize: 'oops' }).cursorSize, 1);
  assert.equal(C.normalizeSettings({ cursor: 'paw', cursorSize: 1.25, cursorStroke: 'white' }).cursorSize, 1.25);
});

test('coordinate conversion and viewport check handle dpr, physical offsets and non-finite', () => {
  assert.deepEqual(C.physicalToCss(480, 300, 2), { x: 240, y: 150 });
  assert.deepEqual(C.physicalToCss(100, -50, 0), { x: 100, y: -50 });
  assert.equal(C.physicalToCss('bad', 1, 2), null);
  assert.ok(C.inViewport(0, 0, 800, 600));
  assert.ok(C.inViewport(799.5, 599.5, 800, 600));
  assert.ok(!C.inViewport(-1, 10, 800, 600));
  assert.ok(!C.inViewport(800, 300, 800, 600));
  assert.ok(!C.inViewport(NaN, 10, 800, 600));
});

test('glyphs: dot vs paw are distinct originals and strokes alter contrast rings', () => {
  const paw = C.glyphMarkup('paw', 'auto');
  const dot = C.glyphMarkup('dot', 'auto');
  assert.notEqual(paw, dot);
  assert.match(dot, /circle/);
  assert.match(paw, /ellipse/);
  assert.match(C.glyphMarkup('paw', 'black'), /stroke="#1c211d"/);
  assert.doesNotMatch(C.glyphMarkup('paw', 'black'), /#ffffff/);
  assert.match(C.glyphMarkup('paw', 'white'), /stroke="#ffffff"/);
  assert.ok(C.glyphMarkup('paw', 'auto').includes('#ffffff') && C.glyphMarkup('paw', 'auto').includes('#1c211d'));
});

test('default system mode: zero IPC, marker hidden, no CSS cursor hiding', async () => {
  const env = makeEnv();
  env.ctl.move(100, 100);
  await env.advance(2000);
  assert.equal(env.calls.length, 0);
  assert.equal(env.rootEl.hidden, true);
  assert.equal(env.body.classList.contains('cursor-custom'), false);
  assert.equal(env.body.classList.contains('cursor-draw'), false);
  assert.equal(env.rafCount(), 0);
});

test('pure web mode: marker follows, CSS cursor-draw only while active, zero IPC', async () => {
  const env = makeEnv({ desk: false, settings: { cursor: 'dot' } });
  assert.equal(env.rootEl.hidden, true, 'no stray marker before first position');
  env.ctl.move(50, 60);
  assert.equal(env.rootEl.hidden, false);
  assert.equal(env.rootEl.style.transform, 'translate3d(50px, 60px, 0)');
  assert.equal(env.body.classList.contains('cursor-draw'), true);
  assert.equal(env.body.classList.contains('cursor-custom'), true);

  env.setBlocked(true);
  assert.equal(env.rootEl.hidden, true);
  assert.equal(env.body.classList.contains('cursor-draw'), false);
  env.setBlocked(false);
  assert.equal(env.rootEl.hidden, false);
  assert.equal(env.body.classList.contains('cursor-draw'), true);

  env.ctl.move(900, 20);
  assert.equal(env.rootEl.hidden, true, 'offscreen hides marker and restores cursor');
  assert.equal(env.body.classList.contains('cursor-draw'), false);
  env.ctl.move(20, 20);
  await env.setHidden(true);
  assert.equal(env.body.classList.contains('cursor-draw'), false);
  await env.setHidden(false);
  assert.equal(env.body.classList.contains('cursor-draw'), true);

  env.settings.cursor = 'system';
  env.ctl.userChanged();
  assert.equal(env.rootEl.hidden, true);
  assert.equal(env.body.classList.contains('cursor-draw'), false);
  assert.equal(env.calls.length, 0, 'web mode never touches native cursor IPC');
});

test('desktop: never asks to hide before one painted visible marker frame, then renews every 250ms with in-flight dedupe', async () => {
  const env = makeEnv();
  env.settings.cursor = 'dot';
  env.ctl.sync();
  env.ctl.move(120, 88.5);
  await env.flush();
  assert.equal(env.activeCalls().length, 0, 'no active:true before a painted frame');
  assert.equal(env.rootEl.hidden, false, 'marker drawn immediately while system cursor still shows');

  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 1, 'active:true issued after first painted frame');
  assert.equal(env.rootEl.style.transform, 'translate3d(120px, 88.5px, 0)');
  assert.equal(env.body.classList.contains('cursor-draw'), false, 'desktop never hides CSS cursor');
  assert.equal(env.ctl.getState().phase, 'pending');

  await env.open[0].resolve(true);
  assert.equal(env.ctl.getState().phase, 'held');
  assert.equal(env.ctl.getState().leaseHeld, true);

  const t0 = env.activeCalls()[0].at;
  await env.advanceTo(t0 + 249);
  assert.equal(env.activeCalls().length, 1, 'no renewal before 250ms');
  await env.advanceTo(t0 + 250);
  assert.equal(env.activeCalls().length, 2, 'renewal at 250ms');
  assert.equal(env.activeCalls()[1].at, t0 + 250);

  // Keep the renewal pending: further clock advances must not overlap active:true calls.
  await env.advance(1200, 50);
  assert.equal(env.activeCalls().length, 2, 'in-flight active:true blocks duplicates');
  await env.open[0].resolve(true);
  await env.advance(250, 25);
  assert.equal(env.activeCalls().length, 3);
  await env.open[0].resolve(true);

  // Switching to system sends exactly one active:false and then stays quiet.
  env.settings.cursor = 'system';
  env.ctl.userChanged();
  await env.flush();
  assert.equal(env.inactiveCalls().length, 1);
  assert.equal(env.rootEl.hidden, true);
  await env.open[0].resolve(false);
  assert.equal(env.noteEl.hidden, true, 'active:false returning false is normal, never an error notice');
  await env.advance(3000, 50);
  assert.equal(env.calls.length, 4, 'system mode after restore does no polling IPC');
  assert.equal(env.rafCount(), 0);
});

test('FIFO chain: active:false after a slow in-flight active:true executes after it and wins', async () => {
  const env = makeEnv();
  env.settings.cursor = 'paw';
  env.ctl.userChanged();
  env.ctl.move(30, 40);
  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 1);
  assert.equal(env.open.length, 1);

  // Suspend while active:true is still in flight.
  env.setBlocked(true);
  await env.flush();
  assert.equal(env.rootEl.hidden, true);
  // The queued active:false must NOT have started on the native side before active:true finished.
  assert.equal(env.inactiveCalls().length, 0, 'FIFO defers active:false until prior active:true settles');

  await env.open[0].resolve(true); // stale true arrives, immediately followed by queued false
  assert.equal(env.inactiveCalls().length, 1);
  assert.equal(env.ctl.getState().leaseHeld, false);
  await env.open[0].resolve(false);
  await env.advance(600, 50);
  assert.equal(env.activeCalls().length, 1, 'no re-acquire while still suspended');
  assert.equal(env.noteEl.hidden, true);
});

test('suspend and resume for settings, offscreen, hidden and switch to system', async () => {
  const env = makeEnv({ settings: { cursor: 'paw' } });
  assert.equal((await env.activateAt(200, 150)).phase, 'held');

  // Settings / interactive panel
  env.setBlocked(true);
  await env.flush();
  assert.equal(env.inactiveCalls().length, 1);
  assert.equal(env.rootEl.hidden, true);
  await env.open[0].resolve(false);
  assert.equal(env.noteEl.hidden, true);
  env.setBlocked(false);
  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 2);
  assert.equal(env.rootEl.hidden, false);
  await env.open[0].resolve(true);

  // Offscreen
  env.ctl.move(-4, 150);
  await env.flush();
  assert.equal(env.ctl.getState().phase, 'suspended');
  assert.equal(env.ctl.getState().reason, 'offscreen');
  assert.equal(env.rootEl.hidden, true);
  assert.equal(env.inactiveCalls().length, 2);
  await env.open[0].resolve(false);
  env.ctl.move(201, 151);
  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 3);
  await env.open[0].resolve(true);

  // Document hidden
  await env.setHidden(true);
  assert.equal(env.inactiveCalls().length, 3);
  assert.equal(env.rootEl.hidden, true);
  await env.open[0].resolve(false);
  await env.setHidden(false);
  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 4);
  await env.open[0].resolve(true);

  env.ctl.dispose();
  assert.equal(env.ctl.getState().markerVisible, false);
});

test('active:true false fallback: arrow+marker, note notice, 2/4/8/10s backoff, recovery hides note', async () => {
  const env = makeEnv({ settings: { cursor: 'dot' } });
  await env.activateAt(100, 120, false);
  const s1 = env.ctl.getState();
  assert.equal(s1.phase, 'fallback');
  assert.equal(s1.leaseHeld, false);
  assert.equal(s1.markerVisible, true, 'fallback keeps custom marker as indicator');
  assert.equal(env.body.classList.contains('cursor-draw'), false, 'desktop never uses CSS cursor:none');
  assert.equal(env.noteEl.hidden, false, 'fallback shows clear notice');
  assert.match(env.noteEl.textContent, /箭头|标记/);

  // Move does NOT reset backoff into a busy retry loop.
  env.ctl.move(105, 120);
  assert.equal(env.activeCalls().length, 1);

  const firstAt = env.activeCalls()[0].at;
  const firstRetryAt = s1.nextAttemptAt;
  assert.equal(firstRetryAt - firstAt, 2000);
  await env.advanceTo(firstRetryAt - 1);
  assert.equal(env.activeCalls().length, 1, 'no retry before 2s');

  // 1st retry at firstRetryAt -> fails -> next backoff 4s
  await env.advanceTo(firstRetryAt);
  assert.equal(env.activeCalls().length, 2);
  assert.equal(env.activeCalls()[1].at, firstRetryAt);
  await env.open[0].resolve(false);
  assert.equal(env.ctl.getState().nextAttemptAt, firstRetryAt + 4000);
  assert.equal(env.noteEl.hidden, false, 'notice stays within NOTICE_MS window');

  // Notice expires after NOTICE_MS (from first failure at firstAt) via rAF while marker stays in fallback
  await env.advanceTo(firstAt + C.NOTICE_MS);
  assert.equal(env.noteEl.hidden, true, 'floating notice auto-expires via rAF');
  assert.match(env.hintEl.textContent, /隐藏不了原指针/);

  // Advance to next backoff point and fail again -> next backoff 8s
  await env.advanceTo(env.ctl.getState().nextAttemptAt);
  assert.equal(env.activeCalls().length, 3);
  await env.open[0].resolve(false);
  assert.equal(env.ctl.getState().nextAttemptAt - env.now(), 8000);
  assert.equal(env.noteEl.hidden, true, 'ongoing fallback retries do not spam a fresh banner every cycle');

  // 8s failure -> 10s backoff (capped)
  await env.advanceTo(env.ctl.getState().nextAttemptAt);
  assert.equal(env.activeCalls().length, 4);
  await env.open[0].resolve(false);
  assert.equal(env.ctl.getState().backoff, 10000);
  assert.equal(env.ctl.getState().nextAttemptAt - env.now(), 10000);

  // Cap stays 10s on further failure
  await env.advanceTo(env.ctl.getState().nextAttemptAt);
  assert.equal(env.activeCalls().length, 5);
  await env.open[0].resolve(false);
  assert.equal(env.ctl.getState().backoff, 10000);

  // Recovery on next attempt -> held, note hidden, renewals resume every 250ms
  await env.advanceTo(env.ctl.getState().nextAttemptAt);
  assert.equal(env.activeCalls().length, 6);
  await env.open[0].resolve(true);
  assert.equal(env.ctl.getState().phase, 'held');
  assert.equal(env.ctl.getState().fallback, false);
  assert.equal(env.noteEl.hidden, true);

  await env.advance(250, 25);
  assert.equal(env.activeCalls().length, 7, 'held lease resumes 250ms renewal');
  await env.open[0].resolve(true);
});

test('IPC rejection (lost connection) degrades to marker + notice with cleanup false and no overlapping active:true', async () => {
  const env = makeEnv({ settings: { cursor: 'paw' } });
  env.ctl.move(50, 50);
  await env.advance(16, 16);
  assert.equal(env.open.length, 1);
  await env.open[0].reject(new Error('ipc closed'));
  assert.equal(env.ctl.getState().phase, 'fallback');
  assert.equal(env.rootEl.hidden, false);
  assert.equal(env.noteEl.hidden, false);
  assert.doesNotMatch(env.noteEl.textContent, /租约|退避|250ms|IPC/i);

  // Best-effort active:false cleanup follows the rejected active:true on the FIFO chain.
  await env.advance(50, 25);
  const cleanup = env.inactiveCalls();
  assert.ok(cleanup.length >= 1, 'cleanup active:false sent after IPC failure');
  for (const c of cleanup.slice()) await c.resolve(false);

  // Retry happens after backoff (2000ms from failure, plus elapsed 50ms -> 1950ms left).
  await env.advance(1999 - 50, 100);
  assert.equal(env.activeCalls().length, 1);
  await env.advance(1, 1);
  assert.equal(env.activeCalls().length, 2);
  await env.open[0].resolve(true);
  assert.equal(env.ctl.getState().phase, 'held');
});

test('lost lease on renewal (active:true later returns false) enters fallback with system arrow + marker', async () => {
  const env = makeEnv({ settings: { cursor: 'dot' } });
  await env.activateAt(60, 70, true);
  assert.equal(env.ctl.getState().leaseHeld, true);

  await env.advance(250, 25);
  assert.equal(env.activeCalls().length, 2, 'renewal sent');
  await env.open[0].resolve(false); // native lost lease
  assert.equal(env.ctl.getState().leaseHeld, false);
  assert.equal(env.ctl.getState().phase, 'fallback');
  assert.equal(env.rootEl.hidden, false, 'marker stays visible alongside restored system arrow');
  assert.equal(env.body.classList.contains('cursor-draw'), false);
  assert.equal(env.noteEl.hidden, false);
});

test('explicit user style change resets fallback backoff immediately (still paints a frame first)', async () => {
  const env = makeEnv({ settings: { cursor: 'paw' } });
  await env.activateAt(40, 50, false);
  assert.equal(env.ctl.getState().phase, 'fallback');
  env.ctl.userChanged();
  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 2, 'userChanged retries after fresh frame without waiting 2s');
});

test('lead guards: missing rootEl or zero-size/collapsed marker never requests hiding', async () => {
  const noRoot = makeEnv({ noRoot: true, settings: { cursor: 'paw' } });
  noRoot.ctl.move(50, 50);
  await noRoot.advance(2000, 50);
  assert.equal(noRoot.calls.length, 0, 'missing #cursor-mark never sends active:true');

  let boxW = 0;
  let boxH = 0;
  const zero = makeEnv({ rect: () => ({ width: boxW, height: boxH }), settings: { cursor: 'dot' } });
  zero.ctl.move(60, 70);
  await zero.advance(1000, 50);
  assert.equal(zero.activeCalls().length, 0, 'zero-size marker never hides cursor');

  boxW = 34; boxH = 34;
  zero.ctl.sync();
  await zero.flush();
  assert.equal(zero.activeCalls().length, 0, 'marker recovery must paint a healthy frame before hiding');
  await zero.advance(16, 16);
  assert.equal(zero.activeCalls().length, 1, 'non-zero marker hides after one painted healthy frame');
});

test('renewal checks marker health, releases on collapse/invisibility, re-verifies painted frame on recovery', async () => {
  let boxW = 34, boxH = 34, opacity = 1;
  const env = makeEnv({
    rect: () => ({ width: boxW, height: boxH }),
    settings: { cursor: 'paw' },
  });
  env.win.getComputedStyle = () => ({ display: 'block', visibility: 'visible', opacity: String(opacity) });

  env.ctl.move(120, 130);
  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 1);
  await env.open[0].resolve(true);
  assert.match(env.hintEl.textContent, /已开启/);
  assert.equal(env.noteEl.hidden, true);

  // Collapse size while held (well before the 250ms renewal point): release immediately.
  boxW = 0; boxH = 0;
  env.ctl.sync();
  await env.flush();
  assert.equal(env.inactiveCalls().length, 1, 'size collapse releases lease without waiting for next renewal');
  await env.open[0].resolve(false);

  await env.advance(320, 20); // crosses old renewal window while still collapsed
  assert.equal(env.activeCalls().length, 1, 'no active:true while marker size is zero');

  // Restore non-zero size: a fresh healthy frame must paint before re-applying.
  boxW = 34; boxH = 34;
  env.ctl.sync();
  await env.flush();
  assert.equal(env.activeCalls().length, 1, 'no immediate active:true on the recovery frame itself');
  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 2, 're-applies after one painted healthy frame');
  await env.open[0].resolve(true);
  assert.match(env.hintEl.textContent, /已开启/);

  // Invisible via computed style (opacity 0) with non-zero size: also release immediately.
  opacity = 0;
  env.ctl.sync();
  await env.flush();
  assert.equal(env.inactiveCalls().length, 2, 'opacity:0 marker releases lease immediately');
  await env.open[0].resolve(false);
  await env.advance(300, 25);
  assert.equal(env.activeCalls().length, 2, 'no active:true while marker is invisible');
});

test('stationary held frames write no redundant marker/hint/dataset/style/class DOM attributes', async () => {
  const env = makeEnv({ settings: { cursor: 'dot' } });
  env.ctl.move(100, 100);
  await env.advance(16, 16);
  await env.open[0].resolve(true); // held
  assert.match(env.hintEl.textContent, /已开启/);

  let styleWrites = 0, datasetWrites = 0, hiddenWrites = 0, hintWrites = 0, svgWrites = 0, classToggles = 0;
  const rootStyle = env.rootEl.style;
  env.rootEl.style = new Proxy(rootStyle, {
    set(target, key, val) { styleWrites++; target[key] = val; return true; },
  });
  env.rootEl.dataset = new Proxy(env.rootEl.dataset, {
    set(target, key, val) { datasetWrites++; target[key] = val; return true; },
  });
  let hiddenVal = env.rootEl.hidden;
  Object.defineProperty(env.rootEl, 'hidden', {
    configurable: true,
    get() { return hiddenVal; },
    set(v) { hiddenWrites++; hiddenVal = v; },
  });
  let hintVal = env.hintEl.textContent;
  Object.defineProperty(env.hintEl, 'textContent', {
    configurable: true,
    get() { return hintVal; },
    set(v) { hintWrites++; hintVal = v; },
  });
  let htmlVal = env.rootEl.innerHTML;
  Object.defineProperty(env.rootEl, 'innerHTML', {
    configurable: true,
    get() { return htmlVal; },
    set(v) { svgWrites++; htmlVal = v; },
  });
  for (const el of [env.rootEl, env.body]) {
    const origToggle = el.classList.toggle.bind(el.classList);
    el.classList.toggle = (cls, on) => { classToggles++; return origToggle(cls, on); };
  }

  for (let i = 0; i < 4; i++) {
    await env.advance(150, 25);
    while (env.open.length) await env.open[0].resolve(true); // serve any 250ms renewals
    await env.flush();
  }
  assert.ok(env.activeCalls().length >= 2, 'lease renewals kept running during test');
  assert.equal(styleWrites, 0, 'no per-frame style writes');
  assert.equal(datasetWrites, 0, 'no per-frame dataset writes');
  assert.equal(hiddenWrites, 0, 'no per-frame hidden writes');
  assert.equal(hintWrites, 0, 'no per-frame hint textContent writes');
  assert.equal(svgWrites, 0, 'no per-frame innerHTML re-renders');
  assert.equal(classToggles, 0, 'no redundant classList.toggle calls');
});

test('lead guards: actual marker box size scales with cursorSize and keeps centered hotspot', () => {
  const env = makeEnv({ settings: { cursor: 'paw', cursorSize: 1.5 } });
  env.ctl.move(77, 88);
  assert.equal(env.rootEl.style.width, '51px');
  assert.equal(env.rootEl.style.margin, '-25.5px 0 0 -25.5px');
  assert.equal(env.rootEl.style.transform, 'translate3d(77px, 88px, 0)');
  assert.equal(env.rootEl.getBoundingClientRect().width, 51);

  env.settings.cursorSize = 0.75;
  env.ctl.previewOnly();
  assert.equal(env.rootEl.style.width, '25.5px');
  assert.equal(env.rootEl.getBoundingClientRect().width, 25.5);
  assert.equal(env.rootEl.style.transform, 'translate3d(77px, 88px, 0)');
});

test('user-facing hints contain no lease/backoff/250ms jargon', async () => {
  const env = makeEnv({ settings: { cursor: 'paw' } });
  const hints = [];
  env.ctl.move(30, 40);
  hints.push(env.hintEl.textContent);
  await env.activateAt(30, 40, true);
  hints.push(env.hintEl.textContent);
  await env.activateAt(30, 40, false);
  hints.push(env.hintEl.textContent);
  env.setBlocked(true);
  hints.push(env.hintEl.textContent);
  env.ctl.move(-10, 40);
  hints.push(env.hintEl.textContent);
  await env.setHidden(true);
  hints.push(env.hintEl.textContent);

  const web = makeEnv({ desk: false, settings: { cursor: 'paw' } });
  web.ctl.move(10, 10);
  hints.push(web.hintEl.textContent);

  for (const h of hints) {
    assert.ok(h && h.length > 0);
    assert.doesNotMatch(h, /租约|退避|250ms|IPC/i, `hint too technical: ${h}`);
  }
});

test('settings size and stroke update rendered marker SVG without breaking position', () => {
  const env = makeEnv({ settings: { cursor: 'paw', cursorSize: 1.4, cursorStroke: 'black' } });
  env.ctl.move(77, 88);
  assert.match(env.rootEl.innerHTML, /stroke="#1c211d"/);
  assert.match(env.rootEl.innerHTML, /<ellipse/);
  env.settings.cursorStroke = 'white';
  env.ctl.previewOnly();
  assert.match(env.rootEl.innerHTML, /stroke="#ffffff"/);
  assert.equal(env.rootEl.style.transform, 'translate3d(77px, 88px, 0)');
});

test('page wiring: controls, script order, non-interactive top-layer marker, native c direct update, local-only persistence', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8');
  const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');

  assert.ok(html.indexOf('src/pointer.js') > 0);
  assert.ok(html.indexOf('src/cursor.js') > html.indexOf('src/pointer.js'));
  assert.ok(html.indexOf('src/cursor.js') < html.indexOf('src/main.js'));

  for (const v of ['system', 'dot', 'paw']) assert.match(html, new RegExp(`name="cursor" value="${v}"`));
  assert.match(html, /name="cursorSize"[^>]*min="0\.75"[^>]*max="1\.5"[^>]*step="0\.05"/);
  for (const s of ['auto', 'black', 'white']) assert.match(html, new RegExp(`<option value="${s}"`));
  assert.match(html, /id="cursor-mark"[^>]*aria-hidden="true"[^>]*hidden/);
  assert.match(html, /id="cursor-note"[^>]*role="status"/);

  const markCss = css.match(/#cursor-mark\s*\{[^}]+\}/);
  assert.ok(markCss, 'marker CSS block exists');
  assert.match(markCss[0], /position:\s*fixed/);
  assert.match(markCss[0], /pointer-events:\s*none/);
  assert.match(markCss[0], /z-index:\s*2147483647/);
  assert.doesNotMatch(css, /(^|\n)\s*(body|html|\*)\s*\{[^}]*cursor:\s*none/);
  assert.match(css, /body\.cursor-draw[^}]*cursor:\s*none\s*!important/);

  assert.match(main, /cursor:\s*'system', cursorSize:\s*1, cursorStroke:\s*'auto'/);
  assert.match(main, /Cursor\.normalizeSettings\(set\)/);
  assert.match(main, /if \(cursorCtl\) cursorCtl\.move\(mouse\.x, mouse\.y\);/, 'native c branch updates marker directly');
  assert.doesNotMatch(main, /net\.send\([^\n]*cursor/);
});

test('fill colour: strict #rrggbb validation and default fallback', () => {
  assert.equal(C.COLOR_DEFAULT, '#cf2b37');
  assert.equal(C.normalizeColor('#A1B2C3'), '#a1b2c3');
  assert.ok(C.isCursorColor('#2f7cf6'));
  const badList = ['red', 'rgb(0,0,0)', 'rgba(0,0,0,.5)', '#fff', '#12345', '#12345678', '#gggggg', ' #123456', '#123456 ', 'url(#x)', 'javascript:1', '', null, undefined, 123456, {}];
  for (const bad of badList) {
    assert.equal(C.isCursorColor(bad), false, `invalid colour rejected: ${String(bad)}`);
    assert.equal(C.normalizeColor(bad), '#cf2b37');
  }
  const s1 = { cursor: 'paw', cursorSize: 1, cursorStroke: 'auto', cursorColor: '#ABCDEF' };
  C.normalizeSettings(s1);
  assert.equal(s1.cursorColor, '#abcdef');
  const s2 = { cursor: 'paw', cursorColor: 'expression(alert(1))' };
  C.normalizeSettings(s2);
  assert.equal(s2.cursorColor, '#cf2b37');
});

test('fill colour: preview and live marker stay in sync and keep black/white/auto contrast strokes', () => {
  const previewEl = { innerHTML: '', style: {}, classList: fakeClassList() };
  const settings = { cursor: 'paw', cursorSize: 1, cursorStroke: 'black', cursorColor: '#2f7cf6' };
  const env = makeEnv({ settings });
  const ctl = C.createController({
    settings,
    desk: false,
    win: env.win,
    doc: { ...env.doc, getElementById: () => null },
    root: env.rootEl,
    preview: previewEl,
    hint: env.hintEl,
  });
  ctl.move(90, 110);
  assert.match(previewEl.innerHTML, /fill="#2f7cf6"/);
  assert.match(previewEl.innerHTML, /stroke="#1c211d"/);
  assert.match(env.rootEl.innerHTML, /fill="#2f7cf6"/);
  assert.match(env.rootEl.innerHTML, /stroke="#1c211d"/);
  assert.doesNotMatch(env.rootEl.innerHTML, /fill="#cf2b37"/);

  settings.cursorStroke = 'white';
  ctl.previewOnly();
  for (const el of [previewEl, env.rootEl]) {
    assert.match(el.innerHTML, /fill="#2f7cf6"/);
    assert.match(el.innerHTML, /stroke="#ffffff"/);
  }

  settings.cursorStroke = 'auto';
  settings.cursorColor = '#8b5cf6';
  ctl.previewOnly();
  for (const el of [previewEl, env.rootEl]) {
    assert.match(el.innerHTML, /stroke="#ffffff" stroke-width="6"/);
    assert.match(el.innerHTML, /fill="#8b5cf6" stroke="#1c211d"/);
  }

  settings.cursorColor = 'red" onload="alert(1)';
  ctl.previewOnly();
  for (const el of [previewEl, env.rootEl]) {
    assert.match(el.innerHTML, /fill="#cf2b37"/);
    assert.doesNotMatch(el.innerHTML, /onload|alert/);
  }
});

test('Mac foreground: cursor:back releases immediately into quiet arrow+marker, cursor:front re-applies once', async () => {
  const env = makeEnv({ settings: { cursor: 'paw' } }); // os defaults to mac on desktop
  env.ctl.move(150, 160);
  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 1);
  await env.open[0].resolve(true);
  assert.equal(env.ctl.getState().leaseHeld, true);
  assert.equal(env.open.length, 0);

  env.ctl.frontMessage('cursor:back');
  assert.equal(env.ctl.getState().front, false);
  assert.equal(env.ctl.getState().leaseHeld, false, 'lease state cleared synchronously on cursor:back');
  assert.equal(env.ctl.getState().wantLease, false);
  await env.flush();
  assert.equal(env.inactiveCalls().length, 1, 'active:false invoked right after cursor:back');
  assert.equal(env.open.length, 1);
  await env.open[0].resolve(false);

  assert.equal(env.rootEl.hidden, false, 'marker stays visible in background');
  assert.equal(env.body.classList.contains('cursor-draw'), false, 'no CSS cursor:none on desktop');
  assert.equal(env.noteEl.hidden, true, 'background is normal state: no error popup');
  assert.match(env.hintEl.textContent, /前台/);
  assert.match(env.hintEl.textContent, /箭头/);

  env.ctl.frontMessage('cursor:back');
  for (let i = 0; i < 10; i++) {
    env.ctl.move(150 + i * 4, 160);
    await env.advance(3000, 50);
  }
  await env.flush();
  assert.equal(env.activeCalls().length, 1, 'zero active:true retries while in background');
  assert.equal(env.inactiveCalls().length, 1, 'duplicate cursor:back is a no-op');
  assert.equal(env.noteEl.hidden, true);
  assert.equal(env.rootEl.style.transform, 'translate3d(186px, 160px, 0)', 'marker follows native c while in background');

  env.ctl.frontMessage('cursor:front');
  assert.equal(env.ctl.getState().front, true);
  env.ctl.frontMessage('cursor:front'); // duplicate front is a no-op
  await env.flush();
  assert.equal(env.activeCalls().length, 1, 'cursor:front waits for one freshly painted frame first');
  await env.advance(16, 16);
  await env.flush();
  assert.equal(env.activeCalls().length, 2, 'cursor:front issues one fresh active:true after the painted frame');
  assert.equal(env.open.length, 1);
  await env.open[0].resolve(true);
  assert.equal(env.ctl.getState().leaseHeld, true);
  await env.advance(250, 50);
  await env.flush();
  assert.equal(env.activeCalls().length, 3, 'normal 250ms renewal resumes after re-acquiring');
});

test('cursor:back cancels an active fallback backoff (no pointless retries while away, fresh try on cursor:front)', async () => {
  const env = makeEnv({ settings: { cursor: 'dot' } });
  env.ctl.move(40, 50);
  await env.advance(16, 16);
  assert.equal(env.activeCalls().length, 1);
  await env.open[0].resolve(false);
  assert.equal(env.noteEl.hidden, false);
  assert.equal(env.ctl.getState().fallback, true);

  env.ctl.frontMessage('cursor:back');
  await env.flush();
  assert.equal(env.ctl.getState().fallback, false);
  assert.equal(env.noteEl.hidden, true, 'backoff notice cleared on cursor:back');
  // Resolve the queued release so the FIFO chain advances for later cursor:front.
  assert.equal(env.open.length, 1);
  assert.equal(env.open[0].active, false);
  await env.open[0].resolve(false);
  await env.advance(20000, 50);
  assert.equal(env.activeCalls().length, 1, 'no backoff retries fire in background');

  env.ctl.frontMessage('cursor:front');
  await env.advance(16, 16);
  await env.flush();
  assert.equal(env.activeCalls().length, 2, 'cursor:front starts fresh request without waiting stale backoff');
});

test('Windows desktop uses arrow+marker with zero cursor IPC, no retry loop and clear hint', async () => {
  const settings = { cursor: 'paw', cursorSize: 1, cursorStroke: 'auto', cursorColor: '#2f7cf6' };
  const rootEl = fakeEl();
  const noteEl = fakeEl();
  const hintEl = fakeEl();
  const body = fakeEl();
  const doc = { hidden: false, visibilityState: 'visible', body, getElementById: () => null, addEventListener() {}, removeEventListener() {} };
  const win = { innerWidth: 800, innerHeight: 600, addEventListener() {}, removeEventListener() {} };
  let ipcCount = 0;
  let rafScheduled = 0;
  const win2 = C.createController({
    settings,
    desk: true,
    os: 'win',
    invoke: () => { ipcCount++; return Promise.resolve(false); },
    win,
    doc,
    root: rootEl,
    note: noteEl,
    hint: hintEl,
    raf: () => { rafScheduled++; return 1; },
    caf: () => {},
  });
  win2.move(70, 80);
  win2.userChanged();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ipcCount, 0, 'Windows never calls native cursor invoke');
  assert.equal(rootEl.hidden, false, 'marker visible on Windows');
  assert.equal(rootEl.style.transform, 'translate3d(70px, 80px, 0)');
  assert.match(rootEl.innerHTML, /fill="#2f7cf6"/);
  assert.equal(body.classList.contains('cursor-draw'), false, 'system arrow kept visible on Windows');
  assert.equal(noteEl.hidden, true);
  assert.match(hintEl.textContent, /箭头/);
  assert.match(hintEl.textContent, /前台/);
  assert.equal(win2.getState().phase, 'arrow');
  assert.equal(win2.getState().reason, 'windows');
  assert.equal(win2.getState().wantLease, false);
  assert.equal(rafScheduled, 0, 'no rAF retry loop scheduled in Windows arrow+marker mode');
  win2.dispose();
});

test('fill colour + foreground page wiring in index.html, style.css and main.js', () => {
  const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'src/style.css'), 'utf8');
  const main = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  const cursorSrc = fs.readFileSync(path.join(root, 'src/cursor.js'), 'utf8');

  assert.ok(html.indexOf('id="cursorstrikerow"') < html.indexOf('id="cursorcolorrow"'));
  assert.ok(html.indexOf('id="cursorcolorrow"') < html.indexOf('<legend>对方的猫</legend>'));
  assert.match(html, /<input type="color" name="cursorColor" id="cursorcolor"/);
  assert.match(html, /id="cursorcolorreset"[^>]*>默认</);
  const startIdx = html.indexOf('<div id="cursorcolorrow"');
  const endIdx = html.indexOf('<label id="cursorstrikerow"') < startIdx ? html.indexOf('<fieldset', startIdx) : -1;
  const rowHtml = html.slice(startIdx, endIdx > startIdx ? endIdx : startIdx + 1800);
  const presets = [...rowHtml.matchAll(/data-color="(#[0-9a-f]{6})"/g)].map((m) => m[1]);
  assert.ok(presets.length >= 5, 'at least 5 preset colours');
  for (const hex of presets) assert.ok(C.isCursorColor(hex), `preset ${hex} is strict #rrggbb`);
  assert.ok(presets.includes('#cf2b37'));
  assert.match(css, /#cursorcolorrow/);
  assert.match(css, /\.cursor-swatch\.on/);

  assert.match(main, /cursorStroke: 'auto', cursorColor: '#cf2b37'/);
  assert.match(main, /os: MAC \? 'mac' : DESK \? 'win' : 'web'/);
  assert.match(main, /invoke: DESK && MAC \?/);
  const frontIdx = main.indexOf("if (m === 'cursor:front' || m === 'cursor:back')");
  const cIdx = main.indexOf("else if (m[0] === 'c')");
  assert.ok(frontIdx > 0 && cIdx > frontIdx, 'cursor:front/back handled before generic c position branch');
  assert.doesNotMatch(cursorSrc, /\.focus\s*\(/, 'controller never calls focus()');
  assert.doesNotMatch(main, /net\.send\([^\n]*cursorColor/);
});
