// DuoCats, by AT SCIENCE LAB and contributors. MIT License.
// Soccer with a ball of yarn: a cat pushes it along in front of its paws, whoever touches it there takes it, a click shoots.
// The host's rules decide. The guest plays the same rules forward from the host's last word, so its own kicks are seen at once.
(function () {
  'use strict';
  const { hypot, min, max, exp, abs, sin, cos, atan2, PI } = Math;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const fin = (v, fallback = 0) => (Number.isFinite(+v) ? +v : fallback);
  const YARN = {
    r: 26, slide: 0.5, wall: 0.78, most: 1500, deep: 74, half: 108, post: 9, kick: 1080,
    near: 50, ahead: 0.085, turn: 11, loose: 1250, lost: 190, trap: 950, guard: 0.6,
  };
  const NEED = 5;
  const clone = (o) => (typeof structuredClone === 'function' ? structuredClone(o) : JSON.parse(JSON.stringify(o)));

  function create({ W, H, field, emit, get, set }) {
    const last = [0, 1].map(() => ({ x: 0, y: 0, vx: 0, vy: 0, size: 1, off: false }));
    const deaf = () => {};
    const mid = () => (field.top + H) / 2;
    const n0 = Math.round;

    function faceOff(o) {
      Object.assign(o, { x: (field.l + field.r) / 2, y: mid(), z: mid() - field.sky + 90, vx: (Math.random() - 0.5) * 90, vy: (Math.random() - 0.5) * 60, vz: -40, goal: -1, wait: 0, cool: 0, feet: -1, guard: 0, from: -1, tap: 0, rest: 0 });
    }
    function drop(slot, id) {
      const o = { id, by: slot, joined: [slot === 0, slot === 1], gone: 0, dir: 0, quiet: 0, k: 0 };
      faceOff(o);
      set(o, [0, 0]);
      emit({ e: 'drop', kind: 'yarn', by: slot });
    }
    function poke(o) {
      if (!o || o.gone) return;
      o.gone = 1;
      o.feet = -1;
      o.vz = 460;
      o.vx *= 0.3;
      o.vy *= 0.3;
    }
    function kick(o, slot, m, b, tell) {
      if (o.gone || o.goal >= 0) return false;
      const dx = o.x - b.x;
      const dy = o.y - (b.y - 24);
      const d = hypot(dx, dy) || 1;
      const mine = o.feet === slot;
      if (d > (mine ? YARN.lost : 125) || o.z > 90 || o.cool > 0.1 && !mine || o.feet === 1 - slot && o.guard > 0) return false;
      const mx = clamp(fin(m.vx), -3000, 3000);
      const my = clamp(fin(m.vy), -3000, 3000);
      const v = hypot(mx, my);
      const k = v > 200 ? 0.6 : 0;
      const ux = dx / d * (1 - k) + mx / (v || 1) * k;
      const uy = dy / d * (1 - k) + my / (v || 1) * k;
      const u = hypot(ux, uy) || 1;
      const hard = min(YARN.most, YARN.kick + 0.3 * hypot(b.vx, b.vy));
      o.feet = -1;
      o.joined[slot] = true;
      o.rest = 0;
      o.cool = 0.35;
      o.from = slot;
      o.vx = ux / u * hard;
      o.vy = uy / u * hard;
      o.vz = 190;
      tell({ e: 'hit', who: slot, x: n0(o.x), y: n0(o.y), power: 1 });
      return true;
    }
    function push(o, c, h, tell) {
      const v = hypot(c.vx, c.vy * 1.3);
      if (v > 70) {
        const to = atan2(c.vy * 1.3, c.vx);
        o.dir += atan2(sin(to - o.dir), cos(to - o.dir)) * (1 - exp(-h * (YARN.turn + v / 90)));
      }
      o.tap += h * min(3.2, v / 170);
      if (o.tap >= 1) { o.tap -= 1; tell({ e: 'tap', who: o.feet, x: n0(o.x), y: n0(o.y) }); }
      const d = (YARN.near + min(v, 900) * YARN.ahead * (0.6 + 0.7 * sin(PI * o.tap))) * (0.55 + 0.45 * c.size);
      let ax = 210 * (c.x + cos(o.dir) * d * 1.12 - o.x) - 25 * (o.vx - c.vx);
      let ay = 210 * (c.y - 10 + sin(o.dir) * d * 0.72 - o.y) - 25 * (o.vy - c.vy);
      const a = hypot(ax, ay);
      if (a > 15000) { ax *= 15000 / a; ay *= 15000 / a; }
      o.vx += ax * h;
      o.vy += ay * h;
      if (hypot(o.x - c.x, o.y - c.y) > YARN.lost * (0.6 + 0.4 * c.size)) { o.from = o.feet; o.feet = -1; o.cool = 0.12; }
      else if (v > YARN.loose) {
        o.from = o.feet;
        o.feet = -1;
        o.cool = 0.3;
        o.vx = cos(o.dir) * YARN.kick * 0.95;
        o.vy = sin(o.dir) * YARN.kick * 0.7;
        o.vz = 90;
        tell({ e: 'hit', who: o.from, x: n0(o.x), y: n0(o.y), power: 0.6 });
      }
    }
    function meet(o, i, c, tell) {
      if (i === o.feet || o.feet >= 0 && o.guard > 0 || i === o.from && o.cool > 0) return;
      const dx = o.x - c.x;
      const dy = o.y - (c.y - 24);
      const rx = 40 * c.size + YARN.r;
      const ry = 32 * c.size + YARN.r * 0.9;
      const d = hypot(dx / rx, dy / ry);
      if (d >= 1) return;
      let nx = dx / rx / rx;
      let ny = dy / ry / ry;
      const l = hypot(nx, ny) || 1;
      nx /= l;
      ny /= l;
      const v = (o.vx - c.vx) * nx + (o.vy - c.vy) * ny;
      const had = o.feet;
      const side = dx < 0 ? 1 : -1;
      if (had < 0 && v < -YARN.trap) {
        o.x += nx * (1 - d) * rx * 0.6;
        o.y += ny * (1 - d) * ry * 0.6;
        o.vx -= 1.75 * v * nx;
        o.vy -= 1.75 * v * ny;
        o.rest = 0;
        o.cool = 0.16;
        o.from = i;
        o.vz = min(260, -v * 0.2);
        tell({ e: 'swat', who: i, side });
        tell({ e: 'hit', who: i, x: n0(o.x), y: n0(o.y), power: min(1, -v / 1000) });
        return;
      }
      Object.assign(o, { feet: i, rest: 0, cool: 0, tap: 0, dir: atan2(dy / 0.72, dx / 1.12), guard: had >= 0 ? YARN.guard : 0.2, vx: c.vx + (o.vx - c.vx) * 0.25, vy: c.vy + (o.vy - c.vy) * 0.25 });
      if (had >= 0) {
        tell({ e: 'steal', who: i, x: n0(o.x), y: n0(o.y) });
        tell({ e: 'swat', who: i, side });
      } else tell({ e: 'trap', who: i, x: n0(o.x), y: n0(o.y) });
    }
    function bump(o, nx, ny, keep, tell) {
      const v = o.vx * nx + o.vy * ny;
      if (v >= 0) return;
      o.vx -= (1 + keep) * v * nx;
      o.vy -= (1 + keep) * v * ny;
      if (v < -260 && !o.quiet) { o.quiet = 0.1; tell({ e: 'thud', x: n0(o.x - nx * YARN.r), y: n0(o.y - ny * YARN.r), wall: 1 }); }
    }
    function walls(o, tell) {
      const R = YARN.r;
      const gy = mid();
      const fl = field.l + YARN.deep;
      const fr = field.r - YARN.deep;
      const inside = abs(o.y - gy) < YARN.half;
      if (o.y < field.top + R + 6) { o.y = field.top + R + 6; bump(o, 0, 1, YARN.wall, tell); }
      if (o.y > H - R * 0.7) { o.y = H - R * 0.7; bump(o, 0, -1, YARN.wall, tell); }
      const soft = inside || o.goal >= 0 ? 0.15 : YARN.wall;
      if (o.x < field.l + R) { o.x = field.l + R; bump(o, 1, 0, soft, tell); }
      if (o.x > field.r - R) { o.x = field.r - R; bump(o, -1, 0, soft, tell); }
      if (o.x < fl || o.x > fr) for (const s of [-1, 1]) {
        const y = gy + s * YARN.half;
        const from = inside ? -s : s;
        const gap = (o.y - y) * from;
        if (gap < R * 0.8 && gap > -R) { o.y = y + from * R * 0.8; bump(o, 0, from, 0.3, tell); }
      }
      if (o.goal < 0) for (const x of [fl, fr]) for (const s of [-1, 1]) {
        const y = gy + s * YARN.half;
        const dx = o.x - x;
        const dy = o.y - y;
        const d = hypot(dx, dy) || 1;
        const m = R * 0.9 + YARN.post;
        if (d >= m) continue;
        o.x = x + dx / d * m;
        o.y = y + dy / d * m;
        if (o.vx * dx / d + o.vy * dy / d < -120) tell({ e: 'post', x: n0(x), y: n0(y) });
        bump(o, dx / d, dy / d, 0.85, tell);
      }
      return inside && o.z < 130 && (o.x < fl - 14 || o.x > fr + 14) ? (o.x < fl ? 0 : 1) : -1;
    }
    // guess: the guest works out ahead what the host will say. Nothing that counts is decided there.
    function roll(o, dt, here, who, tell, guess) {
      o.cool = max(0, o.cool - dt);
      o.guard = max(0, o.guard - dt);
      o.quiet = max(0, o.quiet - dt);
      if (guess && (o.gone || o.goal >= 0)) return;
      if (o.gone) {
        o.gone += dt;
        o.vz -= 2000 * dt;
        o.z += o.vz * dt;
        o.x += o.vx * dt;
        o.y += o.vy * dt;
        if (o.y - o.z > H + 260) { set(null); tell({ e: 'out', kind: 'yarn' }); }
        return;
      }
      const score = get().score;
      if (o.goal >= 0) {
        o.wait -= dt;
        if (o.wait <= 0) {
          if (max(...score) < NEED) { faceOff(o); return; }
          o.goal = -1;
          o.gone = 1;
          o.vz = 380;
          o.vx = o.vy = 0;
          return;
        }
      }
      const n = Math.ceil(dt / 0.004);
      const h = dt / n;
      for (let k = 0; k < n; k++) {
        if (o.feet >= 0 && (o.goal >= 0 || !here[o.feet] || who[o.feet].off)) o.feet = -1;
        if (o.feet >= 0) push(o, who[o.feet], h, tell);
        const f = exp(-h * (o.goal >= 0 ? 6 : o.z > 4 ? 0.1 : YARN.slide));
        o.vx *= f;
        o.vy *= f;
        o.x += o.vx * h;
        o.y += o.vy * h;
        o.vz -= 1900 * h;
        o.z += o.vz * h;
        if (o.z < 0) {
          o.z = 0;
          if (o.vz < -500) tell({ e: 'thud', x: n0(o.x), y: n0(o.y), wall: 0 });
          o.vz = o.vz < -150 ? o.vz * -0.52 : 0;
        }
        const side = walls(o, tell);
        if (side >= 0 && o.goal < 0 && !guess) {
          o.goal = side;
          o.wait = 2.1;
          o.feet = -1;
          score[1 - side]++;
          tell({ e: 'goal', side, who: 1 - side, end: score[1 - side] >= NEED });
        }
        if (o.goal < 0 && o.z <= 95) for (let i = 0; i < 2; i++) if (here[i] && o.joined[i] && !who[i].off) meet(o, i, who[i], tell);
        const v = hypot(o.vx, o.vy);
        if (v > YARN.most) { o.vx *= YARN.most / v; o.vy *= YARN.most / v; }
        if (v < 5) o.vx = o.vy = 0;
      }
      o.rest = o.feet >= 0 && hypot(o.vx, o.vy) > 40 ? 0 : o.rest + dt;
      if (!guess && o.rest > 45) { o.gone = 1; o.vz = 380; }
    }
    function measure(dt, bodies, sizes) {
      last.forEach((c, i) => {
        const q = bodies[i];
        const e = 1 - exp(-dt / 0.03);
        c.vx += (clamp((q.x - c.x) / dt, -1900, 1900) - c.vx) * e;
        c.vy += (clamp((q.y - c.y) / dt, -1900, 1900) - c.vy) * e;
        c.x = q.x;
        c.y = q.y;
        c.size = max(0.4, sizes[i]);
        c.off = !sizes[i];
      });
    }

    let past = [];
    let ball = null;
    const ahead = {
      get yarn() { return ball; },
      step(now, dt, bodies, here, sizes, tell) {
        measure(dt, bodies, sizes);
        const o = get().yarn;
        if (!o) { ball = null; past = []; return; }
        past.push({ now, dt, here, last: last.map((c) => ({ ...c })), kicks: [] });
        while (past.length && now - past[0].now > 0.6) past.shift();
        if (!ball || ball.id !== o.id) ball = clone(o);
        roll(ball, dt, here, last, tell, true);
      },
      kick(slot, m, tell) { if (ball && kick(ball, slot, m, last[slot], tell) && past.length) past[past.length - 1].kicks.push([slot, m]); },
      heard(at) {
        const word = get().yarn;
        if (!word) return;
        const o = clone(word);
        for (const q of past) {
          for (const [i, m] of q.kicks) if (m.k > (word.k || 0)) { if (q.now <= at) Object.assign(o, { cool: 0, guard: 0 }); kick(o, i, m, q.last[i], deaf); }
          if (q.now > at) roll(o, q.dt, q.here, q.last, deaf, true);
        }
        ball = o;
      },
    };
    const slot2 = (v) => (v === 0 || v === 1 ? v : -1);
    return {
      drop, poke, ahead, measure,
      request(slot, m, o) {
        if (m.t === 'join') o.joined[slot] = true;
        else if (m.t === 'kick') { if (Number.isSafeInteger(m.k) && m.k > 0) o.k = m.k; kick(o, slot, m, last[slot], emit); }
      },
      step(dt, bodies, here, sizes) {
        measure(dt, bodies, sizes);
        const o = get().yarn;
        if (o) roll(o, dt, here, last, emit, false);
      },
      // From the other computer: every number is checked.
      clean(y) {
        if (!y || typeof y !== 'object' || Array.isArray(y)) return null;
        const num = (k, lo, hi, d = 0) => clamp(fin(y[k], d), lo, hi);
        return {
          id: fin(y.id), by: y.by === 1 ? 1 : 0, joined: [!!(y.joined && y.joined[0]), !!(y.joined && y.joined[1])],
          x: num('x', -2000, W + 2000, W / 2), y: num('y', -2000, H + 2000, H / 2), z: num('z', -2000, 6000), vx: num('vx', -3000, 3000), vy: num('vy', -3000, 3000), vz: num('vz', -4000, 4000),
          goal: slot2(y.goal), feet: slot2(y.feet), from: slot2(y.from), wait: num('wait', -1, 10), cool: num('cool', 0, 5), guard: num('guard', 0, 5), quiet: num('quiet', 0, 1), gone: num('gone', 0, 20), dir: num('dir', -1e4, 1e4), tap: num('tap', 0, 2), rest: num('rest', 0, 100), k: num('k', 0, 1e9),
        };
      },
      cleanScore: (s) => [0, 1].map((i) => clamp(Math.floor(fin(Array.isArray(s) ? s[i] : 0)), 0, NEED)),
    };
  }
  window.CatSoccer = { create, YARN, NEED };
})();
