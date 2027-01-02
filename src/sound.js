(function () {
  'use strict';
  const { sin, PI, exp, min, max, abs, floor, random } = Math;
  const SR = 32000;
  const TAU = 2 * PI;

  const curve = (list) => (t) => {
    let i = 0;
    while (i < list.length && list[i][0] <= t) i++;
    if (!i) return list[0][1];
    if (i === list.length) return list[i - 1][1];
    const a = list[i - 1];
    const b = list[i];
    const u = (t - a[0]) / (b[0] - a[0]);
    const w = u * u * (3 - 2 * u);
    return a[1] + (b[1] - a[1]) * w;
  };
  const rng = (seed) => () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const make = (seconds, f) => {
    const n = floor(seconds * SR);
    const o = new Float32Array(n);
    for (let i = 0; i < n; i++) o[i] = f(i / SR, i);
    return o;
  };
  function svf() {
    const s = {
      lp: 0,
      bp: 0,
      hp: 0,
      run(x, f, q = 0.8) {
        const g = 2 * sin(PI * min(f, SR * 0.3) / SR / 2);
        const d = 1 / q;
        for (let k = 0; k < 2; k++) {
          s.lp += g * s.bp;
          s.hp = x - s.lp - d * s.bp;
          s.bp += g * s.hp;
        }
        return s;
      },
    };
    return s;
  }
  const attack = (t, a, d) => (t < a ? t / a : exp(-(t - a) / d));
  const bell = (t, a, b, c, d) => max(0, min(1, (t - a) / (b - a || 1e-4), (d - t) / (d - c || 1e-4)));
  const mixIn = (o, q, at = 0, k = 1) => {
    const n = floor(at * SR);
    for (let i = 0; i < q.length && i + n < o.length; i++) o[i + n] += q[i] * k;
    return o;
  };
  const blank = (seconds) => new Float32Array(floor(seconds * SR));
  function breathy(time, seed, f, a, q = 1.2, kind = 'bp') {
    const r = rng(seed);
    const s = svf();
    return make(time, (t) => s.run(r() * 2 - 1, f(t), q)[kind] * a(t));
  }
  const knock = (time, from, to, d, click = 0.4, seed = 3) => {
    const r = rng(seed);
    const s = svf();
    let p = 0;
    return make(time, (t) => {
      p += (to + (from - to) * exp(-t / 0.028)) / SR;
      return sin(TAU * p) * attack(t, 0.002, d) + s.run(r() * 2 - 1, 1300, 0.7).lp * click * attack(t, 0.001, 0.014);
    });
  };
  const crackle = (time, seed, rate, f, a, q = 2.5) => {
    const r = rng(seed);
    const s = svf();
    let k = 0;
    return make(time, (t) => {
      if (r() < rate / SR) k = (0.4 + 0.6 * r()) * (r() < 0.5 ? -1 : 1);
      k *= 0.88;
      return s.run(k * (0.5 + r()), f(t), q).bp * a(t);
    });
  };
  const nap = (rumble) => {
    const time = 3.4;
    const r = rng(21);
    const s = svf();
    const z = svf();
    return make(time, (t) => {
      const i = bell(t, 0.1, 0.5, 0.85, 1.15);
      const e = bell(t, 1.35, 1.7, 2.1, 2.95);
      const x = r() * 2 - 1;
      const k = rumble * (0.5 + 0.5 * sin(TAU * 29 * t) * sin(TAU * 58 * t));
      return s.run(x, 950 + 260 * i, 1.6).bp * (0.5 * i + 0.75 * e * (1 - rumble * 0.5)) + z.run(x, 260, 2.2).bp * k * i * 3;
    });
  };
  const many = (time, times, f) => {
    const o = blank(time);
    times.forEach((t, i) => mixIn(o, f(i), t));
    return o;
  };
  const lick = (seed) => breathy(0.15, seed, (t) => 1100 + 9000 * t, (t) => bell(t, 0, 0.03, 0.06, 0.09) + 0.6 * bell(t, 0.08, 0.1, 0.11, 0.15), 2.6);
  const chime = (notes, gap, d = 0.32) => many(notes.length * gap + 0.7, notes.map((_, i) => i * gap), (i) => {
    const f = notes[i];
    return make(0.7, (t) => (sin(TAU * f * t) + 0.35 * sin(TAU * f * 3.99 * t) * exp(-t / 0.05) + 0.2 * sin(TAU * f * 2 * t)) * attack(t, 0.003, d));
  });
  const whistle = (time, f, a, trem = 0) => {
    let p = 0;
    const F = curve(f);
    const A = curve(a);
    return make(time, (t) => {
      p += F(t) * (1 + trem * sin(TAU * 7 * t)) / SR;
      return (sin(TAU * p) + 0.18 * sin(TAU * p * 2)) * A(t);
    });
  };
  // Original procedural dog voices: pitched glottal harmonics + grit through three moving
  // formants for short barks, and a vibrato harmonic tone through a nasal bandpass for whines.
  // They live directly in BANK (not CALLS), so no external audio files are requested.
  const dogBark = (seed, variant = 0) => {
    const r = rng(seed);
    const f1 = svf(), f2 = svf(), f3 = svf();
    const F = curve([[0, 540 + variant * 35], [0.018, 470 + variant * 25], [0.07, 310 + variant * 20], [0.24, 180]]);
    let p = 0, grit = 0;
    return make(0.24, (t) => {
      p += F(t) * (1 + 0.025 * sin(TAU * 57 * t)) / SR;
      grit += ((r() * 2 - 1) - grit) * 0.34;
      const buzz = sin(TAU * p) + 0.6 * sin(TAU * p * 2) + 0.34 * sin(TAU * p * 3) + 0.18 * sin(TAU * p * 4);
      const exc = buzz * (t < 0.035 ? 1 : 0.42) + grit * 1.7;
      const env = bell(t, 0, 0.007, 0.07, 0.238);
      return (f1.run(exc, 700 + variant * 80, 2.2).bp * 1.25 + f2.run(exc, 1320 + variant * 120, 2.6).bp * 0.85 + f3.run(exc, 2550, 2.0).bp * 0.4) * env * 2.4;
    });
  };
  const dogWhine = (seed, variant = 0) => {
    const s = svf();
    const F = curve([[0, 430 + variant * 25], [0.09, 680 + variant * 40], [0.25, 780 + variant * 45], [0.43, 700], [0.68, 500 - variant * 20]]);
    let p = 0;
    return make(0.7, (t) => {
      p += F(t) * (1 + 0.028 * sin(TAU * (6.8 + variant * 0.7) * t)) / SR;
      const env = bell(t, 0, 0.075, 0.44, 0.695) ** 1.2;
      const tone = sin(TAU * p) + 0.4 * sin(TAU * p * 2) + 0.18 * sin(TAU * p * 3);
      return s.run(tone, 1080 + 170 * sin(TAU * 2.8 * t) + variant * 90, 0.95).bp * env;
    });
  };

  const BANK = {
    yawn: [0.3, () => breathy(1.2, 16, (t) => 700 + 900 * sin(PI * min(1, t / 1.1)), (t) => bell(t, 0, 0.4, 0.65, 1.2) ** 1.3, 1.1)],
    sneeze: [0.55, () => mixIn(mixIn(blank(0.4), breathy(0.32, 17, (t) => 5200 - 7000 * t, (t) => attack(t, 0.008, 0.06), 1.1), 0, 1.3), knock(0.1, 420, 180, 0.025, 0.7), 0, 0.5)],
    sniff: [0.3, () => many(0.5, [0, 0.17, 0.3], (i) => breathy(0.11, 60 + i, (t) => 1900 + 9000 * t, (t) => bell(t, 0, 0.05, 0.07, 0.11), 1.4))],
    lick: [0.3, () => lick(18), () => lick(19)],
    scratch: [0.34, () => many(1.3, Array.from({ length: 8 }, (_, i) => i * 0.153), (i) => breathy(0.1, 70 + i, (t) => 2300 - 7000 * t, (t) => bell(t, 0, 0.012, 0.03, 0.09), 1.3))],
    pat: [0.5, () => knock(0.12, 430, 190, 0.026, 2.2, 51), () => knock(0.12, 480, 215, 0.022, 2.4, 52)],
    tap: [0.2, () => knock(0.06, 480, 280, 0.011, 1.6, 53)],
    clap: [0.5, () => mixIn(breathy(0.12, 54, () => 1250, (t) => attack(t, 0.001, 0.022), 1), knock(0.1, 300, 150, 0.02, 0.4), 0, 0.5)],
    jump: [0.26, () => mixIn(whistle(0.17, [[0, 250], [0.17, 560]], [[0, 0], [0.02, 1], [0.17, 0]]), breathy(0.17, 55, (t) => 700 + 5000 * t, (t) => bell(t, 0, 0.05, 0.06, 0.17), 1), 0, 0.5)],
    land: [0.44, () => knock(0.16, 270, 125, 0.04, 1.8, 56)],
    thud: [0.62, () => mixIn(knock(0.3, 230, 92, 0.08, 2, 57), breathy(0.2, 58, () => 900, (t) => attack(t, 0.004, 0.045), 0.7, 'lp'), 0, 1.1)],
    whoosh: [0.32, () => breathy(0.32, 62, (t) => 420 + 1700 * sin(PI * min(1, t / 0.3)), (t) => bell(t, 0, 0.14, 0.17, 0.32) ** 1.5, 1.5)],
    flutter: [0.32, () => {
      const s = svf();
      const r = rng(65);
      return make(0.5, (t) => s.run(r() * 2 - 1, 1500 + 700 * sin(TAU * 14 * t), 1).bp * (0.5 + 0.5 * sin(TAU * 14 * t)) ** 1.6 * bell(t, 0, 0.06, 0.3, 0.5));
    }],
    rustle: [0.28, () => breathy(0.2, 66, (t) => 2700 - 5000 * t, (t) => bell(t, 0, 0.04, 0.08, 0.2) * (0.7 + 0.3 * sin(TAU * 46 * t)), 0.9)],
    cloth: [0.4, () => mixIn(breathy(0.45, 67, (t) => 1500 * exp(-t * 4) + 240, (t) => bell(t, 0, 0.05, 0.1, 0.45) ** 1.3, 0.8), knock(0.14, 120, 70, 0.04, 0.3), 0.05, 0.5)],
    paper: [0.34, () => crackle(0.3, 76, 700, (t) => 3900 - 3000 * t, (t) => bell(t, 0, 0.03, 0.1, 0.3), 0.9)],
    dizzy: [0.3, () => whistle(0.95, [[0, 980], [0.95, 420]], [[0, 0], [0.05, 0.9], [0.7, 0.7], [0.95, 0]], 0.16)],
    boing: [0.36, () => {
      let p = 0;
      return make(0.5, (t) => {
        p += (210 + 120 * exp(-t * 6) + 40 * sin(TAU * 17 * t) * exp(-t * 5)) / SR;
        return (sin(TAU * p) + 0.4 * sin(TAU * p * 2)) * attack(t, 0.003, 0.13);
      });
    }],
    twang: [0.4, () => {
      const n = floor(SR / 118);
      const d = new Float32Array(n);
      const r = rng(77);
      for (let i = 0; i < n; i++) d[i] = r() * 2 - 1;
      let j = 0;
      return make(0.7, (t) => {
        const v = d[j];
        const k = (j + 1) % n;
        d[j] = (v + d[k]) * 0.4975;
        j = k;
        return v * min(1, (0.7 - t) / 0.2);
      });
    }],
    creak: [0.24, () => {
      const s = svf();
      const z = svf();
      const r = rng(78);
      let p = 0;
      return make(0.42, (t) => {
        p += (48 + 22 * sin(TAU * 2.3 * t)) * (1 + 0.2 * r()) / SR;
        let x = 0;
        if (p > 1) { p -= 1; x = 1; }
        return (s.run(x * 9, 720, 9).bp + 0.6 * z.run(x * 9, 1650, 9).bp) * bell(t, 0, 0.08, 0.28, 0.42);
      });
    }],
    win: [0.44, () => chime([523, 659, 784, 1047, 784, 1047, 1319], 0.1)],
    bubble: [0.2, () => whistle(0.06, [[0, 520], [0.06, 900]], [[0, 0], [0.006, 1], [0.06, 0]])],
    tick: [0.16, () => knock(0.03, 900, 700, 0.006, 0.5, 79)],
    napping: [0.2, () => nap(0)],
    snoring: [0.26, () => nap(1)],
    bark: [0.78, () => dogBark(301, 0), () => dogBark(307, 1), () => dogBark(313, 2)],
    whine: [0.62, () => dogWhine(401, 0), () => dogWhine(409, 1)],
  };

  function finish(q, loud, round = false) {
    let top = 0;
    let sum = 0;
    let last = 0;
    for (let i = 0; i < q.length; i++) {
      const v = q[i];
      last += (v - last) * 0.004;
      q[i] = v - last;
      top = max(top, abs(q[i]));
    }
    const w = floor(SR * 0.03);
    let best = 0;
    for (let i = 0; i < q.length; i++) {
      sum += q[i] * q[i];
      if (i >= w) sum -= q[i - w] * q[i - w];
      best = max(best, sum / w);
    }
    if (round) best = 4 * q.reduce((a, v) => a + v * v, 0) / q.length;
    const k = min(loud * 0.42 / Math.sqrt(best || 1), 0.97 / (top || 1));
    const n = min(90, q.length >> 2);
    for (let i = 0; i < q.length; i++) q[i] *= round ? k : k * min(1, i / n, (q.length - 1 - i) / n);
    if (round) {
      const gap = q[0] - q[q.length - 1];
      for (let i = 0; i < 600; i++) q[q.length - 1 - i] += gap * (1 - i / 600);
    }
    return q;
  }

  const CALLS = { meow: [0.6, 3], trill: [0.42, 1], purring: [0.55, 1] };
  const ALIAS = { mew: 'meow', growl: 'trill', screech: 'meow' };
  const LOOPS = new Set(['purring']);
  const heard = new Map();
  const missing = () => null;
  for (const [n, [loud, takes]] of Object.entries(CALLS)) BANK[n] = [loud, ...Array(takes).fill(missing)];

  async function fetchCalls() {
    const deck = new OfflineAudioContext(1, 1, SR);
    await Promise.all(Object.entries(CALLS).flatMap(([n, [loud, takes]]) => Array.from({ length: takes }, async (_, i) => {
      try {
        const file = await fetch(`src/calls/${n}-${i + 1}.ogg`);
        if (!file.ok) throw Error(String(file.status));
        heard.set(n + i, finish((await deck.decodeAudioData(await file.arrayBuffer())).getChannelData(0), loud, LOOPS.has(n)));
      } catch (e) {
        console.error('sound', n, i + 1, e);
      }
    })));
  }

  const names = Object.keys(BANK);
  const done = new Map();
  const samples = (name, i = 0) => {
    const id = name + i;
    if (CALLS[name]) return heard.get(id);
    if (!done.has(id)) done.set(id, finish(BANK[name][1 + i](), BANK[name][0]));
    return done.get(id);
  };

  let ctx = null;
  let out = null;
  let volume = 0.6;
  let quiet = false;
  let asleepAt = 0;
  const ready = new Map();
  const lastTake = new Map();
  const lastAt = new Map();
  const loops = new Map();
  let voices = 0;

  function wake() {
    if (volume <= 0 || quiet) return false;
    if (!ctx) {
      const A = window.AudioContext || window.webkitAudioContext;
      if (!A) return false;
      ctx = new A({ latencyHint: 'interactive' });
      const c = ctx.createDynamicsCompressor();
      c.threshold.value = -14;
      c.ratio.value = 5;
      c.attack.value = 0.003;
      c.release.value = 0.18;
      out = ctx.createGain();
      out.gain.value = volume ** 1.6;
      out.connect(c);
      c.connect(ctx.destination);
    }
    asleepAt = performance.now() + 9000;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return true;
  }

  function buffer(name, of) {
    const from = of || Array.from({ length: BANK[name].length - 1 }, (_, i) => i);
    const fresh = from.length > 1 ? from.filter((i) => i !== lastTake.get(name)) : from;
    const i = fresh[floor(random() * fresh.length)];
    const id = name + i;
    lastTake.set(name, i);
    if (!ready.has(id)) {
      const q = samples(name, i);
      if (!q) return null;
      const b = ctx.createBuffer(1, q.length, SR);
      b.copyToChannel(q, 0);
      ready.set(id, b);
    }
    return ready.get(id);
  }

  function play(name, { gain = 1, rate = 1, x = 0, every = 0.045, after = 0, of = null } = {}) {
    const key = ALIAS[name] || name;
    if (!BANK[key] || voices > 15 || !wake()) return;
    const now = ctx.currentTime;
    if (now - (lastAt.has(key) ? lastAt.get(key) : -9) < every) return;
    lastAt.set(key, now);
    const sound = buffer(key, of);
    if (!sound) return;
    const s = ctx.createBufferSource();
    const g = ctx.createGain();
    const p = ctx.createStereoPanner();
    s.buffer = sound;
    s.playbackRate.value = rate * (0.97 + random() * 0.06);
    g.gain.value = gain;
    p.pan.value = max(-1, min(1, x)) * 0.55;
    s.connect(g);
    g.connect(p);
    p.connect(out);
    voices++;
    s.onended = () => { voices--; };
    s.start(now + after);
  }

  function loop(key, name, level, { rate = 1, x = 0 } = {}) {
    const id = key + name;
    let q = loops.get(id);
    if (level < 0.02 || volume <= 0 || quiet) {
      if (q) {
        loops.delete(id);
        q.g.gain.setTargetAtTime(0, ctx.currentTime, 0.12);
        q.s.stop(ctx.currentTime + 0.7);
      }
      return;
    }
    if (!q) {
      const sound = wake() && buffer(name);
      if (!sound) return;
      q = { s: ctx.createBufferSource(), g: ctx.createGain(), p: ctx.createStereoPanner(), level: 0 };
      q.s.buffer = sound;
      q.s.loop = true;
      q.g.gain.value = 0;
      q.s.connect(q.g);
      q.g.connect(q.p);
      q.p.connect(out);
      q.s.start();
      loops.set(id, q);
    }
    if (abs(level - q.level) > 0.03) {
      q.level = level;
      q.g.gain.setTargetAtTime(level, ctx.currentTime, 0.15);
    }
    q.s.playbackRate.value = rate;
    q.p.pan.value = max(-1, min(1, x)) * 0.55;
  }

  let next = 0;
  setInterval(() => {
    if (volume > 0 && !quiet && next < names.length) {
      const n = names[next++];
      for (let i = 0; i < BANK[n].length - 1; i++) samples(n, i);
    }
    if (ctx && ctx.state === 'running') {
      if (loops.size || voices) asleepAt = performance.now() + 9000;
      else if (performance.now() > asleepAt) ctx.suspend();
    }
  }, 140);

  const arrived = fetchCalls();
  window.Sound = {
    arrived,
    play,
    loop,
    names,
    SR,
    samples,
    count: (n) => (BANK[n] ? BANK[n].length - 1 : 0),
    get state() { return { ctx: ctx && ctx.state, voices, loops: [...loops.keys()], volume, quiet }; },
    set volume(v) {
      volume = max(0, min(1, v));
      if (out) out.gain.setTargetAtTime(volume ** 1.6, ctx.currentTime, 0.03);
      if (!volume) {
        for (const id of [...loops.keys()]) {
          const q = loops.get(id);
          loops.delete(id);
          q.s.stop();
        }
      }
    },
    get volume() { return volume; },
    set quiet(v) {
      if (v === quiet) return;
      quiet = v;
      if (v) {
        for (const [id, q] of [...loops]) {
          loops.delete(id);
          q.g.gain.setTargetAtTime(0, ctx.currentTime, 0.05);
          q.s.stop(ctx.currentTime + 0.3);
        }
      }
    },
  };
})();
