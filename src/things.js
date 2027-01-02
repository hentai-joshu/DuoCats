(function () {
  'use strict';
  const { W, H, BALL, YARN = { r: 26, deep: 74, half: 108, post: 9 } } = window.World;
  const { sin, cos, PI, hypot, min, max, exp, abs, sign } = Math;
  const { getStroke } = window.PerfectFreehand;
  const { smooth, INK } = window.Bubble;
  const RED = '#dc3440';
  const WINE = '#a51f2e';
  const EDGE = '#fbfaf6';
  const AMBER = '#f0b63a';
  const WOOL_BASE = '#f6e7cd';
  const WOOL_WRAP = '#dc5747';
  const WOOL_LINE = '#b93f31';
  const WOOL_TEAL = '#3f8c8c';
  const LINK = 226;
  const N = 26;
  const COAT = ['#0a0a0b', '#f2963a'];

  const pen = (pts, size, thin = 0.7) => {
    const s = getStroke(pts, { size, thinning: thin, simulatePressure: false, smoothing: 0.5, streamline: 0.2, last: true });
    return new Path2D(s.length > 3 ? smooth(s) : '');
  };
  const pressed = (pts) => pts.map(([x, y], i) => [x, y, 0.25 + 0.65 * sin(PI * min(1, i / (pts.length - 1) * 0.9 + 0.08))]);
  function edge(g, path, w = 6) {
    g.lineJoin = g.lineCap = 'round';
    g.strokeStyle = EDGE;
    g.lineWidth = w;
    g.stroke(path);
  }

  function curve(pts) {
    const p = new Path2D();
    p.moveTo(...pts[0]);
    for (let i = 1; i < pts.length - 1; i++) p.quadraticCurveTo(...pts[i], (pts[i][0] + pts[i + 1][0]) / 2, (pts[i][1] + pts[i + 1][1]) / 2);
    p.lineTo(...pts[pts.length - 1]);
    return p;
  }

  function bow(g, x, y, k, turn, only) {
    g.save();
    g.translate(x, y);
    g.rotate(turn);
    g.scale(k, k);
    const p = new Path2D('M0 0C-5 -11 -20 -13 -21 -4C-22 5 -8 6 0 0C5 -11 20 -13 21 -4C22 5 8 6 0 0M-1 1C-5 8 -8 13 -14 16L-7 18C-3 14 0 8 1 2M1 1C5 8 8 13 14 16L7 18C3 14 0 8 -1 2');
    if (only !== 'fill') edge(g, p, 7);
    if (only !== 'edge') {
      g.fillStyle = RED; g.fill(p); g.strokeStyle = RED; g.lineWidth = 1.6; g.stroke(p);
      g.strokeStyle = WINE; g.lineWidth = 1.5; g.stroke(new Path2D('M-5 -2C-9 -5 -13 -6 -16 -4M5 -2C9 -5 13 -6 16 -4'));
      g.fillStyle = WINE; g.beginPath(); g.ellipse(0, 0.5, 4, 4.6, 0, 0, 2 * PI); g.fill();
    }
    g.restore();
  }

  function rope(cx = W / 2, top = 0) {
    const pts = Array.from({ length: N }, (_, i) => {
      const u = i / (N - 1);
      const a = u * 7.5;
      const x = cx + sin(a) * 38 + (u - 0.5) * 90;
      const y = top - 70 + cos(a * 0.8) * 34 - u * 60;
      return { x, y, px: x - 1.6 * cos(a) - 0.9, py: y - 2.2 - 1.2 * u };
    });
    let sunk = false;
    let left = 0;
    let clock = 0;
    function step(pins) {
      const h = 1 / 120;
      for (const p of pts) {
        const v = hypot(p.x - p.px, p.y - p.py);
        const f = 0.9985 - min(0.02, v * 0.0011);
        const vx = (p.x - p.px) * f;
        const vy = (p.y - p.py) * f;
        p.px = p.x; p.py = p.y; p.x += vx; p.y += vy + 1700 * h * h;
      }
      const seg = LINK / (N - 1);
      for (let k = 0; k < 14; k++) {
        if (pins[0]) { pts[0].x = pins[0][0]; pts[0].y = pins[0][1]; }
        if (pins[1]) { pts[N - 1].x = pins[1][0]; pts[N - 1].y = pins[1][1]; }
        for (let i = 0; i < N - 1; i++) {
          const a = pts[i];
          const b = pts[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const d = hypot(dx, dy) || 1e-3;
          if (d < seg) continue;
          const wa = pins[0] && i === 0 ? 0 : 1;
          const wb = pins[1] && i === N - 2 ? 0 : 1;
          if (wa + wb === 0) continue;
          const m = (d - seg) / d / (wa + wb);
          a.x += dx * m * wa; a.y += dy * m * wa; b.x -= dx * m * wb; b.y -= dy * m * wb;
        }
      }
      if (!sunk) pts.forEach((p, i) => {
        if (p.y <= H - 6) return;
        const vy = p.y - p.py;
        const end = i < 2 || i > N - 3;
        p.y = H - 6;
        p.px = p.x - (p.x - p.px) * (vy > 1 ? 0.93 : 0.8);
        p.py = vy > 1.4 ? p.y + vy * (end ? 0.42 : 0.24) : p.y;
      });
    }
    return {
      pts,
      end: (i) => pts[i ? N - 1 : 0],
      update(dt, pins) { clock += dt; left = min(left + dt, 0.06); while (left > 1 / 120) { step(pins); left -= 1 / 120; } },
      toss(vx, vy) { pts.forEach((p, i) => { const w = 0.9 + 0.2 * sin(i * 0.7); p.px = p.x - vx / 120 * w; p.py = p.y - vy / 120 * w; }); },
      sink() { sunk = true; pts.forEach((p, i) => { p.py = p.y + 3.4 + sin(i * 0.9) * 0.8; p.px = p.x + sin(i * 0.7) * 1.2; }); },
      get sunk() { return sunk; },
      out: (l, r) => pts.every((p) => p.x < l - 26 || p.x > r + 26 || p.y > H + 120),
      near: (x, y) => min(...pts.map((p) => hypot(p.x - x, p.y - y))),
      get speed() { return pts.reduce((m, p) => max(m, hypot(p.x - p.px, p.y - p.py) * 120), 0); },
      fling(vx, vy) { pts.forEach((p, i) => { const w = sin(i / (N - 1) * PI); p.px = p.x - vx / 120 * (0.5 + w); p.py = p.y - vy / 120 * (0.5 + w); }); },
      draw(g, ten, held, alpha = 1, twang = 0, knotX = null) {
        g.save();
        g.globalAlpha = alpha;
        const a = pts[0];
        const b = pts[N - 1];
        const d = hypot(b.x - a.x, b.y - a.y) || 1;
        const nx = -(b.y - a.y) / d;
        const ny = (b.x - a.x) / d;
        const s = min(1, ten * 2.4);
        const hum = ten * ten * 2.2 + twang * 9;
        const at = pts.map((p, i) => {
          const u = i / (N - 1);
          const w = sin(u * PI) * hum * sin(clock * (twang > 0.05 ? 62 : 95) + u * 6);
          return [(p.x * (1 - s) + (a.x + (b.x - a.x) * u) * s) + nx * w, (p.y * (1 - s) + (a.y + (b.y - a.y) * u) * s) + ny * w];
        });
        let c = N >> 1;
        let m = at[c];
        if (knotX !== null) for (let i = 4; i < N - 5; i++) {
          const p = at[i];
          const q = at[i + 1];
          const u = (knotX - p[0]) / (q[0] - p[0] || 1);
          if (u >= 0 && u <= 1) { c = i; m = [knotX, p[1] + (q[1] - p[1]) * u]; break; }
        }
        const line = curve(at);
        const thick = 5.6 - ten * 1.6;
        const turn = Math.atan2(at[c + 1][1] - at[c - 1][1], at[c + 1][0] - at[c - 1][0]);
        const flat = abs(turn) > PI / 2 ? turn - PI * sign(turn) : turn;
        const loops = [0, 1].filter((i) => !held[i]).map((i) => { const p = new Path2D(); p.arc(at[i ? N - 1 : 0][0], at[i ? N - 1 : 0][1] - 10, 10, 0, 2 * PI); return p; });
        edge(g, line, thick + 5.5);
        for (const p of loops) edge(g, p, thick + 5.5);
        bow(g, ...m, 1, flat, 'edge');
        g.strokeStyle = RED; g.lineWidth = thick; g.stroke(line);
        for (const p of loops) g.stroke(p);
        g.strokeStyle = WINE; g.lineWidth = 1.1; g.setLineDash([2.5, 7]); g.stroke(line); g.setLineDash([]);
        bow(g, ...m, 1, flat, 'fill');
        g.restore();
        return m;
      },
    };
  }

  function gauge(g, r, knot, clock, show) {
    if (!r.c || show < 0.01) return;
    const [ax] = r.b[0];
    const [bx] = r.b[1];
    const way = bx > ax ? 1 : -1;
    const y = r.c[1] + 40;
    const cx = r.c[0];
    const L = cx - r.goal[way > 0 ? 0 : 1];
    const R = cx + r.goal[way > 0 ? 1 : 0];
    const x = max(L, min(R, cx + r.shift * way));
    const leader = r.shift > 0 ? 1 : 0;
    const h = 15;
    const bar = (x0, x1, hh = h) => { const p = new Path2D(); p.roundRect(x0, y - hh / 2, max(0.1, x1 - x0), hh, hh / 2); return p; };
    g.save();
    g.globalAlpha = show;
    g.shadowColor = 'rgba(30,40,45,.22)'; g.shadowBlur = 5; g.shadowOffsetY = 2;
    g.fillStyle = EDGE; g.fill(bar(L - 13, R + 13, h + 9)); g.shadowColor = 'transparent';
    g.fillStyle = '#d5d8d1'; g.fill(bar(L - 8, R + 8));
    for (const [q, who] of [[L, way > 0 ? 0 : 1], [R, way > 0 ? 1 : 0]]) {
      g.fillStyle = COAT[who];
      g.beginPath();
      g.arc(q, y, h / 2 + (who === leader ? 2.2 * abs(r.shift) / r.goal[who] * (1 + sin(clock * 9)) : 0), 0, 2 * PI);
      g.fill();
    }
    if (abs(x - cx) > 1) { g.save(); g.clip(bar(L, R)); g.fillStyle = COAT[leader]; g.fillRect(min(x, cx), y - h, abs(x - cx), h * 2); g.restore(); }
    g.fillStyle = 'rgba(28,33,29,.32)';
    for (let q = 40; q < 220; q += 40) for (const s of [-1, 1]) if (cx + q * s > L + 10 && cx + q * s < R - 10) { g.beginPath(); g.arc(cx + q * s, y, 1.7, 0, 2 * PI); g.fill(); }
    g.fillStyle = INK; g.fillRect(cx - 1.6, y - h / 2 - 5, 3.2, h + 10);
    g.strokeStyle = RED; g.lineWidth = 2; g.setLineDash([1, 5.5]); g.lineCap = 'round'; g.beginPath(); g.moveTo(knot[0], knot[1] + 22); g.lineTo(x, y - 12); g.stroke(); g.setLineDash([]);
    g.beginPath(); g.arc(x, y, 9, 0, 2 * PI); g.fillStyle = EDGE; g.fill(); g.beginPath(); g.arc(x, y, 6.2, 0, 2 * PI); g.fillStyle = RED; g.fill();
    const v = r.speed * way;
    const go = min(1, max(0, (abs(v) - 5) / 28));
    const s = v > 0 ? 1 : -1;
    if (go > 0) for (let i = 0; i < 3; i++) {
      const u = (clock * (0.9 + go * 1.6) + i / 3) % 1;
      const px = knot[0] + s * (26 + u * 62);
      const py = knot[1] - 34;
      g.globalAlpha = show * go * sin(PI * u);
      const p = pen([[px - s * 6, py - 10, 0.35], [px + s * 5, py, 0.95], [px - s * 6, py + 10, 0.3]], 9.5, 0.55);
      edge(g, p, 5); g.fillStyle = COAT[v > 0 === way > 0 ? 1 : 0]; g.fill(p);
    }
    g.restore();
  }

  const BALLS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => {
    const a = i / 10 * 2 * PI;
    const q = [1, 0.88, 1.06, 0.9, 1.02, 0.86, 1.05, 0.93, 1.03, 0.89][i];
    return [cos(a) * 17 * q, sin(a) * 17 * q];
  });
  function ball(g, k) {
    const p = new Path2D();
    BALLS.forEach((q, i) => (i ? p.lineTo(q[0] * k, q[1] * k) : p.moveTo(q[0] * k, q[1] * k)));
    p.closePath();
    g.strokeStyle = INK; g.lineWidth = 7.4 * k; g.lineJoin = 'round'; g.globalAlpha *= 0.13; g.stroke(p); g.globalAlpha /= 0.13;
    edge(g, p, 5.5 * k); g.fillStyle = '#fffefb'; g.fill(p); g.strokeStyle = INK; g.lineWidth = 1.7 * k; g.stroke(p);
    g.fillStyle = '#e1e3dd'; g.beginPath(); for (const i of [0, 1, 2]) g.lineTo(BALLS[i][0] * k * 0.95, BALLS[i][1] * k * 0.95); g.lineTo(3 * k, 3 * k); g.closePath(); g.fill();
    g.fillStyle = INK;
    for (const q of [[[14, 2], [4, 3], [-4, -2], [-12, -9]], [[4, 3], [2, 9], [-3, 15]], [[-4, -2], [1, -8], [5, -14]]]) g.fill(pen(pressed(q.map(([a, b]) => [a * k, b * k])), 2.6 * k));
  }
  function paper(g, x, y, rot, squash = 1, k = 1) {
    const up = max(0, H - BALL.r * k - y);
    g.save();
    g.fillStyle = `rgba(30,40,45,${0.2 * exp(-up / 160)})`; g.beginPath(); g.ellipse(x, H, 17 * k * (1 + up / 500), 4, 0, 0, 2 * PI); g.fill();
    g.translate(x, y); g.scale(1 / squash, squash); g.rotate(rot); ball(g, k);
    g.restore();
  }

  function stripes(g, list) {
    g.strokeStyle = 'rgba(255,254,251,.92)'; g.lineWidth = 3.4; g.lineCap = 'round';
    for (const d of list) g.stroke(new Path2D(d));
  }

  const CO = 16;
  const RO = 8;
  const GAP = 8.6;
  const MID = (CO - 1) / 2;
  function cloth(cx, top) {
    const pt = [];
    const o = { x: cx, y: top - 70, vx: 0, vy: 90, a: 0, w: 0 };
    for (let j = 0; j < RO; j++) for (let i = 0; i < CO; i++) pt.push({ x: cx + (i - MID) * GAP * 0.9, y: top - 90 + j * GAP * 0.55, vx: 0, vy: 90, tx: 0, ty: 0, k: 19 + 2.6 * sin(i * 0.42 + j * 0.5 + 1), i, j });
    const at = (i, j) => pt[j * CO + i];
    let mode = 'fly';
    let t = Math.random() * 6;
    let age = 0;
    let sunk = false;
    let held = null;
    let thrown = false;
    let swing = 0;
    let swingV = 0;
    const go = (m) => { if (m !== mode) mode = m; };

    function hill(env, x) {
      let y = env.floor;
      for (const [cx2, cy, r] of env.round) {
        const dx = abs(x - cx2);
        const m = r + 3;
        if (dx < m) y = min(y, cy - Math.sqrt(m * m - dx * dx));
        else if (dx < m + 12) y = min(y, cy + (env.floor - cy) * ((dx - m) / 12));
      }
      return y;
    }
    function lay(env) {
      const xs = new Array(CO);
      const c = env.aim;
      for (const s of [-1, 1]) {
        let x = c;
        let y = hill(env, c);
        let i = s < 0 ? Math.floor(MID) : Math.ceil(MID);
        let need = GAP * 0.5;
        while (i >= 0 && i < CO) {
          const nx = x + s * 1.2;
          const ny = hill(env, nx);
          need -= hypot(1.2, min(5, abs(ny - y)));
          x = nx; y = ny;
          if (need <= 0) { xs[i] = [x, y]; i += s; need += GAP; }
        }
      }
      for (let i = 0; i < CO; i++) for (let j = 0; j < RO; j++) {
        const [x, y] = xs[i];
        const p = at(i, j);
        const low = env.floor + 3 - (RO - 1 - j) * 1.1;
        const fold = sin(i * 1.75) * 2.6 * j / RO;
        p.tx = x + fold + (x - c) * 0.012 * j;
        p.ty = min(y - 1 + j * GAP * (0.9 + 0.05 * sin(i * 1.75 + 1)), low);
      }
    }
    function step(env, h) {
      t += h; age += h;
      if (mode === 'fly') {
        const ground = env.round.length ? hill(env, o.x) : env.floor;
        const calm = thrown ? 0.4 : min(1, max(0, (ground - o.y - 30) / 240));
        o.vx += (sin(t * 2.7) * 300 * calm + (env.aim === undefined || thrown ? 0 : (env.aim - o.x) * 9 - o.vx * 1.5) - o.vx * (thrown ? 0.7 : 1.6)) * h;
        o.vy += (1250 - o.vy * (thrown ? 0.9 : 3.1) - (thrown ? 0 : abs(sin(t * 2.7)) * 240 * calm)) * h;
        o.w += ((thrown ? 0 : (cos(t * 2.7) * 0.26 * calm - o.a) * 40) - o.w * (thrown ? 0.6 : 9)) * h;
        o.x += o.vx * h; o.y += o.vy * h; o.a += o.w * h;
        const c = cos(o.a);
        const s = sin(o.a);
        const fast = min(1, hypot(o.vx, o.vy) / 900);
        for (let j = 0; j < RO; j++) for (let i = 0; i < CO; i++) {
          const u = (i - MID) / MID;
          const p = at(i, j);
          const x = u * MID * GAP * (0.94 - 0.2 * fast * (thrown ? 1 : 0));
          const y = (j - (RO - 1) / 2) * GAP * (thrown ? 0.8 : 0.58) - (u * u - 0.35) * 13 + sin(i * 0.7 - t * (8 + 6 * fast) + j * 0.35) * (4.5 + 4 * fast);
          p.tx = o.x + x * c - y * s; p.ty = o.y + x * s + y * c;
        }
        if (!sunk && o.vy > 0 && o.y > ground - 16) go(env.round.length ? 'lie' : 'heap');
      } else if (mode === 'lie') { lay(env); o.x = env.aim; o.y = at(8, 3).y; }
      else if (mode === 'held') {
        const acc = -(held.x - o.x) / max(h, 1e-3) * 0.0016;
        swingV += ((max(-1.1, min(1.1, acc)) - swing) * 60 - swingV * 7) * h; swing += swingV * h;
        o.vx += ((held.x - o.x) / max(h, 1e-3) - o.vx) * 0.12; o.vy += ((held.y - o.y) / max(h, 1e-3) - o.vy) * 0.12;
        o.x = held.x; o.y = held.y;
        const c = cos(swing);
        const s = sin(swing);
        for (let j = 0; j < RO; j++) for (let i = 0; i < CO; i++) {
          const di = i - held.i;
          const dj = j - held.j * 0.5;
          const down = abs(di) * GAP * 0.52 + max(0, dj) * GAP * 0.92;
          const x = di * GAP * (0.2 + 0.36 * min(1, down / 70)) + sin(i * 0.9 + t * 3) * 2;
          const y = down + sin(i * 1.25) * 2.4;
          const p = at(i, j);
          p.tx = o.x + x * c - y * s * 0.9; p.ty = o.y + x * s * 0.4 + y * c;
          if (!sunk) p.ty = min(p.ty, env.floor + j);
        }
      } else for (let j = 0; j < RO; j++) for (let i = 0; i < CO; i++) {
        const u = (i - MID) / MID;
        const p = at(i, j);
        p.tx = o.x + u * MID * GAP * 0.78 + sin(j * 1.3) * 3;
        p.ty = env.floor + 4 - (RO - 1 - j) * (1.5 + 2.3 * (1 - u * u) * (0.75 + 0.35 * sin(i * 1.3)));
      }
      const quick = mode === 'held' ? 1.25 : mode === 'fly' ? 1.5 : 1;
      for (const p of pt) {
        const k = held ? 34 - min(17, 1.5 * hypot(p.i - held.i, p.j - held.j)) : p.k * quick;
        const share = mode === 'held' ? 0.55 : mode === 'fly' ? 0.8 : 0;
        const wx = p.vx - o.vx * share;
        const wy = p.vy - o.vy * share;
        p.vx += (k * k * (p.tx - p.x) - 1.25 * k * wx) * h; p.vy += (k * k * (p.ty - p.y) - 1.25 * k * wy) * h;
        p.x += p.vx * h; p.y += p.vy * h;
        if (!sunk && p.y > env.floor + 9) { p.y = env.floor + 9; p.vy *= -0.1; }
      }
    }
    const row = (j) => Array.from({ length: CO }, (_, i) => [at(i, j).x, at(i, j).y]);
    const col = (i) => Array.from({ length: RO }, (_, j) => [at(i, j).x, at(i, j).y]);
    return {
      pt,
      get landed() { return mode === 'lie'; },
      get age() { return age; },
      get sunk() { return sunk; },
      get held() { return held; },
      get mode() { return mode; },
      update(dt, env) { const n = Math.ceil(dt / 0.007); for (let q = 0; q < n; q++) step(env, dt / n); },
      near(x, y) { let best = null; let m = 17; for (const p of pt) { const d = hypot(p.x - x, p.y - y); if (d < m) { m = d; best = p; } } return best; },
      hold(p, x, y) {
        if (!p) { held = null; return; }
        if (!held) { const q = pt.indexOf(p); held = { p, x, y, i: q % CO, j: (q / CO) | 0 }; o.x = x; o.y = y; o.vx = o.vy = 0; swing = swingV = 0; go('held'); }
        held.x = x; held.y = y;
      },
      toss(vx, vy) { held = null; const m = this.middle; o.x = m[0]; o.y = m[1]; o.vx = max(-2400, min(2400, vx)); o.vy = max(-2400, min(2400, vy)); o.a = 0; o.w = max(-7, min(7, vx / 160)); thrown = true; go('fly'); },
      sink() { sunk = true; if (mode !== 'fly') { if (!thrown) this.toss(0, -260); go('fly'); } },
      get middle() { return [pt.reduce((m, p) => m + p.x, 0) / pt.length, pt.reduce((m, p) => m + p.y, 0) / pt.length]; },
      out: (l, r) => pt.every((p) => p.y > H + 130 || p.x < l - 20 || p.x > r + 20),
      draw(g) {
        const ring = [...row(0), ...col(CO - 1).slice(1), ...row(RO - 1).reverse().slice(1), ...col(0).reverse().slice(1, -1)];
        const body = new Path2D(smooth(ring));
        g.save();
        g.lineCap = g.lineJoin = 'round';
        for (let i = 0; i < CO; i++) {
          const p = at(i, RO - 1);
          const q = at(i, RO - 2);
          const l = hypot(p.x - q.x, p.y - q.y) || 1;
          const dx = l > 3 ? (p.x - q.x) / l : 0;
          const dy = l > 3 ? (p.y - q.y) / l : 1;
          g.strokeStyle = EDGE; g.lineWidth = 5; g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(p.x + dx * 5, p.y + dy * 5); g.stroke();
          g.strokeStyle = INK; g.lineWidth = 1.7; g.stroke();
        }
        edge(g, body, 6.5); g.fillStyle = AMBER; g.fill(body); g.strokeStyle = AMBER; g.lineWidth = 1.5; g.stroke(body);
        g.strokeStyle = 'rgba(255,254,251,.94)'; g.lineWidth = 3.6;
        for (const i of [2, 6, 10, 14]) g.stroke(curve(col(i)));
        for (const j of [2, 5]) g.stroke(curve(row(j)));
        g.strokeStyle = '#cf6f1c'; g.lineWidth = 1.2;
        for (const i of [4, 8, 12]) g.stroke(curve(col(i)));
        for (let j = 1; j < RO; j++) for (let i = 1; i < CO; i++) {
          const a = at(i - 1, j - 1);
          const b = at(i, j - 1);
          const c = at(i, j);
          const d = at(i - 1, j);
          const area = abs((c.x - a.x) * (d.y - b.y) - (c.y - a.y) * (d.x - b.x)) / 2 / GAP / GAP;
          const tilt = max(0, (b.y - a.y) / GAP);
          const dark = (area < 0.62 ? 0.32 * (0.62 - area) : 0) + 0.13 * min(1, tilt);
          if (dark < 0.01) continue;
          g.fillStyle = `rgba(150,84,0,${dark})`; g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineTo(c.x, c.y); g.lineTo(d.x, d.y); g.closePath(); g.fill();
        }
        g.strokeStyle = INK; g.lineWidth = 1.8; g.stroke(body);
        g.restore();
      },
    };
  }

  // --- 毛线球足球：奶白底缠珊瑚红与一点青线，拖着一根会甩的线头。
  const WOOL_BANDS = [
    { c: WOOL_LINE, p: new Path2D('M-22 -8C-10 -20 6 -21 21 -11M-24 0C-11 -12 7 -13 24 -3M-21 8C-8 -3 9 -4 23 5M-15 16C-3 8 11 8 20 13') },
    { c: WOOL_WRAP, p: new Path2D('M-23 -11C-8 -15 9 -13 23 -4M-25 -3C-9 -7 10 -5 25 4M-23 5C-8 1 9 3 22 11') },
    { c: WOOL_LINE, p: new Path2D('M-11 -21C-5 -6 -4 9 -6 22M0 -23C6 -8 7 7 5 23M10 -20C15 -7 16 5 14 18') },
    { c: WOOL_TEAL, p: new Path2D('M-18 -14C-3 -10 12 -6 21 5M-4 -22C1 -8 0 8 -2 22') },
  ];
  function wool(g, k, turn) {
    g.save();
    g.scale(k, k);
    g.fillStyle = EDGE;
    g.beginPath(); g.arc(0, 0, 25.8, 0, 2 * PI); g.fill();
    g.rotate(turn);
    g.fillStyle = WOOL_BASE;
    g.beginPath(); g.arc(0, 0, 22.2, 0, 2 * PI); g.fill();
    g.save();
    g.clip();
    g.lineCap = 'round';
    for (const b of WOOL_BANDS) { g.strokeStyle = b.c; g.lineWidth = 2.3; g.stroke(b.p); }
    g.fillStyle = 'rgba(120,52,36,.13)';
    g.beginPath(); g.arc(7, 9, 22, -0.3, PI * 0.85); g.fill();
    g.restore();
    g.strokeStyle = 'rgba(28,33,29,.42)'; g.lineWidth = 1.2;
    g.beginPath(); g.arc(0, 0, 22.2, 0, 2 * PI); g.stroke();
    g.restore();
  }
  function yarn() {
    const string = Array.from({ length: 15 }, () => ({ x: 0, y: -999, px: 0, py: -999 }));
    let turn = 0, squash = 0, was = null, vz = 0;
    return {
      update(dt, x, y, z) {
        if (!was) { was = { x, y, z }; for (const p of string) { p.x = p.px = x; p.y = p.py = y - z; } }
        turn += (x - was.x + (y - was.y) * 0.45) / 24;
        const v = (z - was.z) / max(dt, 0.001);
        if (vz < -260 && v > vz + 200) squash = min(0.3, -vz / 3800);
        vz = v; squash *= exp(-dt / 0.075);
        was = { x, y, z };
        const damp = exp(-dt * 13);
        string.forEach((p, i) => { if (!i) return; const vx = (p.x - p.px) * damp, vy = (p.y - p.py) * damp; p.px = p.x; p.py = p.y; p.x += vx; p.y += vy + (z > 6 ? 720 * dt * dt : 0); });
        string[0].x = x - cos(turn) * 17; string[0].y = y - z + 18;
        for (let n = 0; n < 6; n++) for (let i = 1; i < string.length; i++) {
          const a = string[i - 1], b = string[i], dx = b.x - a.x, dy = b.y - a.y, d = hypot(dx, dy) || 1;
          if (d > 7.6) { const m = (d - 7.6) / d, q = i === 1 ? 0 : 0.35; a.x += dx * m * q; a.y += dy * m * q; b.x -= dx * m * (1 - q); b.y -= dy * m * (1 - q); }
        }
      },
      floor(g, x, y, z) { const k = exp(-z / 260); g.fillStyle = `rgba(30,40,45,${0.22 * k})`; g.beginPath(); g.ellipse(x + 3, y + 21, 25 * (0.5 + 0.5 * k), 8.5 * (0.5 + 0.5 * k), 0, 0, 2 * PI); g.fill(); },
      draw(g, x, y, z) {
        const pts = string.map((p) => [p.x, p.y]);
        const s = curve(pts);
        edge(g, s, 8.5); g.strokeStyle = WOOL_WRAP; g.lineWidth = 3.1; g.stroke(s);
        const tail = pts[pts.length - 1], prev = pts[pts.length - 2];
        const a = Math.atan2(tail[1] - prev[1], tail[0] - prev[0]);
        g.strokeStyle = WOOL_LINE; g.lineWidth = 1.4;
        for (const da of [-0.5, 0, 0.5]) { g.beginPath(); g.moveTo(tail[0], tail[1]); g.lineTo(tail[0] + cos(a + da) * 7, tail[1] + sin(a + da) * 7); g.stroke(); }
        g.save(); g.translate(x, y - z + 22 * squash); g.scale(1 + squash, 1 - squash); wool(g, 26 / 22.2, turn); g.restore();
      },
    };
  }

  // --- 球场：粉笔记号线 + 爪印中圈，深色描底让白线在浅色壁纸上也看得清。
  function chalk(g, path, show) {
    g.strokeStyle = `rgba(28,33,29,${0.2 * show})`; g.lineWidth = 8; g.stroke(path);
    g.strokeStyle = `rgba(255,252,243,${0.94 * show})`; g.lineWidth = 4.2; g.stroke(path);
  }
  function rink(g, f, show) {
    if (show < 0.01) return;
    const gy = (f.top + H) / 2, cx = (f.l + f.r) / 2, fl = f.l + YARN.deep, fr = f.r - YARN.deep;
    g.save();
    g.lineCap = g.lineJoin = 'round';
    const box = new Path2D();
    box.rect(f.l + 18, f.top + 12, max(0, f.r - f.l - 36), H - f.top - 30);
    chalk(g, box, show * 0.85);
    const half = new Path2D(); half.moveTo(cx, f.top + 12); half.lineTo(cx, H - 18);
    chalk(g, half, show * 0.85);
    const ring = new Path2D(); ring.arc(cx, gy, 88, 0, 2 * PI);
    chalk(g, ring, show * 0.9);
    g.fillStyle = `rgba(255,252,243,${0.75 * show})`;
    g.beginPath(); g.ellipse(cx, gy + 4, 12, 10, 0, 0, 2 * PI); g.fill();
    for (const [dx, dy] of [[-15, -9], [-5, -17], [5, -17], [15, -9]]) { g.beginPath(); g.arc(cx + dx, gy + dy, 5, 0, 2 * PI); g.fill(); }
    for (const [fx, side] of [[fl, -1], [fr, 1]]) {
      const b = new Path2D();
      const x0 = side < 0 ? f.l + 18 : fx, w = YARN.deep - 18;
      b.rect(x0, gy - YARN.half - 28, w, (YARN.half + 28) * 2);
      chalk(g, b, show * 0.7);
      const spot = new Path2D(); spot.arc(fx + side * 42, gy, 3.5, 0, 2 * PI);
      g.fillStyle = `rgba(28,33,29,${0.25 * show})`; g.fill(spot);
    }
    g.restore();
  }
  const net = [0, 0];
  function goals(g, f, show, dt, score, clock, pop = [0, 0]) {
    if (show < 0.01) return;
    const gy = (f.top + H) / 2, G = YARN.half, back = 1 - (1 - show) ** 3;
    const FLAG = [WOOL_WRAP, WOOL_TEAL, AMBER, WOOL_WRAP, WOOL_TEAL];
    for (const side of [0, 1]) {
      const s = side ? -1 : 1, x = (side ? f.r : f.l) + s * (YARN.deep - (1 - back) * 170), bx = (side ? f.r : f.l) - s * ((1 - back) * 170 + 4), up = 72, tilt = -s * 26;
      net[side] *= exp(-dt / 0.48);
      const push = -s * net[side] * 25 * (0.7 + 0.3 * sin(clock * 24));
      const T0 = [x + tilt, gy - G - up], T1 = [x + tilt, gy + G - up], B0 = [x, gy - G], B1 = [x, gy + G], R0 = [bx, gy - G + 12], R1 = [bx, gy + G - 10];
      g.save(); g.lineCap = g.lineJoin = 'round';
      const lace = new Path2D(), n = 9;
      for (let i = 0; i <= n; i++) {
        const u = i / n, y0 = T0[1] + (T1[1] - T0[1]) * u, y1 = R0[1] + (R1[1] - R0[1]) * u, sag = sin(PI * u);
        lace.moveTo(T0[0], y0); lace.quadraticCurveTo((T0[0] + bx) / 2 + push * sag, (y0 + y1) / 2 - 8, bx + push * sag, y1);
      }
      for (let i = 0; i < 4; i++) { const u = (i + 0.5) / 4; lace.moveTo(T0[0] + (bx - T0[0]) * u, T0[1] + (R0[1] - T0[1]) * u); lace.quadraticCurveTo(T0[0] + (bx - T0[0]) * u + push * 2, gy - up * (1 - u), T1[0] + (bx - T1[0]) * u, T1[1] + (R1[1] - T1[1]) * u); }
      g.fillStyle = 'rgba(255,251,242,.28)'; g.beginPath(); for (const p of [T0, B0, R0, R1, B1, T1]) g.lineTo(...p); g.closePath(); g.fill();
      g.strokeStyle = 'rgba(28,33,29,.28)'; g.lineWidth = 3.6; g.stroke(lace);
      g.strokeStyle = 'rgba(255,252,244,.92)'; g.lineWidth = 1.8; g.stroke(lace);
      const frame = new Path2D(); frame.moveTo(...B0); frame.lineTo(...T0); frame.lineTo(...T1); frame.lineTo(...B1);
      const foot = new Path2D(); foot.moveTo(...B0); foot.lineTo(...R0); foot.moveTo(...B1); foot.lineTo(...R1);
      edge(g, foot, 8); g.strokeStyle = WOOL_LINE; g.lineWidth = 3.8; g.stroke(foot);
      edge(g, frame, 13); g.strokeStyle = WOOL_WRAP; g.lineWidth = 7.6; g.stroke(frame);
      // 顶梁拉一串小三角旗，进球时随网线一起轻颤。
      const line = new Path2D(); line.moveTo(T0[0], T0[1] - 4); line.quadraticCurveTo((T0[0] + T1[0]) / 2 + push * 0.4, (T0[1] + T1[1]) / 2 - 10, T1[0], T1[1] - 4);
      g.strokeStyle = INK; g.lineWidth = 1.4; g.stroke(line);
      for (let i = 0; i < 5; i++) {
        const u = (i + 0.5) / 5, fx = T0[0] + (T1[0] - T0[0]) * u + push * 0.4 * sin(PI * u), fy = T0[1] + (T1[1] - T0[1]) * u - 6 * sin(PI * u) - 3;
        const sw = sin(clock * 3.4 + i * 1.1) * 3;
        g.fillStyle = FLAG[i]; g.strokeStyle = INK; g.lineWidth = 1.1;
        g.beginPath(); g.moveTo(fx - 7, fy); g.lineTo(fx + 7, fy); g.lineTo(fx + sw, fy + 14); g.closePath(); g.fill(); g.stroke();
      }
      // 猫耳比分牌：score[side] 是 side 方（side 号猫）的总得分，放在它把守的球门上方。
      const big = 1 + 0.42 * pop[side];
      g.translate(T0[0] + s * 20, T0[1] - 42); g.scale(big, big); g.rotate(-0.05 * s);
      g.fillStyle = COAT[side];
      for (const ex of [-1, 1]) { g.beginPath(); g.moveTo(ex * 9, -22); g.lineTo(ex * 24, -37); g.lineTo(ex * 28, -13); g.closePath(); g.fill(); g.strokeStyle = EDGE; g.lineWidth = 3; g.stroke(); }
      g.beginPath(); g.arc(0, 0, 28, 0, 2 * PI); g.fillStyle = COAT[side]; g.fill(); g.strokeStyle = EDGE; g.lineWidth = 3.5; g.stroke();
      g.font = '900 34px "Arial Rounded MT Bold", "Trebuchet MS", "Microsoft YaHei UI", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.strokeStyle = 'rgba(28,33,29,.75)'; g.lineWidth = 7; g.strokeText(score[side] || 0, 0, 2);
      g.fillStyle = '#fffaf0'; g.fillText(score[side] || 0, 0, 2);
      g.restore();
    }
  }

  function icon(g, kind, t, hot) {
    g.save();
    g.lineCap = g.lineJoin = 'round';
    if (kind === 'rope') {
      const w = 2 + 5 * hot;
      const y = (x) => 6 * sin(x * 0.17 + t * (2 + hot * 7)) * (0.5 + 0.5 * hot) + x * -0.12 + 3 * cos(x * 0.13);
      const l = new Path2D();
      g.translate(0, 2 + sin(t * 2) * 0.8); g.scale(1.05, 1.05);
      l.moveTo(-17, y(-17)); for (let x = -15; x <= 17; x += 2) l.lineTo(x, y(x));
      for (const s of [-1, 1]) { const cx = s * 22; const cy = y(s * 17) - 2 * s + sin(t * 3 + s) * 0.3 * w; l.moveTo(cx + 5.6, cy); l.arc(cx, cy, 5.6, 0, 2 * PI); }
      g.strokeStyle = RED; g.lineWidth = 3.9; g.stroke(l);
      bow(g, 0, y(0), 0.74, (y(3) - y(-3)) / 6, 'edge');
      bow(g, 0, y(0), 0.74, (y(3) - y(-3)) / 6, 'fill');
    } else if (kind === 'yarn') {
      const q = sin(t * 2.4) * 2;
      const s = new Path2D(`M6 14C13 22 20 ${11 + q} 27 ${17 + q}`);
      g.translate(0, -abs(sin(t * 5)) * 5 * hot);
      edge(g, s, 7); g.strokeStyle = WOOL_WRAP; g.lineWidth = 2.8; g.stroke(s);
      wool(g, 0.88, t * (0.25 + 2.8 * hot));
    } else if (kind === 'set') {
      g.strokeStyle = INK;
      for (const i of [-1, 0, 1]) {
        const x = 9 * sin(t * (0.7 + 2.4 * hot) + i * 2.1);
        g.fillStyle = INK;
        g.fill(pen([[-19, i * 11, 0.3], [-6, i * 11 + 0.6, 0.6], [8, i * 11 - 0.4, 0.55], [19, i * 11, 0.3]], 4));
        g.beginPath(); g.arc(x, i * 11, 5, 0, 2 * PI); g.fillStyle = [AMBER, RED, '#fffefb'][i + 1]; g.fill(); g.lineWidth = 2; g.stroke();
      }
    } else if (kind === 'paper') {
      g.translate(0, -abs(sin(t * 5)) * 5 * hot); g.rotate(sin(t * 1.3) * 0.12); ball(g, 1.12);
    } else {
      g.rotate(0.06 + sin(t * 1.7) * 0.03);
      const c = 13 + 5 * hot + sin(t * 2.2) * 1.2;
      const w = sin(t * 3) * (0.6 + 1.6 * hot);
      const body = new Path2D(`M-20 -17C-8 -19 6 -16 ${20 - c} -17.5L20 ${-17 + c}C19 -4 21 6 20 14C8 16 -6 12.5 -20 14.5C-18 4 -21 -7 -20 -17Z`);
      const flap = new Path2D(`M${20 - c} -17.5C${20 - c + 1} ${-17 + c * 0.55} ${20 - c * 0.7} ${-17 + c} 20 ${-17 + c}C${16 - c * 0.3} ${-19 + c * 0.6} ${20 - c * 0.7} ${-18 + c * 0.2} ${20 - c} -17.5Z`);
      g.strokeStyle = INK; g.lineWidth = 1.8;
      for (let q = -17; q < 20; q += 5.2) { g.beginPath(); g.moveTo(q, 14); g.lineTo(q + w, 19.5); g.stroke(); }
      g.fillStyle = AMBER; g.fill(body); g.save(); g.clip(body); stripes(g, ['M-9 -20L-8 18', 'M6 -20L7 18', 'M-24 -6C-8 -8 8 -4 24 -6', 'M-24 6C-8 4 8 8 24 6']); g.restore();
      g.fillStyle = '#fff3d2'; g.fill(flap); g.strokeStyle = INK; g.lineWidth = 1.7; g.stroke(body); g.stroke(flap);
    }
    g.restore();
  }

  function shade(g, x, y, air, k) {
    g.fillStyle = `rgba(30,40,45,${0.22 * exp(-air / 170)})`;
    g.beginPath();
    g.ellipse(x, y + 3, (44 - min(20, air * 0.1)) * k, (12 - min(6, air * 0.03)) * k, 0, 0, 2 * PI);
    g.fill();
  }

  const HEART = new Path2D('M0 6C-9 0 -7 -7 -3.5 -7C-1.5 -7 0 -5 0 -4C0 -5 1.5 -7 3.5 -7C7 -7 9 0 0 6Z');
  function bang(g, p) {
    const k = p.t < 0.25 ? 0.55 + 1.9 * p.t : 1.03 - 0.12 * p.t;
    const s = new Path2D();
    for (let i = 0; i < 18; i++) {
      const a = i / 18 * 2 * PI + p.a;
      const r = p.r * (i % 2 ? 0.5 : 1 - 0.2 * ((i * 7) % 3) / 2);
      s[i ? 'lineTo' : 'moveTo'](cos(a) * r, sin(a) * r * 0.86);
    }
    s.closePath();
    g.save(); g.globalAlpha = min(1, (1 - p.t) * 4); g.translate(p.x, p.y); g.scale(k, k);
    edge(g, s, 8); g.fillStyle = AMBER; g.fill(s); g.strokeStyle = INK; g.lineWidth = 2; g.stroke(s);
    g.scale(0.48, 0.48); g.fillStyle = EDGE; g.fill(s); g.restore();
  }

  function puffs() {
    const list = [];
    const skids = [];
    const rings = [];
    return {
      get any() { return list.length > 0 || rings.length > 0 || skids.some((s) => s.t < 1); },
      heart(x0, y0, x1, y1, time, size = 2.5) { list.push({ kind: 'heart', x: x0, y: y0, x0, y0, x1, y1, vx: 0, vy: 0, t: 0, life: time, r: size }); },
      add(kind, x, y, vx, vy) { if (list.length < 90) list.push({ kind, x, y, vx, vy, t: 0, life: kind === 'hit' ? 0.26 : 0.36 + Math.random() * 0.3, r: 4 + Math.random() * 5 }); },
      bang(x, y, r = 30) { list.push({ kind: 'bang', x, y, vx: 0, vy: 0, t: 0, life: 0.24, r, a: Math.random() * 6 }); },
      skid(x0, x1, y) { skids.push({ x0, x1, y, t: 0 }); if (skids.length > 160) skids.shift(); },
      ring(x, y, s = 1) { rings.push({ x, y, t: 0, s }); },
      floor(g, dt) {
        for (let i = rings.length - 1; i >= 0; i--) {
          const p = rings[i];
          p.t += dt / 0.55;
          if (p.t >= 1) { rings.splice(i, 1); continue; }
          for (const [o, w] of [[0, 4], [0.24, 2.6]]) {
            const u = max(0, p.t - o) / (1 - o);
            const q = (20 + 125 * (1 - (1 - u) ** 2)) * p.s;
            if (!u) continue;
            g.beginPath(); g.ellipse(p.x, p.y, q, q * 0.34, 0, 0, 2 * PI);
            g.globalAlpha = (1 - u) * 0.9; g.lineWidth = w * (1 - u * 0.5) + 3.4; g.strokeStyle = EDGE; g.stroke();
            g.lineWidth = w * (1 - u * 0.5); g.strokeStyle = INK; g.stroke();
          }
          g.globalAlpha = 1;
        }
        g.lineCap = 'round'; g.lineWidth = 3;
        for (const s of skids) { s.t += dt / 2.6; if (s.t < 1) { g.strokeStyle = `rgba(28,33,29,${0.2 * (1 - s.t)})`; g.beginPath(); g.moveTo(s.x0, s.y); g.lineTo(s.x1, s.y); g.stroke(); } }
        while (skids.length && skids[0].t >= 1) skids.shift();
      },
      draw(g, dt) {
        for (const p of list) {
          p.t += dt / p.life; p.x += p.vx * dt; p.y += p.vy * dt;
          if (p.kind === 'sweat') p.vy += 700 * dt;
          else if (p.kind !== 'heart') { p.vx *= exp(-dt * 4); p.vy *= exp(-dt * 4); }
          if (p.t >= 1) continue;
          if (p.kind === 'bang') bang(g, p);
          else if (p.kind === 'hit') {
            const a = Math.atan2(p.vy, p.vx);
            const l = 13 * (1 - p.t);
            g.fillStyle = INK; g.fill(pen([[p.x, p.y, 0.8], [p.x + cos(a) * l / 2, p.y + sin(a) * l / 2, 0.6], [p.x + cos(a) * l, p.y + sin(a) * l, 0.1]], 4.6 * (1 - p.t * 0.6), 0.8));
          } else if (p.kind === 'heart') {
            const u = p.t * p.t * 0.35 + p.t * 0.65;
            const k = min(1, p.t * 5) * (1 + 0.12 * sin(p.t * 20));
            g.save(); g.translate(p.x0 + (p.x1 - p.x0) * u, p.y0 + (p.y1 - p.y0) * u - 23 * p.r * sin(PI * u)); g.rotate(0.3 * sin(p.t * 9)); g.globalAlpha = min(1, (1 - p.t) * 4); g.scale(p.r * k, p.r * k); edge(g, HEART, 3); g.fillStyle = p.r < 2.5 ? '#f27d92' : RED; g.fill(HEART); g.restore();
          } else if (p.kind === 'sweat') {
            const d = new Path2D(`M${p.x} ${p.y - 6}C${p.x + 5} ${p.y} ${p.x + 3} ${p.y + 5} ${p.x} ${p.y + 5}C${p.x - 3} ${p.y + 5} ${p.x - 5} ${p.y} ${p.x} ${p.y - 6}Z`);
            g.globalAlpha = 1 - p.t ** 3; edge(g, d, 3.4); g.fillStyle = '#58b4e0'; g.fill(d);
          } else {
            const u = 1 - (1 - p.t) ** 2;
            const r = p.r * (0.45 + u) * (1 - p.t * p.t * 0.6);
            g.globalAlpha = 1 - p.t ** 2; g.fillStyle = EDGE; g.beginPath(); g.arc(p.x, p.y, r, 0, 2 * PI); g.fill();
            g.strokeStyle = 'rgba(28,33,29,.5)'; g.lineWidth = 1.2; g.beginPath(); g.arc(p.x, p.y, r, 0.3 + p.r, 3.6 + p.r); g.stroke();
          }
          g.globalAlpha = 1;
        }
        for (let i = list.length - 1; i >= 0; i--) if (list[i].t >= 1) list.splice(i, 1);
      },
    };
  }
  window.Things = { rope, gauge, paper, cloth, yarn, rink, goals, net, icon, shade, puffs, COAT };
})();
