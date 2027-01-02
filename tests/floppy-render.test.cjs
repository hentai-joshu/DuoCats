'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const ctx = vm.createContext({ window: {}, console, Math });
for (const file of ['src/cat-pose.js', 'src/looks.js', 'src/cat-render.js']) {
  vm.runInContext(fs.readFileSync(path.join(root, file), 'utf8'), ctx, { filename: file });
}
const { CatPose, CatLooks, CatRender } = ctx.window;
const { drawSimple, earStrokeJS, localOfJS } = CatRender._core;

const original = ['mo', 'nuo', 'bai', 'nainiu', 'sanhua', 'lihua', 'lan', 'buou', 'xianluo', 'jubai', 'ha', 'sa'];
const dogs = [
  { id: 'golden', kind: 30, fur: '#d6a04e', accent: '#9a6325', pale: '#f7e3b5' },
  { id: 'dachshund', kind: 31, fur: '#6b432b', accent: '#cf9553', pale: '#cf9553', third: '#503220' },
  { id: 'beagle', kind: 32, fur: '#f8f3e8', accent: '#9a5b2c', pale: '#9a5b2c', third: '#2f2926' },
];

function recordingContext() {
  const calls = [];
  const stack = [];
  const state = { fillStyle: '#000000', strokeStyle: '#000000', lineWidth: 1, globalAlpha: 1, lineJoin: 'miter', lineCap: 'butt' };
  const g = new Proxy(state, {
    get(target, prop) {
      if (prop in target) return target[prop];
      if (prop === 'save') return () => { stack.push({ ...target }); calls.push({ op: 'save' }); };
      if (prop === 'restore') return () => { Object.assign(target, stack.pop() || {}); calls.push({ op: 'restore' }); };
      return (...args) => calls.push({
        op: prop, args, fillStyle: target.fillStyle, strokeStyle: target.strokeStyle,
        lineWidth: target.lineWidth, globalAlpha: target.globalAlpha,
      });
    },
    set(target, prop, value) { target[prop] = value; return true; },
  });
  return { g, calls };
}

function draw(id, pose = {}) {
  const entry = CatLooks.of(id), build = entry.build, coat = entry.coat;
  const shape = CatPose.solve({ ...CatPose.STAND, headYaw: 0, headPitch: 0, headRoll: 0, ...pose }, 0, build);
  const rec = recordingContext();
  drawSimple({ width: 720, height: 620 }, rec.g, coat, shape, 4, 0, 0, 0);
  return { build, coat, shape, calls: rec.calls };
}

const fillsOf = (calls) => calls.filter((c) => c.op === 'fill').map((c) => c.fillStyle.toLowerCase());
const strokesOf = (calls) => calls.filter((c) => c.op === 'stroke').map((c) => c.strokeStyle.toLowerCase());

test('three dog coats use their own palettes and keep solid ink features in 2D', () => {
  for (const dog of dogs) {
    const { build, coat, shape, calls } = draw(dog.id);
    assert.equal(coat.kind, dog.kind);
    assert.equal(coat.fur, dog.fur);
    assert.equal(coat.accent, dog.accent);
    assert.equal(coat.pale, dog.pale);
    if (dog.third) assert.equal(coat.third, dog.third);
    assert.equal(shape.earPaint.L[2], build.earWeight);
    assert.equal(shape.earPaint.R[2], build.earWeight);
    assert.ok(shape.earHang && shape.earHang[0] > 0 && shape.earHang[1] < 0, dog.id + ' exposes neutral earHang');

    const fills = fillsOf(calls);
    assert.ok(fills.includes(coat.fur), dog.id + ' coat fills body/head');
    assert.ok(fills.includes(coat.accent), dog.id + ' accent colors ears/details');
    assert.ok(fills.includes(coat.pale), dog.id + ' pale colors belly/muzzle/limbs');
    if (dog.kind === 31) assert.ok(fills.includes(dog.third), 'dachshund dark chocolate mask');
    if (dog.kind === 32) assert.ok(fills.includes(dog.third), 'beagle black saddle');

    // The fallback never paints a pink inner-ear capsule on hanging ears.
    if (coat.inner) assert.ok(!fills.includes(coat.inner.toLowerCase()), dog.id + ' has no inner-ear fill');
    const strokes = strokesOf(calls);
    assert.ok(strokes.includes(coat.eye.toLowerCase()), dog.id + ' ring eyes remain stroked');
    assert.ok(strokes.includes(coat.rim.toLowerCase()), dog.id + ' mouth ink remains');
    assert.ok(fills.includes(coat.nose.toLowerCase()), dog.id + ' nose remains solid');
    assert.ok(calls.some((c) => c.op === 'quadraticCurveTo'), 'curved mouth strokes remain');
    assert.ok(calls.some((c) => c.op === 'stroke' && c.lineWidth > 5 && c.strokeStyle === coat.edge), 'outline remains');
    // Every color operation is a pure solid fill; no painterly gradient or shadow is used.
    for (const c of calls.filter((x) => x.op === 'fill')) assert.match(c.fillStyle, /^#[0-9a-f]{6}$/i);
    assert.ok(!calls.some((c) => /gradient|shadow/i.test(String(c.op))), 'solid ink only');
  }
});

test('original twelve pets retain their own coats and ear behavior in 2D', () => {
  for (const id of original) {
    const { build, coat, shape, calls } = draw(id);
    assert.deepEqual(Array.from(shape.earFlat), Array.from(build.earFlat || [0, 0, 5]), id + ' keeps its own ear geometry');
    const fills = fillsOf(calls);
    assert.ok(fills.includes(coat.fur), id + ' keeps its main fill');
    const floppy = shape.earFlat[0] > 0;
    if (coat.inner && !floppy) assert.ok(fills.includes(coat.inner.toLowerCase()), id + ' keeps upright inner ears');
    if (coat.inner && floppy) assert.ok(!fills.includes(coat.inner.toLowerCase()), id + ' hides inner color on hanging ears');
    assert.ok(strokesOf(calls).includes(coat.eye.toLowerCase()), id + ' keeps ring eyes');
  }
});

const frame = (v) => {
  const len = Math.hypot(...v), e = v.map((n) => n / len);
  let ex = [1 - e[0] * e[0], -e[1] * e[0], -e[2] * e[0]];
  const en = Math.hypot(...ex);
  ex = ex.map((n) => n / en);
  return { e, ex, ez: [e[1] * ex[2] - e[2] * ex[1], e[2] * ex[0] - e[0] * ex[2], e[0] * ex[1] - e[1] * ex[0]] };
};
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const mix3 = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const rootOf = (shape, side) => [side * shape.ear[0], shape.ear[1], shape.ear[2]];
const tipOf = (shape, side) => (side > 0 ? shape.earL : shape.earR);
const sample = (shape, side, u, a, b) => {
  const root = rootOf(shape, side), v = tipOf(shape, side).map((x, i) => x - root[i]);
  const len = Math.hypot(...v), f = frame(v);
  return root.map((x, i) => x + u * len * f.e[i] + a * f.ex[i] + b * f.ez[i]);
};

test('ear paint reads live earL/R and writes in the neutral earHang frame', () => {
  const poses = [
    { ...CatPose.STAND, headYaw: -0.25, headPitch: 0.06, headRoll: -0.04, earLaPitch: -0.28, earRaSplay: 0.34 },
    { ...CatPose.STAND, headYaw: 0.35, headPitch: -0.08, headRoll: 0.09, earLaPitch: 0.24, earRaPitch: -0.3, earLaSplay: -0.31, earRaSplay: 0.42, earPitch: 0.18, earSplay: 0.12 },
  ];
  for (const dog of dogs) {
    const build = CatLooks.build(dog.id), poseObjects = poses.map((p, i) => CatPose.solve(p, i ? -0.4 : 0.2, build));
    for (const side of [-1, 1]) {
      const name = side > 0 ? 'L' : 'R';
      const rest = [side * poseObjects[0].earHang[0], poseObjects[0].earHang[1], poseObjects[0].earHang[2]];
      const restLen = Math.hypot(...rest), root = rootOf(poseObjects[0], side);
      assert.deepEqual(poseObjects[0].earHang, poseObjects[1].earHang, 'rest direction is pose-independent');
      for (const [u, a, b] of [[0.2, 2.1, -1.2], [0.52, -3.4, 2.3], [0.82, 1.1, -2.2]]) {
        const canonical = [];
        for (const shape of poseObjects) {
          const q = sample(shape, side, u, a, b);
          const flat = earStrokeJS(shape, q);
          canonical.push(flat);
          // Mixed head motion is undone by the renderer's shader/JS inverse.
          assert.ok(dist(localOfJS(shape, shape.onHead(q), 1), flat) < 2e-3, dog.id + ' ' + name + ' head roundtrip');
          // The same local sample is placed along the static hanging axis, never at double length.
          assert.ok(Math.abs(dist(flat, root) - Math.hypot(u * restLen, a, b)) < 2e-3, 'rest-axis fraction');
          assert.ok(flat.every(Number.isFinite));
          // Altering the unused sling tip in earPaint cannot change geometry/paint coordinates.
          const decoy = { ...shape, earPaint: { ...shape.earPaint, [name]: [[0, 0, 0], [999, -888, 777], 1] } };
          assert.ok(dist(earStrokeJS(decoy, q), flat) < 1e-9, 'earPaint.tip is not a geometry axis');
        }
        assert.ok(dist(canonical[0], canonical[1]) < 2e-3, dog.id + ' ' + name + ' follows lagged ear without sliding');
      }
      // The skull root is a fixed point.
      const atRoot = earStrokeJS(poseObjects[1], sample(poseObjects[1], side, 0, 0, 0));
      assert.ok(dist(atRoot, root) < 1e-3, 'root stays anchored');
    }
    // A point far from both ear lobes keeps its ordinary head-local coordinate.
    const s = poseObjects[1], outside = [0, 70, 0];
    assert.ok(dist(earStrokeJS(s, outside), outside) < 1e-9);
  }
});

test('neutral pose is an identity map and fringe samples blend with one weight', () => {
  for (const dog of dogs) {
    const build = CatLooks.build(dog.id), shape = CatPose.solve(CatPose.STAND, 0, build);
    const rest = shape.earHang, restLen = Math.hypot(...rest);
    for (const side of [-1, 1]) {
      for (const [u, a, b] of [[0.15, 1.2, -0.7], [0.5, 0, 0], [0.9, -2.1, 1.4]]) {
        const q = sample(shape, side, u, a, b);
        assert.ok(dist(earStrokeJS(shape, q), q) < 1e-6, dog.id + ' neutral samples map to themselves');
      }
      // Just outside the radial fringe: a single mix with w, not w squared and not a snap to canonical.
      const moving = CatPose.solve({ ...CatPose.STAND, earLaPitch: -0.28, earRaSplay: 0.34 }, 0, build);
      const u = 0.52, rn = 1.16, es = moving.earShape || [8, 2, 1, 1];
      const radius = es[0] + (es[1] - es[0]) * Math.pow(u, Math.max(es[2], 0.01));
      const radialLen = rn * radius, q = sample(moving, side, u, 0, radialLen);
      const restFrame = frame([side * rest[0], rest[1], rest[2]]);
      const root = rootOf(shape, side);
      const canonical = root.map((x, i) => x + u * restLen * restFrame.e[i] + radialLen * restFrame.ez[i]);
      const t = Math.max(0, Math.min(1, (rn - 1) / 0.38));
      const weight = 1 - t * t * (3 - 2 * t);
      const expected = mix3(q, canonical, weight);
      const actual = earStrokeJS(moving, q);
      assert.ok(weight > 0.1 && weight < 0.9, 'fringe weight is strictly partial');
      assert.ok(dist(actual, expected) < 2e-3, dog.id + ' fringe uses linear weight');
      assert.ok(dist(actual, q) > 1e-3 && dist(actual, canonical) > 1e-3, 'fringe differs from both endpoints');
    }
  }
});

test('upright ears are unaffected by the floppy-ear coordinate map', () => {
  for (const id of ['mo', 'ha']) {
    const shape = CatPose.solve(CatPose.STAND, 0, CatLooks.build(id));
    const q = [12, -4, 3];
    assert.ok(dist(earStrokeJS(shape, q), q) < 1e-9);
  }
});

test('ear stroke GLSL avoids reserved identifiers and shares the pose uniforms', () => {
  const source = fs.readFileSync(path.join(root, 'src/cat-render.js'), 'utf8');
  assert.match(source, /uniform vec3 uEarL, uEarR, uEarRoot, uEarHang;/);
  assert.match(source, /vec3 mapped = dot\(d, ex\) \* rx/);
  assert.match(source, /\+ u \* lr \* r \+ dot\(d, ez\) \* rz/);
  assert.match(source, /canon = root \+ mapped;/);
  assert.doesNotMatch(source, /canon\s*=\s*mix\(/);
  assert.doesNotMatch(source, /\bvec3\s+flat\s*=/);
  assert.doesNotMatch(source, /\bfloat\s+(?:flat|patch|sample|common|partition|active)\s*=/);
  const writes = source.match(/uniform3fv\([^\n]*uEarHang/g) || [];
  assert.equal(writes.length, 2, 'both draw and pick upload uEarHang');
});
