'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const A = require('../src/appearance.js');

const root = path.resolve(__dirname, '..');
const TEN = ['mo', 'nuo', 'bai', 'nainiu', 'sanhua', 'lihua', 'lan', 'buou', 'xianluo', 'jubai'];
const BREEDS = TEN.concat(['ha', 'sa', 'golden', 'dachshund', 'beagle']);
const SEED_BASES = ['nainiu', 'sanhua'];
const SEVEN = ['base', 'fur', 'accent', 'eye', 'body', 'pupil', 'fluff'];
const EIGHT = SEVEN.concat(['seed']);
const WIRE = ['v', 'base', 'fur', 'accent', 'eye', 'body', 'pupil', 'fluff'];
const HEX = /^#[0-9a-f]{6}$/;

// Every look test runs against the real CatLooks so paint validation, breed defaults and the
// standard-vs-legacy-seed coat decision are exercised end to end, never against a mock that could
// drift from the shipped renderer contract.
function loadLooks() {
  const win = {};
  const ctx = vm.createContext({ window: win, console, Math });
  for (const f of ['src/cat-pose.js', 'src/looks.js']) {
    vm.runInContext(fs.readFileSync(path.join(root, f), 'utf8'), ctx, { filename: f });
  }
  return win.CatLooks;
}

const plain = (v) => JSON.parse(JSON.stringify(v));

function fakeStorage(initial) {
  const map = new Map(Object.entries(initial || {}));
  return {
    map,
    failWrites: false,
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { if (this.failWrites) throw new Error('quota'); map.set(k, String(v)); },
  };
}

function fakeTimers() {
  let nextId = 1;
  const tasks = new Map();
  return {
    setTimer(fn) { const id = nextId++; tasks.set(id, fn); return id; },
    clearTimer(id) { tasks.delete(id); },
    runAll() {
      const all = [...tasks.values()];
      tasks.clear();
      for (const fn of all) fn();
    },
    get count() { return tasks.size; },
  };
}

test('normalizeAppearance returns pure 7-key data, drops private fields, and never accepts a custom slot as base', () => {
  const L = loadLooks();
  const n = A.normalizeAppearance({
    base: 'bai', fur: '#A1B2C3', accent: '#ABC', eye: '#123456',
    body: 4, pupil: -2, fluff: 0.3, presetName: '秘密预设', cursor: 'paw', password: 'x',
  }, L);
  assert.deepEqual(Object.keys(n), SEVEN);
  assert.deepEqual(plain(n), { base: 'bai', fur: '#a1b2c3', accent: '#aabbcc', eye: '#123456', body: 1, pupil: 0, fluff: 0.3 });
  assert.equal(Object.getPrototypeOf(n), Object.prototype);

  assert.equal(A.normalizeAppearance({ base: 'custom-me', fur: '#010203' }, L).base, 'mo');
  assert.equal(A.normalizeAppearance({ base: 'custom-paint', fur: '#010203' }, L).base, 'mo');
  assert.equal(A.normalizeAppearance('custom-peer', L).base, 'mo');
  assert.equal(A.normalizeAppearance('not-a-cat', L).base, 'mo');
  assert.equal(A.normalizeAppearance(null, L).base, 'mo');
  assert.equal(A.normalizeAppearance(42, L).base, 'mo');
  assert.equal(A.normalizeAppearance('nuo', L).fur, L.normalize('nuo').fur);
  assert.throws(() => A.normalizeAppearance('mo', null), /CatLooks\.normalize is required/);

  assert.deepEqual(A.SLOTS, ['custom-me', 'custom-mate', 'custom-peer', 'custom-preview', 'custom-paint']);
  assert.equal(A.MAX_PRESETS, 24);
  assert.deepEqual(A.SEED_BREEDS, SEED_BASES);
});

test('nainiu/sanhua default to the fixed standard coat; only an explicit legacy integer seed is preserved', () => {
  const L = loadLooks();
  for (const base of SEED_BASES) {
    const n = A.normalizeAppearance(base, L);
    assert.deepEqual(Object.keys(n), SEVEN, `${base} default has no seed key`);
    assert.equal(L.coat(base).standard, true, `${base} default coat is the fixed standard coat`);
    assert.equal(Object.hasOwn(L.coat(base), 'seed'), false);

    // Explicit integers 0..65535 are the only legacy survivors and are kept exactly.
    for (const seed of [0, 1, 42, 65535]) {
      const s = A.normalizeAppearance({ base, seed }, L);
      assert.deepEqual(Object.keys(s), EIGHT, `${base} seed ${seed} survives`);
      assert.equal(s.seed, seed);
    }
    // Anything else means the standard coat: never a rolled or coerced seed.
    for (const rawSeed of [null, true, false, '', -1, 65536, 1.5, NaN, Infinity, '42', [], {}]) {
      const s = A.normalizeAppearance({ base, seed: rawSeed }, L);
      assert.deepEqual(Object.keys(s), SEVEN, `${base} bad seed ${String(rawSeed)}`);
      assert.equal(Object.hasOwn(s, 'seed'), false);
    }

    // Paint rides on any breed, including the two former patch breeds.
    const p = A.normalizeAppearance({ base, paint: { plain: false, marks: [[0, 1.234, 0, 0, 2, '#AABBCC']] } }, L);
    assert.deepEqual(Object.keys(p), SEVEN.concat(['paint']));
    assert.deepEqual(plain(p.paint), { plain: false, marks: [[0, 1.23, 0, 0, 2, '#aabbcc']] });
    assert.equal(A.normalizeAppearance({ base, paint: { marks: [] } }, L).paint, undefined, 'empty non-plain overlay dropped');
    assert.equal(A.normalizeAppearance({ base, paint: { plain: true, marks: [] } }, L).paint.plain, true);
    assert.equal(A.normalizeAppearance({ base, paint: { plain: false, marks: [[7, 0, 0, 0, 1, '#010203']] } }, L).paint, undefined);
  }

  // Normalising twice is deterministic: nothing is ever rolled at load/normalise time.
  const fresh = loadLooks();
  assert.deepEqual(plain(A.normalizeAppearance('sanhua', fresh)), plain(A.normalizeAppearance('sanhua', fresh)));
  for (let i = 0; i < 20; i++) assert.equal(Object.hasOwn(A.normalizeAppearance('nainiu', fresh), 'seed'), false);

  // The other 10 breeds never carry seed or standard, even with a legacy seed in the input.
  for (const id of BREEDS) {
    if (SEED_BASES.includes(id)) continue;
    assert.deepEqual(Object.keys(A.normalizeAppearance({ base: id, seed: 777 }, L)), SEVEN, id);
  }
});

test('wire appearance stays the exact 8 keys, lowercased and strictly validated in both directions', () => {
  const L = loadLooks();
  const good = { v: 1, base: 'bai', fur: '#AABBCC', accent: '#112233', eye: '#445566', body: 0.3, pupil: 0.5, fluff: 0.7 };
  const w = A.parseRemoteAppearance(good, L);
  assert.deepEqual(Object.keys(w), WIRE);
  assert.deepEqual(plain(w), { v: 1, base: 'bai', fur: '#aabbcc', accent: '#112233', eye: '#445566', body: 0.3, pupil: 0.5, fluff: 0.7 });

  const round = A.toWireAppearance({ base: 'sanhua', seed: 99, paint: { plain: true, marks: [] } }, L);
  assert.deepEqual(Object.keys(round), WIRE);
  assert.equal(Object.hasOwn(round, 'seed'), false);
  assert.equal(Object.hasOwn(round, 'paint'), false);
  assert.equal(round.base, 'sanhua');

  const bad = [
    null, undefined, [], 'x', 5, true,
    { ...good, v: 2 }, { ...good, v: '1' }, { ...good, v: undefined },
    { ...good, base: 'unknown' }, { ...good, base: 'custom-me' }, { ...good, base: 'custom-paint' },
    { ...good, fur: '#fff' }, { ...good, fur: 'red' }, { ...good, fur: '#1234567' }, { ...good, accent: 123 },
    { ...good, body: '0.5' }, { ...good, body: -0.01 }, { ...good, body: 1.01 },
    { ...good, pupil: NaN }, { ...good, pupil: Infinity }, { ...good, fluff: null },
    { ...good, presetName: '多余键' }, { ...good, cursor: 'paw' }, { ...good, paint: { plain: true, marks: [] } },
  ];
  for (const raw of bad) assert.equal(A.parseRemoteAppearance(raw, L), null, JSON.stringify(raw));
  const missing = { ...good };
  delete missing.fluff;
  assert.equal(A.parseRemoteAppearance(missing, L), null);
});

test('makeLookMessage keeps outer id mo/nuo, exact breed in appearance.base, and only explicit legacy seeds', () => {
  const L = loadLooks();
  for (const breed of BREEDS) {
    const look = A.normalizeAppearance(breed, L);
    const msg = A.makeLookMessage(look, L);
    assert.deepEqual(Object.keys(msg), ['t', 'id', 'appearance'], breed);
    assert.equal(msg.t, 'look');
    assert.ok(msg.id === 'mo' || msg.id === 'nuo', breed + ' outer id');
    assert.equal(msg.appearance.base, breed, 'appearance.base keeps the exact breed');
    assert.deepEqual(Object.keys(msg.appearance), WIRE);
    assert.equal(Object.hasOwn(msg.appearance, 'seed'), false);
    assert.equal(A.parseRemoteLook(msg, L).legacy, false);
    assert.deepEqual(plain(A.parseRemoteLook(msg, L).look), plain(look));

    // An old client ignoring `appearance` still falls back to a safe mo/nuo preset.
    const legacyView = A.parseRemoteLook({ t: 'look', id: msg.id }, L);
    assert.equal(legacyView.legacy, true);
    assert.ok(legacyView.look.base === 'mo' || legacyView.look.base === 'nuo');

    if (breed !== 'mo' && breed !== 'nuo') {
      assert.equal(A.parseRemoteLook({ ...msg, id: breed }, L), null, 'outer id ' + breed + ' rejected');
    }

    if (SEED_BASES.includes(breed)) {
      const seeded = A.makeLookMessage({ base: breed, seed: 4321, fur: '#A1B2C3' }, L);
      assert.deepEqual(Object.keys(seeded), ['t', 'id', 'appearance', 'patternSeed']);
      assert.equal(seeded.patternSeed, 4321);
      assert.deepEqual(Object.keys(seeded.appearance), WIRE);
      const back = A.parseRemoteLook(seeded, L);
      assert.equal(back.look.seed, 4321);
      assert.equal(back.legacy, false);
      for (const bad of [-1, 65536, 1.5, '12', null, true, false, NaN, Infinity, {}, []]) {
        assert.equal(A.parseRemoteLook({ ...seeded, patternSeed: bad }, L), null, 'bad patternSeed ' + String(bad));
      }
      // An omitted patternSeed now means the standard coat, not seed 0.
      const bare = A.parseRemoteLook({ t: 'look', id: seeded.id, appearance: seeded.appearance }, L);
      assert.equal(Object.hasOwn(bare.look, 'seed'), false);
      // A legacy message cannot sneak patternSeed in, and seed never enters appearance.
      assert.equal(A.parseRemoteLook({ t: 'look', id: breed, patternSeed: 5 }, L), null);
      assert.equal(A.parseRemoteLook({ ...seeded, appearance: { ...seeded.appearance, seed: 7 } }, L), null);
    } else {
      assert.equal(Object.hasOwn(msg, 'patternSeed'), false);
      assert.equal(A.parseRemoteLook({ ...msg, patternSeed: 0 }, L), null);
      assert.equal(A.parseRemoteLook({ ...msg, patternSeed: 123 }, L), null);
    }
  }
});

test('makeCoatPaintMessage is null without saved paint and otherwise a delta reusing the exact look payload', () => {
  const L = loadLooks();
  assert.equal(A.makeCoatPaintMessage(A.normalizeAppearance('sanhua', L), L), null);
  assert.equal(A.makeCoatPaintMessage({ base: 'mo' }, L), null);
  assert.equal(A.makeCoatPaintMessage({ base: 'mo', paint: { marks: [] } }, L), null);

  const paint = { plain: false, marks: [[1, 2, 3, 4, 5, '#AABBCC']] };
  const look = { base: 'sanhua', seed: 7, paint };
  const msg = A.makeCoatPaintMessage(look, L);
  assert.deepEqual(Object.keys(msg), ['t', 'id', 'appearance', 'patternSeed', 'paint']);
  assert.equal(msg.t, 'coatPaint');

  const lookMsg = A.makeLookMessage(look, L);
  assert.equal(msg.id, lookMsg.id, 'same outer id as the paired look message');
  assert.deepEqual(plain(msg.appearance), plain(lookMsg.appearance), 'same base appearance as the paired look message');
  assert.equal(msg.patternSeed, lookMsg.patternSeed);
  assert.deepEqual(plain(msg.paint), { plain: false, marks: [[1, 2, 3, 4, 5, '#aabbcc']] });

  // The overlay is a deep copy: editing the source never changes an already-built message.
  paint.marks[0][1] = 99;
  paint.marks.push([0, 0, 0, 0, 1, '#010203']);
  assert.deepEqual(plain(msg.paint.marks), [[1, 2, 3, 4, 5, '#aabbcc']]);

  // No patternSeed key for the standard coat or for the other 8 breeds.
  assert.deepEqual(Object.keys(A.makeCoatPaintMessage({ base: 'sanhua', paint }, L)), ['t', 'id', 'appearance', 'paint']);
  assert.deepEqual(Object.keys(A.makeCoatPaintMessage({ base: 'mo', paint }, L)), ['t', 'id', 'appearance', 'paint']);
  // An explicit plain coat is a real overlay and is sent.
  const plainCoat = A.makeCoatPaintMessage({ base: 'bai', paint: { plain: true, marks: [] } }, L);
  assert.deepEqual(plain(plainCoat.paint), { plain: true, marks: [] });
});

test('parseRemoteCoatPaint accepts only a delta on the same cat and never changes the base look', () => {
  const L = loadLooks();
  const paint = { plain: false, marks: [[2, 10, -4, 8, 5, '#AABBCC']] };
  const base = A.normalizeAppearance({ base: 'lan', fur: '#112233' }, L);
  const withPaint = A.normalizeAppearance({ base: 'lan', fur: '#112233', paint }, L);
  const msg = A.makeCoatPaintMessage(withPaint, L);

  const got = A.parseRemoteCoatPaint(msg, base, L);
  assert.deepEqual(plain(got), { base: 'lan', paint: { plain: false, marks: [[2, 10, -4, 8, 5, '#aabbcc']] } });
  assert.equal(Object.hasOwn(got, 'look'), false, 'a delta never carries a replacement look');

  // The peer's current overlay is irrelevant: a new delta replaces it.
  const other = A.normalizeAppearance({ base: 'lan', fur: '#112233', paint: { plain: true, marks: [] } }, L);
  assert.ok(A.parseRemoteCoatPaint(msg, other, L));

  // Different cat -> silently dropped.
  for (const mismatch of [
    A.normalizeAppearance({ base: 'lan', fur: '#445566' }, L),
    A.normalizeAppearance({ base: 'bai' }, L),
    A.normalizeAppearance({ base: 'lan', fur: '#112233', body: 0.4 }, L),
    null, undefined, 'x', [], 5,
  ]) {
    assert.equal(A.parseRemoteCoatPaint(msg, mismatch, L), null, JSON.stringify(mismatch));
  }

  // Legacy seed state must match exactly on the two former patch breeds.
  const snDelta = A.makeCoatPaintMessage({ base: 'sanhua', seed: 5, paint }, L);
  assert.ok(A.parseRemoteCoatPaint(snDelta, A.normalizeAppearance({ base: 'sanhua', seed: 5 }, L), L));
  assert.equal(A.parseRemoteCoatPaint(snDelta, A.normalizeAppearance('sanhua', L), L), null, 'standard coat rejects a seeded delta');
  const stdDelta = A.makeCoatPaintMessage({ base: 'sanhua', paint }, L);
  assert.ok(A.parseRemoteCoatPaint(stdDelta, A.normalizeAppearance('sanhua', L), L));
  assert.equal(A.parseRemoteCoatPaint(stdDelta, A.normalizeAppearance({ base: 'sanhua', seed: 5 }, L), L), null);

  // Envelope is strict: exactly look keys plus paint, id mo/nuo, appearance exact 8 keys.
  assert.equal(A.parseRemoteCoatPaint({ ...msg, presetName: '私房预设' }, base, L), null);
  assert.equal(A.parseRemoteCoatPaint({ ...msg, cursor: 'paw' }, base, L), null);
  assert.equal(A.parseRemoteCoatPaint({ ...msg, t: 'look' }, base, L), null);
  assert.equal(A.parseRemoteCoatPaint({ ...msg, id: 'custom-me' }, base, L), null);
  assert.equal(A.parseRemoteCoatPaint({ ...msg, id: 'lan' }, base, L), null);
  assert.equal(A.parseRemoteCoatPaint({ ...msg, appearance: { ...msg.appearance, seed: 1 } }, base, L), null);
  assert.equal(A.parseRemoteCoatPaint({ ...msg, appearance: { ...msg.appearance, presetName: 'x' } }, base, L), null);
  const noPaintKey = { ...msg };
  delete noPaintKey.paint;
  assert.equal(A.parseRemoteCoatPaint(noPaintKey, base, L), null, 'a coatPaint message without paint is meaningless');
  const undefinedPaint = { ...msg, paint: undefined };
  assert.equal(A.parseRemoteCoatPaint(undefinedPaint, base, L), null);

  // Invalid overlays are rejected whole, never clipped.
  for (const badPaint of [null, {}, 5, 'x', [], { plain: 'no', marks: [] }, { marks: {} },
    { marks: [[7, 0, 0, 0, 1, '#010203']] }, { marks: [[0, 0, 0, 0, 33, '#010203']] },
    { marks: [[0, 0, 0, 0, 1, 'ERASE']] }, { marks: [[0, 0, 0, 0, 1, '#abc']] }]) {
    assert.equal(A.parseRemoteCoatPaint({ ...msg, paint: badPaint }, base, L), null, JSON.stringify(badPaint));
  }
});

const SLOT_LOOK = {
  base: 'sanhua', fur: '#ABCDEF', accent: '#102030', eye: '#445566',
  body: 0.8, pupil: 0.2, fluff: 0.9, seed: 314,
  paint: { plain: true, marks: [[0, 1.25, 2.5, -3, 4, '#AABBCC']] },
  extra: 'drop-me',
};

test('installSlot drives all 5 slots (including custom-paint) with seed and paint kept in sync', () => {
  const L = loadLooks();
  const expectedPaint = { plain: true, marks: [[0, 1.25, 2.5, -3, 4, '#aabbcc']] };
  for (const slot of A.SLOTS) {
    const norm = A.installSlot(L, slot, SLOT_LOOK);
    assert.deepEqual(Object.keys(norm), EIGHT.concat(['paint']), slot);
    assert.equal(norm.seed, 314);
    assert.deepEqual(plain(norm.paint), expectedPaint);
    assert.equal(Object.hasOwn(norm, 'extra'), false);

    assert.equal(L.has(slot), true);
    assert.equal(L.coat(slot).fur, '#abcdef');
    assert.equal(L.coat(slot).seed, 314);
    assert.deepEqual(plain(L.coat(slot).paint), expectedPaint, slot + ' coat carries the paint overlay');
    assert.equal(L.of(slot).dot, '#abcdef');

    // Returned data is a deep copy: mutating it never reaches the live coat.
    norm.paint.marks[0][0] = 6;
    assert.equal(L.coat(slot).paint.marks[0][0], 0, slot + ' paint is deep-copied');
  }

  for (const bad of ['mo', 'nuo', 'bai', '', 'custom-unknown', null, 5]) {
    assert.throws(() => A.installSlot(L, bad, SLOT_LOOK), { name: 'TypeError' }, String(bad));
  }
});

test('sameLook/samePaint compare overlays by value and cloneLook deep-copies paint', () => {
  const L = loadLooks();
  const withPaint = A.normalizeAppearance({ base: 'nainiu', seed: 10, paint: { plain: false, marks: [[0, 1, 2, 3, 4, '#010203']] } }, L);
  const plainLook = A.normalizeAppearance({ base: 'nainiu', seed: 10 }, L);

  assert.equal(A.sameLook(withPaint, A.cloneLook(withPaint)), true);
  assert.equal(A.sameLook(withPaint, plainLook), false, 'a painted cat differs from the same unpainted cat');
  assert.equal(A.sameLook(plainLook, A.normalizeAppearance('nainiu', L)), false, 'seeded differs from standard');
  assert.equal(A.sameLook(A.normalizeAppearance({ base: 'nainiu', seed: 10 }, L), plainLook), true, 'same explicit legacy seed matches');
  assert.equal(A.sameLook(A.normalizeAppearance({ base: 'nainiu', seed: 11 }, L), plainLook), false, 'different explicit legacy seeds differ');
  assert.equal(A.sameLook(A.normalizeAppearance('mo', L), A.normalizeAppearance({ base: 'mo', seed: 99 }, L)), true);
  assert.equal(A.sameLook(null, plainLook), false);
  assert.equal(A.sameLook(plainLook, null), false);

  assert.equal(A.samePaint(null, null), true);
  assert.equal(A.samePaint(null, withPaint.paint), false);
  assert.equal(A.samePaint(withPaint.paint, plain(withPaint.paint)), true);
  assert.equal(A.samePaint(withPaint.paint, { plain: false, marks: [[0, 1, 2, 3, 5, '#010203']] }), false);

  const clone = A.cloneLook(withPaint);
  assert.deepEqual(plain(clone), plain(withPaint));
  assert.notEqual(clone.paint, withPaint.paint);
  assert.notEqual(clone.paint.marks[0], withPaint.paint.marks[0]);
  assert.equal(Object.hasOwn(A.cloneLook(A.normalizeAppearance('bai', L)), 'seed'), false);
  assert.equal(Object.hasOwn(A.cloneLook(A.normalizeAppearance('bai', L)), 'paint'), false);
});

test('store keeps me/mate/presets with paint, never rolls seeds, and survives reload, legacy data and quota failures', () => {
  const L = loadLooks();
  const storage = fakeStorage();
  const store = A.createStore({ CatLooks: L, storage });

  const me = store.set('me', { base: 'sanhua', seed: 12345, fur: '#101010', paint: { plain: false, marks: [[4, -1.5, 2, 3.25, 6, '#AABBCC']] } });
  assert.deepEqual(Object.keys(me), EIGHT.concat(['paint']));
  store.set('mate', { base: 'nainiu', fur: '#202020', paint: { plain: true, marks: [] } });
  assert.equal(store.get('mate').paint.plain, true);

  // A paint-only change keeps the legacy seed and persists immediately on commit.
  store.set('me', { ...store.get('me'), paint: { plain: false, marks: [[3, 1, 2, 3, 4, '#AABBCC']] } }, false);
  store.commit();
  assert.equal(store.get('me').seed, 12345);
  assert.deepEqual(plain(store.get('me').paint.marks[0]), [3, 1, 2, 3, 4, '#aabbcc']);

  const saved = store.savePreset('  花斑一号  ', 'me');
  assert.equal(saved.name, '花斑一号');
  assert.equal(saved.look.seed, 12345);
  assert.deepEqual(plain(saved.look.paint.marks[0]), [3, 1, 2, 3, 4, '#aabbcc']);

  // Nothing but looks and names is persisted, and paint rides inside each look.
  const persisted = JSON.parse(storage.map.get(A.STORAGE_KEY));
  assert.deepEqual(Object.keys(persisted), ['v', 'me', 'mate', 'presets']);
  assert.deepEqual(Object.keys(persisted.me), EIGHT.concat(['paint']));
  assert.deepEqual(plain(persisted.presets[0].look.paint.marks[0]), [3, 1, 2, 3, 4, '#aabbcc']);

  // Reload from disk keeps both sides' paint and the preset.
  const store2 = A.createStore({ CatLooks: L, storage });
  assert.equal(store2.get('me').seed, 12345);
  assert.deepEqual(plain(store2.get('me').paint), plain(saved.look.paint));
  assert.equal(store2.get('mate').paint.plain, true);
  assert.equal(store2.listPresets().length, 1);
  assert.equal(store2.listPresets()[0].name, '花斑一号');

  // Applying a preset paints the mate without touching me.
  store2.applyPreset(saved.id, 'mate');
  assert.deepEqual(plain(store2.get('mate').paint), plain(saved.look.paint));
  assert.equal(store2.get('me').seed, 12345);
  const applied = store2.get('mate');
  applied.paint.marks[0][0] = 6;
  assert.equal(store2.get('mate').paint.marks[0][0], 3, 'store hands out deep copies');

  // Reset drops both the legacy seed and the overlay.
  const reset = store2.reset('mate');
  assert.deepEqual(Object.keys(reset), SEVEN);
  assert.equal(A.sameLook(store2.get('mate'), reset), true);

  // Old saves: missing seed means the standard coat (no re-roll), explicit seeds survive.
  const legacyStorage = fakeStorage({
    [A.STORAGE_KEY]: JSON.stringify({
      v: 1,
      me: { base: 'nainiu', fur: '#112233' },
      mate: { base: 'sanhua', seed: 777 },
      presets: [{ id: 'old', name: '旧奶牛', look: { base: 'nainiu', paint: { plain: true, marks: [] } } }],
    }),
  });
  const sOld = A.createStore({ CatLooks: L, storage: legacyStorage });
  assert.equal(Object.hasOwn(sOld.get('me'), 'seed'), false);
  assert.equal(sOld.get('mate').seed, 777);
  assert.equal(sOld.listPresets()[0].look.paint.plain, true);

  // Malformed presets are dropped and de-duplicated; broken storage never throws.
  const raw = JSON.parse(legacyStorage.map.get(A.STORAGE_KEY));
  raw.presets = [
    { id: 'x1', name: ' 好名字\n ', look: { base: 'nuo', fur: '#ABCDEF' } },
    { id: 'x1', name: 'dup', look: 'mo' },
    null,
    { name: 'no-id' },
    { id: 'x2', name: '坏涂装', look: { base: 'sanhua', paint: { marks: [[9, 0, 0, 0, 1, '#010203']] } } },
  ];
  legacyStorage.map.set(A.STORAGE_KEY, JSON.stringify(raw));
  const store3 = A.createStore({ CatLooks: L, storage: legacyStorage });
  assert.equal(store3.listPresets().length, 2);
  assert.equal(store3.listPresets()[0].name, '好名字');
  assert.equal(store3.listPresets()[0].look.fur, '#abcdef');
  assert.equal(store3.listPresets()[1].look.paint, undefined, 'an invalid overlay is dropped in full');

  legacyStorage.setItem(A.STORAGE_KEY, '{broken json');
  const store4 = A.createStore({ CatLooks: L, storage: legacyStorage });
  assert.equal(store4.get('me').base, 'mo');
  assert.doesNotThrow(() => { legacyStorage.failWrites = true; store4.set('me', 'bai'); });
  assert.equal(store4.get('me').base, 'bai', 'in-memory state still works when quota fails');
});

test('createLookSync sends look then coatPaint per emit, dedupes both, and resends on reconnect', () => {
  const L = loadLooks();
  const sent = [];
  const timers = fakeTimers();
  const sync = A.createLookSync({
    CatLooks: L,
    send: (m) => { sent.push(JSON.parse(JSON.stringify(m))); return true; },
    delay: 150,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });

  // A slider burst with no paint coalesces into exactly one legacy look message.
  for (let i = 0; i < 40; i++) sync.push({ base: 'mo', fur: '#112233', pupil: i / 100 });
  assert.equal(sent.length, 0, 'nothing is sent per input event');
  timers.runAll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].t, 'look');
  assert.equal(sent[0].id, 'mo');
  assert.equal(sent[0].appearance.pupil, 0.39);
  assert.equal(Object.hasOwn(sent[0], 'paint'), false);
  assert.equal(sync.sentCount, 1);

  // Identical looks are deduped; a parameter change resends.
  sync.push(sent[0].appearance);
  timers.runAll();
  assert.equal(sent.length, 1);
  sync.push({ ...sent[0].appearance, fur: '#445566' });
  timers.runAll();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].appearance.fur, '#445566');

  // With paint, one emit is a look message immediately followed by its coatPaint delta, and the
  // emit still counts as a single send.
  const paintedLook = { base: 'mo', fur: '#445566', pupil: 0.39, paint: { plain: false, marks: [[1, 2, 3, 4, 5, '#AABBCC']] } };
  sync.push(paintedLook);
  timers.runAll();
  assert.equal(sent.length, 4);
  assert.equal(sent[2].t, 'look');
  assert.equal(sent[3].t, 'coatPaint');
  assert.deepEqual(plain(sent[3].appearance), plain(sent[2].appearance), 'the delta repeats the exact appearance');
  assert.equal(sent[3].id, sent[2].id);
  assert.deepEqual(plain(sent[3].paint), { plain: false, marks: [[1, 2, 3, 4, 5, '#aabbcc']] });
  assert.equal(sync.sentCount, 3);

  // A paint-only change is not deduped away.
  sync.push({ ...sent[2].appearance, paint: { plain: false, marks: [[1, 2, 3, 4, 5, '#112234']] } });
  timers.runAll();
  assert.equal(sent.length, 6);
  assert.equal(sent[5].t, 'coatPaint');
  assert.equal(sent[5].paint.marks[0][5], '#112234');

  // Clearing the overlay sends the look alone so the peer keeps the bare cat.
  sync.push({ ...sent[2].appearance });
  timers.runAll();
  assert.equal(sent.length, 7);
  assert.equal(sent[6].t, 'look');
  assert.equal(Object.hasOwn(sent[6], 'paint'), false);

  // Reconnect / join force-resends even unchanged data, legacy seed included.
  const seeded = { base: 'nainiu', seed: 9, paint: { plain: true, marks: [] } };
  sync.sendNow(seeded);
  assert.equal(sent.length, 9);
  assert.deepEqual(Object.keys(sent[7]), ['t', 'id', 'appearance', 'patternSeed']);
  assert.equal(sent[7].patternSeed, 9);
  assert.equal(sent[8].t, 'coatPaint');
  assert.equal(sent[8].patternSeed, 9);
  sync.sendNow(seeded);
  assert.equal(sent.length, 11, 'force resend ignores dedupe');

  // Leaving drops queued work so a stale drag never reaches the next peer.
  sync.push({ base: 'bai', fur: '#010101' });
  assert.equal(sync.pending, true);
  sync.cancel();
  assert.equal(sync.pending, false);
  timers.runAll();
  assert.equal(sent.length, 11);

  // reset() re-arms dedupe for a fresh peer.
  sync.reset();
  assert.equal(sync.lastSentJson, '');
  assert.equal(sync.sendNow(seeded), true);
  assert.equal(sent.length, 13);
});

test('appearance.js keeps no random pattern roll and no nextPatternSeed entry point', () => {
  const src = fs.readFileSync(path.join(root, 'src/appearance.js'), 'utf8');
  assert.equal(typeof A.nextPatternSeed, 'undefined');
  assert.equal(src.includes('nextPatternSeed'), false, 'the random reseed helper is gone');
  assert.equal(/patternSeed\s*=\s*[^;]*Math\.random/.test(src), false);

  const L = loadLooks();
  // Repeat normalisation of a fresh store never invents a seed for the two former patch breeds.
  for (let i = 0; i < 10; i++) {
    const s = A.createStore({ CatLooks: L, storage: fakeStorage() });
    for (const who of ['me', 'mate']) assert.equal(Object.hasOwn(s.get(who), 'seed'), false, who + ' never stores a seed by default');
    for (const base of SEED_BASES) {
      const n = A.normalizeAppearance(base, L);
      assert.equal(Object.hasOwn(n, 'seed'), false);
      assert.equal(A.makeLookMessage(n, L).patternSeed, undefined);
    }
  }

  // legacySeed is the only seed gate and accepts integers in range only.
  for (const v of [0, 1, 65535]) assert.equal(A.legacySeed(v), v);
  for (const v of [-1, 65536, 1.5, '1', null, undefined, true, NaN, Infinity, {}, []]) {
    assert.equal(A.legacySeed(v), null, String(v));
  }
  assert.equal(A.hasPatternSeed('nainiu'), true);
  assert.equal(A.hasPatternSeed('sanhua'), true);
  assert.equal(A.hasPatternSeed('mo'), false);
});

test('wire messages never leak preset names, custom slots or pointer settings', () => {
  const L = loadLooks();
  const look = A.normalizeAppearance({
    base: 'mo', fur: '#112233', name: '我家猫叫咪咪', presetName: '私房预设名',
    cursor: 'paw', cursorColor: '#ffffff', volume: 0.5, dnd: true,
    paint: { plain: false, marks: [[0, 1, 2, 3, 4, '#010203']] },
  }, L);
  const lookMsg = A.makeLookMessage(look, L);
  assert.deepEqual(Object.keys(lookMsg), ['t', 'id', 'appearance']);
  const paintMsg = A.makeCoatPaintMessage(look, L);
  assert.deepEqual(Object.keys(paintMsg), ['t', 'id', 'appearance', 'paint']);

  const banned = ['presetName', '私房预设名', '我家猫叫咪咪', 'cursor', 'cursorColor', 'pointer', 'volume', 'dnd', 'custom-me', 'custom-peer', 'custom-paint'];
  for (const text of [JSON.stringify(lookMsg), JSON.stringify(paintMsg)]) {
    for (const word of banned) assert.equal(text.includes(word), false, word);
  }
  // Paint marks are plain 6-tuples, never objects with extra metadata.
  assert.deepEqual(plain(paintMsg.paint.marks), [[0, 1, 2, 3, 4, '#010203']]);
  for (const mark of paintMsg.paint.marks) assert.equal(mark.length, 6);
});

test('store.trySet persists 5000-point paint, clears null/undefined/empty paint, and rolls back storage failures; savePreset rolls back and returns null', () => {
  const L = loadLooks();
  const storage = fakeStorage();
  const store = A.createStore({ CatLooks: L, storage });
  const marks = Array.from({ length: 5000 }, (_, i) => [i % 7, 0, 0, 0, 1, '#010203']);

  const saved = store.trySet('me', { base: 'bai', fur: '#112233', paint: { plain: false, marks } }, true);
  assert.equal(saved.ok, true);
  assert.equal(saved.value.paint.marks.length, 5000);
  const persisted = JSON.parse(storage.map.get(A.STORAGE_KEY));
  assert.equal(persisted.me.paint.marks.length, 5000);
  const reloaded = A.createStore({ CatLooks: L, storage });
  assert.equal(reloaded.get('me').paint.marks.length, 5000);
  assert.deepEqual(plain(reloaded.get('me').paint.marks[4999]), plain(saved.value.paint.marks[4999]));

  const beforeInvalid = plain(store.get('me'));
  assert.deepEqual(plain(store.trySet('me', { ...beforeInvalid, paint: { plain: false, marks: [[7, 0, 0, 0, 1, '#010203']] } })), { ok: false, reason: 'invalid' });
  assert.deepEqual(plain(store.trySet('me', { base: 'custom-me' })), { ok: false, reason: 'invalid' });
  assert.deepEqual(plain(store.get('me')), beforeInvalid);

  // undefined/null/omitted paint and explicit empty plain paint all clear successfully.
  for (const paint of [undefined, null, { plain: true, marks: [] }]) {
    const cleared = store.trySet('me', { ...store.get('me'), paint }, true);
    assert.equal(cleared.ok, true);
    if (paint && paint.plain === true) assert.deepEqual(plain(cleared.value.paint), { plain: true, marks: [] });
    else assert.equal(cleared.value.paint, undefined);
    if (paint && paint.plain === true) assert.deepEqual(plain(store.get('me').paint), { plain: true, marks: [] });
    else assert.equal(store.get('me').paint, undefined);
    assert.equal(store.trySet('me', { base: 'bai', fur: '#112233', paint: { plain: false, marks } }, true).ok, true);
  }
  const withoutPaint = plain(store.get('me'));
  delete withoutPaint.paint;
  assert.equal(store.trySet('me', withoutPaint, true).ok, true);
  assert.equal(store.get('me').paint, undefined);
  assert.equal(store.trySet('me', { base: 'bai', fur: '#112233', paint: { plain: false, marks } }, true).ok, true);

  // Throwing storage: memory and persisted data stay on the previous look.
  const beforeFailure = plain(store.get('me'));
  const beforeStorage = storage.map.get(A.STORAGE_KEY);
  storage.failWrites = true;
  const failed = store.trySet('me', { base: 'nuo', fur: '#445566' }, true);
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, 'storage');
  assert.deepEqual(plain(store.get('me')), beforeFailure);
  assert.equal(storage.map.get(A.STORAGE_KEY), beforeStorage);

  // savePreset must roll back its preset list and return null when persistence fails.
  const beforePresets = store.listPresets();
  assert.equal(store.savePreset('不会成功', 'me'), null);
  assert.deepEqual(store.listPresets(), beforePresets);
  storage.failWrites = false;
  const okPreset = store.savePreset('成功', 'me');
  assert.ok(okPreset && okPreset.id);
  assert.equal(store.listPresets().length, 1);

  // A setItem that writes then returns false is also rolled back (best-effort storage restore).
  const weird = fakeStorage();
  const write = weird.setItem.bind(weird);
  let failNext = false;
  weird.setItem = (k, v) => {
    if (failNext) { failNext = false; write(k, v); return false; }
    write(k, v);
  };
  const store2 = A.createStore({ CatLooks: L, storage: weird });
  assert.equal(store2.trySet('me', { base: 'bai' }).ok, true);
  const previousRaw = weird.map.get(A.STORAGE_KEY);
  failNext = true;
  const falseResult = store2.trySet('me', { base: 'nuo' });
  assert.equal(falseResult.ok, false);
  assert.equal(store2.get('me').base, 'bai');
  assert.equal(weird.map.get(A.STORAGE_KEY), previousRaw);
});

test('5000-point look is sent as base look plus <=15360-byte ordered chunks and reassembled atomically', () => {
  const L = loadLooks();
  assert.equal(A.LOOK_ORIGINAL_MAX_POINTS, 256);
  assert.equal(A.LOOK_PACKET_MAX_BYTES, 15 * 1024);
  const marks = Array.from({ length: 5000 }, (_, i) => [i % 7, (i % 500) - 250, ((i % 3) - 1) * 100, ((i % 5) - 2) * 50, 1 + (i % 31), '#AABBCC']);
  const look = A.normalizeAppearance({ base: 'sanhua', seed: 42, fur: '#112233', paint: { plain: false, marks } }, L);
  const chunks = A.makeCoatPaintChunks(look, L);
  assert.ok(chunks.length > 1);
  const transfer = chunks[0].transfer;
  assert.match(transfer, /^[A-Za-z0-9_-]{1,64}$/);
  let seen = 0;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i];
    assert.equal(c.t, 'coatPaintChunk');
    assert.equal(c.id, 'nuo');
    assert.equal(c.transfer, transfer);
    assert.equal(c.index, i);
    assert.equal(c.total, chunks.length);
    assert.equal(c.count, 5000);
    assert.equal(c.plain, false);
    assert.equal(c.patternSeed, 42);
    assert.ok(c.marks.length > 0);
    assert.equal(Object.keys(c).length, 10);
    assert.ok(Buffer.byteLength(JSON.stringify(c), 'utf8') <= 15360);
    assert.ok(Buffer.byteLength(JSON.stringify(c), 'utf8') <= A.LOOK_PACKET_MAX_BYTES);
    seen += c.marks.length;
  }
  assert.equal(seen, 5000);
  assert.deepEqual(plain(chunks.flatMap((c) => c.marks)), plain(look.paint.marks));
  assert.throws(() => A.makeCoatPaintChunks(look, L, { maxBytes: 100 }), /too small/);
  assert.throws(() => A.makeCoatPaintChunks(look, L, { maxBytes: 0 }), /positive/);
  assert.throws(() => A.makeCoatPaintChunks(look, L, { transfer: 'bad id!' }), /transfer id/);

  const sent = [];
  const timers = fakeTimers();
  const sync = A.createLookSync({
    CatLooks: L,
    send: (m) => { sent.push(JSON.parse(JSON.stringify(m))); return true; },
    delay: 150,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  sync.push(look);
  timers.runAll();
  assert.equal(sent[0].t, 'look');
  assert.equal(Object.hasOwn(sent[0], 'paint'), false);
  assert.equal(sent.filter((m) => m.t === 'coatPaint').length, 0);
  const sentChunks = sent.slice(1);
  assert.equal(sentChunks.length, chunks.length);
  assert.ok(sentChunks.every((m) => m.t === 'coatPaintChunk' && Buffer.byteLength(JSON.stringify(m), 'utf8') <= 15360));
  assert.equal(sync.sentCount, 1);

  // Semantic dedupe ignores fresh transfer ids, while force/reset resends everything.
  sync.push(look);
  timers.runAll();
  assert.equal(sent.length, 1 + sentChunks.length);
  sync.reset();
  assert.equal(sync.lastSentJson, '');
  assert.equal(sync.sendNow(look, true), true);
  const resent = sent.slice(1 + sentChunks.length);
  assert.equal(resent.length, 1 + sentChunks.length);
  assert.equal(resent[0].t, 'look');
  assert.ok(resent.slice(1).every((m) => m.t === 'coatPaintChunk'));

  const peerBase = A.normalizeAppearance({ base: 'sanhua', seed: 42, fur: '#112233' }, L);
  let clock = 0;
  const rx = A.createLookReceiver({ CatLooks: L, now: () => clock, timeout: 1000 });
  let out = null;
  for (let i = 0; i < chunks.length - 1; i++) {
    out = rx.accept(chunks[i], peerBase);
    assert.equal(out, null);
    assert.equal(rx.pending, true);
  }
  out = rx.accept(chunks[chunks.length - 1], peerBase);
  assert.ok(out);
  assert.equal(rx.pending, false);
  assert.equal(out.base, 'sanhua');
  assert.deepEqual(plain(out.look), plain(look));

  // A full 5000-point overlay in one legacy coatPaint message is too large for the wire limit.
  assert.equal(rx.accept(A.makeCoatPaintMessage(look, L), peerBase), null);
});

test('look receiver discards out-of-order, duplicate, missing, invalid, stale and timed-out transfers and enforces remote limits', () => {
  const L = loadLooks();
  const marks = Array.from({ length: 5000 }, () => [0, 0, 0, 0, 1, '#010203']);
  const look = A.normalizeAppearance({ base: 'mo', paint: { plain: false, marks } }, L);
  const chunks = A.makeCoatPaintChunks(look, L);
  assert.ok(chunks.length >= 4);
  const peerBase = A.normalizeAppearance('mo', L);
  const fresh = () => A.createLookReceiver({ CatLooks: L });

  let rx = fresh();
  assert.equal(rx.accept(chunks[1], peerBase), null);
  assert.equal(rx.pending, false);

  rx = fresh();
  assert.equal(rx.accept(chunks[0], peerBase), null);
  assert.equal(rx.pending, true);
  assert.equal(rx.pendingCount, chunks[0].marks.length);
  assert.equal(rx.accept(chunks[2], peerBase), null);
  assert.equal(rx.pending, false);
  assert.equal(rx.accept(chunks[1], peerBase), null);
  assert.equal(rx.pending, false);

  rx = fresh();
  rx.accept(chunks[0], peerBase);
  assert.equal(rx.accept(chunks[0], peerBase), null);
  assert.equal(rx.pending, false);
  assert.equal(rx.accept(chunks[1], peerBase), null);

  rx = fresh();
  rx.accept(chunks[0], peerBase);
  const bad = JSON.parse(JSON.stringify(chunks[1]));
  bad.marks[0][1] = 999;
  assert.equal(rx.accept(bad, peerBase), null);
  assert.equal(rx.pending, false);

  rx = fresh();
  rx.accept(chunks[0], peerBase);
  assert.equal(rx.accept({ ...chunks[1], appearance: { ...chunks[1].appearance, fur: '#ffffff' } }, peerBase), null);
  assert.equal(rx.pending, false);

  rx = fresh();
  assert.equal(rx.accept(chunks[0], A.normalizeAppearance('nuo', L)), null);
  assert.equal(rx.pending, false);

  for (const mutate of [
    (c) => ({ ...c, total: c.total + 1 }),
    (c) => ({ ...c, count: c.count + 1 }),
    (c) => ({ ...c, plain: !c.plain }),
  ]) {
    rx = fresh();
    rx.accept(chunks[0], peerBase);
    assert.equal(rx.accept(mutate(JSON.parse(JSON.stringify(chunks[1]))), peerBase), null);
    assert.equal(rx.pending, false);
  }

  rx = fresh();
  assert.equal(rx.accept({ ...chunks[0], extra: 1 }, peerBase), null);
  assert.equal(rx.accept({ ...chunks[0], transfer: 'bad id!' }, peerBase), null);
  assert.equal(rx.accept({ ...chunks[0], padding: 'x'.repeat(15360) }, peerBase), null);
  assert.equal(rx.pending, false);

  const rxPoints = A.createLookReceiver({ CatLooks: L, maxPoints: 100 });
  assert.equal(rxPoints.accept(chunks[0], peerBase), null);
  const rxChunks = A.createLookReceiver({ CatLooks: L, maxChunks: 2 });
  assert.equal(rxChunks.accept(chunks[0], peerBase), null);

  let clock = 0;
  rx = A.createLookReceiver({ CatLooks: L, timeout: 100, now: () => clock });
  rx.accept(chunks[0], peerBase);
  assert.equal(rx.pending, true);
  clock = 101;
  assert.equal(rx.accept(chunks[1], peerBase), null);
  assert.equal(rx.pending, false);

  rx = fresh();
  rx.accept(chunks[0], peerBase);
  assert.equal(rx.pending, true);
  rx.reset();
  assert.equal(rx.pending, false);
  assert.equal(rx.accept(chunks[1], peerBase), null);

  rx = fresh();
  rx.accept(chunks[0], peerBase);
  const lookOut = rx.accept(A.makeLookMessage(A.normalizeAppearance('mo', L), L), peerBase);
  assert.ok(lookOut);
  assert.equal(rx.pending, false);
  assert.equal(Object.hasOwn(lookOut.look, 'paint'), false);

  const small = A.normalizeAppearance({ base: 'mo', paint: { plain: false, marks: [[0, 1, 2, 3, 4, '#010203']] } }, L);
  rx = fresh();
  rx.accept(chunks[0], peerBase);
  const paintOut = rx.accept(A.makeCoatPaintMessage(small, L), peerBase);
  assert.ok(paintOut);
  assert.equal(rx.pending, false);
  assert.deepEqual(plain(paintOut.look.paint), plain(small.paint));

  const empty = A.makeCoatPaintMessage(A.normalizeAppearance({ base: 'mo', paint: { plain: true, marks: [] } }, L), L);
  const emptyOut = rx.accept(empty, peerBase);
  assert.ok(emptyOut);
  assert.deepEqual(plain(emptyOut.look.paint), { plain: true, marks: [] });

  for (const badMsg of [null, undefined, [], 'x', { t: 'look' }, { t: 'look', id: 'custom-me' }, { t: 'coatPaint' }, { t: 'coatPaintChunk' }]) {
    assert.equal(rx.accept(badMsg, peerBase), null, String(badMsg));
  }
});

test('over remote point cap sends only base look with no chunks while local save/reload remains unlimited', () => {
  const L = loadLooks();
  const marks = Array.from({ length: 100001 }, () => [0, 0, 0, 0, 1, '#010203']);
  const look = A.normalizeAppearance({ base: 'mo', fur: '#112233', paint: { plain: false, marks } }, L);
  assert.equal(look.paint.marks.length, 100001);
  const storage = fakeStorage();
  const store = A.createStore({ CatLooks: L, storage });
  assert.equal(store.trySet('me', look, true).ok, true);
  assert.equal(A.createStore({ CatLooks: L, storage }).get('me').paint.marks.length, 100001);

  const sent = [];
  const timers = fakeTimers();
  const sync = A.createLookSync({
    CatLooks: L,
    send: (m) => { sent.push(JSON.parse(JSON.stringify(m))); },
    delay: 150,
    setTimer: timers.setTimer,
    clearTimer: timers.clearTimer,
  });
  sync.push(look);
  timers.runAll();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].t, 'look');
  assert.equal(Object.hasOwn(sent[0], 'paint'), false);
  assert.equal(Object.hasOwn(sent[0].appearance, 'paint'), false);
  assert.equal(sent.filter((m) => m.t === 'coatPaintChunk' || m.t === 'coatPaint').length, 0);

  const changed = A.normalizeAppearance({ base: 'mo', fur: '#112233', paint: { plain: true, marks } }, L);
  sync.push(changed);
  timers.runAll();
  assert.equal(sent.length, 2);
  assert.equal(sent[1].t, 'look');
  assert.equal(sent.filter((m) => m.t === 'coatPaintChunk' || m.t === 'coatPaint').length, 0);
});

test('dog breeds and legacy xian normalise on wire/storage while outer id stays strictly mo/nuo', () => {
  const L = loadLooks();
  assert.equal(A.isBreedId('ha', L), true);
  assert.equal(A.isBreedId('sa', L), true);
  assert.equal(A.isBreedId('xian', L), true);
  assert.equal(A.isBreedId('custom-me', L), false);
  assert.equal(A.fallbackLookId('xian'), 'mo');
  assert.equal(A.fallbackLookId('ha'), 'nuo');
  assert.equal(A.fallbackLookId('sa'), 'nuo');

  const good = { v: 1, base: 'xian', fur: '#AABBCC', accent: '#112233', eye: '#445566', body: 0.3, pupil: 0.5, fluff: 0.7 };
  const w = A.parseRemoteAppearance(good, L);
  assert.deepEqual(plain(w), { ...good, base: 'xianluo', fur: '#aabbcc' });
  assert.deepEqual(Object.keys(w), WIRE);
  const aliasLook = A.parseRemoteLook({ t: 'look', id: 'xian' }, L);
  assert.equal(aliasLook.legacy, true);
  assert.equal(aliasLook.base, 'xianluo');
  assert.equal(aliasLook.look.base, 'xianluo');
  assert.equal(A.parseRemoteLook({ t: 'look', id: 'xian', appearance: good }, L), null, 'outer id with appearance must still be mo/nuo');

  for (const base of ['ha', 'sa', 'golden', 'dachshund', 'beagle']) {
    const old = A.parseRemoteLook({ t: 'look', id: base }, L);
    assert.equal(old.legacy, true);
    assert.equal(old.base, base);
    assert.equal(old.look.base, base);
    const n = A.normalizeAppearance({ base, seed: 123, paint: { plain: true, marks: [[6, 1, 2, 3, 4, '#ABCDEF']] } }, L);
    assert.equal(n.base, base);
    assert.equal(Object.hasOwn(n, 'seed'), false);
    const msg = A.makeLookMessage(n, L);
    assert.ok(msg.id === 'mo' || msg.id === 'nuo');
    assert.equal(msg.appearance.base, base);
    assert.deepEqual(Object.keys(msg.appearance), WIRE);
    const parsed = A.parseRemoteLook(msg, L);
    assert.equal(parsed.legacy, false);
    assert.equal(parsed.look.base, base);
    assert.equal(A.parseRemoteLook({ t: 'look', id: base, appearance: msg.appearance }, L), null);
  }

  const storage = fakeStorage({
    [A.STORAGE_KEY]: JSON.stringify({
      v: 1,
      me: { base: 'xian' },
      mate: { base: 'ha' },
      presets: [{ id: 'p1', name: '旧暹罗', look: { base: 'xian' } }, { id: 'p2', name: '萨摩', look: 'sa' }],
    }),
  });
  const store = A.createStore({ CatLooks: L, storage });
  assert.equal(store.get('me').base, 'xianluo');
  assert.equal(store.get('mate').base, 'ha');
  assert.deepEqual(store.listPresets().map((p) => p.look.base), ['xianluo', 'sa']);
  assert.equal(store.trySet('me', 'sa').ok, true);
  assert.equal(A.createStore({ CatLooks: L, storage }).get('me').base, 'sa');
});

test('dog hand-paint coatPaint and long chunks reassemble exactly over dog base looks', () => {
  const L = loadLooks();
  const small = { plain: false, marks: [[0, -4, 12, 1, 6, '#102030'], [5, 0, -18, -2, 8, '#a1b2c3'], [6, 3, -25, 0, 3, 'erase']] };
  const cur = A.normalizeAppearance({ base: 'ha', fur: '#5b6678', accent: '#f4f1ea' }, L);
  const paintMsg = A.makeCoatPaintMessage({ ...cur, paint: small }, L);
  assert.equal(paintMsg.t, 'coatPaint');
  assert.ok(paintMsg.id === 'mo' || paintMsg.id === 'nuo');
  assert.equal(paintMsg.appearance.base, 'ha');
  const applied = A.parseRemoteCoatPaint(paintMsg, cur, L);
  assert.equal(applied.base, 'ha');
  assert.deepEqual(plain(applied.paint), small);
  assert.equal(A.parseRemoteCoatPaint(paintMsg, A.normalizeAppearance({ base: 'sa' }, L), L), null, 'paint never lands on another breed');

  const marks = Array.from({ length: 320 }, (_, i) => [i % 7, (i % 21) - 10, (i % 15) * 2 - 12, 0, 4.25, '#12ab34']);
  const look = A.normalizeAppearance({ base: 'sa', paint: { plain: true, marks } }, L);
  const chunks = A.makeCoatPaintChunks(look, L, { maxBytes: 1800 });
  assert.ok(chunks.length > 1);
  for (const c of chunks) {
    assert.equal(c.t, 'coatPaintChunk');
    assert.ok(c.id === 'mo' || c.id === 'nuo');
    assert.equal(c.appearance.base, 'sa');
    assert.ok(Buffer.byteLength(JSON.stringify(c), 'utf8') <= A.LOOK_PACKET_MAX_BYTES);
  }
  const rx = A.createLookReceiver({ CatLooks: L });
  const baseLook = rx.accept(A.makeLookMessage(look, L), null).look;
  let full = null;
  for (const c of chunks) {
    const r = rx.accept(c, baseLook);
    if (r) full = r.look;
  }
  assert.ok(full, 'final dog chunk returns full look');
  assert.equal(full.base, 'sa');
  assert.equal(A.sameLook(full, look), true);
});

test('golden, dachshund and beagle persist, sync via v1 wire and hand-paint on their own dog base', () => {
  const L = loadLooks();
  const marks = [[0, 2, 8, 1, 5, '#aabbcc'], [2, -3, 5, 0, 4, '#112233'], [5, 0, -12, -1, 6, '#445566'], [6, 1, -20, 0, 3, 'erase']]
    .concat(Array.from({ length: 160 }, (_, i) => [i % 7, (i % 21) - 10, (i % 15) * 2 - 12, 0, 4.25, '#12ab34']));
  for (const [base, kind] of [['golden', 30], ['dachshund', 31], ['beagle', 32]]) {
    assert.equal(A.isBreedId(base, L), true);
    assert.equal(L.dog(base), true);
    assert.equal(L.coat(base).kind, kind);
    // Newer dogs have no legacy id of their own, but old peers can still receive a safe
    // cat-shaped fallback wrapper; a lone old-style {t:'look',id:<new dog>} is accepted as legacy.
    assert.equal(A.fallbackLookId(base), 'nuo');
    const old = A.parseRemoteLook({ t: 'look', id: base }, L);
    assert.equal(old.legacy, true);
    assert.equal(old.base, base);
    assert.equal(old.look.base, base);
    const painted = { base, paint: { plain: true, marks }, seed: 42 };
    const n = A.normalizeAppearance(painted, L);
    assert.equal(n.base, base);
    assert.equal(Object.hasOwn(n, 'seed'), false);
    assert.deepEqual(plain(n.paint), painted.paint);
    const msg = A.makeLookMessage(n, L);
    assert.equal(msg.t, 'look');
    assert.equal(msg.id, 'nuo');
    assert.deepEqual(Object.keys(msg.appearance), WIRE);
    assert.equal(msg.appearance.v, 1);
    assert.equal(msg.appearance.base, base);
    const parsed = A.parseRemoteLook(msg, L);
    assert.equal(parsed.legacy, false);
    assert.equal(parsed.base, base);
    assert.equal(A.fallbackLookId(base), 'nuo');
    const paintMsg = A.makeCoatPaintMessage({ ...n, paint: painted.paint }, L);
    assert.equal(paintMsg.t, 'coatPaint');
    assert.equal(paintMsg.appearance.base, base);
    assert.equal(paintMsg.id, 'nuo');
    const applied = A.parseRemoteCoatPaint(paintMsg, n, L);
    assert.equal(applied.base, base);
    assert.deepEqual(plain(applied.paint), painted.paint);
    // A multi-chunk hand-paint overlay rides on exactly the new dog base and reassembles.
    const chunks = A.makeCoatPaintChunks(n, L, { maxBytes: 1800 });
    assert.ok(chunks.length > 1);
    for (const c of chunks) {
      assert.equal(c.t, 'coatPaintChunk');
      assert.equal(c.id, 'nuo');
      assert.equal(c.appearance.base, base);
      assert.ok(Buffer.byteLength(JSON.stringify(c), 'utf8') <= A.LOOK_PACKET_MAX_BYTES);
    }
    const rx = A.createLookReceiver({ CatLooks: L });
    const rxBase = rx.accept(A.makeLookMessage(n, L), null);
    let full = null;
    for (const c of chunks) {
      const r = rx.accept(c, rxBase.look);
      if (r) full = r.look;
    }
    assert.ok(full);
    assert.equal(full.base, base);
    assert.deepEqual(plain(full.paint), painted.paint);
  }
  const storage = fakeStorage({
    [A.STORAGE_KEY]: JSON.stringify({
      v: 1,
      me: { base: 'golden' },
      mate: { base: 'dachshund' },
      presets: [{ id: 'p1', name: '比格', look: { base: 'beagle' } }],
    }),
  });
  const store = A.createStore({ CatLooks: L, storage });
  assert.equal(store.get('me').base, 'golden');
  assert.equal(store.get('mate').base, 'dachshund');
  assert.deepEqual(store.listPresets().map((p) => p.look.base), ['beagle']);
  for (const base of ['golden', 'dachshund', 'beagle']) {
    assert.equal(store.trySet('me', base).ok, true);
    assert.equal(A.createStore({ CatLooks: L, storage }).get('me').base, base);
  }
});
