// Cat appearance normalisation, local presets, hand-paint overlay, and look wire/sync helpers.
// Pure logic only (no DOM access), shared by the browser page and Node tests.
// nainiu / sanhua no longer roll random patterns: the default is the fixed standard coat
// (coat.standard === true, no `seed` key). Only a legacy explicit integer seed 0..65535 -- from an
// old save or an old peer -- is preserved, and it is the only thing that still keeps the old coat.
(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CatAppearance = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  const STORAGE_KEY = 'duo-cats.appearance';
  const SLOTS = Object.freeze(['custom-me', 'custom-mate', 'custom-peer', 'custom-preview', 'custom-paint']);
  const MAX_PRESETS = 24;
  const COLOR_RE = /^#[0-9a-f]{6}$/i;
  const UNIT_KEYS = ['body', 'pupil', 'fluff'];
  const COLOR_KEYS = ['fur', 'accent', 'eye'];
  const WIRE_KEYS = ['v', 'base', 'fur', 'accent', 'eye', 'body', 'pupil', 'fluff'];
  const LOOK_KEYS = ['t', 'id', 'appearance', 'patternSeed'];
  const PAINT_KEYS = ['t', 'id', 'appearance', 'patternSeed', 'paint'];
  const SEED_BREEDS = Object.freeze(['nainiu', 'sanhua']);
  const LOOK_ORIGINAL_MAX_POINTS = 256;
  // Leave room for the old WebSocket framing (server.mjs MAX_FRAME is 16 KiB).
  const LOOK_PACKET_MAX_BYTES = 15 * 1024;
  const LOOK_REMOTE_MAX_POINTS = 100000;
  const LOOK_REMOTE_MAX_CHUNKS = 1024;
  const LOOK_CHUNK_TIMEOUT_MS = 15000;
  const TRANSFER_RE = /^[A-Za-z0-9_-]{1,64}$/;
  const CHUNK_KEYS = ['t', 'id', 'appearance', 'patternSeed', 'transfer', 'index', 'total', 'count', 'plain', 'marks'];
  const CHUNK_REQUIRED = ['t', 'id', 'appearance', 'transfer', 'index', 'total', 'count', 'plain', 'marks'];
  // Upstream / older saves used `xian` for the Siamese; local canonical id is `xianluo`.
  const canonicalBase = (id) => (id === 'xian' ? 'xianluo' : id);

  const clamp01 = (v) => Math.min(1, Math.max(0, v));
  const isColor = (v) => typeof v === 'string' && COLOR_RE.test(v);
  const isUnit = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
  const isSeedInt = (v) => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= 65535;
  const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const hasPatternSeed = (base) => base === 'nainiu' || base === 'sanhua';

  let utf8Encoder = null;
  function utf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') {
      if (!utf8Encoder) utf8Encoder = new TextEncoder();
      return utf8Encoder.encode(text).length;
    }
    if (typeof Buffer !== 'undefined' && typeof Buffer.byteLength === 'function') return Buffer.byteLength(text, 'utf8');
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
        const next = text.charCodeAt(i + 1);
        if (next >= 0xdc00 && next <= 0xdfff) { bytes += 4; i++; } else bytes += 3;
      } else bytes += 3;
    }
    return bytes;
  }

  let transferSeq = 0;
  function nextTransferId() {
    transferSeq = (transferSeq + 1) % 1679616;
    return 't' + Date.now().toString(36) + transferSeq.toString(36) + Math.random().toString(36).slice(2, 8);
  }

  // Legacy seed only survives as an explicit integer in range; missing / 0-string / float / out of
  // range all mean the new fixed standard coat, so no `seed` key is ever written for fresh data.
  const legacySeed = (v) => (isSeedInt(v) ? v : null);

  // Only breed presets (plus input alias xian -> xianluo) are valid on the wire.
  // Custom slot ids never are, even though CatLooks.has('custom-*') returns true.
  function isBreedId(id, L) {
    const b = canonicalBase(id);
    return typeof b === 'string' && !!L && Array.isArray(L.LIST) && L.LIST.some((q) => q && q.id === b);
  }

  function firstBreed(L, preferred) {
    if (isBreedId(preferred, L)) return canonicalBase(preferred);
    return L && Array.isArray(L.LIST) && L.LIST[0] ? L.LIST[0].id : 'mo';
  }

  function canonical7(base, fur, accent, eye, body, pupil, fluff) {
    return { base, fur, accent, eye, body, pupil, fluff };
  }

  function clonePaint(p) {
    if (!p) return null;
    return { plain: p.plain === true, marks: p.marks.map((m) => m.slice()) };
  }

  function samePaint(a, b) {
    if (!a || !b) return !a && !b;
    if (a.plain !== b.plain || a.marks.length !== b.marks.length) return false;
    return a.marks.every((m, i) => m.length === b.marks[i].length && m.every((v, j) => v === b.marks[i][j]));
  }

  // CatLooks.normalizePaint is the single strict validator (whole overlay rejected, quantised to
  // 2 decimals, deep-copied). If a look-like object has no validator available, paint is dropped
  // rather than half-validated.
  function paintOf(raw, n, L) {
    const cand = isPlain(raw) && Object.prototype.hasOwnProperty.call(raw, 'paint') ? raw.paint : (n ? n.paint : undefined);
    if (!cand || !L || typeof L.normalizePaint !== 'function') return null;
    const p = L.normalizePaint(cand);
    return p ? clonePaint(p) : null;
  }

  // Local normalisation: delegates breed defaults to CatLooks.normalize, then rebuilds a clean plain
  // object so private/extra fields never survive. Seed is never rolled here (no randomness at all).
  function normalizeAppearance(raw, L) {
    if (!L || typeof L.normalize !== 'function') throw new Error('CatLooks.normalize is required');
    const fallbackBase = firstBreed(L, isPlain(raw) ? canonicalBase(raw.base) : typeof raw === 'string' && isBreedId(raw, L) ? canonicalBase(raw) : undefined);
    let n = null;
    try { n = L.normalize(raw); } catch { n = null; }
    const base = n && isBreedId(n.base, L) ? canonicalBase(n.base) : fallbackBase;
    const d = L.normalize(base);
    const out = canonical7(
      base,
      n && isColor(n.fur) ? n.fur.toLowerCase() : String(d.fur).toLowerCase(),
      n && isColor(n.accent) ? n.accent.toLowerCase() : String(d.accent).toLowerCase(),
      n && isColor(n.eye) ? n.eye.toLowerCase() : String(d.eye).toLowerCase(),
      n && Number.isFinite(n.body) ? clamp01(n.body) : clamp01(d.body),
      n && Number.isFinite(n.pupil) ? clamp01(n.pupil) : clamp01(d.pupil),
      n && Number.isFinite(n.fluff) ? clamp01(n.fluff) : clamp01(d.fluff),
    );
    if (hasPatternSeed(base)) {
      const seed = legacySeed(isPlain(raw) && raw.seed !== undefined ? raw.seed : n && n.seed);
      if (seed !== null) out.seed = seed;
    }
    const paint = paintOf(raw, n, L);
    if (paint) out.paint = paint;
    return out;
  }

  // Strict remote validation: rejects malformed values instead of coercing or
  // clamping them, and accepts ONLY exact {v:1,base,fur,accent,eye,body,pupil,fluff}.
  function parseRemoteAppearance(raw, L) {
    if (!isPlain(raw) || raw.v !== 1) return null;
    const keys = Object.keys(raw);
    if (keys.length !== 8 || keys.some((k) => !WIRE_KEYS.includes(k))) return null;
    if (!isBreedId(raw.base, L)) return null;
    for (const k of COLOR_KEYS) if (!isColor(raw[k])) return null;
    for (const k of UNIT_KEYS) if (!isUnit(raw[k])) return null;
    return {
      v: 1,
      base: canonicalBase(raw.base),
      fur: raw.fur.toLowerCase(),
      accent: raw.accent.toLowerCase(),
      eye: raw.eye.toLowerCase(),
      body: raw.body,
      pupil: raw.pupil,
      fluff: raw.fluff,
    };
  }

  // The legacy look payload: exactly 8 appearance keys. Seed and paint never enter it.
  function toWireAppearance(look, L) {
    const n = normalizeAppearance(look, L);
    return {
      v: 1,
      base: n.base,
      fur: n.fur,
      accent: n.accent,
      eye: n.eye,
      body: n.body,
      pupil: n.pupil,
      fluff: n.fluff,
    };
  }

  // Legacy peers only understand mo (black cat) and nuo (orange cat). Outer id is
  // ALWAYS mo or nuo; the exact breed choice lives in appearance.base. Old peers that do not
  // know a newer breed (including ha/sa) reject that base and keep their current appearance.
  const MO_FALLBACK = new Set(['mo', 'nainiu', 'lihua', 'lan', 'xianluo']);
  function fallbackLookId(base) {
    return MO_FALLBACK.has(canonicalBase(base)) ? 'mo' : 'nuo';
  }

  function makeLookMessage(look, L) {
    const n = normalizeAppearance(look, L);
    const w = toWireAppearance(n, L);
    const msg = { t: 'look', id: fallbackLookId(w.base), appearance: w };
    const seed = legacySeed(n.seed);
    if (hasPatternSeed(w.base) && seed !== null) msg.patternSeed = seed;
    return msg;
  }

  // Second message of one emit: the incremental hand-paint overlay that old builds ignore.
  // Only ever built from already-saved, valid data; shares the exact look payload of `t:'look'`
  // so a peer can prove both describe the same base appearance. Null when there is no paint.
  function makeCoatPaintMessage(look, L) {
    const n = normalizeAppearance(look, L);
    if (!n.paint) return null;
    const msg = makeLookMessage(n, L);
    msg.t = 'coatPaint';
    msg.paint = clonePaint(n.paint);
    return msg;
  }

  function chunkMessage(baseLook, transfer, index, total, count, plain, marks) {
    const msg = {
      t: 'coatPaintChunk',
      id: baseLook.id,
      appearance: { ...baseLook.appearance },
    };
    if (baseLook.patternSeed !== undefined) msg.patternSeed = baseLook.patternSeed;
    msg.transfer = transfer;
    msg.index = index;
    msg.total = total;
    msg.count = count;
    msg.plain = plain;
    msg.marks = marks;
    return msg;
  }

  // Split a saved paint overlay into bounded `coatPaintChunk` frames. Each frame is measured by
  // its exact UTF-8 JSON byte length (including multi-byte characters in any future metadata);
  // marks themselves are copied so callers can never mutate a queued packet.
  function makeCoatPaintChunks(look, L, opts) {
    const o = opts || {};
    const n = normalizeAppearance(look, L);
    if (!n.paint || n.paint.marks.length === 0) return [];
    const marks = n.paint.marks;
    const count = marks.length;
    let maxBytes = o.maxBytes === undefined ? LOOK_PACKET_MAX_BYTES : o.maxBytes;
    if (typeof maxBytes !== 'number' || !Number.isFinite(maxBytes) || maxBytes < 1) throw new RangeError('maxBytes must be positive');
    maxBytes = Math.min(LOOK_PACKET_MAX_BYTES, Math.floor(maxBytes));
    const transfer = o.transfer === undefined ? nextTransferId() : o.transfer;
    if (typeof transfer !== 'string' || !TRANSFER_RE.test(transfer)) throw new RangeError('Invalid transfer id');
    const baseLook = makeLookMessage(n, L);
    const plain = n.paint.plain === true;
    const markBytes = marks.map((m) => utf8Bytes(JSON.stringify(m)));
    // A 12-digit placeholder is at least as long as the real index/total/count fields, so the
    // per-chunk mark budget is conservative for every actual packet.
    const dummy = 999999999999;
    const overhead = utf8Bytes(JSON.stringify(chunkMessage(baseLook, transfer, dummy, dummy, dummy, plain, [])));
    const budget = maxBytes - overhead;
    if (budget <= 0) throw new RangeError('maxBytes too small for a paint chunk');
    const parts = [];
    let start = 0;
    while (start < count) {
      let used = 0;
      let end = start;
      while (end < count) {
        const add = markBytes[end] + (end > start ? 1 : 0);
        if (used + add > budget) break;
        used += add;
        end++;
      }
      if (end === start) throw new RangeError('maxBytes too small for one paint mark');
      parts.push(marks.slice(start, end).map((m) => m.slice()));
      start = end;
    }
    const total = parts.length;
    return parts.map((part, index) => {
      const msg = chunkMessage(baseLook, transfer, index, total, count, plain, part);
      if (utf8Bytes(JSON.stringify(msg)) > maxBytes) throw new Error('Paint chunk exceeded maxBytes');
      return msg;
    });
  }

  // Accepts legacy {t:'look',id} (mo/nuo or breed fallback, including old xian -> xianluo) and v1 appearance
  // messages whose outer id is strictly mo|nuo. Optional outer patternSeed is
  // only valid on nainiu/sanhua; appearance itself stays exact 8 keys.
  function parseRemoteLook(m, L) {
    if (!isPlain(m) || m.t !== 'look') return null;
    const topKeys = Object.keys(m);
    if (topKeys.some((k) => !LOOK_KEYS.includes(k))) return null;
    if (m.appearance === undefined) {
      if (!isBreedId(m.id, L) || m.patternSeed !== undefined) return null;
      const base = canonicalBase(m.id);
      return { base, look: normalizeAppearance(base, L), legacy: true };
    }
    if (m.id !== 'mo' && m.id !== 'nuo') return null;
    const w = parseRemoteAppearance(m.appearance, L);
    if (!w) return null;
    let seed = null;
    if (hasPatternSeed(w.base)) {
      if (m.patternSeed !== undefined) {
        if (!isSeedInt(m.patternSeed)) return null;
        seed = m.patternSeed;
      }
    } else if (m.patternSeed !== undefined) {
      return null;
    }
    const look = canonical7(w.base, w.fur, w.accent, w.eye, w.body, w.pupil, w.fluff);
    if (seed !== null) look.seed = seed;
    return { base: w.base, look, legacy: false };
  }

  // Strict coatPaint receiver: same whitelist as `t:'look'` plus `paint`, and it must describe the
  // exact cat the peer is currently wearing (same base, same 7 values, same seed state), otherwise
  // it is silently dropped so a stale paint can never land on a different cat. The overlay is a
  // delta: it does not change the peer's look, only replaces the paint attached to it, so the paint
  // the peer already carries is deliberately NOT part of the match.
  function parseRemoteCoatPaint(m, currentLook, L) {
    if (!isPlain(m) || m.t !== 'coatPaint') return null;
    const topKeys = Object.keys(m);
    if (topKeys.length !== 5 && topKeys.length !== 4) return null;
    if (topKeys.some((k) => !PAINT_KEYS.includes(k))) return null;
    if (topKeys.length === 5 && m.patternSeed === undefined) return null;
    if (m.id !== 'mo' && m.id !== 'nuo') return null;
    const asLook = { t: 'look', id: m.id, appearance: m.appearance };
    if (m.patternSeed !== undefined) asLook.patternSeed = m.patternSeed;
    const parsed = parseRemoteLook(asLook, L);
    if (!parsed || parsed.legacy) return null;
    if (!isPlain(currentLook) || !sameBaseLook(parsed.look, currentLook)) return null;
    const paint = paintOf(m, null, L);
    if (!paint) return null;
    return { base: parsed.look.base, paint };
  }

  // Stateful receiver for remote look / coatPaint / coatPaintChunk messages. A transfer is
  // assembled off-screen and only returned once every ordered chunk has arrived; any invalid,
  // mismatched, missing, duplicate or timed-out chunk discards the in-flight transfer.
  function createLookReceiver(opts) {
    const o = opts || {};
    const L = o.CatLooks;
    if (!L || typeof L.normalizePaint !== 'function') throw new Error('CatLooks.normalizePaint is required');
    let maxPoints = o.maxPoints === undefined ? LOOK_REMOTE_MAX_POINTS : o.maxPoints;
    if (!Number.isInteger(maxPoints) || maxPoints < 1) throw new RangeError('maxPoints must be a positive integer');
    if (maxPoints > LOOK_REMOTE_MAX_POINTS) maxPoints = LOOK_REMOTE_MAX_POINTS;
    let maxChunks = o.maxChunks === undefined ? LOOK_REMOTE_MAX_CHUNKS : o.maxChunks;
    if (!Number.isInteger(maxChunks) || maxChunks < 1) throw new RangeError('maxChunks must be a positive integer');
    if (maxChunks > LOOK_REMOTE_MAX_CHUNKS) maxChunks = LOOK_REMOTE_MAX_CHUNKS;
    const timeout = o.timeout === undefined ? LOOK_CHUNK_TIMEOUT_MS : o.timeout;
    if (typeof timeout !== 'number' || !Number.isFinite(timeout) || timeout < 0) throw new RangeError('timeout must be a non-negative number');
    const now = typeof o.now === 'function' ? o.now : () => Date.now();
    let pending = null;

    function prune() {
      if (pending && now() >= pending.expiresAt) pending = null;
    }

    function clearIfTransfer(m) {
      if (pending && isPlain(m) && m.t === 'coatPaintChunk' && m.transfer === pending.transfer) pending = null;
    }

    function parseChunk(m) {
      if (!isPlain(m) || m.t !== 'coatPaintChunk') return null;
      const keys = Object.keys(m);
      const hasSeed = Object.prototype.hasOwnProperty.call(m, 'patternSeed');
      if (keys.length !== (hasSeed ? 10 : 9)) return null;
      if (keys.some((k) => !CHUNK_KEYS.includes(k))) return null;
      for (const k of CHUNK_REQUIRED) if (!Object.prototype.hasOwnProperty.call(m, k)) return null;
      if (hasSeed && m.patternSeed === undefined) return null;
      if (typeof m.transfer !== 'string' || !TRANSFER_RE.test(m.transfer)) return null;
      if (typeof m.index !== 'number' || !Number.isInteger(m.index) || m.index < 0) return null;
      if (typeof m.total !== 'number' || !Number.isInteger(m.total) || m.total < 1 || m.total > maxChunks) return null;
      if (m.index >= m.total) return null;
      if (typeof m.count !== 'number' || !Number.isInteger(m.count) || m.count < 1 || m.count > maxPoints) return null;
      if (typeof m.plain !== 'boolean') return null;
      if (!Array.isArray(m.marks) || m.marks.length < 1 || m.marks.length > m.count) return null;
      let size = 0;
      try { size = utf8Bytes(JSON.stringify(m)); } catch { return null; }
      if (size > LOOK_PACKET_MAX_BYTES) return null;
      const asLook = { t: 'look', id: m.id, appearance: m.appearance };
      if (hasSeed) asLook.patternSeed = m.patternSeed;
      const parsed = parseRemoteLook(asLook, L);
      if (!parsed || parsed.legacy) return null;
      const part = L.normalizePaint({ plain: true, marks: m.marks });
      if (!part) return null;
      return {
        baseLook: parsed.look,
        transfer: m.transfer,
        index: m.index,
        total: m.total,
        count: m.count,
        plain: m.plain,
        marks: part.marks,
      };
    }

    function accept(m, currentLook) {
      prune();
      if (!isPlain(m)) return null;
      if (m.t === 'look') {
        const parsed = parseRemoteLook(m, L);
        if (!parsed) return null;
        pending = null;
        return { look: parsed.look, base: parsed.look.base, legacy: parsed.legacy };
      }
      if (m.t === 'coatPaint') {
        const parsed = parseRemoteCoatPaint(m, currentLook, L);
        if (!parsed) return null;
        if (parsed.paint.marks.length > maxPoints) return null;
        let size = 0;
        try { size = utf8Bytes(JSON.stringify(m)); } catch { return null; }
        if (size > LOOK_PACKET_MAX_BYTES) return null;
        pending = null;
        const nextLook = normalizeAppearance({ ...cloneLook(currentLook), paint: parsed.paint }, L);
        return { look: nextLook, base: nextLook.base, legacy: false };
      }
      if (m.t !== 'coatPaintChunk') return null;
      const parsed = parseChunk(m);
      if (!parsed) {
        clearIfTransfer(m);
        return null;
      }
      if (!isPlain(currentLook) || !sameBaseLook(parsed.baseLook, currentLook)) {
        clearIfTransfer(m);
        return null;
      }
      if (pending && parsed.transfer !== pending.transfer) {
        if (parsed.index !== 0) return null;
        pending = null;
      }
      if (!pending) {
        if (parsed.index !== 0) return null;
        pending = {
          transfer: parsed.transfer,
          baseLook: parsed.baseLook,
          total: parsed.total,
          count: parsed.count,
          plain: parsed.plain,
          marks: [],
          nextIndex: 0,
          expiresAt: now() + timeout,
        };
      } else {
        if (!sameBaseLook(parsed.baseLook, pending.baseLook)
          || parsed.total !== pending.total || parsed.count !== pending.count || parsed.plain !== pending.plain) {
          pending = null;
          return null;
        }
        if (parsed.index < pending.nextIndex) {
          pending = null;
          return null;
        }
        if (parsed.index > pending.nextIndex) {
          pending = null;
          return null;
        }
        if (pending.marks.length + parsed.marks.length > pending.count
          || pending.marks.length + parsed.marks.length > maxPoints) {
          pending = null;
          return null;
        }
      }
      const active = pending;
      for (const mark of parsed.marks) active.marks.push(mark);
      active.nextIndex = parsed.index + 1;
      if (parsed.index === active.total - 1) {
        if (active.marks.length !== active.count) {
          pending = null;
          return null;
        }
        const fullPaint = L.normalizePaint({ plain: active.plain, marks: active.marks });
        if (!fullPaint || !sameBaseLook(active.baseLook, currentLook)) {
          pending = null;
          return null;
        }
        const nextLook = normalizeAppearance({ ...cloneLook(currentLook), paint: fullPaint }, L);
        pending = null;
        return { look: nextLook, base: nextLook.base, legacy: false };
      }
      return null;
    }

    return {
      accept,
      reset() { pending = null; },
      prune,
      get pending() { return pending !== null; },
      get pendingCount() { return pending ? pending.marks.length : 0; },
      get pendingTransfer() { return pending ? pending.transfer : null; },
    };
  }

  // Base look comparison (paint excluded): used to prove a coatPaint delta describes the same cat,
  // where the overlay the peer already wears is irrelevant because a new overlay replaces it.
  function sameBaseLook(a, b) {
    if (!a || !b || a.base !== b.base) return false;
    if (hasPatternSeed(a.base) && legacySeed(a.seed) !== legacySeed(b.seed)) return false;
    return a.fur === b.fur && a.accent === b.accent && a.eye === b.eye
      && a.body === b.body && a.pupil === b.pupil && a.fluff === b.fluff;
  }

  function sameLook(a, b) {
    return sameBaseLook(a, b) && samePaint(a && a.paint, b && b.paint);
  }

  function cloneLook(n) {
    const out = canonical7(n.base, n.fur, n.accent, n.eye, n.body, n.pupil, n.fluff);
    if (hasPatternSeed(n.base)) {
      const seed = legacySeed(n.seed);
      if (seed !== null) out.seed = seed;
    }
    if (n.paint) out.paint = clonePaint(n.paint);
    return out;
  }

  function installSlot(L, slot, look) {
    if (!SLOTS.includes(slot)) throw new TypeError('Invalid appearance slot: ' + String(slot));
    const norm = normalizeAppearance(look, L);
    L.install(slot, norm);
    return cloneLook(norm);
  }

  // Coalescing sender for slider drags and paint saves: at most one emit per delay window, plus the
  // trailing value. Up to 256 marks keep the original look (+ optional coatPaint delta) path.
  // Larger overlays send the base look first, then every coatPaintChunk in order, up to the remote
  // reassembly limit (LOOK_REMOTE_MAX_POINTS). Beyond that only the base look is sent; local saves
  // remain unlimited. Dedupe covers paint too (ignoring chunk ids), so a paint-only change still
  // resends. Reconnect/reset clears dedupe history and any queued transfer.
  function createLookSync(opts) {
    const L = opts.CatLooks;
    const send = opts.send;
    const delay = Number.isFinite(opts.delay) && opts.delay >= 0 ? opts.delay : 150;
    const setTimer = opts.setTimer || ((fn, ms) => setTimeout(fn, ms));
    const clearTimer = opts.clearTimer || ((id) => clearTimeout(id));
    let timer = null;
    let pending = null; // { lookMsg, paintMsg, json }
    let lastSentJson = '';
    let sent = 0;

    function clearPendingTimer() {
      if (timer !== null) clearTimer(timer);
      timer = null;
    }

    function build(look) {
      const norm = normalizeAppearance(look, L);
      const lookMsg = makeLookMessage(norm, L);
      const count = norm.paint ? norm.paint.marks.length : 0;
      const large = count > LOOK_ORIGINAL_MAX_POINTS;
      const paintMsg = norm.paint && !large ? makeCoatPaintMessage(norm, L) : null;
      const chunks = large && count <= LOOK_REMOTE_MAX_POINTS
        ? makeCoatPaintChunks(norm, L, { maxBytes: opts.maxBytes })
        : [];
      return {
        lookMsg,
        paintMsg,
        chunks,
        json: JSON.stringify(lookMsg) + '|' + (norm.paint ? JSON.stringify(norm.paint) : ''),
      };
    }

    function emitNow(force) {
      clearPendingTimer();
      const item = pending;
      pending = null;
      if (!item || (!force && item.json === lastSentJson)) return false;
      lastSentJson = item.json;
      send(item.lookMsg);
      if (item.paintMsg) send(item.paintMsg);
      for (const chunk of item.chunks) send(chunk);
      sent++;
      return true;
    }

    function push(look) {
      const item = build(look);
      if (timer === null && !pending && item.json === lastSentJson) return false;
      pending = item;
      if (timer === null) timer = setTimer(() => { timer = null; emitNow(false); }, delay);
      return true;
    }

    return {
      push,
      flush() { return emitNow(false); },
      sendNow(look, force = true) { pending = build(look); return emitNow(force); },
      cancel() { clearPendingTimer(); pending = null; },
      reset() { clearPendingTimer(); pending = null; lastSentJson = ''; },
      get pending() { return pending !== null; },
      get sentCount() { return sent; },
      get lastSentJson() { return lastSentJson; },
    };
  }

  function cleanPresetName(name, index) {
    const text = (typeof name === 'string' ? name : '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 16);
    return text || ('预设 ' + (index + 1));
  }

  // Local-only appearance state and reusable named presets.
  // Stored only under STORAGE_KEY; preset names never enter wire messages.
  // paint rides inside each look, so presets and both sides persist it with no extra container.
  function createStore(opts) {
    const L = opts.CatLooks;
    const storage = opts.storage || { getItem() { return null; }, setItem() {} };
    const fallbackMe = firstBreed(L, 'mo');
    const fallbackMate = firstBreed(L, 'nuo');
    const state = { me: normalizeAppearance(fallbackMe, L), mate: normalizeAppearance(fallbackMate, L), presets: [] };

    function persistResult() {
      let text;
      try {
        text = JSON.stringify({
          v: 1,
          me: state.me,
          mate: state.mate,
          presets: state.presets.map((p) => ({ id: p.id, name: p.name, look: p.look })),
        });
      } catch (error) {
        return { ok: false, error };
      }
      let previous;
      let havePrevious = false;
      try {
        previous = storage.getItem(STORAGE_KEY);
        havePrevious = true;
      } catch {}
      try {
        const result = storage.setItem(STORAGE_KEY, text);
        if (result === false) throw new Error('storage setItem returned false');
        return { ok: true };
      } catch (error) {
        if (havePrevious) {
          try {
            if (previous === null) {
              if (typeof storage.removeItem === 'function') storage.removeItem(STORAGE_KEY);
            } else {
              storage.setItem(STORAGE_KEY, previous);
            }
          } catch {}
        }
        return { ok: false, error };
      }
    }

    function persist() { persistResult(); }

    function normalizeTryLook(raw) {
      if (typeof raw === 'string') {
        if (!isBreedId(raw, L)) return null;
        return normalizeAppearance(raw, L);
      }
      if (!isPlain(raw)) return null;
      if (Object.prototype.hasOwnProperty.call(raw, 'base')
        && raw.base !== undefined && !isBreedId(raw.base, L)) return null;
      const input = { ...raw };
      if (Object.prototype.hasOwnProperty.call(raw, 'paint')) {
        if (raw.paint === undefined || raw.paint === null) {
          delete input.paint;
        } else {
          const paint = L.normalizePaint(raw.paint);
          if (!paint) return null;
          input.paint = paint;
        }
      }
      return normalizeAppearance(input, L);
    }

    function load() {
      let raw = null;
      try {
        const text = storage.getItem(STORAGE_KEY);
        if (text) raw = JSON.parse(text);
      } catch { raw = null; }
      if (!isPlain(raw)) return;
      if (raw.me !== undefined) state.me = normalizeAppearance(raw.me, L);
      if (raw.mate !== undefined) state.mate = normalizeAppearance(raw.mate, L);
      if (Array.isArray(raw.presets)) {
        const seen = new Set();
        const list = [];
        for (const p of raw.presets) {
          if (!isPlain(p) || typeof p.id !== 'string' || !p.id || p.id.length > 48 || seen.has(p.id)) continue;
          if (p.look === undefined) continue;
          seen.add(p.id);
          list.push({ id: p.id, name: cleanPresetName(p.name, list.length), look: normalizeAppearance(p.look, L) });
          if (list.length >= MAX_PRESETS) break;
        }
        state.presets = list;
      }
    }

    function side(who) { return who === 'mate' ? 'mate' : 'me'; }

    load();

    return {
      get(who) { return cloneLook(state[side(who)]); },
      set(who, raw, persistNow = true) { state[side(who)] = normalizeAppearance(raw, L); if (persistNow) persist(); return cloneLook(state[side(who)]); },
      trySet(who, raw, persistNow = true) {
        const norm = normalizeTryLook(raw);
        if (!norm) return { ok: false, reason: 'invalid' };
        const key = side(who);
        const previous = cloneLook(state[key]);
        state[key] = norm;
        if (persistNow) {
          const result = persistResult();
          if (!result.ok) {
            state[key] = previous;
            return { ok: false, reason: 'storage', error: result.error };
          }
        }
        return { ok: true, value: cloneLook(state[key]) };
      },
      commit() { persist(); },
      reset(who, base) {
        const cur = state[side(who)];
        state[side(who)] = normalizeAppearance(base !== undefined ? { base } : { base: cur.base }, L);
        persist();
        return cloneLook(state[side(who)]);
      },
      listPresets() { return state.presets.map((p) => ({ id: p.id, name: p.name, look: cloneLook(p.look) })); },
      savePreset(name, source) {
        const look = source === 'me' || source === 'mate' ? state[side(source)] : normalizeAppearance(source, L);
        const id = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
        const row = { id, name: cleanPresetName(name, state.presets.length), look: cloneLook(look) };
        const previous = state.presets;
        state.presets = [row, ...state.presets.filter((p) => p.id !== id)].slice(0, MAX_PRESETS);
        const result = persistResult();
        if (!result.ok) {
          state.presets = previous;
          return null;
        }
        return { id: row.id, name: row.name, look: cloneLook(row.look) };
      },
      applyPreset(id, who) {
        const row = state.presets.find((p) => p.id === id);
        if (!row) return null;
        state[side(who)] = cloneLook(row.look);
        persist();
        return cloneLook(state[side(who)]);
      },
      deletePreset(id) {
        const before = state.presets.length;
        state.presets = state.presets.filter((p) => p.id !== id);
        if (state.presets.length === before) return false;
        persist();
        return true;
      },
      reload() { load(); },
    };
  }

  return {
    STORAGE_KEY,
    SLOTS,
    MAX_PRESETS,
    LOOK_ORIGINAL_MAX_POINTS,
    LOOK_PACKET_MAX_BYTES,
    LOOK_REMOTE_MAX_POINTS,
    LOOK_REMOTE_MAX_CHUNKS,
    LOOK_CHUNK_TIMEOUT_MS,
    isColor,
    isUnit,
    isSeedInt,
    hasPatternSeed,
    legacySeed,
    SEED_BREEDS,
    isBreedId,
    normalizeAppearance,
    parseRemoteAppearance,
    toWireAppearance,
    makeLookMessage,
    makeCoatPaintMessage,
    makeCoatPaintChunks,
    parseRemoteCoatPaint,
    fallbackLookId,
    parseRemoteLook,
    sameLook,
    samePaint,
    cloneLook,
    clonePaint,
    installSlot,
    createLookSync,
    createLookReceiver,
    createStore,
  };
});
