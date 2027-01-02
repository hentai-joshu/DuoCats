// Turns a pointer position into a moving cat. No DOM in here, so a desktop build can reuse it.
// Lengths are in units (stage px / scale); the floor is foreshortened by SIN_E on the screen's y axis.
(function () {
  'use strict';

  const { STAND, SIT, LIE, LOAF, STRETCH, TUG, PLOP, LIMP, PUSH, SHOVE, TUCK, REAR, DIG, WIND, HEAVE, STUMBLE, DRAG, FLY, SPLAT, STALK, PAW, BOTH, SIN_E, COS_E, blend, mirror, applyGait, applyPaw, applyBoth, mix, clamp, smooth } = window.CatPose;
  const { sin, cos, PI, atan2, exp, hypot, abs, max, min, sign } = Math;

  // lag: how far behind its goal it runs, s. tight: the goal is a mouse, so it keeps up with that however fast it goes;
  // otherwise it goes somewhere, and walks or runs there.
  const TUNE = { lag: 0.07, turn: 19, slack: 9, sitAfter: 1.6, sleepAfter: 1e9, tight: 0 };
  const RUN = 3400; // px/s: as fast as it runs back to a mouse that is resting somewhere else
  const REACH = 42; // the pointer sits this far in front of the body's centre
  const BALL = 14;  // radius of the paper ball
  const PUSH_REACH = 43 + 4 + BALL * 0.7; // body to ball while the paws rest on its back
  const WALL = { far: 49, high: 37 }; // where its paws are when it pushes something: before the body's centre, above the floor
  // Bounds for the speed-following layer. A pointer or body that moves farther than this in one
  // update has jumped (another screen, a reset), not run: it must not kick the springs or pull.
  const FEEL = { maxPointer: 5200, maxPull: 5200, jumpStep: 150, speedPitch: 0.095, accelPitch: 0.07, turnRoll: 0.11, tailLag: 0.5 };
  const PART = {};
  for (const k in STAND) PART[k] = /^tail/.test(k) ? 'tail' : /^(head|ear)/.test(k) ? 'head' : /^(pel|bl|br)/.test(k) ? 'rear' : /^(che|fl|fr)/.test(k) ? 'front' : 'root';
  // How each body part springs: [stiffness, damping].
  const JOINT = { head: [27, 0.62], front: [40, 0.78], rear: [31, 0.72], tail: [15, 0.5], root: [44, 0.9] };
  const INSTANT = new Set(['eye', 'lookX', 'lookY', 'lift', 'pivot', 'roll', 'pitch']);
  const TIME = { purr: 2.6, dizzy: 4.2, meow: 1.1, stretch: 2.6, wake: 2.4, plop: 1.5, nuzzle: 2.6, fly: 3.4, aim: 1e6, leap: 0.5, wash: 3.4, scratch: 1.9, yawn: 1.9, sneeze: 1.6, shake: 1.25 };
  const HABIT = /^(wash|scratch|yawn|sneeze|shake)$/; // small things it does by itself while it sits about
  const LAID = /^(duo|fly|plop|nuzzle)$/; // the act itself says where the body is
  // Resting poses are drawn for a cat facing screen left; the mirrored set is for the right.
  // Two ways to sleep: curled on the side, or with everything tucked in.
  const REST = { '-1': [SIT, LIE, LOAF], 1: [mirror(SIT), mirror(LIE), mirror(LOAF)] };
  // Only explicit mapped breeds opt into the floppy attachment. All other pets keep the
  // original hanging-ear springs, including dogs configured without a breed name.
  // [radians] omega/zeta: fore-aft natural frequency and damping. Long dachshund ears are
  // softer and slower; beagle ears are lighter and recover quicker. Gains stay in radians.
  const FLOP = {
    golden: { omega: 19.5, zeta: 0.285, stream: 0.20, accel: 0.23, headPitch: 0.27, air: 0.18, press: 0.12, airSplay: 0.11, spin: 0.20, roll: 0.21, flutter: 0.04, shake: 0.42 },
    dachshund: { omega: 15.0, zeta: 0.32, stream: 0.27, accel: 0.27, headPitch: 0.23, air: 0.15, press: 0.14, airSplay: 0.15, spin: 0.28, roll: 0.29, flutter: 0.055, shake: 0.88 },
    beagle: { omega: 23.0, zeta: 0.30, stream: 0.17, accel: 0.20, headPitch: 0.25, air: 0.16, press: 0.10, airSplay: 0.10, spin: 0.21, roll: 0.23, flutter: 0.065, shake: 0.38 },
  };
  const wrap = (a) => atan2(sin(a), cos(a));
  const ease = (dt, tau) => 1 - exp(-dt / tau);
  const hump = (a, b, c, d, t) => smooth(a, b, t) * (1 - smooth(c, d, t));

  function spring(s, goal, omega, zeta, dt) {
    const n = Math.ceil(dt / 0.006), h = dt / n;
    for (let i = 0; i < n; i++) {
      s.v += (omega * omega * (goal - s.x) - 2 * zeta * omega * s.v) * h;
      s.x += s.v * h;
    }
    return s.x;
  }
  // Key drawings on a time line: [seconds, pose, how to get there].
  const EASE = {
    out: (u) => 1 - (1 - u) ** 3, snap: (u) => 1 - (1 - u) ** 5, in: (u) => u * u * u, both: (u) => u * u * (3 - 2 * u),
    over: (u) => 1 + 2.4 * (u - 1) ** 3 + 1.4 * (u - 1) ** 2, line: (u) => u,
  };
  // Nothing arrives all at once: the head comes a little after the body, then the ears, and the tail last.
  const LATE = [['root', 0], ['head', 0.028], ['ear', 0.055], ['tail', 0.075]], GROUP = {};
  for (const k in STAND) GROUP[k] = /^ear/.test(k) ? 'ear' : /^head/.test(k) ? 'head' : /^tail/.test(k) ? 'tail' : 'root';
  function keys(t, list) {
    const at = {}, o = {};
    for (const [n, late] of LATE) {
      const u = t - late, i = list.findIndex((k) => k[0] > u);
      if (i === 0) at[n] = [list[0][1], list[0][1], 0];
      else if (i < 0) at[n] = [list[list.length - 1][1], list[list.length - 1][1], 0];
      else at[n] = [list[i - 1][1], list[i][1], EASE[list[i][2] || 'both']((u - list[i - 1][0]) / (list[i][0] - list[i - 1][0]))];
    }
    for (const k in STAND) { const [a, b, w] = at[GROUP[k]]; o[k] = mix(a[k], b[k], w); }
    return o;
  }
  const CROUCH = { ...STAND, pelY: 24, cheY: 24, headY: 44, headZ: 24, meltLegs: 9, tailLift: 0.5 };

  function blendParts(a, b, w) {
    const o = {};
    for (const k in a) o[k] = k in b ? mix(a[k], b[k], w[PART[k]]) : a[k];
    return o;
  }
  // One spring per body part, so getting up and lying down ripple through the body.
  function partSprings() {
    const s = { head: { x: 0, v: 0 }, front: { x: 0, v: 0 }, rear: { x: 0, v: 0 }, tail: { x: 0, v: 0 } };
    return {
      get x() { return (s.front.x + s.rear.x) / 2; },
      step(goal, rates, zeta, dt) { for (const k in s) spring(s[k], goal, rates[k], zeta, dt); },
      weights(top) {
        const w = { root: clamp((s.front.x + s.rear.x) / 2, 0, 1) };
        for (const k in s) w[k] = clamp(s[k].x, -0.06, top);
        return w;
      },
    };
  }

  // Spots back-and-forth shaking. Each reversal stores how long and how fast the last stroke was.
  function shakeDetector() {
    let from = null, far = null, axis = null, strokes = [];
    return {
      reset() { from = far = axis = null; strokes = []; },
      add(x, y, t) {
        const p = { x, y, t };
        if (!from) { from = far = p; return null; }
        const out = hypot(far.x - from.x, far.y - from.y);
        const now = hypot(x - from.x, y - from.y);
        if (now >= out) { far = p; if (now > 6) axis = [(x - from.x) / now, (y - from.y) / now]; return null; }
        const back = axis ? (far.x - x) * axis[0] + (far.y - y) * axis[1] : 0;
        if (out < 9 || back < clamp(out * 0.22, 5, 14)) return null;
        strokes.push({ t, len: out, speed: out / max(0.012, far.t - from.t) });
        from = far;
        far = p;
        strokes = strokes.filter((s) => t - s.t < 1.5);
        const hard = strokes.filter((s) => t - s.t < 0.95 && s.speed > 1300 && s.len > 70);
        if (hard.length >= 5) { this.reset(); return 'dizzy'; }
        const soft = strokes.filter((s) => s.speed <= 1300 && s.len < 190);
        if (soft.length >= 5 && soft.length > strokes.length * 0.7) { this.reset(); return 'purr'; }
        return null;
      },
    };
  }

  function create(x, y, scale) {
    // heavy 0..1: how much of it goes on moving after it has stopped. carry: has something in its mouth; wary: guards it;
    // fond: a friend is near. Each 0..1. dog: wags, pants and shakes itself instead of washing. face: keeps some of its face towards the viewer while it walks. stride: how long its steps are.
    const T = { ...TUNE, scale, heavy: 0, carry: 0, wary: 0, fond: 0, haul: 0, dog: false, face: false, stride: 1, breed: '', earWeight: undefined };
    const mood = { carry: 0, wary: 0, fond: 0, haul: 0 };
    const land = { x: 0, v: 0 }, flap = { x: 0, v: 0 };
    // Four independent ear slings: left/right fore-aft and left/right outward/inward.
    const floppy = [{ x: 0, v: 0 }, { x: 0, v: 0 }, { x: 0, v: 0 }, { x: 0, v: 0 }];
    const earFly = { ready: false, breed: '', fwd: 0, left: 0, yaw: 0, roll: 0, pitch: 0, headRoll: 0, headPitch: 0, aF: 0, aL: 0, rollV: 0, spinV: 0, headRollV: 0, headPitchV: 0 };
    let tipped = null, airWas = 0, airV = 0, puffed = 0, tongue = 0, joy = 0;
    const ptr = { x, y }, rest = { x, y };
    const body = { x: x + REACH * scale * 0.78, y: y - REACH * scale * 0.62 * SIN_E };
    const pv = { x: 0, z: 0, px: x, py: y }, bv = { x: 0, z: 0 };
    const swift = { x: 0, z: 0, top: 0, on: 0 }; // the mouse just now, how fast it went lately, and how much the cat is drawn along by it, 0..1
    const look = { yaw: 0, pitch: 0, show: 0 }, eyes = { x: 0, y: 0, k: 0 }; // eyes: on what tune.watch tells, { x, y } from the head, y down
    const zero = () => ({ x: 0, v: 0 });
    const sit = partSprings(), lie = partSprings(), lean = zero(), brake = zero(), tail = zero(), jigX = zero(), jigY = zero(), low = zero(), tug = zero();
    const tuck = zero(), rear = zero(), holding = zero(), shoving = zero(), bonk = zero(), prowl = zero();
    const on = { dig: 0, wind: 0, drag: 0 };
    const shake = shakeDetector(), kick = { x: 0, z: 0 };
    const joints = {};
    const life = { blink: 0, nextBlink: 2, twitch: 0, side: 1, nextTwitch: 3, glance: 0, glanceTo: 0, nextGlance: 2, nextHabit: 6, last: '', slow: 0, sleepy: false };
    let restAs = 1;
    let yaw = -0.9, side = -1, spin = 0, pace = 0, turnSide = 0, faceTo = null;
    let phase = 0, amount = 0, run = 0, reach = 0, chasing = false;
    let idle = 0, clock = Math.random() * 9, closed = 0, speedWas = 0, feelBlend = 0, brakeCool = 0;
    let paw = null, queue = [], act = null, turnBy = 0, brace = null, over = 0, thinking = false;
    let held = false, duoAir = 0, stroke = null, strokeAt = 0, pressed = false, gaze = 0, gazeAt = 0, shakeOff = 0, digAt = 0, wigAt = 0, heaveT = 9, tripT = 9, tripBy = 0, pinned = null, waiting = false;
    let rollUntil = 0, rollAngle = 0, rollRate = 0, climbUntil = 0, climbPhase = 0, climbRate = 0;

    const moveTo = (px, py) => { ptr.x = px; ptr.y = py; };
    // Somebody else says where the body is: { x, y, yaw } for the next picture, or null. Not during a laid-out act; after one it glides back.
    let lead = null, glide = null, turned = 0;
    const setLead = (q) => { if (!!q !== !!lead) resetFeel(); lead = q; };
    const hand = { x, y };
    // Returns 'purr' or 'dizzy' when the mouse has just been shaken gently or wildly.
    function feel(px, py) {
      const moved = hypot(px - hand.x, py - hand.y);
      hand.x = px;
      hand.y = py;
      if (held || brace || act) { shake.reset(); return null; }
      if (!moved) return null;
      const kind = shake.add(px, py, clock);
      return kind && clock > shakeOff ? kind : null;
    }
    // opt: { vx, vz } slides the body along the floor while the act begins, units/s.
    function start(name, opt = {}) {
      if (act && (act.name === 'dizzy' || act.name === 'fly')) return;
      resetFeel();
      act = { ...opt, name, t: 0, x: ptr.x, y: ptr.y, vx: opt.vx || 0, vz: opt.vz || 0, x0: body.x, y0: body.y };
      if (!HABIT.test(name)) idle = 0;
      paw = null;
      queue = [];
      brace = null;
      rollUntil = climbUntil = 0;
    }
    const free4 = () => !brace && !pressed && !(act && /dizzy|fly|plop|nuzzle|duo|aim|leap/.test(act.name));
    // Lies in wait for what is at to = { x, y, far, low }, for as long as it is told so; null: gives it up.
    // far: how much room it wants for the jump, units; low: it does not back off below this line.
    function aim(to) {
      if (to && !(act && act.name === 'aim')) start('aim');
      if (act && act.name === 'aim') { if (to) act.to = to; else act = null; }
    }
    // Seen straight from the side there is no wiggle and hardly a face: it turns a little out of the picture.
    const threeQuarter = (y) => (abs(y) < 2 ? clamp(y, -1.08, 1.08) : y);
    // The jump that ends it. opt: { x1, y1, wait, fly, apex, yaw }, seconds and stage px. Both paws come down as it lands.
    function pounce(opt) {
      if (act && act.name === 'aim') act = null;
      start('leap', { ...opt, yaw: threeQuarter(opt.yaw), time: opt.wait + opt.fly + 0.1 });
      if (act && act.name === 'leap') paw = { side: 0, t: BOTH.hit - (opt.wait + opt.fly) / BOTH.time, at: [0, 45] };
    }
    // which: 1 left, -1 right, 0 both paws.
    function swat(which) {
      if (!free4()) return;
      act = null;
      idle = 0;
      climbUntil = min(climbUntil, clock);
      if (paw) { if (queue.length < 2) queue.push(which); return; }
      paw = { side: which, t: 0 };
    }
    // > 0 rolls forward like a ball, < 0 climbs.
    function scroll(px) {
      if (!px || !free4()) return;
      resetFeel();
      act = null;
      idle = 0;
      const push = clamp(abs(px) / 100, 0.15, 2);
      if (px > 0) { climbUntil = 0; rollUntil = clock + 0.2; rollRate = clamp(rollRate + push * 4, 10, 21); }
      else { rollUntil = 0; climbUntil = clock + 0.55; climbRate = clamp(climbRate + push * 3, 9, 20); }
    }
    // on: true: a ball that hangs from the mouse; 'push': both paws against whatever the mouse is moving.
    const hold = (on) => { if (!!on !== !!held) resetFeel(); held = on; if (on) { act = null; idle = 0; } if (on === 'push') { paw = null; queue = []; rollUntil = climbUntil = 0; } };
    // Bumped by the other cat: a shove in stage px/s and a flinch of 0..1.
    function bump(vx, vy, hard) { kick.x += vx / T.scale; kick.z += vy / T.scale / SIN_E; bonk.v += hard * 13; if (hard > 0.3) idle = 0; }
    // While braced the body goes where the rope lets it: { x, y, yaw, slip, scrub, wind, tired }, the last four 0..1.
    const setBrace = (b) => { if (!!b !== !!brace) resetFeel(); if (b && !brace) heaveT = tripT = 9; brace = b; };
    const heave = () => { heaveT = 0; tripT = 9; };
    const trip = (hard) => { if (hard > 0.15) { tripT = 0; tripBy = clamp(hard * 1.3, 0.45, 1); heaveT = 9; } };
    // Keeps the body facing one way, for the overview page.
    const pin = (to) => { pinned = yaw = to; body.x = ptr.x - REACH * T.scale * sin(to); body.y = ptr.y - REACH * T.scale * cos(to) * SIN_E; pv.px = ptr.x; pv.py = ptr.y; pv.x = pv.z = 0; swift.x = swift.z = swift.top = swift.on = 0; resetFeel(); resetFlop(); };
    const jump = (px, py) => { body.x += px - ptr.x; body.y += py - ptr.y; rest.x = ptr.x = pv.px = px; rest.y = ptr.y = pv.py = py; pv.x = pv.z = 0; swift.x = swift.z = swift.top = swift.on = 0; resetFeel(); resetFlop(); };
    function resetFlop() {
      for (const s of floppy) s.x = s.v = 0;
      earFly.ready = false;
      earFly.aF = earFly.aL = earFly.rollV = earFly.spinV = earFly.headRollV = earFly.headPitchV = 0;
    }
    // Feedback is a pose layer only: clearing it never moves the cat, and lets a jump/action hand
    // over without the old velocity springing back as a visible kick.
    function resetFeel(speed = 0) {
      lean.x = lean.v = brake.x = brake.v = tail.x = tail.v = 0;
      speedWas = speed;
      feelBlend = 0;
      brakeCool = 0;
    }

    // A hanging ear is a damped sling, not a sine wave. Fore-aft and sideways are separate
    // springs per ear; the right ear therefore lags a beat behind the left in a turn. Targets
    // are small tuned radian offsets on the existing earSling pose, so the twelve cats without
    // a breed tune never enter this path.
    function floppyEars(p, dt, airRate) {
      const breed = String(T.breed || '').trim().toLowerCase();
      const cfg = FLOP[breed];
      if (!cfg) {
        if (earFly.ready || earFly.breed) resetFlop();
        return;
      }
      if (earFly.breed !== breed) { resetFlop(); earFly.breed = breed; }
      // While curled up asleep the mapped dogs let their ears settle flatter; old pets keep
      // the untouched rest drawings.
      const nap = smooth(0.55, 0.95, closed) * smooth(0.55, 0.95, lie.x);
      if (nap > 0) { p.earPitch += nap * 0.08; p.earSplay += nap * 0.26; }

      const fwd = bv.x * sin(yaw) + bv.z * cos(yaw);
      const left = bv.x * cos(yaw) - bv.z * sin(yaw);
      const yawNow = yaw + turnBy;
      let aF = 0, aL = 0, rollV = 0, spinV = 0, headRollV = 0, headPitchV = 0;
      if (earFly.ready) {
        const maxAcc = 6000;
        aF = clamp((fwd - earFly.fwd) / dt, -maxAcc, maxAcc);
        aL = clamp((left - earFly.left) / dt, -maxAcc, maxAcc);
        rollV = clamp(wrap(p.roll - earFly.roll) / dt, -18, 18);
        spinV = clamp(wrap(yawNow - earFly.yaw) / dt, -18, 18);
        headRollV = clamp(wrap(p.headRoll - earFly.headRoll) / dt, -28, 28);
        headPitchV = clamp(wrap(p.headPitch - earFly.headPitch) / dt, -28, 28);
      }
      const follow = ease(dt, 0.035), spinFollow = ease(dt, 0.022);
      earFly.aF += (aF - earFly.aF) * follow;
      earFly.aL += (aL - earFly.aL) * follow;
      earFly.rollV += (rollV - earFly.rollV) * spinFollow;
      earFly.spinV += (spinV - earFly.spinV) * spinFollow;
      earFly.headRollV += (headRollV - earFly.headRollV) * spinFollow;
      earFly.headPitchV += (headPitchV - earFly.headPitchV) * spinFollow;
      earFly.fwd = fwd; earFly.left = left; earFly.yaw = yawNow;
      earFly.roll = p.roll; earFly.headRoll = p.headRoll; earFly.headPitch = p.headPitch;
      earFly.ready = true;

      const speedN = clamp(hypot(bv.x, bv.z) / 1500, 0, 1.3);
      const lift = clamp(airRate / 260, -1.35, 1.35); // + rising, - falling
      const push = clamp(earFly.aF / 5000, -1.2, 1.2);
      const swerve = clamp(earFly.aL / 5000, -1.2, 1.2);
      const roll = clamp(earFly.rollV / 10, -1.1, 1.1);
      const spin = clamp(earFly.spinV / 10, -1.1, 1.1);
      const nod = clamp(earFly.headPitchV / 18, -1.15, 1.15);
      const tilt = clamp(earFly.headRollV / 18, -1.25, 1.25);
      const shake = clamp(earFly.headRollV / 9, -1.7, 1.7);
      const bounce = run * amount * sin(phase * 2 * PI + 0.55);

      // Stream trails and acceleration presses an ear back/down; braking and a falling body
      // let it fly forward/up. Nodding head inertia works in the opposite phase to the head.
      const pitchGoal = cfg.stream * speedN + cfg.accel * push - cfg.headPitch * nod + cfg.air * lift;
      // Inertia makes both ears lag toward the opposite side of a lateral acceleration,
      // yaw spin or roll; air and footfall add a small outward flutter on each side.
      const lag = cfg.accel * swerve - cfg.spin * spin - cfg.roll * (roll + tilt) - cfg.shake * shake;
      const sideGoal = -cfg.press * speedN - cfg.airSplay * lift + cfg.flutter * bounce;

      const goals = [pitchGoal, pitchGoal, sideGoal - lag, sideGoal + lag];
      for (let i = 0; i < floppy.length; i++) {
        const s = floppy[i];
        spring(s, goals[i], cfg.omega, cfg.zeta, dt);
        s.v = clamp(s.v, -8.5, 8.5);
        s.x = clamp(s.x, i < 2 ? -0.52 : -0.58, i < 2 ? 0.46 : 0.9);
      }
      p.earLaPitch = floppy[0].x;
      p.earRaPitch = floppy[1].x;
      p.earLaSplay = floppy[2].x;
      p.earRaSplay = floppy[3].x;
    }

    function update(dt) {
      dt = clamp(Number.isFinite(dt) ? dt : 1 / 60, 0.001, 0.05);
      clock += dt;
      const S = T.scale;
      const startX = body.x, startY = body.y;
      if (act && (act.t += dt / (act.time || TIME[act.name])) >= 1) { if (/dizzy|purr/.test(act.name)) { shakeOff = clock + 1.2; shake.reset(); } act = null; }
      if (act && act.name === 'nuzzle' && hypot(ptr.x - act.x, ptr.y - act.y) > 90) act = null;
      if (!act && turnBy) { yaw = wrap(yaw + turnBy); turnBy = 0; }
      if (act && HABIT.test(act.name) && hypot(ptr.x - act.x, ptr.y - act.y) > 6) act = null; // the mouse comes first
      const doing = act ? act.name : '', habit = HABIT.test(doing), at = act ? act.t : 0;
      const sec = act ? at * (act.time || TIME[doing]) : 0;
      const down = doing === 'dizzy' || doing === 'plop' || doing === 'fly' || doing === 'nuzzle' || doing === 'duo';
      const rolling = clock < rollUntil || rollAngle > 0, climbing = clock < climbUntil, led = !!lead && !brace && !LAID.test(doing);

      const slack = lie.x > 0.5 ? 6 : sit.x > 0.3 ? 4 : 2;
      if (hypot(ptr.x - rest.x, ptr.y - rest.y) > slack) {
        // Woken gently it takes its time; a pointer that runs off gets it up at once.
        if (lie.x > 0.9 && closed > 0.5 && !act && !brace) { start('wake'); }
        rest.x = ptr.x; rest.y = ptr.y; idle = 0;
      } else idle += dt;
      const busy = doing && !habit || paw || brace || rolling || climbing || held;
      if (busy) idle = 0;
      const dozing = doing === 'wake' && at < 0.2;
      const wantLie = pressed || idle > T.sleepAfter, wantSit = idle > T.sitAfter || wantLie || pressed || thinking && !busy;
      if (/stretch|wake/.test(doing) && act && hypot(ptr.x - act.x, ptr.y - act.y) > 55 * S) act = null;
      if (doing === 'purr' && act && at > 0.15 && hypot(ptr.x - act.x, ptr.y - act.y) > 130 * S) act = null;

      // --- The pointer, measured on the floor from the body.
      const shoves = held === 'push', reachNow = shoves ? WALL.far : held ? PUSH_REACH : REACH;
      const gx = (ptr.x - body.x) / S, gz = ((held ? ptr.y + (shoves ? WALL.high : BALL) * COS_E * S : ptr.y) - body.y) / S / SIN_E, dist = hypot(gx, gz);
      const pdx = ptr.x - pv.px, pdy = ptr.y - pv.py;
      const pointerJump = hypot(pdx, pdy) > max(FEEL.jumpStep * S, FEEL.maxPointer * dt * 1.15);
      let k = ease(dt, 0.03);
      if (pointerJump) {
        pv.x = pv.z = 0; pv.px = ptr.x; pv.py = ptr.y;
        swift.x = swift.z = swift.top = swift.on = 0;
      } else {
        let mx = (pdx / S) / dt, mz = (pdy / S / SIN_E) / dt;
        // One extreme sample must not inflate the spring or the chase speed. Keep the measured
        // pointer velocity bounded in screen space; normal fast flicks stay well inside it.
        const mv = hypot(mx, mz * SIN_E) * S;
        if (mv > FEEL.maxPointer) { const f = FEEL.maxPointer / mv; mx *= f; mz *= f; }
        pv.x += (mx - pv.x) * k;
        pv.z += (mz - pv.z) * k;
        // Right behind a fast mouse it does not steer like a cat any more: it is drawn along on a short lead, and turns on the way.
        k = ease(dt, 0.014);
        swift.x += (mx - swift.x) * k; swift.z += (mz - swift.z) * k;
        swift.top = max(swift.top * exp(-dt / 0.25), hypot(swift.x, swift.z * SIN_E) * S);
      }
      const ahead = dist > 1 ? max(0, (swift.x * gx + swift.z * gz) / dist) : 0;
      const pull = clamp(max(0, dist - reachNow) / (max(T.lag, 0.001) * 0.4) + ahead * 0.3, 0, min(max(RUN, swift.top * 1.6), FEEL.maxPull) / S);
      pv.px = ptr.x;
      pv.py = ptr.y;

      // --- Heading.
      const bearingNow = atan2(gx, gz);
      const stray = hypot(gx - sin(yaw) * reachNow, (gz - cos(yaw) * reachNow) * SIN_E * 1.4);
      const posed = wantSit || climbing || rolling || /purr|meow|stretch|wake/.test(doing);
      const shy = !posed && !busy && idle > 0.15 && (faceTo !== null || abs(wrap(yaw)) > 1.25);
      if (pressed || down || brace || /stretch|wake|aim|leap/.test(doing)) chasing = false;
      else if (stray > T.slack || held) chasing = true;
      else if (stray < 1.2 && abs(pace) < 12) chasing = false;
      let want = yaw, stiff = T.turn, settle = 0;
      if (brace) { want = brace.yaw; stiff = 13; faceTo = null; }
      else if (led) { want = lead.yaw; faceTo = null; }
      else if (act && act.yaw !== undefined) { want = typeof act.yaw === 'function' ? act.yaw(sec) : act.yaw; stiff = doing === 'duo' ? 15 : 12; }
      else if (doing === 'aim') { const ax = (act.to.x - body.x) / S, az = (act.to.y - body.y) / S / SIN_E; if (hypot(ax, az) > 12) want = threeQuarter(atan2(ax, az)); stiff = 11; faceTo = null; }
      else if (down) { want = 0.85 * (sin(yaw) < 0 ? -1 : 1); stiff = doing === 'plop' ? 3 : 5; }
      else if (chasing && !((posed && idle > 0.25 || shy) && stray < T.slack * 2)) {
        faceTo = null;
        const ax = gx + pv.x * 0.05, az = gz + pv.z * 0.05;
        if (hypot(ax, az) > reachNow * 0.18) want = atan2(ax, az);
      } else if (posed || shy) {
        if (faceTo === null) faceTo = (rolling ? 1.15 : shy ? 1 : clamp(abs(wrap(yaw)), 0.4, 0.75)) * (sin(yaw) < 0 ? -1 : 1);
        if (posed && !rolling && abs(faceTo) > 0.75) faceTo = 0.7 * sign(faceTo);
        want = faceTo;
        stiff = wantSit ? 6 : rolling ? 14 : shy ? 5.5 : 11;
        settle = 1;
      }
      let off = wrap(want - yaw);
      if (abs(off) > 2.3) {
        if (!turnSide) turnSide = off > 0 ? 1 : -1;
        if (off * turnSide < 0) off += 2 * PI * turnSide;
      } else if (abs(off) < 1.6) turnSide = 0;
      swift.on = T.tight && chasing && !settle && (!held || shoves) && !waiting && !led ? max(smooth(260, 1000, pull * S), swift.on * exp(-dt / 0.045)) : 0; // lets go gradually, so that it stops with the mouse
      stiff += 14 * swift.on;
      const offWas = off, n = Math.ceil(dt / 0.006), most = 21 + 19 * swift.on;
      if (!led) { glide = null; turned = 1; }
      else { const q = wrap(want - yaw) * ease(dt, 0.015 + 0.12 * turned); turned *= exp(-dt / 0.1); spin += (clamp(q / dt, -21, 21) - spin) * ease(dt, 0.03); yaw += q; }
      for (let i = 0; i < n && !led; i++) {
        const h = dt / n;
        spin = clamp(spin + (stiff * stiff * off - 2 * 0.9 * stiff * spin) * h, -most, most);
        yaw += spin * h;
        off -= spin * h;
      }
      yaw = wrap(yaw);
      if (pinned !== null) { yaw = pinned; spin = 0; }

      // --- Movement.
      if (brace) {
        const nx = (brace.x - body.x) / S / dt, nz = (brace.y - body.y) / S / SIN_E / dt;
        k = ease(dt, 0.045);
        bv.x += (clamp(nx, -900, 900) - bv.x) * k;
        bv.z += (clamp(nz, -900, 900) - bv.z) * k;
        body.x = brace.x;
        body.y = brace.y;
        pace = 0;
      } else if (led) { // the legs keep up with it; coming from somewhere else it runs there at most
        if (!glide) glide = { x: body.x - lead.x, y: body.y - lead.y };
        const l = hypot(glide.x, glide.y), f = l < 0.05 ? 0 : max(exp(-dt / 0.05), 1 - 2200 * dt / l);
        glide.x *= f; glide.y *= f;
        const x = lead.x + glide.x, y = lead.y + glide.y;
        k = ease(dt, 0.04);
        bv.x += (clamp((x - body.x) / S / dt, -3000, 3000) - bv.x) * k; bv.z += (clamp((y - body.y) / S / SIN_E / dt, -3000, 3000) - bv.z) * k;
        body.x = x; body.y = y;
        pace = bv.x * sin(yaw) + bv.z * cos(yaw);
        kick.x = kick.z = 0;
      } else {
        const up = 1 - smooth(0.25, 0.85, lie.x) * 0.92 - smooth(0.4, 1, sit.x) * 0.3 * (1 - clamp(lie.x, 0, 1));
        let paceWant = 0;
        if (chasing && !settle) {
          const facing = max(0, cos(wrap(bearingNow - yaw)));
          const ahead = max(0, pv.x * sin(yaw) + pv.z * cos(yaw));
          paceWant = (dist * facing - reachNow) / T.lag + (dist * facing > reachNow * 0.8 ? ahead * 0.3 : 0);
          paceWant *= paceWant > 0 ? facing : smooth(0.3, 1, facing) * 0.6;
          paceWant = clamp(paceWant * up, -260, 5200);
        }
        if (doing === 'aim') { // backs off to have room for the jump, creeps after what moves away
          const gap = hypot((act.to.x - body.x) / S, (act.to.y - body.y) / S / SIN_E), far = mix(REACH, act.to.far || 92, smooth(0.04, 0.6, sec));
          paceWant = clamp((gap - far) * 4.5, body.y > (act.to.low || 1e9) ? 0 : -125, 135) * smooth(1.2, 0.5, abs(offWas));
        }
        pace += (paceWant - pace) * ease(dt, down ? 0.02 : 0.03);
        let vx = pace * sin(yaw), vz = pace * cos(yaw);
        if (swift.on) { vx = mix(vx, pull * gx / dist, swift.on); vz = mix(vz, pull * gz / dist, swift.on); pace = mix(pace, vx * sin(yaw) + vz * cos(yaw), swift.on); }
        if (doing === 'aim') { const l = hypot(act.to.x - body.x, (act.to.y - body.y) / SIN_E) || 1; vx = pace * (act.to.x - body.x) / l; vz = pace * (act.to.y - body.y) / SIN_E / l; }
        const passed = chasing && !settle ? smooth(1, 0.7, dist / reachNow) * (1 - smooth(120, 320, abs(pace))) : 0;
        if (!down && !pressed && (settle || passed)) {
          const sx = (gx - sin(yaw) * reachNow) / 0.09, sz = (gz - cos(yaw) * reachNow) / 0.09;
          const top = shy ? 105 : settle ? 150 : 260;
          const most = top / max(top, hypot(sx, sz)) * up * (settle || passed);
          vx = settle ? vx + sx * most : mix(vx, 0, passed) + sx * most;
          vz = settle ? vz + sz * most : mix(vz, 0, passed) + sz * most;
        }
        if (waiting) { vx = vz = pace = 0; } // told to stay on the spot; it may still turn
        if (act && (act.vx || act.vz)) {
          vx += act.vx; vz += act.vz;
          const f = exp(-dt / 0.2); act.vx *= f; act.vz *= f;
        }
        vx += kick.x; vz += kick.z;
        kick.x *= exp(-dt / 0.13); kick.z *= exp(-dt / 0.13);
        k = ease(dt, mix(0.02, 0.003, swift.on));
        bv.x += (vx - bv.x) * k;
        bv.z += (vz - bv.z) * k;
        body.x += bv.x * dt * S;
        body.y += bv.z * dt * S * SIN_E;
        if (doing === 'fly') { // thrown in an arc, then a slide on the belly
          const u = clamp((sec - 0.12) / 0.8, 0, 1), slide = 1 - (1 - clamp((sec - 0.92) / 0.7, 0, 1)) ** 3;
          body.x = mix(act.x0, act.x1, u * 0.84 + slide * 0.16);
          body.y = mix(act.y0, act.y1, u);
          bv.x = bv.z = 0;
        }
        if (doing === 'leap') {
          const u = clamp((sec - act.wait) / act.fly, 0, 1);
          body.x = mix(act.x0, act.x1, u); body.y = mix(act.y0, act.y1, u);
          bv.x = bv.z = 0;
        }
        if (doing === 'duo') { // on a path laid out in duo.js; the legs keep up with it
          const q = act.path(sec);
          k = ease(dt, 0.05);
          bv.x += (clamp((q.x - body.x) / S / dt, -700, 700) - bv.x) * k; bv.z += (clamp((q.y - body.y) / S / SIN_E / dt, -700, 700) - bv.z) * k;
          body.x = q.x; body.y = q.y; duoAir = q.air || 0;
          if (duoAir > 1 || !act.steps) bv.x = bv.z = 0;
        }
        if (doing === 'nuzzle' && act.tx !== undefined) { const e = ease(dt, 0.09); body.x += (act.tx - body.x) * e; body.y += (act.ty - body.y) * e; }
      }
      const fwd = bv.x * sin(yaw) + bv.z * cos(yaw), left = bv.x * cos(yaw) - bv.z * sin(yaw);
      const flat = hypot(bv.x, bv.z * 0.75);
      const bodyJump = hypot(body.x - startX, body.y - startY) > max(FEEL.jumpStep * S, FEEL.maxPull * dt * 1.5);
      if (pointerJump || bodyJump) { resetFeel(flat); resetFlop(); }

      // --- Gait. Paws that lose their grip run faster than the ground passes by.
      const slip = brace ? brace.slip : 0;
      const grip = brace ? 1 - smooth(0.05, 0.3, slip) : 1; // dragged feet do not step, they slide
      const travel = hypot(bv.x, bv.z) + abs(spin) * 9 ;
      const free = 1 - clamp(max(over, doing === 'plop' ? 1 : 0, tuck.x, rear.x), 0, 1);
      amount += (smooth(6, 38, travel) - amount) * ease(dt, 0.045);
      run += ((brace ? 0 : smooth(190, 340, flat)) - run) * ease(dt, 0.07);
      const fast = smooth(420, 1300, travel), duty = mix(0.36, 0.2, fast);
      const rate = mix(1.7 + travel / 130, 2.6 + travel / 420, run);
      const longest = brace ? 26 : mix(46, mix(130, 235, fast), run);
      reach = clamp(travel / rate * T.stride, 0, longest * T.stride);
      phase += min(travel / max(reach, 6), (brace ? 7 : mix(3.8, mix(5.8, 6.6, fast), run)) / T.stride) * dt;
      const dir = [[STAND.flx, STAND.flz], [STAND.frx, STAND.frz], [STAND.blx, STAND.blz], [STAND.brx, STAND.brz]].map(([fx, fz]) => {
        const fvx = left + spin * fz, fvz = fwd - spin * fx, l = max(travel, hypot(fvx, fvz), 1);
        return [fvx / l * free, fvz / l * free];
      });

      // --- Resting.
      const settled = pressed || (!busy || dozing) && (sit.x > 0.3 || amount < 0.35 && abs(offWas) < 0.2);
      const sitGoal = wantSit && settled || dozing ? 1 : 0;
      sit.step(sitGoal, sitGoal ? { rear: 10, front: 8, head: 7, tail: 5.5 } : { head: 24, front: 18, rear: 15, tail: 10 }, sitGoal ? 0.74 : 0.86, dt);
      const lieGoal = pressed || wantLie && settled && sit.x > 0.9 && !habit || dozing ? 1 : 0;
      if (lieGoal && lie.x < 0.03) restAs = pressed || dozing || T.dog || Math.random() < (T.heavy ? 0.45 : 0.6) ? 1 : 2;
      lie.step(lieGoal, lieGoal ? pressed ? { front: 13, rear: 11, head: 9, tail: 6 } : { front: 5.2, rear: 4.2, head: 3.6, tail: 3.2 } : { head: 25, front: 16, rear: 11, tail: 8 }, 0.88, dt);
      const nap = lie.x > 0.93 && !dozing;
      closed += ((nap ? 1 : 0) - closed) * ease(dt, nap ? 0.35 : 0.06);

      if (sit.x < 0.05) side = (faceTo === null ? sin(yaw) : faceTo) < 0 ? -1 : 1;
      const sitPose = REST[side][0], liePose = REST[side][restAs];
      let p = blendParts(blendParts(STAND, sitPose, sit.weights(1.1)), liePose, lie.weights(1.04));
      p.tailWave = 0.35 * (1 - lie.x);
      p.tailPhase = clock * 2.1;
      p.tailCurl += sin(clock * 1.7) * 0.24 * (1 - amount) * (1 - lie.x);
      p.tailLift += sin(clock * 1.7 - 0.9) * 0.07 * (1 - amount) * (1 - sit.x);
      p.eyeMode = 0;

      spring(low, doing === 'stretch' ? hump(0, 0.05, 0.72, 0.78, at) : doing === 'wake' ? hump(0.32, 0.4, 0.74, 0.8, at) : 0, 9, 0.8, dt);
      p = blend(p, STRETCH, clamp(low.x, 0, 1.06));
      if (low.x > 0.6) p.pelX += sin(clock * 42) * 0.35;

      // --- Pushing the paper ball along.
      const hugs = held && held !== 'push';
      spring(holding, hugs ? 1 : 0, hugs ? 20 : 15, 0.8, dt);
      p = blend(p, PUSH, clamp(holding.x, 0, 1.06));
      if (holding.x > 0.1) { const pat = sin(phase * 2 * PI) * 2.2 * amount * holding.x; p.fly += pat; p.fry -= pat; }

      // --- Pushing with both paws. The paws stay where they are; what works are the shoulders and the hind legs.
      let squint = 0;
      spring(shoving, held === 'push' ? 1 : 0, held === 'push' ? 21 : 14, 0.78, dt);
      if (shoving.x > 0.002) {
        const w = clamp(shoving.x, 0, 1.05), go = clamp(amount, 0, 1), still = 1 - go, heave = sin(clock * 4.4) ** 3, tread = sin(phase * 2 * PI);
        const q = { ...SHOVE };
        // It does not move: heaves against it, sinks back for a breath, takes a fresh hold with one hind foot.
        q.cheZ += (2.2 * heave + 0.8) * still; q.pelZ += 2.6 * heave * still; q.pelY += 1.6 * heave * still; q.headZ += 1.6 * heave * still; q.headY -= 1.4 * heave * still; q.headPitch += 0.07 * heave * still; q.pelX += sin(clock * 31) * 0.5 * max(0, heave) * still;
        q.brz += 5 * max(0, -heave) * still; q.bry += 4 * max(0, -sin(clock * 2.2)) * max(0, -heave) * still;
        // It moves: down behind the paws, one shoulder after the other.
        q.cheY -= 1.5 * go; q.cheZ += 2 * go; q.headY -= 3 * go; q.headZ += 2.5 * go; q.headPitch += 0.08 * go; q.pelY -= 1.5 * go;
        q.cheX += 1.6 * tread * go; q.headX += 1.2 * tread * go; q.headRoll += 0.05 * tread * go; q.fly += 1.2 * tread * go; q.fry -= 1.2 * tread * go;
        q.tailTip += 0.4 * sin(clock * 6.3);
        p = blend(p, q, w);
        p.wide = max(p.wide || 0, 0.35 * w);
        squint = 0.6 * max(0, heave) * still * w;
      }

      // --- Roll: curl up, turn about the ball's centre, always finish the last turn.
      if (clock < rollUntil) spring(tuck, 1, 26, 0.9, dt);
      else { rollRate = max(9.5, rollRate - 22 * dt); spring(tuck, rolling ? 1 : 0, rolling ? 26 : 17, 0.8, dt); }
      if (rolling && tuck.x > 0.35) {
        rollAngle += rollRate * dt;
        if (rollAngle >= 2 * PI) rollAngle = clock < rollUntil ? rollAngle - 2 * PI : 0;
        if (!rollAngle) rollRate = 0;
        if (clock < rollUntil && !rollAngle) rollAngle = 1e-3;
      }
      p = blend(p, TUCK, clamp(tuck.x, 0, 1.05));
      p.lift += abs(sin(rollAngle)) * 3 * tuck.x;

      // --- Climb: up on the hind legs, paws taking turns.
      climbRate = climbing ? climbRate : max(0, climbRate - 40 * dt);
      climbPhase += climbRate * dt;
      spring(rear, climbing ? 1 : 0, climbing ? 17 : 14, 0.75, dt);
      if (rear.x > 0.001) {
        const w = clamp(rear.x, 0, 1.08), a = sin(climbPhase);
        p = blend(p, REAR, w);
        p.fly += a * 17 * w; p.flz += cos(climbPhase) * 5 * w;
        p.fry -= a * 17 * w; p.frz -= cos(climbPhase) * 5 * w;
        p.roll += a * 0.05 * w;
        p.headY += abs(a) * 1.5 * w;
      }

      // --- On the rope, key drawing by key drawing.
      spring(tug, brace ? 1 : 0, 20, 0.8, dt);
      if (tug.x > 0.002) {
        const to01 = (k, goal, up, down) => { on[k] += (goal - on[k]) * ease(dt, goal > on[k] ? up : down); };
        to01('dig', brace ? smooth(0.12, 0.6, brace.scrub) : 0, 0.05, 0.1);
        to01('wind', brace ? smooth(0.35, 0.8, brace.wind) * (1 - on.dig) : 0, 0.12, 0.05);
        to01('drag', brace ? smooth(0.1, 0.45, brace.slip) : 0, 0.05, 0.12);
        const tired = brace ? brace.tired : 0;
        heaveT += dt; tripT += dt;
        // Holding: a slow rock against the rope. Digging: back hard, hold, a short breath forward to regrip.
        let q = blend(TUG, DIG, 0.16 + 0.16 * sin(clock * 3.4));
        digAt += dt / mix(0.4, 0.27, on.dig);
        const c = digAt % 1, beat = c < 0.28 ? EASE.snap(c / 0.28) : 1 - EASE.both((c - 0.28) / 0.72), odd = Math.floor(digAt) % 2 ? 1 : -1;
        if (on.dig > 0.01) {
          const d = blend(TUG, DIG, 0.35 + 0.85 * beat);
          const foot = odd > 0 ? 'bl' : 'br', lift = sin(PI * clamp((c - 0.3) / 0.6, 0, 1));
          d[foot + 'y'] += 7 * lift; d[foot + 'z'] += 7 * lift; // regrips with one hind foot at a time
          d.headYaw += odd * 0.2 * beat; d.headRoll += odd * 0.12 * beat; d.pelX += odd * 2.5 * beat;
          q = blend(q, d, on.dig);
        }
        q = blend(q, DRAG, on.drag * (1 - on.dig * 0.5));
        if (on.drag > 0.2) { q.headX += sin(clock * 38) * 1.1 * on.drag; q.pelY += abs(sin(clock * 24)) * 1.6 * on.drag; }
        q = blend(q, WIND, on.wind);
        q.pelX += sin(clock * 20) * 4 * smooth(0.55, 0.9, on.wind); // the wiggle before a pounce
        q.headY -= tired * 6; q.earSplay += tired * 0.2; q.cheR += sin(clock * 12) * 1.1 * tired;
        if (heaveT < 0.62) q = keys(heaveT, [[0, q], [0.05, { ...WIND, headY: 27, cheY: 15 }, 'out'], [0.15, HEAVE, 'snap'], [0.33, { ...HEAVE, cheY: 28, headY: 50, pelZ: -33 }, 'line'], [0.62, q, 'both']]);
        if (tripT < 0.66) {
          const s = blend(TUG, STUMBLE, tripBy), h = blend(TUG, { ...STUMBLE, pelY: 25, bly: 0, bry: 0, blz: -14, brz: -20, cheZ: 17, headY: 34, tailLift: 0.9 }, tripBy);
          q = keys(tripT, [[0, q], [0.07, s, 'snap'], [0.2, h, 'in'], [0.31, { ...s, pelY: s.pelY - 5 }, 'out'], [0.43, h, 'in'], [0.66, q, 'out']]);
        }
        p = blend(p, q, clamp(tug.x, 0, 1));
        p.tailWave = 0.15 + 0.4 * on.wind; p.tailPhase = clock * mix(3, 9, on.dig);
      }
      // --- Lies in wait: chest down, bottom up. The wiggle grows for a second and then goes on.
      spring(prowl, doing === 'aim' ? 1 : 0, 24, 0.8, dt);
      if (prowl.x > 0.002) {
        const w = clamp(prowl.x, 0, 1), grow = doing === 'aim' ? smooth(0.05, 1.05, sec) : 1, go = clamp(amount, 0, 1);
        wigAt += dt * mix(15, 25, grow) * (1 + 0.12 * sin(clock * 2.3));
        const a = sin(wigAt), big = mix(3, 10.5, grow) * (1 - 0.6 * go), q = blend(WIND, STALK, 0.6 * go);
        q.cheY -= 3.5; q.headY -= 3 + 2 * grow; q.pelY += (5 + 1.6 * abs(a) * grow) * (1 - 0.5 * go); q.pelX += big * a; q.cheX -= 0.14 * big * a; q.headYaw -= 0.22 * clamp(wrap(yaw), -1.2, 1.2) * (abs(wrap(yaw)) < 1.9 ? 1 : 0);
        q.bly += max(0, a) * 0.6 * big; q.bry += max(0, -a) * 0.6 * big; q.blx += 0.45 * big * a; q.brx += 0.45 * big * a; // treads from one hind foot to the other
        q.tailSide += 0.5 * sin(clock * 6.1) + 0.3 * a; q.tailTip += 0.9 * sin(clock * 9.7) ** 3; q.tailLift += 0.3 * sin(clock * 5.3) ** 3 - 0.2; q.earPitch -= 0.06; q.flz += 1.5 * sin(clock * 3.1);
        p = blend(p, q, w);
        p.roll += 0.07 * a * grow * (1 - go) * w; p.wide = 0.9 * w; p.tailWave = 0.55 * w; p.tailPhase = clock * 8;
      }
      // --- Lands on its bottom: thrown back, bump, bump, sits there, gets up.
      if (doing === 'plop') {
        const air = { ...PLOP, blz: 34, brz: 34, bly: 20, bry: 20, headZ: 4, headPitch: 0.1 };
        const down = { ...PLOP, pelY: 12, cheY: 27, headY: 48, headPitch: 0.12, squash: 0.94 };
        p = { ...p, ...keys(sec, [[0, blend(p, HEAVE, 0.6)], [0.1, air, 'out'], [0.21, down, 'in'], [0.3, PLOP, 'over'], [1.02, PLOP], [1.16, CROUCH, 'both'], [1.38, STAND, 'over']]) };
        p.lift += 20 * max(0, sin(PI * clamp(sec / 0.21, 0, 1))) + 6 * max(0, sin(PI * clamp((sec - 0.21) / 0.13, 0, 1)));
        if (sec > 0.18 && sec < 0.62) p.eyeMode = 2;
        p.spiral = clock * 0.9;
        if (sec > 0.7 && sec < 1) p.headYaw += sin((sec - 0.7) / 0.3 * 4 * PI) * 0.35;
      }

      // --- Weight: a little lean at speed, a softer one while changing pace, and a short
      // damped dip when a run is braked. Tail and roll lag behind the turn instead of snapping.
      const canFeel = !act && !paw && !brace && !led && !held && !rolling && !climbing && !down && !pressed;
      feelBlend += ((canFeel ? 1 : 0) - feelBlend) * ease(dt, 0.1);
      const settledBody = 1 - clamp(max(sit.x, lie.x, tug.x, holding.x, shoving.x, closed, over, 0), 0, 1);
      const feelW = feelBlend * free * settledBody;
      const speedNow = flat, speedPrev = speedWas;
      const accel = clamp((speedNow - speedPrev) / dt, -6000, 6000);
      speedWas = speedNow;
      const decel = max(0, -accel);
      brakeCool = max(0, brakeCool - dt);
      if (brakeCool <= 0 && speedPrev > 140 && decel > 700 && speedNow < speedPrev) {
        brakeCool = 0.3;
        brake.v = max(brake.v, clamp((decel - 350) / 4800, 0.2, 1) * 2.6);
      }
      const turnRate = clamp(spin, -18, 18);
      spring(lean, clamp(-accel * 0.00003, -FEEL.accelPitch * 0.7, FEEL.accelPitch), 16, 0.62, dt);
      spring(brake, 0, 18, 0.68, dt);
      spring(tail, clamp(-turnRate * 0.055, -FEEL.tailLag, FEEL.tailLag), 13, 0.5, dt);
      const speedLean = FEEL.speedPitch * smooth(25, 850, speedNow);
      const pitchFeel = clamp(speedLean + lean.x + brake.x, -0.18, 0.24);
      const rollFeel = clamp(-turnRate * speedNow * 0.000018, -FEEL.turnRoll, FEEL.turnRoll);
      const tailFeel = clamp(tail.x, -FEEL.tailLag, FEEL.tailLag);
      p.pitch += pitchFeel * feelW;
      p.roll += rollFeel * feelW;
      p.tailSide -= tailFeel * feelW;
      p.tailWrap -= tailFeel * 0.65 * feelW;
      p.squash *= 1 + clamp(-lean.v * 0.0035, -0.04, 0.04) * feelW;
      p.squash *= 1 - clamp(brake.x * 0.55, 0, 0.055) * feelW;

      if (T.heavy) { // the belly comes along a little later
        const bob = amount * (run > 0.5 ? 5 : 2.4) * sin(phase * 4 * PI);
        spring(jigY, bob - clamp(accel * 0.0009, -5, 5), 21, 0.2, dt);
        spring(jigX, clamp(-spin * 0.7 - left * 0.02, -5, 5) + amount * 1.6 * sin(phase * 2 * PI), 17, 0.22, dt);
        p.jigY = clamp(jigY.x, -5, 6) * T.heavy; p.jigX = clamp(jigX.x, -6, 6) * T.heavy;
        p.squash *= 1 + clamp(jigY.v * 0.0006, -0.05, 0.05) * T.heavy;
        p.roll += sin(phase * 2 * PI) * 0.05 * amount * (1 - run) * T.heavy; // waddles
      }
      // --- Head.
      const awake = 1 - closed;
      const calm = (1 - amount) * awake * (1 - lie.x * 0.6) * free * (brace ? 0 : 1);
      const bearing = clamp(wrap(bearingNow - yaw), -0.8, 0.8) * (idle < 2.5 && !wantSit ? 1 : 0);
      const near = clamp((REACH - dist) / REACH, -0.3, 0.6);
      look.yaw += (clamp(offWas * 0.55 + tail.x * 0.1 + bearing * 0.9 * calm, -0.85, 0.85) - look.yaw) * ease(dt, 0.045);
      look.pitch += (near * 0.5 * calm - look.pitch) * ease(dt, 0.07);
      if (clock > life.nextGlance) {
        life.glanceTo = idle < 1.2 || Math.random() < 0.45 ? 0 : (Math.random() - 0.5) * 0.7;
        life.nextGlance = clock + 1.2 + Math.random() * 2.6;
      }
      life.glance += (life.glanceTo * calm - life.glance) * ease(dt, 0.12);
      const show = abs(wrap(yaw)) < 2 ? clamp(-wrap(yaw) * 0.5, -0.55, 0.55) * mix(0.5, 1, clamp(max(sit.x, tug.x * 0.8), 0, 1)) : 0;
      look.show += (show * (brace ? 1 : T.face ? 1 + 1.1 * amount : 1 - amount) * free - look.show) * ease(dt, 0.12);
      p.headYaw += look.yaw + life.glance + look.show * (1 - lie.x * 0.5);
      p.headPitch += look.pitch;
      const w = T.watch;
      eyes.k += ((w && !busy && !act && !brace ? (1 - amount) * awake * (1 - lie.x * 0.5) : 0) - eyes.k) * ease(dt, 0.14);
      if (w) { eyes.x += (clamp(w.x / 420, -1, 1) - eyes.x) * ease(dt, 0.07); eyes.y += (clamp(w.y / 420, -1, 1) - eyes.y) * ease(dt, 0.07); }
      if (eyes.k > 0.01) { p.headYaw = mix(p.headYaw, clamp(wrap(eyes.x * 1.2 - yaw), -1, 1), 0.9 * eyes.k); p.headPitch += 0.4 * eyes.y * eyes.k; p.lookY = (p.lookY || 0) - 0.05 * eyes.y * eyes.k; }
      gazeAt += (gaze * (1 - lie.x) * (brace || busy ? 0 : 1) - gazeAt) * ease(dt, 0.12); // watches something come down
      p.headPitch -= 0.5 * gazeAt; p.headY += 2 * gazeAt; p.lookY += 0.05 * gazeAt;
      p.lookX = clamp(look.yaw * 0.12 + life.glance * 0.1 + eyes.x * 0.1 * eyes.k, -0.12, 0.12);

      if (clock > life.nextBlink) { life.blink = 0.17; life.nextBlink = clock + 1.8 + Math.random() * 3.5; }
      life.blink = max(0, life.blink - dt);
      p.eye = min(life.blink ? abs(life.blink / 0.085 - 1) : 1, awake) * mix(1, 0.72, smooth(0.2, 0.9, lie.x));
      if (low.x > 0.7) p.eye = min(p.eye, 1 - smooth(0.7, 0.95, low.x));
      if (squint) p.eye = min(p.eye, 1 - squint);
      if (brace && (on.dig > 0.6 || on.drag > 0.5 || heaveT < 0.35)) p.eye = min(p.eye, 0.12); // screws its eyes shut

      if (life.slow > 0) { // a long, trusting blink
        life.slow = max(0, life.slow - dt);
        p.eye = min(p.eye, 1 - hump(0, 0.35, 0.62, 1, 1 - life.slow / 1.7));
      }
      if (clock > life.nextTwitch) { life.twitch = 0.28; life.side = Math.random() < 0.5 ? 1 : -1; life.nextTwitch = clock + 2 + Math.random() * 5; }
      life.twitch = max(0, life.twitch - dt);
      const twitch = sin((1 - life.twitch / 0.28) * PI * 2) * (life.twitch ? 0.22 : 0);
      p.twitchL = life.side > 0 ? twitch : 0;
      p.twitchR = life.side < 0 ? twitch : 0;

      const breath = sin(clock * mix(2.6, 1.7, lie.x));
      p.pelR += breath * mix(0.15, 0.55, lie.x);
      p.cheR += breath * mix(0.2, 0.4, lie.x);
      p.headY += breath * mix(0.3, 0.5, lie.x) * (1 - amount);

      // --- Left to itself it washes, scratches, yawns or has to sneeze.
      if (!wantSit) { life.nextHabit = clock + 3 + Math.random() * 5; life.sleepy = false; }
      else if (sit.x > 0.96 && lie.x < 0.05 && !busy && !habit && !thinking && gaze === 0) {
        const tired = idle > T.sleepAfter - 2.6;
        if (tired ? !life.sleepy : clock > life.nextHabit) {
          let name = 'yawn';
          if (tired) life.sleepy = true;
          else do { const q = Math.random(); name = q < 0.45 ? (T.dog ? 'shake' : 'wash') : q < 0.72 ? 'scratch' : q < 0.88 ? 'yawn' : 'sneeze'; } while (name === life.last);
          life.last = name; life.nextHabit = clock + TIME[name] + 5 + Math.random() * 10;
          act = { name, t: 0, x: ptr.x, y: ptr.y, vx: 0, vz: 0, x0: body.x, y0: body.y };
        }
      }
      // --- Whole-body acts.
      const fx = { sleep: closed, hearts: 0, purr: 0, stars: 0, meow: 0 };
      turnBy = 0;
      if (doing === 'purr') {
        const w = hump(0, 0.1, 0.88, 1, at);
        turnBy = 2 * PI * smooth(0.12, 0.72, at) * -side;
        const go = w * hump(0.1, 0.2, 0.65, 0.75, at), q = clock * 15;
        p.fly += max(0, sin(q)) * 5 * go; p.bry += max(0, sin(q)) * 5 * go;
        p.fry += max(0, -sin(q)) * 5 * go; p.bly += max(0, -sin(q)) * 5 * go;
        p.headRoll += sin(clock * 5) * 0.12 * w;
        p.headPitch -= 0.12 * w;
        p.tailLift += 0.3 * w;
        p.tailWave += 0.35 * w;
        if (w > 0.5) p.eyeMode = 1;
        fx.hearts = fx.purr = w;
        p.pelX += sin(clock * 62) * 0.35 * w;
        p.cheX -= sin(clock * 62) * 0.35 * w;
      }
      over = 0;
      if (doing === 'dizzy') {
        // Spins like a top, staggers, tips over, lies on its back, rolls up again.
        const dizzy = hump(0, 0.03, 0.9, 0.97, at);
        turnBy = 2 * PI * 2 * (1 - (1 - clamp(at / 0.3, 0, 1)) ** 2) * -side;
        const stagger = hump(0.05, 0.25, 0.36, 0.42, at);
        p.roll += sin(clock * 9) * 0.16 * stagger;
        p.pitch += cos(clock * 7) * 0.08 * stagger;
        p.headRoll += sin(clock * 9 + 1) * 0.3 * stagger;
        over = smooth(0.36, 0.47, at) * (1 - smooth(0.85, 0.94, at));
        p = blend(p, { ...LIMP, eye: 1 }, over);
        p.tailWave = 0.3;
        p.tailPhase = clock * 3;
        p.roll += side * 2.75 * over;
        p.headRoll -= side * 2.6 * over;
        p.lift += sin(PI * clamp((at - 0.36) / 0.11, 0, 1)) * 9 + sin(PI * clamp((at - 0.47) / 0.05, 0, 1)) * 2.5;
        for (const [f, o] of [['fl', 0], ['fr', 2], ['bl', 4], ['br', 1]]) p[f + 'z'] += sin(clock * 5 + o) * 2.5 * over;
        if (dizzy > 0.5) p.eyeMode = 2;
        p.spiral = clock * 0.9;
        fx.stars = dizzy * smooth(0.2, 0.35, at);
      }
      let air = 0;
      if (doing === 'fly') {
        // Neck out, whipped off the floor, one somersault, flop, bounce, slide, stars, up, a good shake.
        const u = clamp((sec - 0.12) / 0.8, 0, 1), s1 = sec - 0.92, FLAP = { ...FLY, flz: 30, frz: 27, blz: -34, brz: -31, cheY: 31, pelY: 23 };
        const flop = { ...SPLAT, bly: 9, bry: 12, fly: 5, fry: 7, headY: 19 };
        const q = keys(sec, [[0, STUMBLE], [0.12, { ...STUMBLE, headZ: 44, cheZ: 18 }, 'out'], [0.24, FLY, 'out'], [0.6, TUCK, 'both'], [0.84, FLAP, 'both'], [0.92, SPLAT, 'in'], [1.06, flop, 'out'], [1.2, SPLAT, 'in'], [2.32, SPLAT], [2.55, CROUCH, 'both'], [2.75, STAND, 'over']]);
        q.pivot = mix(27, 0, smooth(0.86, 0.92, sec));
        p = { ...p, ...q };
        air = 4 * act.apex * u * (1 - u) + (s1 > 0 ? 30 * max(0, sin(PI * clamp(s1 / 0.27, 0, 1))) + 7 * max(0, sin(PI * clamp((s1 - 0.27) / 0.16, 0, 1))) : 0);
        // Slow off the floor, fast through the tuck, slow again before the landing.
        p.pitch += u < 1 ? 2 * PI * (0.1 * u + 0.9 * smooth(0.12, 0.92, u)) : -0.16 * sin(PI * clamp(s1 / 0.27, 0, 1));
        p.squash *= 1 - 0.26 * hump(0.9, 0.93, 0.95, 1.04, sec) - 0.1 * hump(1.17, 1.2, 1.22, 1.3, sec);
        const shakeIt = hump(2.72, 2.8, 3.1, 3.3, sec);
        p.headYaw += sin(clock * 34) * 0.55 * shakeIt; p.pelX += sin(clock * 34 + 1) * 3 * shakeIt; p.earSplay += abs(sin(clock * 34)) * 0.2 * shakeIt;
        if (s1 > -0.05 && sec < 1.35) p.eye = 0;
        if (sec >= 1.35 && sec < 2.4) { p.eyeMode = 2; p.headRoll += sin(clock * 5) * 0.1; }
        p.spiral = clock * 0.9;
        fx.stars = hump(1.2, 1.4, 2.35, 2.55, sec);
        p.headYaw -= clamp(wrap(yaw) * 0.5, -0.6, 0.6) * hump(1.1, 1.4, 2.3, 2.5, sec); // shows its face
        over = 1 - smooth(2.5, 2.75, sec);
      }
      if (doing === 'leap') { // off the hind legs, long in the air, both paws up and down on it (see the paw section)
        const t0 = act.wait, t1 = t0 + act.fly, u = clamp((sec - t0) / act.fly, 0, 1), DEEP = { ...WIND, pelY: 27, cheY: 15, headY: 28, headZ: 30, earPitch: 0.2 }, DOWN = { ...STAND, pelY: 34, pelZ: -13, cheY: 27, cheZ: 14, headY: 47, headZ: 26, headPitch: 0.06, tailLift: 1.2 };
        p = { ...p, ...keys(sec, [[0, blend(STAND, DEEP, 0.75)], [t0 * 0.8, DEEP, 'out'], [t0 + act.fly * 0.35, { ...FLY, fly: 6, fry: 8, flz: 34, frz: 32 }, 'snap'], [t1 - act.fly * 0.2, { ...FLY, fly: 6, fry: 8, flz: 34, frz: 32 }], [t1, DOWN, 'in'], [t1 + 0.1, { ...DOWN, cheY: 24, headY: 43 }, 'out']]) };
        air = 4 * act.apex * u * (1 - u);
        if (u > 0 && u < 1) { p.pitch += mix(-0.4, 0.34, u); over = 1; }
        p.wide = 0.8; p.eye = 1;
      }
      if (doing === 'duo') {
        const q = act.pose(sec, p, clock);
        if (q.pose) p = { ...p, ...q.pose };
        if (q.add) for (const n in q.add) p[n] = (p[n] || 0) + q.add[n];
        if (q.eyeMode !== undefined) p.eyeMode = q.eyeMode;
        if (q.eye !== undefined) p.eye = q.eye;
        p.spiral = clock * 0.9;
        Object.assign(fx, q.fx);
        turnBy = q.turn || 0;
        air = duoAir;
        over = act.steps && air < 1 ? 0 : 1;
        // It breathes in every pose, and shifts its weight a little.
        const still = 1 - clamp(abs(airV) / 60, 0, 1);
        p.cheR += sin(clock * 3) * 0.3; p.pelR += sin(clock * 3 - 0.4) * 0.25; p.cheY += sin(clock * 3) * 0.35 * still; p.headY += sin(clock * 3 - 0.5) * 0.4 * still; p.pelX += sin(clock * 1.3) * 0.5 * still;
        if (life.blink && !(q.add && q.add.wide > 0.3) && q.eye === undefined) p.eye = min(p.eye, abs(life.blink / 0.085 - 1));
        tipped = { roll: p.roll, pitch: p.pitch, pivot: p.pivot, lift: p.lift, air };
      } else if (tipped) { // broken off in the middle of it: back on its feet in a moment, not at once
        if (tipped.t === undefined) { tipped.t = 0; for (const n of ['roll', 'pitch']) tipped[n] = wrap(tipped[n]); }
        tipped.t += dt;
        const w = 1 - smooth(0, 0.18, tipped.t);
        if (doing === 'fly' || doing === 'leap' || w <= 0) tipped = null;
        else { for (const n of ['roll', 'pitch', 'pivot', 'lift']) p[n] += tipped[n] * w; air += tipped.air * w * w; }
      }
      // --- In the air it stretches, with ears and tail left behind; the landing goes through the whole body.
      airV += ((air - airWas) / dt / S - airV) * ease(dt, 0.018);
      if (airWas > 0.8 && air <= 0.8 && airV < -40) land.v -= clamp(-airV * 0.012, 0, 3);
      airWas = air;
      spring(land, 0, 23, 0.34, dt);
      if (doing === 'fly' || doing === 'leap' || doing === 'duo' && !act.calm) {
        p.squash *= 1 + clamp(abs(airV) * 0.00035, 0, 0.09) + clamp(land.x, -0.16, 0.07);
        p.tailLift -= clamp(airV * 0.0016, -0.6, 0.6); p.earPitch += clamp(airV * 0.0006, -0.1, 0.16); p.headY += clamp(land.x, -0.16, 0.05) * 26;
      }
      // --- A hand on its head: it pushes up into it.
      strokeAt += ((stroke === null || busy ? 0 : 1) - strokeAt) * ease(dt, 0.12);
      if (strokeAt > 0.01) {
        const s = stroke || 0;
        p.headRoll -= 0.34 * s * strokeAt; p.headYaw += 0.3 * s * strokeAt; p.headX += 3 * s * strokeAt; p.headPitch -= 0.2 * strokeAt; p.headY += 3 * strokeAt; p.earSplay += 0.2 * strokeAt; p.earPitch += 0.35 * strokeAt; p.tailLift += 0.3 * strokeAt; p.tailWave += 0.4 * strokeAt; p.pelY += 2.5 * strokeAt;
        if (strokeAt > 0.4) p.eyeMode = 1;
        fx.purr = max(fx.purr, strokeAt); fx.hearts = max(fx.hearts, strokeAt - 0.45);
      }
      if (doing === 'nuzzle') { // cheek to cheek
        const w = hump(0, 0.12, 0.85, 1, at), q = sin(sec * 5.2 + (act.lead ? 0 : 1.3));
        p.cheZ += 5 * w; p.headZ += 9 * w; p.headY -= 3 * w;
        p.headRoll += (0.3 * q + (act.lead ? 0.16 : -0.16)) * w;
        p.headYaw += (0.16 * q - wrap(yaw) * 0.62) * w; // both faces towards the viewer
        p.headY += 2.5 * q * w;
        p.tailLift += 0.35 * w; p.tailWave += 0.5 * w;
        if (w > 0.4) p.eyeMode = 1;
        fx.hearts = w;
      }
      if (doing === 'meow') {
        const w = hump(0, 0.12, 0.78, 1, at);
        p.mouth = hump(0.04, 0.14, 0.6, 0.78, at) * (0.88 + sin(clock * 38) * 0.08);
        p.headPitch -= 0.42 * w;
        p.headY += 4 * w; p.headZ -= 3 * w; p.cheY += 2 * w;
        p.earPitch += 0.16 * w;
        p.tailLift += 0.15 * w;
        if (w > 0.4) p.eyeMode = 1;
      }
      if (doing === 'wash') { // licks a paw, wipes it over the ear, twice
        const w = hump(0, 0.09, 0.9, 1, at), f = side < 0 ? 'fl' : 'fr', s = side < 0 ? 1 : -1, u = (at * 2) % 1;
        const wipe = hump(0.42, 0.54, 0.86, 0.98, u), lick = 1 - wipe, q = sin(sec * 15), r = sin(sec * 8.5);
        p[f + 'y'] += (39 + 1.6 * q * lick + (17 + 6 * r) * wipe) * w;
        p[f + 'z'] += (13 + 1 * wipe) * w; p[f + 'x'] += s * (-2 + 8 * wipe) * w;
        p.headPitch += (0.34 + 0.06 * q * lick + 0.12 * wipe * r) * w; p.headY += (-5 + 1.2 * q * lick - 2.5 * r * wipe) * w; p.headZ += 2.5 * w;
        p.headYaw += s * (0.1 + 0.16 * wipe) * w; p.headRoll += s * (0.12 + 0.24 * wipe + 0.1 * r * wipe) * w;
        p[s > 0 ? 'twitchL' : 'twitchR'] += (0.35 + 0.35 * r) * wipe * w;
        p.mouth = 0.42 * lick * w * (0.5 + 0.5 * q);
        if (w > 0.4) p.eyeMode = 1;
      }
      if (doing === 'scratch') { // a hind foot behind the ear
        const w = hump(0, 0.14, 0.84, 1, at), f = side < 0 ? 'bl' : 'br', s = side < 0 ? 1 : -1, q = sin(clock * 41);
        p[f + 'x'] += s * (9 + 2 * q) * w; p[f + 'y'] += (44 + 13 * q) * w; p[f + 'z'] += (17 + 2 * q) * w;
        p.headRoll -= s * (0.5 + 0.05 * q) * w; p.headX += s * 3 * w; p.headY -= 7 * w; p.headPitch += 0.12 * w; p.roll -= s * 0.07 * w; p.pelX += 0.6 * q * w;
        if (w > 0.5) p.eyeMode = 3;
      }
      if (doing === 'shake') { // from the nose to the tail, and a sneeze of dust
        const w = hump(0.04, 0.16, 0.7, 0.92, at), q = clock * 44;
        p.headRoll += 0.5 * sin(q) * hump(0.04, 0.14, 0.55, 0.75, at); p.headY -= 5 * w; p.headPitch += 0.2 * w; p.roll += 0.14 * sin(q - 0.9) * w; p.pelX += 3 * sin(q - 1.8) * w; p.cheX += 2 * sin(q - 0.7) * w; p.tailSide += 0.6 * sin(q - 2.6) * w; p.puff += 0.18 * w;
        if (w > 0.4) p.eyeMode = 1;
      }
      if (doing === 'yawn') {
        const w = hump(0, 0.3, 0.6, 0.8, at), smack = hump(0.78, 0.84, 0.94, 1, at);
        p.mouth = 1.55 * w + 0.3 * smack * (0.5 + 0.5 * sin(sec * 22));
        p.headPitch -= 0.42 * w; p.headY += 4 * w; p.headZ -= 2 * w; p.earPitch += 0.5 * w; p.earSplay += 0.2 * w; p.cheR += 0.8 * w;
        if (w > 0.25) p.eyeMode = 1;
      }
      if (doing === 'sneeze') { // a-, a-, choo; and then it is surprised itself
        const back = hump(0.05, 0.18, 0.22, 0.27, at) * 0.5 + hump(0.28, 0.44, 0.5, 0.54, at), out = hump(0.51, 0.55, 0.62, 0.76, at);
        p.headPitch += -0.4 * back + 0.62 * out; p.headY += 4 * back - 13 * out; p.headZ += -4 * back + 10 * out; p.cheY += 2 * back - 5 * out; p.squash *= 1 - 0.07 * out; p.earPitch += 0.4 * out; p.earSplay += 0.3 * out;
        p.mouth = 0.5 * back;
        if (at > 0.12 && at < 0.68) p.eyeMode = 3; else if (at >= 0.68) p.wide = hump(0.68, 0.72, 0.9, 1, at);
        fx.hiss = hump(0.52, 0.55, 0.6, 0.68, at); fx.way = side < 0 ? -1 : 1;
      }
      if (doing === 'wake') { // lifts its head and looks around before getting up
        const w = hump(0.02, 0.12, 0.2, 0.3, at);
        p.headY += 9 * w;
        p.headYaw += (sin(at * 26) * 0.35 - side * 0.1) * w;
      }
      // --- What it feels about the other one and the thing in its mouth.
      for (const n in mood) mood[n] += (T[n] - mood[n]) * ease(dt, n === 'wary' ? 0.09 : 0.18);
      if (mood.carry > 0.01) { p.headPitch -= 0.16 * mood.carry; p.headY += 3 * mood.carry; p.tailLift += 0.3 * mood.carry; p.tailCurl += 0.3 * mood.carry; p.tailWave += 0.2 * mood.carry; }
      if (mood.haul > 0.01 && doing !== 'duo') { const w = mood.haul; p.headY += 17 * w; p.headZ -= 2 * w; p.headPitch -= 0.14 * w; p.cheY += 2.5 * w; p.pelY -= 1.5 * w; p.pelZ -= 2 * w; p.tailLift += 0.25 * w; p.headYaw = p.headYaw * (1 - 0.7 * w) - clamp(wrap(yaw), -1.3, 1.3) * 0.36 * w; p.flx += 2 * w; p.frx -= 2 * w; } // something heavy in its mouth
      if (mood.wary > 0.01 && doing !== 'purr') { p.earSplay += 0.1 * mood.wary; p.earPitch += 0.12 * mood.wary; p.headY -= 3 * mood.wary; p.cheY -= 1.5 * mood.wary; p.tailWave += 0.6 * mood.wary; }
      if (mood.fond > 0.01 && !busy && !T.dog) { const w = mood.fond * (1 - lie.x) * (1 - sit.x * 0.7); p.tailLift += 0.42 * w; p.tailCurl += 0.7 * w; p.tailWave += 0.12 * w * abs(sin(clock * 21)); } // tail up like a question mark
      const glad = strokeAt > 0.3 || /purr|nuzzle/.test(doing) || fx.hearts > 0.2 ? 1 : max(mood.fond, mood.carry) * 0.8;
      joy += (glad - joy) * ease(dt, 0.2);
      if (T.dog) {
        const angry = p.puff > 0.3 || p.cross > 0.3 ? 1 : 0, wag = (1 - closed) * (1 - angry) * mix(0.16 * (1 - run), 1, joy) * (doing === 'duo' ? 0.75 : 1), q = clock * mix(9, 21, joy);
        p.tailSide += sin(q) * 0.62 * wag; p.tailWrap += sin(q - 0.7) * 0.5 * wag; p.pelX += sin(q) * 1.5 * wag; p.tailWave *= 0.4;
        puffed = clamp(puffed + dt * (run > 0.5 ? 0.5 : -0.22), 0, 1); // out of breath after a run
        const out = p.mouth > 0.05 || p.hiss > 0.05 || closed > 0.3 || brace || mood.carry > 0.4 || angry ? 0 : max(puffed > 0.35 && run < 0.5 ? 1 : 0, joy > 0.7 ? 0.8 : 0);
        tongue += (out - tongue) * ease(dt, 0.12);
        p.tongue = max(p.tongue || 0, tongue * (0.8 + 0.2 * sin(clock * 24))); p.headY += sin(clock * 24) * 0.55 * tongue; p.cheR += sin(clock * 24) * 0.3 * tongue;
        fx.pant = tongue; fx.purr = 0; // dogs do not purr
      }
      spring(flap, clamp(-airV * 0.004, 0, 1.1) + run * (0.3 + 0.4 * sin(phase * 2 * PI)) + (doing === 'shake' ? 0.8 + 0.8 * sin(clock * 44) : 0), 24, 0.3, dt);
      p.flap = clamp(flap.x, -0.25, 1.4);
      if (gazeAt > 0.05 && !p.eyeMode) p.wide = max(p.wide || 0, gazeAt);
      if (thinking && !busy) { p.headRoll += sin(clock * 1.3) * 0.16; p.headPitch -= 0.16; p.lookY = 0.05; }
      // --- Bumped: the head snaps back, the body squeezes.
      spring(bonk, 0, 17, 0.4, dt);
      if (abs(bonk.x) > 0.01) {
        const w = clamp(bonk.x, -0.7, 1);
        p.headZ -= 9 * w; p.headPitch -= 0.3 * w; p.cheZ -= 5 * w; p.squash *= 1 + 0.12 * w; p.earPitch += 0.35 * w;
        if (w > 0.25 && !p.eyeMode) p.eye = min(p.eye, 0.1);
      }
      if (paw) {
        paw.t += dt / (paw.side ? PAW : BOTH).time;
        let lx = gx * cos(yaw) - gz * sin(yaw), lz = gx * sin(yaw) + gz * cos(yaw);
        const far = hypot(lx, lz);
        if (far > 52) { lx *= 52 / far; lz *= 52 / far; }
        if (paw.at) [lx, lz] = paw.at;
        const u = min(paw.t, 1);
        if (paw.side) applyPaw(p, paw.side, u, [lx, lz]); else applyBoth(p, u, [lx, lz]);
        if (paw.t >= 1 || paw.t > 0.62 && queue.length) paw = queue.length ? { side: queue.shift(), t: 0 } : null;
      }

      // --- Soft joints: every value follows its goal on a spring of its own body part.
      for (const key in STAND) {
        if (INSTANT.has(key)) continue;
        const j = joints[key] || (joints[key] = { x: p[key], v: 0 }), foot = /^[fb][lr]/.test(key);
        if (doing === 'fly' || doing === 'plop' || doing === 'duo' || doing === 'leap' || brace) { // timed by key drawings: only a hair of softness
          const was = j.x;
          if (GROUP[key] === 'tail' || GROUP[key] === 'ear') { p[key] = spring(j, p[key], GROUP[key] === 'tail' ? 21 : 38, 0.42, dt); continue; } // they swing on
          j.x += (p[key] - j.x) * ease(dt, PART[key] === 'head' ? 0.022 : 0.012);
          j.v = clamp((j.x - was) / dt, -300, 300);
          p[key] = j.x;
          continue;
        }
        const [omega, zeta] = JOINT[PART[key]];
        p[key] = spring(j, p[key], foot ? (paw || held ? 95 : 60) : omega * (paw || rolling ? 2 : 1), foot ? 1 : zeta, dt);
      }
      if (amount > 0.002 && free > 0.02) applyGait(p, { phase, run, amount: amount * free * grip, reach: reach * grip, dir, duty, fast, front: 1 - clamp(max(holding.x, shoving.x), 0, 1) });
      if (rollAngle) p.pitch += rollAngle;
      floppyEars(p, dt, airV);

      return { air, x: body.x, y: body.y, yaw: yaw + turnBy, pose: p, side, fx, act: doing, sleep: closed, lie: lie.x, sit: sit.x };
    }

    return { tune: T, slowBlink() { if (!act && lie.x < 0.3) life.slow = 1.7; }, moveTo, feel, jump, get vel() { return { x: bv.x * T.scale, y: bv.z * T.scale * SIN_E }; }, get lying() { return lie.x > 0.5; }, get asleep() { return closed > 0.5; }, get yaw() { return yaw; }, get goal() { return ptr; }, get laid() { return !!brace || !!act && LAID.test(act.name); }, lead: setLead, start, swat, scroll, hold, bump, heave, trip, pin, brace: setBrace, update, body, set thinking(v) { thinking = v; }, set waiting(v) { waiting = v; }, set gaze(v) { gaze = v; }, set stroke(v) { stroke = v; }, stop(all) { if (act && (all || act.name === 'duo' || act.name === 'nuzzle')) act = null; duoAir = 0; }, get pressed() { return pressed; },
      // Held down by something soft: lies at once, wherever it is.
      press(on) { if (!!on !== pressed) resetFeel(); pressed = on; if (on) { act = null; paw = null; queue = []; rollUntil = climbUntil = 0; } }, get speed() { return hypot(bv.x, bv.z) * T.scale; }, get act() { return act && act.name; }, aim, pounce };
  }

  window.CatMotion = { create, REACH, WALL, keys, EASE, CROUCH };
})();
