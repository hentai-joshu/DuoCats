(function () {
  'use strict';

  // CatLooks: 10 original cat presets (including the original mo / nuo), two original dog presets
  // (ha husky / sa samoyed) plus five custom slots. Upstream legacy `xian` is an input-only alias
  // for `xianluo` and is never added as a duplicate preset.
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
  const BASE_ALIAS = Object.freeze({ xian: 'xianluo' });
  const canonicalBase = (id) => (typeof id === 'string' && BASE_ALIAS[id] ? BASE_ALIAS[id] : id);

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
    {
      // Original procedural husky: slate saddle + pale heart mask (uCoat 7). accent is the
      // pale mask colour so the secondary-colour control edits real markings.
      id: 'ha', name: '哈士奇', species: 'dog', voice: 0.82, kind: 7, tabby: 32,
      dot: '#5b6678', fur: '#5b6678', accent: '#f4f1ea', eye: '#74b9e8', body: 0.32, pupil: 0.5, fluff: 0.42,
      inner: '#8d7a7f', nose: '#191b20', rim: '#3d4656', eyeSize: 1, eyeW: 0.92,
      shade: 0.86, bead: 1.15, smile: 0.94,
      shape: {
        ear: [11.9, 8, -3.4], earLen: 0.68, earShape: [10.1, 3.1, 1.1, 1], earFlat: [0.72, 0.19, 3.5],
        cheek: [12, -5.3, 9.6, 3.2], eyeAt: [0.46, 0.08], snout: [-5.9, 20.6, 7.45, 1.05],
        long: 4.4, low: -3.2, stance: 1.06, bend: [0.42, 0.72], shank: 0.91, toes: 4.9, stride: 1.08,
        tailAdd: [-0.78, -0.24, 0.94], plume: 1.55,
        lean: { pel: 0.95, che: 1.1, neck: 13.3, leg: 1.03, paw: 6.05, wide: 1.03, girth: 1.01,
          belly: [0, 0, 5], tail: [6.1, 4.1, 6.1], skull: [20.3, 17.3, 18.1], head: [1, 1.4] },
        stout: { pel: 1.34, che: 1.32, neck: 16, leg: 1.16, paw: 7, wide: 1.28, girth: 1.32,
          belly: [-3, 1, 18], tail: [7.6, 5.6, 5.8], skull: [22.7, 18.7, 19.2], head: [2, 2.3] },
      },
    },
    {
      // Original procedural samoyed: cream/ivory double coat (uCoat 12), rounder skull, small
      // triangle ears, full plume and a shorter broad muzzle.
      id: 'sa', name: '萨摩耶', species: 'dog', voice: 1.08, heavy: 0.25, kind: 12, tabby: 32,
      dot: '#f4f0e8', fur: '#f7f4ed', accent: '#e4ddd1', eye: '#2b2420', body: 0.58, pupil: 0.5, fluff: 0.82,
      inner: '#e8bbb7', nose: '#211c1d', rim: '#b8ada0', eyeSize: 1.06, eyeW: 0.95,
      shade: 0.74, bead: 1.17, smile: 1.14,
      shape: {
        ear: [14.3, 8.6, -3.1], earLen: 0.59, earShape: [10.3, 4, 1.1, 1], earFlat: [0.81, 0.35, 4.4],
        cheek: [14.2, -6.4, 12.2, 4.6], eyeAt: [0.44, 0.07], snout: [-5.9, 19.2, 8.15, 1.05],
        long: 2.8, stance: 1.06, bend: [0.55, 0.76], shank: 1.04, toes: 4.1, stride: 0.91,
        tailAdd: [0.28, 1.97, 0.64], plume: 2.95,
        lean: { pel: 1.02, che: 1.19, neck: 16.5, leg: 1.09, paw: 6.45, wide: 1.08, girth: 1.08,
          belly: [-1, 0, 9], tail: [6.8, 5.1, 6.3], skull: [22.2, 18.1, 18.4], head: [1.6, 1.6] },
        stout: { pel: 1.42, che: 1.42, neck: 19.5, leg: 1.23, paw: 7.55, wide: 1.35, girth: 1.42,
          belly: [-3, 1, 21], tail: [8.3, 6.5, 6], skull: [24.6, 19.6, 19.6], head: [3, 2.8] },
      },
    },
    {
      // Original golden retriever: warm golden coat (uCoat 30) with deep-gold dropped ears,
      // a broad pale muzzle and chest, and a feathered plume tail. `third` is the ear shade.
      id: 'golden', name: '金毛', species: 'dog', voice: 0.78, heavy: 0.42, kind: 30, tabby: 32,
      dot: '#d6a04e', fur: '#d6a04e', accent: '#9a6325', pale: '#f7e3b5', eye: '#3a281c', body: 0.48, pupil: 0.5, fluff: 0.78,
      inner: '#e4b5a5', nose: '#241b17', rim: '#8f5f2f', eyeSize: 1, eyeW: 0.94,
      shade: 0.8, bead: 1.18, smile: 1.32,
      shape: {
        ear: [20.5, 9, 4], earShape: [8.6, 6.6, 1, 1], earFlat: [0.69, 1.65, 2.8],
        earHang: [4.8, -14, 2.5], earWeight: 0.55, cheek: [15.2, -6.2, 12.4, 4.2], eyeAt: [0.43, 0.07],
        snout: [-5.4, 21.2, 7.7, 1.08],
        long: 2.2, low: 0.8, stance: 1.04, bend: [0.55, 0.78], shank: 1.02, toes: 4.8, stride: 1.02, rump: 10,
        tailAdd: [0.16, 1.4, 0.55], plume: 2.75,
        lean: { pel: 1.04, che: 1.24, neck: 15.8, leg: 1.05, paw: 6.8, wide: 1.12, girth: 1.15,
          belly: [-2, 0, 12], tail: [6.5, 4.7, 6.2], skull: [22.8, 18.9, 19], head: [1.8, 1.5] },
        stout: { pel: 1.48, che: 1.49, neck: 18.8, leg: 1.18, paw: 7.8, wide: 1.38, girth: 1.46,
          belly: [-5, 1, 24], tail: [8, 6, 6], skull: [25.1, 20.4, 20], head: [3, 2.4] },
      },
    },
    {
      // Original dachshund: chocolate coat (uCoat 31) with caramel brows and feet, an
      // exceptionally long low trunk, short legs and long, round, thick hanging ears.
      id: 'dachshund', name: '腊肠犬', species: 'dog', voice: 1.12, kind: 31, tabby: 32,
      dot: '#6b432b', fur: '#6b432b', accent: '#cf9553', eye: '#3a2518', body: 0.36, pupil: 0.5, fluff: 0.38,
      inner: '#caa08f', nose: '#221715', rim: '#4a2c1c', eyeSize: 1.06, eyeW: 0.96,
      shade: 0.8, bead: 1.1, smile: 1.02,
      shape: {
        ear: [18.5, 8.2, 3.6], earShape: [8.5, 7.3, 1, 1], earFlat: [0.68, 1.65, 2.8],
        earHang: [4.9, -17, 2], earWeight: 0.73, cheek: [12.6, -5.8, 10.4, 3.6], eyeAt: [0.44, 0.06],
        snout: [-5, 20, 6.5, 1],
        long: 8.6, low: 8.5, stance: 0.9, bend: [0.55, 0.82], shank: 0.96, toes: 4.2, stride: 0.76, rump: 9,
        tailAdd: [0.7, 0.5, 0.15], plume: 0.65,
        lean: { pel: 0.94, che: 1.03, neck: 13.2, leg: 0.66, paw: 4.9, wide: 0.98, girth: 1,
          belly: [0, 0, 8], tail: [5.2, 3, 5.8], skull: [20.4, 17.4, 18.4], head: [1.2, 0.5] },
        stout: { pel: 1.28, che: 1.28, neck: 15.6, leg: 0.74, paw: 5.6, wide: 1.24, girth: 1.3,
          belly: [-3, 1, 14], tail: [6.6, 4.2, 5.7], skull: [22.4, 18.6, 19.2], head: [2.2, 1.4] },
      },
    },
    {
      // Original beagle: white base (uCoat 32) with warm tan patches, a dark saddle on the
      // back and a white tail tip; compact, medium-short legged, with round hanging ears.
      id: 'beagle', name: '比格犬', species: 'dog', voice: 1.04, heavy: 0.22, kind: 32, tabby: 32,
      dot: '#a86535', fur: '#f8f3e8', accent: '#9a5b2c', third: '#2f2926', eye: '#3b2719', body: 0.42, pupil: 0.5, fluff: 0.4,
      inner: '#dcb3a3', nose: '#1d1817', rim: '#6e4a2e', eyeSize: 1, eyeW: 0.93,
      shade: 0.84, bead: 1.13, smile: 1.1,
      shape: {
        ear: [19.5, 8.5, 3.8], earShape: [9.8, 7.6, 1, 1], earFlat: [0.64, 1.65, 2.8],
        earHang: [5.5, -23, 2], earWeight: 0.91, cheek: [13.6, -6.2, 11.2, 4.2], eyeAt: [0.43, 0.08],
        snout: [-5, 19.8, 7.2, 1.03],
        long: 3, low: 3.4, stance: 1, bend: [0.62, 0.84], shank: 0.97, toes: 4.5, stride: 0.9, rump: 9,
        tailAdd: [0.75, 1.15, 0.12], plume: 0.55,
        lean: { pel: 1, che: 1.16, neck: 14.2, leg: 0.82, paw: 5.8, wide: 1.06, girth: 1.07,
          belly: [-1, 0, 9], tail: [5.8, 3.8, 5.6], skull: [21.2, 18.2, 18.6], head: [1.5, 1] },
        stout: { pel: 1.38, che: 1.38, neck: 17, leg: 0.93, paw: 6.6, wide: 1.3, girth: 1.34,
          belly: [-3, 1, 18], tail: [7.2, 4.8, 5.6], skull: [23.3, 19.4, 19.6], head: [2.6, 2] },
      },
    },
  ];

  const presetById = new Map(PRESETS.map((p) => [p.id, p]));
  const isPresetId = (id) => typeof id === 'string' && presetById.has(canonicalBase(id));
  const entryKind = (p) => (p.species === 'dog' ? 'dog' : 'cat');

  function aheadOf(b) {
    return b.long ? Math.max(0, Math.round(1.2 * (b.long + (b.snout ? b.snout[1] + b.snout[2] * 0.9 - 25.2 : b.skull[2] - 18.2)))) : 0;
  }

  // The slider controls fullness within the breed. No feline proportions enter a dog build.
  function dogBuild(t, { lean, stout, ...fixed }) {
    const b = {};
    for (const [k, v] of Object.entries(fixed)) b[k] = Array.isArray(v) ? v.slice() : v;
    for (const [k, v] of Object.entries(lean)) {
      b[k] = Array.isArray(v) ? mixArr(v, stout[k], t) : mix(v, stout[k], t);
    }
    b.ahead = aheadOf(b);
    return b;
  }

  function computeBuild(bodyVal, preset) {
    const shape = preset.shape;
    if (preset.species === 'dog') return dogBuild(clamp(bodyVal, 0, 1), shape);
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
    const p = presetById.get(canonicalBase(baseId)) || presetById.get(DEFAULT_BASE);
    return { base: p.id, fur: p.fur, accent: p.accent, eye: p.eye, body: p.body, pupil: p.pupil, fluff: p.fluff };
  }

  // Shallow copy of normalised fields with the (nested) paint overlay deep-copied.
  function copyNorm(n) {
    const out = { ...n };
    if (n.paint) out.paint = clonePaint(n.paint);
    return out;
  }

  function baseFromString(str, fallback) {
    const c = canonicalBase(str);
    if (isPresetId(c)) return c;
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
      pale: p.pale || (p.species === 'dog' ? norm.accent : p.id === 'lihua' ? mixHex(norm.fur, '#f6ecd8', 0.58) : mixHex(norm.fur, '#fffaf0', 0.5)),
      shade: p.shade === undefined ? 0.8 : p.shade,
    };
    if (p.inner) c.inner = p.inner;
    if (p.bead !== undefined) c.bead = p.bead;
    if (p.smile !== undefined) c.smile = p.smile;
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

  // Build static preset list and lookup. The 10 cats + 5 dogs belong to LIST (custom slots do not).
  const LIST = [];
  const byId = new Map();
  for (const p of PRESETS) {
    const norm = defaultsFor(p.id);
    const entry = {
      id: p.id, name: p.name, kind: entryKind(p), dot: p.dot || p.fur, voice: p.voice,
      build: computeBuild(p.body, p),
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
      id: slot, name: p.name, kind: entryKind(p), dot: norm.fur, voice: p.voice,
      build: computeBuild(norm.body, p),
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
    const c = canonicalBase(id);
    if (typeof c === 'string' && byId.has(c)) return byId.get(c);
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
    entry.kind = entryKind(p);
    entry.voice = p.voice;
    entry.dot = norm.fur;
    if (p.heavy !== undefined) entry.heavy = p.heavy; else delete entry.heavy;
    updateBuild(entry.build, computeBuild(norm.body, p));
    const nextCoat = makeCoat(norm, p, { stripes: stripesVal });
    for (const k of Object.keys(entry.coat)) delete entry.coat[k];
    Object.assign(entry.coat, nextCoat);
    entry.stripes = stripesVal;
    entry.rev = (entry.rev || 0) + 1;

    return copyNorm(norm);
  }

  function paramsOf(ref) {
    if (ref && typeof ref === 'object' && !Array.isArray(ref)) return normalize(ref);
    const c = canonicalBase(ref);
    if (typeof c === 'string' && byId.has(c) && byId.get(c).params) return copyNorm(byId.get(c).params);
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
    has: (id) => typeof id === 'string' && byId.has(canonicalBase(id)),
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
    dog: (id) => (id && typeof id === 'object' && id.kind ? id.kind : of(id).kind) === 'dog',
  };
})();
