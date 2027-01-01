(function () {
  'use strict';

  // CatLooks: 10 original cat presets (including the original mo / nuo) plus five custom slots.
  // Public normalised data is plain JSON: { base, fur, accent, eye, body, pupil, fluff } plus optional keys
  // `seed` and `paint`. nainiu / sanhua default to the fixed standard coat (coat.standard === true, no seed);
  // only a legacy explicit integer seed 0..65535 (old saves or old builds) keeps the old random coat.
  // `paint` is the saved hand-painted overlay: { plain, marks: [[part, x, y, z, radius, color], ...] }.
  const { slim, fat } = window.CatPose.BUILD;
  const EDGE = '#fbfaf6';
  const SLOTS = ['custom-me', 'custom-mate', 'custom-peer', 'custom-preview', 'custom-paint'];
  // Local painting has no point-count ceiling: the whole overlay is still strictly validated
  // (coordinates, radius, part, colour), and only remote reassembly is bounded.
  const PAINT_MAX_MARKS = null;
  const PAINT_PART_MAX = 6;
  const PAINT_COORD_LIMIT = 256;
  const PAINT_RADIUS_MIN = 1;
  const PAINT_RADIUS_MAX = 32;
  const PAINT_KEYS = ['plain', 'marks'];
  const DEFAULT_BASE = 'mo';
  const DEFAULT_SLOT_BASE = 'bai';

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const mix = (a, b, t) => a + (b - a) * t;
  const mixArr = (a, b, t) => a.map((v, i) => mix(v, b[i], t));

  function hexColor(v, fallback) {
    if (typeof v !== 'string') return fallback;
    const s = v.trim().toLowerCase();
    if (/^#[0-9a-f]{6}$/.test(s)) return s;
    if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
    return fallback;
  }
  function rgb(hex) { return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); }
  function toHex(c) { return '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join(''); }
  function mixHex(a, b, t) { const ca = rgb(a), cb = rgb(b); return toHex(ca.map((v, i) => mix(v, cb[i], t))); }
  function shade(hex, k) { return toHex(rgb(hex).map((v) => v * k)); }

  function unit(v, fallback) {
    if (v === null || v === undefined || typeof v === 'boolean' || v === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, 0, 1) : fallback;
  }
  const hasPatternSeed = (base) => base === 'nainiu' || base === 'sanhua';

  // Only an explicit legacy integer seed 0..65535 (old saves / old builds) keeps the old random
  // coat. Everything else -- missing, null, strings, floats, out of range -- means the new fixed
  // standard coat, so no `seed` key is ever written for fresh data.
  function explicitSeed(v) {
    return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 65535 ? v : null;
  }

  const quant2 = (v) => Math.round(v * 100) / 100;

  // Strict hand-paint validation. Anything malformed rejects the WHOLE overlay (null) instead of
  // being clipped, so a corrupt save can never half-paint a cat. Values are quantised to 2 decimals
  // and deep-copied, colours stored lowercase.
  function normalizePaint(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    for (const k of Object.keys(raw)) if (!PAINT_KEYS.includes(k)) return null;
    const plain = raw.plain === undefined ? false : raw.plain;
    if (typeof plain !== 'boolean') return null;
    const marks = raw.marks;
    if (!Array.isArray(marks)) return null;
    if (PAINT_MAX_MARKS !== null && marks.length > PAINT_MAX_MARKS) return null;
    const out = [];
    for (const m of marks) {
      if (!Array.isArray(m) || m.length !== 6) return null;
      const part = m[0];
      if (typeof part !== 'number' || !Number.isInteger(part) || part < 0 || part > PAINT_PART_MAX) return null;
      const xyz = [];
      for (let i = 1; i <= 3; i++) {
        const v = m[i];
        if (typeof v !== 'number' || !Number.isFinite(v)) return null;
        const q = quant2(v);
        if (q < -PAINT_COORD_LIMIT || q > PAINT_COORD_LIMIT) return null;
        xyz.push(q);
      }
      const radius = m[4];
      if (typeof radius !== 'number' || !Number.isFinite(radius)) return null;
      const qr = quant2(radius);
      if (qr < PAINT_RADIUS_MIN || qr > PAINT_RADIUS_MAX) return null;
      const color = m[5];
      let col;
      if (color === 'erase') col = 'erase';
      else if (typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color)) col = color.toLowerCase();
      else return null;
      out.push([part, xyz[0], xyz[1], xyz[2], qr, col]);
    }
    if (out.length === 0 && plain !== true) return null;
    return { plain, marks: out };
  }

  function clonePaint(p) {
    return p ? { plain: p.plain, marks: p.marks.map((m) => m.slice()) } : null;
  }

  // Breed shape tweaks are layered on top of the body-blended build so the body slider still works.
  // `body` 0 -> slim, 1 -> fat; mo (body 0) and nuo (body 1) therefore keep their exact original skeleton.
  // `pupil` is the hollow circle-ring size (0..1); `eyeSize` selects the base ring of mo (1) or nuo (1.06),
  // so pupil 0.5 (the default everywhere) reproduces the original two circle sizes.
  const PRESETS = [
    {
      id: 'mo', name: '黑猫', voice: 1.05, dot: '#0a0a0b', kind: 0, tabby: 0,
      fur: '#060607', accent: '#48484e', eye: '#f0b63a', body: 0, pupil: 0.5, fluff: 0,
      rim: '#48484e', eyeSize: 1, eyeW: 0.74, shape: {}, original: true,
    },
    {
      id: 'nuo', name: '大橘', voice: 0.84, heavy: 1, dot: '#f2963a', kind: 1, tabby: 7,
      fur: '#f2963a', accent: '#d5741f', eye: '#2b1609', body: 1, pupil: 0.5, fluff: 0,
      rim: '#b9621c', eyeSize: 1.06, eyeW: 0.95, shape: {}, original: true,
    },
    {
      id: 'bai', name: '白猫', voice: 1.12, kind: 20, tabby: 32,
      fur: '#f6f4ee', accent: '#f0b9b4', eye: '#2b78d8', body: 0.28, pupil: 0.5, fluff: 0.25,
      inner: '#f3b7bd', nose: '#e58f96', rim: '#c8c2ba', eyeSize: 1, eyeW: 0.82,
      shade: 0.85, blush: '#f2b8c6', blushed: 0.28,
      shape: { earLen: 1.03 },
      whiskers: ['#ffffff', 'rgba(110,100,98,0.45)'],
    },
    {
      id: 'nainiu', name: '奶牛', voice: 0.95, kind: 21, tabby: 32,
      fur: '#f5f3ee', accent: '#1e1e24', eye: '#c08b24', body: 0.38, pupil: 0.5, fluff: 0.2,
      nose: '#e89198', rim: '#55535c', eyeSize: 1.06, eyeW: 0.9,
      shade: 0.7, pale: '#f5f3ee',
      shape: { skullScale: [1.02, 1.02, 1] },
      whiskers: ['#ffffff', 'rgba(40,38,44,0.5)'],
    },
    {
      id: 'sanhua', name: '三花', voice: 1.0, kind: 22, tabby: 32,
      fur: '#f7f2e8', accent: '#d9762b', eye: '#6f9a2e', body: 0.4, pupil: 0.5, fluff: 0.4,
      third: '#2d2624', nose: '#e58d92', rim: '#8a7a6d', eyeSize: 1, eyeW: 0.95,
      shade: 0.75,
      shape: { skullScale: [1.03, 1.02, 1], plume: 0.5 },
      whiskers: ['#fffaf2', 'rgba(80,62,52,0.4)'],
    },
    {
      id: 'lihua', name: '狸花', voice: 1.02, kind: 23, tabby: 32,
      fur: '#8b7355', accent: '#2e261e', eye: '#b8d13e', body: 0.26, pupil: 0.5, fluff: 0.15,
      inner: '#c9968b', nose: '#6b443c', rim: '#3b2f24', eyeSize: 1.06, eyeW: 0.95,
      shade: 0.85,
      shape: { skullScale: [1.0, 0.97, 1.03], earLen: 1.08, earShape: [10.2, 1.05, 1.55, 1], tailScale: 0.94 },
      whiskers: ['#efe6d8', 'rgba(40,32,24,0.55)'],
    },
    {
      id: 'lan', name: '蓝猫', voice: 0.78, kind: 24, tabby: 32,
      fur: '#7b8799', accent: '#586273', eye: '#e2952b', body: 0.72, pupil: 0.5, fluff: 0.55,
      inner: '#a9878e', nose: '#3a3540', rim: '#4b5363', eyeSize: 1, eyeW: 0.95,
      shade: 0.9, plump: true,
      shape: {
        skullScale: [1.07, 1.04, 1.02], earLen: 0.86, ear: [10.4, 8.0, -1.6],
        earShape: [10.6, 2.6, 1.2, 1], cheek: [12.2, -5.2, 9.4, 3], tailScale: 1.12, plume: 0.8,
      },
      whiskers: ['#d5dbe4', 'rgba(48,54,66,0.45)'],
    },
    {
      id: 'buou', name: '布偶', voice: 0.92, kind: 25, tabby: 32,
      fur: '#f2ece1', accent: '#5b463c', eye: '#2688e8', body: 0.6, pupil: 0.5, fluff: 0.85,
      pale: '#fbf8f2', inner: '#e7b9b6', nose: '#e59aa2', rim: '#9d8b7e', eyeSize: 1.06, eyeW: 1.0,
      shade: 0.8, blush: '#f2b4c0', blushed: 0.24,
      shape: {
        skullScale: [1.06, 1.04, 1.02], cheek: [13.5, -6.5, 11.5, 5], plume: 2.6,
        earShape: [10.4, 1.5, 1.3, 1], tailScale: 1.05,
      },
      whiskers: ['#ffffff', 'rgba(110,90,80,0.4)'],
    },
    {
      id: 'xianluo', name: '暹罗', voice: 1.2, kind: 26, tabby: 32,
      fur: '#e8d7b9', accent: '#3a2b28', eye: '#1f8fe0', body: 0.06, pupil: 0.5, fluff: 0.1,
      pale: '#f3e8d2', inner: '#5c4340', nose: '#352723', rim: '#6d584b', eyeSize: 1, eyeW: 0.9,
      shade: 0.8,
      shape: {
        skullScale: [1.0, 1.05, 1.0], ear: [11.6, 7.2, -1.6], earLen: 1.16,
        earShape: [10.6, 1.0, 1.5, 1], eyeAt: [0.43, -0.08],
      },
      whiskers: ['#f4ecdc', 'rgba(58,43,40,0.5)'],
    },
    {
      id: 'jubai', name: '橘白', voice: 0.88, kind: 27, tabby: 32,
      fur: '#f08a32', accent: '#fbf8f2', eye: '#8fb32a', body: 0.42, pupil: 0.5, fluff: 0.3,
      inner: '#f3b2ad', nose: '#e48488', rim: '#b85c1b', eyeSize: 1.06, eyeW: 0.95,
      shade: 0.8,
      shape: { skullScale: [1.02, 1.02, 1], plume: 0.5 },
      whiskers: ['#ffffff', 'rgba(120,66,28,0.4)'],
    },
  ];

  const presetById = new Map(PRESETS.map((p) => [p.id, p]));
  const isPresetId = (id) => typeof id === 'string' && presetById.has(id);

  function aheadOf(b) {
    return b.long ? Math.max(0, Math.round(1.2 * (b.long + (b.snout ? b.snout[1] + b.snout[2] * 0.9 - 25.2 : b.skull[2] - 18.2)))) : 0;
  }

  function computeBuild(bodyVal, shape) {
    const t = clamp(bodyVal, 0, 1), s = shape || {};
    const b = {
      pel: mix(slim.pel, fat.pel, t),
      che: mix(slim.che, fat.che, t),
      neck: mix(slim.neck, fat.neck, t),
      leg: mix(slim.leg, fat.leg, t),
      paw: mix(slim.paw, fat.paw, t),
      wide: mix(slim.wide, fat.wide, t),
      girth: mix(slim.girth || 1, fat.girth || 1, t),
      belly: mixArr(slim.belly, fat.belly, t),
      tail: mixArr(slim.tail, fat.tail, t).map((v, i) => v * (i < 2 ? (s.tailScale || 1) : 1)),
      skull: mixArr(slim.skull, fat.skull, t).map((v, i) => v * ((s.skullScale && s.skullScale[i]) || 1)),
      ear: (s.ear || mixArr(slim.ear, fat.ear, t)).slice(),
      earLen: (s.earLen !== undefined ? s.earLen : mix(slim.earLen, fat.earLen, t)),
      earShape: (s.earShape || mixArr(slim.earShape, fat.earShape, t)).slice(),
      cheek: (s.cheek || mixArr(slim.cheek, fat.cheek, t)).slice(),
      head: mixArr(slim.head, fat.head, t),
    };
    if (s.plume) b.plume = s.plume;
    if (s.eyeAt) b.eyeAt = s.eyeAt.slice();
    if (s.snout) b.snout = s.snout.slice();
    if (s.puff) b.puff = s.puff.slice();
    b.ahead = aheadOf(b);
    return b;
  }

  // Presets expose independent build objects (original mo/nuo values unchanged).
  function updateBuild(target, next) {
    for (const k of Object.keys(target)) delete target[k];
    for (const k of Object.keys(next)) target[k] = Array.isArray(next[k]) ? next[k].slice() : next[k];
    return target;
  }

  function defaultsFor(baseId) {
    const p = presetById.get(baseId) || presetById.get(DEFAULT_BASE);
    return { base: p.id, fur: p.fur, accent: p.accent, eye: p.eye, body: p.body, pupil: p.pupil, fluff: p.fluff };
  }

  // Shallow copy of normalised fields with the (nested) paint overlay deep-copied.
  function copyNorm(n) {
    const out = { ...n };
    if (n.paint) out.paint = clonePaint(n.paint);
    return out;
  }

  function baseFromString(str, fallback) {
    if (isPresetId(str)) return str;
    return fallback;
  }

  function normalize(raw) {
    if (typeof raw === 'string') {
      const base = baseFromString(raw, DEFAULT_BASE);
      return defaultsFor(base);
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return defaultsFor(DEFAULT_BASE);
    const base = baseFromString(raw.base, DEFAULT_BASE);
    const d = defaultsFor(base);
    const out = {
      base,
      fur: hexColor(raw.fur, d.fur),
      accent: hexColor(raw.accent, d.accent),
      eye: hexColor(raw.eye, d.eye),
      body: unit(raw.body, d.body),
      pupil: unit(raw.pupil, d.pupil),
      fluff: unit(raw.fluff, d.fluff),
    };
    // New default is the fixed standard coat: nainiu / sanhua keep exactly 7 keys unless an old
    // save or old peer supplied an explicit integer seed, which is preserved for compatibility.
    if (hasPatternSeed(base)) {
      const seed = explicitSeed(raw.seed);
      if (seed !== null) out.seed = seed;
    }
    const paint = normalizePaint(raw.paint);
    if (paint) out.paint = paint;
    return out;
  }

  // Shader coat description: presets and custom slots share ONE path so install('custom-me', ...)
  // matches the preset look, mo/nuo stay visually close to the original, and every cat uses hollow circle eyes.
  function makeCoat(norm, preset, opts = {}) {
    const p = preset || presetById.get(norm.base) || presetById.get(DEFAULT_BASE);
    const eyeSize = p.eyeSize || 1;
    const c = {
      kind: p.kind,
      fur: norm.fur,
      accent: norm.accent,
      eye: norm.eye,
      pupil: norm.pupil,
      fluff: norm.fluff,
      stripes: opts.stripes !== undefined ? clamp(opts.stripes, 0, 2) : 1,
      look: [0, p.eyeW || 0.85, eyeSize], // uEyeKind.x = 0: original hollow circle ring (blink / squint / expressions preserved)
      rim: p.rim || mixHex(shade(norm.fur, 0.6), norm.accent, 0.2),
      edge: EDGE,
      tabby: p.tabby === undefined ? 32 : p.tabby,
      nose: p.nose || '#3a2c2c',
      noseSize: [0.82, 0.78],
      bead: 1.0,
      noseAt: -0.3,
      third: p.id === 'sanhua' ? (p.third || '#2d2624') : p.id === 'jubai' ? shade(norm.fur, 0.72) : (p.third || shade(norm.fur, 0.75)),
      pale: p.pale || (p.id === 'lihua' ? mixHex(norm.fur, '#f6ecd8', 0.58) : mixHex(norm.fur, '#fffaf0', 0.5)),
      shade: p.shade === undefined ? 0.8 : p.shade,
    };
    if (p.inner) c.inner = p.inner;
    if (p.id === 'mo') { c.tabby = 0; c.shade = 0; }
    if (p.id === 'nuo') {
      c.tabby = 7;
      c.stripe = norm.accent;
    }
    if (p.id === 'lihua') c.third = norm.accent;
    if (hasPatternSeed(p.id)) {
      const seed = explicitSeed(norm.seed);
      if (seed === null) c.standard = true; // fixed standard coat, no seed key at all
      else c.seed = seed;
    }
    const paint = normalizePaint(norm.paint);
    if (paint) c.paint = paint;
    if (p.blush) { c.blush = p.blush; c.blushed = p.blushed || 0.25; }
    if (p.whiskers) c.whiskers = p.whiskers.slice();
    return c;
  }

  // Build static preset list and lookup. Only the 10 presets belong to LIST.
  const LIST = [];
  const byId = new Map();
  for (const p of PRESETS) {
    const norm = defaultsFor(p.id);
    const entry = {
      id: p.id, name: p.name, kind: 'cat', dot: p.dot || p.fur, voice: p.voice,
      build: computeBuild(p.body, p.shape),
      coat: makeCoat(norm, p, { custom: false }),
      params: norm,
    };
    if (p.heavy !== undefined) entry.heavy = p.heavy;
    LIST.push(entry);
    byId.set(p.id, entry);
  }
  // Lookui / main.js expect frozen reference equality only for values; keep builds live-mutable on install.
  // Also give preset builds ahead computed with the exact legacy formula (mo/nuo skull[2] = 18.2/19 -> 0).

  function presetOfNorm(norm) { return presetById.get(norm.base) || presetById.get(DEFAULT_BASE); }

  function initSlot(slot) {
    const base = byId.get(slot) && byId.get(slot).params ? byId.get(slot).params.base : DEFAULT_SLOT_BASE;
    const norm = defaultsFor(base);
    const p = presetById.get(base);
    const entry = {
      id: slot, name: p.name, kind: 'cat', dot: norm.fur, voice: p.voice,
      build: computeBuild(norm.body, p.shape),
      coat: makeCoat(norm, p),
      params: { ...norm },
      custom: true, stripes: 1, rev: 0,
    };
    if (p.heavy !== undefined) entry.heavy = p.heavy;
    byId.set(slot, entry);
    return entry;
  }
  for (const slot of SLOTS) initSlot(slot);

  const of = (id) => {
    if (typeof id === 'string' && byId.has(id)) return byId.get(id);
    return byId.get(DEFAULT_BASE);
  };

  function install(slot, raw) {
    if (typeof slot !== 'string' || !slot || isPresetId(slot)) throw new TypeError('CatLooks.install slot must be a custom slot id');
    if (!SLOTS.includes(slot) && !slot.startsWith('custom-')) throw new TypeError('Unknown CatLooks custom slot: ' + slot);
    let entry = byId.get(slot);
    if (!entry || !entry.custom) entry = initSlot(slot);

    let normRaw = raw;
    if (typeof raw === 'string' && byId.has(raw) && byId.get(raw).custom) normRaw = byId.get(raw).params;
    const fallbackBase = raw && typeof raw === 'object' && raw.base === undefined ? entry.params.base : DEFAULT_BASE;
    if (normRaw && typeof normRaw === 'object' && (normRaw.base === undefined || normRaw.base === '')) {
      normRaw = { ...normRaw, base: fallbackBase };
    }
    const norm = normalize(normRaw);
    const p = presetById.get(norm.base);
    const stripesVal = raw && typeof raw === 'object' && raw.stripes !== undefined && Number.isFinite(Number(raw.stripes))
      ? clamp(Number(raw.stripes), 0, 2) : entry.stripes || 1;

    // In-place updates keep main.js's cached c.look / c.look.build and renderer's coat reference live.
    entry.params = copyNorm(norm);
    entry.name = p.name;
    entry.voice = p.voice;
    entry.dot = norm.fur;
    if (p.heavy !== undefined) entry.heavy = p.heavy; else delete entry.heavy;
    updateBuild(entry.build, computeBuild(norm.body, p.shape));
    const nextCoat = makeCoat(norm, p, { stripes: stripesVal });
    for (const k of Object.keys(entry.coat)) delete entry.coat[k];
    Object.assign(entry.coat, nextCoat);
    entry.stripes = stripesVal;
    entry.rev = (entry.rev || 0) + 1;

    return copyNorm(norm);
  }

  function paramsOf(ref) {
    if (ref && typeof ref === 'object' && !Array.isArray(ref)) return normalize(ref);
    if (typeof ref === 'string' && byId.has(ref) && byId.get(ref).params) return copyNorm(byId.get(ref).params);
    return normalize(typeof ref === 'string' ? ref : undefined);
  }

  function coatOf(q) {
    if (q && typeof q === 'object') {
      if (q.coat && q.build) return q.coat;
      // A normalised appearance object ({base,fur,accent,...}) can also be passed straight to renderer.coat().
      if (typeof q.base === 'string' && q.kind === undefined) {
        const norm = normalize(q);
        return makeCoat(norm, presetOfNorm(norm));
      }
      return q;
    }
    return of(q).coat;
  }

  window.CatLooks = {
    LIST,
    SLOTS: SLOTS.slice(),
    of,
    has: (id) => typeof id === 'string' && byId.has(id),
    build: (id) => (id && typeof id === 'object' && id.build ? id.build : of(typeof id === 'string' ? id : undefined).build),
    coat: coatOf,
    normalize,
    install,
    params: paramsOf,
    normalizePaint,
    clonePaint,
    copyNorm,
    PAINT_LIMITS: Object.freeze({
      maxMarks: PAINT_MAX_MARKS,
      maxPart: PAINT_PART_MAX,
      coordLimit: PAINT_COORD_LIMIT,
      radiusMin: PAINT_RADIUS_MIN,
      radiusMax: PAINT_RADIUS_MAX,
    }),
    dog: () => false,
  };
})();
