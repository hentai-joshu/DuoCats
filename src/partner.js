(function () {
  'use strict';
  const { W, H } = window.World;
  const { hypot, min, sin } = Math;
  const rnd = (a, b) => a + Math.random() * (b - a);

  function create(slot, request) {
    const p = { x: W - 220, y: H - 20 };
    let clock = 0;
    let item = 0;
    let seen = 0;
    let mode = 1;
    let until = 0;
    let carry = null;
    let quiet = 0;
    let reading = 0;
    let started = 0;
    let trip = null;
    let nextTrip = 2;

    const go = (x, y, speed, dt) => {
      const dx = x - p.x;
      const dy = y - p.y;
      const d = hypot(dx, dy);
      const m = min(1, speed * dt / (d || 1));
      p.x += dx * m;
      p.y += dy * m;
      return d;
    };

    function work(dt, you) {
      if (!trip && clock > nextTrip) {
        const visit = Math.random() < 0.22;
        const x = visit ? you.x + (you.x > W / 2 ? -1 : 1) * rnd(60, 110) : rnd(W * 0.12, W * 0.94);
        const y = visit ? you.y + rnd(-10, 20) : rnd(H * 0.2, H - 20);
        const d = hypot(x - p.x, y - p.y);
        trip = { x0: p.x, y0: p.y, x, y, t: 0, time: 0.35 + d / 1100, bend: rnd(-0.16, 0.16), rest: visit ? rnd(4, 8) : Math.random() < 0.5 ? rnd(0.2, 1) : rnd(2, 7) };
      }
      if (!trip) return;
      trip.t = min(1, trip.t + dt / trip.time);
      const u = trip.t * trip.t * (3 - 2 * trip.t);
      const b = sin(u * Math.PI) * trip.bend;
      p.x = trip.x0 + (trip.x - trip.x0) * u + (trip.y - trip.y0) * b;
      p.y = trip.y0 + (trip.y - trip.y0) * u - (trip.x - trip.x0) * b;
      if (trip.t === 1) {
        nextTrip = clock + trip.rest;
        trip = null;
      }
    }

    // 带毛线球足球时奔向对方球门、绕开另一只猫并射门；没球时去抢球或守门。
    let aim = 0, had = -1, wakeAt = 0, shoot = 0, kickAt = 0;
    function football(dt, o, f, me, you, since) {
      const own = slot ? f.r : f.l, way = slot ? -1 : 1, gy = (f.top + H) / 2, goal = slot ? f.l : f.r;
      if (!o.joined[slot] && since > 0.8) request(slot, { t: 'join', kind: 'yarn' });
      if (o.feet !== had) { had = o.feet; aim = rnd(-85, 85); shoot = rnd(280, 560); wakeAt = clock + (had === slot ? rnd(0.1, 0.3) : rnd(0.35, 0.9)); }
      if (o.goal >= 0 || o.z > 140 || clock < wakeAt && had >= 0) { if (had !== slot) go(own + way * 260, gy + (o.y - gy) * 0.4, 460, dt); return; }
      if (had === slot) {
        const near = hypot(you.x - me.x, you.y - me.y) < 280 && (you.x - me.x) * way > -20, left = Math.abs(goal - o.x);
        go(goal - way * 60, gy + aim * 0.6 + (near ? (me.y >= you.y ? 170 : -170) : 0), 500, dt);
        if (left < shoot && clock > kickAt) { kickAt = clock + 0.7; const dx = goal - o.x, dy = gy + aim * 0.7 - o.y, d = hypot(dx, dy) || 1; request(slot, { t: 'kick', vx: dx / d * 1200, vy: dy / d * 1200 }); }
        return;
      }
      if (had < 0 && o.vx * way < -300 && (o.x - own) * way < 520) { go(own + way * 110, clampY(o.y + o.vy * 0.25, gy) + 24, 760, dt); return; }
      go(o.x + o.vx * 0.12, o.y + o.vy * 0.12 + 24, had < 0 ? 600 : 560, dt);
    }
    const clampY = (y, gy) => Math.max(gy - 120, min(gy + 120, y));

    function update(dt, world, ropeEnds, bodies) {
      clock += dt;
      const { rope, ball, yarn } = world;
      const me = bodies[slot];
      const you = bodies[1 - slot];
      quiet = rope || ball || yarn ? 0 : quiet + dt;
      const id = (yarn && yarn.id) || (rope && rope.id) || (ball && ball.id) || 0;
      if (id !== item) {
        item = id;
        seen = clock;
        carry = null;
      }
      const since = clock - seen;

      if (yarn && !yarn.gone && world.field) football(dt, yarn, world.field, me, you, since);
      else if (rope && !rope.gone && since > 0.9) {
        if (rope.tug) {
          if (clock > until) {
            const breath = rope.breath[slot];
            mode = breath < 0.3 ? 0 : [0, 1, 1, 2][Math.floor(Math.random() * 4)];
            started = clock;
            until = clock + (mode === 0 ? rnd(0.7, 1.4) : mode === 1 ? rnd(0.6, 1.3) : 0.95);
          }
          const dx = me.x - you.x;
          const dy = me.y - you.y;
          const d = hypot(dx, dy) || 1;
          const t = clock - started;
          let far = 150;
          let speed = 700;
          if (mode === 1) { far = 130 + sin(clock * 36) * 42; speed = 3000; }
          if (mode === 2) { far = t < 0.7 ? 40 : 260; speed = t < 0.7 ? 420 : 2600; }
          go(me.x + dx / d * far, me.y + dy / d * far * 0.4, speed, dt);
        } else if (rope.hold[slot] >= 0) {
          const away = me.x > you.x ? 1 : -1;
          if (rope.hold[1 - slot] >= 0) go(me.x + away * 150, me.y + 8, 620, dt);
          else go(W / 2 + 250 + sin(clock * 3.4) * 45, H - 30, 420, dt);
        } else if (since > 1.2 && rope.rest > 0.8) {
          const free = rope.hold[1 - slot] === 1 ? 0 : rope.hold[1 - slot] === 0 ? 1 : ropeEnds[0].x > ropeEnds[1].x ? 0 : 1;
          if (go(ropeEnds[free].x, ropeEnds[free].y, 560, dt) < 16) request(slot, { t: 'grab', kind: 'rope', end: free });
        } else if (rope.hold[1 - slot] >= 0) {
          const free = 1 - rope.hold[1 - slot];
          if (go(ropeEnds[free].x, ropeEnds[free].y, 560, dt) < 16) request(slot, { t: 'grab', kind: 'rope', end: free });
        }
      } else if (ball && !ball.gone && since > 1.3) {
        if (!ball.read && ball.by !== slot) {
          if (go(ball.x, ball.y, 560, dt) < 20 && ball.hold < 0) {
            request(slot, { t: 'open' });
            reading = clock + 1.6;
          }
        } else if (reading) {
          if (clock > reading) {
            reading = 0;
            request(slot, { t: 'close' });
          }
        } else if (carry) {
          go(carry.x, carry.y, 520, dt);
          if (clock > carry.until) {
            const time = 0.85;
            const tx = you.x + rnd(-60, 60);
            request(slot, { t: 'release', vx: (tx - p.x) / time, vy: (you.y - 60 - p.y) / time - 1500 * time / 2 });
            carry = null;
            until = clock + 3;
          }
        } else if (ball.hold < 0 && hypot(ball.vx, ball.vy) < 60 && clock > until && ball.rest > 1.6) {
          if (go(ball.x, ball.y, 560, dt) < 18) {
            request(slot, { t: 'grab', kind: 'paper' });
            carry = { x: p.x + 40, y: H - 130, until: clock + 0.7 };
          }
        } else if (ball.hold < 0 && ball.vx > 0) {
          go(ball.x + ball.vx * 0.35, H - 34, 430, dt);
        }
      }
      if (quiet > 1 && quiet < 90) work(dt, you);
      else trip = null;
      return quiet > 90 ? 'away' : 'busy';
    }
    return { p, update, wake() { quiet = 0; } };
  }
  window.Partner = { create };
})();
