'use strict';
// Headless checks for the renderer's paint and standard-coat rules: untrusted paint data, the local
// coordinate math pick() reports, and the shader wiring (draw order, pick sharing map(), standard
// never touching a seed). Drawing itself is checked on a real WebGL2 context.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RENDER_PATH = path.join(__dirname, '..', 'src', 'cat-render.js');
const source = fs.readFileSync(RENDER_PATH, 'utf8');

function load() {
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(source, ctx);
  return ctx.window.CatRender;
}

const plain = (v) => JSON.parse(JSON.stringify(v));

test('cleanPaint rejects non-objects and non-array marks without throwing', () => {
  const { cleanPaint } = load()._core;
  for (const bad of [null, undefined, 3, 'x', [], { marks: 'no' }, { marks: {} }]) {
    assert.deepEqual(plain(cleanPaint(bad)), { plain: false, marks: [] });
  }
  assert.deepEqual(plain(cleanPaint({ plain: true })), { plain: true, marks: [] });
});

test('cleanPaint drops bad marks one by one and clamps numbers', () => {
  const { cleanPaint } = load()._core;
  const out = cleanPaint({
    plain: false,
    marks: [
      [0, 1, 2, 3, 5, '#a1b2c3'],
      [6.4, 0, 0, 0, 0.5, 'ERASE'],
      [1, 0, 0, 0, 99, '#ABCDEF'],
      [7, 0, 0, 0, 5, '#123456'],
      [-1, 0, 0, 0, 5, '#123456'],
      [1, NaN, 0, 0, 5, '#123456'],
      [1, Infinity, 0, 0, 5, '#123456'],
      [1, '4', 0, 0, 5, '#123456'],
      [1, 0, 0, 0, 5, '#12345'],
      [1, 0, 0, 0, 5, 'red'],
      [1, 0, 0, 0, 5, '#123456', 9],
      [1, 0, 0], 'x', null,
      [1, 999, -999, 0, 5, '#ff0000'],
    ],
  });
  assert.deepEqual(plain(out.marks), [
    [0, 1, 2, 3, 5, '#a1b2c3'],
    [6, 0, 0, 0, 1, 'erase'],
    [1, 0, 0, 0, 32, '#abcdef'],
    [1, 256, -256, 0, 5, '#ff0000'],
  ]);
});

test('cleanPaint keeps every mark in exact order without a 256 cap', () => {
  const { cleanPaint, PAINT_MAX } = load()._core;
  const marks = Array.from({ length: 3000 }, (_, i) => [i % 7, i % 100 - 50, 1, 2, 4 + (i % 28), i % 2 ? '#d9762b' : 'erase']);
  const out = cleanPaint({ plain: true, marks });
  assert.equal(PAINT_MAX, Infinity);
  assert.equal(out.marks.length, 3000);
  assert.equal(out.plain, true);
  assert.deepEqual(plain(out.marks[0]), marks[0]);
  assert.deepEqual(plain(out.marks[2999]), marks[2999]);
  // deep copy never keeps references into the caller's data
  out.marks[0][1] = 999;
  assert.equal(marks[0][1], -50);
});

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const rgbOf = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16) / 255);

// Mirrors paintOn()'s spatial lookup and reverse compositing so order/erase equivalence can be
// checked against the old forward mix loop without needing a browser.
function sampleIndex(marks, index, part, lp, aa, base = [0, 0, 0]) {
  const cellOf = (v) => Math.min(15, Math.max(0, Math.floor((v + 256) / 32)));
  const cell = part * 4096 + cellOf(lp[2]) * 256 + cellOf(lp[1]) * 16 + cellOf(lp[0]);
  let link = Math.round(index.heads[cell * 4]) - 1, weight = 1, baseAmt = 0, visits = 0;
  const lit = [0, 0, 0];
  while (link >= 0) {
    visits++;
    const o = link * 4, mi = Math.round(index.links[o]), next = Math.round(index.links[o + 1]) - 1;
    const m = marks[mi], erase = m[5] === 'erase', r = erase ? -m[4] : m[4];
    const d = Math.hypot(lp[0] - m[1], lp[1] - m[2], lp[2] - m[3]) - Math.abs(r);
    const cov = 1 - smooth(-aa, aa, d);
    if (r < 0) {
      baseAmt += cov * weight;
      weight *= 1 - cov;
    } else {
      const rgb = rgbOf(m[5]);
      for (let j = 0; j < 3; j++) lit[j] += rgb[j] * (cov * weight);
      weight *= 1 - cov;
    }
    if (weight <= 1e-5) break;
    link = next;
  }
  return { rgb: lit.map((v, j) => v + base[j] * (weight + baseAmt)), visits };
}

function sampleForward(marks, part, lp, aa, base = [0, 0, 0]) {
  const col = base.slice();
  for (const m of marks) {
    if (m[0] !== part) continue;
    const erase = m[5] === 'erase';
    const d = Math.hypot(lp[0] - m[1], lp[1] - m[2], lp[2] - m[3]) - m[4];
    const cov = 1 - smooth(-aa, aa, d);
    const src = erase ? base : rgbOf(m[5]);
    for (let j = 0; j < 3; j++) col[j] += (src[j] - col[j]) * cov;
  }
  return col;
}

test('spatial index preserves paint order, erase and part isolation beyond 3000 marks', () => {
  const { cleanPaint, buildPaintIndex } = load()._core;
  let seed = 0x1234567;
  const rnd = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  const marks = [];
  for (let i = 0; i < 3200; i++) {
    const erase = i % 9 === 4;
    marks.push([i % 7, rnd() * 120 - 60, rnd() * 120 - 60, rnd() * 120 - 60, 3 + rnd() * 29,
      erase ? 'erase' : '#' + Math.floor(rnd() * 0xffffff).toString(16).padStart(6, '0')]);
  }
  // The final mark is deliberately far from the dense cluster and must be visible.
  marks.push([1, 200, 190, -180, 24, '#12ab34']);
  const { marks: clean } = cleanPaint({ marks });
  assert.equal(clean.length, 3201);
  const index = buildPaintIndex(clean, 8);
  const aa = 1.25, base = [0.2, 0.4, 0.6];
  for (let k = 0; k < 300; k++) {
    const part = k % 7, lp = [rnd() * 220 - 110, rnd() * 220 - 110, rnd() * 220 - 110];
    const got = sampleIndex(clean, index, part, lp, aa, base).rgb;
    const ref = sampleForward(clean, part, lp, aa, base);
    for (let j = 0; j < 3; j++) assert.ok(Math.abs(got[j] - ref[j]) < 2e-4, `part ${part} lp ${lp}: ${got} vs ${ref}`);
  }
  const last = sampleIndex(clean, index, 1, [200, 190, -180], aa);
  assert.ok(Math.abs(last.rgb[0] - 0x12 / 255) < 2e-4 && Math.abs(last.rgb[1] - 0xab / 255) < 2e-4 && Math.abs(last.rgb[2] - 0x34 / 255) < 2e-4);
});

test('dense overlap stops at the first opaque newer mark and only visits its cell', () => {
  const { cleanPaint, buildPaintIndex } = load()._core;
  const marks = [];
  for (let i = 0; i < 600; i++) marks.push([0, 0, 0, 0, 30, i % 3 ? '#112233' : '#445566']);
  marks.push([0, 0, 0, 0, 20, '#abcdef']);
  // Far away marks in the same part must not be walked for the dense cell.
  for (let i = 0; i < 300; i++) marks.push([0, 220, 220, 220, 8, '#010203']);
  const clean = cleanPaint({ marks }).marks;
  const index = buildPaintIndex(clean, 8);
  const atCenter = sampleIndex(clean, index, 0, [0, 0, 0], 1.2);
  assert.equal(atCenter.visits, 1, 'opaque newest mark covers the pixel immediately');
  assert.deepEqual(atCenter.rgb.map((v) => Math.round(v * 255)), [0xab, 0xcd, 0xef]);
  const far = sampleIndex(clean, index, 0, [220, 220, 220], 1.2);
  assert.equal(far.visits, 1, 'far cluster is in another cell');
  assert.deepEqual(far.rgb.map((v) => Math.round(v * 255)), [1, 2, 3]);
});

test('paint shader uses dynamic spatial lookup rather than a fixed 256-mark loop', () => {
  assert.ok(!/for\s*\(int i = 0; i < 256/.test(source), 'old fixed 256 loop must be gone');
  assert.ok(source.includes('uPaintHeads') && source.includes('uPaintLinks'), 'spatial lookup textures are wired');
  assert.ok(source.includes('while (link >= 0)') && source.includes('if (weight <= 1e-5) break;'), 'newest-first walk stops on opaque coverage');
  assert.ok(!/marks\.length < PAINT_MAX/.test(source), 'cleanPaint must not truncate');
});

// A synthetic pose with a rotated head so the local frames are not just the world axes.
function fakeShape() {
  const c = Math.cos(0.6), s = Math.sin(0.6);
  const a = new Float32Array(23 * 4), b = new Float32Array(23 * 4);
  for (let i = 0; i < 23; i++) {
    a[i * 4] = i * 3; a[i * 4 + 1] = -i * 2; a[i * 4 + 2] = i; a[i * 4 + 3] = 8;
    b[i * 4] = a[i * 4] + 0.5; b[i * 4 + 1] = a[i * 4 + 1] - 10; b[i * 4 + 2] = a[i * 4 + 2] + 0.3; b[i * 4 + 3] = 7;
  }
  // headInv maps view -> head local; its rows (m[col*3 + row]) are the head axes in view space
  const headInv = new Float32Array([c, s, 0, -s, c, 0, 0, 0, 1]);
  return { a, b, head: [40, 50, 60], headInv, side: [0, 0, 1], up: [0, 1, 0], fwd: [-1, 0, 0] };
}

test('localOfJS agrees with orthonormal part frames and the head matrix', () => {
  const { localOfJS } = load()._core;
  const shape = fakeShape();
  // torso skin coords: chest uB[0] on the spine is h=0 (axial (0-0.5)*26), angle lat from the spine axis
  // point 5 units along the dorsal cross-section axis ly (= cross(lx, ax)) off the chest spine end
  const axv = [0, 1, 2].map((i) => (shape.a[i] - shape.b[i]) / Math.hypot(shape.a[0] - shape.b[0], shape.a[1] - shape.b[1], shape.a[2] - shape.b[2]));
  const sdd = shape.side.reduce((s2, v, i) => s2 + v * axv[i], 0);
  const lx0 = shape.side.map((v, i) => v - axv[i] * sdd), lxn = Math.hypot(...lx0);
  const lx = lx0.map((v) => v / lxn);
  const ly = [lx[1] * axv[2] - lx[2] * axv[1], lx[2] * axv[0] - lx[0] * axv[2], lx[0] * axv[1] - lx[1] * axv[0]];
  const o = [0, 1, 2].map((i) => shape.b[i] + ly[i] * 5);
  assert.deepEqual(plain(localOfJS(shape, o, 0)), [0, -13, 15]);
  // halfway along the spine, offset along the true lateral axis (side projected perpendicular to the spine)
  const ax0 = [0, 1, 2].map((i) => shape.a[i] - shape.b[i]), al = Math.hypot(...ax0), axh = ax0.map((v) => v / al);
  const sd0 = shape.side.reduce((s, v, i) => s + v * axh[i], 0);
  const latDir = shape.side.map((v, i) => v - axh[i] * sd0), ln0 = Math.hypot(...latDir);
  const mid = [0, 1, 2].map((i) => (shape.b[i] + shape.a[i]) / 2 + (latDir[i] / ln0) * 6);
  assert.deepEqual(plain(localOfJS(shape, mid, 0)), [15, 0, 0]);
  // head frame: q = headInv * (p - head) for a 2D rotation about z
  const c = Math.cos(0.6), s = Math.sin(0.6);
  const p = [shape.head[0] + 3, shape.head[1] + 4, shape.head[2]];
  const expected = [c * 3 - s * 4, s * 3 + c * 4, 0];
  const got = plain(localOfJS(shape, p, 1)).map((v) => Math.round(v * 100) / 100);
  assert.deepEqual(got, expected.map((v) => Math.round(v * 100) / 100));
  // leg frame (part 2 uses bone 2): origin at uA[2]
  const la = localOfJS(shape, [shape.a[8], shape.a[9], shape.a[10]], 2);
  assert.deepEqual(plain(la), [0, 0, 0]);
  // tail frame origin at bone 14
  const lt = localOfJS(shape, [shape.a[56], shape.a[57], shape.a[58]], 6);
  assert.deepEqual(plain(lt), [0, 0, 0]);
});

test('torso skin coordinates stay on the same skin between STAND and SIT and do not wrap to the far side', () => {
  const ctx = vm.createContext({ window: {}, console, Math });
  for (const f of ['src/cat-pose.js', 'src/looks.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', f), 'utf8'), ctx, { filename: f });
  }
  const { localOfJS } = load()._core;
  const P = ctx.window.CatPose, L = ctx.window.CatLooks;
  // Point on the skin at angle lat around the spine and fraction h chest->rump, in each pose's frame.
  const pointAt = (shape, h, lat, sideSign) => {
    const ox = shape.b[0], oy = shape.b[1], oz = shape.b[2];
    const cx = ox + (shape.a[0] - ox) * h, cy = oy + (shape.a[1] - oy) * h, cz = oz + (shape.a[2] - oz) * h;
    const r = 17; // stand radius-ish, only direction matters for lat
    const ax = [shape.a[0] - ox, shape.a[1] - oy, shape.a[2] - oz];
    const an = Math.hypot(...ax);
    const axh = ax.map((v) => v / an);
    const up = shape.up, side = shape.side;
    const upd = up.reduce((s, v, i) => s + v * axh[i], 0);
    const rdir = up.map((v, i) => (v - axh[i] * upd)); // radial "up" perpendicular to the spine axis
    const rn = Math.hypot(...rdir);
    const centre = [cx, cy, cz];
    const sd = side.reduce((s2, v, i) => s2 + v * axh[i], 0);
    const sdir = side.map((v, i) => v - axh[i] * sd);
    const sn = Math.hypot(...sdir);
    return [0, 1, 2].map((i) => centre[i] + (rdir[i] / rn) * r * Math.cos(lat) * sideSign + (sdir[i] / sn) * r * Math.sin(lat) * sideSign);
  };
  for (const id of ['nainiu', 'sanhua']) {
    const build = L.build(id);
    const st = P.solve(P.STAND, 0, build), si = P.solve(P.SIT, 0, build);
    for (const sideSign of [1, -1]) {
      for (const [h, lat] of [[0.3, 0], [0.5, 1.4], [0.6, -1.5], [0.7, 0.6], [0.4, 2.4]]) {
        const ls = localOfJS(st, pointAt(st, h, lat, sideSign), 0);
        const lt = localOfJS(si, pointAt(si, h, lat, sideSign), 0);
        assert.ok(Math.abs(ls[0] - lt[0]) < 0.5 && Math.abs(ls[1] - lt[1]) < 0.5 && Math.abs(ls[2] - lt[2]) < 0.5, `${id} side ${sideSign} h=${h} lat=${lat}: stand ${ls} sit ${lt}`);
      }
    }
    // left and right flanks are far apart in local space (no bleed to the opposite side)
    const lLeft = localOfJS(st, pointAt(st, 0.5, 0, 1), 0), lRight = localOfJS(st, pointAt(st, 0.5, 0, -1), 0);
    assert.ok(Math.hypot(lLeft[0] - lRight[0], lLeft[2] - lRight[2]) > 25, `flanks too close: ${lLeft} vs ${lRight}`);
    const l0 = source.indexOf('  vec3 localOf(');
    const body = source.slice(l0, l0 + 1100);
    assert.ok(body.includes('uB[0].xyz') && body.includes('atan('), 'shader torso local coords use the spine parameterisation');
  }
});

test('paint is applied after markings and before shading, ears and face', () => {
  const at = (needle) => {
    const i = source.indexOf(needle);
    assert.ok(i >= 0, 'missing: ' + needle);
    return i;
  };
  const main = source.slice(source.indexOf('  void main() {', source.indexOf('const MARCH')));
  const uPlain = main.indexOf('if (uPlain > .5) col = uFur;');
  const paint = main.indexOf('col = paintOn(p, pid, col);');
  const shade = main.indexOf('if (uShade > 0.) col *=');
  const inner = main.indexOf('uInner.a > 0. && pid == 1.');
  const face = main.indexOf('col = face(q, col);');
  assert.ok(uPlain > 0 && uPlain < paint, 'plain fur replaces markings underneath strokes');
  assert.ok(paint < shade && shade < inner && inner < face, 'expression decals are drawn on top of paint');
});

test('pick pass marches the same geometry and MARCH alone declares the outputs', () => {
  const geo = source.slice(source.indexOf('const GEO ='), source.indexOf('const MARCH'));
  assert.ok(!/outColor|outGeo/.test(geo), 'GEO must not declare fragment outputs');
  const pickStart = source.indexOf('const PICK = GEO + `');
  const pick = source.slice(pickStart, source.indexOf('`;', pickStart));
  assert.ok(pick.includes('march(uRay, p, gap)'), 'pick marches with the shared march()');
  assert.ok(pick.includes('part(p)') && pick.includes('localOf(p, id)'), 'pick returns local coords of part()');
  assert.ok(!pick.includes('paintOn'), 'pick is geometry-only');
  // pick uniforms cover everything map() and its helpers read
  const m0 = geo.indexOf('float map(vec3 p)');
  const mapSrc = geo.slice(m0, geo.indexOf('// Which part a surface point belongs to'));
  const needed = new Set((mapSrc.match(/u[A-Z][A-Za-z]*/g) || []).filter((n) => !['uMood', 'uLight'].includes(n)));
  const g0 = source.indexOf('function geomUniforms');
  const gSrc = source.slice(g0, source.indexOf('let lastDraw'));
  for (const n of needed) assert.ok(gSrc.includes("'" + n + "'"), 'geomUniforms missing ' + n);
});

test('standard coat comes first in the cow/calico branch and is seed-free', () => {
  const branch = source.indexOf('if (uCoat == 21 || uCoat == 22)');
  const std = source.indexOf('if (uStandard > .5) return standardCoat(p, q, id, uCoat == 21);');
  assert.ok(std > branch, 'standard check inside the 21/22 branch');
  assert.ok(std < source.indexOf('hashSeed(', branch), 'standard check before any seed is used');
  const s0 = source.indexOf('vec3 standardCoat(');
  const fn = source.slice(s0, source.indexOf('// Paint on top of the coat colour at p.', s0));
  assert.ok(!fn.includes('uSeed') && !fn.includes('hashSeed'), 'standard coat must not use seeds');
  assert.ok(fn.includes('eyeClearMask'), 'crown patch stays clear of the eyes');
});
