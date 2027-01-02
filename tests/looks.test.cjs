'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const TEN = ['mo', 'nuo', 'bai', 'nainiu', 'sanhua', 'lihua', 'lan', 'buou', 'xianluo', 'jubai'];
const DOGS = ['ha', 'sa', 'golden', 'dachshund', 'beagle'];
const BREEDS = TEN.concat(DOGS);
const SLOTS = ['custom-me', 'custom-mate', 'custom-peer', 'custom-preview', 'custom-paint'];
const KEYS = ['base', 'fur', 'accent', 'eye', 'body', 'pupil', 'fluff'];
const SEED_KEYS = ['base', 'fur', 'accent', 'eye', 'body', 'pupil', 'fluff', 'seed'];
const SEEDED_BASES = ['nainiu', 'sanhua'];
const HEX_RE = /^#[0-9a-f]{6}$/;

function loadLooks() {
  const win = {};
  const ctx = vm.createContext({ window: win, console, Math });
  for (const f of ['src/cat-pose.js', 'src/looks.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  }
  return { L: win.CatLooks, P: win.CatPose };
}

function plain(v) { return JSON.parse(JSON.stringify(v)); }
function assertPlain(v) {
  const proto = Object.getPrototypeOf(v);
  assert.ok(proto !== null && Object.getPrototypeOf(proto) === null, 'plain Object.prototype object');
}

test('LIST holds 10 cat presets + 5 dog presets with unique designs and keeps mo/nuo compatible', () => {
  const { L } = loadLooks();
  assert.equal(Array.isArray(L.LIST), true);
  assert.deepEqual(plain(L.LIST.map((q) => q.id)), BREEDS);
  assert.deepEqual(plain(L.LIST.map((q) => q.name)), ['黑猫', '大橘', '白猫', '奶牛', '三花', '狸花', '蓝猫', '布偶', '暹罗', '橘白', '哈士奇', '萨摩耶', '金毛', '腊肠犬', '比格犬']);
  assert.equal(new Set(L.LIST.map((q) => q.name)).size, 15);
  for (const q of L.LIST) {
    const dog = DOGS.includes(q.id);
    assert.equal(q.kind, dog ? 'dog' : 'cat');
    assert.equal(L.dog(q.id), dog);
    assert.equal(L.has(q.id), true);
    assert.equal(L.of(q.id), q);
    assert.equal(L.build(q.id), q.build);
    assert.equal(L.coat(q.id), q.coat);
    assert.match(q.dot, HEX_RE);
    assert.match(q.coat.fur, HEX_RE);
    assert.match(q.coat.eye, HEX_RE);
    assert.match(q.coat.rim, HEX_RE);
    assert.equal(L.dog(), false);
    if (dog) {
      assert.ok([7, 12, 30, 31, 32].includes(q.coat.kind), 'dogs use local coat 7/12/30/31/32 shader branches');
      assert.ok(q.build.snout && q.build.snout[2] > 5);
      assert.equal(q.coat.pale, q.id === 'golden' ? '#f7e3b5' : q.params.accent, 'preset pale wins, otherwise accent drives pale markings');
      assert.equal(q.coat.stripe, undefined, 'dog fur colour not clobbered by nuo stripe');
    }
  }
  // All 15 presets use distinct coat algorithms (0, 1, 7, 12, 20..27, 30..32).
  assert.equal(new Set(L.LIST.map((q) => q.coat.kind || 0)).size, 15);

  // mo / nuo defaults keep original fur/eye/rim/stripe palette and ring sizes, and use the shared hollow circle-eye look.
  assert.equal(L.coat('mo').kind, 0);
  assert.equal(L.coat('mo').fur, '#060607');
  assert.equal(L.coat('mo').eye, '#f0b63a');
  assert.equal(L.coat('mo').tabby, 0);
  assert.equal(L.coat('nuo').kind, 1);
  assert.equal(L.coat('nuo').fur, '#f2963a');
  assert.equal(L.coat('nuo').stripe, '#d5741f');
  assert.deepEqual(plain(L.coat('nuo').look), [0, 0.95, 1.06]);
  assert.equal(L.build('mo').pel, 1);
  assert.equal(L.build('nuo').pel, 1.62);
  assert.equal(L.build('nuo').belly[2], 24);

  assert.equal(L.has('custom-unknown'), false);
  assert.equal(L.has('dog'), false);
  assert.deepEqual(plain(L.SLOTS), SLOTS);
  for (const slot of SLOTS) assert.equal(L.has(slot), true, slot);
});

test('normalize returns a plain 7-key object with preset defaults, colour, unit and legacy xian alias rules', () => {
  const { L } = loadLooks();
  for (const id of BREEDS) {
    const n = L.normalize(id);
    assert.deepEqual(Object.keys(n), KEYS);
    assertPlain(n);
    assert.deepEqual(plain(n), JSON.parse(JSON.stringify(n)));
    assert.equal(n.base, id);
    assert.match(n.fur, HEX_RE);
    assert.match(n.accent, HEX_RE);
    assert.match(n.eye, HEX_RE);
    for (const k of ['body', 'pupil', 'fluff']) {
      assert.ok(typeof n[k] === 'number' && n[k] >= 0 && n[k] <= 1, `${id}.${k}`);
    }
    // Fixed standard coat by default: no seed, no paint for any breed.
    assert.equal(Object.hasOwn(n, 'seed'), false, `${id} has no seed by default`);
    assert.equal(Object.hasOwn(n, 'paint'), false, `${id} has no paint by default`);
  }

  const n = L.normalize({ base: 'bai', fur: '#A1B2C3', accent: '#ABC', eye: 'red', body: 4, pupil: -2, fluff: 0.3, presetName: 'private', stripes: 0, seed: 999 });
  assert.deepEqual(plain(n), { base: 'bai', fur: '#a1b2c3', accent: '#aabbcc', eye: L.normalize('bai').eye, body: 1, pupil: 0, fluff: 0.3 });
  assert.equal(Object.prototype.hasOwnProperty.call(n, 'seed'), false, 'non patch breeds never carry seed');

  // Missing fields use breed defaults; partial updates on one breed never inherit another breed's fur.
  assert.deepEqual(plain(L.normalize({ base: 'lihua' })), plain(L.normalize('lihua')));
  assert.equal(L.normalize({ base: 'lan', fur: '#101112' }).fur, '#101112');
  assert.equal(L.normalize({ base: 'lan', fur: '#101112' }).accent, L.normalize('lan').accent);

  // Custom slots are never a preset base; non-finite / garbage values fall back to defaults.
  for (const raw of ['custom-me', 'custom-paint', { base: 'custom-me' }, { base: 'unknown' }, null, 42, undefined, 'not-a-cat']) {
    assert.equal(L.normalize(raw).base, 'mo');
  }
  assert.equal(L.has('xian'), true, 'legacy xian alias resolves to xianluo');
  assert.equal(L.normalize('xian').base, 'xianluo');
  assert.equal(L.normalize({ base: 'xian', fur: '#123456' }).base, 'xianluo');
  assert.equal(L.normalize({ base: 'xian', fur: '#123456' }).fur, '#123456');
  assert.equal(L.of('xian'), L.of('xianluo'));
  assert.deepEqual(plain(L.params('xian')), plain(L.params('xianluo')));
  assert.equal(L.LIST.some((q) => q.id === 'xian'), false, 'xian alias is never duplicated in LIST');
  const bad = L.normalize({ base: 'nuo', body: NaN, pupil: Infinity, fluff: null });
  assert.deepEqual(plain(bad), plain(L.normalize('nuo')));
});

test('nainiu/sanhua default to the fixed standard coat; only an explicit legacy integer seed keeps the old pattern', () => {
  const { L } = loadLooks();
  for (const base of SEEDED_BASES) {
    const n = L.normalize(base);
    assert.deepEqual(Object.keys(n), KEYS);
    assert.equal(Object.hasOwn(n, 'seed'), false);
    assert.equal(L.coat(base).standard, true, `${base} defaults to the standard coat`);
    assert.equal(Object.hasOwn(L.coat(base), 'seed'), false, `${base} coat has no seed key`);
    assert.equal(Object.hasOwn(L.coat(base), 'paint'), false);

    // Explicit integer seeds 0..65535 are legacy and preserved exactly.
    for (const seed of [0, 1, 42, 65535]) {
      const s = L.normalize({ base, seed });
      assert.deepEqual(Object.keys(s), SEED_KEYS);
      assert.equal(s.seed, seed);
      L.install('custom-peer', { base, seed });
      assert.equal(Object.hasOwn(L.coat('custom-peer'), 'standard'), false, 'legacy seed coat is never standard');
      assert.equal(L.coat('custom-peer').seed, seed);
    }

    // Anything else means the new fixed standard coat, never a random or coerced seed.
    for (const rawSeed of [null, true, false, '', -1, 65536, 1.5, NaN, Infinity, '42', [], {}]) {
      const s = L.normalize({ base, seed: rawSeed });
      assert.deepEqual(Object.keys(s), KEYS, `bad seed ${String(rawSeed)}`);
      L.install('custom-peer', { base, seed: rawSeed });
      assert.equal(L.coat('custom-peer').standard, true, `bad seed ${String(rawSeed)} -> standard`);
      assert.equal(Object.hasOwn(L.coat('custom-peer'), 'seed'), false);
    }

    // Switching breed on the same slot drops the legacy seed entirely.
    L.install('custom-peer', { base, seed: 777 });
    assert.equal(L.coat('custom-peer').seed, 777);
    const dropped = L.install('custom-peer', { base: 'bai' });
    assert.deepEqual(Object.keys(dropped), KEYS);
    assert.equal(Object.hasOwn(L.coat('custom-peer'), 'seed'), false);
    assert.equal(Object.hasOwn(L.coat('custom-peer'), 'standard'), false, 'other breeds never carry standard');
  }

  // The other 10 breeds (8 cats + 2 dogs) never grow seed/standard keys.
  for (const id of BREEDS) {
    if (SEEDED_BASES.includes(id)) continue;
    const n = L.normalize({ base: id, seed: 42 });
    assert.deepEqual(Object.keys(n), KEYS);
    assert.equal(Object.hasOwn(L.coat(id), 'seed'), false);
    assert.equal(Object.hasOwn(L.coat(id), 'standard'), false);
    L.install('custom-paint', { base: id, seed: 42 });
    assert.equal(Object.hasOwn(L.coat('custom-paint'), 'standard'), false, `${id} slot never standard`);
  }
});

test('all 15 coats use hollow circle eyes with ring size controlled by pupil and defaulting to the two original sizes', () => {
  const { L } = loadLooks();
  for (const id of BREEDS) {
    const c = L.coat(id);
    assert.equal(c.look[0], 0, `${id} uses hollow ring eye branch`);
    assert.ok(Math.abs(c.pupil - 0.5) < 1e-9, `${id} default pupil is 0.5`);
    assert.ok(c.look[2] === 1 || c.look[2] === 1.06, `${id} default circle size is one of the original two`);
  }
  // Ring radius scale = uEyeKind.z * mix(0.5, 1.5, pupil); pupil 0.5 gives base radius 1.0x.
  for (const base of BREEDS) {
    const small = L.coat(L.normalize({ base, pupil: 0 }));
    const mid = L.coat(L.normalize({ base, pupil: 0.5 }));
    const large = L.coat(L.normalize({ base, pupil: 1 }));
    assert.equal(mid.pupil, 0.5);
    assert.ok(small.pupil < mid.pupil && mid.pupil < large.pupil, `${base} pupil scales ring size monotonically`);
    assert.equal(L.coat({ ...L.normalize(base), eye: '#123456' }).eye, '#123456', `${base} ring colour is adjustable`);
  }
  // Preset and custom paths produce equivalent coats for the same normalised parameters.
  for (const base of BREEDS) {
    L.install('custom-me', base);
    const presetCoat = plain(L.coat(base));
    const customCoat = plain(L.coat('custom-me'));
    assert.deepEqual(customCoat, presetCoat, `${base} custom-me default coat matches preset coat`);
  }
});

test('preset builds produce finite CatPose skeletons and body slider changes body shape', () => {
  const { L, P } = loadLooks();
  for (const q of L.LIST) {
    const s = P.solve({ ...P.SIT, headYaw: 0.22, headRoll: -0.05 }, -0.5, q.build);
    assert.equal(s.a.length, 23 * 4);
    assert.equal(s.b.length, 23 * 4);
    for (const v of s.a) assert.ok(Number.isFinite(v));
    for (const v of s.b) assert.ok(Number.isFinite(v));
    assert.ok(s.head.every(Number.isFinite));
    assert.ok(s.skull.every((v) => Number.isFinite(v) && v > 0));
  }
  // Breed-specific silhouettes differ even at similar body values (blue cat rounder skull than siamese).
  assert.ok(L.build('lan').skull[0] > L.build('xianluo').skull[0] + 2);
  assert.ok(L.build('buou').plume > 2);
});

test('install on the 5 custom slots updates look/coat/build/dot in place and returns strict normalized data', () => {
  const { L, P } = loadLooks();
  for (const slot of SLOTS) {
    const ret = L.install(slot, { base: 'sanhua', fur: '#112233', accent: '#445566', eye: '#77aa88', body: 0.8, pupil: 0.9, fluff: 0.75, presetName: 'secret' });
    assert.deepEqual(Object.keys(ret), KEYS);
    assertPlain(ret);
    assert.deepEqual(plain(ret), {
      base: 'sanhua', fur: '#112233', accent: '#445566', eye: '#77aa88', body: 0.8, pupil: 0.9, fluff: 0.75,
    });

    assert.equal(L.has(slot), true);
    assert.equal(L.LIST.length, 15, 'custom slots never enter LIST');
    assert.equal(L.LIST.includes(L.of(slot)), false);

    const entry = L.of(slot);
    assert.equal(entry.id, slot);
    assert.equal(entry.dot, '#112233', 'dot matches fur');
    assert.equal(entry.coat.fur, '#112233');
    assert.equal(entry.coat.accent, '#445566');
    assert.equal(entry.coat.eye, '#77aa88');
    assert.equal(entry.coat.pupil, 0.9);
    assert.equal(entry.coat.fluff, 0.75);
    assert.equal(entry.coat.kind, 22);
    assert.equal(entry.coat.look[0], 0, 'custom look uses the shared hollow circle-eye branch');
    assert.equal(entry.coat.standard, true, 'sanhua default is the fixed standard coat');
    assert.equal(Object.hasOwn(entry.coat, 'seed'), false);
    assert.equal(L.coat(slot), entry.coat);
    assert.equal(L.build(slot), entry.build);
    // body 0.8 must be much rounder than slim (body 0) and not fat preset 1.
    assert.ok(entry.build.pel > 1.4 && entry.build.pel < 1.62, `build.pel=${entry.build.pel}`);
    assert.ok(Math.abs(entry.build.pel - (1 + (1.62 - 1) * 0.8)) < 1e-9);

    const s = P.solve({ ...P.SIT }, 0, L.build(slot));
    assert.ok(s.a.every(Number.isFinite));

    // Same slot installed again: object identity and cached references stay live, values update immediately.
    const coatRef = L.coat(slot), buildRef = L.build(slot), entryRef = L.of(slot);
    const ret2 = L.install(slot, { base: 'lan', body: 0.1, fluff: 0.05 });
    assert.equal(L.of(slot), entryRef);
    assert.equal(L.coat(slot), coatRef);
    assert.equal(L.build(slot), buildRef);
    assert.deepEqual(plain(ret2), { base: 'lan', fur: L.normalize('lan').fur, accent: L.normalize('lan').accent, eye: L.normalize('lan').eye, body: 0.1, pupil: L.normalize('lan').pupil, fluff: 0.05 });
    assert.equal(coatRef.fur, ret2.fur);
    assert.equal(coatRef.kind, 24);
    assert.equal(coatRef.fluff, 0.05);
    assert.equal(entryRef.dot, ret2.fur);
    assert.ok(Math.abs(buildRef.pel - (1 + 0.62 * 0.1)) < 1e-9);

    // Partial install on the slot preserves its current base's defaults / prior values sensibly.
    const partial = L.install(slot, { fur: '#ffee00' });
    assert.equal(partial.base, 'lan');
    assert.equal(partial.fur, '#ffee00');
    assert.equal(partial.fluff, L.normalize('lan').fluff);
  }

  // Slots stay independent of each other.
  L.install('custom-me', { base: 'bai', fur: '#aaaaaa' });
  L.install('custom-mate', { base: 'bai', fur: '#bbbbbb' });
  assert.equal(L.coat('custom-me').fur, '#aaaaaa');
  assert.equal(L.coat('custom-mate').fur, '#bbbbbb');

  assert.throws(() => L.install('mo', {}), { name: 'TypeError' });
  assert.throws(() => L.install('bai', {}), { name: 'TypeError' });
  assert.throws(() => L.install('', {}), { name: 'TypeError' });
});

test('paint overlay: strict whole-overlay validation, 2-decimal quantisation, lowercase colours, deep copy', () => {
  const { L } = loadLooks();
  assert.equal(typeof L.normalizePaint, 'function');
  assert.deepEqual(plain(L.PAINT_LIMITS), { maxMarks: null, maxPart: 6, coordLimit: 256, radiusMin: 1, radiusMax: 32 });

  const valid = { plain: false, marks: [[2, 1.234, -5, 0.005, 3.456, '#AABBCC']] };
  const out = L.normalizePaint(valid);
  assertPlain(out);
  assert.deepEqual(plain(out), { plain: false, marks: [[2, 1.23, -5, 0.01, 3.46, '#aabbcc']] });
  // plain defaults to false; 'erase' is kept verbatim.
  assert.deepEqual(plain(L.normalizePaint({ marks: [[0, 0, 0, 0, 1, 'erase']] })), { plain: false, marks: [[0, 0, 0, 0, 1, 'erase']] });
  // Empty marks only survive as an explicit plain coat.
  assert.equal(L.normalizePaint({ marks: [] }), null);
  assert.equal(L.normalizePaint({ plain: false, marks: [] }), null);
  assert.deepEqual(plain(L.normalizePaint({ plain: true, marks: [] })), { plain: true, marks: [] });
  // Boundaries accepted, quantised values kept inside the range.
  assert.equal(L.normalizePaint({ plain: true, marks: [[6, 256, -256, 256, 32, '#FFFFFF']] }).marks[0][5], '#ffffff');
  assert.deepEqual(plain(L.normalizePaint({ plain: true, marks: [[6, 256, -256, 256, 32, '#FFFFFF']] }).marks[0]), [6, 256, -256, 256, 32, '#ffffff']);
  assert.equal(L.normalizePaint({ plain: true, marks: [[0, 0, 0, 0, 1, '#010203']] }).marks.length, 1);
  // Local overlays have no point-count ceiling (257 / 5000 both survive whole).
  const many = Array.from({ length: 256 }, (_, i) => [i % 7, 0, 0, 0, 1, '#010203']);
  assert.equal(L.normalizePaint({ plain: false, marks: many }).marks.length, 256);
  const more = Array.from({ length: 257 }, (_, i) => [i % 7, 0, 0, 0, 1, '#010203']);
  assert.equal(L.normalizePaint({ plain: false, marks: more }).marks.length, 257);
  const huge = Array.from({ length: 5000 }, (_, i) => [i % 7, (i % 500) - 250, -256, 256, 32, '#AABBCC']);
  const hugeOut = L.normalizePaint({ plain: false, marks: huge });
  assert.equal(hugeOut.marks.length, 5000);
  assert.deepEqual(plain(hugeOut.marks[4999]), [4999 % 7, 249, -256, 256, 32, '#aabbcc']);
  // Strict whole-overlay validation still rejects the whole 5000-point overlay on one bad mark.
  const badHuge = huge.slice();
  badHuge[4999] = [0, 257, 0, 0, 1, '#010203'];
  assert.equal(L.normalizePaint({ plain: false, marks: badHuge }), null);
  const badHugeColor = huge.slice();
  badHugeColor[2500] = [0, 0, 0, 0, 1, 'ERASE'];
  assert.equal(L.normalizePaint({ plain: false, marks: badHugeColor }), null);

  const bad = [
    null, undefined, [], 'x', 5, true,
    { marks: [[0, 0, 0, 0, 1, '#010203']], flat: 1 },
    { plain: 'no', marks: [] },
    { plain: 1, marks: [] },
    { plain: true, marks: {} },
    { plain: true, marks: [[0, 0, 0, 0, 1]] },
    { plain: true, marks: [[0, 0, 0, 0, 1, '#010203', 0]] },
    { plain: true, marks: [[0, 0, 0, 0, 1]] },
    { plain: true, marks: [{ 0: 0 }] },
    { plain: true, marks: [[7, 0, 0, 0, 1, '#010203']] },
    { plain: true, marks: [[-1, 0, 0, 0, 1, '#010203']] },
    { plain: true, marks: [[1.5, 0, 0, 0, 1, '#010203']] },
    { plain: true, marks: [['1', 0, 0, 0, 1, '#010203']] },
    { plain: true, marks: [[0, 300, 0, 0, 1, '#010203']] },
    { plain: true, marks: [[0, 0, -300, 0, 1, '#010203']] },
    { plain: true, marks: [[0, 0, 0, NaN, 1, '#010203']] },
    { plain: true, marks: [[0, 0, 0, 0, 0.99, '#010203']] },
    { plain: true, marks: [[0, 0, 0, 0, 33, '#010203']] },
    { plain: true, marks: [[0, 0, 0, 0, '1', '#010203']] },
    { plain: true, marks: [[0, 0, 0, 0, 1, 'red']] },
    { plain: true, marks: [[0, 0, 0, 0, 1, '#abc']] },
    { plain: true, marks: [[0, 0, 0, 0, 1, '#1234567']] },
    { plain: true, marks: [[0, 0, 0, 0, 1, 'ERASE']] },
    { plain: true, marks: [[0, 0, 0, 0, 1, 7]] },
    { plain: true, marks: [[0, 0, 0, 0, 1, null]] },
  ];
  for (const b of bad) assert.equal(L.normalizePaint(b), null, JSON.stringify(b));

  // Deep copy: mutating the source never touches the stored overlay.
  const src = { plain: false, marks: [[0, 1, 2, 3, 4, '#010203']] };
  const copy = L.normalizePaint(src);
  src.marks[0][1] = 99;
  src.marks.push([0, 0, 0, 0, 1, '#010203']);
  assert.equal(copy.marks.length, 1);
  assert.equal(copy.marks[0][1], 1);
});

test('custom-paint slot plus paint on any breed flows through normalize/coat/params with deep copies', () => {
  const { L } = loadLooks();
  const paint = { plain: false, marks: [[3, 12, -4, 8, 5, '#AABBCC']] };
  const ret = L.install('custom-paint', { base: 'bai', fur: '#112233', paint });
  assert.deepEqual(Object.keys(ret), KEYS.concat(['paint']));
  assert.deepEqual(plain(ret.paint), { plain: false, marks: [[3, 12, -4, 8, 5, '#aabbcc']] });

  const coatRef = L.coat('custom-paint');
  assert.equal(coatRef.paint.marks[0][5], '#aabbcc');
  assert.equal(L.of('custom-paint').params.paint.marks[0][0], 3);
  assert.deepEqual(plain(L.normalize({ base: 'nainiu', paint }).paint), plain(ret.paint), 'paint is breed independent');

  // params() hands out independent deep copies.
  const p1 = L.params('custom-paint');
  p1.paint.marks[0][0] = 6;
  assert.equal(L.params('custom-paint').paint.marks[0][0], 3);

  // No preset starts with paint, and the four untouched slots stay paint-free.
  for (const id of BREEDS) assert.equal(Object.hasOwn(L.coat(id), 'paint'), false);
  for (const slot of SLOTS) {
    if (slot === 'custom-paint') continue;
    assert.equal(Object.hasOwn(L.coat(slot), 'paint'), false, slot);
  }

  // An invalid overlay is dropped in full, the rest of the look still applies, and stale paint is cleared.
  const noPaint = L.install('custom-paint', { base: 'bai', fur: '#445566', paint: { plain: true, marks: [[9, 0, 0, 0, 1, '#ffffff']] } });
  assert.equal(Object.hasOwn(noPaint, 'paint'), false);
  assert.equal(L.coat('custom-paint'), coatRef, 'coat identity stays live');
  assert.equal(coatRef.fur, '#445566');
  assert.equal(Object.hasOwn(coatRef, 'paint'), false, 'stale paint cleared on reinstall without paint');
});

test('renderer coat contract: accent/pupil/fluff/stripes fields are numeric or hex and stable for original coats', () => {
  const { L } = loadLooks();
  for (const q of L.LIST) {
    const c = L.coat(q.id);
    assert.equal(typeof c.kind, 'number');
    assert.equal(typeof c.accent, 'string');
    assert.equal(typeof c.pupil, 'number');
    assert.equal(typeof c.fluff, 'number');
    assert.equal(typeof c.stripes, 'number');
    // standard is only ever present on the two former patch breeds.
    assert.equal('standard' in c, SEEDED_BASES.includes(q.id), q.id);
    if ('standard' in c) assert.equal(c.standard, true);
  }
  L.install('custom-preview', { base: 'mo', fur: '#223344', accent: '#556677', pupil: 0.2, fluff: 0.6, stripes: 1.8 });
  const cm = L.coat('custom-preview');
  assert.equal(cm.kind, 0);
  assert.equal(cm.tabby, 0);
  assert.equal(cm.fur, '#223344');
  assert.equal(cm.accent, '#556677');
  assert.equal(cm.pupil, 0.2);
  assert.equal(cm.fluff, 0.6);
  assert.equal(cm.stripes, 1.8);
  // coat() also accepts an appearance object or entry object directly.
  assert.equal(L.coat(L.normalize('bai')).fur, L.normalize('bai').fur);
  assert.equal(L.coat(L.of('nuo')).kind, 1);
});

test('custom slots switch between dog and cat builds/coats and accept hand-paint parts 0..6', () => {
  const { L } = loadLooks();
  const marks = Array.from({ length: 7 }, (_, part) => [part, part - 3, part * 1.5, 0, 5, '#12ab34']);
  const n = L.install('custom-me', { base: 'ha', fur: '#445566', accent: '#eeeeee', paint: { plain: false, marks } });
  assert.equal(n.base, 'ha');
  assert.equal(L.of('custom-me').kind, 'dog');
  assert.equal(L.dog('custom-me'), true);
  assert.equal(L.coat('custom-me').kind, 7);
  assert.deepEqual(plain(L.coat('custom-me').paint.marks), marks);
  assert.ok(L.build('custom-me').snout);
  L.install('custom-me', 'xian');
  assert.equal(L.params('custom-me').base, 'xianluo');
  assert.equal(L.of('custom-me').kind, 'cat');
  assert.equal(L.dog('custom-me'), false);
  assert.equal(L.coat('custom-me').kind, 26);
});

test('dog proportions stay breed-specific across slider extremes and every appearance slot', () => {
  const { L, P } = loadLooks();
  for (const body of [0, 0.5, 1]) {
    const builds = {};
    for (const base of ['ha', 'sa', 'golden', 'dachshund', 'beagle', 'mo']) {
      for (const slot of SLOTS) {
        L.install(slot, { base, body });
        const b = L.build(slot);
        if (builds[base]) assert.deepEqual(plain(b), builds[base]);
        builds[base] = plain(b);
        if (base === 'mo') {
          for (const key of ['tailAdd', 'snout', 'earFlat', 'shank', 'stance']) assert.equal(b[key], undefined);
          continue;
        }
        assert.equal(L.coat(slot).whiskers, undefined);
        assert.ok(b.earFlat[0] > 0 && b.snout[1] > b.skull[2] - 1);
        if (base === 'ha' || base === 'sa') {
          assert.ok(b.earLen < 0.8);
        } else {
          // New dogs use the hanging-leaf ear path: rounded root/tip shape, forward/back
          // flop and an explicit downward hang vector from the positive-y skull roots.
          assert.ok(b.earShape[0] >= b.earShape[1] && b.earShape[1] > 6);
          assert.ok(b.earHang[1] < -12 && b.ear[1] > 0 && b.earFlat[2] >= 2.7);
          assert.equal(b.earLen, undefined);
        }
        for (const pose of [P.STAND, P.SIT, P.LIE]) for (const yaw of [0, Math.PI/4, Math.PI/2, Math.PI]) {
          const s = P.solve(pose, yaw, b);
          assert.ok([...s.a, ...s.b, ...s.earL, ...s.earR, ...s.mouthAt].every(Number.isFinite));
        }
      }
    }
    const { ha, sa, golden, dachshund, beagle, mo } = builds;
    assert.ok(ha.long > sa.long && ha.snout[1] > sa.snout[1]);
    assert.ok(sa.neck > ha.neck && sa.neck > mo.neck && sa.paw > ha.paw);
    assert.ok(sa.tailAdd[1] > ha.tailAdd[1] && sa.earLen < ha.earLen);
    // Golden: feathered plume and breed-sized legs, broad smile, with a broad cream muzzle.
    assert.ok(golden.plume > ha.plume && golden.paw > ha.paw);
    assert.ok(L.coat('golden').smile > L.coat('ha').smile);
    assert.ok(golden.long > 0 && golden.long < ha.long && golden.long < dachshund.long);
    // Dachshund: visibly long low trunk and short legs, long rounded hanging ears.
    assert.ok(dachshund.long >= 8.2 && dachshund.low > golden.low && dachshund.low > beagle.low);
    assert.ok(dachshund.leg < ha.leg * 0.75 && dachshund.paw < ha.paw && dachshund.plume < 1);
    const dHead = P.solve(P.STAND, 0, L.build('ha')).head[1];
    const dLow = P.solve(P.STAND, 0, L.build('dachshund')).head[1];
    assert.ok(dLow < dHead - 8, 'dachshund stands lower at the head than a husky');
    // Beagle: compact, medium-short legs and rounded ears hanging to cheek level.
    assert.ok(beagle.long > sa.long && beagle.leg < ha.leg && beagle.leg > dachshund.leg);
    const dachY = dachshund.earHang[1];
    assert.ok(beagle.earHang[1] < dachY && dachY < golden.earHang[1]);
    for (const b of [golden, dachshund, beagle]) {
      const [x,y,z] = b.ear.map((v,i) => v + 0.6 * b.earHang[i]);
      const cheek = b.skull[2] * Math.sqrt(Math.max(0, 1 - (x/b.skull[0])**2 - (y/b.skull[1])**2));
      assert.ok(z + b.earFlat[0] * b.earShape[1] > cheek, 'ear surface clears the cheek');
      // Side view: the ear face needs to protrude beyond the skull along the local X axis.
      for (const side of [-1, 1]) for (const earPitch of [-1.2, 0, 1.2]) {
        const pose = P.solve({ ...P.STAND, earPitch, earSplay: -0.36 }, side * Math.PI / 2, b);
        const tip = side > 0 ? pose.earL : pose.earR;
        for (const t of [0.4, 0.6, 0.8, 1]) {
          const [sx, sy, sz] = b.ear.map((v, i) => v * (1-t) + tip[i] * (i === 0 ? side : 1) * t);
          const skullX = b.skull[0] * Math.sqrt(Math.max(0, 1 - (sy/b.skull[1])**2 - (sz/b.skull[2])**2));
          const thickness = b.earFlat[0] * (b.earShape[0] * (1-t) + b.earShape[1] * t);
          assert.ok(sx + thickness > skullX, 'near ear remains visible in side profile');
        }
      }
    }
    // Hanging ears must clear the skull ellipsoid so the rounded tip is visibly outside the
    // face silhouette in front view instead of being swallowed by the cheek blend.
    for (const [id, b] of [['golden', golden], ['dachshund', dachshund], ['beagle', beagle]]) {
      const k = b.skull;
      const s = P.solve(P.STAND, 0, L.build(id));
      const tip = s.earL;
      const outside = (tip[0] / k[0]) ** 2 + (tip[1] / k[1]) ** 2 + (tip[2] / k[2]) ** 2;
      const [lo, hi] = { golden: [-7, -3], dachshund: [-11, -7], beagle: [-16, -13] }[id];
      assert.ok(tip[0] > 18.5 && tip[1] >= lo && tip[1] <= hi && outside > 1.1, id + ' ear tip should clear the cheek at its breed-specific height');
      // Explicit ear weights match the motion/flop tuning and enable the sling paint links.
      assert.equal(b.earWeight, { golden: 0.55, dachshund: 0.73, beagle: 0.91 }[id]);
      for (const side of ['L', 'R']) {
        assert.equal(s.earPaint[side].length, 3, id + ' earPaint.' + side);
        const link = s.earPaint[side];
        assert.ok(Array.isArray(link[0]) && Array.isArray(link[1]), id + ' earPaint.' + side + ' out/tip');
        assert.ok([...link[0], ...link[1], link[2]].every(Number.isFinite) && link[2] === b.earWeight,
          id + ' earPaint.' + side + ' finite/weight');
      }
      const moving = P.solve({ ...P.STAND, earPitch: 0.18, earSplay: 0.2, earLaPitch: 0.22, earLaSplay: 0.18,
        earRaPitch: -0.18, earRaSplay: -0.12 }, 0, L.build(id));
      for (const side of ['L', 'R']) {
        const link = moving.earPaint[side];
        assert.ok([...link[0], ...link[1], link[2]].every(Number.isFinite));
      }
      assert.notDeepEqual(moving.earL, s.earL);
      assert.notDeepEqual(moving.earPaint.R, s.earPaint.R);
    }
    // The dachshund trunk is visibly about 1.4× the golden retriever's in projective length.
    const trunk = (id) => {
      const a = P.solve(P.STAND, 0, L.build(id)).a;
      return Math.hypot(a[4] - a[0], a[5] - a[1], a[6] - a[2]);
    };
    const ratio = trunk('dachshund') / trunk('golden');
    assert.ok(ratio > 1.34 && ratio < 1.5, 'dachshund/golden trunk length ratio ~1.4, got ' + ratio);
  }
});

test('new dogs map to local coat branches 30/31/32 with distinct golden, chocolate and tricolour fields', () => {
  const { L } = loadLooks();
  const golden = L.coat('golden'), dachshund = L.coat('dachshund'), beagle = L.coat('beagle');
  assert.deepEqual(plain([golden.kind, dachshund.kind, beagle.kind]), [30, 31, 32]);
  // Golden: warm gold, deep-gold ears/plume through accent, cream muzzle/chest/feet via preset pale.
  assert.equal(golden.fur, '#d6a04e');
  assert.equal(golden.accent, '#9a6325');
  assert.equal(golden.pale, '#f7e3b5');
  assert.notEqual(golden.pale, golden.accent);
  // Dachshund: chocolate base, caramel brow/foot accent; pale falls back to accent.
  assert.equal(dachshund.fur, '#6b432b');
  assert.equal(dachshund.accent, '#cf9553');
  assert.equal(dachshund.pale, dachshund.accent);
  assert.match(dachshund.third, HEX_RE);
  // Beagle: white base, warm tan accent, explicit near-black saddle; shader tints the white tip.
  assert.equal(beagle.fur, '#f8f3e8');
  assert.equal(beagle.accent, '#9a5b2c');
  assert.equal(beagle.third, '#2f2926');
  assert.equal(beagle.pale, beagle.accent);
  // Reinstalling a custom slot with each new base preserves sliders and dog build/coat.
  for (const [base, kind] of [['golden', 30], ['dachshund', 31], ['beagle', 32]]) {
    L.install('custom-me', { base, fur: '#112233', accent: '#445566', body: 0.7, fluff: 0.9 });
    assert.equal(L.of('custom-me').kind, 'dog');
    assert.equal(L.dog('custom-me'), true);
    assert.equal(L.build('custom-me').earHang[1] < -12, true);
    assert.equal(L.coat('custom-me').kind, kind);
    assert.equal(L.coat('custom-me').fur, '#112233');
    assert.equal(L.coat('custom-me').whiskers, undefined);
  }
});

test('Sound synthesises procedural bark and whine takes without fetching dog audio files', async () => {
  const fetched = [];
  const sandbox = {
    window: {},
    console: { error() {} },
    Math,
    fetch: async (url) => { fetched.push(url); return { ok: false, status: 404 }; },
    OfflineAudioContext: class { async decodeAudioData() { throw new Error('no ogg in test'); } },
    setInterval: () => 1,
    clearInterval: () => {},
    performance: { now: () => 0 },
  };
  vm.runInNewContext(fs.readFileSync(path.join(root, 'src/sound.js'), 'utf8'), sandbox, { filename: 'src/sound.js' });
  const S = sandbox.window.Sound;
  assert.ok(S.names.includes('bark') && S.names.includes('whine'));
  assert.equal(S.count('bark'), 3);
  assert.equal(S.count('whine'), 2);
  const barks = [0, 1, 2].map((i) => S.samples('bark', i));
  const whines = [0, 1].map((i) => S.samples('whine', i));
  for (const q of [...barks, ...whines]) {
    assert.equal(ArrayBuffer.isView(q), true);
    assert.ok(q.length > 3000);
    assert.ok(q.every(Number.isFinite));
    assert.ok(Math.max(...q.map(Math.abs)) > 0.05, 'non-silent waveform');
  }
  assert.notDeepEqual(Array.from(barks[0].slice(0, 2000)), Array.from(barks[1].slice(0, 2000)));
  await S.arrived;
  assert.ok(fetched.length > 0, 'cat call audio fetches attempted');
  assert.ok(fetched.every((u) => !String(u).includes('bark') && !String(u).includes('whine')), 'dog sounds never trigger network fetches');
});
