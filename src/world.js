(function () {
  'use strict';
  const { hypot, min, max, exp, abs } = Math;
  const Soccer = window.CatSoccer || null;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const fin = (v, fallback = 0) => (Number.isFinite(+v) ? +v : fallback);
  const [W, H] = window.__DESK__ ? [1760, 990] : [1280, 720];
  const TUG = {
    gap: 300,
    power: 1450,
    drag: 7,
    stiff: 95,
    hold: 0.2,
    dig: 0.5,
    shake: [220, 1350],
    tire: 0.3,
    recover: 0.36,
    jerk: 1000,
    heave: [90, 330],
    win: 200,
  };
  const BALL = { r: 17, g: 1650, bounce: 0.5 };
  const REST = 14;
  const fresh = () => ({ strain: [0, 0], slip: [0, 0], breath: [1, 1], scrub: [0, 0], wind: [0, 0], heave: [0, 0], trip: [0, 0], cool: [0, 0] });

  function create(emit) {
    let S = { rope: null, ball: null, yarn: null, score: [0, 0] };
    const field = { l: 0, r: W, top: 0, sky: 0 };
    let nextId = 1;
    const noop = () => {};
    const soccer = Soccer ? Soccer.create({ W, H, field, emit, get: () => S, set(yarn, score) { S.yarn = yarn; if (score) S.score = score; } }) : null;
    const cleanYarn = (y) => (soccer && soccer.clean ? soccer.clean(y) : null);
    const cleanScore = (s) => (soccer && soccer.cleanScore ? soccer.cleanScore(s) : [0, 0]);
    const busy = [false, false];
    const ptr = [{ x: 0, y: 0, vx: 0, vy: 0, rest: 9 }, { x: 0, y: 0, vx: 0, vy: 0, rest: 9 }];

    function request(slot, m, remote = false) {
      if ((slot !== 0 && slot !== 1) || !m || typeof m !== 'object' || Array.isArray(m)) return;
      const { rope, ball, yarn } = S;
      const away = Math.random() - 0.5;
      if (m.t === 'drop' && m.kind === 'rope' && !(rope && (rope.hold[0] >= 0 || rope.hold[1] >= 0))) {
        S.rope = { id: Date.now() * 10 + nextId++ % 10, by: slot, joined: [slot === 0, slot === 1], hold: [-1, -1], tug: false, b: [[0, 0], [0, 0]], v: [[0, 0], [0, 0]], ten: 0, c: null, shift: 0, speed: 0, line: 0, rest: 0, age: 0, gone: 0, x: Math.round(W / 2 + away * 260), top: Math.round(field.sky), ...fresh() };
        emit({ e: 'drop', kind: 'rope', by: slot });
      } else if (m.t === 'drop' && m.kind === 'paper' && !(ball && !ball.read && !ball.gone)) {
        const by = remote ? slot : (m.by === 0 || m.by === 1 ? m.by : slot);
        const text = String(m.text || '').trim().slice(0, 80);
        const at = fin(m.at, 0);
        S.ball = { id: Date.now() * 10 + nextId++ % 10, by, text, at: at > 0 ? at : 0, joined: [by === 0 && slot === 0, by === 1 && slot === 1], x: W / 2 + away * 300, y: field.sky - 50, vx: away * -160, vy: 60, a: 0, w: away * 9, t: 0, hold: -1, gone: 0, read: false, rest: 0, cool: 0, hits: 0, still: 0 };
        emit({ e: 'drop', kind: 'paper', by });
      } else if (m.t === 'drop' && m.kind === 'yarn' && !yarn && soccer) {
        soccer.drop(slot, Date.now() * 10 + nextId++ % 10);
      } else if (yarn && soccer && (m.t === 'kick' || m.t === 'join' && m.kind === 'yarn')) {
        soccer.request(slot, m, yarn);
      } else if (m.t === 'poke') {
        if (m.kind === 'paper' && ball && !ball.gone) {
          ball.gone = 1;
          ball.hold = -1;
          ball.still = 0;
          ball.vy = -430;
          ball.vx += away * 160;
          ball.w = away * 24;
        } else if (m.kind === 'rope' && rope && !rope.gone) {
          endTug();
          rope.gone = 1;
          emit({ e: 'sink', kind: 'rope' });
        } else if (m.kind === 'yarn' && soccer) soccer.poke(yarn);
      } else if (m.t === 'lost' && rope && m.id === rope.id) {
        S.rope = null;
        emit({ e: 'out', kind: 'rope' });
      } else if (m.t === 'grab' && rope && m.kind === 'rope' && rope.hold[slot] < 0 && !rope.gone) {
        const end = rope.hold[1 - slot] === (m.end ? 1 : 0) ? (m.end ? 0 : 1) : (m.end ? 1 : 0);
        rope.hold[slot] = end;
        rope.joined[slot] = true;
        rope.rest = 0;
      } else if (m.t === 'grab' && ball && m.kind === 'paper' && ball.hold < 0 && !ball.gone) {
        ball.hold = slot;
        ball.still = 0;
        ball.joined[slot] = true;
        ball.rest = 0;
      } else if (m.t === 'release') {
        const vx = clamp(fin(m.vx, 0), -2600, 2600);
        const vy = clamp(fin(m.vy, 0), -2400, 2400);
        if (rope && rope.hold[slot] >= 0) {
          if (rope.tug && rope.ten > 0.22) {
            const p = rope.ten;
            endTug();
            emit({ e: 'plop', who: slot, power: p });
          } else {
            rope.hold[slot] = -1;
            rope.tug = false;
            if (rope.hold[1 - slot] < 0 && hypot(vx, vy) > 450) emit({ e: 'fling', vx, vy });
          }
        }
        if (ball && ball.hold === slot) {
          ball.hold = -1;
          ball.vx = vx;
          ball.vy = vy;
          ball.w = ball.vx / 60;
          ball.cool = 0.35;
          ball.hits = 0;
        }
      } else if (m.t === 'open' && ball) {
        ball.joined[slot] = true;
        ball.rest = 0;
        if (ball.hold === slot) ball.hold = -1;
        ball.vx = ball.vy = 0;
        ball.still = 40;
        if (slot !== ball.by && !ball.read) {
          ball.read = true;
          emit({ e: 'opened', who: slot });
        }
      } else if (m.t === 'close' && ball) {
        ball.still = 0;
      }
    }

    function endTug() {
      const r = S.rope;
      if (!r) return;
      Object.assign(r, fresh());
      r.hold = [-1, -1];
      r.tug = false;
      r.ten = 0;
      r.rest = 0;
      r.shift = 0;
      r.c = null;
    }

    function tug(r, dt) {
      const b = r.b;
      const v = r.v;
      const ease = (tau) => 1 - exp(-dt / tau);
      r.age += dt;
      const warm = clamp(r.age / 0.6, 0.25, 1);
      const drag = TUG.drag / (1 + clamp((r.age - 12) * 0.12, 0, 2));
      const luck = r.luck * clamp((r.age - 14) * 0.5, 0, 8);
      let dx = b[1][0] - b[0][0];
      let dy = b[1][1] - b[0][1];
      let d = max(hypot(dx, dy), 1);
      const lean = [0, 0];
      const along = [0, 0];
      const force = [0, 0];
      const fired = [false, false];

      for (let i = 0; i < 2; i++) {
        const s = i ? 1 : -1;
        const ox = dx / d * s;
        const oy = dy / d * s;
        const p = ptr[i];
        const px = p.x - b[i][0];
        const py = p.y - b[i][1];
        const speed = hypot(p.vx, p.vy);
        const away = p.vx * ox + p.vy * oy;
        along[i] = px * ox + py * oy;
        lean[i] = clamp((along[i] - 20) / 180, 0, 1);
        const shaking = clamp((speed - TUG.shake[0]) / (TUG.shake[1] - TUG.shake[0]), 0, 1);
        r.scrub[i] += (shaking - r.scrub[i]) * ease(shaking > r.scrub[i] ? 0.11 : 0.24);
        const e = r.scrub[i];
        r.breath[i] = clamp(r.breath[i] + dt * (e > 0.25 ? -TUG.tire * e : TUG.recover * (1 - e)), 0, 1);
        r.cool[i] = max(0, r.cool[i] - dt);
        if (away > TUG.jerk && r.wind[i] > 0.4 && !r.cool[i]) {
          fired[i] = true;
          r.heave[i] = r.wind[i];
          r.wind[i] = 0;
          r.cool[i] = 0.4;
          r.breath[i] = max(0, r.breath[i] - 0.1);
        } else if (e < 0.35) r.wind[i] = min(1, r.wind[i] + dt * (away < -120 ? 2.4 : 0.85));
        else r.wind[i] = max(0, r.wind[i] - dt * 1.6);
        r.heave[i] = max(0, r.heave[i] - dt / 0.42 * (fired[i] ? 0 : 1));
        r.trip[i] = max(0, r.trip[i] - dt / 0.6);
      }
      for (let i = 0; i < 2; i++) {
        if (!fired[i]) continue;
        const j = 1 - i;
        const s = i ? 1 : -1;
        const w = r.heave[i];
        const go = warm * (TUG.heave[0] + TUG.heave[1] * w) * (0.55 + 0.45 * r.breath[i]);
        const caught = clamp(1 - r.scrub[j] * 2 * r.breath[j] - r.heave[j] * 0.8, 0, 1);
        v[i][0] += dx / d * s * go;
        v[i][1] += dy / d * s * go;
        v[j][0] += dx / d * s * go * (0.2 + 0.8 * caught);
        v[j][1] += dy / d * s * go * (0.2 + 0.8 * caught);
        if (caught > 0.3) r.trip[j] = max(r.trip[j], w * caught);
        emit({ e: 'heave', who: i, power: w, held: caught < 0.35 });
      }
      for (let i = 0; i < 2; i++) {
        force[i] = warm * (1 + (i ? luck : -luck)) * (TUG.hold * lean[i] + TUG.dig * r.scrub[i] * (0.28 + 0.72 * r.breath[i])) * (1 - 0.75 * r.trip[i]);
      }

      const n = Math.ceil(dt / 0.004);
      const h = dt / n;
      for (let k = 0; k < n; k++) {
        dx = b[1][0] - b[0][0];
        dy = b[1][1] - b[0][1];
        d = max(hypot(dx, dy), 1);
        const a = [dx / d, dy / d];
        const apart = (v[1][0] - v[0][0]) * a[0] + (v[1][1] - v[0][1]) * a[1];
        const pull = d > TUG.gap ? max(0, TUG.stiff * (d - TUG.gap) + 7 * apart) : 0;
        r.ten += (clamp(pull / TUG.power, 0, 1) - r.ten) * (1 - exp(-h / 0.05));
        for (let i = 0; i < 2; i++) {
          const s = i ? 1 : -1;
          const out = [a[0] * s, a[1] * s];
          const go = along[i] > 20 || r.scrub[i] > 0.25 ? force[i] * TUG.power : clamp((along[i] - 20) * 5, -700, 0);
          const push = d < 120 ? (120 - d) * 60 : 0;
          v[i][0] += (out[0] * (go - pull + push) - v[i][0] * drag) * h;
          v[i][1] += (90 * (r.line - b[i][1]) - 19 * v[i][1]) * h;
          b[i][0] = clamp(b[i][0] + v[i][0] * h, 55, W - 55);
          b[i][1] = clamp(b[i][1] + v[i][1] * h, 130, H - 12);
          const e = 1 - exp(-h / 0.07);
          const dragged = -(v[i][0] * out[0] + v[i][1] * out[1]);
          r.strain[i] += (clamp(force[i] * 0.8 + r.ten * 0.4 + r.heave[i] * 0.5, 0, 1) - r.strain[i]) * e;
          r.slip[i] += (clamp((dragged - 12) / 110, 0, 1) * clamp(r.ten * 3, 0, 1) - r.slip[i]) * e;
        }
      }
      const mx = (b[0][0] + b[1][0]) / 2;
      const my = (b[0][1] + b[1][1]) / 2;
      if (!r.live) {
        r.live = [0, 1].every((i) => lean[i] > 0.2 || r.scrub[i] > 0.3) || r.age > 4;
        r.c = [mx, my];
        r.goal = [0, 1].map((i) => clamp((b[i][0] < b[1 - i][0] ? b[i][0] - 55 : W - 55 - b[i][0]) - 12, 80, TUG.win));
      }
      const before = r.shift;
      r.shift = ((mx - r.c[0]) * dx + (my - r.c[1]) * dy) / d;
      r.speed += ((r.shift - before) / dt - r.speed) * ease(0.12);
      if (abs(r.shift) > r.goal[r.shift > 0 ? 1 : 0]) {
        const who = r.shift > 0 ? 1 : 0;
        const win = b[who];
        const lose = b[1 - who];
        const way = win[0] >= lose[0] ? 1 : -1;
        let x = win[0] + way * 215;
        if (x < 80 || x > W - 80) x = win[0] - way * 170;
        const y = clamp(win[1] + 26, 130, H - 12);
        endTug();
        emit({ e: 'win', who, x: Math.round(x), y: Math.round(y) });
      }
    }

    function step(dt, input, bodies, here, sizes = [1, 1]) {
      dt = min(dt, 0.05);
      if (soccer) soccer.step(dt, bodies, here, sizes);
      for (let i = 0; i < 2; i++) {
        const p = ptr[i];
        const q = input[i];
        const k = 1 - exp(-dt / 0.04);
        p.vx += ((q.x - p.x) / dt - p.vx) * k;
        p.vy += ((q.y - p.y) / dt - p.vy) * k;
        p.rest = hypot(q.x - p.x, q.y - p.y) > 0.6 ? 0 : p.rest + dt;
        p.x = q.x;
        p.y = q.y;
      }
      const r = S.rope;
      if (r && r.gone) {
        r.gone += dt;
        if (r.gone > 2.2) { S.rope = null; emit({ e: 'out', kind: 'rope' }); }
      } else if (r) {
        const both = r.hold[0] >= 0 && r.hold[1] >= 0;
        if (both && !r.tug && hypot(bodies[1].x - bodies[0].x, bodies[1].y - bodies[0].y) >= TUG.gap - 6) {
          r.tug = true;
          r.b = bodies.map((q) => [q.x, q.y]);
          r.v = [[0, 0], [0, 0]];
          Object.assign(r, fresh());
          r.c = null;
          r.age = 0;
          r.speed = 0;
          r.line = clamp((bodies[0].y + bodies[1].y) / 2, 190, H - 58);
          r.live = false;
          r.luck = Math.random() < 0.5 ? 0.025 : -0.025;
          emit({ e: 'taut' });
        }
        if (r.tug) tug(r, dt);
        r.rest = r.hold[0] >= 0 || r.hold[1] >= 0 ? 0 : r.rest + dt;
        if (r.rest > REST) { S.rope = null; emit({ e: 'leave', kind: 'rope' }); }
      }
      S.field = field;
      const o = S.ball;
      if (o) {
        o.cool = max(0, o.cool - dt);
        o.t += dt;
        if (o.hold >= 0) {
          const p = input[o.hold];
          const n = Math.ceil(dt / 0.004);
          const h = dt / n;
          for (let i = 0; i < n; i++) {
            o.vx += (520 * (p.x - o.x) - 30 * o.vx) * h;
            o.vy += (520 * (min(p.y, H - BALL.r) - o.y) - 30 * o.vy) * h;
            o.x += o.vx * h;
            o.y += o.vy * h;
          }
          o.w += (o.vx * 0.012 - o.w) * (1 - exp(-dt / 0.1));
          o.a += o.w * dt;
        } else if (o.still > 0) o.still -= dt;
        else {
          const n = Math.ceil(dt / 0.004);
          const h = dt / n;
          const floor = o.gone ? 1e9 : H - BALL.r;
          for (let i = 0; i < n; i++) {
            const v = hypot(o.vx, o.vy);
            const drag = 0.00055 * v;
            o.vx += (-o.vx * drag + (o.y < H - 90 && v > 300 ? Math.sin(o.t * 7 + o.id % 7) * 150 : 0)) * h;
            o.vy += (BALL.g - o.vy * drag) * h;
            o.x += o.vx * h;
            o.y += o.vy * h;
            o.a += o.w * h;
            if (o.y > floor) {
              o.y = floor;
              if (o.vy > 110) {
                const kickX = Math.sin(o.a * 3.1 + o.id % 5) * o.vy * 0.16;
                if (o.vy > 260) emit({ e: 'crumple', x: Math.round(o.x), v: Math.round(o.vy) });
                o.vy *= -BALL.bounce;
                o.vx = o.vx * 0.86 + kickX;
                o.w = o.vx / BALL.r * 0.8 + kickX * 0.02;
              } else {
                o.vy = 0;
                o.vx *= exp(-h * 2.6);
                o.w += (o.vx / BALL.r - o.w) * min(1, h * 26);
                if (abs(o.vx) < 7) { o.vx = 0; o.w *= exp(-h * 14); }
              }
            }
          }
          if (o.x < field.l - 70 || o.x > field.r + 70 || o.y > H + 260 || o.y < field.top - 2500) {
            S.ball = null;
            emit({ e: 'out', kind: 'paper' });
            return;
          }
          for (let i = 0; i < 2; i++) {
            if (o.gone || !o.joined[i] || !here[i] || o.cool || hypot(o.vx, o.vy) < 240) continue;
            const c = bodies[i];
            const t = bodies[1 - i];
            if (hypot(o.x - c.x, (o.y - (c.y - 48)) * 0.8) > 56) continue;
            const time = 0.85;
            const tx = t.x + (Math.random() - 0.5) * 260;
            const ty = t.y - 60;
            o.vx = clamp((tx - o.x) / time, -1100, 1100);
            o.vy = clamp((ty - o.y) / time - BALL.g * time / 2, -1200, 200);
            o.cool = 0.3;
            o.hits++;
            o.rest = 0;
            emit({ e: 'swat', who: i, side: o.x < c.x ? -1 : 1 });
          }
        }
        o.rest = o.hold >= 0 || !o.read || o.still > 0 ? 0 : o.rest + dt;
        if (o.rest > REST) { S.ball = null; emit({ e: 'leave', kind: 'paper' }); }
      }
    }

    function applyRemote(raw) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return;
      const numArr2 = (a, lo, hi) => (Array.isArray(a) && a.length === 2 ? [clamp(fin(a[0]), lo, hi), clamp(fin(a[1]), lo, hi)] : [0, 0]);
      const next = { rope: null, ball: null, yarn: cleanYarn(raw.yarn), score: cleanScore(raw.score) };
      if (raw.field && typeof raw.field === 'object') {
        next.field = { l: clamp(fin(raw.field.l, 0), -4000, 4000), r: clamp(fin(raw.field.r, W), -4000, 6000), top: clamp(fin(raw.field.top, 0), -2000, 2000), sky: clamp(fin(raw.field.sky, 0), -2000, 2000) };
      }
      if (raw.rope && typeof raw.rope === 'object') {
        const r = raw.rope;
        const hold = Array.isArray(r.hold) && r.hold.length === 2 ? r.hold.map((v) => (v === 0 || v === 1 ? v : -1)) : [-1, -1];
        next.rope = {
          id: fin(r.id, 0),
          by: r.by === 1 ? 1 : 0,
          joined: [!!(r.joined && r.joined[0]), !!(r.joined && r.joined[1])],
          hold,
          tug: !!r.tug,
          b: Array.isArray(r.b) && r.b.length === 2 ? [numArr2(r.b[0], -200, W + 200), numArr2(r.b[1], -200, W + 200)] : [[0, 0], [0, 0]],
          v: Array.isArray(r.v) && r.v.length === 2 ? [numArr2(r.v[0], -5000, 5000), numArr2(r.v[1], -5000, 5000)] : [[0, 0], [0, 0]],
          ten: clamp(fin(r.ten, 0), 0, 1),
          c: Array.isArray(r.c) && r.c.length === 2 ? numArr2(r.c, -200, W + 200) : null,
          goal: Array.isArray(r.goal) && r.goal.length === 2 ? [clamp(fin(r.goal[0], TUG.win), 40, TUG.win), clamp(fin(r.goal[1], TUG.win), 40, TUG.win)] : [TUG.win, TUG.win],
          shift: clamp(fin(r.shift, 0), -TUG.win * 2, TUG.win * 2),
          speed: clamp(fin(r.speed, 0), -3000, 3000),
          line: clamp(fin(r.line, 0), -200, H + 200),
          rest: clamp(fin(r.rest, 0), 0, 60),
          age: clamp(fin(r.age, 0), 0, 3600),
          gone: clamp(fin(r.gone, 0), 0, 10),
          x: clamp(fin(r.x, W / 2), -200, W + 200),
          top: clamp(fin(r.top, 0), -2000, H),
          strain: numArr2(r.strain, 0, 1),
          slip: numArr2(r.slip, 0, 1),
          breath: numArr2(r.breath, 0, 1),
          scrub: numArr2(r.scrub, 0, 1),
          wind: numArr2(r.wind, 0, 1),
          heave: numArr2(r.heave, 0, 1),
          trip: numArr2(r.trip, 0, 1),
          cool: numArr2(r.cool, 0, 5),
        };
      }
      if (raw.ball && typeof raw.ball === 'object') {
        const b = raw.ball;
        next.ball = {
          id: fin(b.id, 0),
          by: b.by === 1 ? 1 : 0,
          text: String(b.text || '').slice(0, 80),
          at: fin(b.at, 0),
          joined: [!!(b.joined && b.joined[0]), !!(b.joined && b.joined[1])],
          x: clamp(fin(b.x, W / 2), -2000, W + 2000),
          y: clamp(fin(b.y, 0), -3000, H + 500),
          vx: clamp(fin(b.vx, 0), -3000, 3000),
          vy: clamp(fin(b.vy, 0), -3000, 3000),
          a: clamp(fin(b.a, 0), -1000, 1000),
          w: clamp(fin(b.w, 0), -100, 100),
          t: clamp(fin(b.t, 0), 0, 36000),
          hold: b.hold === 0 || b.hold === 1 ? b.hold : -1,
          gone: clamp(fin(b.gone, 0), 0, 10),
          read: !!b.read,
          rest: clamp(fin(b.rest, 0), 0, 60),
          cool: clamp(fin(b.cool, 0), 0, 5),
          hits: clamp(fin(b.hits, 0), 0, 1000),
          still: clamp(fin(b.still, 0), 0, 60),
        };
      }
      if (next.field) Object.assign(field, next.field);
      S = next;
    }

    const round = (k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 100) / 100 : v);
    return {
      request,
      step,
      applyRemote,
      ahead: soccer ? soccer.ahead : { yarn: null, step: noop, kick: noop, heard: noop },
      TUG,
      field,
      busy,
      get state() { return S; },
      set state(v) { S = v; },
      pack: () => JSON.parse(JSON.stringify(S, round)),
      drop() { S.rope = S.yarn = null; S.score = [0, 0]; if (S.ball) S.ball.hold = -1; },
    };
  }
  window.World = { create, W, H, TUG, BALL, YARN: Soccer ? Soccer.YARN : { r: 26, deep: 74, half: 108, post: 9 } };
})();
